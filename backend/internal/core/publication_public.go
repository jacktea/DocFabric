package core

// P3-T010 public reader serving (ADR-028). These operations are anonymous by
// contract: the only consumer is the static site renderer plus any public HTTP
// path to an already-activated publication. They never re-resolve sources,
// never read editorial state and never fall back to a latest Asset version.
// Every request re-verifies the whole activation-head artifact, so a missing
// or corrupted object answers 503 instead of a degraded success.
import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"regexp"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

var publicResourcePattern = regexp.MustCompile(`^[A-Za-z0-9_-]+(/[A-Za-z0-9_-]+)*\.[A-Za-z0-9]+$`)

type publicHead struct {
	site, publication, build string
	manifest, theme          []byte
	links                    []map[string]any
	files                    map[string][]byte
}

func publicNotFoundProblem() *coreapi.NotFoundProblem {
	return &coreapi.NotFoundProblem{Code: "NOT_FOUND", Status: 404, Title: "Resource unavailable", TraceId: "t_" + randomToken(), Type: coreapi.UrnDocfabricProblemNotFound}
}

func publicStorageProblem() *publicUnavailable {
	return &publicUnavailable{Body: coreapi.StorageUnavailableProblem{Code: "STORAGE_UNAVAILABLE", Status: 503, Title: "Object storage unavailable", TraceId: "t_" + randomToken(), Type: coreapi.UrnDocfabricProblemStorageUnavailable}}
}

// publicUnavailable carries the contract's 503 problem shape through helper
// returns; the generated problem structs do not implement error themselves.
type publicUnavailable struct {
	Body coreapi.StorageUnavailableProblem
}

func (e *publicUnavailable) Error() string { return "public reader artifact unavailable" }

func publicMalformedProblem() coreapi.BadRequestProblem {
	var union coreapi.BadRequestProblem
	_ = union.FromMalformedProblem(coreapi.MalformedProblem{Code: "MALFORMED_REQUEST", Status: 400, Title: "Malformed request", TraceId: "t_" + randomToken(), Type: coreapi.UrnDocfabricProblemMalformedRequest})
	return union
}

