package server

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/jacktea/DocFabric/backend/internal/transfer/source"
)

// TestP8T015Integration pins the P8-T015 acceptance criteria on real
// PostgreSQL + HTTP: constant statement counts for the high-frequency reads,
// placement parity of the single-Document path with the Space tree, S3 I/O
// outside transactions, the metadata-only MCP export and conditional GETs.
func TestP8T015Integration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for disposable real PostgreSQL + HTTP")
	}
	ctx := context.Background()
	recorder := &k14StatementRecorder{}
	cfg, err := pgxpool.ParseConfig("")
	if err != nil {
		t.Fatal(err)
	}
	cfg.ConnConfig.Tracer = recorder
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()

	exec := func(sql string, args ...any) {
		t.Helper()
		if _, e := pool.Exec(ctx, sql, args...); e != nil {
			t.Fatalf("%s: %v", sql[:min(len(sql), 160)], e)
		}
	}
	seed := func() {
		exec(`INSERT INTO organizations(id,name) VALUES ('k15org','T015 Org');
INSERT INTO users(id,display_name) VALUES ('k15adm','T015 Admin'),('k15view','T015 Viewer'),('k15granted','T015 Granted'),('k15out','T015 Outsider');
INSERT INTO organization_memberships(organization_id,user_id,role) VALUES
  ('k15org','k15adm','administrator'),('k15org','k15view','viewer'),('k15org','k15granted','viewer'),('k15org','k15out','viewer');
INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES ('k15proj','k15org','T015 Project','en-US','pm');
INSERT INTO project_memberships(project_id,user_id,role) VALUES ('k15proj','k15adm','administrator'),('k15proj','k15view','viewer'),('k15proj','k15granted','viewer');
INSERT INTO spaces(id,project_id,name,slug,metadata_version) VALUES
  ('k15sp_big','k15proj','Big','big','sm1'),('k15sp_tree','k15proj','Tree','tree','sm2'),('k15sp_tiny','k15proj','Tiny','tiny','sm3');`)
	}
	// seedDoc creates one inherit-mode Document with a single en-US draft Locale
	// inside a parent Space tree node (NULL at the Space root).
	seedDoc := func(id, space, mode string, parent *string, position int) {
		t.Helper()
		// Parameterised statements go one at a time; the plain fixture above may batch.
		slug := "doc-" + strings.ReplaceAll(strings.ToLower(id), "_", "-")
		exec(`INSERT INTO documents(id,project_id,space_id,slug,permission_mode,metadata_version) VALUES ($1,'k15proj',$2,$3,$4,'dm')`,
			id, space, slug, mode)
		exec(`INSERT INTO document_variants(document_id,locale) VALUES ($1,'en-US')`, id)
		exec(`INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
 VALUES ($1,'en-US',$2,$3,'Public','{"schema":"kdoc","version":1,"type":"document","content":[]}'::jsonb)`,
			id, "wc-"+id, "Title "+id)
		exec(`INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES ($1,$2,'document',$3,$4,$1,'nm')`,
			id, space, parent, position)
	}
	seedFolder := func(id, name string, parent *string, position int) *string {
		t.Helper()
		exec(`INSERT INTO space_nodes(id,space_id,kind,name,parent_node_id,position,metadata_version) VALUES ($1,'k15sp_tree','folder',$2,$3,$4,'fm')`, id, name, parent, position)
		return &id
	}
	seed()

	// One flat Space of 300 Documents, a Space holding exactly one Document, and
	// a Space whose tree exercises every placement rule: folders, hidden parent
	// Documents with readable descendants, custom Documents with and without
	// grants, and targets at the end of long sibling lists.
	exec(`INSERT INTO documents(id,project_id,space_id,slug,metadata_version)
SELECT 'k15big_'||lpad(g::text,3,'0'),'k15proj','k15sp_big','doc-big-'||lpad(g::text,3,'0'),'dm' FROM generate_series(1,300) AS g;
INSERT INTO document_variants(document_id,locale) SELECT 'k15big_'||lpad(g::text,3,'0'),'en-US' FROM generate_series(1,300) AS g;
INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
SELECT 'k15big_'||lpad(g::text,3,'0'),'en-US','wc-big','Big '||lpad(g::text,3,'0'),'Public','{"schema":"kdoc","version":1,"type":"document","content":[]}'::jsonb FROM generate_series(1,300) AS g;
INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version)
SELECT 'k15big_'||lpad(g::text,3,'0'),'k15sp_big','document',NULL,g,'k15big_'||lpad(g::text,3,'0'),'nm' FROM generate_series(1,300) AS g;`)
	seedDoc("k15tiny_1", "k15sp_tiny", "inherit", nil, 1)

	// Space tree rule reminder the database enforces: a folder only sits at the
	// Space root or under another folder, so hidden-parent float-up is exercised
	// through Document chains.
	seedDoc("t15t01", "k15sp_tree", "inherit", nil, 1)
	seedDoc("t15t02", "k15sp_tree", "custom", nil, 2)
	seedDoc("t15t021", "k15sp_tree", "inherit", ptr("t15t02"), 1)
	seedDoc("t15t022", "k15sp_tree", "custom", ptr("t15t02"), 2)
	seedDoc("t15t0221", "k15sp_tree", "inherit", ptr("t15t022"), 1)
	seedDoc("t15t023", "k15sp_tree", "inherit", ptr("t15t02"), 3)
	f2 := seedFolder("t15tf2", "Folder Two", nil, 3)
	seedDoc("t15t03", "k15sp_tree", "inherit", f2, 1)
	seedDoc("t15t04", "k15sp_tree", "custom", f2, 2)
	seedDoc("t15t041", "k15sp_tree", "inherit", ptr("t15t04"), 1)
	seedDoc("t15t042", "k15sp_tree", "inherit", ptr("t15t04"), 2)
	seedDoc("t15t05", "k15sp_tree", "inherit", f2, 3)
	seedDoc("t15t06", "k15sp_tree", "custom", nil, 4)
	seedDoc("t15t061", "k15sp_tree", "inherit", ptr("t15t06"), 1)
	seedDoc("t15t062", "k15sp_tree", "inherit", ptr("t15t06"), 2)
	seedDoc("t15t0621", "k15sp_tree", "inherit", ptr("t15t062"), 1)
	seedDoc("t15t07", "k15sp_tree", "inherit", nil, 5)
	// The granted viewer reads the two custom Documents it holds a grant on.
	exec(`INSERT INTO document_role_grants(document_id,user_id,role) VALUES ('t15t02','k15granted','editor'),('t15t04','k15granted','editor')`)

	users := []string{"k15adm", "k15view", "k15granted", "k15out"}
	tokens := map[string]string{}
	for i, u := range users {
		tok := fmt.Sprintf("k15tok-%d-%s", i, strings.Repeat("y", 34))
		tokens[u] = tok
		sum := sha256.Sum256([]byte(tok))
		exec(`INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES ($1,$2,clock_timestamp()+interval '1 day')`,
			hex.EncodeToString(sum[:]), u)
	}

	// k15CountingStore is an in-memory object store that counts calls and can
	// block every operation; see the S3-outside-transaction subtests.
	store := &k15CountingStore{objects: map[string][]byte{}}
	srv := httptest.NewServer(NewRouter(pool, core.NewWithStorage(pool, store)))
	t.Cleanup(srv.Close)
	client := &http.Client{Timeout: 30 * time.Second}

	type k15Result struct {
		status  int
		body    map[string]any
		headers http.Header
		elapsed time.Duration
	}
	do := func(method, path, user string, headers map[string]string, body string) k15Result {
		t.Helper()
		var reader io.Reader
		if body != "" {
			reader = strings.NewReader(body)
		}
		req, _ := http.NewRequest(method, srv.URL+"/api/v1"+path, reader)
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		if user != "" {
			req.Header.Set("Authorization", "Bearer "+tokens[user])
		}
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		start := time.Now()
		res, e := client.Do(req)
		if e != nil {
			t.Fatal(e)
		}
		defer res.Body.Close()
		raw, _ := io.ReadAll(res.Body)
		elapsed := time.Since(start)
		out := k15Result{status: res.StatusCode, headers: res.Header, elapsed: elapsed}
		if len(raw) > 0 {
			if e = json.Unmarshal(raw, &out.body); e != nil {
				t.Fatalf("%s %s (%d): %s", method, path, res.StatusCode, raw)
			}
		}
		return out
	}
	get := func(path, user string) k15Result { return do("GET", path, user, nil, "") }

	// handlerStatementsWithHeaders runs one request, with optional request
	// headers and a JSON body, and returns the statements issued by its
	// operation handler: everything after the framework marks the transaction
	// (docfabric.actor_id) and before the commit.
	handlerStatementsWithHeaders := func(method, path, user string, headers map[string]string, body string) (k15Result, []string) {
		t.Helper()
		recorder.start()
		res := do(method, path, user, headers, body)
		statements := recorder.stop()
		begin := -1
		for i, statement := range statements {
			if strings.Contains(statement, "docfabric.actor_id") {
				begin = i
				break
			}
		}
		if begin < 0 {
			t.Fatalf("%s %s: no transaction marker in %d statements", method, path, len(statements))
		}
		var out []string
		for _, statement := range statements[begin+1:] {
			head := strings.ToUpper(firstWord(statement))
			if head == "COMMIT" || head == "ROLLBACK" {
				break
			}
			out = append(out, statement)
		}
		return res, out
	}
	handlerStatements := func(method, path, user string, body ...string) (k15Result, []string) {
		t.Helper()
		return handlerStatementsWithHeaders(method, path, user, nil, strings.Join(body, ""))
	}

	t.Run("get_document_matches_space_tree_for_every_principal", func(t *testing.T) {
		type treeNode struct {
			nodeID, documentID, parent, title, slug string
			position                                int
		}
		for _, user := range []string{"k15adm", "k15view", "k15granted"} {
			tree := get("/spaces/k15sp_tree/tree", user)
			if tree.status != 200 {
				t.Fatalf("%s: tree status %d: %v", user, tree.status, tree.body)
			}
			byNode := map[string]treeNode{}
			byDocument := map[string]string{}
			rawNodes, _ := tree.body["nodes"].([]any)
			for _, raw := range rawNodes {
				n := raw.(map[string]any)
				row := treeNode{nodeID: n["nodeId"].(string), parent: idOrEmpty(n["parentNodeId"]), position: int(n["position"].(float64))}
				row.documentID = idOrEmpty(n["documentId"])
				// Documents carry a display title, folders a name.
				row.title = strOrEmpty(n["displayTitle"])
				if row.title == "" {
					row.title = strOrEmpty(n["name"])
				}
				row.slug = strOrEmpty(n["slug"])
				byNode[row.nodeID] = row
				if row.documentID != "" {
					byDocument[row.documentID] = row.nodeID
				}
			}
			// Sanity: the fixture really floats hidden parents for this principal.
			if len(byNode) < 8 {
				t.Fatalf("%s: tree collapsed to %d nodes; fixture lost", user, len(byNode))
			}
			for _, id := range []string{"t15t01", "t15t02", "t15t021", "t15t022", "t15t0221", "t15t023", "t15t03", "t15t04", "t15t041", "t15t042", "t15t05", "t15t06", "t15t061", "t15t062", "t15t0621", "t15t07"} {
				res := get("/documents/"+id, user)
				nodeID, visible := byDocument[id]
				if !visible {
					// An unreadable Document is indistinguishable from a missing one.
					if res.status != 404 {
						t.Fatalf("%s: hidden %s answered %d", user, id, res.status)
					}
					continue
				}
				if res.status != 200 {
					t.Fatalf("%s: %s status %d: %v", user, id, res.status, res.body)
				}
				node := byNode[nodeID]
				if got := idOrEmpty(res.body["parentNodeId"]); got != node.parent {
					t.Fatalf("%s: %s parentNodeId %q, tree %q", user, id, got, node.parent)
				}
				if got := int(res.body["position"].(float64)); got != node.position {
					t.Fatalf("%s: %s position %d, tree %d", user, id, got, node.position)
				}
				var wantTrail []string
				for cursor := node.parent; cursor != ""; {
					ancestor := byNode[cursor]
					wantTrail = append([]string{ancestor.nodeID}, wantTrail...)
					cursor = ancestor.parent
				}
				rawTrail, _ := res.body["ancestorPath"].([]any)
				if len(rawTrail) != len(wantTrail) {
					t.Fatalf("%s: %s ancestorPath %v, tree %v", user, id, rawTrail, wantTrail)
				}
				for i, raw := range rawTrail {
					entry := raw.(map[string]any)
					ancestor := byNode[wantTrail[i]]
					if entry["nodeId"] != ancestor.nodeID || strOrEmpty(entry["title"]) != ancestor.title || strOrEmpty(entry["slug"]) != ancestor.slug {
						t.Fatalf("%s: %s ancestorPath[%d] %v, tree %+v", user, id, i, entry, ancestor)
					}
				}
			}
		}
		if res := get("/documents/t15t01", "k15out"); res.status != 404 {
			t.Fatalf("non-project member reached a Document: %d", res.status)
		}
		// Hand-computed expectations keep the parity check honest: the viewer
		// floats readable descendants of both hidden custom Documents up to
		// their nearest visible ancestor and numbers them densely there.
		expected := map[string]map[string][2]any{
			"k15view": {
				"t15t01":   {nil, 1},
				"t15t021":  {nil, 2}, // parent t15t02 hidden
				"t15t0221": {nil, 3}, // parents t15t02 and t15t022 hidden
				"t15t023":  {nil, 4},
				"t15t03":   {"t15tf2", 1},
				"t15t041":  {"t15tf2", 2}, // parent t15t04 hidden
				"t15t042":  {"t15tf2", 3},
				"t15t05":   {"t15tf2", 4},
				"t15t061":  {nil, 6}, // parent t15t06 hidden
				"t15t062":  {nil, 7},
				"t15t0621": {"t15t062", 1},
				"t15t07":   {nil, 8},
			},
			"k15granted": {
				"t15t021":  {"t15t02", 1},
				"t15t0221": {"t15t02", 2}, // parent t15t022 hidden
				"t15t023":  {"t15t02", 3},
				"t15t041":  {"t15t04", 1},
				"t15t061":  {nil, 4}, // parent t15t06 hidden
				"t15t07":   {nil, 6},
			},
			"k15adm": {"t15t07": {nil, 5}, "t15t042": {"t15t04", 2}},
		}
		for user, docs := range expected {
			for id, want := range docs {
				res := get("/documents/"+id, user)
				if res.status != 200 {
					t.Fatalf("%s: %s status %d", user, id, res.status)
				}
				if got := idOrEmpty(res.body["parentNodeId"]); got != stringOrZero(want[0]) {
					t.Fatalf("%s: %s parentNodeId %q, want %q", user, id, got, want[0])
				}
				if got := int(res.body["position"].(float64)); got != want[1] {
					t.Fatalf("%s: %s position %d, want %d", user, id, got, want[1])
				}
			}
		}
	})

	t.Run("get_document_issues_five_statements_regardless_of_space_size", func(t *testing.T) {
		counts := map[string]int{}
		for _, id := range []string{"k15tiny_1", "k15big_001", "k15big_150", "k15big_300", "t15t01", "t15t07", "t15t0621"} {
			res, statements := handlerStatements("GET", "/documents/"+id, "k15view")
			if res.status != 200 {
				t.Fatalf("%s status %d: %v", id, res.status, res.body)
			}
			counts[id] = len(statements)
			if len(statements) > 5 {
				t.Fatalf("%s issued %d statements:\n%s", id, len(statements), strings.Join(statements, "\n---\n"))
			}
		}
		t.Logf("getDocument handler statements: %v", counts)
		if counts["k15tiny_1"] != counts["k15big_300"] || counts["k15tiny_1"] != counts["t15t07"] {
			t.Fatalf("statement count grows with the Space: %v", counts)
		}
	})

	// getDocument resolves the Document row first and the Project second, so
	// the Organization scope of the credential has to hold on that second step
	// even when the caller holds a Project role in the other Organization.
	t.Run("a_scoped_credential_does_not_reach_another_organization_by_document_id", func(t *testing.T) {
		exec(`INSERT INTO organizations(id,name) VALUES ('k15org2','T015 Other Org');
INSERT INTO organization_memberships(organization_id,user_id,role) VALUES ('k15org2','k15adm','viewer');
INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES ('k15proj2','k15org2','Other Project','en-US','pm');
INSERT INTO project_memberships(project_id,user_id,role) VALUES ('k15proj2','k15adm','administrator');
INSERT INTO spaces(id,project_id,name,slug,metadata_version) VALUES ('k15sp_other','k15proj2','Other','other','sm6');
INSERT INTO documents(id,project_id,space_id,slug,metadata_version) VALUES ('k15foreign','k15proj2','k15sp_other','foreign','dm');
INSERT INTO document_variants(document_id,locale) VALUES ('k15foreign','en-US');
INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
 VALUES ('k15foreign','en-US','wc','Foreign','Public','{"schema":"kdoc","version":1,"type":"document","content":[]}'::jsonb);
INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES ('k15foreign','k15sp_other','document',NULL,1,'k15foreign','nm');`)
		// scoped issues one console-style token per Organization for k15adm and
		// returns the key that do() resolves to it.
		scoped := func(organization string) string {
			t.Helper()
			tok := fmt.Sprintf("k15scope-%s-%s", organization, strings.Repeat("z", 30))
			sum := sha256.Sum256([]byte(tok))
			exec(`INSERT INTO identity_credentials(token_hash,user_id,expires_at,organization_id,name,token_prefix,created_by)
 VALUES ($1,'k15adm',clock_timestamp()+interval '1 day',$2,'T015 scoped','k15scoped','k15adm')`, hex.EncodeToString(sum[:]), organization)
			user := "k15adm@" + organization
			tokens[user] = tok
			return user
		}
		here, there := scoped("k15org"), scoped("k15org2")
		// The Project role in the other Organization is real: an unscoped
		// credential reads the Document.
		if res := get("/documents/k15foreign", "k15adm"); res.status != 200 {
			t.Fatalf("unscoped credential: status %d: %v", res.status, res.body)
		}
		if res := get("/documents/k15foreign", here); res.status != 404 {
			t.Fatalf("a k15org credential reached a k15org2 Document: %d", res.status)
		}
		if res := get("/projects/k15proj2", here); res.status != 404 {
			t.Fatalf("a k15org credential reached a k15org2 Project: %d", res.status)
		}
		if res := get("/documents/t15t01", here); res.status != 200 {
			t.Fatalf("a k15org credential lost its own Document: %d", res.status)
		}
		if res := get("/documents/k15foreign", there); res.status != 200 {
			t.Fatalf("a k15org2 credential: status %d: %v", res.status, res.body)
		}
		if res := get("/documents/t15t01", there); res.status != 404 {
			t.Fatalf("a k15org2 credential reached a k15org Document: %d", res.status)
		}
	})

	// seedLists adds one batch of rows numbered from..to for the list and trash
	// reads: active FAQs, trashed FAQs with and without an active Locale, active
	// FAQs holding a deleted Locale, active and trashed API definitions, the
	// Revisions of one API definition, trashed Documents, Documents holding a
	// deleted Locale, annotation threads that mention the viewer on a readable
	// and on a hidden Document, and Organization members outside the Project.
	// Trashed rows are built whole first: the database freezes the Locale rows
	// of a trashed FAQ or Locale.
	seedLists := func(from, to int) {
		t.Helper()
		exec(fmt.Sprintf(`
INSERT INTO faqs(id,project_id,metadata_version) SELECT 'k15faq'||lpad(g::text,3,'0'),'k15proj','fm' FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO faq_variants(faq_id,locale) SELECT 'k15faq'||lpad(g::text,3,'0'),'en-US' FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO faq_working_copies(faq_id,locale,version,question,audience,answer)
 SELECT 'k15faq'||lpad(g::text,3,'0'),'en-US','wc','Question '||g,'Public','{}'::jsonb FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO faqs(id,project_id,metadata_version) SELECT 'k15tfaq'||lpad(g::text,3,'0'),'k15proj','fm' FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO faq_variants(faq_id,locale) SELECT 'k15tfaq'||lpad(g::text,3,'0'),'en-US' FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO faq_working_copies(faq_id,locale,version,question,audience,answer)
 SELECT 'k15tfaq'||lpad(g::text,3,'0'),'en-US','wc','Trashed '||g,'Public','{}'::jsonb FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO faqs(id,project_id,metadata_version) SELECT 'k15ufaq'||lpad(g::text,3,'0'),'k15proj','fm' FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO faq_variants(faq_id,locale) SELECT 'k15ufaq'||lpad(g::text,3,'0'),'en-US' FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO faq_working_copies(faq_id,locale,version,question,audience,answer)
 SELECT 'k15ufaq'||lpad(g::text,3,'0'),'en-US','wc','Mixed '||g,'Public','{}'::jsonb FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO faqs(id,project_id,metadata_version) SELECT 'k15vfaq'||lpad(g::text,3,'0'),'k15proj','fm' FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO faq_variants(faq_id,locale) SELECT 'k15vfaq'||lpad(g::text,3,'0'),'en-US' FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO faq_working_copies(faq_id,locale,version,question,audience,answer)
 SELECT 'k15vfaq'||lpad(g::text,3,'0'),'en-US','wc','Parent '||g,'Public','{}'::jsonb FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO faq_variants(faq_id,locale) SELECT 'k15vfaq'||lpad(g::text,3,'0'),'de-DE' FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO faq_working_copies(faq_id,locale,version,question,audience,answer)
 SELECT 'k15vfaq'||lpad(g::text,3,'0'),'de-DE','wc','Parent de '||g,'Public','{}'::jsonb FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO api_definitions(id,project_id,slug,name,metadata_version)
 SELECT 'k15api'||lpad(g::text,3,'0'),'k15proj','api-'||lpad(g::text,3,'0'),'API '||g,'am' FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO api_definitions(id,project_id,slug,name,metadata_version,deleted_at,deleted_by)
 SELECT 'k15tapi'||lpad(g::text,3,'0'),'k15proj','tapi-'||lpad(g::text,3,'0'),'Trashed API '||g,'am',clock_timestamp()-((1000-g)||' seconds')::interval,'k15adm' FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO api_definitions(id,project_id,slug,name,metadata_version) VALUES ('k15apirev','k15proj','apirev','Revisions','am') ON CONFLICT DO NOTHING;
INSERT INTO api_definition_revisions(api_definition_id,revision_no,api_version,openapi_version,source_format,document,byte_size,sha256,stats,validation,imported_by,created_at)
 SELECT 'k15apirev',g,'1.0.'||g,'3.1.0','json','{"openapi":"3.1.0"}',octet_length('{"openapi":"3.1.0"}'),repeat('0',64),'{}'::jsonb,'{"state":"valid"}'::jsonb,'k15adm',clock_timestamp()-((1000-g)||' seconds')::interval FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO documents(id,project_id,space_id,slug,metadata_version)
 SELECT 'k15trash'||lpad(g::text,3,'0'),'k15proj','k15sp_trash','trash-'||lpad(g::text,3,'0'),'dm' FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO document_variants(document_id,locale) SELECT 'k15trash'||lpad(g::text,3,'0'),'en-US' FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
 SELECT 'k15trash'||lpad(g::text,3,'0'),'en-US','wc','Trashed doc '||g,'Public','{"schema":"kdoc","version":1,"type":"document","content":[]}'::jsonb FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO documents(id,project_id,space_id,slug,metadata_version)
 SELECT 'k15vtrash'||lpad(g::text,3,'0'),'k15proj','k15sp_trash','vtrash-'||lpad(g::text,3,'0'),'dm' FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO document_variants(document_id,locale) SELECT 'k15vtrash'||lpad(g::text,3,'0'),'en-US' FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
 SELECT 'k15vtrash'||lpad(g::text,3,'0'),'en-US','wc','Variant parent '||g,'Public','{"schema":"kdoc","version":1,"type":"document","content":[]}'::jsonb FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO document_variants(document_id,locale) SELECT 'k15vtrash'||lpad(g::text,3,'0'),'de-DE' FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
 SELECT 'k15vtrash'||lpad(g::text,3,'0'),'de-DE','wc','Variant parent de '||g,'Public','{"schema":"kdoc","version":1,"type":"document","content":[]}'::jsonb FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO document_annotation_threads(id,organization_id,project_id,document_id,locale,status,created_by_user_id,anchor_kind,anchor_payload,comment_count,last_activity_at)
 SELECT 'k15th'||lpad(g::text,3,'0'),'k15org','k15proj','t15t01','en-US','open','k15adm','block',('{"blockId":"b'||g||'"}')::jsonb,1,clock_timestamp()-((1000-g)||' seconds')::interval FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO document_annotation_comments(id,thread_id,organization_id,project_id,document_id,author_user_id,is_root,body)
 SELECT 'k15cm'||lpad(g::text,3,'0'),'k15th'||lpad(g::text,3,'0'),'k15org','k15proj','t15t01','k15adm',true,'Readable thread '||g FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO document_annotation_mentions(comment_id,thread_id,organization_id,project_id,document_id,mentioned_user_id)
 SELECT 'k15cm'||lpad(g::text,3,'0'),'k15th'||lpad(g::text,3,'0'),'k15org','k15proj','t15t01','k15view' FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO document_annotation_threads(id,organization_id,project_id,document_id,locale,status,created_by_user_id,anchor_kind,anchor_payload,comment_count,last_activity_at)
 SELECT 'k15xh'||lpad(g::text,3,'0'),'k15org','k15proj','t15t02','en-US','open','k15adm','block',('{"blockId":"x'||g||'"}')::jsonb,1,clock_timestamp()-((1000-g)||' seconds')::interval FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO document_annotation_comments(id,thread_id,organization_id,project_id,document_id,author_user_id,is_root,body)
 SELECT 'k15xc'||lpad(g::text,3,'0'),'k15xh'||lpad(g::text,3,'0'),'k15org','k15proj','t15t02','k15adm',true,'Hidden thread '||g FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO document_annotation_mentions(comment_id,thread_id,organization_id,project_id,document_id,mentioned_user_id)
 SELECT 'k15xc'||lpad(g::text,3,'0'),'k15xh'||lpad(g::text,3,'0'),'k15org','k15proj','t15t02','k15view' FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO users(id,display_name) SELECT 'k15out'||lpad(g::text,3,'0'),'Outsider '||g FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO organization_memberships(organization_id,user_id,role) SELECT 'k15org','k15out'||lpad(g::text,3,'0'),'viewer' FROM generate_series(%[1]d,%[2]d) g;
UPDATE faq_variants SET deleted_at=clock_timestamp()-((1500-g)||' seconds')::interval,deleted_by='k15adm'
 FROM generate_series(%[1]d,%[2]d) g WHERE faq_id='k15tfaq'||lpad(g::text,3,'0');
UPDATE faq_variants SET deleted_at=clock_timestamp()-((3000-g)||' seconds')::interval,deleted_by='k15adm'
 FROM generate_series(%[1]d,%[2]d) g WHERE faq_id='k15vfaq'||lpad(g::text,3,'0') AND locale='de-DE';
UPDATE faqs SET deleted_at=clock_timestamp()-((1000-g)||' seconds')::interval,deleted_by='k15adm'
 FROM generate_series(%[1]d,%[2]d) g WHERE faqs.id='k15tfaq'||lpad(g::text,3,'0');
UPDATE faqs SET deleted_at=clock_timestamp()-((2000-g)||' seconds')::interval,deleted_by='k15view'
 FROM generate_series(%[1]d,%[2]d) g WHERE faqs.id='k15ufaq'||lpad(g::text,3,'0');
UPDATE documents SET deleted_at=clock_timestamp()-((1000-g)||' seconds')::interval,deleted_by='k15adm'
 FROM generate_series(%[1]d,%[2]d) g WHERE documents.id='k15trash'||lpad(g::text,3,'0');
UPDATE document_variants SET deleted_at=clock_timestamp()-((3000-g)||' seconds')::interval,deleted_by='k15adm'
 FROM generate_series(%[1]d,%[2]d) g WHERE document_id='k15vtrash'||lpad(g::text,3,'0') AND locale='de-DE';`, from, to))
	}

	t.Run("list_and_trash_reads_issue_constant_statements_at_10_and_100_rows", func(t *testing.T) {
		exec(`INSERT INTO spaces(id,project_id,name,slug,metadata_version) VALUES ('k15sp_trash','k15proj','Trash','trash','sm4')`)
		itemsOf := func(body map[string]any, key string) int {
			list, _ := body[key].([]any)
			return len(list)
		}
		// max is the statement count measured today (P8-T015): loadProject's
		// three statements included, constant from 10 to 100 rows. Fewer is an
		// improvement, more is a regression. want gives the expected length of
		// every response list for the seeded row count, so a lower statement
		// count can never come from fewer rows.
		type listCase struct {
			name, path, user string
			max              int
			want             map[string]func(rows int) int
		}
		perRow := func(rows int) int { return rows }
		fixed := func(n int) func(int) int { return func(int) int { return n } }
		cases := []listCase{
			// Active FAQs: k15faq and k15vfaq; the page caps at limit=100.
			{"listFaqs", "/projects/k15proj/faqs?limit=100", "k15view", 9, map[string]func(int) int{"items": func(rows int) int { return min(2*rows, 100) }}},
			// Active API definitions: k15api plus the Revision carrier k15apirev;
			// the page caps at limit=100.
			{"listApiDefinitions", "/projects/k15proj/api-definitions?limit=100", "k15view", 6, map[string]func(int) int{"items": func(rows int) int { return min(rows+1, 100) }}},
			{"listApiDefinitionRevisions", "/api-definitions/k15apirev/revisions?limit=100", "k15view", 7, map[string]func(int) int{"items": perRow}},
			{"listSpaceTrash", "/spaces/k15sp_trash/trash", "k15view", 16, map[string]func(int) int{"documents": perRow, "variants": perRow}},
			// Trashed FAQs: k15tfaq and k15ufaq; deleted Locales: k15vfaq de-DE.
			{"listProjectFaqTrash", "/projects/k15proj/faqs/trash", "k15view", 15, map[string]func(int) int{"faqs": func(rows int) int { return 2 * rows }, "variants": perRow}},
			{"listProjectApiDefinitionTrash", "/projects/k15proj/api-definitions/trash", "k15view", 5, map[string]func(int) int{"items": perRow}},
			// Candidates are the three Project members, whatever the member count.
			{"listDocumentAnnotationMentionCandidates", "/documents/t15t01/annotation-mention-candidates?limit=50", "k15view", 6, map[string]func(int) int{"items": fixed(3)}},
			{"listProjectAnnotationInbox", "/projects/k15proj/annotations/inbox?limit=100", "k15view", 6, map[string]func(int) int{"items": perRow}},
		}
		measure := func(stage string, rows int) map[string]int {
			t.Helper()
			counts := map[string]int{}
			for _, c := range cases {
				res, statements := handlerStatements("GET", c.path, c.user)
				if res.status != 200 {
					t.Fatalf("%s: %s status %d: %v", stage, c.name, res.status, res.body)
				}
				counts[c.name] = len(statements)
				if len(statements) > c.max {
					t.Fatalf("%s: %s issued %d statements (max %d):\n%s", stage, c.name, len(statements), c.max, strings.Join(statements, "\n---\n"))
				}
				for key, want := range c.want {
					if got := itemsOf(res.body, key); got != want(rows) {
						t.Fatalf("%s: %s returned %d %s, want %d", stage, c.name, got, key, want(rows))
					}
				}
			}
			t.Logf("%s (%d rows): %v", stage, rows, counts)
			return counts
		}

		seedLists(1, 10)
		inbox := get("/projects/k15proj/annotations/inbox?limit=100", "k15view")
		// Every seeded mention is unread; the hidden Document's threads stay out
		// of the list and out of the count.
		if got := inbox.body["unreadMentionCount"]; got != float64(10) {
			t.Fatalf("unreadMentionCount %v, want 10; hidden Document mentions leaked", got)
		}
		for _, id := range inbox.body["items"].([]any) {
			if doc := id.(map[string]any)["documentId"]; doc != "t15t01" {
				t.Fatalf("inbox listed a thread of Document %v", doc)
			}
		}
		ten := measure("10 rows", 10)

		seedLists(11, 100)
		inbox = get("/projects/k15proj/annotations/inbox?limit=100", "k15view")
		if got := inbox.body["unreadMentionCount"]; got != float64(100) {
			t.Fatalf("unreadMentionCount %v, want 100", got)
		}
		hundred := measure("100 rows", 100)
		for _, c := range cases {
			if ten[c.name] != hundred[c.name] {
				t.Fatalf("%s: %d statements at 10 rows, %d at 100 rows", c.name, ten[c.name], hundred[c.name])
			}
		}

		// Mention candidates follow the Document read rule: Project members on an
		// inherit Document, the Project administrator plus explicit Document
		// grants on a custom one, and never an Organization member outside the
		// Project.
		ids := func(res k15Result) []string {
			out := []string{}
			for _, item := range res.body["items"].([]any) {
				out = append(out, idOrEmpty(item.(map[string]any)["userId"]))
			}
			return out
		}
		if got := ids(get("/documents/t15t01/annotation-mention-candidates", "k15view")); !slices.Equal(got, []string{"k15adm", "k15granted", "k15view"}) {
			t.Fatalf("inherit Document candidates %v", got)
		}
		if got := ids(get("/documents/t15t02/annotation-mention-candidates", "k15adm")); !slices.Equal(got, []string{"k15adm", "k15granted"}) {
			t.Fatalf("custom Document candidates %v", got)
		}
		if got := ids(get("/documents/t15t01/annotation-mention-candidates?q=out", "k15view")); len(got) != 0 {
			t.Fatalf("search reached non-Project members: %v", got)
		}

		// Marking a thread of the hidden Document read marks nothing; marking one
		// readable thread read leaves the other 99 unread.
		mark := func(body string) k15Result {
			t.Helper()
			res, statements := handlerStatements("POST", "/projects/k15proj/annotations/inbox/mark-read", "k15view", body)
			if res.status != 200 {
				t.Fatalf("mark-read %s status %d: %v", body, res.status, res.body)
			}
			if len(statements) > 5 {
				t.Fatalf("mark-read issued %d statements:\n%s", len(statements), strings.Join(statements, "\n---\n"))
			}
			return res
		}
		if res := mark(`{"threadIds":["k15xh001"]}`); res.body["markedCount"] != float64(0) || res.body["unreadMentionCount"] != float64(100) {
			t.Fatalf("hidden thread marked read: %v", res.body)
		}
		if res := mark(`{"threadIds":["k15th001"]}`); res.body["markedCount"] != float64(1) || res.body["unreadMentionCount"] != float64(99) {
			t.Fatalf("readable thread not marked read: %v", res.body)
		}
	})

	t.Run("snippet_references_are_one_statement_over_the_exact_readable_set", func(t *testing.T) {
		exec(`INSERT INTO snippets(id,project_id,name,lifecycle,metadata_version) VALUES ('k15snip','k15proj','Reuse','active','sm')`)
		ref := func(block string) string {
			return fmt.Sprintf(`{"type":"snippetRef","id":%q,"attrs":{"snippetId":"k15snip","revision":1}}`, block)
		}
		kdoc := func(blocks ...string) string {
			return `{"schema":"kdoc","version":1,"type":"document","content":[` + strings.Join(blocks, ",") + `]}`
		}
		// sr1 follows a heading as a top-level block, so its excerpt falls back
		// to the section; sr2 sits alone inside a paragraph and has none.
		workingBody := kdoc(`{"type":"heading","id":"h1","attrs":{"level":2},"content":[{"type":"text","text":"Usage"}]}`, ref("sr1"),
			`{"type":"paragraph","id":"p1","content":[`+ref("sr2")+`]}`)
		setBody := func(document, locale, body string) {
			t.Helper()
			exec(`UPDATE document_working_copies SET body=$3::jsonb WHERE document_id=$1 AND locale=$2`, document, locale, body)
		}
		setBody("t15t01", "en-US", workingBody)
		setBody("t15t02", "en-US", kdoc(ref("hd1")))
		exec(`INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES
 ('t15t01','en-US',1,'seed','Rev one','Public',$1),('t15t01','en-US',2,'seed','Rev two','Public',$2)`, kdoc(ref("rv1")), kdoc(ref("rv2")))
		for _, locale := range []string{"de-DE", "fr-FR"} {
			exec(`INSERT INTO document_variants(document_id,locale) VALUES ('t15t01',$1)`, locale)
			exec(`INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
 VALUES ('t15t01',$1,'wc','German title','Public','{}'::jsonb)`, locale)
			setBody("t15t01", locale, kdoc(ref(locale)))
		}
		// The fr-FR Locale is deleted: its references must not surface.
		exec(`UPDATE document_variants SET deleted_at=clock_timestamp(),deleted_by='k15adm' WHERE document_id='t15t01' AND locale='fr-FR'`)

		// describe renders one reference as document|locale|source|revision|
		// pointer|block|title|excerpt.
		describe := func(res k15Result) []string {
			out := []string{}
			for _, raw := range res.body["items"].([]any) {
				item := raw.(map[string]any)
				out = append(out, fmt.Sprintf("%v|%v|%v|%v|%v|%v|%v|%v", item["documentId"], item["locale"], item["source"], item["revision"],
					item["pointer"], item["blockId"], item["documentTitle"], item["blockExcerpt"]))
			}
			return out
		}
		ten := "t15t01|en-US|working_copy|<nil>|"
		want := []string{
			"t15t01|de-DE|working_copy|<nil>|/content/0|de-DE|German title|<nil>",
			"t15t01|en-US|revision|1|/content/0|rv1|Rev one|<nil>",
			"t15t01|en-US|revision|2|/content/0|rv2|Rev two|<nil>",
			ten + "/content/1|sr1|Title t15t01|章节「Usage」",
			ten + "/content/2/content/0|sr2|Title t15t01|<nil>",
		}
		res, first := handlerStatements("GET", "/snippets/k15snip/references", "k15view")
		if res.status != 200 {
			t.Fatalf("status %d: %v", res.status, res.body)
		}
		if got := describe(res); !slices.Equal(got, want) {
			t.Fatalf("viewer references:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
		}
		if res.body["total"] != float64(len(want)) {
			t.Fatalf("total %v, want %d", res.body["total"], len(want))
		}
		// The Document grant on the custom Document adds exactly its reference.
		want = append(want, "t15t02|en-US|working_copy|<nil>|/content/0|hd1|Title t15t02|<nil>")
		if got := describe(get("/snippets/k15snip/references", "k15granted")); !slices.Equal(got, want) {
			t.Fatalf("granted viewer references:\n%s", strings.Join(got, "\n"))
		}
		if res := get("/snippets/k15snip/references", "k15out"); res.status != 404 {
			t.Fatalf("non-member reached the references: %d", res.status)
		}

		// Two hundred more Documents in the Project leave the count unchanged.
		exec(`INSERT INTO documents(id,project_id,space_id,slug,metadata_version)
 SELECT 'k15extra'||lpad(g::text,3,'0'),'k15proj','k15sp_big','extra-'||lpad(g::text,3,'0'),'dm' FROM generate_series(1,200) g;
INSERT INTO document_variants(document_id,locale) SELECT 'k15extra'||lpad(g::text,3,'0'),'en-US' FROM generate_series(1,200) g;
INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
 SELECT 'k15extra'||lpad(g::text,3,'0'),'en-US','wc','Extra '||g,'Public','{"schema":"kdoc","version":1,"type":"document","content":[]}'::jsonb FROM generate_series(1,200) g`)
		res, grown := handlerStatements("GET", "/snippets/k15snip/references", "k15view")
		if res.status != 200 {
			t.Fatalf("status %d: %v", res.status, res.body)
		}
		t.Logf("snippetReferences handler statements: %d before, %d after 200 more Documents", len(first), len(grown))
		if len(first) != len(grown) || len(grown) > 6 {
			t.Fatalf("snippetReferences issued %d then %d statements:\n%s", len(first), len(grown), strings.Join(grown, "\n---\n"))
		}
		if got := describe(res); !slices.Equal(got, want[:5]) {
			t.Fatalf("references changed with the Project size:\n%s", strings.Join(got, "\n"))
		}
	})

	t.Run("reference_resolution_stays_constant_from_10_to_100_targets", func(t *testing.T) {
		exec(`INSERT INTO spaces(id,project_id,name,slug,metadata_version) VALUES ('k15sp_ref','k15proj','Refs','refs','sm5');
INSERT INTO documents(id,project_id,space_id,slug,metadata_version) VALUES ('k15hub','k15proj','k15sp_ref','hub','dm');
INSERT INTO document_variants(document_id,locale) VALUES ('k15hub','en-US');
INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES ('k15hub','en-US','wc','Hub','Public','{}'::jsonb);
INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES ('k15hub','k15sp_ref','document',NULL,1,'k15hub','nm')`)
		// seedTargets adds targets 1..count for the hub: Documents that exist
		// but hold no approved Revision, and ids of Snippets and Assets that do
		// not exist, plus one API definition each. Every referring Document
		// links to the hub and to k15api001, so the delete preflights count
		// grows with the batch too.
		seedTargets := func(from, to int) {
			t.Helper()
			exec(fmt.Sprintf(`
INSERT INTO documents(id,project_id,space_id,slug,metadata_version)
 SELECT 'k15tgt'||lpad(g::text,3,'0'),'k15proj','k15sp_ref','tgt-'||lpad(g::text,3,'0'),'dm' FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO document_variants(document_id,locale) SELECT 'k15tgt'||lpad(g::text,3,'0'),'en-US' FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
 SELECT 'k15tgt'||lpad(g::text,3,'0'),'en-US','wc','Target '||g,'Public','{}'::jsonb FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO documents(id,project_id,space_id,slug,metadata_version)
 SELECT 'k15ref'||lpad(g::text,3,'0'),'k15proj','k15sp_ref','ref-'||lpad(g::text,3,'0'),'dm' FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO document_variants(document_id,locale) SELECT 'k15ref'||lpad(g::text,3,'0'),'en-US' FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
 SELECT 'k15ref'||lpad(g::text,3,'0'),'en-US','wc','Ref '||g,'Public','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"documentRef","id":"r1","attrs":{"documentId":"k15hub"}},{"type":"apiRef","id":"a1","attrs":{"apiDefinitionId":"k15api001","operationId":"noop"}}]}'::jsonb FROM generate_series(%[1]d,%[2]d) g;`, from, to))
			exec(`UPDATE document_working_copies SET body=(
 SELECT jsonb_build_object('schema','kdoc','version',1,'type','document','content',jsonb_agg(v.node ORDER BY g,v.kind))
 FROM generate_series(1,$1::int) g
 CROSS JOIN LATERAL (VALUES
  (1,jsonb_build_object('type','documentRef','id','d'||g,'attrs',jsonb_build_object('documentId','k15tgt'||lpad(g::text,3,'0')))),
  (2,jsonb_build_object('type','snippetRef','id','s'||g,'attrs',jsonb_build_object('snippetId','k15snipx'||lpad(g::text,3,'0'),'revision',1))),
  (3,jsonb_build_object('type','image','id','i'||g,'attrs',jsonb_build_object('assetId','k15astx'||lpad(g::text,3,'0')))),
  (4,jsonb_build_object('type','apiRef','id','p'||g,'attrs',jsonb_build_object('apiDefinitionId','k15api'||lpad(g::text,3,'0'),'operationId','noop')))
 ) v(kind,node)) WHERE document_id='k15hub' AND locale='en-US'`, to)
		}

		type probe struct {
			name, path string
			max        int
		}
		probes := []probe{
			{"getDocumentHealth", "/documents/k15hub/health", 12},
			{"getProjectGovernance", "/projects/k15proj/governance", 13},
			{"getDocumentDeletePreflight", "/documents/k15hub/delete-preflight", 8},
			{"getApiDefinitionDeletePreflight", "/api-definitions/k15api001/delete-preflight", 6},
		}
		measure := func(stage string, targets int) map[string]int {
			t.Helper()
			counts := map[string]int{}
			for _, pr := range probes {
				res, statements := handlerStatements("GET", pr.path, "k15adm")
				if res.status != 200 {
					t.Fatalf("%s: %s status %d: %v", stage, pr.name, res.status, res.body)
				}
				counts[pr.name] = len(statements)
				if len(statements) > pr.max {
					t.Fatalf("%s: %s issued %d statements (max %d):\n%s", stage, pr.name, len(statements), pr.max, strings.Join(statements, "\n---\n"))
				}
				switch pr.name {
				case "getDocumentHealth":
					// Four references per target, every one of them a problem;
					// the existing Documents report their title.
					summary := res.body["summary"].(map[string]any)
					if summary["references"] != float64(4*targets) || summary["broken"] != float64(4*targets) {
						t.Fatalf("%s: health summary %v, want %d references and broken", stage, summary, 4*targets)
					}
					var titled bool
					for _, raw := range res.body["contexts"].([]any) {
						for _, issue := range raw.(map[string]any)["issues"].([]any) {
							if item := issue.(map[string]any); item["targetId"] == "k15tgt001" {
								titled = item["targetTitle"] == "Target 1" && item["reason"] == "target_unapproved"
							}
						}
					}
					if !titled {
						t.Fatalf("%s: k15tgt001 is not reported as target_unapproved with its title: %v", stage, res.body["summary"])
					}
				case "getProjectGovernance":
					if summary := res.body["summary"].(map[string]any); summary["brokenReferences"].(float64) < float64(4*targets) {
						t.Fatalf("%s: governance reports %v broken references for %d targets", stage, summary["brokenReferences"], targets)
					}
				case "getDocumentDeletePreflight":
					// k15ref001..N reference the hub; its own reference to
					// itself never counts.
					if res.body["referencingDocumentCount"] != float64(targets) {
						t.Fatalf("%s: counts %v referencing Documents, want %d", stage, res.body["referencingDocumentCount"], targets)
					}
				default:
					// k15ref001..N and the hub itself reference k15api001.
					if res.body["referencingDocumentCount"] != float64(targets+1) {
						t.Fatalf("%s: counts %v referencing Documents, want %d", stage, res.body["referencingDocumentCount"], targets+1)
					}
				}
			}
			t.Logf("%s (%d targets): %v", stage, targets, counts)
			return counts
		}

		seedTargets(1, 10)
		ten := measure("10 targets", 10)
		seedTargets(11, 100)
		hundred := measure("100 targets", 100)
		for _, pr := range probes {
			if ten[pr.name] != hundred[pr.name] {
				t.Fatalf("%s: %d statements for 10 targets, %d for 100", pr.name, ten[pr.name], hundred[pr.name])
			}
		}
	})

	// seedTreeRows adds Documents from..to under one parent node of the
	// reorder Space, each with a single en-US draft Locale.
	seedTreeRows := func(prefix, parent string, from, to int, slugPrefix string) {
		t.Helper()
		exec(fmt.Sprintf(`
INSERT INTO documents(id,project_id,space_id,slug,metadata_version)
 SELECT '%[1]s'||lpad(g::text,3,'0'),'k15proj','k15sp_reorder','%[4]s-'||lpad(g::text,3,'0'),'dm' FROM generate_series(%[2]d,%[3]d) g;
INSERT INTO document_variants(document_id,locale) SELECT '%[1]s'||lpad(g::text,3,'0'),'en-US' FROM generate_series(%[2]d,%[3]d) g;
INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
 SELECT '%[1]s'||lpad(g::text,3,'0'),'en-US','wc','%[1]s '||g,'Public','{"schema":"kdoc","version":1,"type":"document","content":[]}'::jsonb FROM generate_series(%[2]d,%[3]d) g;
INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version)
 SELECT '%[1]s'||lpad(g::text,3,'0'),'k15sp_reorder','document',NULLIF('%[5]s',''),g,'%[1]s'||lpad(g::text,3,'0'),'nm' FROM generate_series(%[2]d,%[3]d) g;`, prefix, from, to, slugPrefix, parent))
	}
	// reorderNode returns the tree node of one id as the administrator sees it.
	reorderNode := func(id string) map[string]any {
		t.Helper()
		tree := get("/spaces/k15sp_reorder/tree", "k15adm")
		if tree.status != 200 {
			t.Fatalf("tree status %d: %v", tree.status, tree.body)
		}
		for _, raw := range tree.body["nodes"].([]any) {
			if node := raw.(map[string]any); node["nodeId"] == id {
				return node
			}
		}
		t.Fatalf("node %s missing from the tree", id)
		return nil
	}

	// The three sibling renumbering sites shift every following sibling in one
	// statement: inserting into a group, moving inside a group, and promoting
	// the children of a deleted Document.
	t.Run("space_tree_reordering_issues_constant_statements_at_10_and_100_siblings", func(t *testing.T) {
		exec(`INSERT INTO spaces(id,project_id,name,slug,metadata_version) VALUES ('k15sp_reorder','k15proj','Reorder','reorder','sm7');
INSERT INTO space_nodes(id,space_id,kind,name,parent_node_id,position,metadata_version) VALUES ('k15rf','k15sp_reorder','folder','Folder',NULL,1,'fm');
INSERT INTO documents(id,project_id,space_id,slug,metadata_version) VALUES ('k15rpa','k15proj','k15sp_reorder','rpa','dm'),('k15rpb','k15proj','k15sp_reorder','rpb','dm'),('k15runcle','k15proj','k15sp_reorder','runcle','dm');
INSERT INTO document_variants(document_id,locale) VALUES ('k15rpa','en-US'),('k15rpb','en-US'),('k15runcle','en-US');
INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES
 ('k15rpa','en-US','wc','Parent A','Public','{}'::jsonb),('k15rpb','en-US','wc','Parent B','Public','{}'::jsonb),('k15runcle','en-US','wc','Uncle','Public','{}'::jsonb);
INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES
 ('k15rpa','k15sp_reorder','document',NULL,10,'k15rpa','nm'),('k15rpb','k15sp_reorder','document',NULL,20,'k15rpb','nm'),('k15runcle','k15sp_reorder','document',NULL,30,'k15runcle','nm');`)
		seedTreeRows("k15rca", "k15rpa", 1, 10, "rca")
		seedTreeRows("k15rcb", "k15rpb", 1, 100, "rcb")
		createBody := func(title string) string {
			return fmt.Sprintf(`{"locale":"en-US","title":%q,"audience":"Public","parentNodeId":"k15rf","position":1,"body":{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"p1","content":[{"type":"text","text":%q}]}]}}`, title, title)
		}
		// measure inserts one Document at the head of the folder group, then
		// moves k15rsib005 inside the same group.
		measure := func(stage string, moveTo int) map[string]int {
			t.Helper()
			counts := map[string]int{}
			res, statements := handlerStatementsWithHeaders("POST", "/spaces/k15sp_reorder/documents", "k15adm",
				map[string]string{"Idempotency-Key": "k15-reorder-create-" + strings.ReplaceAll(stage, " ", "-")}, createBody("Inserted "+stage))
			if res.status != 201 {
				t.Fatalf("%s: createDocument status %d: %v", stage, res.status, res.body)
			}
			counts["createDocument"] = len(statements)
			moved := reorderNode("k15rsib005")
			res, statements = handlerStatementsWithHeaders("PATCH", "/spaces/k15sp_reorder/nodes/k15rsib005", "k15adm",
				map[string]string{"If-Match": strOrEmpty(moved["etag"])}, fmt.Sprintf(`{"position":%d}`, moveTo))
			if res.status != 200 {
				t.Fatalf("%s: updateSpaceNode status %d: %v", stage, res.status, res.body)
			}
			counts["updateSpaceNode"] = len(statements)
			if got := int(reorderNode("k15rsib005")["position"].(float64)); got != moveTo {
				t.Fatalf("%s: k15rsib005 sits at %d, want %d", stage, got, moveTo)
			}
			t.Logf("%s: %v", stage, counts)
			return counts
		}

		seedTreeRows("k15rsib", "k15rf", 1, 10, "rsib")
		ten := measure("10 siblings", 1)
		// The inserted Document took position 1 and moved the first batch to
		// 2..11, so the second batch continues at 12.
		seedTreeRows("k15rsib", "k15rf", 12, 111, "rsib")
		// The second insert pushes k15rsib005 to 2, so it moves on to 3.
		hundred := measure("100 siblings", 3)
		// max is the statement count measured today (P8-T015). Fewer is an
		// improvement, more is a regression.
		for _, c := range []struct {
			name string
			max  int
		}{{"createDocument", 22}, {"updateSpaceNode", 15}} {
			if ten[c.name] != hundred[c.name] || hundred[c.name] > c.max {
				t.Fatalf("%s: %d statements at 10 siblings, %d at 100 (max %d)", c.name, ten[c.name], hundred[c.name], c.max)
			}
		}
		// The folder holds its 110 seeded Documents and the two inserted ones.
		tree := get("/spaces/k15sp_reorder/tree", "k15adm")
		inside := 0
		for _, raw := range tree.body["nodes"].([]any) {
			if node := raw.(map[string]any); idOrEmpty(node["parentNodeId"]) == "k15rf" {
				inside++
			}
		}
		if inside != 112 {
			t.Fatalf("folder holds %d nodes, want 112", inside)
		}

		// Promoting 10 and then 100 children of a deleted Document costs the
		// same; the children land where the parent stood, ahead of the uncle.
		// The tree starts with the folder, two parents, their 110 children,
		// the uncle and the 112 folder children; each delete removes exactly
		// the parent's own node.
		treeNodes := 1 + 2 + 110 + 1 + 112
		promote := func(parent string, wantUncle, wantNodes int) int {
			t.Helper()
			tag := get("/documents/"+parent, "k15adm").headers.Get("ETag")
			res, statements := handlerStatementsWithHeaders("DELETE", "/documents/"+parent, "k15adm",
				map[string]string{"If-Match": tag}, `{"childrenStrategy":"promote"}`)
			if res.status != 200 {
				t.Fatalf("%s: deleteDocument status %d: %v", parent, res.status, res.body)
			}
			if got := int(reorderNode("k15runcle")["position"].(float64)); got != wantUncle {
				t.Fatalf("%s: uncle sits at %d, want %d", parent, got, wantUncle)
			}
			nodes := get("/spaces/k15sp_reorder/tree", "k15adm").body["nodes"].([]any)
			if len(nodes) != wantNodes {
				t.Fatalf("%s: %d nodes left in the tree, want %d", parent, len(nodes), wantNodes)
			}
			return len(statements)
		}
		ten["deleteDocument"] = promote("k15rpa", 1+10+1+1, treeNodes-1)
		hundred["deleteDocument"] = promote("k15rpb", 1+10+100+1, treeNodes-2)
		t.Logf("deleteDocument handler statements: %d for 10 children, %d for 100", ten["deleteDocument"], hundred["deleteDocument"])
		if ten["deleteDocument"] != hundred["deleteDocument"] || hundred["deleteDocument"] > 17 {
			t.Fatalf("deleteDocument issued %d statements for 10 children and %d for 100 (max 17)", ten["deleteDocument"], hundred["deleteDocument"])
		}
	})

	// createPublication pins every approved Revision, resolves every referenced
	// Document, Asset and drawing, closes the Snippets and stores the payloads.
	// seedPubDocs adds Documents from..to whose approved body freezes one
	// excerpt of k15pub_target and shows one Asset.
	seedPubDocs := func(from, to int) {
		t.Helper()
		// Block ids are unique per Document: an excerpt entry is keyed by its
		// source block inside one snapshot.
		exec(fmt.Sprintf(`
INSERT INTO documents(id,project_id,space_id,slug,metadata_version)
 SELECT 'k15pubd'||lpad(g::text,3,'0'),'k15proj','k15sp_pub','pubd-'||lpad(g::text,3,'0'),'dm' FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO document_variants(document_id,locale) SELECT 'k15pubd'||lpad(g::text,3,'0'),'en-US' FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
 SELECT 'k15pubd'||lpad(g::text,3,'0'),'en-US',1,'w','Pub '||g,'Public',('{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"p'||g||'","content":[{"type":"text","text":"Intro"}]},{"type":"documentRef","id":"d'||g||'","attrs":{"documentId":"k15pub_target","blockId":"k15pub_target_block"}},{"type":"image","id":"i'||g||'","attrs":{"assetId":"k15ast_pub"}}]}')::jsonb FROM generate_series(%[1]d,%[2]d) g;
INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
 SELECT 'k15pubd'||lpad(g::text,3,'0'),'en-US','w','Pub '||g,'Public',('{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"p'||g||'","content":[{"type":"text","text":"Intro"}]},{"type":"documentRef","id":"d'||g||'","attrs":{"documentId":"k15pub_target","blockId":"k15pub_target_block"}},{"type":"image","id":"i'||g||'","attrs":{"assetId":"k15ast_pub"}}]}')::jsonb FROM generate_series(%[1]d,%[2]d) g;
UPDATE document_variants SET editorial_state='approved',approved_revision=1
 FROM generate_series(%[1]d,%[2]d) g WHERE document_variants.document_id='k15pubd'||lpad(g::text,3,'0');`, from, to))
	}

	t.Run("create_publication_issues_constant_statements_from_10_to_100_documents", func(t *testing.T) {
		// Plain multi-statement SQL batches in one exec; a parameter would not.
		targetBody := `{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"k15pub_target_block","content":[{"type":"text","text":"Frozen"}]}]}`
		exec(`INSERT INTO spaces(id,project_id,name,slug,metadata_version) VALUES ('k15sp_pub','k15proj','Publish','publish','sm8');
INSERT INTO assets(id,project_id,name) VALUES ('k15ast_pub','k15proj','Publish asset');
INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES ('k15ast_pub',1,'k15/pub-asset','image/png',3,repeat('a',64));
INSERT INTO documents(id,project_id,space_id,slug,metadata_version) VALUES ('k15pub_target','k15proj','k15sp_pub','pub-target','dm');
INSERT INTO document_variants(document_id,locale) VALUES ('k15pub_target','en-US');
INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES ('k15pub_target','en-US',1,'w','Excerpt target','Public','` + targetBody + `');
INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES ('k15pub_target','en-US','w','Excerpt target','Public','` + targetBody + `');
UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id='k15pub_target';`)
		created := do("POST", "/projects/k15proj/sites", "k15adm", map[string]string{"Idempotency-Key": "k15-publish-site-create"}, `{"name":"T015 Publish","template":"help-center","ownerUserId":"k15adm"}`)
		if created.status != 201 {
			t.Fatalf("site status %d: %v", created.status, created.body)
		}
		site := idOrEmpty(created.body["siteId"])
		siteRead := get("/sites/"+site, "k15adm")
		if siteRead.status != 200 {
			t.Fatalf("site read status %d: %v", siteRead.status, siteRead.body)
		}
		draft := siteRead.body["draft"].(map[string]any)
		draft["enabledLocales"] = []any{"en-US"}
		draft["missingLocalePolicy"] = "hide"
		draft["accessMode"] = "public"
		draftJSON, _ := json.Marshal(draft)
		saved := do("PUT", "/sites/"+site+"/draft", "k15adm", map[string]string{"If-Match": siteRead.headers.Get("ETag")}, string(draftJSON))
		if saved.status != 200 {
			t.Fatalf("draft status %d: %v", saved.status, saved.body)
		}
		sources := get("/sites/"+site+"/sources", "k15adm")
		replaced := do("PUT", "/sites/"+site+"/sources", "k15adm", map[string]string{"If-Match": sources.headers.Get("ETag")},
			`{"sources":[{"kind":"space","label":"Publish","spaceId":"k15sp_pub","rootNodeId":null}]}`)
		if replaced.status != 200 {
			t.Fatalf("sources status %d: %v", replaced.status, replaced.body)
		}
		publish := func(stage string, wantDocuments int) int {
			t.Helper()
			res, statements := handlerStatementsWithHeaders("POST", "/sites/"+site+"/publications", "k15adm",
				map[string]string{"Idempotency-Key": "k15-publish-" + stage}, `{}`)
			if res.status != 201 {
				t.Fatalf("%s: publication status %d: %v", stage, res.status, res.body)
			}
			summary := res.body["summary"].(map[string]any)
			// Every Document publishes next to the excerpt target they all
			// freeze one available excerpt from, and they share the one Asset.
			if summary["visible"] != float64(wantDocuments+1) {
				t.Fatalf("%s: %v Documents visible, want %d", stage, summary["visible"], wantDocuments+1)
			}
			excerpts := summary["excerpts"].(map[string]any)
			if excerpts["total"] != float64(wantDocuments) || excerpts["available"] != float64(wantDocuments) {
				t.Fatalf("%s: excerpts %v, want %d total and available", stage, excerpts, wantDocuments)
			}
			t.Logf("%s: %d handler statements", stage, len(statements))
			return len(statements)
		}

		seedPubDocs(1, 10)
		ten := publish("10-documents", 10)
		seedPubDocs(11, 100)
		hundred := publish("100-documents", 100)
		// 28 is the count measured today (P8-T015). Fewer is an improvement,
		// more is a regression.
		if ten != hundred || hundred > 28 {
			t.Fatalf("createPublication issued %d statements for 10 Documents and %d for 100 (max 28)", ten, hundred)
		}
	})

	// Export admission counts a Space or subtree without loading a KDoc body.
	// The expectations below are hand-computed from the four-role model.
	t.Run("export_scope_stats_judge_every_document_in_one_statement", func(t *testing.T) {
		// Documents: an inherit one with a draft and an approved Revision, a
		// custom one only a Document grant opens, one without a draft, one
		// with an approved Revision but no draft, one holding only another
		// Locale, one nested in a folder, and a deleted one whose node is
		// still in the tree.
		exec(`INSERT INTO spaces(id,project_id,name,slug,metadata_version) VALUES ('k15sp_stats','k15proj','Stats','stats','sm9');
INSERT INTO documents(id,project_id,space_id,slug,permission_mode,metadata_version) VALUES
 ('k15st_inherit','k15proj','k15sp_stats','st-inherit','inherit','dm'),
 ('k15st_custom','k15proj','k15sp_stats','st-custom','custom','dm'),
 ('k15st_draftless','k15proj','k15sp_stats','st-draftless','inherit','dm'),
 ('k15st_approved','k15proj','k15sp_stats','st-approved','inherit','dm'),
 ('k15st_locale','k15proj','k15sp_stats','st-locale','inherit','dm'),
 ('k15st_nested','k15proj','k15sp_stats','st-nested','inherit','dm'),
 ('k15st_deleted','k15proj','k15sp_stats','st-deleted','inherit','dm');
INSERT INTO document_variants(document_id,locale) VALUES
 ('k15st_inherit','en-US'),('k15st_custom','en-US'),('k15st_draftless','en-US'),('k15st_approved','en-US'),
 ('k15st_locale','fr-FR'),('k15st_nested','en-US'),('k15st_deleted','en-US');
INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES
 ('k15st_inherit','en-US','wc','Inherit','Public','{}'::jsonb),
 ('k15st_custom','en-US','wc','Custom','Public','{}'::jsonb),
 ('k15st_nested','en-US','wc','Nested','Public','{}'::jsonb),
 ('k15st_deleted','en-US','wc','Deleted','Public','{}'::jsonb);
INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES
 ('k15st_inherit','en-US',1,'wc','Inherit','Public','{}'::jsonb),
 ('k15st_approved','en-US',1,'w','Approved','Public','{}'::jsonb);
UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id IN ('k15st_inherit','k15st_approved');
INSERT INTO document_role_grants(document_id,user_id,role) VALUES ('k15st_custom','k15granted','editor');
INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES
 ('k15st_inherit','k15sp_stats','document',NULL,1,'k15st_inherit','nm'),
 ('k15st_custom','k15sp_stats','document',NULL,2,'k15st_custom','nm'),
 ('k15st_draftless','k15sp_stats','document',NULL,3,'k15st_draftless','nm'),
 ('k15st_approved','k15sp_stats','document',NULL,4,'k15st_approved','nm'),
 ('k15st_locale','k15sp_stats','document',NULL,5,'k15st_locale','nm'),
 ('k15st_deleted','k15sp_stats','document',NULL,7,'k15st_deleted','nm');
INSERT INTO space_nodes(id,space_id,kind,name,parent_node_id,position,metadata_version) VALUES ('k15st_folder','k15sp_stats','folder','Stats',NULL,6,'fm');
INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES ('k15st_nested','k15sp_stats','document','k15st_folder',1,'k15st_nested','nm');
UPDATE documents SET deleted_at=clock_timestamp(),deleted_by='k15adm' WHERE id='k15st_deleted';`)
		type scopeCount struct{ documents, readable, exportable int }
		draft, approved := transfer.ContentModeLatestDraft, transfer.ContentModeApproved
		cases := []struct {
			name, operator, root string
			mode                 transfer.ContentMode
			want                 scopeCount
		}{
			// Seven document nodes. The viewer reads the five inherit
			// Documents, and two of them hold an en-US draft.
			{"viewer draft", "k15view", "", draft, scopeCount{7, 5, 2}},
			// The approved basis publishes the two approved Revisions,
			// whether or not a draft exists.
			{"viewer approved", "k15view", "", approved, scopeCount{7, 5, 2}},
			// The Document grant opens the custom Document and its draft.
			{"granted draft", "k15granted", "", draft, scopeCount{7, 6, 3}},
			{"outsider draft", "k15out", "", draft, scopeCount{7, 0, 0}},
			{"administrator draft", "k15adm", "", draft, scopeCount{7, 6, 3}},
			// A folder root narrows the scope to its own subtree.
			{"viewer folder draft", "k15view", "k15st_folder", draft, scopeCount{1, 1, 1}},
		}
		for _, c := range cases {
			loader := source.New(pool, nil, "k15proj", c.operator, "en-US", c.mode)
			recorder.start()
			got, err := loader.Stats(ctx, "k15sp_stats", c.root)
			statements := recorder.stop()
			if err != nil {
				t.Fatalf("%s: %v", c.name, err)
			}
			if got != (source.ScopeStats{Documents: c.want.documents, Readable: c.want.readable, Exportable: c.want.exportable}) {
				t.Fatalf("%s: got %+v, want %+v", c.name, got, c.want)
			}
			if len(statements) != 1 {
				t.Fatalf("%s: Stats issued %d statements, want 1:\n%s", c.name, len(statements), strings.Join(statements, "\n---\n"))
			}
		}
		if _, err := source.New(pool, nil, "k15proj", "k15view", "en-US", draft).Stats(ctx, "k15sp_stats", "k15st_missing"); !errors.Is(err, source.ErrNoRoot) {
			t.Fatalf("missing root: %v, want ErrNoRoot", err)
		}
	})

	// The read-only MCP tools export Markdown from committed metadata only:
	// no object is downloaded while a get_document or get_faq call runs. The
	// object store below holds nothing at all, so a byte read would both be
	// counted and turn the reference into "unavailable".
	t.Run("mcp_read_tools_export_markdown_without_reading_object_storage", func(t *testing.T) {
		body := `{"schema":"kdoc","version":1,"type":"document","content":[
 {"type":"heading","id":"h1","attrs":{"level":1},"content":[{"type":"text","text":"MCP export"}]},
 {"type":"paragraph","id":"p1","content":[{"type":"text","text":"Intro."}]},
 {"type":"image","id":"img1","attrs":{"assetId":"k15ast_mcp"}},
 {"type":"attachment","id":"att1","attrs":{"assetId":"k15ast_mcp"}},
 {"type":"drawingBlock","id":"drw1","attrs":{"drawingId":"k15drw_mcp","version":1,"title":"Flow"}},
 {"type":"mermaidBlock","id":"mm1","attrs":{"code":"graph TD; A-->B"}}]}`
		answer := `{"schema":"kdoc","version":1,"type":"document","content":[
 {"type":"paragraph","id":"ap1","content":[{"type":"text","text":"Answer."}]},
 {"type":"image","id":"aimg","attrs":{"assetId":"k15ast_mcp"}}]}`
		exec(`INSERT INTO spaces(id,project_id,name,slug,metadata_version) VALUES ('k15sp_mcp','k15proj','MCP','mcp','sm10');
INSERT INTO documents(id,project_id,space_id,slug,metadata_version) VALUES ('k15mcpdoc','k15proj','k15sp_mcp','mcp-doc','dm');
INSERT INTO document_variants(document_id,locale) VALUES ('k15mcpdoc','en-US');
INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES ('k15mcpdoc','en-US','wc','MCP export','Public','` + body + `');
INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES ('k15mcpdoc','k15sp_mcp','document',NULL,1,'k15mcpdoc','nm');
INSERT INTO assets(id,project_id,name,default_alt_text) VALUES ('k15ast_mcp','k15proj','Diagram.png','Default alt');
INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES ('k15ast_mcp',1,'k15/mcp-diagram','image/png',3,'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
INSERT INTO drawings(id,project_id,title,current_version) VALUES ('k15drw_mcp','k15proj','Flow',1);
INSERT INTO drawing_revisions(drawing_id,version,project_id,schema_object_key,schema_sha256,schema_byte_size,svg_object_key,svg_sha256,svg_byte_size,width_px,height_px)
 VALUES ('k15drw_mcp',1,'k15proj','k15/mcp-flow.json','44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a',2,'k15/mcp-flow.svg','d4dc56669143034f31aa309635d4113d9ad76a02b1739da22c965ed2049be9e6',4,320,180);
INSERT INTO faqs(id,project_id,metadata_version) VALUES ('k15mcpfaq','k15proj','fm');
INSERT INTO faq_variants(faq_id,locale) VALUES ('k15mcpfaq','en-US');
INSERT INTO faq_working_copies(faq_id,locale,version,question,audience,answer) VALUES ('k15mcpfaq','en-US','wc','How?','Public','` + answer + `');`)
		callTool := func(name string, args map[string]any) map[string]any {
			t.Helper()
			raw, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": "k15-" + name, "method": "tools/call",
				"params": map[string]any{"name": name, "arguments": args}})
			req, _ := http.NewRequest("POST", srv.URL+"/mcp/v1", strings.NewReader(string(raw)))
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Authorization", "Bearer "+tokens["k15view"])
			res, err := client.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			defer res.Body.Close()
			var decoded map[string]any
			if err = json.NewDecoder(res.Body).Decode(&decoded); err != nil {
				t.Fatal(err)
			}
			result, _ := decoded["result"].(map[string]any)
			if res.StatusCode != 200 || decoded["error"] != nil || result["isError"] == true {
				t.Fatalf("%s: HTTP %d: %v", name, res.StatusCode, decoded)
			}
			out, _ := result["structuredContent"].(map[string]any)
			return out
		}

		gets := store.count("get")
		document := callTool("get_document", map[string]any{"documentId": "k15mcpdoc"})
		faq := callTool("get_faq", map[string]any{"faqId": "k15mcpfaq"})
		if got := store.count("get") - gets; got != 0 {
			t.Fatalf("MCP read tools issued %d object storage reads", got)
		}
		markdown := strOrEmpty(document["markdown"])
		for _, want := range []string{
			"# MCP export", "Intro.",
			// The image names its file, the attachment its metadata card and
			// the drawing its frozen SVG path; Mermaid stays source code.
			"![Default alt](./assets/Diagram.png)", "> **附件**: `Diagram.png` (3 B)",
			"./assets/drawings/k15drw_mcp-v1.svg", "```mermaid\ngraph TD; A-->B\n```",
		} {
			if !strings.Contains(markdown, want) {
				t.Fatalf("get_document markdown lacks %q:\n%s", want, markdown)
			}
		}
		if strings.Contains(markdown, "不可用") {
			t.Fatalf("a reference degraded without its bytes:\n%s", markdown)
		}
		if answer := strOrEmpty(faq["answerMarkdown"]); !strings.Contains(answer, "Answer.") || !strings.Contains(answer, "![Default alt](./assets/Diagram.png)") {
			t.Fatalf("unexpected faq answerMarkdown: %q", answer)
		}
	})

	t.Run("s3_upload_download_and_export_hold_no_db_transaction", func(t *testing.T) {
		// One pooled connection makes the criterion observable from outside: a
		// request that kept its transaction open across storage I/O would make
		// every other request on this server wait for the whole two seconds
		// the store is held, and its backend would show that transaction.
		singleConfig, err := pgxpool.ParseConfig("")
		if err != nil {
			t.Fatal(err)
		}
		singleConfig.MaxConns = 1
		singleConfig.ConnConfig.RuntimeParams["application_name"] = "k15-single-connection"
		single, err := pgxpool.NewWithConfig(ctx, singleConfig)
		if err != nil {
			t.Fatal(err)
		}
		defer single.Close()
		// The export below resolves the image, drawing and schema objects the
		// MCP export Document references.
		slow := &k15CountingStore{objects: map[string][]byte{
			"k15/mcp-diagram": []byte("abc"), "k15/mcp-flow.svg": []byte("<svg/>"), "k15/mcp-flow.json": []byte("{}"),
		}}
		one := httptest.NewServer(NewRouter(single, core.NewWithStorage(single, slow)))
		t.Cleanup(one.Close)

		type outcome struct {
			status int
			raw    []byte
			err    error
		}
		send := func(method, path, contentType, body string, headers map[string]string) <-chan outcome {
			done := make(chan outcome, 1)
			go func() {
				var reader io.Reader
				if body != "" {
					reader = strings.NewReader(body)
				}
				req, e := http.NewRequest(method, one.URL+"/api/v1"+path, reader)
				if e != nil {
					done <- outcome{err: e}
					return
				}
				req.Header.Set("Authorization", "Bearer "+tokens["k15adm"])
				if contentType != "" {
					req.Header.Set("Content-Type", contentType)
				}
				for name, value := range headers {
					req.Header.Set(name, value)
				}
				res, e := client.Do(req)
				if e != nil {
					done <- outcome{err: e}
					return
				}
				raw, _ := io.ReadAll(res.Body)
				_ = res.Body.Close()
				done <- outcome{status: res.StatusCode, raw: raw}
			}()
			return done
		}
		openTransactions := func() int {
			var open int
			if e := pool.QueryRow(ctx, `SELECT count(*) FROM pg_stat_activity
 WHERE datname=current_database() AND application_name='k15-single-connection' AND xact_start IS NOT NULL`).Scan(&open); e != nil {
				t.Fatal(e)
			}
			return open
		}
		// hold answers one request while the store keeps its first `op` call
		// open for the two simulated seconds of slow storage.
		hold := func(op, method, path, contentType, body string, headers map[string]string, wantStatus int) outcome {
			t.Helper()
			slow.hold(op)
			done := send(method, path, contentType, body, headers)
			select {
			case <-slow.entered:
			case <-time.After(10 * time.Second):
				slow.release()
				t.Fatalf("%s %s: object storage %s was never reached", method, path, op)
			}
			started := time.Now()
			timer := time.AfterFunc(2*time.Second, slow.release)
			defer timer.Stop()
			// The request owns neither the connection nor a transaction while
			// storage is busy, over the first third of the hold.
			for i := 0; i < 4; i++ {
				if acquired := single.Stat().AcquiredConns(); acquired != 0 {
					slow.release()
					t.Fatalf("%s %s: %d pooled connection(s) acquired while object storage is blocked", method, path, acquired)
				}
				if open := openTransactions(); open != 0 {
					slow.release()
					t.Fatalf("%s %s: %d transaction(s) open while object storage is blocked", method, path, open)
				}
				time.Sleep(150 * time.Millisecond)
			}
			// The one connection keeps serving other requests meanwhile.
			other := send("GET", "/projects/k15proj", "", "", nil)
			select {
			case res := <-other:
				if res.err != nil || res.status != 200 {
					slow.release()
					t.Fatalf("concurrent read while storage is blocked: %v status %d: %s", res.err, res.status, res.raw)
				}
			case <-time.After(1500 * time.Millisecond):
				slow.release()
				t.Fatalf("%s %s: a concurrent read waited for the blocked storage call", method, path)
			}
			select {
			case res := <-done:
				if res.err != nil || res.status != wantStatus {
					t.Fatalf("%s %s: %v status %d want %d: %s", method, path, res.err, res.status, wantStatus, res.raw)
				}
				if held := time.Since(started); held < 2*time.Second {
					t.Fatalf("%s %s: storage was held for only %s", method, path, held)
				}
				return res
			case <-time.After(10 * time.Second):
				t.Fatalf("%s %s: no answer after the storage call was released", method, path)
				return outcome{}
			}
		}

		uploaded := []byte("PNG-like bytes uploaded while storage is slow")
		created := hold("put", "POST", "/projects/k15proj/assets", "application/json",
			fmt.Sprintf(`{"name":"Slow upload","defaultAltText":"","mediaType":"image/png","content":"%s"}`, base64.StdEncoding.EncodeToString(uploaded)),
			map[string]string{"Idempotency-Key": "k15-slow-upload-0000001"}, 201)
		var asset struct {
			AssetId string `json:"assetId"`
		}
		if e := json.Unmarshal(created.raw, &asset); e != nil || asset.AssetId == "" {
			t.Fatalf("created asset: %v %s", e, created.raw)
		}
		downloaded := hold("get", "GET", "/assets/"+asset.AssetId+"/versions/1/content", "", "", nil, 200)
		var content struct {
			Content string `json:"content"`
		}
		if e := json.Unmarshal(downloaded.raw, &content); e != nil {
			t.Fatalf("content: %v %s", e, downloaded.raw)
		}
		// The content endpoint answers the contract's base64 envelope.
		raw, e := base64.StdEncoding.DecodeString(content.Content)
		if e != nil || !slices.Equal(raw, uploaded) {
			t.Fatalf("content differs from the upload: %v %s", e, downloaded.raw)
		}
		exported := hold("get", "POST", "/documents/k15mcpdoc/export", "application/json",
			`{"format":"markdown","locale":"en-US","source":"working_copy","revision":null}`, nil, 200)
		// A single-Document Markdown export is delivered as a bundle archive.
		bundle, e := zip.NewReader(bytes.NewReader(exported.raw), int64(len(exported.raw)))
		if e != nil {
			t.Fatalf("export is not a bundle archive: %v (%d bytes)", e, len(exported.raw))
		}
		var document string
		for _, file := range bundle.File {
			if file.Name == "MCP export.md" {
				reader, _ := file.Open()
				data, _ := io.ReadAll(reader)
				_ = reader.Close()
				document = string(data)
			}
		}
		if !strings.Contains(document, "# MCP export") {
			t.Fatalf("export without the Document: %d entries", len(bundle.File))
		}
	})

	t.Run("a_refused_image_object_degrades_the_import_instead_of_failing_it", func(t *testing.T) {
		// Storage that refuses the image is the one failure the import is
		// allowed to survive: the Document is still created and the image is
		// reported, as it was when the write ran inside the transaction.
		imageBytes := mustDecodeImportBase64(t, importTestPNG)
		imageServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(imageBytes)
		}))
		defer imageServer.Close()
		refusing := &k15CountingStore{objects: map[string][]byte{}, rejectPut: func(string) error {
			return errors.New("object storage refused the object")
		}}
		refusingServer := httptest.NewServer(NewRouter(pool,
			core.NewWithStorage(pool, refusing).WithAssetFetchHTTPClient(&http.Client{Timeout: 30 * time.Second})))
		defer refusingServer.Close()

		markdown := "# Degraded\n\n![diagram](" + imageServer.URL + "/diagram.png)\n"
		sum := sha256.Sum256([]byte(markdown))
		var form bytes.Buffer
		writer := multipart.NewWriter(&form)
		part, err := writer.CreateFormFile("file", "degraded.md")
		if err != nil {
			t.Fatal(err)
		}
		if _, err = part.Write([]byte(markdown)); err != nil {
			t.Fatal(err)
		}
		for name, value := range map[string]string{
			"source": "single_file", "locale": "en-US", "audience": "Public", "title": "Degraded",
			"slug": "k15-degraded", "position": "2", "fileName": "degraded.md",
			"sourceSha256": hex.EncodeToString(sum[:]), "importExternalImages": "true",
		} {
			if err = writer.WriteField(name, value); err != nil {
				t.Fatal(err)
			}
		}
		if err = writer.Close(); err != nil {
			t.Fatal(err)
		}
		assets := func() int {
			t.Helper()
			var n int
			if e := pool.QueryRow(ctx, `SELECT count(*) FROM assets WHERE project_id='k15proj'`).Scan(&n); e != nil {
				t.Fatal(e)
			}
			return n
		}
		before := assets()
		commit, _ := http.NewRequest("POST", refusingServer.URL+"/api/v1/spaces/k15sp_tiny/import/commit", &form)
		commit.Header.Set("Content-Type", writer.FormDataContentType())
		commit.Header.Set("Authorization", "Bearer "+tokens["k15adm"])
		commit.Header.Set("Idempotency-Key", "k15-refused-image-0001")
		answer, err := client.Do(commit)
		if err != nil {
			t.Fatal(err)
		}
		raw, _ := io.ReadAll(answer.Body)
		_ = answer.Body.Close()
		var imported struct {
			DocumentId string `json:"documentId"`
			Warnings   []struct {
				Code string `json:"code"`
			} `json:"warnings"`
		}
		if answer.StatusCode != 201 || json.Unmarshal(raw, &imported) != nil || imported.DocumentId == "" {
			t.Fatalf("commit with refused image storage = %d: %s", answer.StatusCode, raw)
		}
		if len(imported.Warnings) != 1 || imported.Warnings[0].Code != "image_unavailable" {
			t.Fatalf("warnings = %+v, want exactly image_unavailable", imported.Warnings)
		}
		// The refused object is neither retried nor left behind as an Asset row.
		if refusing.count("put") != 1 || refusing.count("delete") != 0 || assets() != before {
			t.Fatalf("after a refused image: %d put, %d delete calls, %d Assets (were %d)",
				refusing.count("put"), refusing.count("delete"), assets(), before)
		}
		var created int
		if err = pool.QueryRow(ctx, `SELECT count(*) FROM documents WHERE id=$1 AND space_id='k15sp_tiny'`, imported.DocumentId).Scan(&created); err != nil || created != 1 {
			t.Fatalf("the degraded import did not create its Document: %d %v", created, err)
		}
	})

	t.Run("conditional_reads_answer_a_held_etag_before_the_work", func(t *testing.T) {
		const immutable = "private, max-age=31536000, immutable"
		// fetch returns the raw answer: the byte endpoints are not JSON.
		fetch := func(path, user string, headers map[string]string) (int, http.Header, []byte) {
			t.Helper()
			req, _ := http.NewRequest("GET", srv.URL+"/api/v1"+path, nil)
			if user != "" {
				req.Header.Set("Authorization", "Bearer "+tokens[user])
			}
			for name, value := range headers {
				req.Header.Set(name, value)
			}
			res, e := client.Do(req)
			if e != nil {
				t.Fatal(e)
			}
			defer res.Body.Close()
			raw, _ := io.ReadAll(res.Body)
			return res.StatusCode, res.Header, raw
		}
		// A strong tag is quoted; most reads answer a digest, some a version.
		strong := regexp.MustCompile(`^"[^"\s]+"$`)
		// revalidated holds the whole shape of a conditional answer: the
		// validators and nothing else, whatever the endpoint serves.
		revalidated := func(path string, status int, head http.Header, raw []byte, etag, cacheControl string) {
			t.Helper()
			if status != http.StatusNotModified || len(raw) != 0 || head.Get("ETag") != etag ||
				head.Get("Cache-Control") != cacheControl || head.Get("Content-Type") != "" {
				t.Fatalf("%s: conditional answer = %d %v %q, want 304 with ETag %s and %s",
					path, status, head, raw, etag, cacheControl)
			}
		}

		png := []byte("conditional png bytes")
		svg := []byte("<svg xmlns='http://www.w3.org/2000/svg'/>")
		schema := []byte(`{"shapes":[]}`)
		hexOf := func(body []byte) string { sum := sha256.Sum256(body); return hex.EncodeToString(sum[:]) }
		// The rows carry the committed digests of the three stored objects.
		// Parameterised statements go one at a time; the plain rows may batch.
		exec(`INSERT INTO assets(id,project_id,name,default_alt_text) VALUES ('k15ast_cond','k15proj','Conditional.png','Alt');
INSERT INTO drawings(id,project_id,title,current_version) VALUES ('k15drw_cond','k15proj','Flow',1);
INSERT INTO faqs(id,project_id,metadata_version) VALUES ('k15faq_cond','k15proj','fm');
INSERT INTO faq_variants(faq_id,locale) VALUES ('k15faq_cond','en-US');
INSERT INTO faq_working_copies(faq_id,locale,version,question,audience,answer)
 VALUES ('k15faq_cond','en-US','wc','Why?','Public','{"schema":"kdoc","version":1,"type":"document","content":[]}');`)
		exec(`INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES ('k15ast_cond',1,'k15/cond.png','image/png',$1,$2)`,
			len(png), hexOf(png))
		exec(`INSERT INTO drawing_revisions(drawing_id,version,project_id,schema_object_key,schema_sha256,schema_byte_size,svg_object_key,svg_sha256,svg_byte_size,width_px,height_px)
 VALUES ('k15drw_cond',1,'k15proj','k15/cond.json',$1,$2,'k15/cond.svg',$3,$4,320,180)`,
			hexOf(schema), len(schema), hexOf(svg), len(svg))
		store.mu.Lock()
		store.objects["k15/cond.png"], store.objects["k15/cond.svg"], store.objects["k15/cond.json"] = png, svg, schema
		store.mu.Unlock()

		created := do("POST", "/projects/k15proj/sites", "k15adm", map[string]string{"Idempotency-Key": "k15-conditional-site-01"},
			`{"name":"Conditional","template":"help-center","ownerUserId":"k15adm"}`)
		if created.status != 201 {
			t.Fatalf("site for the site reads = %d: %v", created.status, created.body)
		}
		site := "/sites/" + idOrEmpty(created.body["siteId"])
		if site == "/sites/" {
			t.Fatalf("created site = %v", created.body)
		}
		// One representative of every family of JSON reads that revalidate.
		reads := []string{
			"/projects/k15proj", "/spaces/k15sp_big", "/documents/t15t01", "/documents/t15t01/draft?locale=en-US",
			"/documents/t15t01/editorial?locale=en-US", "/documents/t15t01/governance", "/projects/k15proj/permissions?action=read",
			"/assets/k15ast_cond", "/faqs/k15faq_cond", "/faqs/k15faq_cond/draft?locale=en-US", "/faqs/k15faq_cond/editorial?locale=en-US",
			"/faqs/k15faq_cond/categories", "/projects/k15proj/site-pins",
			site, site + "/sources", site + "/audience-risk", site + "/navigation", site + "/theme",
			site + "/distribution-settings", site + "/ai/settings",
			"/organizations/k15org/ai/settings", "/projects/k15proj/ai/settings",
			"/organizations/k15org/notification-smtp-settings",
		}
		held := map[string]string{}
		for _, path := range reads {
			status, head, raw := fetch(path, "k15adm", nil)
			etag := head.Get("ETag")
			if status != 200 || len(raw) == 0 || !strong.MatchString(etag) || head.Get("Cache-Control") != "no-store" {
				t.Fatalf("GET %s = %d, ETag %q, Cache-Control %q: %.200s", path, status, etag, head.Get("Cache-Control"), raw)
			}
			held[path] = etag
			status, head, raw = fetch(path, "k15adm", map[string]string{"If-None-Match": etag})
			revalidated(path, status, head, raw, etag, "no-store")
			// Only the one strong tag is honoured: a list, a weak tag, the
			// wildcard and another tag all get the full representation again.
			for name, header := range map[string]string{
				"a list": etag + `, "unknown"`, "a weak tag": "W/" + etag, "the wildcard": "*",
				"another tag": `"` + strings.Repeat("0", 64) + `"`,
			} {
				status, head, raw = fetch(path, "k15adm", map[string]string{"If-None-Match": header})
				if status != 200 || len(raw) == 0 || head.Get("ETag") != etag {
					t.Fatalf("GET %s with %s = %d, ETag %q, want the representation", path, name, status, head.Get("ETag"))
				}
			}
		}
		// A change replaces the tag, so a held one is never answered for
		// content the caller has not seen.
		project := "/projects/k15proj"
		renamed := do("PATCH", project, "k15adm", map[string]string{"If-Match": held[project]}, `{"name":"T015 Renamed"}`)
		if renamed.status != 200 {
			t.Fatalf("rename = %d: %v", renamed.status, renamed.body)
		}
		status, head, raw := fetch(project, "k15adm", map[string]string{"If-None-Match": held[project]})
		if status != 200 || len(raw) == 0 || head.Get("ETag") == held[project] {
			t.Fatalf("GET %s with the tag held before a change = %d, ETag %q", project, status, head.Get("ETag"))
		}

		// Authorization runs first: nobody is told that a resource they may
		// not read exists, whatever tag they hold.
		document := "/documents/t15t02"
		status, head, _ = fetch(document, "k15granted", nil)
		if status != 200 {
			t.Fatalf("GET %s as the granted viewer = %d", document, status)
		}
		granted := head.Get("ETag")
		status, head, raw = fetch(document, "k15granted", map[string]string{"If-None-Match": granted})
		revalidated(document, status, head, raw, granted, "no-store")
		for user, want := range map[string]int{"": 401, "k15out": 404, "k15view": 404} {
			for _, tag := range []string{granted, `*`} {
				if status, _, _ = fetch(document, user, map[string]string{"If-None-Match": tag}); status != want {
					t.Fatalf("GET %s as %q with If-None-Match %s = %d, want %d", document, user, tag, status, want)
				}
			}
		}
		if _, err = pool.Exec(ctx, `DELETE FROM document_role_grants WHERE document_id='t15t02' AND user_id='k15granted'`); err != nil {
			t.Fatal(err)
		}
		if status, _, _ = fetch(document, "k15granted", map[string]string{"If-None-Match": granted}); status != 404 {
			t.Fatalf("GET %s after the grant was revoked = %d, want 404 rather than 304", document, status)
		}

		// Content-addressed bytes are answered from the committed digest alone.
		schemaSum := sha256.Sum256([]byte(hexOf(schema) + "\x00" + "Flow"))
		bytesReads := []struct {
			path, etag, cacheControl string
			raw                      []byte
		}{
			{"/assets/k15ast_cond/versions/1/content", `"` + hexOf(png) + `"`, immutable, nil},
			{"/projects/k15proj/drawings/k15drw_cond/revisions/1/svg", `"` + hexOf(svg) + `"`, immutable, svg},
			{"/projects/k15proj/drawings/k15drw_cond/revisions/1/schema", `"` + hex.EncodeToString(schemaSum[:]) + `"`, "no-store", nil},
		}
		for _, read := range bytesReads {
			gets := store.count("get")
			status, head, raw := fetch(read.path, "k15adm", nil)
			if status != 200 || head.Get("ETag") != read.etag || head.Get("Cache-Control") != read.cacheControl || store.count("get") != gets+1 {
				t.Fatalf("GET %s = %d, ETag %q, Cache-Control %q, %d storage reads: %.200s",
					read.path, status, head.Get("ETag"), head.Get("Cache-Control"), store.count("get")-gets, raw)
			}
			if read.raw != nil && !slices.Equal(raw, read.raw) {
				t.Fatalf("GET %s: body %q", read.path, raw)
			}
			// A caller holding the bytes is answered without reading storage.
			status, head, raw = fetch(read.path, "k15adm", map[string]string{"If-None-Match": read.etag})
			revalidated(read.path, status, head, raw, read.etag, read.cacheControl)
			if store.count("get") != gets+1 {
				t.Fatalf("GET %s revalidated read object storage", read.path)
			}
			status, _, _ = fetch(read.path, "k15out", map[string]string{"If-None-Match": read.etag})
			if status != 404 {
				t.Fatalf("GET %s as a non-member with its tag = %d, want 404", read.path, status)
			}
		}
		// The preview answer is a JSON document whose state can change while
		// its bytes do not: it is only revalidated, never cached.
		preview := "/assets/k15ast_cond/versions/1/previews/thumbnail"
		status, head, raw = fetch(preview, "k15adm", nil)
		etag := head.Get("ETag")
		if status != 200 || !strong.MatchString(etag) || head.Get("Cache-Control") != "no-store" ||
			!strings.Contains(string(raw), `"previewState":"pending"`) {
			t.Fatalf("GET %s = %d, ETag %q, Cache-Control %q: %s", preview, status, etag, head.Get("Cache-Control"), raw)
		}
		status, head, raw = fetch(preview, "k15adm", map[string]string{"If-None-Match": etag})
		revalidated(preview, status, head, raw, etag, "no-store")
		// No resource, no validator: an absent version and an unconfigured
		// provider are 404 whatever the tag.
		for _, absent := range []string{"/assets/k15ast_cond/versions/2/content", "/organizations/k15org/identity-provider"} {
			if status, _, _ = fetch(absent, "k15adm", map[string]string{"If-None-Match": "*"}); status != 404 {
				t.Fatalf("GET %s with If-None-Match = %d, want 404", absent, status)
			}
		}
	})
}

