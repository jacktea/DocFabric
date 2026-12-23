package worker

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"sort"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/publicationcontract"
	"github.com/jacktea/DocFabric/backend/internal/storage"
)

const CoreChangeEventType = "core.change.v1"
const buildConsumer = "publication-builder-v1"

var resourcePath = regexp.MustCompile(`^assets/[A-Za-z0-9][A-Za-z0-9_-]{0,127}/v[1-9][0-9]*\.[a-z0-9]+$`)
var drawingResourcePath = regexp.MustCompile(`^assets/drawings/[A-Za-z0-9][A-Za-z0-9_-]{0,127}-v[1-9][0-9]*\.svg$`)
var drawingPNGResourcePath = regexp.MustCompile(`^assets/drawings/[A-Za-z0-9][A-Za-z0-9_-]{0,127}-v[1-9][0-9]*\.png$`)
var fileResourcePath = regexp.MustCompile(`^files/[A-Za-z0-9][A-Za-z0-9_-]{0,127}/v[1-9][0-9]*\.[a-z0-9]+$`)
var faqResourcePath = regexp.MustCompile(`^faqs/[A-Za-z0-9][A-Za-z0-9_-]{0,127}/r[1-9][0-9]*-[A-Za-z0-9-]+\.json$`)
var apiResourcePath = regexp.MustCompile(`^apis/[A-Za-z0-9][A-Za-z0-9_-]{0,127}/r[1-9][0-9]*-[A-Za-z0-9-]+\.json$`)
var resourceHash = regexp.MustCompile(`^[a-f0-9]{64}$`)

type buildThemeAsset struct {
	AssetID      string `json:"assetId"`
	Version      int    `json:"version"`
	ResourcePath string `json:"resourcePath"`
}

