package core

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"image/gif"
	"image/png"
	"io"
	"log/slog"
	"net/http"
	"net/netip"
	"net/url"
	"path"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jacktea/DocFabric/backend/internal/ai"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

const (
	externalImageFetchTimeout = 15 * time.Second
	maxExternalImageRedirects = 5
)

type importAssetFromURLInput struct {
	url       string
	name      string
	hasName   bool
	altText   string
	rawFolder json.RawMessage
	hasFolder bool
}

type fetchedExternalImage struct {
	data      []byte
	mediaType string
	finalURL  string
}

func parseImportAssetFromURLInput(body map[string]json.RawMessage) (importAssetFromURLInput, *projectResponse) {
	var in importAssetFromURLInput
	allowed := map[string]bool{
		"url":            true,
		"name":           true,
		"defaultAltText": true,
		"folderId":       true,
	}
	for k := range body {
		if !allowed[k] {
			return in, invalid("")
		}
	}
	if raw, ok := body["url"]; !ok || string(raw) == "null" || json.Unmarshal(raw, &in.url) != nil || in.url == "" || len(in.url) > 2048 {
		return in, mediaValidationProblem("/url", "invalid_url")
	}
	if raw, ok := body["name"]; ok {
		if string(raw) == "null" || json.Unmarshal(raw, &in.name) != nil || in.name == "" {
			return in, invalid("/name")
		}
		in.hasName = true
	}
	if raw, ok := body["defaultAltText"]; ok {
		if string(raw) == "null" || json.Unmarshal(raw, &in.altText) != nil || len(in.altText) > 2000 {
			return in, invalid("/defaultAltText")
		}
	}
	if raw, ok := body["folderId"]; ok {
		in.rawFolder = raw
		in.hasFolder = true
	}
	return in, nil
}

// validateExternalImageURL validates an external HTTP(S) image URL while
// allowing path/query parameters and blocking loopback, private, link-local,
// and cloud metadata targets.
func validateExternalImageURL(raw string, allowLoopback, allowPrivate bool) (*url.URL, string, error) {
	if raw == "" || !utf8.ValidString(raw) || len(raw) > 2048 {
		return nil, "", errors.New("image URL length out of range")
	}
	for _, r := range raw {
		if r <= 0x20 || r == 0x7f {
			return nil, "", errors.New("image URL contains whitespace or control character")
		}
	}
	parsed, err := url.Parse(raw)
	if err != nil {
		return nil, "", err
	}
	scheme := strings.ToLower(parsed.Scheme)
	if scheme != "http" && scheme != "https" {
		return nil, "", errors.New("image URL scheme must be http or https")
	}
	if parsed.User != nil {
		return nil, "", errors.New("image URL cannot include userinfo")
	}
	hostname := parsed.Hostname()
	if hostname == "" {
		return nil, "", errors.New("image URL host is required")
	}
	if portStr := parsed.Port(); portStr != "" {
		port, err := strconv.Atoi(portStr)
		if err != nil || port < 1 || port > 65535 {
			return nil, "", errors.New("image URL port out of range")
		}
	}
	if ai.IsForbiddenMetadataHost(hostname) {
		return nil, "", ai.ErrSSRFBlocked
	}
	if ai.IsLoopbackHostname(hostname) && !allowLoopback {
		return nil, "", ai.ErrSSRFBlocked
	}
	if addr, err := netip.ParseAddr(hostname); err == nil {
		if err := ai.ValidateResolvedIP(addr, allowLoopback, allowPrivate); err != nil {
			return nil, "", err
		}
	}
	parsed.Scheme = scheme
	parsed.Host = strings.ToLower(parsed.Host)
	parsed.Fragment = ""
	return parsed, parsed.String(), nil
}

// newExternalImageHTTPClient builds an SSRF-hardened client that pins resolved
// public IPs at dial time and validates every redirect target against SSRF rules.
func newExternalImageHTTPClient(timeout time.Duration) *http.Client {
	client := ai.NewSSRFSafeHTTPClient(false, false, timeout)
	client.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if len(via) >= maxExternalImageRedirects {
			return ai.ErrRedirectRejected
		}
		if _, _, err := validateExternalImageURL(req.URL.String(), false, false); err != nil {
			return err
		}
		req.Header.Del("Authorization")
		req.Header.Del("Cookie")
		return nil
	}
	return client
}

func extensionForImageMediaType(mediaType string) string {
	switch mediaType {
	case "image/png":
		return ".png"
	case "image/jpeg":
		return ".jpg"
	case "image/webp":
		return ".webp"
	case "image/svg+xml":
		return ".svg"
	default:
		return ".png"
	}
}

func deriveImportedAssetName(rawURL, mediaType string) string {
	ext := extensionForImageMediaType(mediaType)
	stem := ""
	if parsed, err := url.Parse(rawURL); err == nil {
		base := path.Base(parsed.Path)
		if base != "" && base != "." && base != "/" {
			if unescaped, err := url.PathUnescape(base); err == nil {
				base = unescaped
			}
			var clean strings.Builder
			for _, r := range base {
				if r < 0x20 || r == 0x7f || r == '/' || r == '\\' {
					continue
				}
				clean.WriteRune(r)
			}
			candidate := strings.TrimSpace(clean.String())
			if candidate != "" && candidate != "." && candidate != ".." {
				lower := strings.ToLower(candidate)
				for _, knownExt := range []string{".png", ".jpeg", ".jpg", ".webp", ".svg", ".gif"} {
					if strings.HasSuffix(lower, knownExt) {
						candidate = candidate[:len(candidate)-len(knownExt)]
						break
					}
				}
				stem = strings.TrimRight(strings.TrimSpace(candidate), ".")
			}
		}
	}
	if stem == "" {
		stem = "imported-image"
	}
	const maxRunes = 180
	extRunes := utf8.RuneCountInString(ext)
	maxStemRunes := maxRunes - extRunes
	if utf8.RuneCountInString(stem) > maxStemRunes {
		runes := []rune(stem)
		stem = string(runes[:maxStemRunes])
	}
	return stem + ext
}

