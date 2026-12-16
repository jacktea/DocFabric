package core

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func mustExecCoreSQL(t *testing.T, ctx context.Context, pool *pgxpool.Pool, sql string, args ...any) {
	t.Helper()
	if _, err := pool.Exec(ctx, sql, args...); err != nil {
		t.Fatalf("exec %q: %v", sql, err)
	}
}

func runCoreSessionTx(
	t *testing.T,
	ctx context.Context,
	pool *pgxpool.Pool,
	api *API,
	principal string,
	operation string,
	body map[string]json.RawMessage,
	headers map[string]string,
	fn func(s *projectSession) (*projectResponse, error),
) (*projectResponse, error) {
	t.Helper()
	tx, err := pool.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `SELECT set_config('docfabric.actor_id',$1,true), set_config('docfabric.operation',$2,true), set_config('docfabric.mutation_id',$3,true)`,
		principal, operation, randomSecretToken()); err != nil {
		return nil, err
	}
	req := httptest.NewRequest(http.MethodPost, "/api/v1/test", nil)
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	s := &projectSession{
		ctx:       ctx,
		tx:        tx,
		principal: principal,
		api:       api,
		wire:      &projectWire{request: req, body: body},
	}
	resp, err := fn(s)
	if err != nil {
		return resp, err
	}
	if resp != nil && resp.status >= 400 {
		return resp, nil
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return resp, nil
}

func sampleKDocBody(id, text string) map[string]any {
	return map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type": "paragraph",
				"id":   id,
				"content": []any{
					map[string]any{"type": "text", "text": text},
				},
			},
		},
	}
}

