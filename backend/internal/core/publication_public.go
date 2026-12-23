package core

// P3-T010 public reader serving (ADR-028). These operations are anonymous by
// contract: the only consumer is the static site renderer plus any public HTTP
// path to an already-activated publication. They never re-resolve sources,
// never read editorial state and never fall back to a latest Asset version.
// Every request re-verifies the whole activation-head artifact, so a missing
// or corrupted object answers 503 instead of a degraded success.
import (
	"archive/zip"
	"container/list"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

var publicResourcePattern = regexp.MustCompile(`^[A-Za-z0-9_-]+(/[A-Za-z0-9_-]+)*\.[A-Za-z0-9]+$`)

const maxPublicHeadCacheEntries = 8

type publicHead struct {
	site, publication, build string
	restricted               bool
	objectKey                string
	cacheKey                 string
	manifest, theme          []byte
	archiveIndex             *publicationArchiveIndex
}

type publicHeadFlight struct {
	done chan struct{}
	head *publicHead
	err  error
}

type cachedPublicHead struct {
	key        string
	objectETag string
	objectSize int64
	head       *publicHead
}

type publicHeadLRU struct {
	mu         sync.Mutex
	maxEntries int
	order      *list.List
	entries    map[string]*list.Element
}

func newPublicHeadLRU(maxEntries int) *publicHeadLRU {
	if maxEntries < 1 {
		maxEntries = maxPublicHeadCacheEntries
	}
	return &publicHeadLRU{
		maxEntries: maxEntries,
		order:      list.New(),
		entries:    make(map[string]*list.Element, maxEntries),
	}
}

func (c *publicHeadLRU) get(key string) (cachedPublicHead, bool) {
	if c == nil {
		return cachedPublicHead{}, false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	elem, ok := c.entries[key]
	if !ok {
		return cachedPublicHead{}, false
	}
	c.order.MoveToFront(elem)
	return elem.Value.(cachedPublicHead), true
}

func (c *publicHeadLRU) evict(key string) {
	if c == nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if elem, ok := c.entries[key]; ok {
		c.order.Remove(elem)
		delete(c.entries, key)
	}
}

func (c *publicHeadLRU) put(item cachedPublicHead) {
	if c == nil || item.head == nil || item.key == "" {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if elem, ok := c.entries[item.key]; ok {
		elem.Value = item
		c.order.MoveToFront(elem)
		return
	}
	for c.order.Len() >= c.maxEntries {
		oldest := c.order.Back()
		if oldest == nil {
			break
		}
		evicted := oldest.Value.(cachedPublicHead)
		delete(c.entries, evicted.key)
		c.order.Remove(oldest)
	}
	c.entries[item.key] = c.order.PushFront(item)
}

func (a *API) ensurePublicHeadCache() *publicHeadLRU {
	a.publicHeadOnce.Do(func() {
		if a.publicHeadCache == nil {
			a.publicHeadCache = newPublicHeadLRU(maxPublicHeadCacheEntries)
		}
	})
	return a.publicHeadCache
}

func ifNoneMatchMatchesPublic(headerVal, etag string) bool {
	if strings.TrimSpace(headerVal) == "" || etag == "" {
		return false
	}
	for _, part := range strings.Split(headerVal, ",") {
		tag := strings.TrimSpace(part)
		if tag == "*" || tag == etag || tag == "W/"+etag {
			return true
		}
	}
	return false
}

type publicResource304Response struct {
	ETag         string
	CacheControl string
}

func (r publicResource304Response) VisitGetPublicSitePublicationResourceResponse(w http.ResponseWriter) error {
	if r.ETag != "" {
		w.Header().Set("ETag", r.ETag)
	}
	if r.CacheControl != "" {
		w.Header().Set("Cache-Control", r.CacheControl)
	}
	w.WriteHeader(http.StatusNotModified)
	return nil
}

type publicResourceRawResponse struct {
	MediaType    string
	SHA256       string
	ETag         string
	CacheControl string
	Length       int64
	Body         []byte
	Stream       io.ReadCloser
}

func (r publicResourceRawResponse) VisitGetPublicSitePublicationResourceResponse(w http.ResponseWriter) error {
	if r.Stream != nil {
		defer func() { _ = r.Stream.Close() }()
	}
	if r.MediaType != "" {
		w.Header().Set("Content-Type", r.MediaType)
	} else {
		w.Header().Set("Content-Type", "application/octet-stream")
	}
	if r.ETag != "" {
		w.Header().Set("ETag", r.ETag)
	}
	if r.CacheControl != "" {
		w.Header().Set("Cache-Control", r.CacheControl)
	}
	if r.SHA256 != "" {
		w.Header().Set("X-DocFabric-Sha256", r.SHA256)
	}
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if r.Length >= 0 {
		w.Header().Set("Content-Length", strconv.FormatInt(r.Length, 10))
	}
	w.WriteHeader(http.StatusOK)
	if r.Body != nil {
		_, err := w.Write(r.Body)
		return err
	}
	if r.Stream != nil {
		_, err := io.Copy(w, r.Stream)
		return err
	}
	return nil
}

type publicResourceRangeResponse struct {
	Req       *http.Request
	Total     int64
	Headers   map[string]string
	OpenRange func(ctx context.Context, offset, length int64) (io.ReadCloser, error)
}

func (r publicResourceRangeResponse) VisitGetPublicSitePublicationResourceResponse(w http.ResponseWriter) error {
	return writeByteRangeResponse(w, r.Req, r.Total, r.Headers, r.OpenRange)
}

func publicResourceSecurityHeaders(mediaType, filename, extension, previewKind, sha, etag, cacheControl string, forceDownload, isFile, isBoardAsset bool) map[string]string {
	normExt := strings.ToLower(strings.TrimSpace(extension))
	if normExt == "" && filename != "" {
		normExt = strings.ToLower(filepath.Ext(filename))
	}
	if normExt == "" {
		normExt = strings.ToLower(filepath.Ext(strings.TrimSpace(mediaType)))
	}
	headers := map[string]string{
		"Cache-Control":          cacheControl,
		"ETag":                   etag,
		"X-DocFabric-Sha256":     sha,
		"X-Content-Type-Options": "nosniff",
	}
	mustAttach := forceDownload || forceAttachmentExtensions[normExt] ||
		(isFile && (previewKind == "download" || previewKind == ""))
	// Force safe MIME & Content-Disposition: attachment + sandbox CSP for
	// non-previewable files, active web/script types, or explicit downloads.
	if mustAttach {
		if mediaType == "" || isFile || forceAttachmentExtensions[normExt] {
			headers["Content-Type"] = "application/octet-stream"
		} else {
			headers["Content-Type"] = mediaType
		}
		targetName := filename
		if targetName == "" {
			targetName = "download"
		}
		headers["Content-Disposition"] = fileAttachmentDisposition(targetName)
		headers["Content-Security-Policy"] = "sandbox"
		return headers
	}
	if isFile && previewKind == "text" {
		headers["Content-Type"] = "text/plain; charset=utf-8"
		headers["Content-Security-Policy"] = "sandbox"
		return headers
	}
	if mediaType != "" {
		headers["Content-Type"] = mediaType
	} else {
		headers["Content-Type"] = "application/octet-stream"
	}
	if isFile || isBoardAsset || strings.HasPrefix(strings.ToLower(mediaType), "image/svg+xml") {
		headers["Content-Security-Policy"] = "sandbox"
	}
	return headers
}

func prefersBinaryStream(ctx context.Context) bool {
	if publicResourceDownloadFrom(ctx) || publicResourceRangeFrom(ctx) != "" {
		return true
	}
	if strings.EqualFold(publicResourceFormatFrom(ctx), "raw") {
		return true
	}
	return acceptHeaderPrefersBinary(publicResourceAcceptFrom(ctx))
}

func acceptHeaderPrefersBinary(accept string) bool {
	accept = strings.ToLower(strings.TrimSpace(accept))
	if accept == "" || accept == "*/*" {
		return false
	}
	jsonPos := -1
	binPos := -1
	for i, part := range strings.Split(accept, ",") {
		media := strings.TrimSpace(strings.SplitN(part, ";", 2)[0])
		if media == "application/json" || media == "text/json" {
			if jsonPos < 0 {
				jsonPos = i
			}
		} else if media == "application/octet-stream" {
			if binPos < 0 {
				binPos = i
			}
		}
	}
	if binPos < 0 {
		return false
	}
	return jsonPos < 0 || binPos < jsonPos
}

func (a *API) loadPublicHeadSingleFlight(ctx context.Context, cacheKey string, loadFn func() (*publicHead, error)) (*publicHead, error) {
	a.publicHeadFlightMu.Lock()
	if a.publicHeadFlights == nil {
		a.publicHeadFlights = make(map[string]*publicHeadFlight)
	}
	if flight, ok := a.publicHeadFlights[cacheKey]; ok {
		a.publicHeadFlightMu.Unlock()
		select {
		case <-flight.done:
			return flight.head, flight.err
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	flight := &publicHeadFlight{done: make(chan struct{})}
	a.publicHeadFlights[cacheKey] = flight
	a.publicHeadFlightMu.Unlock()

	head, err := loadFn()
	flight.head = head
	flight.err = err
	close(flight.done)

	a.publicHeadFlightMu.Lock()
	delete(a.publicHeadFlights, cacheKey)
	a.publicHeadFlightMu.Unlock()

	return head, err
}

func publicNotFoundProblem() *coreapi.NotFoundProblem {
	return &coreapi.NotFoundProblem{Code: "NOT_FOUND", Status: 404, Title: "Resource unavailable", TraceId: newTraceID(), Type: coreapi.UrnDocfabricProblemNotFound}
}

func publicStorageProblem() *publicUnavailable {
	return &publicUnavailable{Body: coreapi.StorageUnavailableProblem{Code: "STORAGE_UNAVAILABLE", Status: 503, Title: "Object storage unavailable", TraceId: newTraceID(), Type: coreapi.UrnDocfabricProblemStorageUnavailable}}
}

// publicUnavailable carries the contract's 503 problem shape through helper
// returns; the generated problem structs do not implement error themselves.
type publicUnavailable struct {
	Body coreapi.StorageUnavailableProblem
}

func (e *publicUnavailable) Error() string { return "public reader artifact unavailable" }

func publicMalformedProblem() coreapi.BadRequestProblem {
	var union coreapi.BadRequestProblem
	_ = union.FromMalformedProblem(coreapi.MalformedProblem{Code: "MALFORMED_REQUEST", Status: 400, Title: "Malformed request", TraceId: newTraceID(), Type: coreapi.UrnDocfabricProblemMalformedRequest})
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
	// The activation head serves the immutable manifest bytes directly; the
	// artifact's manifest.json must be the same JSON object.
	artifactManifest := manifest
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
		Drawings []struct {
			DrawingID string `json:"drawingId"`
			Version   int    `json:"version"`
			Resource  struct {
				Path      string `json:"path"`
				SHA       string `json:"sha256"`
				MediaType string `json:"mediaType"`
			} `json:"resource"`
		} `json:"drawings"`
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
		// The stored manifest is unreadable: that is an integrity gap in the
		// activation artifact, not an anonymous "site does not exist" 404.
		return nil, publicStorageProblem()
	}
	// P7-T004: public mode is unchanged; a restricted-mode publication serves
	// the same frozen artifact only to a live authorized Project principal.
	restricted := false
	switch m.Site.Access.Mode {
	case "public":
	case "restricted":
		restricted = true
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
	// Release DB connection immediately before any object storage network I/O or
	// ZIP verification so slow S3 reads never hold PostgreSQL transactions open.
	_ = tx.Rollback(ctx)
	if a.storage == nil || size < 1 || (a.publicationMaxBytes > 0 && size > a.publicationMaxBytes) || media != "application/zip" {
		return nil, publicStorageProblem()
	}
	cacheKey := *build + ":" + sha
	cache := a.ensurePublicHeadCache()
	if cached, ok := cache.get(cacheKey); ok {
		etag, objSize, statErr := a.storage.StatMeta(ctx, key)
		if statErr != nil {
			cache.evict(cacheKey)
			return nil, publicStorageProblem()
		}
		if etag != "" && cached.objectETag != "" && etag == cached.objectETag && objSize == cached.objectSize {
			hit := *cached.head
			hit.restricted = restricted
			return &hit, nil
		}
		cache.evict(cacheKey)
	}
	pubID := *publication
	buildID := *build
	loaded, flightErr := a.loadPublicHeadSingleFlight(ctx, cacheKey, func() (*publicHead, error) {
		idx, verifyErr := verifyAndIndexPublicationArchive(ctx, a.storage, key, sha, size, a.publicationMaxBytes, manifest, theme)
		if verifyErr != nil {
			cache.evict(cacheKey)
			return nil, publicStorageProblem()
		}
		head := &publicHead{
			site:         site,
			publication:  pubID,
			build:        buildID,
			objectKey:    key,
			cacheKey:     cacheKey,
			manifest:     manifest,
			theme:        theme,
			archiveIndex: idx,
		}
		if etag, objSize, statErr := a.storage.StatMeta(ctx, key); statErr == nil && etag != "" {
			cache.put(cachedPublicHead{
				key:        cacheKey,
				objectETag: etag,
				objectSize: objSize,
				head:       head,
			})
		}
		return head, nil
	})
	if flightErr != nil {
		return nil, flightErr
	}
	hit := *loaded
	hit.restricted = restricted
	return &hit, nil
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
		return coreapi.GetPublicSitePublication503ApplicationProblemPlusJSONResponse{StorageUnavailableApplicationProblemPlusJSONResponse: coreapi.StorageUnavailableApplicationProblemPlusJSONResponse{Body: publicStorageProblem().Body, Headers: coreapi.StorageUnavailableResponseHeaders{CacheControl: "no-store"}}}, nil
	}
	var theme coreapi.ThemeTokenSet
	if json.Unmarshal(head.theme, &theme) != nil {
		return coreapi.GetPublicSitePublication503ApplicationProblemPlusJSONResponse{StorageUnavailableApplicationProblemPlusJSONResponse: coreapi.StorageUnavailableApplicationProblemPlusJSONResponse{Body: publicStorageProblem().Body, Headers: coreapi.StorageUnavailableResponseHeaders{CacheControl: "no-store"}}}, nil
	}
	body := coreapi.PublicSitePublication{
		SiteId:         head.site,
		PublicationId:  head.publication,
		BuildId:        head.build,
		Manifest:       manifest,
		EffectiveTheme: theme,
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
		Path         string
		SHA          string
		MediaType    string
		Filename     string
		Extension    string
		PreviewKind  string
		IsFile       bool
		IsBoardAsset bool
	}
	var pins struct {
		Assets []struct {
			Name     string `json:"name"`
			Resource struct {
				Path      string `json:"path"`
				SHA       string `json:"sha256"`
				MediaType string `json:"mediaType"`
			} `json:"resource"`
		} `json:"assets"`
		Drawings []struct {
			DrawingID string `json:"drawingId"`
			Version   int    `json:"version"`
			Resource  struct {
				Path      string `json:"path"`
				SHA       string `json:"sha256"`
				MediaType string `json:"mediaType"`
			} `json:"resource"`
		} `json:"drawings"`
		Files []struct {
			OriginalFilename string `json:"originalFilename"`
			Extension        string `json:"extension"`
			MediaType        string `json:"mediaType"`
			PreviewKind      string `json:"previewKind"`
			Resource         struct {
				Path      string `json:"path"`
				SHA       string `json:"sha256"`
				MediaType string `json:"mediaType"`
			} `json:"resource"`
		} `json:"files"`
		Boards []struct {
			Title string `json:"title"`
			SVG   struct {
				Path      string `json:"path"`
				SHA       string `json:"sha256"`
				MediaType string `json:"mediaType"`
			} `json:"svg"`
			PNG *struct {
				Path      string `json:"path"`
				SHA       string `json:"sha256"`
				MediaType string `json:"mediaType"`
			} `json:"png"`
		} `json:"boards"`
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
		return coreapi.GetPublicSitePublicationResource503ApplicationProblemPlusJSONResponse{StorageUnavailableApplicationProblemPlusJSONResponse: coreapi.StorageUnavailableApplicationProblemPlusJSONResponse{Body: publicStorageProblem().Body, Headers: coreapi.StorageUnavailableResponseHeaders{CacheControl: "no-store"}}}, nil
	}
	published := []resourcePin{}
	seenPaths := map[string]bool{}
	addPin := func(pin resourcePin) {
		if pin.Path == "" || seenPaths[pin.Path] {
			return
		}
		seenPaths[pin.Path] = true
		published = append(published, pin)
	}
	for _, pin := range pins.Assets {
		addPin(resourcePin{Path: pin.Resource.Path, SHA: pin.Resource.SHA, MediaType: pin.Resource.MediaType, Filename: pin.Name})
	}
	// Publication V3 frozen drawings, files and boards are reader resources:
	// register them all while deduplicating shared multi-locale paths.
	for _, pin := range pins.Files {
		mt := pin.MediaType
		if mt == "" {
			mt = pin.Resource.MediaType
		}
		addPin(resourcePin{
			Path: pin.Resource.Path, SHA: pin.Resource.SHA, MediaType: mt,
			Filename: pin.OriginalFilename, Extension: pin.Extension,
			PreviewKind: pin.PreviewKind, IsFile: true,
		})
	}
	for _, pin := range pins.Boards {
		base := sanitizeOriginalFilename(pin.Title)
		if base == "" || base == "file" {
			base = "board"
		}
		addPin(resourcePin{
			Path: pin.SVG.Path, SHA: pin.SVG.SHA, MediaType: pin.SVG.MediaType,
			Filename: base + ".svg", Extension: ".svg", IsBoardAsset: true,
		})
		if pin.PNG != nil {
			addPin(resourcePin{
				Path: pin.PNG.Path, SHA: pin.PNG.SHA, MediaType: pin.PNG.MediaType,
				Filename: base + ".png", Extension: ".png", IsBoardAsset: true,
			})
		}
	}
	for _, pin := range pins.Drawings {
		addPin(resourcePin{Path: pin.Resource.Path, SHA: pin.Resource.SHA, MediaType: pin.Resource.MediaType, IsBoardAsset: true})
	}
	for _, pin := range pins.Faqs {
		addPin(resourcePin{Path: pin.Payload.Path, SHA: pin.Payload.SHA, MediaType: pin.Payload.MediaType})
	}
	for _, pin := range pins.Apis {
		addPin(resourcePin{Path: pin.Payload.Path, SHA: pin.Payload.SHA, MediaType: pin.Payload.MediaType})
	}
	for _, pin := range published {
		if pin.Path != r.Params.Path {
			continue
		}
		etag := `"` + pin.SHA + `"`
		cacheControl := "public, max-age=60"
		if head.restricted {
			cacheControl = "no-store"
		}
		rangeHeader := publicResourceRangeFrom(ctx)
		forceDownload := publicResourceDownloadFrom(ctx)
		if rangeHeader == "" && !forceDownload && ifNoneMatchMatchesPublic(ifNoneMatchFrom(ctx), etag) {
			return publicResource304Response{
				ETag:         etag,
				CacheControl: cacheControl,
			}, nil
		}
		entry, hasEntry := head.archiveIndex.entries[pin.Path]
		if prefersBinaryStream(ctx) && hasEntry && entry.method == zip.Store {
			// Direct O(1) memory byte-range read from S3/RustFS for zip.Store entries.
			req := publicResourceRequestFrom(ctx)
			if req == nil {
				req, _ = http.NewRequestWithContext(ctx, http.MethodGet, "/", nil)
				if rangeHeader != "" {
					req.Header.Set("Range", rangeHeader)
				}
			}
			filename := pin.Filename
			if filename == "" {
				filename = filepath.Base(pin.Path)
			}
			headers := publicResourceSecurityHeaders(
				pin.MediaType, filename, pin.Extension, pin.PreviewKind,
				pin.SHA, etag, cacheControl, forceDownload, pin.IsFile, pin.IsBoardAsset,
			)
			if head.restricted {
				headers["Vary"] = "Cookie, Authorization"
			}
			return publicResourceRangeResponse{
				Req:     req,
				Total:   entry.uncompressedSize,
				Headers: headers,
				OpenRange: func(openCtx context.Context, offset, length int64) (io.ReadCloser, error) {
					if length == 0 {
						return io.NopCloser(strings.NewReader("")), nil
					}
					return a.storage.GetRange(openCtx, head.objectKey, entry.dataOffset+offset, length)
				},
			}, nil
		}
		rc, bodyLen, inlineBytes, openErr := head.archiveIndex.openVerifiedEntry(ctx, a.storage, head.objectKey, pin.Path, pin.SHA)
		if openErr != nil {
			a.ensurePublicHeadCache().evict(head.cacheKey)
			return coreapi.GetPublicSitePublicationResource503ApplicationProblemPlusJSONResponse{StorageUnavailableApplicationProblemPlusJSONResponse: coreapi.StorageUnavailableApplicationProblemPlusJSONResponse{Body: publicStorageProblem().Body, Headers: coreapi.StorageUnavailableResponseHeaders{CacheControl: "no-store"}}}, nil
		}
		if prefersBinaryStream(ctx) {
			if inlineBytes != nil {
				_ = rc.Close()
				return publicResourceRawResponse{
					MediaType:    pin.MediaType,
					SHA256:       pin.SHA,
					ETag:         etag,
					CacheControl: cacheControl,
					Length:       int64(len(inlineBytes)),
					Body:         inlineBytes,
				}, nil
			}
			return publicResourceRawResponse{
				MediaType:    pin.MediaType,
				SHA256:       pin.SHA,
				ETag:         etag,
				CacheControl: cacheControl,
				Length:       bodyLen,
				Stream:       rc,
			}, nil
		}
		body := inlineBytes
		if body == nil {
			var readErr error
			body, readErr = io.ReadAll(rc)
			_ = rc.Close()
			if readErr != nil {
				a.ensurePublicHeadCache().evict(head.cacheKey)
				return coreapi.GetPublicSitePublicationResource503ApplicationProblemPlusJSONResponse{StorageUnavailableApplicationProblemPlusJSONResponse: coreapi.StorageUnavailableApplicationProblemPlusJSONResponse{Body: publicStorageProblem().Body, Headers: coreapi.StorageUnavailableResponseHeaders{CacheControl: "no-store"}}}, nil
			}
		} else {
			_ = rc.Close()
		}
		return coreapi.GetPublicSitePublicationResource200JSONResponse{
			Headers: coreapi.GetPublicSitePublicationResource200ResponseHeaders{
				CacheControl: cacheControl,
				ETag:         etag,
			},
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
