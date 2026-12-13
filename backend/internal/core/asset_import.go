package core

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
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
	"reflect"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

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

	// Phase 1: short read transaction for authentication, authorization,
	// input/URL validation, and Idempotency-Key replay check.
	readTx, err := a.db.Begin(ctx)
	if err != nil {
		return nil, err
	}
	readSess := &projectSession{ctx: ctx, tx: readTx, wire: wire, api: a, storage: a.storage}
	auth, reject, err := readRequestPrincipal(ctx, readTx, wire.request, false)
	if reject != nil || err != nil {
		_ = readTx.Rollback(ctx)
		return reject, err
	}
	readSess.auth = auth
	readSess.principal = auth.UserID
	if auth.Method != "bearer" {
		if rej := a.csrfReject(wire.request); rej != nil {
			_ = readTx.Rollback(ctx)
			return rej, nil
		}
	}
	if auth.MustChangePassword {
		_ = readTx.Rollback(ctx)
		return problem("PASSWORD_CHANGE_REQUIRED"), nil
	}
	if reject := readOnlyBearerWriteReject(auth, wire.request.Method); reject != nil {
		_ = readTx.Rollback(ctx)
		return reject, nil
	}
	p, _, reject, err := readSess.loadProject(r.ProjectId, false)
	if reject != nil || err != nil {
		_ = readTx.Rollback(ctx)
		return reject, err
	}
	if reject = assetEdit(p); reject != nil {
		_ = readTx.Rollback(ctx)
		return reject, nil
	}
	in, reject := parseImportAssetFromURLInput(wire.body)
	if reject != nil {
		_ = readTx.Rollback(ctx)
		return reject, nil
	}
	if in.hasFolder {
		if _, reject, e := readSess.assetFolderTarget(r.ProjectId, in.rawFolder); reject != nil || e != nil {
			_ = readTx.Rollback(ctx)
			return reject, e
		}
	}
	idempotency, reject, err := readSess.idempotencyKey()
	if reject != nil || err != nil {
		_ = readTx.Rollback(ctx)
		return reject, err
	}
	fingerprint := digest("import-url:" + canonicalFingerprint(wire.body))
	if replay, hit, err := readSess.findAssetCreateReplay(r.ProjectId, p, idempotency, fingerprint); err != nil || hit != nil {
		_ = readTx.Rollback(ctx)
		return hit, err
	} else if replay != nil {
		_ = readTx.Rollback(ctx)
		return replay, nil
	}
	_ = readTx.Rollback(ctx)

	allowTestLoopback := a.assetFetchHTTPClient != nil
	_, normalizedURL, urlErr := validateExternalImageURL(in.url, allowTestLoopback, allowTestLoopback)
	if urlErr != nil {
		if errors.Is(urlErr, ai.ErrSSRFBlocked) {
			return mediaValidationProblem("/url", "ssrf_blocked"), nil
		}
		return mediaValidationProblem("/url", "invalid_url"), nil
	}

	// Phase 2: outbound HTTP image download & decode validation strictly outside any DB tx.
	client := a.assetFetchHTTPClient
	if client == nil {
		client = newExternalImageHTTPClient(externalImageFetchTimeout)
	}
	fetched, reject := fetchAndValidateExternalImage(ctx, client, normalizedURL)
	if reject != nil {
		return reject, nil
	}

	assetName := in.name
	if !in.hasName {
		assetName = deriveImportedAssetName(fetched.finalURL, fetched.mediaType)
	}
	sum := sha256.Sum256(fetched.data)
	upload := assetUpload{
		name:      assetName,
		altText:   in.altText,
		mediaType: fetched.mediaType,
		sha:       hex.EncodeToString(sum[:]),
		body:      fetched.data,
	}

	// Phase 3: short write transaction to store bytes and commit Asset + version 1 atomically.
	writeTx, err := a.db.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = writeTx.Rollback(ctx) }()
	s := &projectSession{ctx: ctx, tx: writeTx, wire: wire, api: a, storage: a.storage}
	committed := false
	defer func() {
		if committed {
			return
		}
		for _, undo := range s.cleanup {
			undo()
		}
	}()
	wAuth, wReject, err := readRequestPrincipal(ctx, writeTx, wire.request, false)
	if wReject != nil || err != nil {
		return wReject, err
	}
	s.auth = wAuth
	s.principal = wAuth.UserID
	if wAuth.MustChangePassword {
		return problem("PASSWORD_CHANGE_REQUIRED"), nil
	}
	if reject := readOnlyBearerWriteReject(wAuth, wire.request.Method); reject != nil {
		return reject, nil
	}
	if _, err = writeTx.Exec(ctx, `SELECT set_config('docfabric.actor_id',$1,true),
 set_config('docfabric.operation',$2,true),set_config('docfabric.mutation_id',$3,true)`,
		s.principal, "asset-import-url", randomSecretToken()); err != nil {
		return nil, err
	}
	wp, _, wReject, err := s.loadProject(r.ProjectId, false)
	if wReject != nil || err != nil {
		return wReject, err
	}
	if wReject = assetEdit(wp); wReject != nil {
		return wReject, nil
	}
	var folder any
	if in.hasFolder {
		folder, wReject, err = s.assetFolderTarget(r.ProjectId, in.rawFolder)
		if wReject != nil || err != nil {
			return wReject, err
		}
	}
	if replay, hit, err := s.findAssetCreateReplay(r.ProjectId, wp, idempotency, fingerprint); err != nil || hit != nil {
		return hit, err
	} else if replay != nil {
		return replay, nil
	}
	if _, err = s.tx.Exec(s.ctx, "DELETE FROM asset_create_requests WHERE principal_id=$1 AND project_id=$3 AND request_key=$2", s.principal, idempotency, r.ProjectId); err != nil {
		return nil, err
	}

	id := newEntityID("a")
	key := s.storageKey(r.ProjectId, id, 1, upload.sha)
	if wReject, err = s.store(key, upload); wReject != nil || err != nil {
		return wReject, err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO assets(id,project_id,name,default_alt_text,metadata_version,folder_id) VALUES($1,$2,$3,$4,$5,$6)`, id, r.ProjectId, upload.name, upload.altText, randomSecretToken(), folder); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES($1,1,$2,$3,$4,$5)`, id, key, upload.mediaType, len(upload.body), upload.sha); err != nil {
		return nil, err
	}
	row, wReject, err := s.loadAsset(id, false)
	if wReject != nil || err != nil {
		return wReject, err
	}
	created := assetOf(row, wp.OrganizationId, s.principal, string(wp.Authorization.Role))
	response := &projectResponse{status: 201, body: created, etag: assetETag(created, row.version)}
	b, err := json.Marshal(created)
	if err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO asset_create_requests(principal_id,project_id,request_key,fingerprint,asset_id,response_body,response_etag) VALUES($1,$2,$3,$4,$5,$6,$7)`, s.principal, r.ProjectId, idempotency, fingerprint, id, b, response.etag); err != nil {
		return nil, err
	}
	if err := writeTx.Commit(ctx); err != nil {
		return nil, err
	}
	committed = true
	slog.Default().Info("imported external image asset", "projectId", r.ProjectId, "assetId", id, "mediaType", upload.mediaType, "byteSize", len(upload.body))
	return response, nil
}

func (s *projectSession) findAssetCreateReplay(project string, p coreapi.Project, idempotency, fingerprint string) (*projectResponse, *projectResponse, error) {
	var storedFingerprint, assetID, storedETag string
	var storedBody []byte
	err := s.tx.QueryRow(s.ctx, `SELECT fingerprint,asset_id,response_body,response_etag FROM asset_create_requests
 WHERE principal_id=$1 AND project_id=$3 AND request_key=$2 AND completed_at>clock_timestamp()-interval '24 hours'`, s.principal, idempotency, project).Scan(&storedFingerprint, &assetID, &storedBody, &storedETag)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil, nil
	}
	if err != nil {
		return nil, nil, err
	}
	current, reject, err := s.loadAsset(assetID, false)
	if reject != nil || err != nil {
		return nil, reject, err
	}
	if storedFingerprint != fingerprint {
		return nil, problem("IDEMPOTENCY_KEY_REUSED"), nil
	}
	var original coreapi.Asset
	if err = json.Unmarshal(storedBody, &original); err != nil {
		return nil, nil, err
	}
	now := assetOf(current, p.OrganizationId, s.principal, string(p.Authorization.Role))
	if !reflect.DeepEqual(original.Authorization, now.Authorization) {
		original.Authorization = now.Authorization
		storedETag = assetETag(original, current.version)
	}
	return &projectResponse{status: 201, body: original, etag: storedETag}, nil, nil
}