func TestScopedSessionLockOrderAndIsolationIntegration(t *testing.T) {
	t.Run("parallel_isolated_databases_same_primary_keys", func(t *testing.T) {
		for _, branch := range []struct {
			name    string
			orgName string
		}{
			{"branch_a", "Isolated Branch A"},
			{"branch_b", "Isolated Branch B"},
		} {
			branch := branch
			t.Run(branch.name, func(t *testing.T) {
				t.Parallel()
				ctx := context.Background()
				pool := openIsolatedCoreDB(t)

				mustExecCoreSQL(t, ctx, pool, `INSERT INTO organizations(id, name) VALUES ('org-iso', $1)`, branch.orgName)
				mustExecCoreSQL(t, ctx, pool, `INSERT INTO users(id, display_name) VALUES ('user-iso', 'User Iso')`)
				mustExecCoreSQL(t, ctx, pool, `INSERT INTO organization_memberships(organization_id, user_id, role) VALUES ('org-iso', 'user-iso', 'administrator')`)
				mustExecCoreSQL(t, ctx, pool, `INSERT INTO projects(id, organization_id, name, default_locale, metadata_version) VALUES ('proj-iso', 'org-iso', $1, 'en', 'iso-v1')`, branch.orgName+" Project")
				mustExecCoreSQL(t, ctx, pool, `INSERT INTO project_memberships(project_id, user_id, role) VALUES ('proj-iso', 'user-iso', 'administrator')`)

				var gotName string
				if err := pool.QueryRow(ctx, `SELECT name FROM organizations WHERE id='org-iso'`).Scan(&gotName); err != nil {
					t.Fatalf("query isolated org: %v", err)
				}
				if gotName != branch.orgName {
					t.Fatalf("org name = %q, want %q", gotName, branch.orgName)
				}
			})
		}
	})

	t.Run("concurrent_acl_and_read_write_zero_deadlocks", func(t *testing.T) {
		t.Parallel()
		ctx := context.Background()
		pool := openIsolatedCoreDB(t)
		api := New(pool)

		mustExecCoreSQL(t, ctx, pool, `
INSERT INTO organizations(id, name) VALUES ('org-acl', 'ACL Concurrency Org');
INSERT INTO users(id, display_name) VALUES ('u-acl-admin', 'Admin'), ('u-acl-member', 'Member');
INSERT INTO organization_memberships(organization_id, user_id, role)
VALUES ('org-acl', 'u-acl-admin', 'administrator'), ('org-acl', 'u-acl-member', 'viewer');
INSERT INTO projects(id, organization_id, name, default_locale, metadata_version)
VALUES ('proj-acl', 'org-acl', 'ACL Project', 'en', 'acl-v1');
INSERT INTO project_memberships(project_id, user_id, role)
VALUES ('proj-acl', 'u-acl-admin', 'administrator'), ('proj-acl', 'u-acl-member', 'viewer');
INSERT INTO spaces(id, project_id, name, permission_mode)
VALUES ('sp-acl', 'proj-acl', 'ACL Space', 'restricted');
`)

		var deadlocksBefore, genBefore int64
		if err := pool.QueryRow(ctx, `SELECT deadlocks FROM pg_stat_database WHERE datname = current_database()`).Scan(&deadlocksBefore); err != nil {
			t.Fatalf("query deadlocks before: %v", err)
		}
		if err := pool.QueryRow(ctx, `SELECT permission_generation FROM organizations WHERE id='org-acl'`).Scan(&genBefore); err != nil {
			t.Fatalf("query permission_generation before: %v", err)
		}

		var errCount atomic.Int64
		var wg sync.WaitGroup
		for worker := 0; worker < 4; worker++ {
			worker := worker
			wg.Add(1)
			go func() {
				defer wg.Done()
				for iter := 0; iter < 15; iter++ {
					tx, err := pool.BeginTx(ctx, pgx.TxOptions{})
					if err != nil {
						errCount.Add(1)
						return
					}
					if _, err := tx.Exec(ctx, `SELECT set_config('docfabric.actor_id',$1,true), set_config('docfabric.operation',$2,true), set_config('docfabric.mutation_id',$3,true)`,
						"u-acl-admin", "permissions-grant", randomSecretToken()); err != nil {
						_ = tx.Rollback(ctx)
						errCount.Add(1)
						return
					}
					s := &projectSession{ctx: ctx, tx: tx, principal: "u-acl-admin", api: api}
					var opErr error
					switch (worker + iter) % 4 {
					case 0:
						// ACL mutation on Organization membership.
						if _, reject, err := s.openOrgScope("org-acl", AccessACLWrite); err != nil || reject != nil {
							opErr = fmt.Errorf("openOrgScope(AccessACLWrite): err=%v reject=%+v", err, reject)
						} else {
							_, opErr = tx.Exec(ctx, `UPDATE organization_memberships SET role=role WHERE organization_id='org-acl' AND user_id='u-acl-member'`)
						}
					case 1:
						// ACL mutation on Project + Space grant.
						if projScope, reject, err := s.openProjectScope("proj-acl", AccessACLWrite); err != nil || reject != nil {
							opErr = fmt.Errorf("openProjectScope(AccessACLWrite): err=%v reject=%+v", err, reject)
						} else if _, reject, err := projScope.OpenSpace("sp-acl", false); err != nil || reject != nil {
							opErr = fmt.Errorf("OpenSpace(read): err=%v reject=%+v", err, reject)
						} else {
							_, opErr = tx.Exec(ctx, `INSERT INTO space_role_grants(space_id, user_id, role) VALUES('sp-acl', 'u-acl-member', 'viewer') ON CONFLICT (space_id, user_id) DO UPDATE SET role=EXCLUDED.role`)
						}
					case 2:
						// Regular Project + Space write (FOR SHARE on Org, FOR UPDATE on Project & Space).
						if projScope, reject, err := s.openProjectScope("proj-acl", AccessWrite); err != nil || reject != nil {
							opErr = fmt.Errorf("openProjectScope(AccessWrite): err=%v reject=%+v", err, reject)
						} else if _, reject, err := projScope.OpenSpace("sp-acl", true); err != nil || reject != nil {
							opErr = fmt.Errorf("OpenSpace(write): err=%v reject=%+v", err, reject)
						}
					case 3:
						// Read-only Org/Project scope (FOR SHARE).
						if _, reject, err := s.openOrgScope("org-acl", AccessRead); err != nil || reject != nil {
							opErr = fmt.Errorf("openOrgScope(AccessRead): err=%v reject=%+v", err, reject)
						}
					}
					if opErr != nil {
						_ = tx.Rollback(ctx)
						errCount.Add(1)
						t.Logf("worker=%d iter=%d error=%v", worker, iter, opErr)
						continue
					}
					if err := tx.Commit(ctx); err != nil {
						errCount.Add(1)
						t.Logf("worker=%d iter=%d commit error=%v", worker, iter, err)
					}
				}
			}()
		}
		wg.Wait()

		if got := errCount.Load(); got != 0 {
			t.Fatalf("concurrent ACL/read/write workload had %d errors", got)
		}
		var deadlocksAfter, genAfter int64
		if err := pool.QueryRow(ctx, `SELECT deadlocks FROM pg_stat_database WHERE datname = current_database()`).Scan(&deadlocksAfter); err != nil {
			t.Fatalf("query deadlocks after: %v", err)
		}
		if err := pool.QueryRow(ctx, `SELECT permission_generation FROM organizations WHERE id='org-acl'`).Scan(&genAfter); err != nil {
			t.Fatalf("query permission_generation after: %v", err)
		}
		if deadlocksAfter != deadlocksBefore {
			t.Fatalf("deadlocks increased: %d -> %d", deadlocksBefore, deadlocksAfter)
		}
		if genAfter <= genBefore {
			t.Fatalf("permission_generation did not advance: %d -> %d", genBefore, genAfter)
		}
	})

	t.Run("late_share_to_update_upgrade_rejected_before_sql", func(t *testing.T) {
		t.Parallel()
		ctx := context.Background()
		pool := openIsolatedCoreDB(t)
		api := New(pool)

		mustExecCoreSQL(t, ctx, pool, `
INSERT INTO organizations(id, name) VALUES ('org-up-a', 'Upgrade A'), ('org-up-b', 'Upgrade B');
INSERT INTO users(id, display_name) VALUES ('u-up', 'Upgrade User');
INSERT INTO organization_memberships(organization_id, user_id, role)
VALUES ('org-up-a', 'u-up', 'administrator'), ('org-up-b', 'u-up', 'administrator');
INSERT INTO projects(id, organization_id, name, default_locale, metadata_version)
VALUES ('proj-up-a', 'org-up-a', 'Proj A', 'en', 'v1'), ('proj-up-b', 'org-up-b', 'Proj B', 'en', 'v1');
INSERT INTO project_memberships(project_id, user_id, role)
VALUES ('proj-up-a', 'u-up', 'administrator'), ('proj-up-b', 'u-up', 'administrator');
INSERT INTO spaces(id, project_id, name) VALUES ('sp-up-a', 'proj-up-a', 'Space A');
`)

		// Case 1: openOrgScope(AccessRead) then openOrgScope(AccessACLWrite) must reject.
		tx1, err := pool.BeginTx(ctx, pgx.TxOptions{})
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = tx1.Rollback(ctx) }()
		s1 := &projectSession{ctx: ctx, tx: tx1, principal: "u-up", api: api}
		if _, reject, err := s1.openOrgScope("org-up-a", AccessRead); err != nil || reject != nil {
			t.Fatalf("initial openOrgScope(AccessRead) = (%+v, %v)", reject, err)
		}
		if _, reject, err := s1.openOrgScope("org-up-a", AccessACLWrite); !errors.Is(err, ErrLockOrderViolation) || reject != nil {
			t.Fatalf("late upgrade = (%+v, %v), want ErrLockOrderViolation", reject, err)
		}

		// Case 2: openProjectScope(AccessRead) then openOrgScope(AccessACLWrite) must reject.
		tx2, err := pool.BeginTx(ctx, pgx.TxOptions{})
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = tx2.Rollback(ctx) }()
		s2 := &projectSession{ctx: ctx, tx: tx2, principal: "u-up", api: api}
		if _, reject, err := s2.openProjectScope("proj-up-a", AccessRead); err != nil || reject != nil {
			t.Fatalf("openProjectScope = (%+v, %v)", reject, err)
		}
		if _, reject, err := s2.openOrgScope("org-up-a", AccessACLWrite); !errors.Is(err, ErrLockOrderViolation) || reject != nil {
			t.Fatalf("project->org ACL upgrade = (%+v, %v), want ErrLockOrderViolation", reject, err)
		}

		// Case 3: Space locked -> different Project/Org lock must reject due to lockLevelOrg < lockLevelSpace.
		tx3, err := pool.BeginTx(ctx, pgx.TxOptions{})
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = tx3.Rollback(ctx) }()
		s3 := &projectSession{ctx: ctx, tx: tx3, principal: "u-up", api: api}
		projScope, reject, err := s3.openProjectScope("proj-up-a", AccessRead)
		if err != nil || reject != nil {
			t.Fatalf("openProjectScope = (%+v, %v)", reject, err)
		}
		if _, reject, err := projScope.OpenSpace("sp-up-a", false); err != nil || reject != nil {
			t.Fatalf("OpenSpace = (%+v, %v)", reject, err)
		}
		if _, reject, err := s3.openProjectScope("proj-up-b", AccessRead); !errors.Is(err, ErrLockOrderViolation) || reject != nil {
			t.Fatalf("cross-org after Space lock = (%+v, %v), want ErrLockOrderViolation", reject, err)
		}
	})

	t.Run("document_space_canonical_order_enforced", func(t *testing.T) {
		t.Parallel()
		ctx := context.Background()
		pool := openIsolatedCoreDB(t)
		api := New(pool)
		rt := api.domainRuntime()

		mustExecCoreSQL(t, ctx, pool, `
INSERT INTO organizations(id, name) VALUES ('org-doc', 'Doc Order Org');
INSERT INTO users(id, display_name) VALUES ('u-doc-admin', 'Doc Admin'), ('u-doc-outsider', 'Outsider');
INSERT INTO organization_memberships(organization_id, user_id, role)
VALUES ('org-doc', 'u-doc-admin', 'administrator'), ('org-doc', 'u-doc-outsider', 'viewer');
INSERT INTO projects(id, organization_id, name, default_locale, metadata_version)
VALUES ('proj-doc', 'org-doc', 'Doc Order Project', 'en', 'v1');
INSERT INTO project_memberships(project_id, user_id, role)
VALUES ('proj-doc', 'u-doc-admin', 'administrator');
INSERT INTO spaces(id, project_id, name) VALUES ('sp-doc', 'proj-doc', 'Doc Order Space');
`)

		adminAuth := CallerAuth{Principal: &CallerPrincipal{UserID: "u-doc-admin"}}
		createDoc := func(idemKey, title string) DocumentResult {
			res, err := rt.CreateDocumentDraft(ctx, adminAuth, CreateDocumentDraftInput{
				SpaceID:        "sp-doc",
				Title:          title,
				Audience:       "Public",
				Body:           sampleKDocBody("p-"+idemKey, title),
				BodyPointer:    "/body",
				IdempotencyKey: idemKey,
				HasIdempotency: true,
				Fingerprint:    idemKey,
			})
			if err != nil {
				t.Fatalf("CreateDocumentDraft(%s): %v", title, err)
			}
			return res
		}

		docActive := createDoc("iso-create-active-0001", "Active Doc")
		docTrash1 := createDoc("iso-create-trash1-0001", "Trash Doc 1")
		docTrash2 := createDoc("iso-create-trash2-0001", "Trash Doc 2")

		// Trash docTrash1 and docTrash2 via real deleteDocument (re-fetch ETag because
		// removing an earlier sibling shifts visible tree positions).
		for _, item := range []DocumentResult{docTrash1, docTrash2} {
			live, err := rt.GetDocument(ctx, adminAuth, string(item.Document.DocumentId), "proj-doc", "document-get")
			if err != nil {
				t.Fatalf("GetDocument(%s): %v", item.Document.DocumentId, err)
			}
			resp, err := runCoreSessionTx(t, ctx, pool, api, "u-doc-admin", "document-delete",
				map[string]json.RawMessage{},
				map[string]string{"If-Match": live.ETag},
				func(s *projectSession) (*projectResponse, error) {
					return s.deleteDocument(string(item.Document.DocumentId))
				},
			)
			if err != nil || resp == nil || resp.status != http.StatusOK {
				t.Fatalf("deleteDocument(%s) = (%+v, %v), want 200", item.Document.DocumentId, resp, err)
			}
		}

		// 1. permissionScope acquires Org -> Project -> Space -> Document.
		q := url.Values{"spaceId": {"sp-doc"}, "documentId": {string(docActive.Document.DocumentId)}}
		_, err := runCoreSessionTx(t, ctx, pool, api, "u-doc-admin", "permissions-get", nil, nil, func(s *projectSession) (*projectResponse, error) {
			scope, reject, err := s.permissionScope("proj-doc", q, AccessRead)
			if err != nil || reject != nil {
				return nil, fmt.Errorf("permissionScope failed: reject=%+v err=%v", reject, err)
			}
			if scope.space != "sp-doc" || s.locks.watermark != lockLevelResource {
				return nil, fmt.Errorf("unexpected permissionScope state: space=%q watermark=%d", scope.space, s.locks.watermark)
			}
			return &projectResponse{status: 200}, nil
		})
		if err != nil {
			t.Fatalf("permissionScope verification failed: %v", err)
		}

		// 2. duplicateDocument preserves masked 404 prior to 422 body validation for outsider,
		//    and duplicates cleanly in canonical Org -> Project -> Space -> Document order for admin.
		respOutsider, err := runCoreSessionTx(t, ctx, pool, api, "u-doc-outsider", "document-duplicate",
			map[string]json.RawMessage{"bogusField": json.RawMessage(`true`)},
			map[string]string{"Idempotency-Key": "iso-dup-outsider-0001"},
			func(s *projectSession) (*projectResponse, error) {
				return s.duplicateDocument(string(docActive.Document.DocumentId))
			},
		)
		if err != nil || respOutsider == nil || respOutsider.status != http.StatusNotFound {
			t.Fatalf("duplicateDocument outsider = (%+v, %v), want masked 404 before 422", respOutsider, err)
		}

		respDup, err := runCoreSessionTx(t, ctx, pool, api, "u-doc-admin", "document-duplicate",
			map[string]json.RawMessage{},
			map[string]string{"Idempotency-Key": "iso-dup-admin-00001"},
			func(s *projectSession) (*projectResponse, error) {
				r, e := s.duplicateDocument(string(docActive.Document.DocumentId))
				if e == nil && r != nil && r.status == http.StatusCreated && s.locks.watermark != lockLevelResource {
					return nil, fmt.Errorf("duplicateDocument ended with watermark=%d, want lockLevelResource", s.locks.watermark)
				}
				return r, e
			},
		)
		if err != nil || respDup == nil || respDup.status != http.StatusCreated {
			t.Fatalf("duplicateDocument admin = (%+v, %v), want 201", respDup, err)
		}

		// 3. purgeDocument locks Org FOR UPDATE upfront (AccessACLProjectWrite) and Space before Document.
		var trash1Tag string
		if _, err := runCoreSessionTx(t, ctx, pool, api, "u-doc-admin", "trash-read", nil, nil, func(s *projectSession) (*projectResponse, error) {
			p, _, docRow, reject, err := s.authorizeDocumentMutation(string(docTrash1.Document.DocumentId), true, AccessRead)
			if err != nil || reject != nil {
				return reject, err
			}
			trash1Tag, err = s.trashedDocumentETag(docRow, p.OrganizationId, s.principal)
			return &projectResponse{status: 200}, err
		}); err != nil {
			t.Fatalf("resolve trash1 etag: %v", err)
		}

		respPurge, err := runCoreSessionTx(t, ctx, pool, api, "u-doc-admin", "document-purge",
			map[string]json.RawMessage{"confirm": json.RawMessage(`true`)},
			map[string]string{"If-Match": trash1Tag},
			func(s *projectSession) (*projectResponse, error) {
				r, e := s.purgeDocument(string(docTrash1.Document.DocumentId))
				if e == nil && r != nil && r.status == http.StatusNoContent {
					if !s.locks.aclMutation || s.locks.orgLocks["org-doc"] != "UPDATE" || s.locks.watermark != lockLevelResource {
						return nil, fmt.Errorf("purgeDocument lock state invalid: acl=%v org=%q watermark=%d",
							s.locks.aclMutation, s.locks.orgLocks["org-doc"], s.locks.watermark)
					}
				}
				return r, e
			},
		)
		if err != nil || respPurge == nil || respPurge.status != http.StatusNoContent {
			t.Fatalf("purgeDocument = (%+v, %v), want 204", respPurge, err)
		}

		// 4. emptySpaceTrash uses AccessACLProjectWrite and purges docTrash2.
		respEmpty, err := runCoreSessionTx(t, ctx, pool, api, "u-doc-admin", "space-trash-empty",
			map[string]json.RawMessage{"confirm": json.RawMessage(`true`)},
			nil,
			func(s *projectSession) (*projectResponse, error) {
				r, e := s.emptySpaceTrash("sp-doc")
				if e == nil && r != nil && r.status == http.StatusOK {
					if !s.locks.aclMutation || s.locks.orgLocks["org-doc"] != "UPDATE" || s.locks.watermark < lockLevelSpace {
						return nil, fmt.Errorf("emptySpaceTrash lock state invalid: acl=%v org=%q watermark=%d",
							s.locks.aclMutation, s.locks.orgLocks["org-doc"], s.locks.watermark)
					}
				}
				return r, e
			},
		)
		if err != nil || respEmpty == nil || respEmpty.status != http.StatusOK {
			t.Fatalf("emptySpaceTrash = (%+v, %v), want 200", respEmpty, err)
		}
		var trashedRemaining int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM documents WHERE space_id='sp-doc' AND deleted_at IS NOT NULL`).Scan(&trashedRemaining); err != nil {
			t.Fatal(err)
		}
		if trashedRemaining != 0 {
			t.Fatalf("trashed documents remaining = %d, want 0", trashedRemaining)
		}
	})

	t.Run("domain_tx_scoped_lock_order_enforced", func(t *testing.T) {
		t.Parallel()
		ctx := context.Background()
		pool := openIsolatedCoreDB(t)
		api := New(pool)
		rt := api.domainRuntime()

		mustExecCoreSQL(t, ctx, pool, `
INSERT INTO organizations(id, name) VALUES ('org-dom', 'Domain Lock Org');
INSERT INTO users(id, display_name) VALUES ('u-dom', 'Domain Admin');
INSERT INTO organization_memberships(organization_id, user_id, role) VALUES ('org-dom', 'u-dom', 'administrator');
INSERT INTO projects(id, organization_id, name, default_locale, metadata_version)
VALUES ('proj-dom', 'org-dom', 'Domain Lock Project', 'en', 'v1');
INSERT INTO project_memberships(project_id, user_id, role) VALUES ('proj-dom', 'u-dom', 'administrator');
INSERT INTO spaces(id, project_id, name) VALUES ('sp-dom', 'proj-dom', 'Domain Lock Space');
`)

		auth := CallerAuth{Principal: &CallerPrincipal{UserID: "u-dom"}}
		created, err := rt.CreateDocumentDraft(ctx, auth, CreateDocumentDraftInput{
			SpaceID:        "sp-dom",
			Title:          "Domain Doc",
			Audience:       "Public",
			Body:           sampleKDocBody("p-dom", "hello"),
			BodyPointer:    "/body",
			IdempotencyKey: "iso-domain-doc-0001",
			HasIdempotency: true,
			Fingerprint:    "iso-domain-doc-0001",
		})
		if err != nil {
			t.Fatalf("CreateDocumentDraft: %v", err)
		}
		docID := string(created.Document.DocumentId)

		// Document -> Space violates lock order.
		_, err = runDomainRead(ctx, rt, auth, TxSpec{Operation: "test-doc-to-space"}, func(d *DomainTx) (struct{}, error) {
			if _, err := d.OpenDocument(docID, "proj-dom", false); err != nil {
				return struct{}{}, fmt.Errorf("OpenDocument unexpected failure: %w", err)
			}
			_, err := d.OpenSpace("sp-dom", "proj-dom", false)
			return struct{}{}, err
		})
		if !errors.Is(err, ErrLockOrderViolation) {
			t.Fatalf("Document -> Space err = %v, want ErrLockOrderViolation", err)
		}

		// Space -> Project violates lock order.
		_, err = runDomainRead(ctx, rt, auth, TxSpec{Operation: "test-space-to-proj"}, func(d *DomainTx) (struct{}, error) {
			if _, err := d.OpenSpace("sp-dom", "proj-dom", false); err != nil {
				return struct{}{}, fmt.Errorf("OpenSpace unexpected failure: %w", err)
			}
			_, err := d.OpenProject("proj-dom", false)
			return struct{}{}, err
		})
		if !errors.Is(err, ErrLockOrderViolation) {
			t.Fatalf("Space -> Project err = %v, want ErrLockOrderViolation", err)
		}

		// Org(SHARE) -> Org(UPDATE) violates no-late-upgrade invariant.
		_, err = runDomainRead(ctx, rt, auth, TxSpec{Operation: "test-org-late-upgrade"}, func(d *DomainTx) (struct{}, error) {
			if _, err := d.OpenOrgWithMode("org-dom", AccessRead); err != nil {
				return struct{}{}, fmt.Errorf("OpenOrgWithMode(AccessRead) unexpected failure: %w", err)
			}
			_, err := d.OpenOrgWithMode("org-dom", AccessACLWrite)
			return struct{}{}, err
		})
		if !errors.Is(err, ErrLockOrderViolation) {
			t.Fatalf("Org SHARE -> UPDATE err = %v, want ErrLockOrderViolation", err)
		}

		// Calling root d.OpenDocument after holding SpaceScope re-enters Org lock and violates lock order.
		_, err = runDomainRead(ctx, rt, auth, TxSpec{Operation: "test-space-to-root-doc"}, func(d *DomainTx) (struct{}, error) {
			if _, err := d.OpenSpace("sp-dom", "proj-dom", false); err != nil {
				return struct{}{}, fmt.Errorf("OpenSpace unexpected failure: %w", err)
			}
			_, err := d.OpenDocument(docID, "proj-dom", false)
			return struct{}{}, err
		})
		if !errors.Is(err, ErrLockOrderViolation) {
			t.Fatalf("Space -> root OpenDocument err = %v, want ErrLockOrderViolation", err)
		}

		// Canonical ascending sequence under ACLMutation=true succeeds via scoped OpenDocument.
		_, err = runDomainWrite(ctx, rt, auth, TxSpec{Operation: "test-canonical-acl", ACLMutation: true}, func(d *DomainTx) (struct{}, error) {
			orgScope, err := d.OpenOrg("org-dom")
			if err != nil {
				return struct{}{}, err
			}
			projScope, err := orgScope.OpenProject("proj-dom", true)
			if err != nil {
				return struct{}{}, err
			}
			spaceScope, err := projScope.OpenSpace("sp-dom", true)
			if err != nil {
				return struct{}{}, err
			}
			if _, err := spaceScope.OpenDocument(docID, false); err != nil {
				return struct{}{}, err
			}
			return struct{}{}, nil
		})
		if err != nil {
			t.Fatalf("canonical ACL sequence failed: %v", err)
		}
	})
}
