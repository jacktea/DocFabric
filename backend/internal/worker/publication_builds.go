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
	"log/slog"
	"reflect"
	"regexp"
	"sort"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/publicationcontract"
)

const CoreChangeEventType = "core.change.v1"
const buildConsumer = "publication-builder-v1"

var resourcePath = regexp.MustCompile(`^assets/[A-Za-z0-9][A-Za-z0-9_-]{0,127}/v[1-9][0-9]*\.[a-z0-9]+$`)
var drawingResourcePath = regexp.MustCompile(`^assets/drawings/[A-Za-z0-9][A-Za-z0-9_-]{0,127}-v[1-9][0-9]*\.svg$`)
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

// PublicationBuildHandler processes only admitted build commands. It never
// acknowledges unrelated Core changes. Session advisory locking spans committed
// visible stages; a lost process releases the lock and redelivery safely resumes.
// The final artifact + terminal state + event-ID inbox commit together. The outer
// Outbox claim may commit later: a crash in that gap replays the durable inbox.
func PublicationBuildHandler(pool *pgxpool.Pool, store core.ObjectStore) Handler {
	return func(ctx context.Context, event Event) error {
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
		finish := func(code, key, sha string, size int) error {
			tx, e := conn.Begin(ctx)
			if e != nil {
				return e
			}
			defer tx.Rollback(ctx)
			if code == "" {
				code, e = core.BuildAdmission(ctx, tx, actor, site, publication)
				if e != nil {
					return e
				}
			}
			next := "failed"
			var errorValue any = code
			if code == "" {
				next = "succeeded"
				errorValue = nil
				_, e = tx.Exec(ctx, `INSERT INTO publication_build_artifacts(build_id,object_key,sha256,byte_size,media_type) VALUES($1,$2,$3,$4,'application/zip')`, id, key, sha, size)
				if e != nil {
					return e
				}
			}
			_, e = tx.Exec(ctx, `UPDATE publication_builds SET state=$2,error=$3,updated_at=clock_timestamp(),history=history||jsonb_build_array(jsonb_build_object('state',$2::text,'at',clock_timestamp())) WHERE id=$1`, id, next, errorValue)
			if e != nil {
				return e
			}
			if next == "failed" {
				// ADR-071/P3-T065: a terminal business failure emits one
				// site.build_failed notification in this same transaction. The
				// emission runs in a savepoint so a notification failure cannot
				// roll back the failed terminal state.
				emitSiteBuildFailedEventIsolated(ctx, tx, id, project, site, publication, actor)
			}
			if e = core.CompleteBuildActivation(ctx, tx, store, actor, site, id, next == "succeeded"); e != nil {
				return e
			}
			_, e = tx.Exec(ctx, `INSERT INTO publication_build_inbox(consumer,event_id,build_id) VALUES($1,$2,$3)`, buildConsumer, event.ID, id)
			if e != nil {
				return e
			}
			return tx.Commit(ctx)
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
		files := map[string][]byte{"manifest.json": manifest, "effective-theme.json": theme}
		stagedMedia := map[string]string{}
		total := len(files["manifest.json"]) + len(theme)
		if total > 128<<20 {
			return finish("SNAPSHOT_INVALID", "", "", 0)
		}
		for _, a := range m.Assets {
			r := a.Resource
			if r.Path != core.PublicationAssetPath(a.AssetID, int64(a.Version), r.MediaType) || a.Version < 1 || !resourcePath.MatchString(r.Path) || !resourceHash.MatchString(r.SHA) || r.MediaType == "" || files[r.Path] != nil {
				return finish("SNAPSHOT_INVALID", "", "", 0)
			}
			var key, sha, media string
			var size int64
			err = conn.QueryRow(ctx, `SELECT v.object_key,v.sha256,v.media_type,v.byte_size FROM asset_versions v JOIN assets a ON a.id=v.asset_id WHERE v.asset_id=$1 AND v.version=$2 AND a.project_id=$3`, a.AssetID, a.Version, project).Scan(&key, &sha, &media, &size)
			if errors.Is(err, pgx.ErrNoRows) {
				return finish("RESOURCE_UNAVAILABLE", "", "", 0)
			}
			if err != nil {
				return err
			}
			if sha != r.SHA || media != r.MediaType || size < 1 || size > 8<<20 || total+int(size) > 128<<20 {
				return finish("RESOURCE_INTEGRITY", "", "", 0)
			}
			if store == nil {
				return finish("RESOURCE_UNAVAILABLE", "", "", 0)
			}
			body, e := store.Get(ctx, key)
			if e != nil {
				return finish("RESOURCE_UNAVAILABLE", "", "", 0)
			}
			if int64(len(body)) != size || buildDigest(body) != sha {
				return finish("RESOURCE_INTEGRITY", "", "", 0)
			}
			files[r.Path] = body
			stagedMedia[r.Path] = media
			total += len(body)
		}
		for _, d := range m.Drawings {
			r := d.Resource
			if d.Version < 1 || r.Path != core.PublicationDrawingPath(d.DrawingID, int64(d.Version)) || !drawingResourcePath.MatchString(r.Path) || !resourceHash.MatchString(r.SHA) || r.MediaType != "image/svg+xml" || files[r.Path] != nil {
				return finish("SNAPSHOT_INVALID", "", "", 0)
			}
			var key, sha string
			var size int64
			err = conn.QueryRow(ctx, `SELECT dr.svg_object_key,dr.svg_sha256,dr.svg_byte_size
 FROM drawing_revisions dr
 JOIN drawings d ON d.id=dr.drawing_id AND d.project_id=dr.project_id
 WHERE dr.drawing_id=$1 AND dr.version=$2 AND dr.project_id=$3`, d.DrawingID, d.Version, project).Scan(&key, &sha, &size)
			if errors.Is(err, pgx.ErrNoRows) {
				return finish("RESOURCE_UNAVAILABLE", "", "", 0)
			}
			if err != nil {
				return err
			}
			if sha != r.SHA || size < 1 || size > 4<<20 || total+int(size) > 128<<20 {
				return finish("RESOURCE_INTEGRITY", "", "", 0)
			}
			if store == nil {
				return finish("RESOURCE_UNAVAILABLE", "", "", 0)
			}
			body, e := store.Get(ctx, key)
			if e != nil {
				return finish("RESOURCE_UNAVAILABLE", "", "", 0)
			}
			if int64(len(body)) != size || buildDigest(body) != sha {
				return finish("RESOURCE_INTEGRITY", "", "", 0)
			}
			files[r.Path] = body
			stagedMedia[r.Path] = "image/svg+xml"
			total += len(body)
		}
		for _, f := range m.FAQs {
			r := f.Payload
			if !faqResourcePath.MatchString(r.Path) || !resourceHash.MatchString(r.SHA) || r.MediaType != "application/json" || f.FaqID == "" || f.Locale.Target == "" {
				return finish("SNAPSHOT_INVALID", "", "", 0)
			}
			var sha, media string
			var size int64
			var content []byte
			err = conn.QueryRow(ctx, `SELECT sha256,media_type,byte_size,content FROM publication_faq_payloads
 WHERE publication_id=$1 AND faq_id=$2 AND locale=$3 AND path=$4`, publication, f.FaqID, f.Locale.Target, r.Path).Scan(&sha, &media, &size, &content)
			if errors.Is(err, pgx.ErrNoRows) {
				return finish("RESOURCE_UNAVAILABLE", "", "", 0)
			}
			if err != nil {
				return err
			}
			if sha != r.SHA || media != r.MediaType || size < 1 || size > 8<<20 || int64(len(content)) != size || total+len(content) > 128<<20 || files[r.Path] != nil {
				return finish("RESOURCE_INTEGRITY", "", "", 0)
			}
			if buildDigest(content) != r.SHA {
				return finish("RESOURCE_INTEGRITY", "", "", 0)
			}
			files[r.Path] = content
			total += len(content)
		}
		for _, a := range m.APIs {
			r := a.Payload
			// The raw revision bytes plus the normalized contract can exceed
			// the 8 MiB document ceiling; the archive total still bounds the
			// whole build at 128 MiB.
			if !apiResourcePath.MatchString(r.Path) || !resourceHash.MatchString(r.SHA) || r.MediaType != "application/json" || a.ApiDefinitionID == "" || a.DefinitionRevision < 1 || a.Locale.Target == "" {
				return finish("SNAPSHOT_INVALID", "", "", 0)
			}
			var sha, media string
			var size int64
			var content []byte
			err = conn.QueryRow(ctx, `SELECT sha256,media_type,byte_size,content FROM publication_api_payloads
 WHERE publication_id=$1 AND api_definition_id=$2 AND definition_revision=$3 AND locale=$4 AND path=$5`, publication, a.ApiDefinitionID, a.DefinitionRevision, a.Locale.Target, r.Path).Scan(&sha, &media, &size, &content)
			if errors.Is(err, pgx.ErrNoRows) {
				return finish("RESOURCE_UNAVAILABLE", "", "", 0)
			}
			if err != nil {
				return err
			}
			if sha != r.SHA || media != r.MediaType || size < 1 || size > 16<<20 || int64(len(content)) != size || total+len(content) > 128<<20 || files[r.Path] != nil {
				return finish("RESOURCE_INTEGRITY", "", "", 0)
			}
			if buildDigest(content) != r.SHA {
				return finish("RESOURCE_INTEGRITY", "", "", 0)
			}
			files[r.Path] = content
			total += len(content)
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
					if files[ref.ResourcePath] == nil || !core.IsSafeAppearanceImageMediaType(stagedMedia[ref.ResourcePath]) {
						return finish("SNAPSHOT_INVALID", "", "", 0)
					}
				}
			}
			if err := publicationcontract.ValidateV3(manifest, files); err != nil {
				return finish("SNAPSHOT_INVALID", "", "", 0)
			}
		case 2:
			if err := publicationcontract.ValidateV2(manifest, files); err != nil {
				return finish("SNAPSHOT_INVALID", "", "", 0)
			}
		default:
			if !core.ValidPublicationDocumentReferences(manifest, files) {
				return finish("SNAPSHOT_INVALID", "", "", 0)
			}
		}
		if err = stage("building"); err != nil {
			return err
		}
		body, err := buildArchive(files)
		if err != nil {
			return err
		}
		sha := buildDigest(body)
		if store == nil {
			return finish("ARTIFACT_STORAGE", "", "", 0)
		}
		key := store.Key("publication-builds/" + id + "/" + sha + ".zip")
		if err = store.Put(ctx, key, body, "application/zip"); err != nil {
			return finish("ARTIFACT_STORAGE", "", "", 0)
		}
		// Verify persisted bytes before exposing a successful candidate. Unreferenced
		// objects after a crash/failed final admission are safe orphans, never deleted
		// here: a commit response can be lost and a later retry must not erase success.
		persisted, e := store.Get(ctx, key)
		if e != nil || len(persisted) != len(body) || buildDigest(persisted) != sha {
			return finish("ARTIFACT_STORAGE", "", "", 0)
		}
		return finish("", key, sha, len(body))
	}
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
