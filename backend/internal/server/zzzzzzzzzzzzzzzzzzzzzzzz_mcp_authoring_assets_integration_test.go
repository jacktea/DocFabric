package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/storage"
)

func encodeTestPNG(t *testing.T, c color.RGBA) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 4, 4))
	for y := 0; y < 4; y++ {
		for x := 0; x < 4; x++ {
			img.Set(x, y, c)
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func encodeTestJPEG(t *testing.T, c color.RGBA) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 4, 4))
	for y := 0; y < 4; y++ {
		for x := 0; x < 4; x++ {
			img.Set(x, y, c)
		}
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, nil); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestAdminMCPAuthoringAndAssetsIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run with DOCFABRIC_CORE_INTEGRATION=1 for disposable PostgreSQL, RustFS, and HTTP")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()

	storeCfg, err := storage.LoadConfig(os.LookupEnv)
	if err != nil {
		t.Fatalf("object storage environment: %v", err)
	}
	store := storage.New(storeCfg)
	if err := store.EnsureBucket(ctx); err != nil {
		t.Fatalf("object storage bucket: %v", err)
	}

	exec := func(sql string, args ...any) {
		t.Helper()
		if _, e := pool.Exec(ctx, sql, args...); e != nil {
			t.Fatal(e)
		}
	}
	count := func(sql string, args ...any) int {
		t.Helper()
		var n int
		if e := pool.QueryRow(ctx, sql, args...).Scan(&n); e != nil {
			t.Fatal(e)
		}
		return n
	}
	hashOf := func(raw []byte) string {
		sum := sha256.Sum256(raw)
		return hex.EncodeToString(sum[:])
	}

	pngBytes := encodeTestPNG(t, color.RGBA{R: 20, G: 120, B: 220, A: 255})
	pngSha := hashOf(pngBytes)
	jpegBytes := encodeTestJPEG(t, color.RGBA{R: 220, G: 80, B: 40, A: 255})
	jpegSha := hashOf(jpegBytes)
	svgBytes := []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#0f0"/></svg>`)

	imgServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/hero.jpg":
			w.Header().Set("Content-Type", "image/jpeg")
			_, _ = w.Write(jpegBytes)
		case "/diagram.svg":
			w.Header().Set("Content-Type", "image/svg+xml")
			_, _ = w.Write(svgBytes)
		default:
			http.NotFound(w, r)
		}
	}))
	defer imgServer.Close()

	orgAdminBootstrapToken := "mcpaa_boot_" + strings.Repeat("a", 32)
	orgAdminScopedToken := "mcpaa_org1_adm_" + strings.Repeat("b", 32)
	orgEditorToken := "mcpaa_org1_ed_" + strings.Repeat("c", 32)
	orgViewerToken := "mcpaa_org1_vw_" + strings.Repeat("d", 32)
	org2AdminToken := "mcpaa_org2_adm_" + strings.Repeat("e", 32)

	exec(`
		INSERT INTO organizations(id, name, description) VALUES
			('mcpaa_org1', 'Authoring Org 1', 'Primary Org'),
			('mcpaa_org2', 'Authoring Org 2', 'Foreign Org');
		INSERT INTO users(id, display_name, status, must_change_password) VALUES
			('mcpaa_u_admin', 'Org1 Admin', 'active', false),
			('mcpaa_u_editor', 'Org1 Editor', 'active', false),
			('mcpaa_u_viewer', 'Org1 Viewer', 'active', false),
			('mcpaa_u_org2', 'Org2 Admin', 'active', false);
		INSERT INTO organization_memberships(organization_id, user_id, role) VALUES
			('mcpaa_org1', 'mcpaa_u_admin', 'administrator'),
			('mcpaa_org2', 'mcpaa_u_admin', 'viewer'),
			('mcpaa_org1', 'mcpaa_u_editor', 'editor'),
			('mcpaa_org1', 'mcpaa_u_viewer', 'viewer'),
			('mcpaa_org2', 'mcpaa_u_org2', 'administrator');
		INSERT INTO projects(id, organization_id, name, default_locale, lifecycle, metadata_version) VALUES
			('mcpaa_p_arch', 'mcpaa_org1', 'Archived Org1 Project', 'en-US', 'archived', 'apv1'),
			('mcpaa_p_foreign', 'mcpaa_org2', 'Foreign Org2 Project', 'en-US', 'active', 'fpv1');
		INSERT INTO project_memberships(project_id, user_id, role) VALUES
			('mcpaa_p_arch', 'mcpaa_u_admin', 'administrator'),
			('mcpaa_p_foreign', 'mcpaa_u_org2', 'administrator');
	`)
	exec(`INSERT INTO identity_credentials(token_hash, id, user_id, organization_id, name, token_prefix, created_by, expires_at, access_scope) VALUES
		($1, 'tok_mcpaa_boot', 'mcpaa_u_admin', NULL, NULL, NULL, NULL, clock_timestamp() + interval '1 day', 'read_write'),
		($2, 'tok_mcpaa_org1_adm', 'mcpaa_u_admin', 'mcpaa_org1', 'Org1 Admin RW', 'McpaO1Ad', 'mcpaa_u_admin', clock_timestamp() + interval '1 day', 'read_write'),
		($3, 'tok_mcpaa_org1_ed', 'mcpaa_u_editor', 'mcpaa_org1', 'Org1 Editor RW', 'McpaO1Ed', 'mcpaa_u_admin', clock_timestamp() + interval '1 day', 'read_write'),
		($4, 'tok_mcpaa_org1_vw', 'mcpaa_u_viewer', 'mcpaa_org1', 'Org1 Viewer RW', 'McpaO1Vw', 'mcpaa_u_admin', clock_timestamp() + interval '1 day', 'read_write'),
		($5, 'tok_mcpaa_org2_adm', 'mcpaa_u_org2', 'mcpaa_org2', 'Org2 Admin RW', 'McpaO2Ad', 'mcpaa_u_org2', clock_timestamp() + interval '1 day', 'read_write')`,
		hashOf([]byte(orgAdminBootstrapToken)),
		hashOf([]byte(orgAdminScopedToken)),
		hashOf([]byte(orgEditorToken)),
		hashOf([]byte(orgViewerToken)),
		hashOf([]byte(org2AdminToken)))

	probeStore := &mcpOutOfTxStoreProbe{base: store, pool: pool, t: t}
	coreAPI := core.NewWithStorage(pool, probeStore).WithAssetFetchHTTPClient(imgServer.Client())
	srv := httptest.NewServer(NewRouter(pool, coreAPI, store))
	defer srv.Close()

	// Separate router without test HTTP client seam to verify SSRF blocking against loopback.
	ssrfSrv := httptest.NewServer(NewRouter(pool, core.NewWithStorage(pool, store), store))
	defer ssrfSrv.Close()

	callMCP := func(targetURL, token string, body any) map[string]any {
		t.Helper()
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		req, err := http.NewRequest(http.MethodPost, targetURL+"/mcp/v1", bytes.NewReader(raw))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+token)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		rawBytes, _ := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("HTTP %d from %s: %s", resp.StatusCode, targetURL, string(rawBytes))
		}
		var decoded map[string]any
		if err := json.Unmarshal(rawBytes, &decoded); err != nil {
			t.Fatalf("decode %s: %v", string(rawBytes), err)
		}
		return decoded
	}

	callToolOn := func(targetURL, token, name string, args map[string]any) (bool, map[string]any) {
		t.Helper()
		decoded := callMCP(targetURL, token, map[string]any{
			"jsonrpc": "2.0",
			"id":      "tc_" + name,
			"method":  "tools/call",
			"params": map[string]any{
				"name":      name,
				"arguments": args,
			},
		})
		if decoded["error"] != nil {
			t.Fatalf("tools/call %s unexpected jsonrpc error: %+v", name, decoded["error"])
		}
		res := decoded["result"].(map[string]any)
		isErr, _ := res["isError"].(bool)
		sc, _ := res["structuredContent"].(map[string]any)
		return isErr, sc
	}
	callTool := func(token, name string, args map[string]any) (bool, map[string]any) {
		return callToolOn(srv.URL, token, name, args)
	}

	// 1. list_organizations: unscoped bootstrap sees both orgs; scoped token sees only mcpaa_org1; unknown arg rejected.
	isErr, bootOrgs := callTool(orgAdminBootstrapToken, "list_organizations", map[string]any{})
	if isErr || len(bootOrgs["items"].([]any)) != 2 {
		t.Fatalf("bootstrap list_organizations expected 2 orgs, got isErr=%v %+v", isErr, bootOrgs)
	}
	isErr, scopedOrgs := callTool(orgAdminScopedToken, "list_organizations", map[string]any{})
	if isErr {
		t.Fatalf("scoped list_organizations failed: %+v", scopedOrgs)
	}
	scopedItems := scopedOrgs["items"].([]any)
	if len(scopedItems) != 1 || scopedItems[0].(map[string]any)["organizationId"] != "mcpaa_org1" || scopedItems[0].(map[string]any)["role"] != "administrator" {
		t.Fatalf("scoped list_organizations expected only mcpaa_org1, got %+v", scopedItems)
	}
	isErr, sc := callTool(orgAdminScopedToken, "list_organizations", map[string]any{"extra": "bad"})
	if !isErr || sc["code"] != "VALIDATION_FAILED" {
		t.Fatalf("list_organizations unknown arg expected VALIDATION_FAILED, got isErr=%v %+v", isErr, sc)
	}

	// 2. create_project: editor FORBIDDEN, cross-org NOT_FOUND, admin succeeds + idempotency replay/reuse + audit.
	isErr, sc = callTool(orgEditorToken, "create_project", map[string]any{
		"organizationId": "mcpaa_org1",
		"name":           "Denied Project",
		"defaultLocale":  "en-US",
	})
	if !isErr || sc["code"] != "FORBIDDEN" {
		t.Fatalf("editor create_project expected FORBIDDEN, got isErr=%v %+v", isErr, sc)
	}
	isErr, sc = callTool(org2AdminToken, "create_project", map[string]any{
		"organizationId": "mcpaa_org1",
		"name":           "Cross Org Project",
		"defaultLocale":  "en-US",
	})
	if !isErr || sc["code"] != "NOT_FOUND" {
		t.Fatalf("cross-org create_project expected NOT_FOUND, got isErr=%v %+v", isErr, sc)
	}
	projKey := "mcp_proj_idem_key_001"
	isErr, createdProj := callTool(orgAdminScopedToken, "create_project", map[string]any{
		"organizationId": "mcpaa_org1",
		"name":           "Book Library",
		"defaultLocale":  "en-US",
		"idempotencyKey": projKey,
	})
	if isErr || createdProj["projectId"] == "" || createdProj["etag"] == "" {
		t.Fatalf("create_project failed: isErr=%v %+v", isErr, createdProj)
	}
	projectID := createdProj["projectId"].(string)

	// Replay with identical key & args returns same projectId; different args with same key returns VALIDATION_FAILED.
	isErr, replayedProj := callTool(orgAdminScopedToken, "create_project", map[string]any{
		"organizationId": "mcpaa_org1",
		"name":           "Book Library",
		"defaultLocale":  "en-US",
		"idempotencyKey": projKey,
	})
	if isErr || replayedProj["projectId"] != projectID {
		t.Fatalf("create_project replay mismatch: isErr=%v %+v", isErr, replayedProj)
	}
	isErr, sc = callTool(orgAdminScopedToken, "create_project", map[string]any{
		"organizationId": "mcpaa_org1",
		"name":           "Different Name",
		"defaultLocale":  "en-US",
		"idempotencyKey": projKey,
	})
	if !isErr || sc["code"] != "VALIDATION_FAILED" {
		t.Fatalf("reused idempotencyKey expected VALIDATION_FAILED, got isErr=%v %+v", isErr, sc)
	}
	if n := count(`SELECT count(*) FROM core_change_audit WHERE project_id=$1 AND operation='mcp.create_project'`, projectID); n == 0 {
		t.Fatal("missing core_change_audit row for mcp.create_project")
	}

	// 3. create_space: archived project ARCHIVED, non-admin FORBIDDEN, admin succeeds.
	isErr, sc = callTool(orgAdminScopedToken, "create_space", map[string]any{
		"projectId": "mcpaa_p_arch",
		"name":      "Archived Space",
	})
	if !isErr || sc["code"] != "ARCHIVED" {
		t.Fatalf("archived project create_space expected ARCHIVED, got isErr=%v %+v", isErr, sc)
	}
	isErr, sc = callTool(orgViewerToken, "create_space", map[string]any{
		"projectId": projectID,
		"name":      "Viewer Space",
	})
	if !isErr || sc["code"] != "NOT_FOUND" {
		t.Fatalf("non-member viewer create_space expected NOT_FOUND, got isErr=%v %+v", isErr, sc)
	}
	isErr, createdSpace := callTool(orgAdminScopedToken, "create_space", map[string]any{
		"projectId":       projectID,
		"name":            "Pattern Hatching",
		"slug":            "pattern-hatching",
		"description":     "Imported book space",
		"defaultLocale":   "en-US",
		"defaultAudience": "public",
		"idempotencyKey":  "mcp_space_idem_001",
	})
	if isErr || createdSpace["spaceId"] == "" || createdSpace["slug"] != "pattern-hatching" || createdSpace["defaultAudience"] != "Public" {
		t.Fatalf("create_space failed: isErr=%v %+v", isErr, createdSpace)
	}
	spaceID := createdSpace["spaceId"].(string)
	if n := count(`SELECT count(*) FROM core_change_audit WHERE project_id=$1 AND operation='mcp.create_space'`, projectID); n == 0 {
		t.Fatal("missing core_change_audit row for mcp.create_space")
	}

	// 4. create_space_folder: root folder, nested folder, position shift, 10-level depth limit, and document-parent prohibition.
	isErr, f1 := callTool(orgAdminScopedToken, "create_space_folder", map[string]any{
		"spaceId":        spaceID,
		"name":           "Part 1",
		"idempotencyKey": "mcp_folder_idem_001",
	})
	if isErr || f1["kind"] != "folder" || int(f1["position"].(float64)) != 1 {
		t.Fatalf("create_space_folder f1 failed: isErr=%v %+v", isErr, f1)
	}
	f1ID := f1["nodeId"].(string)
	// Idempotent replay
	isErr, f1Replay := callTool(orgAdminScopedToken, "create_space_folder", map[string]any{
		"spaceId":        spaceID,
		"name":           "Part 1",
		"idempotencyKey": "mcp_folder_idem_001",
	})
	if isErr || f1Replay["nodeId"] != f1ID {
		t.Fatalf("create_space_folder replay mismatch: isErr=%v %+v", isErr, f1Replay)
	}
	// Insert folder at position 1 (shifts Part 1 to position 2).
	isErr, f0 := callTool(orgAdminScopedToken, "create_space_folder", map[string]any{
		"spaceId":  spaceID,
		"name":     "Preface",
		"position": 1,
	})
	if isErr || int(f0["position"].(float64)) != 1 {
		t.Fatalf("create_space_folder position=1 failed: isErr=%v %+v", isErr, f0)
	}
	// Out-of-bounds position rejected.
	isErr, sc = callTool(orgAdminScopedToken, "create_space_folder", map[string]any{
		"spaceId":  spaceID,
		"name":     "Too Far",
		"position": 99,
	})
	if !isErr || sc["code"] != "VALIDATION_FAILED" {
		t.Fatalf("out-of-bounds folder position expected VALIDATION_FAILED, got isErr=%v %+v", isErr, sc)
	}

	// Build depth up to 10 under f1 (f1 is depth 1); depth 10 succeeds, depth 11 fails.
	parentFolder := f1ID
	for depth := 2; depth <= 10; depth++ {
		isErr, sub := callTool(orgAdminScopedToken, "create_space_folder", map[string]any{
			"spaceId":      spaceID,
			"name":         fmt.Sprintf("Level %d", depth),
			"parentNodeId": parentFolder,
		})
		if isErr {
			t.Fatalf("folder at depth %d failed unexpectedly: %+v", depth, sub)
		}
		parentFolder = sub["nodeId"].(string)
	}
	isErr, sc = callTool(orgAdminScopedToken, "create_space_folder", map[string]any{
		"spaceId":      spaceID,
		"name":         "Level 11 Too Deep",
		"parentNodeId": parentFolder,
	})
	if !isErr || sc["code"] != "VALIDATION_FAILED" {
		t.Fatalf("depth 11 folder expected VALIDATION_FAILED, got isErr=%v %+v", isErr, sc)
	}
	if n := count(`SELECT count(*) FROM core_change_audit WHERE project_id=$1 AND operation='mcp.create_space_folder'`, projectID); n == 0 {
		t.Fatal("missing core_change_audit row for mcp.create_space_folder")
	}

	// 5. upload_asset + import_asset_from_url + SHA-256 dedup + list_assets + get_asset + SSRF + folder filter.
	// Create an asset folder via SQL for folderId filtering verification.
	exec(`INSERT INTO asset_folders(id, project_id, name, metadata_version) VALUES ('mcpaa_af1', $1, 'Book Images', 'afm1')`, projectID)

	isErr, up1 := callTool(orgAdminScopedToken, "upload_asset", map[string]any{
		"projectId":      projectID,
		"name":           "hero.png",
		"mediaType":      "image/png",
		"contentBase64":  base64.StdEncoding.EncodeToString(pngBytes),
		"defaultAltText": "Hero diagram",
		"folderId":       "mcpaa_af1",
		"idempotencyKey": "mcp_up_idem_0001",
	})
	if isErr || up1["reused"] != false || up1["sha256"] != pngSha || up1["assetId"] == "" || up1["etag"] == "" {
		t.Fatalf("upload_asset failed: isErr=%v %+v", isErr, up1)
	}
	pngAssetID := up1["assetId"].(string)

	// Uploading identical bytes again (different name/idempotencyKey) deduplicates and returns reused: true.
	isErr, upDup := callTool(orgAdminScopedToken, "upload_asset", map[string]any{
		"projectId":     projectID,
		"name":          "hero-copy.png",
		"mediaType":     "image/png",
		"contentBase64": base64.StdEncoding.EncodeToString(pngBytes),
	})
	if isErr || upDup["reused"] != true || upDup["assetId"] != pngAssetID {
		t.Fatalf("upload_asset sha256 dedup expected reused=true and assetId=%s, got isErr=%v %+v", pngAssetID, isErr, upDup)
	}

	// Media type mismatch rejected.
	isErr, sc = callTool(orgAdminScopedToken, "upload_asset", map[string]any{
		"projectId":     projectID,
		"name":          "mismatch.jpg",
		"mediaType":     "image/jpeg",
		"contentBase64": base64.StdEncoding.EncodeToString(pngBytes),
	})
	if !isErr || sc["code"] != "VALIDATION_FAILED" {
		t.Fatalf("upload_asset media mismatch expected VALIDATION_FAILED, got isErr=%v %+v", isErr, sc)
	}

	// import_asset_from_url: SSRF loopback blocked on default server.
	isErr, sc = callToolOn(ssrfSrv.URL, orgAdminScopedToken, "import_asset_from_url", map[string]any{
		"projectId": projectID,
		"url":       imgServer.URL + "/hero.jpg",
	})
	if !isErr || sc["code"] != "VALIDATION_FAILED" {
		t.Fatalf("SSRF loopback import_asset_from_url expected VALIDATION_FAILED, got isErr=%v %+v", isErr, sc)
	}

	// import_asset_from_url succeeds via test HTTP client seam, and second call deduplicates by sha256.
	isErr, imp1 := callTool(orgAdminScopedToken, "import_asset_from_url", map[string]any{
		"projectId":      projectID,
		"url":            imgServer.URL + "/hero.jpg",
		"defaultAltText": "Imported hero",
		"idempotencyKey": "mcp_imp_idem_0001",
	})
	if isErr || imp1["reused"] != false || imp1["sha256"] != jpegSha || imp1["mediaType"] != "image/jpeg" {
		t.Fatalf("import_asset_from_url failed: isErr=%v %+v", isErr, imp1)
	}
	jpegAssetID := imp1["assetId"].(string)

	isErr, impDup := callTool(orgAdminScopedToken, "import_asset_from_url", map[string]any{
		"projectId": projectID,
		"url":       imgServer.URL + "/hero.jpg",
	})
	if isErr || impDup["reused"] != true || impDup["assetId"] != jpegAssetID {
		t.Fatalf("import_asset_from_url dedup expected reused=true and assetId=%s, got isErr=%v %+v", jpegAssetID, isErr, impDup)
	}

	if n := count(`SELECT count(*) FROM core_change_audit WHERE project_id=$1 AND operation='mcp.upload_asset'`, projectID); n == 0 {
		t.Fatal("missing core_change_audit row for mcp.upload_asset")
	}
	if n := count(`SELECT count(*) FROM core_change_audit WHERE project_id=$1 AND operation='mcp.import_asset_from_url'`, projectID); n == 0 {
		t.Fatal("missing core_change_audit row for mcp.import_asset_from_url")
	}
	if probeStore.putCalls < 2 {
		t.Fatalf("expected at least 2 out-of-tx storage Put calls (upload_asset + import_asset_from_url), got %d", probeStore.putCalls)
	}

	// Create foreign project asset for cross-project security assertions.
	isErr, foreignUp := callTool(org2AdminToken, "upload_asset", map[string]any{
		"projectId":     "mcpaa_p_foreign",
		"name":          "foreign.png",
		"mediaType":     "image/png",
		"contentBase64": base64.StdEncoding.EncodeToString(pngBytes),
	})
	if isErr {
		t.Fatalf("foreign upload_asset failed: %+v", foreignUp)
	}
	foreignAssetID := foreignUp["assetId"].(string)

	// list_assets: sha256 filter, folderId filter, pagination limit=1 + cursor, cross-org NOT_FOUND.
	isErr, listBySha := callTool(orgAdminScopedToken, "list_assets", map[string]any{
		"projectId": projectID,
		"sha256":    pngSha,
	})
	if isErr || len(listBySha["items"].([]any)) != 1 || listBySha["items"].([]any)[0].(map[string]any)["assetId"] != pngAssetID {
		t.Fatalf("list_assets sha256 filter failed: isErr=%v %+v", isErr, listBySha)
	}
	isErr, listByFolder := callTool(orgAdminScopedToken, "list_assets", map[string]any{
		"projectId": projectID,
		"folderId":  "mcpaa_af1",
	})
	if isErr || len(listByFolder["items"].([]any)) != 1 || listByFolder["items"].([]any)[0].(map[string]any)["folderId"] != "mcpaa_af1" {
		t.Fatalf("list_assets folderId filter failed: isErr=%v %+v", isErr, listByFolder)
	}
	isErr, page1 := callTool(orgAdminScopedToken, "list_assets", map[string]any{
		"projectId": projectID,
		"limit":     1,
	})
	if isErr || len(page1["items"].([]any)) != 1 || page1["nextCursor"] == nil {
		t.Fatalf("list_assets page 1 failed: isErr=%v %+v", isErr, page1)
	}
	isErr, page2 := callTool(orgAdminScopedToken, "list_assets", map[string]any{
		"projectId": projectID,
		"limit":     1,
		"cursor":    page1["nextCursor"].(string),
	})
	if isErr || len(page2["items"].([]any)) != 1 || page2["nextCursor"] != nil {
		t.Fatalf("list_assets page 2 failed: isErr=%v %+v", isErr, page2)
	}
	if page1["items"].([]any)[0].(map[string]any)["assetId"] == page2["items"].([]any)[0].(map[string]any)["assetId"] {
		t.Fatal("list_assets cursor returned duplicate asset")
	}
	isErr, sc = callTool(org2AdminToken, "list_assets", map[string]any{"projectId": projectID})
	if !isErr || sc["code"] != "NOT_FOUND" {
		t.Fatalf("cross-org list_assets expected NOT_FOUND, got isErr=%v %+v", isErr, sc)
	}

	// get_asset: returns metadata + latestVersion + etag; cross-org NOT_FOUND; retired NOT_FOUND.
	isErr, gotAsset := callTool(orgAdminScopedToken, "get_asset", map[string]any{"assetId": pngAssetID})
	if isErr || gotAsset["assetId"] != pngAssetID || gotAsset["etag"] == "" || gotAsset["latestVersion"].(map[string]any)["sha256"] != pngSha {
		t.Fatalf("get_asset failed: isErr=%v %+v", isErr, gotAsset)
	}
	isErr, sc = callTool(orgAdminScopedToken, "get_asset", map[string]any{"assetId": foreignAssetID})
	if !isErr || sc["code"] != "NOT_FOUND" {
		t.Fatalf("cross-org get_asset expected NOT_FOUND, got isErr=%v %+v", isErr, sc)
	}

	// 6. Document-under-document, folder-under-document prohibition, position ordering, assetRefs & docfabric://asset/ binding.
	isErr, parentDoc := callTool(orgAdminScopedToken, "create_document_draft", map[string]any{
		"spaceId":      spaceID,
		"title":        "Chapter 1 Intro",
		"parentNodeId": f1ID,
		"markdown":     "# Chapter 1\n\n<img src=\"img/cover.webp\" width=\"40%\" alt=\"Chapter Cover\"/>\n\n![Hero](./imgs/hero%20(1).png)\n\n![Direct](docfabric://asset/" + pngAssetID + ")",
		"assetRefs": map[string]string{
			"img/cover.webp":      jpegAssetID,
			"./imgs/hero (1).png": pngAssetID,
		},
	})
	if isErr {
		t.Fatalf("create_document_draft with assetRefs failed: %+v", parentDoc)
	}
	if len(parentDoc["warnings"].([]any)) != 0 {
		t.Fatalf("expected 0 warnings when all images bound, got %+v", parentDoc["warnings"])
	}
	parentDocID := parentDoc["documentId"].(string)
	parentDocETag := parentDoc["etag"].(string)

	// Verify KDoc image nodes contain real assetIds.
	isErr, readDoc := callTool(orgAdminScopedToken, "get_document", map[string]any{
		"documentId":  parentDocID,
		"includeKdoc": true,
	})
	if isErr {
		t.Fatalf("get_document failed: %+v", readDoc)
	}
	kdocContent := readDoc["kdoc"].(map[string]any)["content"].([]any)
	var boundAssetIDs []string
	for _, blkRaw := range kdocContent {
		blk := blkRaw.(map[string]any)
		if blk["type"] == "image" {
			boundAssetIDs = append(boundAssetIDs, blk["attrs"].(map[string]any)["assetId"].(string))
		}
	}
	if !slices.Equal(boundAssetIDs, []string{jpegAssetID, pngAssetID, pngAssetID}) {
		t.Fatalf("bound KDoc image assetIds = %v, want [%s %s %s]", boundAssetIDs, jpegAssetID, pngAssetID, pngAssetID)
	}

	// Negative: creating a folder under a document node MUST fail with VALIDATION_FAILED!
	isErr, sc = callTool(orgAdminScopedToken, "create_space_folder", map[string]any{
		"spaceId":      spaceID,
		"name":         "Illegal Subfolder",
		"parentNodeId": parentDocID,
	})
	if !isErr || sc["code"] != "VALIDATION_FAILED" {
		t.Fatalf("folder under document expected VALIDATION_FAILED, got isErr=%v %+v", isErr, sc)
	}

	// Document-under-document + position ordering: create child 2, then insert child 1 at position 1.
	isErr, child2 := callTool(orgAdminScopedToken, "create_document_draft", map[string]any{
		"spaceId":      spaceID,
		"title":        "Section 1.2",
		"parentNodeId": parentDocID,
		"markdown":     "Section 1.2 body.",
	})
	if isErr || int(child2["position"].(float64)) != 1 {
		t.Fatalf("child2 create failed: isErr=%v %+v", isErr, child2)
	}
	isErr, child1 := callTool(orgAdminScopedToken, "create_document_draft", map[string]any{
		"spaceId":      spaceID,
		"title":        "Section 1.1",
		"parentNodeId": parentDocID,
		"position":     1,
		"markdown":     "Section 1.1 body.",
	})
	if isErr || int(child1["position"].(float64)) != 1 {
		t.Fatalf("child1 insert at position 1 failed: isErr=%v %+v", isErr, child1)
	}
	// Out-of-bounds position on create_document_draft -> VALIDATION_FAILED.
	isErr, sc = callTool(orgAdminScopedToken, "create_document_draft", map[string]any{
		"spaceId":      spaceID,
		"title":        "Out of bounds",
		"parentNodeId": parentDocID,
		"position":     9,
		"markdown":     "Nope",
	})
	if !isErr || sc["code"] != "VALIDATION_FAILED" {
		t.Fatalf("out-of-bounds document position expected VALIDATION_FAILED, got isErr=%v %+v", isErr, sc)
	}

	// Verify space tree positions under parentDocID: Section 1.1 at 1, Section 1.2 at 2.
	isErr, tree := callTool(orgAdminScopedToken, "get_space_tree", map[string]any{"spaceId": spaceID})
	if isErr {
		t.Fatalf("get_space_tree failed: %+v", tree)
	}
	childPos := map[string]int{}
	for _, rawNode := range tree["nodes"].([]any) {
		node := rawNode.(map[string]any)
		if node["parentNodeId"] == parentDocID {
			childPos[node["nodeId"].(string)] = int(node["position"].(float64))
		}
	}
	if childPos[child1["documentId"].(string)] != 1 || childPos[child2["documentId"].(string)] != 2 {
		t.Fatalf("unexpected document-under-document child positions: %+v", childPos)
	}

	// 7. update_document_draft with assetRefs + cross-project assetId security rejections.
	isErr, updatedDoc := callTool(orgAdminScopedToken, "update_document_draft", map[string]any{
		"documentId": parentDocID,
		"etag":       parentDocETag,
		"markdown":   "# Chapter 1 Revised\n\n![Updated](imgs/updated.png)",
		"assetRefs":  map[string]string{"imgs/updated.png": jpegAssetID},
	})
	if isErr || updatedDoc["etag"] == parentDocETag || len(updatedDoc["warnings"].([]any)) != 0 {
		t.Fatalf("update_document_draft with assetRefs failed: isErr=%v %+v", isErr, updatedDoc)
	}
	parentDocETag = updatedDoc["etag"].(string)

	// Cross-project assetId via docfabric://asset/{foreignAssetID} -> NOT_FOUND (zero leak, draft untouched).
	isErr, sc = callTool(orgAdminScopedToken, "create_document_draft", map[string]any{
		"spaceId":  spaceID,
		"title":    "Foreign Asset Probe",
		"markdown": "![Leak](docfabric://asset/" + foreignAssetID + ")",
	})
	if !isErr || sc["code"] != "NOT_FOUND" {
		t.Fatalf("cross-project docfabric://asset/ expected NOT_FOUND, got isErr=%v %+v", isErr, sc)
	}
	// Cross-project assetId via assetRefs on update_document_draft -> NOT_FOUND (ETag unchanged).
	isErr, sc = callTool(orgAdminScopedToken, "update_document_draft", map[string]any{
		"documentId": parentDocID,
		"etag":       parentDocETag,
		"markdown":   "![Probe](probe.png)",
		"assetRefs":  map[string]string{"probe.png": foreignAssetID},
	})
	if !isErr || sc["code"] != "NOT_FOUND" {
		t.Fatalf("cross-project assetRefs expected NOT_FOUND, got isErr=%v %+v", isErr, sc)
	}
	_, readAfterProbe := callTool(orgAdminScopedToken, "get_document", map[string]any{"documentId": parentDocID})
	if readAfterProbe["etag"] != parentDocETag {
		t.Fatalf("failed cross-project assetRefs mutated draft ETag! before=%s after=%v", parentDocETag, readAfterProbe["etag"])
	}

	// Retired asset (cleanup tombstone) rejected by get_asset, list_assets, and create_document_draft.
	exec(`INSERT INTO asset_cleanup_jobs(id, project_id, state, started_by) VALUES ('mcpaa_acj1', $1, 'completed', 'mcpaa_u_admin')`, projectID)
	exec(`INSERT INTO asset_cleanup_candidates(job_id, asset_id, name, metadata_version, state, retired_at, finished_at) VALUES ('mcpaa_acj1', $1, 'hero.png', 'mv1', 'deleted', clock_timestamp(), clock_timestamp())`, pngAssetID)

	isErr, sc = callTool(orgAdminScopedToken, "get_asset", map[string]any{"assetId": pngAssetID})
	if !isErr || sc["code"] != "NOT_FOUND" {
		t.Fatalf("retired get_asset expected NOT_FOUND, got isErr=%v %+v", isErr, sc)
	}
	isErr, listAfterRetire := callTool(orgAdminScopedToken, "list_assets", map[string]any{"projectId": projectID, "sha256": pngSha})
	if isErr || len(listAfterRetire["items"].([]any)) != 0 {
		t.Fatalf("retired asset leaked into list_assets: isErr=%v %+v", isErr, listAfterRetire)
	}
	isErr, sc = callTool(orgAdminScopedToken, "create_document_draft", map[string]any{
		"spaceId":  spaceID,
		"title":    "Retired Asset Draft",
		"markdown": "![Retired](docfabric://asset/" + pngAssetID + ")",
	})
	if !isErr || sc["code"] != "NOT_FOUND" {
		t.Fatalf("retired assetId in draft expected NOT_FOUND, got isErr=%v %+v", isErr, sc)
	}

	// Verify document_revisions = 0 for all drafts created via MCP (draft-only invariant).
	if revs := count(`SELECT count(*) FROM document_revisions r JOIN documents d ON d.id=r.document_id WHERE d.project_id=$1`, projectID); revs != 0 {
		t.Fatalf("expected 0 document_revisions for draft-only authoring, got %d", revs)
	}
}

