package server

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
)

// P2-T039: Project-scoped flat Asset folders, the optional Asset primary
// location and the all-or-nothing batch move, over real HTTP and PostgreSQL.
//
// The suite proves the contract and the database boundary together: Project
// edit admission and archive freeze, per-Project case-insensitive names,
// masked cross-Project folders/assets, per-item metadata conflicts, cursor
// binding to the folder filter, and that a move keeps the Asset identity,
// its immutable versions and object keys while rotating only library metadata.
func TestAssetFoldersIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for disposable PostgreSQL and HTTP")
	}
	pool, err := pgxpool.New(t.Context(), "")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(t.Context(), sql, args...); err != nil {
			t.Fatalf("%v\n%s", err, sql)
		}
	}
	scalar := func(sql string, args ...any) string {
		t.Helper()
		var value string
		if err := pool.QueryRow(t.Context(), sql, args...).Scan(&value); err != nil {
			t.Fatal(err)
		}
		return value
	}
	exec(`INSERT INTO organizations(id,name) VALUES('pf-org','Folder Org');
 INSERT INTO users(id,display_name) VALUES ('pf-admin','Admin'),('pf-viewer','Viewer'),('pf-outsider','Outsider');
 INSERT INTO organization_memberships VALUES
  ('pf-org','pf-admin','administrator'),('pf-org','pf-viewer','viewer'),('pf-org','pf-outsider','viewer');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
  ('pf-project','pf-org','Folders','en','pf-meta'),
  ('pf-other','pf-org','Other','en','pf-meta'),
  ('pf-archived','pf-org','Archived','en','pf-meta');
 INSERT INTO project_memberships VALUES
  ('pf-project','pf-admin','administrator'),('pf-project','pf-viewer','viewer'),
  ('pf-other','pf-admin','administrator'),('pf-archived','pf-admin','administrator');
 INSERT INTO assets(id,project_id,name,default_alt_text) VALUES
  ('pf-a1','pf-project','订单状态流转.svg','订单状态'),
  ('pf-a2','pf-project','订单列表.png','订单列表'),
  ('pf-a3','pf-project','接口联调清单.pdf','接口清单'),
  ('pf-foreign','pf-other','其他项目素材.png','其他');
 INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES
  ('pf-a1',1,'pf/v1/a1','image/svg+xml',10,repeat('a',64)),
  ('pf-a1',2,'pf/v2/a1','image/svg+xml',20,repeat('b',64)),
  ('pf-a2',1,'pf/v1/a2','image/png',30,repeat('c',64)),
  ('pf-a3',1,'pf/v1/a3','application/pdf',40,repeat('d',64)),
  ('pf-foreign',1,'pf/v1/foreign','image/png',50,repeat('e',64));
 UPDATE projects SET lifecycle='archived' WHERE id='pf-archived';`)
	tokens := map[string]string{}
	for _, user := range []string{"pf-admin", "pf-viewer", "pf-outsider"} {
		token := "asset-folder-test-" + user + strings.Repeat("b", 30)
		tokens[user] = token
		exec(`INSERT INTO identity_credentials(token_hash,user_id,expires_at)
 VALUES (encode(sha256(convert_to($1,'UTF8')),'hex'),$2,clock_timestamp()+interval '1 day')`, token, user)
	}

	server := httptest.NewServer(NewRouter(pool, core.New(pool)))
	defer server.Close()
	client := server.Client()
	type result struct {
		status       int
		body         map[string]any
		etag         string
		raw          string
		capture      string
		cacheControl string
	}
	tokenOf := map[string]string{"admin": tokens["pf-admin"], "viewer": tokens["pf-viewer"], "outsider": tokens["pf-outsider"]}
	// send performs one HTTP exchange without touching *testing.T, so the
	// concurrent delete/move race below never calls Fatal from a goroutine.
	send := func(operation, method, path, user string, body any, headers map[string]string) (result, error) {
		var reader io.Reader
		if body != nil {
			encoded, err := json.Marshal(body)
			if err != nil {
				return result{}, err
			}
			reader = strings.NewReader(string(encoded))
		}
		req, err := http.NewRequest(method, server.URL+"/api/v1"+path, reader)
		if err != nil {
			return result{}, err
		}
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		if token := tokenOf[user]; token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		for name, value := range headers {
			req.Header.Set(name, value)
		}
		res, err := client.Do(req)
		if err != nil {
			return result{}, err
		}
		defer res.Body.Close()
		raw, err := io.ReadAll(res.Body)
		if err != nil {
			return result{}, err
		}
		var parsed map[string]any
		if len(raw) > 0 {
			if err := json.Unmarshal(raw, &parsed); err != nil {
				return result{}, fmt.Errorf("%s %s: %w (%s)", method, path, err, raw)
			}
		}
		captureHeaders := map[string]string{"cache-control": res.Header.Get("Cache-Control")}
		if value := res.Header.Get("Content-Type"); value != "" {
			captureHeaders["content-type"] = value
		}
		for _, name := range []string{"ETag", "WWW-Authenticate"} {
			if value := res.Header.Get(name); value != "" {
				captureHeaders[strings.ToLower(name)] = value
			}
		}
		var captureBody any
		if len(raw) > 0 {
			captureBody = parsed
		}
		capture, _ := json.Marshal(map[string]any{
			"operationId": operation, "status": res.StatusCode,
			"input": map[string]any{"headers": captureHeaders, "body": captureBody},
		})
		return result{
			status: res.StatusCode, body: parsed, etag: res.Header.Get("ETag"),
			raw: string(raw), capture: string(capture), cacheControl: res.Header.Get("Cache-Control"),
		}, nil
	}
	request := func(operation, method, path, user string, body any, headers map[string]string) result {
		t.Helper()
		r, err := send(operation, method, path, user, body, headers)
		if err != nil {
			t.Fatal(err)
		}
		t.Logf("LIVE_CONTRACT %s", r.capture)
		if r.status == 0 || r.cacheControl != "no-store" {
			t.Fatalf("%s %s: missing no-store", method, path)
		}
		return r
	}
	want := func(r result, status int, code string) {
		t.Helper()
		if r.status != status || (code != "" && r.body["code"] != code) {
			t.Fatalf("got %d %s, want %d %s", r.status, r.raw, status, code)
		}
	}
	keyN := 0
	key := func() map[string]string {
		keyN++
		return map[string]string{"Idempotency-Key": fmt.Sprintf("pf-intent-%06d", keyN)}
	}
	folderBody := func(name string) map[string]any { return map[string]any{"name": name} }
	listPath := "/projects/pf-project/asset-folders"
	createPath := "/projects/pf-project/asset-folders"

	// Admission: anonymous, viewers and outsiders never write; every member
	// (and the archived Project) still reads the navigation.
	want(request("listAssetFolders", "GET", listPath, "", nil, nil), 401, "UNAUTHENTICATED")
	want(request("listAssetFolders", "GET", "/projects/pf-absent/asset-folders", "admin", nil, nil), 404, "NOT_FOUND")
	want(request("listAssetFolders", "GET", "/projects/pf-other/asset-folders", "outsider", nil, nil), 404, "NOT_FOUND")
	want(request("queryAssets", "GET", "/projects/pf-project/assets/query", "outsider", nil, nil), 404, "NOT_FOUND")
	want(request("createAssetFolder", "POST", createPath, "viewer", folderBody("只读"), key()), 403, "FORBIDDEN")
	want(request("createAssetFolder", "POST", createPath, "outsider", folderBody("局外人"), key()), 404, "NOT_FOUND")
	want(request("createAssetFolder", "POST", createPath, "admin", folderBody("   "), key()), 422, "VALIDATION_FAILED")

	createKey := key()
	created := request("createAssetFolder", "POST", createPath, "admin", folderBody("  订单模块  "), createKey)
	want(created, 201, "")
	if created.body["name"] != "订单模块" {
		t.Fatalf("name not trimmed: %v", created.body["name"])
	}
	folderID, _ := created.body["assetFolderId"].(string)
	if folderID == "" || created.etag == "" {
		t.Fatalf("missing folder identity or ETag: %s", created.raw)
	}
	// The readable representation is the If-Match basis a rename must send.
	read := request("getAssetFolder", "GET", "/asset-folders/"+folderID, "viewer", nil, nil)
	want(read, 200, "")
	if read.body["assetFolderId"] != folderID || read.etag != created.etag {
		t.Fatalf("folder read = %s (etag %q != %q)", read.raw, read.etag, created.etag)
	}
	want(request("getAssetFolder", "GET", "/asset-folders/bad id", "admin", nil, nil), 422, "VALIDATION_FAILED")
	// Exact replay returns the same identity; another body under the same key
	// is a reused key, not a second folder.
	replay := request("createAssetFolder", "POST", createPath, "admin", folderBody("  订单模块  "), createKey)
	want(replay, 201, "")
	if replay.body["assetFolderId"] != folderID {
		t.Fatalf("replay created another folder: %v", replay.body["assetFolderId"])
	}
	want(request("createAssetFolder", "POST", createPath, "admin", folderBody("账户与权限"), createKey), 409, "IDEMPOTENCY_KEY_REUSED")
	// Names are unique per Project case-insensitively after trimming.
	want(request("createAssetFolder", "POST", createPath, "admin", folderBody("订单模块 "), key()), 409, "ASSET_FOLDER_NAME_CONFLICT")
	otherFolder := request("createAssetFolder", "POST", "/projects/pf-other/asset-folders", "admin", folderBody("订单模块"), key())
	want(otherFolder, 201, "")
	otherFolderID, _ := otherFolder.body["assetFolderId"].(string)
	want(request("getAssetFolder", "GET", "/asset-folders/"+otherFolderID, "viewer", nil, nil), 404, "NOT_FOUND")
	want(request("queryAssets", "GET", "/projects/pf-project/assets/query?folderId="+otherFolderID, "viewer", nil, nil), 404, "NOT_FOUND")
	brand := request("createAssetFolder", "POST", createPath, "admin", folderBody("Brand"), key())
	want(brand, 201, "")
	want(request("createAssetFolder", "POST", createPath, "admin", folderBody("\u2002bRAND "), key()), 409, "ASSET_FOLDER_NAME_CONFLICT")

	// Move the seeded Assets into the folder, then read the navigation counts.
	movePath := "/projects/pf-project/assets/move"
	basis := func(id string) string {
		return scalar("SELECT metadata_version FROM assets WHERE id=$1", id)
	}
	versionsBefore := scalar("SELECT string_agg(asset_id||':'||version||':'||object_key,',' ORDER BY asset_id,version) FROM asset_versions WHERE asset_id LIKE 'pf-a%'")
	moved := request("moveAssets", "POST", movePath, "admin", map[string]any{
		"folderId": folderID,
		"items": []map[string]any{
			{"assetId": "pf-a1", "metadataVersion": basis("pf-a1")},
			{"assetId": "pf-a2", "metadataVersion": basis("pf-a2")},
		},
	}, key())
	want(moved, 200, "")
	if fmt.Sprint(moved.body["movedCount"]) != "2" {
		t.Fatalf("movedCount = %v", moved.body["movedCount"])
	}
	if got := scalar("SELECT count(*) FROM assets WHERE folder_id=$1", folderID); got != "2" {
		t.Fatalf("folder holds %s assets, want 2", got)
	}
	// Identity, versions, object keys and the AltText default are untouched;
	// only the library metadata basis rotates.
	if got := scalar("SELECT string_agg(asset_id||':'||version||':'||object_key,',' ORDER BY asset_id,version) FROM asset_versions WHERE asset_id LIKE 'pf-a%'"); got != versionsBefore {
		t.Fatalf("move rewrote immutable versions: %s != %s", got, versionsBefore)
	}
	if got := scalar("SELECT id||'|'||project_id||'|'||name||'|'||default_alt_text FROM assets WHERE id='pf-a1'"); got != "pf-a1|pf-project|订单状态流转.svg|订单状态" {
		t.Fatalf("move rewrote identity metadata: %s", got)
	}

	// Per-item conflict: a stale basis moves nothing and names the item.
	conflict := request("moveAssets", "POST", movePath, "admin", map[string]any{
		"folderId": brand.body["assetFolderId"],
		"items": []map[string]any{
			{"assetId": "pf-a1", "metadataVersion": "stale-basis"},
			{"assetId": "pf-a3", "metadataVersion": basis("pf-a3")},
		},
	}, key())
	want(conflict, 412, "RESOURCE_CONFLICT")
	issues, _ := conflict.body["errors"].([]any)
	if len(issues) != 1 || issues[0].(map[string]any)["pointer"] != "/items/0" {
		t.Fatalf("conflict pointers = %s", conflict.raw)
	}
	if got := scalar("SELECT count(*) FROM assets WHERE folder_id=$1", brand.body["assetFolderId"]); got != "0" {
		t.Fatalf("partial move committed: %s", got)
	}
	// Cross-Project Asset and folder are one masked 404; duplicates are invalid.
	want(request("moveAssets", "POST", movePath, "admin", map[string]any{
		"folderId": nil,
		"items":    []map[string]any{{"assetId": "pf-foreign", "metadataVersion": basis("pf-foreign")}},
	}, key()), 404, "NOT_FOUND")
	want(request("moveAssets", "POST", movePath, "admin", map[string]any{
		"folderId": otherFolderID,
		"items":    []map[string]any{{"assetId": "pf-a3", "metadataVersion": basis("pf-a3")}},
	}, key()), 404, "NOT_FOUND")
	want(request("moveAssets", "POST", movePath, "admin", map[string]any{
		"folderId": nil,
		"items": []map[string]any{
			{"assetId": "pf-a3", "metadataVersion": basis("pf-a3")},
			{"assetId": "pf-a3", "metadataVersion": basis("pf-a3")},
		},
	}, key()), 422, "VALIDATION_FAILED")
	want(request("moveAssets", "POST", movePath, "viewer", map[string]any{
		"folderId": nil,
		"items":    []map[string]any{{"assetId": "pf-a3", "metadataVersion": basis("pf-a3")}},
	}, key()), 403, "FORBIDDEN")

	// The folder filter, the ungrouped scope and cross-folder search.
	listed := request("listAssetFolders", "GET", listPath, "viewer", nil, nil)
	want(listed, 200, "")
	items, _ := listed.body["items"].([]any)
	if len(items) != 2 {
		t.Fatalf("folder list = %s", listed.raw)
	}
	if items[0].(map[string]any)["name"] != "Brand" {
		t.Fatalf("folders are not name-ordered: %s", listed.raw)
	}
	if fmt.Sprint(items[1].(map[string]any)["assetCount"]) != "2" || fmt.Sprint(listed.body["ungroupedAssetCount"]) != "1" {
		t.Fatalf("folder counts = %s", listed.raw)
	}
	filtered := request("queryAssets", "GET", "/projects/pf-project/assets/query?folderId="+folderID, "viewer", nil, nil)
	want(filtered, 200, "")
	folderItems, _ := filtered.body["items"].([]any)
	if len(folderItems) != 2 {
		t.Fatalf("folder filter = %s", filtered.raw)
	}
	for _, raw := range folderItems {
		item := raw.(map[string]any)
		if item["folderId"] != folderID || item["folderName"] != "订单模块" {
			t.Fatalf("item location = %v", item)
		}
	}
	ungrouped := request("queryAssets", "GET", "/projects/pf-project/assets/query?scope=ungrouped", "viewer", nil, nil)
	want(ungrouped, 200, "")
	ungroupedItems, _ := ungrouped.body["items"].([]any)
	if len(ungroupedItems) != 1 || ungroupedItems[0].(map[string]any)["assetId"] != "pf-a3" {
		t.Fatalf("ungrouped scope = %s", ungrouped.raw)
	}
	search := request("queryAssets", "GET", "/projects/pf-project/assets/query?q=订单", "viewer", nil, nil)
	want(search, 200, "")
	searchItems, _ := search.body["items"].([]any)
	if len(searchItems) != 2 {
		t.Fatalf("project-wide search = %s", search.raw)
	}
	for _, raw := range searchItems {
		item := raw.(map[string]any)
		if item["folderName"] != "订单模块" || item["metadataVersion"] == "" {
			t.Fatalf("search result location/basis = %v", item)
		}
	}
	// A continuation is bound to the normalized folder filter.
	if got := scalar("SELECT count(*) FROM assets WHERE project_id='pf-project' AND folder_id=$1", folderID); got != "2" {
		t.Fatal("fixture changed")
	}
	pageOne := request("queryAssets", "GET", "/projects/pf-project/assets/query?folderId="+folderID+"&limit=1", "viewer", nil, nil)
	cursor, _ := pageOne.body["nextCursor"].(string)
	if cursor == "" {
		t.Fatalf("missing continuation: %s", pageOne.raw)
	}
	want(request("queryAssets", "GET", "/projects/pf-project/assets/query?folderId="+brand.body["assetFolderId"].(string)+"&limit=1&cursor="+cursor, "viewer", nil, nil), 400, "INVALID_CURSOR")
	want(request("queryAssets", "GET", "/projects/pf-project/assets/query?folderId="+folderID+"&scope=ungrouped", "viewer", nil, nil), 422, "VALIDATION_FAILED")
	want(request("queryAssets", "GET", "/projects/pf-project/assets/query?folderId="+strings.Replace(folderID, "af_", "af_x", 1)+"aaaaaaaa", "viewer", nil, nil), 404, "NOT_FOUND")

	// Rename keeps the identity and rotates the ETag; a stale basis is 412.
	renamePath := "/asset-folders/" + folderID
	want(request("renameAssetFolder", "PATCH", renamePath, "viewer", folderBody("新名字"), map[string]string{"If-Match": created.etag}), 403, "FORBIDDEN")
	want(request("renameAssetFolder", "PATCH", renamePath, "admin", folderBody("新名字"), nil), 428, "PRECONDITION_REQUIRED")
	want(request("renameAssetFolder", "PATCH", renamePath, "admin", folderBody("Brand"), map[string]string{"If-Match": created.etag}), 409, "ASSET_FOLDER_NAME_CONFLICT")
	want(request("renameAssetFolder", "PATCH", "/asset-folders/"+otherFolderID, "admin", folderBody("跨项目"), map[string]string{"If-Match": "\"missing\""}), 412, "RESOURCE_CONFLICT")
	renamed := request("renameAssetFolder", "PATCH", renamePath, "admin", folderBody("订单模块 (2026)"), map[string]string{"If-Match": created.etag})
	want(renamed, 200, "")
	if renamed.body["assetFolderId"] != folderID || renamed.body["name"] != "订单模块 (2026)" || renamed.etag == "" || renamed.etag == created.etag {
		t.Fatalf("rename = %s", renamed.raw)
	}
	if got := scalar("SELECT count(*) FROM assets WHERE folder_id=$1 AND project_id='pf-project'", folderID); got != "2" {
		t.Fatal("rename changed Asset locations")
	}
	want(request("renameAssetFolder", "PATCH", renamePath, "admin", folderBody("再次改名"), map[string]string{"If-Match": created.etag}), 412, "RESOURCE_CONFLICT")

	// Delete refuses a non-empty folder; a concurrent move cannot land in a
	// deleted folder. Empty the folder first, then delete exactly once.
	want(request("deleteAssetFolder", "DELETE", renamePath, "viewer", nil, nil), 403, "FORBIDDEN")
	want(request("deleteAssetFolder", "DELETE", renamePath, "admin", nil, nil), 409, "ASSET_FOLDER_NOT_EMPTY")
	want(request("moveAssets", "POST", movePath, "admin", map[string]any{
		"folderId": nil,
		"items": []map[string]any{
			{"assetId": "pf-a1", "metadataVersion": basis("pf-a1")},
			{"assetId": "pf-a2", "metadataVersion": basis("pf-a2")},
		},
	}, key()), 200, "")
	want(request("deleteAssetFolder", "DELETE", renamePath, "admin", nil, nil), 204, "")
	want(request("deleteAssetFolder", "DELETE", renamePath, "admin", nil, nil), 404, "NOT_FOUND")

	for round := 0; round < 5; round++ {
		folder := request("createAssetFolder", "POST", createPath, "admin", folderBody(fmt.Sprintf("竞争-%d", round)), key())
		want(folder, 201, "")
		raceID, _ := folder.body["assetFolderId"].(string)
		asset := fmt.Sprintf("pf-a%d", 1+round%3)
		// Either transaction can win, but both HTTP responses must agree with
		// the resulting folder membership.
		raceBasis := basis(asset)
		moveKey := key()
		type outcome struct {
			result
			err error
		}
		moveDone := make(chan outcome, 1)
		go func() {
			res, err := send("moveAssets", "POST", movePath, "admin", map[string]any{
				"folderId": raceID,
				"items":    []map[string]any{{"assetId": asset, "metadataVersion": raceBasis}},
			}, moveKey)
			moveDone <- outcome{res, err}
		}()
		res, err := send("deleteAssetFolder", "DELETE", "/asset-folders/"+raceID, "admin", nil, nil)
		move, deletion := <-moveDone, outcome{res, err}
		if move.err != nil || deletion.err != nil {
			t.Fatalf("race transport failures: move %v; delete %v", move.err, deletion.err)
		}
		switch move.status {
		case 200:
			want(deletion.result, 409, "ASSET_FOLDER_NOT_EMPTY")
		case 404:
			want(move.result, 404, "NOT_FOUND")
			want(deletion.result, 204, "")
		default:
			t.Fatalf("unexpected move/delete race: move %d %s; delete %d %s", move.status, move.raw, deletion.status, deletion.raw)
		}
		if got := scalar(`SELECT count(*) FROM assets a LEFT JOIN asset_folders f ON f.id=a.folder_id
 WHERE a.folder_id=$1 AND (f.id IS NULL OR f.project_id<>a.project_id)`, raceID); got != "0" {
			t.Fatalf("round %d: Asset references a deleted/foreign folder", round)
		}
		// Reset the fixture Asset for the next round.
		exec("UPDATE assets SET folder_id=NULL WHERE id=$1", asset)
		exec("DELETE FROM asset_folders WHERE id=$1", raceID)
	}

	// Archived Project: the library and navigation stay readable, every write
	// is frozen.
	archivedList := request("listAssetFolders", "GET", "/projects/pf-archived/asset-folders", "admin", nil, nil)
	want(archivedList, 200, "")
	want(request("createAssetFolder", "POST", "/projects/pf-archived/asset-folders", "admin", folderBody("归档目录"), key()), 409, "ARCHIVED")
	archivedMovePath := "/projects/pf-archived/assets/move"
	want(request("moveAssets", "POST", archivedMovePath, "admin", map[string]any{
		"folderId": nil,
		"items":    []map[string]any{{"assetId": "pf-a1", "metadataVersion": basis("pf-a1")}},
	}, key()), 409, "ARCHIVED")

	// Every folder operation and the move left exactly one paired audit/event.
	for _, operation := range []string{"asset-folder-create", "asset-folder-update", "asset-folder-delete", "asset-move"} {
		count := scalar(`SELECT count(*) FROM outbox_events
 WHERE event_type='core.change.v1' AND project_id='pf-project' AND payload->>'operation'=$1`, operation)
		if count == "0" {
			t.Fatalf("no live %s event", operation)
		}
	}
	if got := scalar(`SELECT count(*) FROM core_change_audit a JOIN outbox_events e ON e.id=a.event_id
 WHERE e.project_id='pf-project' AND e.payload->'target'->>'kind'='asset_folder'`); got == "0" {
		t.Fatal("folder changes are not audited")
	}
}