// loadPublicHead resolves the exact head in one statement (publication and
// build must exist together), then verifies the whole stored artifact the same
// way activation does. Unknown Site, missing head and restricted mode are the
// same 404; every integrity gap is 503. A nil head with nil error is "not
// found"; a *StorageUnavailableProblem error is the 503 shape.
func (a *API) loadPublicHead(ctx context.Context, site string) (*publicHead, error) {
	if !idPattern.MatchString(site) {
		return nil, nil
	}
	tx, err := a.db.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var publication, build *string
	var serving, project string
	err = tx.QueryRow(ctx, `SELECT s.current_publication_id,h.build_id,s.serving_state,s.project_id FROM sites s LEFT JOIN site_activation_heads h ON h.site_id=s.id WHERE s.id=$1`, site).Scan(&publication, &build, &serving, &project)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	// Explicit deactivation (ADR-029) pauses serving ahead of any storage work:
	// the paused Site joins the anonymous 404 set without existence disclosure.
	if serving == "deactivated" {
		return nil, nil
	}
	if publication == nil && build == nil {
		return nil, nil
	}
	if publication == nil || build == nil {
		return nil, publicStorageProblem()
	}
	var manifest, theme []byte
	err = tx.QueryRow(ctx, `SELECT manifest,effective_theme FROM publications WHERE id=$1 AND site_id=$2`, *publication, site).Scan(&manifest, &theme)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, publicStorageProblem()
	}
	if err != nil {
		return nil, err
	}
	// P3-T018: a cross-site snapshot stores its exact Reader V2 bytes beside the
	// immutable V1 manifest. The artifact's manifest.json must be those bytes,
	// while every pin is read from the verified inner V1 manifest.
	artifactManifest := manifest
	var links []map[string]any
	var readerBytes []byte
	err = tx.QueryRow(ctx, `SELECT reader FROM publication_cross_site_candidates WHERE publication_id=$1`, *publication).Scan(&readerBytes)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	if len(readerBytes) > 0 {
		var wrapper struct {
			Schema   string           `json:"schema"`
			Version  int              `json:"version"`
			Manifest json.RawMessage  `json:"manifest"`
			Links    []map[string]any `json:"links"`
		}
		if json.Unmarshal(readerBytes, &wrapper) != nil || wrapper.Schema != "publication" || wrapper.Version != 2 || !jsonEqual(wrapper.Manifest, manifest) {
			return nil, publicStorageProblem()
		}
		artifactManifest = wrapper.Manifest
		links = wrapper.Links
	}
	var m struct {
		Site struct {
			Access struct {
				Mode string `json:"mode"`
			} `json:"access"`
		} `json:"site"`
		Assets []struct {
			Resource struct {
				Path string `json:"path"`
				SHA  string `json:"sha256"`
			} `json:"resource"`
		} `json:"assets"`
		Faqs []struct {
			Payload struct {
				Path string `json:"path"`
				SHA  string `json:"sha256"`
			} `json:"payload"`
		} `json:"faqs"`
		Apis []struct {
			Payload struct {
				Path string `json:"path"`
				SHA  string `json:"sha256"`
			} `json:"payload"`
		} `json:"apis"`
	}
	if json.Unmarshal(artifactManifest, &m) != nil {
		return nil, nil
	}
	// P7-T004: public mode is unchanged; a restricted-mode publication serves
	// the same frozen artifact only to a live authorized Project principal.
	switch m.Site.Access.Mode {
	case "public":
	case "restricted":
		if err := a.authorizePublicReader(ctx, project); err != nil {
			return nil, err
		}
	default:
		return nil, nil
	}
	var key, sha, media string
	var size int64
	err = tx.QueryRow(ctx, `SELECT object_key,sha256,byte_size,media_type FROM publication_build_artifacts WHERE build_id=$1`, *build).Scan(&key, &sha, &size, &media)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, publicStorageProblem()
	}
	if err != nil {
		return nil, err
	}
	if a.storage == nil || size < 1 || size > 128<<20 || media != "application/zip" {
		return nil, publicStorageProblem()
	}
	body, err := a.storage.Get(ctx, key)
	if err != nil || int64(len(body)) != size || digest(string(body)) != sha {
		return nil, publicStorageProblem()
	}
	z, err := zip.NewReader(bytes.NewReader(body), int64(len(body)))
	if err != nil {
		return nil, publicStorageProblem()
	}
	files := map[string][]byte{}
	total := 0
	for _, f := range z.File {
		if f.UncompressedSize64 > 128<<20 || files[f.Name] != nil {
			return nil, publicStorageProblem()
		}
		r, e := f.Open()
		if e != nil {
			return nil, publicStorageProblem()
		}
		b, e := io.ReadAll(io.LimitReader(r, (128<<20)+1))
		_ = r.Close()
		total += len(b)
		if e != nil || total > 128<<20 {
			return nil, publicStorageProblem()
		}
		files[f.Name] = b
	}
	if len(readerBytes) > 0 {
		if !bytes.Equal(files["manifest.json"], readerBytes) {
			return nil, publicStorageProblem()
		}
	} else if !jsonEqual(files["manifest.json"], manifest) {
		return nil, publicStorageProblem()
	}
	if !jsonEqual(files["effective-theme.json"], theme) || len(files) != len(m.Assets)+len(m.Faqs)+len(m.Apis)+2 {
		return nil, publicStorageProblem()
	}
	for _, pin := range m.Assets {
		b, ok := files[pin.Resource.Path]
		if !ok || digest(string(b)) != pin.Resource.SHA {
			return nil, publicStorageProblem()
		}
	}
	for _, pin := range m.Faqs {
		b, ok := files[pin.Payload.Path]
		if !ok || digest(string(b)) != pin.Payload.SHA {
			return nil, publicStorageProblem()
		}
	}
	for _, pin := range m.Apis {
		b, ok := files[pin.Payload.Path]
		if !ok || digest(string(b)) != pin.Payload.SHA {
			return nil, publicStorageProblem()
		}
	}
	return &publicHead{site: site, publication: *publication, build: *build, manifest: manifest, theme: theme, links: links, files: files}, nil
}