func ptr(v string) *string { return &v }

func stringOrZero(v any) string {
	switch typed := v.(type) {
	case string:
		return typed
	case *string:
		if typed == nil {
			return ""
		}
		return *typed
	}
	return ""
}

// k15CountingStore is an in-memory ObjectStore for the P8-T015 suite. Every
// call is counted per operation; a call of the held operation first signals
// entered, then waits until the hold is released, so a test can keep an S3
// operation open and inspect the pool meanwhile.
type k15CountingStore struct {
	mu        sync.Mutex
	objects   map[string][]byte
	calls     map[string]int
	blockOp   string
	block     chan struct{}
	entered   chan struct{}
	onDelete  func(key string)
	rejectPut func(key string) error
}

// hold keeps the next `op` call open until release; entered receives once
// that call has started.
func (s *k15CountingStore) hold(op string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.blockOp = op
	s.block = make(chan struct{})
	s.entered = make(chan struct{}, 1)
}

// release ends a hold; later calls of the same operation run through.
func (s *k15CountingStore) release() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.block != nil {
		close(s.block)
	}
	s.block = nil
}

func (s *k15CountingStore) gate(op string) {
	s.mu.Lock()
	if s.calls == nil {
		s.calls = map[string]int{}
	}
	s.calls[op]++
	block, entered := s.block, s.entered
	if op != s.blockOp {
		block = nil
	}
	s.mu.Unlock()
	if block != nil {
		if entered != nil {
			select {
			case entered <- struct{}{}:
			default:
			}
		}
		<-block
	}
}