type buildManifest struct {
	Schema        string `json:"schema"`
	Version       int    `json:"version"`
	PublicationID string `json:"publicationId"`
	Site          struct {
		SiteID    string `json:"siteId"`
		ProjectID string `json:"projectId"`
	} `json:"site"`
	Theme struct {
		Appearance *struct {
			Logo     *buildThemeAsset `json:"logo"`
			DarkLogo *buildThemeAsset `json:"darkLogo"`
			Favicon  *buildThemeAsset `json:"favicon"`
		} `json:"appearance"`
	} `json:"theme"`
	Assets []struct {
		AssetID  string `json:"assetId"`
		Version  int    `json:"version"`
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
		DocumentID string `json:"documentId"`
		Version    int    `json:"version"`
		Extension  string `json:"extension"`
		ByteSize   int64  `json:"byteSize"`
		Resource   struct {
			Path      string `json:"path"`
			SHA       string `json:"sha256"`
			MediaType string `json:"mediaType"`
		} `json:"resource"`
	} `json:"files"`
	Boards []struct {
		DocumentID     string `json:"documentId"`
		Version        int    `json:"version"`
		DrawingID      string `json:"drawingId"`
		DrawingVersion int    `json:"drawingVersion"`
		SVG            struct {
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
	APIs []struct {
		ApiDefinitionID    string `json:"apiDefinitionId"`
		DefinitionRevision int64  `json:"definitionRevision"`
		Locale             struct {
			Target string `json:"target"`
		} `json:"locale"`
		Payload struct {
			Path      string `json:"path"`
			SHA       string `json:"sha256"`
			MediaType string `json:"mediaType"`
		} `json:"payload"`
	} `json:"apis"`
	FAQs []struct {
		FaqID  string `json:"faqId"`
		Locale struct {
			Target string `json:"target"`
		} `json:"locale"`
		Payload struct {
			Path      string `json:"path"`
			SHA       string `json:"sha256"`
			MediaType string `json:"mediaType"`
		} `json:"payload"`
	} `json:"faqs"`
}

type buildCommand struct {
	ID        string `json:"id"`
	EventType string `json:"eventType"`
	ProjectID string `json:"projectId"`
	ActorID   string `json:"actorId"`
	Operation string `json:"operation"`
	Change    string `json:"change"`
	Target    struct {
		Kind string `json:"kind"`
		ID   string `json:"id"`
	} `json:"target"`
	Versions struct {
		Metadata string `json:"metadataVersion"`
	} `json:"versions"`
}

func parseBuildCommand(event Event) (buildCommand, bool) {
	var envelope buildCommand
	if json.Unmarshal(event.Payload, &envelope) != nil || event.Type != CoreChangeEventType || envelope.ID != event.ID || envelope.EventType != event.Type || envelope.ProjectID != event.ProjectID || envelope.Target.ID != event.AggregateID || envelope.Target.Kind != "publication_build" || envelope.Operation != "publication-build-create" || envelope.Change != "created" {
		return envelope, false
	}

	return envelope, true
}

// PublicationBuildHandler processes only admitted build commands with no fixed
// archive ceiling. It never acknowledges unrelated Core changes. Session
// advisory locking spans committed visible stages; a lost process releases the
// lock and redelivery safely resumes. The final artifact + terminal state +
// event-ID inbox commit together. The outer Outbox claim may commit later: a
// crash in that gap replays the durable inbox.
func PublicationBuildHandler(pool *pgxpool.Pool, store core.ObjectStore) Handler {
	return PublicationBuildHandlerWithMaxBytes(pool, store, 0)
}

// PublicationBuildHandlerWithMaxBytes constructs the build handler with an
// optional maximum archive size in bytes (0 means unlimited).
func PublicationBuildHandlerWithMaxBytes(pool *pgxpool.Pool, store core.ObjectStore, maxBytes int64) Handler {
	return publicationBuildHandlerWithMaxBytes(pool, store, maxBytes, nil)
}

// PublicationBuildHandlerWithMetrics builds the handler with optional
// publication_builds_total and publication_build_duration_seconds recording.
func PublicationBuildHandlerWithMetrics(pool *pgxpool.Pool, store core.ObjectStore, maxBytes int64, metrics *WorkerMetrics) Handler {
	return publicationBuildHandlerWithMaxBytes(pool, store, maxBytes, metrics)
}

func publicationBuildHandlerWithMaxBytes(pool *pgxpool.Pool, store core.ObjectStore, maxBytes int64, metrics *WorkerMetrics) Handler {
	return func(ctx context.Context, event Event) (retErr error) {
		started := time.Now()
		outcome := "error"
		defer func() {
			if metrics != nil {
				metrics.RecordPublicationBuild(outcome, time.Since(started))
			}
		}()
		envelope, ok := parseBuildCommand(event)
		if !ok {
			return errors.New("no business consumer for this Core event")
		}
		conn, err := pool.Acquire(ctx)
		if err != nil {
			return err
		}
		defer conn.Release()
		id := envelope.Target.ID
		if _, err = conn.Exec(ctx, `SELECT pg_advisory_lock(hashtextextended($1,0))`, id); err != nil {
			return err
		}
		defer func() {
			unlockCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			if _, e := conn.Exec(unlockCtx, `SELECT pg_advisory_unlock(hashtextextended($1,0))`, id); e != nil {
				_ = conn.Conn().Close(unlockCtx)
			}
		}()
		var done bool
		if err = conn.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM publication_build_inbox WHERE consumer=$1 AND event_id=$2)`, buildConsumer, event.ID).Scan(&done); err != nil {
			return err
		}
		if done {
			outcome = "succeeded"
			return nil
		}
		var publication, site, project, actor, token, state string
		var manifest, theme []byte
		err = conn.QueryRow(ctx, `SELECT b.publication_id,b.site_id,b.project_id,b.created_by,b.metadata_version,b.state,p.manifest,p.effective_theme
  FROM publication_builds b JOIN publications p ON p.id=b.publication_id WHERE b.id=$1`, id).Scan(&publication, &site, &project, &actor, &token, &state, &manifest, &theme)
		if err != nil {
			return err
		}
		if project != envelope.ProjectID || actor != envelope.ActorID || token != envelope.Versions.Metadata {
			return errors.New("build event identity mismatch")
		}
		if state == "succeeded" || state == "failed" {
			return errors.New("terminal build missing its consumer inbox")
		}
		stage := func(next string) error {
			_, e := conn.Exec(ctx, `UPDATE publication_builds SET state=$2,updated_at=clock_timestamp(),history=history||jsonb_build_array(jsonb_build_object('state',$2::text,'at',clock_timestamp())) WHERE id=$1`, id, next)
			return e
		}
		// Completed business failures are persisted and acknowledged; explicit retry
		// creates a new linked candidate. Database/claim failures use Outbox backoff.
		finish := func(code, key, sha string, size int64) error {
			err := core.FinalizePublicationBuild(ctx, pool, conn, store, core.FinalizePublicationBuildInput{
				BuildID:       id,
				PublicationID: publication,
				SiteID:        site,
				ActorID:       actor,
				FailureCode:   code,
				ArtifactKey:   key,
				ArtifactSHA:   sha,
				ArtifactSize:  size,
				Manifest:      manifest,
				Theme:         theme,
				OnFailedTx: func(ctx context.Context, tx pgx.Tx, failCode string) {
					// ADR-071/P3-T065: a terminal business failure emits one
					// site.build_failed notification in this same transaction. The
					// emission runs in a savepoint so a notification failure cannot
					// roll back the failed terminal state.
					emitSiteBuildFailedEventIsolated(ctx, tx, id, project, site, publication, actor)
				},
				OnBeforeCommitTx: func(ctx context.Context, tx pgx.Tx, _ bool, _ string) error {
					_, e := tx.Exec(ctx, `INSERT INTO publication_build_inbox(consumer,event_id,build_id) VALUES($1,$2,$3)`, buildConsumer, event.ID, id)
					return e
				},
			})
			if err == nil {
				if code == "" {
					outcome = "succeeded"
				} else {
					outcome = "failed"
				}
			}
			return err
		}
		tx, err := conn.Begin(ctx)
		if err != nil {
			return err
		}
		code, err := core.BuildAdmission(ctx, tx, actor, site, publication)
		_ = tx.Rollback(ctx)
		if err != nil {
			return err
		}
		if code != "" {
			return finish(code, "", "", 0)
		}
		if err = stage("resolving"); err != nil {
			return err
		}
		var m buildManifest
		if json.Unmarshal(manifest, &m) != nil || m.Schema != "publication" || (m.Version != 1 && m.Version != 2 && m.Version != 3) || m.PublicationID != publication || m.Site.SiteID != site || m.Site.ProjectID != project || m.Assets == nil {
			return finish("SNAPSHOT_INVALID", "", "", 0)
		}
		if err = stage("validating"); err != nil {
			return err
		}
		if len(manifest) < 1 || len(theme) < 1 {
			return finish("SNAPSHOT_INVALID", "", "", 0)
		}
		type buildArchiveEntry struct {
			path      string
			sha       string
			size      int64
			inline    []byte
			objectKey string
		}
		seenMedia := map[string]string{
			"manifest.json":        "application/json",
			"effective-theme.json": "application/json",
		}
		entries := []buildArchiveEntry{
			{path: "effective-theme.json", sha: buildDigest(theme), size: int64(len(theme)), inline: theme},
			{path: "manifest.json", sha: buildDigest(manifest), size: int64(len(manifest)), inline: manifest},
		}
		// Validation only needs the manifest, theme and FAQ/API payload bytes;
		// asset/drawing bytes stream straight into the single archive file.
		validationFiles := map[string][]byte{"manifest.json": manifest, "effective-theme.json": theme}

		assetWants := make([]buildWant, 0, len(m.Assets))
		for _, a := range m.Assets {
			r := a.Resource
			if _, dup := seenMedia[r.Path]; dup || r.Path != core.PublicationAssetPath(a.AssetID, int64(a.Version), r.MediaType) || a.Version < 1 || !resourcePath.MatchString(r.Path) || !resourceHash.MatchString(r.SHA) || r.MediaType == "" {
				return finish("SNAPSHOT_INVALID", "", "", 0)
			}
			seenMedia[r.Path] = r.MediaType
			assetWants = append(assetWants, buildWant{id: a.AssetID, version: a.Version})
		}
		assetMetas, err := loadAssetVersionMetas(ctx, conn, project, assetWants)
		if err != nil {
			return err
		}
		for _, a := range m.Assets {
			r := a.Resource
			meta, ok := assetMetas[fmt.Sprintf("%s\x00%d", a.AssetID, a.Version)]
			if !ok {
				return finish("RESOURCE_UNAVAILABLE", "", "", 0)
			}
			if meta.sha != r.SHA || meta.media != r.MediaType || meta.size < 1 || meta.size > 8<<20 {
				slog.Default().Warn("publication build asset metadata mismatch",
					"build_id", id, "path", r.Path, "meta_sha", meta.sha, "want_sha", r.SHA, "size", meta.size)
				return finish("RESOURCE_INTEGRITY", "", "", 0)
			}
			if store == nil {
				return finish("RESOURCE_UNAVAILABLE", "", "", 0)
			}
			entries = append(entries, buildArchiveEntry{
				path: r.Path, sha: meta.sha, size: meta.size, objectKey: meta.objectKey,
			})
		}
		drawingWants := make([]buildWant, 0, len(m.Drawings)+len(m.Boards))
		seenDrawingEntry := map[string]bool{}
		seenDrawingSHA := map[string]string{}
		for _, d := range m.Drawings {
			r := d.Resource
			if _, dup := seenMedia[r.Path]; dup || d.Version < 1 || r.Path != core.PublicationDrawingPath(d.DrawingID, int64(d.Version)) || !drawingResourcePath.MatchString(r.Path) || !resourceHash.MatchString(r.SHA) || r.MediaType != "image/svg+xml" {
				return finish("SNAPSHOT_INVALID", "", "", 0)
			}
			seenMedia[r.Path] = r.MediaType
			seenDrawingSHA[r.Path] = r.SHA
			seenDrawingEntry[r.Path] = true
			drawingWants = append(drawingWants, buildWant{id: d.DrawingID, version: d.Version})
		}
		pngWants := make([]buildWant, 0, len(m.Boards))
		seenPNGEntry := map[string]bool{}
		seenPNGSHA := map[string]string{}
		for _, b := range m.Boards {
			if b.Version < 1 || b.DrawingVersion < 1 ||
				b.SVG.Path != core.PublicationDrawingPath(b.DrawingID, int64(b.DrawingVersion)) ||
				!drawingResourcePath.MatchString(b.SVG.Path) || !resourceHash.MatchString(b.SVG.SHA) || b.SVG.MediaType != "image/svg+xml" {
				return finish("SNAPSHOT_INVALID", "", "", 0)
			}
			if prevMedia, dup := seenMedia[b.SVG.Path]; dup {
				if prevMedia != b.SVG.MediaType || seenDrawingSHA[b.SVG.Path] != b.SVG.SHA {
					return finish("SNAPSHOT_INVALID", "", "", 0)
				}
			} else {
				seenMedia[b.SVG.Path] = b.SVG.MediaType
				seenDrawingSHA[b.SVG.Path] = b.SVG.SHA
			}
			if !seenDrawingEntry[b.SVG.Path] {
				seenDrawingEntry[b.SVG.Path] = true
				drawingWants = append(drawingWants, buildWant{id: b.DrawingID, version: b.DrawingVersion})
			}
			if b.PNG != nil {
				p := b.PNG
				if p.Path != core.PublicationDrawingPNGPath(b.DrawingID, int64(b.DrawingVersion)) ||
					!drawingPNGResourcePath.MatchString(p.Path) || !resourceHash.MatchString(p.SHA) || p.MediaType == "" {
					return finish("SNAPSHOT_INVALID", "", "", 0)
				}
				if prevMedia, dup := seenMedia[p.Path]; dup {
					if prevMedia != p.MediaType || seenPNGSHA[p.Path] != p.SHA {
						return finish("SNAPSHOT_INVALID", "", "", 0)
					}
				} else {
					seenMedia[p.Path] = p.MediaType
					seenPNGSHA[p.Path] = p.SHA
				}
				if !seenPNGEntry[p.Path] {
					seenPNGEntry[p.Path] = true
					pngWants = append(pngWants, buildWant{id: b.DrawingID, version: b.DrawingVersion})
				}
			}
		}
		drawingMetas, err := loadDrawingVersionMetas(ctx, conn, project, drawingWants)
		if err != nil {
			return err
		}
		pngMetas, err := loadDrawingPNGMetas(ctx, conn, project, pngWants)
		if err != nil {
			return err
		}
		addedArchivePath := map[string]bool{}
		for _, d := range m.Drawings {
			r := d.Resource
			if addedArchivePath[r.Path] {
				continue
			}
			meta, ok := drawingMetas[fmt.Sprintf("%s\x00%d", d.DrawingID, d.Version)]
			if !ok {
				return finish("RESOURCE_UNAVAILABLE", "", "", 0)
			}
			if meta.sha != r.SHA || meta.size < 1 || meta.size > 4<<20 {
				slog.Default().Warn("publication build drawing metadata mismatch",
					"build_id", id, "path", r.Path, "meta_sha", meta.sha, "want_sha", r.SHA, "size", meta.size)
				return finish("RESOURCE_INTEGRITY", "", "", 0)
			}
			if store == nil {
				return finish("RESOURCE_UNAVAILABLE", "", "", 0)
			}
			addedArchivePath[r.Path] = true
			entries = append(entries, buildArchiveEntry{
				path: r.Path, sha: meta.sha, size: meta.size, objectKey: meta.objectKey,
			})
		}
		for _, b := range m.Boards {
			svg := b.SVG
			if !addedArchivePath[svg.Path] {
				meta, ok := drawingMetas[fmt.Sprintf("%s\x00%d", b.DrawingID, b.DrawingVersion)]
				if !ok {
					return finish("RESOURCE_UNAVAILABLE", "", "", 0)
				}
				if meta.sha != svg.SHA || meta.size < 1 || meta.size > 4<<20 {
					slog.Default().Warn("publication build board svg metadata mismatch",
						"build_id", id, "path", svg.Path, "meta_sha", meta.sha, "want_sha", svg.SHA, "size", meta.size)
					return finish("RESOURCE_INTEGRITY", "", "", 0)
				}
				if store == nil {
					return finish("RESOURCE_UNAVAILABLE", "", "", 0)
				}
				addedArchivePath[svg.Path] = true
				entries = append(entries, buildArchiveEntry{
					path: svg.Path, sha: meta.sha, size: meta.size, objectKey: meta.objectKey,
				})
			}
			if b.PNG != nil && !addedArchivePath[b.PNG.Path] {
				p := b.PNG
				meta, ok := pngMetas[fmt.Sprintf("%s\x00%d", b.DrawingID, b.DrawingVersion)]
				if !ok {
					return finish("RESOURCE_UNAVAILABLE", "", "", 0)
				}
				if meta.sha != p.SHA || meta.size < 1 || meta.size > 16<<20 {
					slog.Default().Warn("publication build board png metadata mismatch",
						"build_id", id, "path", p.Path, "meta_sha", meta.sha, "want_sha", p.SHA, "size", meta.size)
					return finish("RESOURCE_INTEGRITY", "", "", 0)
				}
				if store == nil {
					return finish("RESOURCE_UNAVAILABLE", "", "", 0)
				}
				addedArchivePath[p.Path] = true
				entries = append(entries, buildArchiveEntry{
					path: p.Path, sha: meta.sha, size: meta.size, objectKey: meta.objectKey,
				})
			}
		}
		maxFileBytes := core.ActiveFileMaxBytes()
		fileWants := make([]buildWant, 0, len(m.Files))
		seenFileSHA := map[string]string{}
		seenFileWant := map[string]bool{}
		for _, f := range m.Files {
			r := f.Resource
			if f.Version < 1 || r.Path != core.PublicationFilePath(f.DocumentID, int64(f.Version), f.Extension) || !fileResourcePath.MatchString(r.Path) || !resourceHash.MatchString(r.SHA) || r.MediaType == "" {
				return finish("SNAPSHOT_INVALID", "", "", 0)
			}
			if prevMedia, dup := seenMedia[r.Path]; dup {
				if prevMedia != r.MediaType || seenFileSHA[r.Path] != r.SHA {
					return finish("SNAPSHOT_INVALID", "", "", 0)
				}
			} else {
				seenMedia[r.Path] = r.MediaType
				seenFileSHA[r.Path] = r.SHA
			}
			if !seenFileWant[r.Path] {
				seenFileWant[r.Path] = true
				fileWants = append(fileWants, buildWant{id: f.DocumentID, version: f.Version})
			}
		}
		fileMetas, err := loadFileVersionMetas(ctx, conn, project, fileWants)
		if err != nil {
			return err
		}
		for _, f := range m.Files {
			r := f.Resource
			if addedArchivePath[r.Path] {
				continue
			}
			meta, ok := fileMetas[fmt.Sprintf("%s\x00%d", f.DocumentID, f.Version)]
			if !ok {
				return finish("RESOURCE_UNAVAILABLE", "", "", 0)
			}
			if meta.size > maxFileBytes {
				slog.Default().Error("publication build file exceeds single-file limit",
					"build_id", id, "path", r.Path, "file_bytes", meta.size, "max_file_bytes", maxFileBytes)
				return finish("RESOURCE_INTEGRITY", "", "", 0)
			}
			if meta.sha != r.SHA || meta.size < 1 {
				slog.Default().Warn("publication build file metadata mismatch",
					"build_id", id, "path", r.Path, "meta_sha", meta.sha, "want_sha", r.SHA, "size", meta.size)
				return finish("RESOURCE_INTEGRITY", "", "", 0)
			}
			if store == nil {
				return finish("RESOURCE_UNAVAILABLE", "", "", 0)
			}
			addedArchivePath[r.Path] = true
			entries = append(entries, buildArchiveEntry{
				path: r.Path, sha: meta.sha, size: meta.size, objectKey: meta.objectKey,
			})
		}
		faqWants := make([]buildFaqWant, 0, len(m.FAQs))
		for _, f := range m.FAQs {
			r := f.Payload
			if _, dup := seenMedia[r.Path]; dup || !faqResourcePath.MatchString(r.Path) || !resourceHash.MatchString(r.SHA) || r.MediaType != "application/json" || f.FaqID == "" || f.Locale.Target == "" {
				return finish("SNAPSHOT_INVALID", "", "", 0)
			}
			seenMedia[r.Path] = r.MediaType
			faqWants = append(faqWants, buildFaqWant{id: f.FaqID, locale: f.Locale.Target, resourcePath: r.Path})
		}
		faqMetas, err := loadFAQPayloadMetas(ctx, conn, publication, faqWants)
		if err != nil {
			return err
		}
		for _, f := range m.FAQs {
			r := f.Payload
			meta, ok := faqMetas[f.FaqID+"\x00"+f.Locale.Target+"\x00"+r.Path]
			if !ok {
				return finish("RESOURCE_UNAVAILABLE", "", "", 0)
			}
			if meta.sha != r.SHA || meta.media != r.MediaType || len(meta.body) < 1 || len(meta.body) > 8<<20 || buildDigest(meta.body) != r.SHA {
				slog.Default().Warn("publication build faq payload mismatch",
					"build_id", id, "path", r.Path, "meta_sha", meta.sha, "want_sha", r.SHA, "size", len(meta.body))
				return finish("RESOURCE_INTEGRITY", "", "", 0)
			}
			entries = append(entries, buildArchiveEntry{
				path: r.Path, sha: r.SHA, size: int64(len(meta.body)), inline: meta.body,
			})
			validationFiles[r.Path] = meta.body
		}
		apiWants := make([]buildAPIWant, 0, len(m.APIs))
		for _, a := range m.APIs {
			r := a.Payload
			if _, dup := seenMedia[r.Path]; dup || !apiResourcePath.MatchString(r.Path) || !resourceHash.MatchString(r.SHA) || r.MediaType != "application/json" || a.ApiDefinitionID == "" || a.DefinitionRevision < 1 || a.Locale.Target == "" {
				return finish("SNAPSHOT_INVALID", "", "", 0)
			}
			seenMedia[r.Path] = r.MediaType
			apiWants = append(apiWants, buildAPIWant{id: a.ApiDefinitionID, definitionRev: a.DefinitionRevision, locale: a.Locale.Target, resourcePath: r.Path})
		}
		apiMetas, err := loadAPIPayloadMetas(ctx, conn, publication, apiWants)
		if err != nil {
			return err
		}
		for _, a := range m.APIs {
			r := a.Payload
			key := fmt.Sprintf("%s\x00%d\x00%s\x00%s", a.ApiDefinitionID, a.DefinitionRevision, a.Locale.Target, r.Path)
			meta, ok := apiMetas[key]
			if !ok {
				return finish("RESOURCE_UNAVAILABLE", "", "", 0)
			}
			if meta.sha != r.SHA || meta.media != r.MediaType || len(meta.body) < 1 || len(meta.body) > 16<<20 || buildDigest(meta.body) != r.SHA {
				slog.Default().Warn("publication build api payload mismatch",
					"build_id", id, "path", r.Path, "meta_sha", meta.sha, "want_sha", r.SHA, "size", len(meta.body))
				return finish("RESOURCE_INTEGRITY", "", "", 0)
			}
			entries = append(entries, buildArchiveEntry{
				path: r.Path, sha: r.SHA, size: int64(len(meta.body)), inline: meta.body,
			})
			validationFiles[r.Path] = meta.body
		}
		// V1 keeps its historical completeness rule; V2 and V3 own the frozen
		// excerpt closure and accept dangling links/unavailable excerpts, with
		// V3 additionally enforcing retired product-version fields and V3 FAQ payloads.
		switch m.Version {
		case 3:
			if m.Theme.Appearance != nil {
				for _, ref := range []*buildThemeAsset{m.Theme.Appearance.Logo, m.Theme.Appearance.DarkLogo, m.Theme.Appearance.Favicon} {
					if ref == nil {
						continue
					}
					mediaType, exists := seenMedia[ref.ResourcePath]
					if !exists || !core.IsSafeAppearanceImageMediaType(mediaType) {
						return finish("SNAPSHOT_INVALID", "", "", 0)
					}
				}
			}
			if err := publicationcontract.ValidateV3(manifest, validationFiles); err != nil {
				return finish("SNAPSHOT_INVALID", "", "", 0)
			}
		case 2:
			if err := publicationcontract.ValidateV2(manifest, validationFiles); err != nil {
				return finish("SNAPSHOT_INVALID", "", "", 0)
			}
		default:
			if !core.ValidPublicationDocumentReferences(manifest, validationFiles) {
				return finish("SNAPSHOT_INVALID", "", "", 0)
			}
		}

		var declaredTotal int64
		for _, entry := range entries {
			declaredTotal += entry.size
		}
		if maxBytes > 0 && declaredTotal > maxBytes {
			slog.Default().Error("publication build exceeds configured max bytes",
				"build_id", id, "declared_bytes", declaredTotal, "max_bytes", maxBytes)
			return finish("RESOURCE_INTEGRITY", "", "", 0)
		}

		stagingDir, err := os.MkdirTemp("", "docfabric-publication-build-*")
		if err != nil {
			return fmt.Errorf("create publication build staging directory: %w", err)
		}
		defer func() { _ = os.RemoveAll(stagingDir) }()

		zipPath := filepath.Join(stagingDir, "artifact.zip")
		zw, err := newStreamingZipWriter(zipPath)
		if err != nil {
			return err
		}
		defer zw.abort()

		sort.Slice(entries, func(i, j int) bool { return entries[i].path < entries[j].path })
		for _, entry := range entries {
			if entry.inline != nil {
				if err := zw.writeInline(entry.path, entry.inline); err != nil {
					slog.Default().Warn("publication build inline entry failed",
						"build_id", id, "path", entry.path, "error", err.Error())
					return finishBuildResourceFailure(err, finish)
				}
				continue
			}
			err = zw.writeStreamed(entry.path, entry.sha, entry.size, func() (io.ReadCloser, error) {
				return store.GetStream(ctx, entry.objectKey, entry.size)
			})
			if err != nil {
				slog.Default().Warn("publication build resource staging failed",
					"build_id", id, "path", entry.path, "error", err.Error())
				return finishBuildResourceFailure(err, finish)
			}
		}

		if err = stage("building"); err != nil {
			return err
		}
		size, sha, err := zw.close()
		if err != nil {
			return err
		}
		if maxBytes > 0 && size > maxBytes {
			slog.Default().Error("publication build archive exceeds configured max bytes",
				"build_id", id, "archive_bytes", size, "max_bytes", maxBytes)
			return finish("RESOURCE_INTEGRITY", "", "", 0)
		}
		if store == nil {
			return finish("ARTIFACT_STORAGE", "", "", 0)
		}
		key := store.Key("publication-builds/" + id + "/" + sha + ".zip")
		if err = uploadBuildArchive(ctx, store, key, zipPath, size, sha); err != nil {
			if isTransientStorageError(err) {
				return err
			}
			return finish("ARTIFACT_STORAGE", "", "", 0)
		}
		// Verify the persisted object by HEAD length, never by downloading and
		// re-hashing the whole archive. Unreferenced objects after a crash/failed
		// final admission are safe orphans, never deleted here: a commit response
		// can be lost and a later retry must not erase success.
		if err = verifyBuildArchive(ctx, store, key, size); err != nil {
			if isTransientStorageError(err) {
				return err
			}
			return finish("ARTIFACT_STORAGE", "", "", 0)
		}
		return finish("", key, sha, size)
	}
}

// errBuildResourceUnavailable distinguishes "the frozen resource vanished
// from storage" (permanent) from a network/5xx failure (retryable).
var errBuildResourceUnavailable = errors.New("publication build: resource unavailable")

func finishBuildResourceFailure(err error, finish func(code, key, sha string, size int64) error) error {
	switch {
	case errors.Is(err, errBuildIntegrity):
		return finish("RESOURCE_INTEGRITY", "", "", 0)
	case errors.Is(err, errBuildResourceUnavailable):
		return finish("RESOURCE_UNAVAILABLE", "", "", 0)
	}
	if isTransientStorageError(err) {
		return err
	}
	return finish("RESOURCE_UNAVAILABLE", "", "", 0)
}

// uploadBuildArchive streams the staged ZIP (already hashed) into object storage.
func uploadBuildArchive(ctx context.Context, store storage.ObjectStore, key, zipPath string, size int64, sha string) error {
	return storage.PutFile(ctx, store, key, zipPath, size, sha, "application/zip")
}

// verifyBuildArchive proves the object is reachable and has the expected length
// via HEAD metadata without downloading the archive.
func verifyBuildArchive(ctx context.Context, store storage.ObjectStore, key string, size int64) error {
	_, length, err := store.StatMeta(ctx, key)
	if err != nil {
		return err
	}
	if length != size {
		return fmt.Errorf("stored build archive length %d != %d", length, size)
	}
	return nil
}

// isTransientStorageError reports whether a store failure should be retried
// through the Outbox with exponential backoff instead of permanently failing
// the build. Missing objects are permanent; 429/5xx, transport and body-read
// failures are transient.
func isTransientStorageError(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, errBuildIntegrity) {
		return false
	}
	if errors.Is(err, storage.ErrNotFound) {
		return false
	}
	var storeErr *storage.Error
	if errors.As(err, &storeErr) {
		return storeErr.Status == http.StatusTooManyRequests || storeErr.Status >= 500
	}
	return true
}

func buildDigest(body []byte) string { sum := sha256.Sum256(body); return hex.EncodeToString(sum[:]) }

// jsonEqualBytes compares two JSON documents semantically, so the inner
// Reader V2 manifest must equal the stored Publication Manifest V1 exactly.
func jsonEqualBytes(left, right []byte) bool {
	var a, b any
	if json.Unmarshal(left, &a) != nil || json.Unmarshal(right, &b) != nil {
		return false
	}
	return reflect.DeepEqual(a, b)
}
func buildArchive(files map[string][]byte) ([]byte, error) {
	var b bytes.Buffer
	z := zip.NewWriter(&b)
	names := make([]string, 0, len(files))
	for name := range files {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		entry, err := z.CreateHeader(&zip.FileHeader{Name: name, Method: zip.Store})
		if err != nil {
			return nil, err
		}
		if _, err = entry.Write(files[name]); err != nil {
			return nil, err
		}
	}
	if err := z.Close(); err != nil {
		return nil, fmt.Errorf("close candidate archive: %w", err)
	}
	return b.Bytes(), nil
}

// DeadBuildFinalizer returns a dead-letter hook that finalizes an interrupted
// publication build once delivery retries are exhausted.
func DeadBuildFinalizer() DeadLetterHook {
	return finishDeadBuild
}

// finishDeadBuild runs in the outer claim transaction after its final failure.
// If infrastructure errors exhaust delivery retries, the build must not remain
// permanently active. Terminal outcome + inbox + Outbox dead letter are atomic.
// A prior successful but ambiguously acknowledged completion is preserved.
func finishDeadBuild(ctx context.Context, tx pgx.Tx, event Event) error {
	command, ok := parseBuildCommand(event)
	if !ok {
		return nil
	}
	id := command.Target.ID
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1,0))`, id); err != nil {
		return err
	}
	var state, actor, project, token, publication, site string
	err := tx.QueryRow(ctx, `SELECT state,created_by,project_id,metadata_version,publication_id,site_id FROM publication_builds WHERE id=$1 FOR UPDATE`, id).Scan(&state, &actor, &project, &token, &publication, &site)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if actor != command.ActorID || project != command.ProjectID || token != command.Versions.Metadata {
		return nil
	}
	if state == "succeeded" || state == "failed" {
		return nil
	}
	_, err = tx.Exec(ctx, `UPDATE publication_builds SET state='failed',error='BUILD_INTERRUPTED',updated_at=clock_timestamp(),history=history||jsonb_build_array(jsonb_build_object('state','failed','at',clock_timestamp())) WHERE id=$1`, id)
	if err != nil {
		return err
	}
	emitSiteBuildFailedEventIsolated(ctx, tx, id, project, site, publication, actor)
	if _, err = tx.Exec(ctx, `UPDATE publication_build_intents SET status='build_failed' WHERE id=$1 AND status='pending'`, id); err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `INSERT INTO publication_build_inbox(consumer,event_id,build_id) VALUES($1,$2,$3)`, buildConsumer, event.ID, id)
	return err
}