func (a *API) GetPublicSitePublication(ctx context.Context, r coreapi.GetPublicSitePublicationRequestObject) (coreapi.GetPublicSitePublicationResponseObject, error) {
	if a.db == nil {
		return nil, ErrNotImplemented
	}
	head, err := a.loadPublicHead(ctx, r.SiteId)
	if err != nil {
		if errors.Is(err, errPublicUnauthenticated) {
			return coreapi.GetPublicSitePublication401ApplicationProblemPlusJSONResponse{UnauthenticatedApplicationProblemPlusJSONResponse: coreapi.UnauthenticatedApplicationProblemPlusJSONResponse{Body: publicUnauthenticatedProblem(), Headers: coreapi.UnauthenticatedResponseHeaders{CacheControl: "no-store", WWWAuthenticate: "Bearer"}}}, nil
		}
		if errors.Is(err, errPublicForbidden) {
			return coreapi.GetPublicSitePublication403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: coreapi.ForbiddenApplicationProblemPlusJSONResponse{Body: publicForbiddenProblem(), Headers: coreapi.ForbiddenResponseHeaders{CacheControl: "no-store"}}}, nil
		}
		var unavailable *publicUnavailable
		if errors.As(err, &unavailable) {
			return coreapi.GetPublicSitePublication503ApplicationProblemPlusJSONResponse{StorageUnavailableApplicationProblemPlusJSONResponse: coreapi.StorageUnavailableApplicationProblemPlusJSONResponse{Body: unavailable.Body, Headers: coreapi.StorageUnavailableResponseHeaders{CacheControl: "no-store"}}}, nil
		}
		return nil, err
	}
	if head == nil {
		return coreapi.GetPublicSitePublication404ApplicationProblemPlusJSONResponse{NotFoundApplicationProblemPlusJSONResponse: coreapi.NotFoundApplicationProblemPlusJSONResponse{Body: *publicNotFoundProblem(), Headers: coreapi.NotFoundResponseHeaders{CacheControl: "no-store"}}}, nil
	}
	var manifest map[string]any
	if json.Unmarshal(head.manifest, &manifest) != nil {
		return nil, errors.New("publication manifest is not a JSON object")
	}
	var theme coreapi.ThemeTokenSet
	if json.Unmarshal(head.theme, &theme) != nil {
		return nil, errors.New("publication theme is not a ThemeTokenSet")
	}
	body := coreapi.PublicSitePublication{
		SiteId:         head.site,
		PublicationId:  head.publication,
		BuildId:        head.build,
		Manifest:       manifest,
		EffectiveTheme: theme,
	}
	if head.links != nil {
		links := make([]coreapi.PublicationReaderLink, 0, len(head.links))
		for _, link := range head.links {
			pointer, _ := link["pointer"].(string)
			handle, _ := link["handle"].(string)
			value := coreapi.PublicationReaderLink{Pointer: pointer, Handle: coreapi.CrossSiteOpaqueToken(handle)}
			if count, ok := link["runCount"].(float64); ok && count >= 1 {
				number := int(count)
				value.RunCount = &number
			}
			links = append(links, value)
		}
		body.Links = &links
	}
	return coreapi.GetPublicSitePublication200JSONResponse{
		Headers: coreapi.GetPublicSitePublication200ResponseHeaders{CacheControl: "no-store"},
		Body:    body,
	}, nil
}

