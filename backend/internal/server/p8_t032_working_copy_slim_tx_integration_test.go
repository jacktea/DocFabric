package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
)

type p8t32Reply struct {
	status  int
	body    map[string]any
	raw     []byte
	etag    string
	headers http.Header
}

// TestP8T032WorkingCopySlimTxIntegration covers P8-T032 Seam 2 against real
// PostgreSQL and real HTTP: out-of-transaction CPU preparation (zero DB
// acquire on malformed KDoc/dup block IDs while preserving 401/428/400/409
// precedence), PG/Go JSONB digest & workingCopyVersion byte-parity, body-only
// deduplication eliminating redundant Document metadata_version rotations and
// double outbox/audit writes, lightweight asset/drawing reference tracking with
// zero spurious writes on text-only edits + direct-SQL fallback + retired asset
// guard, and concurrent multi-doc saves interleaved with live ACL mutations.
func TestP8T032WorkingCopySlimTxIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for disposable real PostgreSQL + HTTP")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()

	execOn := func(tb testing.TB, sql string, args ...any) {
		tb.Helper()
		if _, e := pool.Exec(ctx, sql, args...); e != nil {
			tb.Fatalf("exec %q failed: %v", sql, e)
		}
	}
	scalarStrOn := func(tb testing.TB, sql string, args ...any) string {
		tb.Helper()
		var out string
		if e := pool.QueryRow(ctx, sql, args...).Scan(&out); e != nil {
			tb.Fatalf("scalar %q failed: %v", sql, e)
		}
		return out
	}
	countIntOn := func(tb testing.TB, sql string, args ...any) int {
		tb.Helper()
		var n int
		if e := pool.QueryRow(ctx, sql, args...).Scan(&n); e != nil {
			tb.Fatalf("count %q failed: %v", sql, e)
		}
		return n
	}
	exec := func(sql string, args ...any) { execOn(t, sql, args...) }

	const (
		orgID      = "p8t32org"
		projID     = "p8t32proj"
		spaceID    = "p8t32sp"
		archSpace  = "p8t32sp_arch"
		adminUser  = "p8t32_adm"
		editorUser = "p8t32_ed"
		revUser    = "p8t32_rv"
		viewerUser = "p8t32_vw"
		revokedUsr = "p8t32_rev"
		aclUsr     = "p8t32_acl"
		teamID     = "p8t32_tm"
	)

	exec(`INSERT INTO organizations(id,name) VALUES($1,'P8-T032 Org')`, orgID)
	exec(`INSERT INTO users(id,display_name) VALUES
  ($1,'P8-T032 Admin'),
  ($2,'P8-T032 Editor'),
  ($3,'P8-T032 Reviewer'),
  ($4,'P8-T032 Viewer'),
  ($5,'P8-T032 Revoked'),
  ($6,'P8-T032 ACL')`, adminUser, editorUser, revUser, viewerUser, revokedUsr, aclUsr)
	exec(`INSERT INTO organization_memberships(organization_id,user_id,role) VALUES
  ($1,$2,'administrator'),
  ($1,$3,'editor'),
  ($1,$4,'reviewer'),
  ($1,$5,'viewer'),
  ($1,$6,'viewer'),
  ($1,$7,'viewer')`, orgID, adminUser, editorUser, revUser, viewerUser, revokedUsr, aclUsr)
	exec(`INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES($1,$2,'P8-T032 Docs','en','p8t32_pm0')`, projID, orgID)
	exec(`INSERT INTO project_memberships(project_id,user_id,role) VALUES
  ($1,$2,'administrator'),
  ($1,$3,'editor'),
  ($1,$4,'reviewer'),
  ($1,$5,'viewer'),
  ($1,$6,'editor'),
  ($1,$7,'viewer')`, projID, adminUser, editorUser, revUser, viewerUser, revokedUsr, aclUsr)
	exec(`INSERT INTO spaces(id,project_id,name,permission_mode) VALUES
  ($1,$3,'P8-T032 Main Space','inherit'),
  ($2,$3,'P8-T032 Archived Space','inherit')`, spaceID, archSpace, projID)
	exec(`INSERT INTO teams(id,organization_id,name,metadata_version) VALUES($1,$2,'P8-T032 ACL Team','p8t32_tm0')`, teamID, orgID)
	exec(`INSERT INTO team_memberships(team_id,organization_id,user_id) VALUES($1,$2,$3)`, teamID, orgID, aclUsr)

	tokens := make(map[string]string)
	for _, u := range []string{adminUser, editorUser, revUser, viewerUser, revokedUsr, aclUsr} {
		tok := "p8t32-tok-" + u + "-" + strings.Repeat("x", 32)
		tokens[u] = tok
		sum := sha256.Sum256([]byte(tok))
		exec(`INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')`,
			hex.EncodeToString(sum[:]), u)
	}

	srv := httptest.NewServer(NewRouter(pool, core.New(pool)))
	defer srv.Close()
	client := &http.Client{Timeout: 30 * time.Second}

	call := func(method, path, user, body string, headers map[string]string) (p8t32Reply, error) {
		var rBody io.Reader
		if body != "" {
			rBody = strings.NewReader(body)
		}
		req, e := http.NewRequest(method, srv.URL+"/api/v1"+path, rBody)
		if e != nil {
			return p8t32Reply{}, e
		}
		if user != "" {
			req.Header.Set("Authorization", "Bearer "+tokens[user])
		}
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		resp, e := client.Do(req)
		if e != nil {
			return p8t32Reply{}, e
		}
		defer resp.Body.Close()
		raw, e := io.ReadAll(resp.Body)
		if e != nil {
			return p8t32Reply{}, e
		}
		decoded := map[string]any{}
		if len(raw) > 0 {
			if e := json.Unmarshal(raw, &decoded); e != nil {
				return p8t32Reply{}, fmt.Errorf("non-json response %d %s: %s", resp.StatusCode, path, raw)
			}
		}
		return p8t32Reply{
			status:  resp.StatusCode,
			body:    decoded,
			raw:     raw,
			etag:    resp.Header.Get("ETag"),
			headers: resp.Header.Clone(),
		}, nil
	}
	mustCallOn := func(tb testing.TB, method, path, user, body string, headers map[string]string, wantStatus int, wantCode string) p8t32Reply {
		tb.Helper()
		r, e := call(method, path, user, body, headers)
		if e != nil {
			tb.Fatalf("%s %s error: %v", method, path, e)
		}
		if r.status != wantStatus {
			tb.Fatalf("%s %s: status=%d, want %d; body=%s", method, path, r.status, wantStatus, r.raw)
		}
		if wantCode != "" && r.body["code"] != wantCode {
			tb.Fatalf("%s %s: code=%v, want %s; body=%s", method, path, r.body["code"], wantCode, r.raw)
		}
		return r
	}
	encodeSafe := func(v any) (string, error) {
		b, e := json.Marshal(v)
		if e != nil {
			return "", e
		}
		return string(b), nil
	}
	encode := func(v any) string {
		t.Helper()
		s, e := encodeSafe(v)
		if e != nil {
			t.Fatal(e)
		}
		return s
	}
	kdocPara := func(blockID, text string) map[string]any {
		return map[string]any{
			"schema":  "kdoc",
			"version": 1,
			"type":    "document",
			"content": []any{
				map[string]any{
					"type":    "paragraph",
					"id":      blockID,
					"content": []any{map[string]any{"type": "text", "text": text}},
				},
			},
		}
	}
	bindHelpers := func(tb testing.TB) (
		func(string, ...any),
		func(string, ...any) string,
		func(string, ...any) int,
		func(string, string, string, string, map[string]string, int, string) p8t32Reply,
		func(string, string, string, string, string) string,
	) {
		ex := func(sql string, args ...any) { tb.Helper(); execOn(tb, sql, args...) }
		sc := func(sql string, args ...any) string { tb.Helper(); return scalarStrOn(tb, sql, args...) }
		cn := func(sql string, args ...any) int { tb.Helper(); return countIntOn(tb, sql, args...) }
		mc := func(method, path, user, body string, headers map[string]string, wantStatus int, wantCode string) p8t32Reply {
			tb.Helper()
			return mustCallOn(tb, method, path, user, body, headers, wantStatus, wantCode)
		}
		cd := func(targetSpace, user, idemKey, title, text string) string {
			tb.Helper()
			payload := encode(map[string]any{
				"locale":   "en",
				"title":    title,
				"audience": "Public",
				"body":     kdocPara("blk-init-"+idemKey, text),
			})
			res := mc("POST", "/spaces/"+targetSpace+"/documents", user, payload, map[string]string{"Idempotency-Key": idemKey}, 201, "")
			return res.body["documentId"].(string)
		}
		return ex, sc, cn, mc, cd
	}

	var idemSeq atomic.Int64
	nextIdem := func(prefix string) string {
		return fmt.Sprintf("p8t32-%s-%06d", prefix, idemSeq.Add(1))
	}

	// -------------------------------------------------------------------------
	// Subtest 1: Out-of-tx validation rejects invalid KDoc/duplicate block IDs
	// with zero DB pool acquires while preserving 401/428/400/409 precedence.
	// -------------------------------------------------------------------------
	t.Run("out_of_tx_validation_zero_db_and_precedence", func(t *testing.T) {
		_, _, _, mustCall, createDoc := bindHelpers(t)
		docID := createDoc(spaceID, editorUser, nextIdem("s1-doc"), "Seam2 Subtest 1", "initial")
		archDocID := createDoc(archSpace, editorUser, nextIdem("s1-arch"), "Archived Subtest 1", "archived")
		mustCall("POST", "/spaces/"+archSpace+"/archive", adminUser, "", map[string]string{"Idempotency-Key": nextIdem("s1-arch-op")}, 200, "")

		// Prime pool & make sure AcquireCount baseline captures steady state.
		draftPath := "/documents/" + docID + "/draft?locale=en"
		cur := mustCall("GET", draftPath, editorUser, "", nil, 200, "")
		if cur.etag == "" {
			t.Fatal("missing initial draft ETag")
		}

		invalidHTMLPayload := encode(map[string]any{
			"title":                    "Invalid HTML",
			"audience":                 "Public",
			"expectedApprovedRevision": nil,
			"body": map[string]any{
				"schema":  "kdoc",
				"version": 1,
				"type":    "document",
				"content": []any{
					map[string]any{"type": "html", "id": "bad-html", "html": "<script>alert(1)</script>"},
				},
			},
		})
		dupBlockIDPayload := encode(map[string]any{
			"title":                    "Dup Block ID",
			"audience":                 "Public",
			"expectedApprovedRevision": nil,
			"body": map[string]any{
				"schema":  "kdoc",
				"version": 1,
				"type":    "document",
				"content": []any{
					map[string]any{"type": "paragraph", "id": "dup-blk-1", "content": []any{map[string]any{"type": "text", "text": "one"}}},
					map[string]any{"type": "paragraph", "id": "dup-blk-1", "content": []any{map[string]any{"type": "text", "text": "two"}}},
				},
			},
		})

		beforeAcquires := pool.Stat().AcquireCount()
		mustCall("PUT", draftPath, editorUser, invalidHTMLPayload, map[string]string{"If-Match": cur.etag}, 422, "VALIDATION_FAILED")
		mustCall("PUT", draftPath, editorUser, dupBlockIDPayload, map[string]string{"If-Match": cur.etag}, 422, "VALIDATION_FAILED")
		afterAcquires := pool.Stat().AcquireCount()
		if afterAcquires != beforeAcquires {
			t.Fatalf("out-of-tx invalid KDoc validation acquired DB connections: before=%d after=%d", beforeAcquires, afterAcquires)
		}

		// Preserve HTTP precedence on auth / preconditions / target syntax / role / archive + {}.
		mustCall("PUT", draftPath, "", invalidHTMLPayload, map[string]string{"If-Match": cur.etag}, 401, "UNAUTHENTICATED")

		badAuthReq, reqErr := http.NewRequest("PUT", srv.URL+"/api/v1"+draftPath, strings.NewReader(invalidHTMLPayload))
		if reqErr != nil {
			t.Fatal(reqErr)
		}
		badAuthReq.Header.Set("Authorization", "Bearer short")
		badAuthReq.Header.Set("Content-Type", "application/json")
		badAuthReq.Header.Set("If-Match", cur.etag)
		badAuthResp, doErr := client.Do(badAuthReq)
		if doErr != nil {
			t.Fatal(doErr)
		}
		_ = badAuthResp.Body.Close()
		if badAuthResp.StatusCode != 401 {
			t.Fatalf("malformed bearer status=%d, want 401", badAuthResp.StatusCode)
		}

		mustCall("PUT", draftPath, editorUser, invalidHTMLPayload, nil, 428, "PRECONDITION_REQUIRED")
		mustCall("PUT", draftPath, editorUser, invalidHTMLPayload, map[string]string{"If-Match": "unquoted-bad-etag"}, 400, "MALFORMED_REQUEST")
		badIDRes := mustCall("PUT", "/documents/bad!id/draft?locale=en", editorUser, invalidHTMLPayload, map[string]string{"If-Match": cur.etag}, 422, "VALIDATION_FAILED")
		if !strings.Contains(string(badIDRes.raw), `"/documentId"`) {
			t.Fatalf("expected /documentId validation pointer, got %s", badIDRes.raw)
		}
		mustCall("PUT", draftPath, viewerUser, `{}`, map[string]string{"If-Match": cur.etag}, 403, "FORBIDDEN")
		mustCall("PUT", "/documents/p8t32_missing_doc/draft?locale=en", editorUser, `{}`, map[string]string{"If-Match": cur.etag}, 404, "NOT_FOUND")

		archDraftPath := "/documents/" + archDocID + "/draft?locale=en"
		archDraft := mustCall("GET", archDraftPath, editorUser, "", nil, 200, "")
		mustCall("PUT", archDraftPath, editorUser, `{}`, map[string]string{"If-Match": archDraft.etag}, 409, "ARCHIVED")
	})

	// -------------------------------------------------------------------------
	// Subtest 2: PG jsonb::text body_sha256 & Go workingCopyVersion byte parity
	// across special characters, control bytes, HTML escapes, Unicode, nested
	// blocks, and numeric attributes.
	// -------------------------------------------------------------------------
	t.Run("digest_and_working_copy_version_byte_parity", func(t *testing.T) {
		exec, _, _, mustCall, createDoc := bindHelpers(t)
		docID := createDoc(spaceID, editorUser, nextIdem("s2-doc"), "Parity Initial", "seed")
		draftPath := "/documents/" + docID + "/draft?locale=en"
		cur := mustCall("GET", draftPath, editorUser, "", nil, 200, "")

		const (
			drwParityID = "p8t32_drw_par"
			astParityID = "p8t32_ast_par"
		)
		exec(`INSERT INTO assets(id,project_id,name,metadata_version) VALUES($1,$2,'Parity Asset','p8t32_am_par')`, astParityID, projID)
		exec(`INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES($1,1,'p8t32/par/1','image/png',4,$2)`, astParityID, strings.Repeat("a", 64))
		exec(`INSERT INTO drawings(id,project_id,title,current_version) VALUES($1,$2,'Parity Drawing',1)`, drwParityID, projID)
		exec(`INSERT INTO drawing_revisions(drawing_id,version,project_id,schema_object_key,schema_sha256,schema_byte_size,svg_object_key,svg_sha256,svg_byte_size,width_px,height_px)
  VALUES($1,1,$2,'p8t32/drw/par/s1',$3,10,'p8t32/drw/par/v1',$3,10,320,180)`, drwParityID, projID, strings.Repeat("a", 64))

		specialText := "a & b <script> > \"q\" \\slash\b\f\n\r\t\x01\x1f\u2028\u2029 ✅中文"
		richBody := map[string]any{
			"schema":  "kdoc",
			"version": 1,
			"type":    "document",
			"content": []any{
				map[string]any{
					"type": "blockquote",
					"id":   "par-bq",
					"content": []any{
						map[string]any{
							"type": "bulletList",
							"id":   "par-ul",
							"content": []any{
								map[string]any{
									"type": "listItem",
									"id":   "par-li",
									"content": []any{
										map[string]any{
											"type": "paragraph",
											"id":   "par-p1",
											"content": []any{
												map[string]any{
													"type": "text",
													"text": specialText,
													"marks": []any{
														map[string]any{
															"type":  "link",
															"attrs": map[string]any{"href": "https://example.test/?q=1&x=2"},
														},
													},
												},
											},
										},
									},
								},
							},
						},
					},
				},
				map[string]any{
					"type":  "image",
					"id":    "par-img",
					"attrs": map[string]any{"assetId": astParityID, "altText": specialText, "width": 640, "height": 480, "align": "center"},
				},
				map[string]any{
					"type":  "drawingBlock",
					"id":    "par-drw",
					"attrs": map[string]any{"drawingId": drwParityID, "version": 1, "title": specialText, "width": 720, "align": "left"},
				},
			},
		}

		putPayload := encode(map[string]any{
			"title":                    "Parity Title <with> & ✅",
			"audience":                 "Internal",
			"expectedApprovedRevision": nil,
			"body":                     richBody,
		})
		saved := mustCall("PUT", draftPath, editorUser, putPayload, map[string]string{"If-Match": cur.etag}, 200, "")
		reread := mustCall("GET", draftPath, editorUser, "", nil, 200, "")

		if saved.etag == "" || saved.etag != reread.etag {
			t.Fatalf("PUT ETag %q != GET ETag %q", saved.etag, reread.etag)
		}
		if saved.body["workingCopyVersion"] != reread.body["workingCopyVersion"] {
			t.Fatalf("PUT workingCopyVersion %v != GET %v", saved.body["workingCopyVersion"], reread.body["workingCopyVersion"])
		}
		putBodyBytes, _ := json.Marshal(saved.body["body"])
		getBodyBytes, _ := json.Marshal(reread.body["body"])
		if !bytes.Equal(putBodyBytes, getBodyBytes) {
			t.Fatalf("PUT body JSON != GET body JSON:\nPUT: %s\nGET: %s", putBodyBytes, getBodyBytes)
		}

		var storedSHA, pgSHA string
		if e := pool.QueryRow(ctx, `SELECT body_sha256, public.core_jsonb_sha256(body) FROM document_working_copies WHERE document_id=$1 AND locale='en'`, docID).Scan(&storedSHA, &pgSHA); e != nil {
			t.Fatal(e)
		}
		if storedSHA != pgSHA {
			t.Fatalf("document_working_copies.body_sha256=%s != public.core_jsonb_sha256(body)=%s", storedSHA, pgSHA)
		}

		// Chain next PUT immediately using ETag returned from PUT.
		chainPayload := encode(map[string]any{
			"title":                    "Parity Title <with> & ✅",
			"audience":                 "Internal",
			"expectedApprovedRevision": nil,
			"body":                     kdocPara("par-chained", "chained save ok"),
		})
		mustCall("PUT", draftPath, editorUser, chainPayload, map[string]string{"If-Match": saved.etag}, 200, "")
	})

	// -------------------------------------------------------------------------
	// Subtest 3: Body-only deduplication (no documents metadata rotation or
	// double events), O(1) has_unapproved_changes flip semantics, single-RT
	// X-Document-ETag / X-Document-Governance-ETag rules, and direct-SQL
	// trigger fallback.
	// -------------------------------------------------------------------------
	t.Run("body_only_dedup_unapproved_and_single_roundtrip_tokens", func(t *testing.T) {
		exec, scalarStr, countInt, mustCall, createDoc := bindHelpers(t)
		docID := createDoc(spaceID, editorUser, nextIdem("s3-doc"), "Dedup Title v1", "rev1 canonical body")
		extraDeleteDocID := createDoc(spaceID, editorUser, nextIdem("s3-deldoc"), "Delete Token Doc", "to delete later")
		draftPath := "/documents/" + docID + "/draft?locale=en"

		draft0 := mustCall("GET", draftPath, editorUser, "", nil, 200, "")
		revBody := encode(map[string]any{
			"expectedWorkingCopyVersion": draft0.body["workingCopyVersion"],
			"expectedApprovedRevision":   nil,
		})
		mustCall("POST", "/documents/"+docID+"/revisions?locale=en", editorUser, revBody, map[string]string{"Idempotency-Key": nextIdem("s3-rev1")}, 201, "")
		edSubmit := mustCall("GET", "/documents/"+docID+"/editorial?locale=en", editorUser, "", nil, 200, "")
		mustCall("POST", "/documents/"+docID+"/editorial?locale=en", editorUser, encode(map[string]any{
			"action":                   "submit",
			"revision":                 1,
			"expectedApprovedRevision": nil,
		}), map[string]string{"If-Match": edSubmit.etag, "Idempotency-Key": nextIdem("s3-sub1")}, 200, "")
		ed0 := mustCall("GET", "/documents/"+docID+"/editorial?locale=en", revUser, "", nil, 200, "")
		mustCall("POST", "/documents/"+docID+"/editorial?locale=en", revUser, encode(map[string]any{
			"action":                   "approve",
			"revision":                 1,
			"expectedApprovedRevision": nil,
		}), map[string]string{"If-Match": ed0.etag, "Idempotency-Key": nextIdem("s3-app1")}, 200, "")

		// Ensure has_unapproved_changes is false after approval matching rev 1.
		if got := scalarStr(`SELECT has_unapproved_changes::text FROM document_working_copies WHERE document_id=$1 AND locale='en'`, docID); got != "false" {
			t.Fatalf("expected has_unapproved_changes=false after approval, got %s", got)
		}

		readDocMetaState := func(targetDoc string) (metaVer string, updatedAtNano int64, evCount int, auditCount int) {
			t.Helper()
			var updatedAt time.Time
			if e := pool.QueryRow(ctx, `SELECT metadata_version, updated_at FROM documents WHERE id=$1`, targetDoc).Scan(&metaVer, &updatedAt); e != nil {
				t.Fatal(e)
			}
			evCount = countInt(`SELECT count(*) FROM outbox_events WHERE project_id=$1 AND event_type='core.change.v1' AND aggregate_id=$2`, projID, targetDoc)
			auditCount = countInt(`SELECT count(*) FROM core_change_audit a JOIN outbox_events e ON e.id=a.event_id WHERE e.project_id=$1 AND e.aggregate_id=$2`, projID, targetDoc)
			return metaVer, updatedAt.UnixNano(), evCount, auditCount
		}
		snapshotEventIDs := func(targetDoc string) []string {
			t.Helper()
			rows, e := pool.Query(ctx, `SELECT id FROM outbox_events WHERE project_id=$1 AND event_type='core.change.v1' AND aggregate_id=$2`, projID, targetDoc)
			if e != nil {
				t.Fatal(e)
			}
			defer rows.Close()
			ids := []string{}
			for rows.Next() {
				var id string
				if sErr := rows.Scan(&id); sErr != nil {
					t.Fatal(sErr)
				}
				ids = append(ids, id)
			}
			if rows.Err() != nil {
				t.Fatal(rows.Err())
			}
			return ids
		}
		newEventKinds := func(targetDoc string, prevIDs []string) ([]string, []string) {
			t.Helper()
			if prevIDs == nil {
				prevIDs = []string{}
			}
			rows, e := pool.Query(ctx, `SELECT id, payload->'target'->>'kind' FROM outbox_events WHERE project_id=$1 AND event_type='core.change.v1' AND aggregate_id=$2 AND NOT (id = ANY($3))`, projID, targetDoc, prevIDs)
			if e != nil {
				t.Fatal(e)
			}
			defer rows.Close()
			var kinds []string
			nextIDs := append([]string(nil), prevIDs...)
			for rows.Next() {
				var id, k string
				if sErr := rows.Scan(&id, &k); sErr != nil {
					t.Fatal(sErr)
				}
				nextIDs = append(nextIDs, id)
				kinds = append(kinds, k)
			}
			if rows.Err() != nil {
				t.Fatal(rows.Err())
			}
			sort.Strings(kinds)
			return kinds, nextIDs
		}

		meta0, updated0, ev0, aud0 := readDocMetaState(docID)
		seenDocEvents := snapshotEventIDs(docID)
		docGet0 := mustCall("GET", "/documents/"+docID, editorUser, "", nil, 200, "")
		curDraft := mustCall("GET", draftPath, editorUser, "", nil, 200, "")

		// Case A: Body-only edit flipping has_unapproved_changes (false -> true).
		saveA := mustCall("PUT", draftPath, editorUser, encode(map[string]any{
			"title":                    "Dedup Title v1",
			"audience":                 "Public",
			"expectedApprovedRevision": 1,
			"body":                     kdocPara("blk-s3-a", "modified body step A"),
		}), map[string]string{"If-Match": curDraft.etag}, 200, "")
		if got := scalarStr(`SELECT has_unapproved_changes::text FROM document_working_copies WHERE document_id=$1 AND locale='en'`, docID); got != "true" {
			t.Fatalf("Case A: has_unapproved_changes=%s, want true", got)
		}
		metaA, updatedA, evA, audA := readDocMetaState(docID)
		if metaA != meta0 || updatedA != updated0 {
			t.Fatalf("Case A body-only edit mutated documents row: meta %s->%s, updated %d->%d", meta0, metaA, updated0, updatedA)
		}
		if evA != ev0+1 || audA != aud0+1 {
			t.Fatalf("Case A expected +1 outbox/+1 audit, got ev %d->%d, aud %d->%d", ev0, evA, aud0, audA)
		}
		var deltaKinds []string
		deltaKinds, seenDocEvents = newEventKinds(docID, seenDocEvents)
		if !reflect.DeepEqual(deltaKinds, []string{"document_working_copy"}) {
			t.Fatalf("Case A unexpected event kinds: %v", deltaKinds)
		}
		docETagA := saveA.headers.Get("X-Document-ETag")
		govETagA := saveA.headers.Get("X-Document-Governance-ETag")
		if docETagA == "" || docETagA == docGet0.etag {
			t.Fatalf("Case A expected updated X-Document-ETag when hasUnapprovedChanges flipped, got %q (prev %q)", docETagA, docGet0.etag)
		}
		docGetA := mustCall("GET", "/documents/"+docID, editorUser, "", nil, 200, "")
		govGetA := mustCall("GET", "/documents/"+docID+"/governance", editorUser, "", nil, 200, "")
		if docETagA != docGetA.etag || govETagA != govGetA.etag {
			t.Fatalf("Case A header ETag mismatch: X-Document-ETag=%q want %q; X-Document-Governance-ETag=%q want %q", docETagA, docGetA.etag, govETagA, govGetA.etag)
		}

		// Case B: Second body-only edit keeping has_unapproved_changes (true -> true).
		saveB := mustCall("PUT", draftPath, editorUser, encode(map[string]any{
			"title":                    "Dedup Title v1",
			"audience":                 "Public",
			"expectedApprovedRevision": 1,
			"body":                     kdocPara("blk-s3-b", "modified body step B"),
		}), map[string]string{"If-Match": saveA.etag}, 200, "")
		metaB, updatedB, evB, audB := readDocMetaState(docID)
		if metaB != meta0 || updatedB != updated0 {
			t.Fatalf("Case B body-only edit mutated documents row")
		}
		if evB != evA+1 || audB != audA+1 {
			t.Fatalf("Case B expected +1 outbox/+1 audit, got ev %d->%d, aud %d->%d", evA, evB, audA, audB)
		}
		deltaKinds, seenDocEvents = newEventKinds(docID, seenDocEvents)
		if !reflect.DeepEqual(deltaKinds, []string{"document_working_copy"}) {
			t.Fatalf("Case B unexpected event kinds: %v", deltaKinds)
		}
		if got := saveB.headers.Get("X-Document-ETag"); got != "" {
			t.Fatalf("Case B expected omitted X-Document-ETag when neither metadata nor hasUnapprovedChanges changed, got %q", got)
		}
		if saveB.headers.Get("X-Document-Governance-ETag") != govGetA.etag {
			t.Fatalf("Case B governance ETag mismatch: got %q, want %q", saveB.headers.Get("X-Document-Governance-ETag"), govGetA.etag)
		}
		docGetB := mustCall("GET", "/documents/"+docID, editorUser, "", nil, 200, "")
		if docGetB.etag != docETagA {
			t.Fatalf("Case B Document ETag drifted without header: %q != %q", docGetB.etag, docETagA)
		}

		// Case C: Body-only revert back to exact Revision 1 body (true -> false via O(1) body_sha256).
		var rev1Body map[string]any
		var rev1Key string
		var rev1BodyBytes []byte
		if e := pool.QueryRow(ctx, `SELECT body::text FROM document_revisions WHERE document_id=$1 AND locale='en' AND revision_no=1`, docID).Scan(&rev1Key); e != nil {
			t.Fatal(e)
		}
		rev1BodyBytes = []byte(rev1Key)
		if e := json.Unmarshal(rev1BodyBytes, &rev1Body); e != nil {
			t.Fatal(e)
		}
		saveC := mustCall("PUT", draftPath, editorUser, encode(map[string]any{
			"title":                    "Dedup Title v1",
			"audience":                 "Public",
			"expectedApprovedRevision": 1,
			"body":                     rev1Body,
		}), map[string]string{"If-Match": saveB.etag}, 200, "")
		if got := scalarStr(`SELECT has_unapproved_changes::text FROM document_working_copies WHERE document_id=$1 AND locale='en'`, docID); got != "false" {
			t.Fatalf("Case C: O(1) revert failed, has_unapproved_changes=%s, want false", got)
		}
		metaC, updatedC, evC, audC := readDocMetaState(docID)
		if metaC != meta0 || updatedC != updated0 {
			t.Fatalf("Case C body-only revert mutated documents row")
		}
		if evC != evB+1 || audC != audB+1 {
			t.Fatalf("Case C expected +1 outbox/+1 audit, got ev %d->%d, aud %d->%d", evB, evC, audB, audC)
		}
		deltaKinds, seenDocEvents = newEventKinds(docID, seenDocEvents)
		if !reflect.DeepEqual(deltaKinds, []string{"document_working_copy"}) {
			t.Fatalf("Case C unexpected event kinds: %v", deltaKinds)
		}
		docETagC := saveC.headers.Get("X-Document-ETag")
		docGetC := mustCall("GET", "/documents/"+docID, editorUser, "", nil, 200, "")
		if docETagC == "" || docETagC != docGetC.etag {
			t.Fatalf("Case C expected flipped X-Document-ETag %q == %q", docETagC, docGetC.etag)
		}

		// Case D: Title edit rotates metadata_version, advances updated_at, emits 2 events,
		// and returns immediately usable X-Document-Governance-ETag with zero second GET.
		saveTitle := mustCall("PUT", draftPath, editorUser, encode(map[string]any{
			"title":                    "Dedup Title v2",
			"audience":                 "Public",
			"expectedApprovedRevision": 1,
			"body":                     rev1Body,
		}), map[string]string{"If-Match": saveC.etag}, 200, "")
		metaD, updatedD, evD, audD := readDocMetaState(docID)
		if metaD == meta0 || updatedD <= updated0 {
			t.Fatalf("Case D title change did not rotate metadata_version / advance updated_at: meta %s->%s updated %d->%d", meta0, metaD, updated0, updatedD)
		}
		if evD != evC+2 || audD != audC+2 {
			t.Fatalf("Case D expected +2 outbox/+2 audit, got ev %d->%d, aud %d->%d", evC, evD, audC, audD)
		}
		deltaKinds, seenDocEvents = newEventKinds(docID, seenDocEvents)
		if !reflect.DeepEqual(deltaKinds, []string{"document", "document_working_copy"}) {
			t.Fatalf("Case D unexpected event kinds: %v", deltaKinds)
		}
		govETagD := saveTitle.headers.Get("X-Document-Governance-ETag")
		docETagD := saveTitle.headers.Get("X-Document-ETag")
		if govETagD == "" || docETagD == "" {
			t.Fatalf("Case D missing X-Document-ETag or X-Document-Governance-ETag")
		}
		mustCall("PUT", "/documents/"+docID+"/governance", editorUser, `{"ownerUserId":"p8t32_ed","reviewDate":null,"expirationDate":null}`, map[string]string{"If-Match": govETagD}, 200, "")

		// Case E: Audience edit on standalone doc rotates metadata_version, emits 2 events,
		// and returns X-Document-ETag usable immediately for DELETE /documents/{id} without GET.
		delDraft := mustCall("GET", "/documents/"+extraDeleteDocID+"/draft?locale=en", editorUser, "", nil, 200, "")
		metaDel0, updDel0, evDel0, audDel0 := readDocMetaState(extraDeleteDocID)
		seenDelEvents := snapshotEventIDs(extraDeleteDocID)
		saveAud := mustCall("PUT", "/documents/"+extraDeleteDocID+"/draft?locale=en", editorUser, encode(map[string]any{
			"title":                    "Delete Token Doc",
			"audience":                 "Internal",
			"expectedApprovedRevision": nil,
			"body":                     kdocPara("blk-s3-del", "to delete later"),
		}), map[string]string{"If-Match": delDraft.etag}, 200, "")
		metaDel1, updDel1, evDel1, audDel1 := readDocMetaState(extraDeleteDocID)
		if metaDel1 == metaDel0 || updDel1 <= updDel0 {
			t.Fatalf("Case E audience change did not rotate metadata_version / advance updated_at")
		}
		if evDel1 != evDel0+2 || audDel1 != audDel0+2 {
			t.Fatalf("Case E expected +2 outbox/+2 audit, got ev %d->%d, aud %d->%d", evDel0, evDel1, audDel0, audDel1)
		}
		deltaDelKinds, _ := newEventKinds(extraDeleteDocID, seenDelEvents)
		if !reflect.DeepEqual(deltaDelKinds, []string{"document", "document_working_copy"}) {
			t.Fatalf("Case E unexpected event kinds: %v", deltaDelKinds)
		}
		delDocETag := saveAud.headers.Get("X-Document-ETag")
		if delDocETag == "" {
			t.Fatal("Case E missing X-Document-ETag")
		}
		mustCall("DELETE", "/documents/"+extraDeleteDocID, editorUser, `{}`, map[string]string{"If-Match": delDocETag}, 200, "")

		// Case F: Direct SQL fallback UPDATE without docfabric.precomputed_wc_meta GUC
		// still recomputes body_sha256, asset_ref_ids, drawing_refs, flips
		// has_unapproved_changes false->true via O(1) trigger comparison, and
		// synchronizes asset_content_references / drawing_content_references.
		fallbackDocID := createDoc(spaceID, editorUser, nextIdem("s3-sqlfb"), "Direct SQL Fallback", "before sql")
		fbDraft0 := mustCall("GET", "/documents/"+fallbackDocID+"/draft?locale=en", editorUser, "", nil, 200, "")
		mustCall("POST", "/documents/"+fallbackDocID+"/revisions?locale=en", editorUser, encode(map[string]any{
			"expectedWorkingCopyVersion": fbDraft0.body["workingCopyVersion"],
			"expectedApprovedRevision":   nil,
		}), map[string]string{"Idempotency-Key": nextIdem("s3-sqlfb-rev")}, 201, "")
		fbSub0 := mustCall("GET", "/documents/"+fallbackDocID+"/editorial?locale=en", editorUser, "", nil, 200, "")
		mustCall("POST", "/documents/"+fallbackDocID+"/editorial?locale=en", editorUser, encode(map[string]any{
			"action":                   "submit",
			"revision":                 1,
			"expectedApprovedRevision": nil,
		}), map[string]string{"If-Match": fbSub0.etag, "Idempotency-Key": nextIdem("s3-sqlfb-sub")}, 200, "")
		fbEd0 := mustCall("GET", "/documents/"+fallbackDocID+"/editorial?locale=en", revUser, "", nil, 200, "")
		mustCall("POST", "/documents/"+fallbackDocID+"/editorial?locale=en", revUser, encode(map[string]any{
			"action":                   "approve",
			"revision":                 1,
			"expectedApprovedRevision": nil,
		}), map[string]string{"If-Match": fbEd0.etag, "Idempotency-Key": nextIdem("s3-sqlfb-app")}, 200, "")
		if got := scalarStr(`SELECT has_unapproved_changes::text FROM document_working_copies WHERE document_id=$1 AND locale='en'`, fallbackDocID); got != "false" {
			t.Fatalf("Case F setup expected has_unapproved_changes=false, got %s", got)
		}
		exec(`INSERT INTO assets(id,project_id,name,metadata_version) VALUES('p8t32_ast_fb',$1,'SQL Fallback Asset','p8t32_am_fb')`, projID)
		exec(`INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES('p8t32_ast_fb',1,'p8t32/fb/1','image/png',4,$1)`, strings.Repeat("b", 64))
		exec(`INSERT INTO drawings(id,project_id,title,current_version) VALUES('p8t32_drw_fb',$1,'SQL Fallback Drawing',1)`, projID)
		exec(`INSERT INTO drawing_revisions(drawing_id,version,project_id,schema_object_key,schema_sha256,schema_byte_size,svg_object_key,svg_sha256,svg_byte_size,width_px,height_px)
  VALUES('p8t32_drw_fb',1,$1,'p8t32/drw/fb/s1',$2,10,'p8t32/drw/fb/v1',$2,10,320,180)`, projID, strings.Repeat("b", 64))
		fallbackBody := encode(map[string]any{
			"schema":  "kdoc",
			"version": 1,
			"type":    "document",
			"content": []any{
				map[string]any{"type": "image", "id": "fb-img", "attrs": map[string]any{"assetId": "p8t32_ast_fb"}},
				map[string]any{"type": "drawingBlock", "id": "fb-drw", "attrs": map[string]any{"drawingId": "p8t32_drw_fb", "version": 1}},
			},
		})
		exec(`UPDATE document_working_copies SET body = $1::jsonb WHERE document_id = $2 AND locale = 'en'`, fallbackBody, fallbackDocID)
		var fbSHA, fbPGSHA string
		var fbAssets, fbDrawings []string
		var fbUnapproved bool
		if e := pool.QueryRow(ctx, `SELECT body_sha256, public.core_jsonb_sha256(body), asset_ref_ids, drawing_refs, has_unapproved_changes
 FROM document_working_copies WHERE document_id=$1 AND locale='en'`, fallbackDocID).Scan(&fbSHA, &fbPGSHA, &fbAssets, &fbDrawings, &fbUnapproved); e != nil {
			t.Fatal(e)
		}
		if fbSHA != fbPGSHA || !reflect.DeepEqual(fbAssets, []string{"p8t32_ast_fb"}) || !reflect.DeepEqual(fbDrawings, []string{"p8t32_drw_fb:1"}) || !fbUnapproved {
			t.Fatalf("direct SQL fallback mismatch: sha=%s want=%s assets=%v drawings=%v unapproved=%v", fbSHA, fbPGSHA, fbAssets, fbDrawings, fbUnapproved)
		}
		if cnt := countInt(`SELECT count(*) FROM asset_content_references WHERE project_id=$1 AND asset_id='p8t32_ast_fb' AND source_kind='document_working_copies' AND source_id=$2`,
			projID, fmt.Sprintf(`["%s", "en"]`, fallbackDocID)); cnt != 1 {
			t.Fatalf("direct SQL fallback missing asset_content_references row (got %d)", cnt)
		}
		if cnt := countInt(`SELECT count(*) FROM drawing_content_references WHERE project_id=$1 AND drawing_id='p8t32_drw_fb' AND version=1 AND source_kind='document_working_copies' AND source_id=$2`,
			projID, fmt.Sprintf(`["%s", "en"]`, fallbackDocID)); cnt != 1 {
			t.Fatalf("direct SQL fallback missing drawing_content_references row (got %d)", cnt)
		}
	})

	// -------------------------------------------------------------------------
	// Subtest 4: Asset & Drawing reference tracking zero-regression, zero
	// spurious writes on text-only edits, replacement, clearing, and retired
	// asset tombstone rejection with complete rollback.
	// -------------------------------------------------------------------------
	t.Run("asset_and_drawing_reference_tracking_and_zero_spurious_writes", func(t *testing.T) {
		exec, scalarStr, countInt, mustCall, createDoc := bindHelpers(t)
		docID := createDoc(spaceID, editorUser, nextIdem("s4-doc"), "Ref Tracking Doc", "initial")
		draftPath := "/documents/" + docID + "/draft?locale=en"
		sourceID := fmt.Sprintf(`["%s", "en"]`, docID)

		const (
			ast1   = "p8t32_ast_1"
			ast2   = "p8t32_ast_2"
			astRet = "p8t32_ast_ret"
			drw1   = "p8t32_drw_1"
			jobRet = "p8t32_acj_1"
		)
		exec(`INSERT INTO assets(id,project_id,name,metadata_version) VALUES
  ($1,$4,'Asset One','p8t32_am1'),
  ($2,$4,'Asset Two','p8t32_am2'),
  ($3,$4,'Retired Asset','p8t32_am_ret')`, ast1, ast2, astRet, projID)
		exec(`INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES
  ($1,1,'p8t32/r1/1','image/png',4,$4),
  ($2,1,'p8t32/r2/1','image/png',4,$4),
  ($3,1,'p8t32/ret/1','image/png',4,$4)`, ast1, ast2, astRet, strings.Repeat("c", 64))
		exec(`INSERT INTO asset_cleanup_jobs(id,project_id,state,started_by) VALUES($1,$2,'completed',$3)`, jobRet, projID, adminUser)
		exec(`INSERT INTO asset_cleanup_candidates(job_id,asset_id,name,metadata_version,state,retired_at,finished_at)
  VALUES($1,$2,'Retired Asset','p8t32_am_ret','deleted',clock_timestamp(),clock_timestamp())`, jobRet, astRet)
		exec(`INSERT INTO drawings(id,project_id,title,current_version) VALUES($1,$2,'Tracked Drawing',2)`, drw1, projID)
		exec(`INSERT INTO drawing_revisions(drawing_id,version,project_id,schema_object_key,schema_sha256,schema_byte_size,svg_object_key,svg_sha256,svg_byte_size,width_px,height_px) VALUES
  ($1,1,$2,'p8t32/drw1/s1',$3,10,'p8t32/drw1/v1',$3,10,320,180),
  ($1,2,$2,'p8t32/drw1/s2',$3,10,'p8t32/drw1/v2',$3,10,320,180)`, drw1, projID, strings.Repeat("c", 64))

		makeRefBody := func(text string, assetID string, drawingVer int) map[string]any {
			blocks := []any{
				map[string]any{"type": "paragraph", "id": "ref-p1", "content": []any{map[string]any{"type": "text", "text": text}}},
			}
			if assetID != "" {
				blocks = append(blocks, map[string]any{"type": "image", "id": "ref-img", "attrs": map[string]any{"assetId": assetID}})
			}
			if drawingVer > 0 {
				blocks = append(blocks, map[string]any{"type": "drawingBlock", "id": "ref-drw", "attrs": map[string]any{"drawingId": drw1, "version": drawingVer}})
			}
			return map[string]any{"schema": "kdoc", "version": 1, "type": "document", "content": blocks}
		}

		dropGuards := func() {
			_, _ = pool.Exec(ctx, `DROP TRIGGER IF EXISTS p8t32_forbid_asset_ref_write ON public.asset_content_references`)
			_, _ = pool.Exec(ctx, `DROP TRIGGER IF EXISTS p8t32_forbid_drawing_ref_write ON public.drawing_content_references`)
			_, _ = pool.Exec(ctx, `DROP FUNCTION IF EXISTS public.p8t32_forbid_ref_write()`)
		}
		t.Cleanup(dropGuards)

		cur := mustCall("GET", draftPath, editorUser, "", nil, 200, "")
		// 1. Add A1 + D1:v1
		s1 := mustCall("PUT", draftPath, editorUser, encode(map[string]any{
			"title":                    "Ref Tracking Doc",
			"audience":                 "Public",
			"expectedApprovedRevision": nil,
			"body":                     makeRefBody("with v1 refs", ast1, 1),
		}), map[string]string{"If-Match": cur.etag}, 200, "")

		var wcAssets, wcDrawings []string
		if e := pool.QueryRow(ctx, `SELECT asset_ref_ids, drawing_refs FROM document_working_copies WHERE document_id=$1 AND locale='en'`, docID).Scan(&wcAssets, &wcDrawings); e != nil {
			t.Fatal(e)
		}
		if !reflect.DeepEqual(wcAssets, []string{ast1}) || !reflect.DeepEqual(wcDrawings, []string{drw1 + ":1"}) {
			t.Fatalf("unexpected wc ref arrays: assets=%v drawings=%v", wcAssets, wcDrawings)
		}
		if countInt(`SELECT count(*) FROM asset_content_references WHERE project_id=$1 AND asset_id=$2 AND source_kind='document_working_copies' AND source_id=$3`, projID, ast1, sourceID) != 1 ||
			countInt(`SELECT count(*) FROM drawing_content_references WHERE project_id=$1 AND drawing_id=$2 AND version=1 AND source_kind='document_working_copies' AND source_id=$3`, projID, drw1, sourceID) != 1 {
			t.Fatal("ledger missing initial A1 / D1:v1 references")
		}

		// 2. Install temporary BEFORE INSERT OR DELETE guards on both reference
		// ledger tables, then perform text-only save keeping A1 + D1:v1 unchanged.
		exec(`CREATE OR REPLACE FUNCTION public.p8t32_forbid_ref_write() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  RAISE EXCEPTION 'spurious reference ledger write on % (%)', TG_TABLE_NAME, TG_OP;
END; $$`)
		exec(`DROP TRIGGER IF EXISTS p8t32_forbid_asset_ref_write ON public.asset_content_references`)
		exec(`CREATE TRIGGER p8t32_forbid_asset_ref_write BEFORE INSERT OR DELETE ON public.asset_content_references
  FOR EACH ROW EXECUTE FUNCTION public.p8t32_forbid_ref_write()`)
		exec(`DROP TRIGGER IF EXISTS p8t32_forbid_drawing_ref_write ON public.drawing_content_references`)
		exec(`CREATE TRIGGER p8t32_forbid_drawing_ref_write BEFORE INSERT OR DELETE ON public.drawing_content_references
  FOR EACH ROW EXECUTE FUNCTION public.p8t32_forbid_ref_write()`)

		s2 := mustCall("PUT", draftPath, editorUser, encode(map[string]any{
			"title":                    "Ref Tracking Doc",
			"audience":                 "Public",
			"expectedApprovedRevision": nil,
			"body":                     makeRefBody("text edited, same refs", ast1, 1),
		}), map[string]string{"If-Match": s1.etag}, 200, "")
		dropGuards()

		// 3. Replace A1 + D1:v1 -> A2 + D1:v2
		s3 := mustCall("PUT", draftPath, editorUser, encode(map[string]any{
			"title":                    "Ref Tracking Doc",
			"audience":                 "Public",
			"expectedApprovedRevision": nil,
			"body":                     makeRefBody("with v2 refs", ast2, 2),
		}), map[string]string{"If-Match": s2.etag}, 200, "")
		if countInt(`SELECT count(*) FROM asset_content_references WHERE project_id=$1 AND source_kind='document_working_copies' AND source_id=$2`, projID, sourceID) != 1 ||
			countInt(`SELECT count(*) FROM asset_content_references WHERE project_id=$1 AND asset_id=$2 AND source_kind='document_working_copies' AND source_id=$3`, projID, ast2, sourceID) != 1 {
			t.Fatal("asset reference ledger did not replace A1 with A2")
		}
		if countInt(`SELECT count(*) FROM drawing_content_references WHERE project_id=$1 AND source_kind='document_working_copies' AND source_id=$2`, projID, sourceID) != 1 ||
			countInt(`SELECT count(*) FROM drawing_content_references WHERE project_id=$1 AND drawing_id=$2 AND version=2 AND source_kind='document_working_copies' AND source_id=$3`, projID, drw1, sourceID) != 1 {
			t.Fatal("drawing reference ledger did not replace D1:v1 with D1:v2")
		}

		// 4. Remove all references -> ledgers must drain to zero for this source.
		s4 := mustCall("PUT", draftPath, editorUser, encode(map[string]any{
			"title":                    "Ref Tracking Doc",
			"audience":                 "Public",
			"expectedApprovedRevision": nil,
			"body":                     makeRefBody("no refs remaining", "", 0),
		}), map[string]string{"If-Match": s3.etag}, 200, "")
		if countInt(`SELECT count(*) FROM asset_content_references WHERE project_id=$1 AND source_kind='document_working_copies' AND source_id=$2`, projID, sourceID) != 0 ||
			countInt(`SELECT count(*) FROM drawing_content_references WHERE project_id=$1 AND source_kind='document_working_copies' AND source_id=$2`, projID, sourceID) != 0 {
			t.Fatal("reference ledgers did not drain to zero after clearing refs")
		}

		// 5. Attempt referencing retired asset -> 422 VALIDATION_FAILED (asset_unavailable) + full rollback.
		beforeDraftSHA := scalarStr(`SELECT body_sha256 FROM document_working_copies WHERE document_id=$1 AND locale='en'`, docID)
		retRes := mustCall("PUT", draftPath, editorUser, encode(map[string]any{
			"title":                    "Ref Tracking Doc",
			"audience":                 "Public",
			"expectedApprovedRevision": nil,
			"body":                     makeRefBody("retired probe", astRet, 1),
		}), map[string]string{"If-Match": s4.etag}, 422, "VALIDATION_FAILED")
		errsSlice, _ := retRes.body["errors"].([]any)
		foundUnavailable := false
		for _, rawErr := range errsSlice {
			if m, ok := rawErr.(map[string]any); ok && m["code"] == "asset_unavailable" {
				foundUnavailable = true
				break
			}
		}
		if !foundUnavailable {
			t.Fatalf("expected error code asset_unavailable, got %s", retRes.raw)
		}
		afterDraftSHA := scalarStr(`SELECT body_sha256 FROM document_working_copies WHERE document_id=$1 AND locale='en'`, docID)
		if afterDraftSHA != beforeDraftSHA ||
			countInt(`SELECT count(*) FROM asset_content_references WHERE project_id=$1 AND source_kind='document_working_copies' AND source_id=$2`, projID, sourceID) != 0 ||
			countInt(`SELECT count(*) FROM drawing_content_references WHERE project_id=$1 AND source_kind='document_working_copies' AND source_id=$2`, projID, sourceID) != 0 {
			t.Fatal("retired asset rejection did not roll back draft/reference ledgers cleanly")
		}
	})

	// -------------------------------------------------------------------------
	// Subtest 5: Concurrent 12-document draft saves interleaved with live ACL
	// mutations (space_role_grants, document_role_grants, permission_mode,
	// project_memberships, team_memberships) + mid-flight user revocation.
	// Zero 5xx / 40P01 deadlocks and zero unauthorized post-revocation writes.
	// -------------------------------------------------------------------------
	t.Run("concurrent_multi_doc_saves_with_acl_mutations_matrix", func(t *testing.T) {
		exec, scalarStr, countInt, mustCall, createDoc := bindHelpers(t)
		const (
			docCount = 12
			concAst1 = "p8t32_conc_a1"
			concAst2 = "p8t32_conc_a2"
			concDrw  = "p8t32_conc_d1"
		)
		exec(`INSERT INTO assets(id,project_id,name,metadata_version) VALUES
  ($1,$3,'Conc Asset 1','p8t32_cam1'),
  ($2,$3,'Conc Asset 2','p8t32_cam2')`, concAst1, concAst2, projID)
		exec(`INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES
  ($1,1,'p8t32/c1/1','image/png',4,$3),
  ($2,1,'p8t32/c2/1','image/png',4,$3)`, concAst1, concAst2, strings.Repeat("d", 64))
		exec(`INSERT INTO drawings(id,project_id,title,current_version) VALUES($1,$2,'Conc Drawing',2)`, concDrw, projID)
		exec(`INSERT INTO drawing_revisions(drawing_id,version,project_id,schema_object_key,schema_sha256,schema_byte_size,svg_object_key,svg_sha256,svg_byte_size,width_px,height_px) VALUES
  ($1,1,$2,'p8t32/cdrw/s1',$3,10,'p8t32/cdrw/v1',$3,10,320,180),
  ($1,2,$2,'p8t32/cdrw/s2',$3,10,'p8t32/cdrw/v2',$3,10,320,180)`, concDrw, projID, strings.Repeat("d", 64))

		aclSpace := "p8t32_acl_sp"
		exec(`INSERT INTO spaces(id,project_id,name,permission_mode) VALUES($1,$2,'ACL Matrix Space','inherit')`, aclSpace, projID)

		docIDs := make([]string, docCount)
		docETags := make([]string, docCount)
		for i := 0; i < docCount; i++ {
			id := createDoc(spaceID, adminUser, nextIdem(fmt.Sprintf("s5-d%02d", i)), fmt.Sprintf("Conc Doc %02d", i), fmt.Sprintf("init-%02d", i))
			docIDs[i] = id
			d := mustCall("GET", "/documents/"+id+"/draft?locale=en", adminUser, "", nil, 200, "")
			docETags[i] = d.etag
		}
		aclCustomDoc := createDoc(spaceID, adminUser, nextIdem("s5-acldoc"), "ACL Target Doc", "acl target")
		revokeDoc := createDoc(spaceID, adminUser, nextIdem("s5-revdoc"), "Revoke Target Doc", "before revoke")
		revokeDraft := mustCall("GET", "/documents/"+revokeDoc+"/draft?locale=en", revokedUsr, "", nil, 200, "")

		var (
			errMu     sync.Mutex
			failures  []string
			deadlocks atomic.Int64
			status5xx atomic.Int64
		)
		recordFailure := func(msg string) {
			errMu.Lock()
			failures = append(failures, msg)
			errMu.Unlock()
		}
		isDeadlockBody := func(raw []byte) bool {
			return strings.Contains(string(raw), "40P01") || strings.Contains(strings.ToLower(string(raw)), "deadlock")
		}
		checkReply := func(label string, r p8t32Reply, e error) {
			if e != nil {
				var pgErr *pgconn.PgError
				if errors.As(e, &pgErr) && pgErr.Code == "40P01" {
					deadlocks.Add(1)
				}
				recordFailure(fmt.Sprintf("%s transport error: %v", label, e))
				return
			}
			if r.status >= 500 || isDeadlockBody(r.raw) {
				if isDeadlockBody(r.raw) {
					deadlocks.Add(1)
				}
				status5xx.Add(1)
				recordFailure(fmt.Sprintf("%s server error %d: %s", label, r.status, r.raw))
			}
		}

		// Start concurrent matrix:
		//  - 12 doc editor workers (serial per doc, concurrent across 12 docs)
		//  - 5 live ACL mutation workers (space_role_grants, document_role_grants,
		//    documents.permission_mode inherit<->custom, project_memberships, team_memberships)
		//  - 1 revocation worker + revokedUser probing continuously after revocation.
		startCh := make(chan struct{})
		var docWorkersWG sync.WaitGroup
		editorSucceeded := make([]atomic.Int64, docCount)

		for idx := 0; idx < docCount; idx++ {
			docWorkersWG.Add(1)
			go func(i int) {
				defer docWorkersWG.Done()
				<-startCh
				curTag := docETags[i]
				baseTitle := fmt.Sprintf("Conc Doc %02d", i)
				for round := 0; round < 6; round++ {
					title := baseTitle
					if round%3 == 1 {
						title = fmt.Sprintf("%s r%d", baseTitle, round)
					}
					blocks := []any{
						map[string]any{"type": "paragraph", "id": fmt.Sprintf("c-%02d-p", i), "content": []any{map[string]any{"type": "text", "text": fmt.Sprintf("doc-%02d-round-%d", i, round)}}},
					}
					switch round % 3 {
					case 0:
						blocks = append(blocks,
							map[string]any{"type": "image", "id": fmt.Sprintf("c-%02d-img", i), "attrs": map[string]any{"assetId": concAst1}},
							map[string]any{"type": "drawingBlock", "id": fmt.Sprintf("c-%02d-drw", i), "attrs": map[string]any{"drawingId": concDrw, "version": 1}},
						)
					case 1:
						blocks = append(blocks,
							map[string]any{"type": "image", "id": fmt.Sprintf("c-%02d-img", i), "attrs": map[string]any{"assetId": concAst2}},
							map[string]any{"type": "drawingBlock", "id": fmt.Sprintf("c-%02d-drw", i), "attrs": map[string]any{"drawingId": concDrw, "version": 2}},
						)
					}
					payload, encErr := encodeSafe(map[string]any{
						"title":                    title,
						"audience":                 "Public",
						"expectedApprovedRevision": nil,
						"body":                     map[string]any{"schema": "kdoc", "version": 1, "type": "document", "content": blocks},
					})
					if encErr != nil {
						recordFailure(fmt.Sprintf("doc-%02d-r%d encode error: %v", i, round, encErr))
						return
					}
					r, e := call("PUT", "/documents/"+docIDs[i]+"/draft?locale=en", adminUser, payload, map[string]string{"If-Match": curTag})
					checkReply(fmt.Sprintf("doc-%02d-r%d", i, round), r, e)
					if e != nil {
						return
					}
					if r.status != 200 {
						recordFailure(fmt.Sprintf("doc-%02d round %d status=%d body=%s", i, round, r.status, r.raw))
						return
					}
					curTag = r.etag
					editorSucceeded[i].Add(1)
				}
			}(idx)
		}

		// Revocation worker: revokedUsr writes 2 successful rounds, then adminUser
		// revokes revokedUsr's Project + Org/Doc editor capability (project role -> null),
		// then revokedUsr sends post-revocation saves with sentinel text.
		var postRevokeWG sync.WaitGroup
		postRevokeWG.Add(1)
		go func() {
			defer postRevokeWG.Done()
			<-startCh
			curRevTag := revokeDraft.etag
			for round := 0; round < 2; round++ {
				payload, encErr := encodeSafe(map[string]any{
					"title":                    "Revoke Target Doc",
					"audience":                 "Public",
					"expectedApprovedRevision": nil,
					"body":                     kdocPara("rev-p1", fmt.Sprintf("before-revoke-%d", round)),
				})
				if encErr != nil {
					recordFailure(fmt.Sprintf("pre-revoke-%d encode error: %v", round, encErr))
					return
				}
				r, e := call("PUT", "/documents/"+revokeDoc+"/draft?locale=en", revokedUsr, payload, map[string]string{"If-Match": curRevTag})
				checkReply(fmt.Sprintf("pre-revoke-%d", round), r, e)
				if e != nil || r.status != 200 {
					recordFailure(fmt.Sprintf("pre-revoke save %d failed: status=%d err=%v body=%s", round, r.status, e, r.raw))
					return
				}
				curRevTag = r.etag
			}

			// Admin revokes revokedUsr from project_memberships with retry on 412.
			revokedCommitted := false
			for attempt := 0; attempt < 40; attempt++ {
				permGet, e := call("GET", "/projects/"+projID+"/permissions", adminUser, "", nil)
				checkReply("revoke-get-perm", permGet, e)
				if e != nil || permGet.status != 200 {
					continue
				}
				permPut, e := call("PUT", "/projects/"+projID+"/permissions", adminUser, fmt.Sprintf(`{"userId":%q,"role":null}`, revokedUsr), map[string]string{"If-Match": permGet.etag})
				checkReply("revoke-put-perm", permPut, e)
				if e == nil && permPut.status == 200 {
					revokedCommitted = true
					break
				}
				if permPut.status != 412 && permPut.status != 409 {
					recordFailure(fmt.Sprintf("unexpected revoke status %d: %s", permPut.status, permPut.raw))
					break
				}
			}
			if !revokedCommitted {
				recordFailure("failed to revoke revokedUsr permissions within retries")
				return
			}

			// Probe post-revocation saves with unmistakable sentinel text.
			for probe := 0; probe < 5; probe++ {
				payload, encErr := encodeSafe(map[string]any{
					"title":                    "Revoke Target Doc",
					"audience":                 "Public",
					"expectedApprovedRevision": nil,
					"body":                     kdocPara("rev-p1", fmt.Sprintf("AFTER_REVOKE_SENTINEL_%d", probe)),
				})
				if encErr != nil {
					recordFailure(fmt.Sprintf("post-revoke-probe-%d encode error: %v", probe, encErr))
					continue
				}
				r, e := call("PUT", "/documents/"+revokeDoc+"/draft?locale=en", revokedUsr, payload, map[string]string{"If-Match": curRevTag})
				checkReply(fmt.Sprintf("post-revoke-probe-%d", probe), r, e)
				if e != nil {
					continue
				}
				if r.status != 403 && r.status != 404 {
					recordFailure(fmt.Sprintf("post-revocation save %d bypassed auth: status=%d body=%s", probe, r.status, r.raw))
				}
			}
		}()

		var aclWG sync.WaitGroup
		aclDone := make(chan struct{})
		aclStep := func(name, getPath, putPath string, bodies []string) {
			defer aclWG.Done()
			<-startCh
			idx := 0
			for {
				select {
				case <-aclDone:
					return
				default:
				}
				body := bodies[idx%len(bodies)]
				idx++
				for attempt := 0; attempt < 40; attempt++ {
					g, ge := call("GET", getPath, adminUser, "", nil)
					checkReply(name+"-get", g, ge)
					if ge != nil || g.status != 200 {
						break
					}
					p, pe := call("PUT", putPath, adminUser, body, map[string]string{"If-Match": g.etag})
					checkReply(name+"-put", p, pe)
					if pe != nil || p.status == 200 {
						break
					}
					if p.status != 412 && p.status != 409 {
						recordFailure(fmt.Sprintf("acl %s failed %d: %s", name, p.status, p.raw))
						break
					}
				}
			}
		}

		aclWG.Add(5)
		go aclStep("space_role_grants", "/projects/"+projID+"/permissions?spaceId="+aclSpace, "/projects/"+projID+"/permissions?spaceId="+aclSpace, []string{
			fmt.Sprintf(`{"userId":%q,"role":"editor"}`, aclUsr),
			fmt.Sprintf(`{"userId":%q,"role":null}`, aclUsr),
		})
		go aclStep("document_role_grants", "/projects/"+projID+"/permissions?documentId="+aclCustomDoc, "/projects/"+projID+"/permissions?documentId="+aclCustomDoc, []string{
			fmt.Sprintf(`{"userId":%q,"role":"editor","mode":"custom"}`, aclUsr),
			fmt.Sprintf(`{"userId":%q,"role":null,"mode":"custom"}`, aclUsr),
		})
		go aclStep("document_permission_mode", "/projects/"+projID+"/permissions?documentId="+aclCustomDoc, "/projects/"+projID+"/permissions?documentId="+aclCustomDoc, []string{
			`{"mode":"custom"}`,
			`{"mode":"inherit"}`,
		})
		go aclStep("project_memberships", "/projects/"+projID+"/permissions", "/projects/"+projID+"/permissions", []string{
			fmt.Sprintf(`{"userId":%q,"role":"editor"}`, aclUsr),
			fmt.Sprintf(`{"userId":%q,"role":"viewer"}`, aclUsr),
		})
		go aclStep("team_memberships", "/teams/"+teamID, "/teams/"+teamID+"/members", []string{
			fmt.Sprintf(`{"userIds":[%q,%q]}`, aclUsr, editorUser),
			fmt.Sprintf(`{"userIds":[%q]}`, aclUsr),
		})

		close(startCh)
		docWorkersWG.Wait()
		postRevokeWG.Wait()
		close(aclDone)
		aclWG.Wait()

		if deadlocks.Load() > 0 || status5xx.Load() > 0 {
			t.Fatalf("matrix observed deadlocks=%d status5xx=%d failures=%v", deadlocks.Load(), status5xx.Load(), failures)
		}
		if len(failures) > 0 {
			t.Fatalf("matrix failures: %v", failures)
		}
		for i := 0; i < docCount; i++ {
			if got := editorSucceeded[i].Load(); got != 6 {
				t.Fatalf("doc %d completed %d/6 concurrent saves", i, got)
			}
			var wcBodyText, storedSHA, pgSHA string
			if e := pool.QueryRow(ctx, `SELECT body::text, body_sha256, public.core_jsonb_sha256(body) FROM document_working_copies WHERE document_id=$1 AND locale='en'`, docIDs[i]).Scan(&wcBodyText, &storedSHA, &pgSHA); e != nil {
				t.Fatal(e)
			}
			if storedSHA != pgSHA {
				t.Fatalf("doc %s digest drift after concurrency: stored=%s pg=%s", docIDs[i], storedSHA, pgSHA)
			}
			// Final round (round=5 -> 5%3=2) had no image/drawingBlock; confirm ledgers match.
			srcID := fmt.Sprintf(`["%s", "en"]`, docIDs[i])
			if cnt := countInt(`SELECT count(*) FROM asset_content_references WHERE project_id=$1 AND source_kind='document_working_copies' AND source_id=$2`, projID, srcID); cnt != 0 {
				t.Fatalf("doc %s retained stale asset refs: %d", docIDs[i], cnt)
			}
			if cnt := countInt(`SELECT count(*) FROM drawing_content_references WHERE project_id=$1 AND source_kind='document_working_copies' AND source_id=$2`, projID, srcID); cnt != 0 {
				t.Fatalf("doc %s retained stale drawing refs: %d", docIDs[i], cnt)
			}
		}

		// Confirm zero sentinel leakage into revokeDoc DB state.
		if bodyStr := scalarStr(`SELECT body::text FROM document_working_copies WHERE document_id=$1 AND locale='en'`, revokeDoc); strings.Contains(bodyStr, "AFTER_REVOKE_SENTINEL") {
			t.Fatalf("post-revocation sentinel leaked into DB: %s", bodyStr)
		}
	})
}