// DefaultBuildStaleAfter bounds how long an uncompleted publication_build with no
// active outbox event may remain non-terminal before watchdog recovery marks it failed.
const DefaultBuildStaleAfter = 5 * time.Minute

// emitSiteBuildFailedEventIsolated runs emitSiteBuildFailedEvent inside a
// savepoint. The build's failed terminal state is the authoritative business
// result; a notification read/encode/insert failure rolls back only the
// savepoint, is logged, and never turns the terminal outcome into a claim
// failure (which would retry and could flip an already-failed build).
func emitSiteBuildFailedEventIsolated(ctx context.Context, tx pgx.Tx, buildID, projectID, siteID, publicationID, actorID string) {
	savepoint, err := tx.Begin(ctx)
	if err != nil {
		slog.Default().Warn("site build failure notification skipped",
			"build_id", buildID, "error", err.Error())
		return
	}
	if err := emitSiteBuildFailedEvent(ctx, savepoint, buildID, projectID, siteID, publicationID, actorID); err != nil {
		_ = savepoint.Rollback(ctx)
		slog.Default().Warn("site build failure notification failed; the failed build state is kept",
			"build_id", buildID, "error", err.Error())
		return
	}
	if err := savepoint.Commit(ctx); err != nil {
		_ = savepoint.Rollback(ctx)
		slog.Default().Warn("site build failure notification savepoint could not commit",
			"build_id", buildID, "error", err.Error())
	}
}

