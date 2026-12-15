package core

// P3-T010 public reader serving (ADR-028). These operations are anonymous by
// contract: the only consumer is the static site renderer plus any public HTTP
// path to an already-activated publication. They never re-resolve sources,
// never read editorial state and never fall back to a latest Asset version.
// Every request re-verifies the whole activation-head artifact, so a missing
// or corrupted object answers 503 instead of a degraded success.
import (
	"container/list"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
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

type objectStatMetaStore interface {
	StatMeta(ctx context.Context, key string) (string, int64, error)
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

func prefersBinaryStream(ctx context.Context) bool {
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
	statStore, hasStat := a.storage.(objectStatMetaStore)
	if hasStat {
		if cached, ok := cache.get(cacheKey); ok {
			etag, objSize, statErr := statStore.StatMeta(ctx, key)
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
		if hasStat {
			if etag, objSize, statErr := statStore.StatMeta(ctx, key); statErr == nil && etag != "" {
				cache.put(cachedPublicHead{
					key:        cacheKey,
					objectETag: etag,
					objectSize: objSize,
					head:       head,
				})
			}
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
	for _, pin := range pins.Assets {
		published = append(published, resourcePin{pin.Resource.Path, pin.Resource.SHA, pin.Resource.MediaType})
	}
	// Publication V3 frozen drawings are reader resources exactly like assets:
	// the site-renderer fetches them through this endpoint, so omitting them here
	// left every drawing 404 to readers even though the manifest pinned it.
	for _, pin := range pins.Drawings {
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
		etag := `"` + pin.SHA + `"`
		if ifNoneMatchMatchesPublic(ifNoneMatchFrom(ctx), etag) {
			cacheControl := "public, max-age=60"
			if head.restricted {
				cacheControl = "no-store"
			}
			return publicResource304Response{
				ETag:         etag,
				CacheControl: cacheControl,
			}, nil
		}
		cacheControl := "public, max-age=60"
		if head.restricted {
			cacheControl = "no-store"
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