func (s *k15CountingStore) count(op string) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.calls[op]
}

func (s *k15CountingStore) Key(relative string) string { return "k15/" + relative }
func (s *k15CountingStore) Put(ctx context.Context, key string, body []byte, mediaType string) error {
	s.gate("put")
	s.mu.Lock()
	reject := s.rejectPut
	s.mu.Unlock()
	if reject != nil {
		if err := reject(key); err != nil {
			return err
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.objects[key] = append([]byte(nil), body...)
	return nil
}
func (s *k15CountingStore) Get(ctx context.Context, key string) ([]byte, error) {
	s.gate("get")
	s.mu.Lock()
	defer s.mu.Unlock()
	body, ok := s.objects[key]
	if !ok {
		return nil, errors.New("object missing: " + key)
	}
	return append([]byte(nil), body...), nil
}
func (s *k15CountingStore) GetLimited(ctx context.Context, key string, limit int) ([]byte, error) {
	body, err := s.Get(ctx, key)
	if err != nil {
		return nil, err
	}
	if len(body) > limit {
		return nil, errors.New("object exceeds limit")
	}
	return body, nil
}
func (s *k15CountingStore) Delete(ctx context.Context, key string) error {
	s.gate("delete")
	if s.onDelete != nil {
		s.onDelete(key)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.objects, key)
	return nil
}

func idOrEmpty(v any) string {
	switch typed := v.(type) {
	case string:
		return typed
	case map[string]any:
		return idOrEmpty(typed["value"])
	}
	return ""
}

func strOrEmpty(v any) string {
	switch typed := v.(type) {
	case string:
		return typed
	case map[string]any:
		return strOrEmpty(typed["value"])
	}
	return ""
}

func firstWord(statement string) string {
	statement = strings.TrimSpace(statement)
	if i := strings.IndexAny(statement, " \n\t("); i > 0 {
		return statement[:i]
	}
	return statement
}