// emitSiteBuildFailedEvent appends one notification.event.v1 outbox row for a
// terminal failed build (ADR-071/P3-T065). Title prefers the site name, then
// the site slug, then the build number; the actor is the build's created_by
// user.
func emitSiteBuildFailedEvent(ctx context.Context, tx pgx.Tx, buildID, projectID, siteID, publicationID, actorID string) error {
	var title, actorName, organizationID string
	var occurredAt time.Time
	err := tx.QueryRow(ctx, `
SELECT COALESCE(NULLIF(p.manifest->'site'->>'name', ''), s.slug, b.build_no::text),
       COALESCE(u.display_name, ''), s.organization_id, clock_timestamp()
FROM publication_builds b
JOIN publications p ON p.id = b.publication_id
JOIN sites s ON s.id = b.site_id
LEFT JOIN users u ON u.id = b.created_by
WHERE b.id = $1 AND b.project_id = $2 AND b.site_id = $3 AND b.publication_id = $4`,
		buildID, projectID, siteID, publicationID).
		Scan(&title, &actorName, &organizationID, &occurredAt)
	if err != nil {
		return fmt.Errorf("read build failure notification context: %w", err)
	}
	payload, err := json.Marshal(notificationEventPayload{
		Kind:           "site.build_failed",
		OrganizationID: organizationID,
		ProjectID:      projectID,
		Target: notificationTarget{
			Kind: "publication",
			ID:   publicationID,
		},
		Actor: notificationActor{
			UserID:      actorID,
			DisplayName: actorName,
		},
		Title:      truncateRunes(title, 300),
		Summary:    "站点构建失败",
		OccurredAt: occurredAt.UTC().Format(notificationTimeFormat),
		// The console locates a Site through ?siteId= and opens its publishing
		// tab; a path such as /sites/{id}/publishing is not a console route.
		DeepLink: fmt.Sprintf("/projects/%s/sites?siteId=%s&siteTab=publications", projectID, siteID),
	})
	if err != nil {
		return fmt.Errorf("encode build failure notification: %w", err)
	}
	if _, err = tx.Exec(ctx, `
INSERT INTO outbox_events (id, project_id, event_type, aggregate_id, payload, occurred_at)
VALUES (gen_random_uuid()::text, $1, $2, $3, $4::jsonb, $5)`,
		projectID, NotificationEventType, siteID, payload, occurredAt); err != nil {
		return fmt.Errorf("emit build failure notification: %w", err)
	}
	return nil
}

