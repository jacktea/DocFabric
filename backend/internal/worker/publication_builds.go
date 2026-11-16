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
var faqResourcePath = regexp.MustCompile(`^faqs/[A-Za-z0-9][A-Za-z0-9_-]{0,127}/r[1-9][0-9]*-[A-Za-z0-9-]+\.json$`)
var apiResourcePath = regexp.MustCompile(`^apis/[A-Za-z0-9][A-Za-z0-9_-]{0,127}/r[1-9][0-9]*-[A-Za-z0-9-]+\.json$`)
var resourceHash = regexp.MustCompile(`^[a-f0-9]{64}$`)

type buildManifest struct {
	Schema        string `json:"schema"`
	Version       int    `json:"version"`
	PublicationID string `json:"publicationId"`
	Site          struct {
		SiteID    string `json:"siteId"`
		ProjectID string `json:"projectId"`
	} `json:"site"`
	Assets []struct {
		AssetID  string `json:"assetId"`
		Version  int    `json:"version"`
		Resource struct {
			Path      string `json:"path"`
			SHA       string `json:"sha256"`
			MediaType string `json:"mediaType"`
		} `json:"resource"`
	} `json:"assets"`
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
		var candidateBytes, readerBytes []byte
		err = conn.QueryRow(ctx, `SELECT b.publication_id,b.site_id,b.project_id,b.created_by,b.metadata_version,b.state,p.manifest,p.effective_theme
  FROM publication_builds b JOIN publications p ON p.id=b.publication_id WHERE b.id=$1`, id).Scan(&publication, &site, &project, &actor, &token, &state, &manifest, &theme)
		if err != nil {
			return err
		}
		// P3-T018: the server-private candidate and exact Reader V2 bytes are
		// fixed beside the snapshot. The Reader bytes become manifest.json; the
		// candidate never enters the artifact.
		var candidateJSON []byte
		if e := conn.QueryRow(ctx, `SELECT candidate,reader FROM publication_cross_site_candidates WHERE publication_id=$1 AND site_id=$2 AND project_id=$3`, publication, site, project).Scan(&candidateJSON, &readerBytes); e == nil {
			candidateBytes = candidateJSON
		} else if !errors.Is(e, pgx.ErrNoRows) {
			return e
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
		if json.Unmarshal(manifest, &m) != nil || m.Schema != "publication" || m.Version != 1 || m.PublicationID != publication || m.Site.SiteID != site || m.Site.ProjectID != project || m.Assets == nil {
			return finish("SNAPSHOT_INVALID", "", "", 0)
		}
		if err = stage("validating"); err != nil {
			return err
		}
		files := map[string][]byte{"manifest.json": manifest, "effective-theme.json": theme}
		if len(readerBytes) > 0 {
			var wrapper struct {
				Schema   string          `json:"schema"`
				Version  int             `json:"version"`
				Manifest json.RawMessage `json:"manifest"`
			}
			if json.Unmarshal(readerBytes, &wrapper) != nil || wrapper.Schema != "publication" || wrapper.Version != 2 || !jsonEqualBytes(wrapper.Manifest, manifest) {
				return finish("SNAPSHOT_INVALID", "", "", 0)
			}
			files["manifest.json"] = readerBytes
		}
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
		if len(candidateBytes) > 0 {
			pinned := map[string][]byte{}
			for path, body := range files {
				if path == "manifest.json" || path == "effective-theme.json" {
					continue
				}
				pinned[path] = body
			}
			if err = publicationcontract.ValidateCandidate(candidateBytes, files["manifest.json"], pinned); err != nil {
				return finish("SNAPSHOT_INVALID", "", "", 0)
			}
		}
		if !core.ValidPublicationDocumentReferences(manifest, files) {
			return finish("SNAPSHOT_INVALID", "", "", 0)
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
	var state, actor, project, token string
	err := tx.QueryRow(ctx, `SELECT state,created_by,project_id,metadata_version FROM publication_builds WHERE id=$1 FOR UPDATE`, id).Scan(&state, &actor, &project, &token)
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
	if _, err = tx.Exec(ctx, `UPDATE publication_build_intents SET status='build_failed' WHERE id=$1 AND status='pending'`, id); err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `INSERT INTO publication_build_inbox(consumer,event_id,build_id) VALUES($1,$2,$3)`, buildConsumer, event.ID, id)
	return err
}