func validateAndNormalizeFetchedImage(data []byte) ([]byte, string, *projectResponse) {
	if len(data) == 0 {
		return nil, "", mediaValidationProblem("/url", "content_corrupt")
	}
	if len(data) > maxAssetBytes {
		return nil, "", mediaValidationProblem("/url", "file_too_large")
	}
	detected, svgOK := detectAdminMedia(data)
	if detected == "application/pdf" {
		return nil, "", mediaValidationProblem("/url", "unsupported_media_type")
	}
	if detected == "" {
		sniffed := strings.SplitN(http.DetectContentType(data), ";", 2)[0]
		if sniffed == "image/gif" {
			cfg, err := gif.DecodeConfig(bytes.NewReader(data))
			if err != nil || cfg.Width <= 0 || cfg.Height <= 0 ||
				cfg.Width > adminMediaMaxSide || cfg.Height > adminMediaMaxSide ||
				int64(cfg.Width)*int64(cfg.Height) > adminMediaMaxPixels {
				return nil, "", mediaValidationProblem("/url", "content_corrupt")
			}
			decoded, err := gif.Decode(bytes.NewReader(data))
			if err != nil {
				return nil, "", mediaValidationProblem("/url", "content_corrupt")
			}
			var buf bytes.Buffer
			if err := png.Encode(&buf, decoded); err != nil {
				return nil, "", mediaValidationProblem("/url", "content_corrupt")
			}
			converted := buf.Bytes()
			if len(converted) == 0 {
				return nil, "", mediaValidationProblem("/url", "content_corrupt")
			}
			if len(converted) > maxAssetBytes {
				return nil, "", mediaValidationProblem("/url", "file_too_large")
			}
			return converted, "image/png", nil
		}
		return nil, "", mediaValidationProblem("/url", "unsupported_media_type")
	}
	if !decodesAdminMedia(data, detected, svgOK) {
		return nil, "", mediaValidationProblem("/url", "content_corrupt")
	}
	return data, detected, nil
}

func fetchAndValidateExternalImage(ctx context.Context, client *http.Client, targetURL string) (fetchedExternalImage, *projectResponse) {
	fetchCtx, cancel := context.WithTimeout(ctx, externalImageFetchTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(fetchCtx, http.MethodGet, targetURL, nil)
	if err != nil {
		return fetchedExternalImage{}, mediaValidationProblem("/url", "invalid_url")
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; DocFabricImageFetcher/1.0)")
	req.Header.Set("Accept", "image/webp,image/png,image/jpeg,image/svg+xml,image/gif,image/*;q=0.8,*/*;q=0.5")

	resp, err := client.Do(req)
	if err != nil {
		if errors.Is(err, ai.ErrSSRFBlocked) {
			return fetchedExternalImage{}, mediaValidationProblem("/url", "ssrf_blocked")
		}
		return fetchedExternalImage{}, mediaValidationProblem("/url", "fetch_failed")
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fetchedExternalImage{}, mediaValidationProblem("/url", "fetch_failed")
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxAssetBytes+1))
	if err != nil {
		return fetchedExternalImage{}, mediaValidationProblem("/url", "fetch_failed")
	}
	normalizedData, mediaType, reject := validateAndNormalizeFetchedImage(data)
	if reject != nil {
		return fetchedExternalImage{}, reject
	}
	finalURL := targetURL
	if resp.Request != nil && resp.Request.URL != nil {
		finalURL = resp.Request.URL.String()
	}
	return fetchedExternalImage{
		data:      normalizedData,
		mediaType: mediaType,
		finalURL:  finalURL,
	}, nil
}

func (a *API) importAssetFromURL(ctx context.Context, r coreapi.ImportAssetFromUrlRequestObject) (*projectResponse, error) {
	if a.db == nil {
		return nil, ErrNotImplemented
	}
	wire, ok := ctx.Value(projectWireKey{}).(*projectWire)
	if !ok {
		return nil, errors.New("project transport context missing")
	}
	if len(wire.request.URL.Query()) > 0 {
		return problem("MALFORMED_REQUEST"), nil
	}

	res, err := a.domainRuntime().ImportAssetFromURL(ctx, a.callerAuthFromHTTP(wire.request, false), ImportAssetFromURLInput{
		ProjectID: r.ProjectId,
		Operation: "asset-import-url",
		ParseBody: func() (importAssetFromURLInput, string, string, *DomainError) {
			in, reject := parseImportAssetFromURLInput(wire.body)
			if reject != nil {
				return in, "", "", projectResponseToDomainErr(reject)
			}
			keys := wire.request.Header.Values("Idempotency-Key")
			if len(keys) != 1 || !keyPattern.MatchString(keys[0]) {
				return in, "", "", domainProblem("MALFORMED_REQUEST")
			}
			return in, keys[0], digest("import-url:" + canonicalFingerprint(wire.body)), nil
		},
	})
	if err != nil {
		if dErr, ok := asDomainError(err); ok {
			return domainErrToProjectResponse(dErr), nil
		}
		return nil, err
	}
	if !res.Replayed {
		slog.Default().Info("imported external image asset", "projectId", r.ProjectId, "assetId", res.Asset.AssetId, "mediaType", res.LatestVersion.MediaType, "byteSize", res.LatestVersion.ByteSize)
	}
	return &projectResponse{status: http.StatusCreated, body: res.Asset, etag: res.ETag}, nil
}