// RecoverStalePublicationBuilds marks orphaned queued/resolving/validating/building
// publication builds whose outbox delivery is exhausted or absent as BUILD_INTERRUPTED.
func RecoverStalePublicationBuilds(ctx context.Context, pool *pgxpool.Pool, staleAfter time.Duration, maxOutboxAttempts int, logger *slog.Logger) (int, error) {
	if pool == nil || staleAfter <= 0 {
		return 0, nil
	}
	if maxOutboxAttempts < 1 {
		maxOutboxAttempts = DefaultMaxAttempts
	}
	tx, err := pool.Begin(ctx)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback(ctx)

	rows, err := tx.Query(ctx, `
		SELECT b.id
		FROM publication_builds b
		WHERE b.state IN ('queued', 'resolving', 'validating', 'building')
		  AND b.updated_at < clock_timestamp() - ($1::bigint * interval '1 microsecond')
		  AND NOT EXISTS (
			SELECT 1 FROM publication_build_inbox i WHERE i.build_id = b.id
		  )
		  AND NOT EXISTS (
			SELECT 1
			FROM outbox_events e
			WHERE e.event_type = $2
			  AND e.aggregate_id = b.id
			  AND e.processed_at IS NULL
			  AND e.attempts < $3
		  )
		FOR UPDATE OF b SKIP LOCKED`,
		staleAfter.Microseconds(), CoreChangeEventType, maxOutboxAttempts)
	if err != nil {
		return 0, err
	}
	var staleIDs []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return 0, err
		}
		staleIDs = append(staleIDs, id)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return 0, err
	}
	rows.Close()

	recovered := 0
	for _, id := range staleIDs {
		tag, err := tx.Exec(ctx, `
			UPDATE publication_builds
			SET state = 'failed',
			    error = 'BUILD_INTERRUPTED',
			    updated_at = clock_timestamp(),
			    history = history || jsonb_build_array(jsonb_build_object('state', 'failed', 'at', clock_timestamp()))
			WHERE id = $1 AND state IN ('queued', 'resolving', 'validating', 'building')`, id)
		if err != nil {
			return 0, err
		}
		if tag.RowsAffected() > 0 {
			recovered++
			if _, err := tx.Exec(ctx, `UPDATE publication_build_intents SET status = 'build_failed' WHERE id = $1 AND status = 'pending'`, id); err != nil {
				return 0, err
			}
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return 0, err
	}
	if recovered > 0 && logger != nil {
		logger.Warn("recovered stale publication builds", "count", recovered, "staleAfter", staleAfter.String())
	}
	return recovered, nil
}