func (a *API) GetPublicSitePublicationResource(ctx context.Context, r coreapi.GetPublicSitePublicationResourceRequestObject) (coreapi.GetPublicSitePublicationResourceResponseObject, error) {
	if a.db == nil {
		return nil, ErrNotImplemented
	}
	if len(r.Params.Path) > 512 || !publicResourcePattern.MatchString(r.Params.Path) {
		return coreapi.GetPublicSitePublicationResource400ApplicationProblemPlusJSONResponse{BadRequestApplicationProblemPlusJSONResponse: coreapi.BadRequestApplicationProblemPlusJSONResponse{Body: publicMalformedProblem(), Headers: coreapi.BadRequestResponseHeaders{CacheControl: "no-store"}}}, nil
	}
	head, err := a.loadPublicHead(ctx, r.SiteId)
	if err != nil {
		if errors.Is(err, errPublicUnauthenticated) {
			return coreapi.GetPublicSitePublicationResource401ApplicationProblemPlusJSONResponse{UnauthenticatedApplicationProblemPlusJSONResponse: coreapi.UnauthenticatedApplicationProblemPlusJSONResponse{Body: publicUnauthenticatedProblem(), Headers: coreapi.UnauthenticatedResponseHeaders{CacheControl: "no-store", WWWAuthenticate: "Bearer"}}}, nil
		}
		if errors.Is(err, errPublicForbidden) {
			return coreapi.GetPublicSitePublicationResource403ApplicationProblemPlusJSONResponse{ForbiddenApplicationProblemPlusJSONResponse: coreapi.ForbiddenApplicationProblemPlusJSONResponse{Body: publicForbiddenProblem(), Headers: coreapi.ForbiddenResponseHeaders{CacheControl: "no-store"}}}, nil
		}
		var unavailable *publicUnavailable
		if errors.As(err, &unavailable) {
			return coreapi.GetPublicSitePublicationResource503ApplicationProblemPlusJSONResponse{StorageUnavailableApplicationProblemPlusJSONResponse: coreapi.StorageUnavailableApplicationProblemPlusJSONResponse{Body: unavailable.Body, Headers: coreapi.StorageUnavailableResponseHeaders{CacheControl: "no-store"}}}, nil
		}
		return nil, err
	}
	if head == nil {
		return coreapi.GetPublicSitePublicationResource404ApplicationProblemPlusJSONResponse{NotFoundApplicationProblemPlusJSONResponse: coreapi.NotFoundApplicationProblemPlusJSONResponse{Body: *publicNotFoundProblem(), Headers: coreapi.NotFoundResponseHeaders{CacheControl: "no-store"}}}, nil
	}
	type resourcePin struct {
		Path      string
		SHA       string
		MediaType string
	}
	var pins struct {
		Assets []struct {
			Resource struct {
				Path      string `json:"path"`
				SHA       string `json:"sha256"`
				MediaType string `json:"mediaType"`
			} `json:"resource"`
		} `json:"assets"`
		Faqs []struct {
			Payload struct {
				Path      string `json:"path"`
				SHA       string `json:"sha256"`
				MediaType string `json:"mediaType"`
			} `json:"payload"`
		} `json:"faqs"`
		Apis []struct {
			Payload struct {
				Path      string `json:"path"`
				SHA       string `json:"sha256"`
				MediaType string `json:"mediaType"`
			} `json:"payload"`
		} `json:"apis"`
	}
	if json.Unmarshal(head.manifest, &pins) != nil {
		return nil, errors.New("publication manifest is not a JSON object")
	}
	published := []resourcePin{}
	for _, pin := range pins.Assets {
		published = append(published, resourcePin{pin.Resource.Path, pin.Resource.SHA, pin.Resource.MediaType})
	}
	for _, pin := range pins.Faqs {
		published = append(published, resourcePin{pin.Payload.Path, pin.Payload.SHA, pin.Payload.MediaType})
	}
	for _, pin := range pins.Apis {
		published = append(published, resourcePin{pin.Payload.Path, pin.Payload.SHA, pin.Payload.MediaType})
	}
	for _, pin := range published {
		if pin.Path != r.Params.Path {
			continue
		}
		body := head.files[pin.Path]
		return coreapi.GetPublicSitePublicationResource200JSONResponse{
			Headers: coreapi.GetPublicSitePublicationResource200ResponseHeaders{CacheControl: "no-store"},
			Body: coreapi.PublicationResourceContent{
				SiteId:        head.site,
				PublicationId: head.publication,
				BuildId:       head.build,
				Path:          pin.Path,
				MediaType:     pin.MediaType,
				ByteSize:      len(body),
				Sha256:        pin.SHA,
				Content:       base64.StdEncoding.EncodeToString(body),
			},
		}, nil
	}
	return coreapi.GetPublicSitePublicationResource404ApplicationProblemPlusJSONResponse{NotFoundApplicationProblemPlusJSONResponse: coreapi.NotFoundApplicationProblemPlusJSONResponse{Body: *publicNotFoundProblem(), Headers: coreapi.NotFoundResponseHeaders{CacheControl: "no-store"}}}, nil
}