type mcpOutOfTxStoreProbe struct {
	base     core.ObjectStore
	pool     *pgxpool.Pool
	t        *testing.T
	putCalls int
}

func (p *mcpOutOfTxStoreProbe) Key(relative string) string { return p.base.Key(relative) }
func (p *mcpOutOfTxStoreProbe) Get(ctx context.Context, key string) ([]byte, error) {
	return p.base.Get(ctx, key)
}
func (p *mcpOutOfTxStoreProbe) Delete(ctx context.Context, key string) error {
	return p.base.Delete(ctx, key)
}
func (p *mcpOutOfTxStoreProbe) Put(ctx context.Context, key string, body []byte, mediaType string) error {
	p.putCalls++
	var openTx int
	if err := p.pool.QueryRow(ctx, `
SELECT count(*) FROM pg_stat_activity
WHERE datname = current_database()
  AND backend_type = 'client backend'
  AND pid <> pg_backend_pid()
  AND xact_start IS NOT NULL`).Scan(&openTx); err != nil {
		p.t.Fatalf("probe pg_stat_activity during MCP storage.Put: %v", err)
	}
	if openTx != 0 {
		p.t.Fatalf("MCP storage.Put(%s) ran while %d DB client transaction(s) remained open", key, openTx)
	}
	return p.base.Put(ctx, key, body, mediaType)
}
