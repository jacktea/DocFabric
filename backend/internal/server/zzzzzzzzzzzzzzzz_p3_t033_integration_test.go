package server

// P3-T033: one real-stack journey over author-centric document links and
// frozen paragraph excerpts (ADR-055). Real PostgreSQL, HTTP, RustFS and the
// real Worker handler prove: a dangling document link degrades to the author
// text without blocking; a documentRef freezes the exact approved target block
// (inside or outside the Site sources) into Publication V2; restricted scopes
// stay unavailable until they are explicit sources; Audience risk covers
// excerpt targets; warnings suppress automatic activation; V1 manifests keep
// building; and post-activation target edits never rewrite a frozen snapshot.
import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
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
	"github.com/jacktea/DocFabric/backend/internal/storage"
	"github.com/jacktea/DocFabric/backend/internal/worker"
)

func TestP3T033DocumentLinksExcerptsIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for real PostgreSQL, HTTP and RustFS")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	cfg, err := storage.LoadConfig(os.LookupEnv)
	if err != nil {
		t.Fatal(err)
	}
	store := storage.New(cfg)
	if err = store.EnsureBucket(ctx); err != nil {
		t.Fatal(err)
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, e := pool.Exec(ctx, sql, args...); e != nil {
			t.Fatal(e)
		}
	}
	scalar := func(sql string, args ...any) string {
		t.Helper()
		var value string
		if e := pool.QueryRow(ctx, sql, args...).Scan(&value); e != nil {
			t.Fatal(e)
		}
		return value
	}
	exec(`INSERT INTO organizations(id,name) VALUES('t33org','T33 Org'),('t33other','T33 Other');
 INSERT INTO users(id,display_name) VALUES('t33admin','T33 Admin'),('t33alien','T33 Alien');
 INSERT INTO organization_memberships VALUES('t33org','t33admin','administrator'),('t33other','t33alien','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
   ('t33proj','t33org','T33 Project','en','t330'),('t33foreign','t33other','T33 Foreign','en','t330');
 INSERT INTO project_memberships VALUES('t33proj','t33admin','administrator'),('t33foreign','t33alien','administrator');
 INSERT INTO spaces(id,project_id,name,permission_mode) VALUES
   ('t33pub','t33proj','Public','inherit'),
   ('t33extra','t33proj','Extra','inherit'),
   ('t33priv','t33proj','Private','restricted'),
   ('t33arch','t33proj','Archived','inherit'),
   ('t33foreignspace','t33foreign','Foreign','inherit');`)
	tokens := map[string]string{}
	for _, user := range []string{"t33admin", "t33alien"} {
		token := "t33-links-" + user + strings.Repeat("q", 30)
		tokens[user] = token
		h := sha256.Sum256([]byte(token))
		exec(`INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')`, hex.EncodeToString(h[:]), user)
	}
	server := httptest.NewServer(NewRouter(pool, core.NewWithStorage(pool, store).WithInlineDocumentLinks(true)))
	defer server.Close()
	keyCounter := 0
	request := func(user, method, path string, body any, headers map[string]string) (int, string, map[string]any) {
		t.Helper()
		var raw []byte
		if body != nil {
			raw, _ = json.Marshal(body)
		}
		r, e := http.NewRequest(method, server.URL+"/api/v1"+path, bytes.NewReader(raw))
		if e != nil {
			t.Fatal(e)
		}
		if tokens[user] != "" {
			r.Header.Set("Authorization", "Bearer "+tokens[user])
		}
		if body != nil {
			r.Header.Set("Content-Type", "application/json")
		}
		if method == "POST" || method == "PUT" || method == "PATCH" {
			keyCounter++
			r.Header.Set("Idempotency-Key", fmt.Sprintf("t33-links-%04d-aaaaaaaa", keyCounter))
		}
		for k, v := range headers {
			r.Header.Set(k, v)
		}
		response, e := http.DefaultClient.Do(r)
		if e != nil {
			t.Fatal(e)
		}
		defer response.Body.Close()
		raw, _ = io.ReadAll(response.Body)
		var decoded map[string]any
		if e = json.Unmarshal(raw, &decoded); e != nil {
			t.Fatal(e, string(raw))
		}
		return response.StatusCode, response.Header.Get("ETag"), decoded
	}
	want := func(status int, body map[string]any, wantStatus int, code string) {
		t.Helper()
		if status != wantStatus || (code != "" && body["code"] != code) {
			t.Fatalf("want %d %s got %d %v", wantStatus, code, status, body)
		}
	}
	handler := worker.PublicationBuildHandler(pool, store)
	runBuild := func(id string) {
		t.Helper()
		var event worker.Event
		if e := pool.QueryRow(ctx, `SELECT id,project_id,event_type,aggregate_id,payload,occurred_at,available_at,attempts FROM outbox_events WHERE aggregate_id=$1 AND payload->'target'->>'kind'='publication_build'`, id).Scan(&event.ID, &event.ProjectID, &event.Type, &event.AggregateID, &event.Payload, &event.OccurredAt, &event.AvailableAt, &event.Attempts); e != nil {
			t.Fatal(e)
		}
		if e := handler(ctx, event); e != nil {
			t.Fatal(e)
		}
	}
	paragraph := func(id, text string) map[string]any {
		return map[string]any{"type": "paragraph", "id": id, "content": []any{map[string]any{"type": "text", "text": text}}}
	}
	documentLink := func(occurrence, document string, block string) map[string]any {
		attrs := map[string]any{"occurrenceId": occurrence, "documentId": document}
		if block != "" {
			attrs["blockId"] = block
		}
		return map[string]any{"type": "documentLink", "attrs": attrs}
	}
	anchorLink := func(id, href, text string) map[string]any {
		return map[string]any{"type": "paragraph", "id": id, "content": []any{
			map[string]any{"type": "text", "text": text, "marks": []any{map[string]any{"type": "link", "attrs": map[string]any{"href": href}}}},
		}}
	}
	documentRef := func(id, document, block string) map[string]any {
		attrs := map[string]any{"documentId": document}
		if block != "" {
			attrs["blockId"] = block
		}
		return map[string]any{"type": "documentRef", "id": id, "attrs": attrs}
	}
	inline := func(id, text string, marks ...map[string]any) map[string]any {
		runs := []any{map[string]any{"type": "text", "text": text}}
		for _, mark := range marks {
			runs = append(runs, map[string]any{"type": "text", "text": " · ", "marks": []any{mark}})
		}
		return map[string]any{"type": "paragraph", "id": id, "content": runs}
	}
	kdoc := func(content ...map[string]any) map[string]any {
		items := make([]any, 0, len(content))
		for _, item := range content {
			items = append(items, item)
		}
		return map[string]any{"schema": "kdoc", "version": 1, "type": "document", "content": items}
	}
	projectFor := func(space string) string {
		if space == "t33foreignspace" {
			return "t33foreign"
		}
		return "t33proj"
	}
	seed := func(document, space, locale, title, audience string, body map[string]any) {
		t.Helper()
		raw, _ := json.Marshal(body)
		exec(`INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES($1,$2,$3,'t33m')`, document, projectFor(space), space)
		exec(`INSERT INTO document_variants(document_id,locale,editorial_state) VALUES($1,$2,'draft')`, document, locale)
		exec(`INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES($1,$2,1,'w1',$3,$4,$5::jsonb)`, document, locale, title, audience, string(raw))
		exec(`INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES($1,$2,'w1',$3,$4,$5::jsonb)`, document, locale, title, audience, string(raw))
	}
	approve := func(document, locale string, body map[string]any) {
		t.Helper()
		raw, _ := json.Marshal(body)
		exec(`INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
		 SELECT document_id,locale,2,'w2',title,audience,$2::jsonb FROM document_revisions WHERE document_id=$1 AND locale=$3 AND revision_no=1`,
			document, string(raw), locale)
		exec(`UPDATE document_variants SET editorial_state='approved',approved_revision=2 WHERE document_id=$1 AND locale=$2`, document, locale)
		exec(`UPDATE document_working_copies SET version='w2',body=$2::jsonb WHERE document_id=$1 AND locale=$3`, document, string(raw), locale)
	}
	approveFirst := func(document, locale string) {
		t.Helper()
		exec(`UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id=$1 AND locale=$2`, document, locale)
	}

	// Targets: one visible, one publishable outside the sources, one private
	// audience outside the sources, one restricted scope, one binding-type
	// target, one without an approved revision, one with a missing block, one in
	// a later archived Space, one in a foreign Project.
	targetBody := kdoc(
		map[string]any{"type": "heading", "id": "t33-target-heading", "attrs": map[string]any{"level": float64(2)}, "content": []any{map[string]any{"type": "text", "text": "Target heading"}}},
		paragraph("t33-target-block", "Frozen target text"),
	)
	seed("t33doc_target", "t33pub", "en", "Visible Target", "Public", targetBody)
	seed("t33doc_hidden", "t33pub", "en", "Hidden Target", "Public", kdoc(paragraph("t33-hidden-block", "hidden")))
	seed("t33doc_outside", "t33extra", "en", "Outside Target", "Public", kdoc(paragraph("t33-out-block", "Outside frozen text")))
	seed("t33doc_private", "t33extra", "en", "Private Audience Target", "Customer", kdoc(paragraph("t33-private-block", "Private frozen text")))
	seed("t33doc_restricted", "t33priv", "en", "Restricted Target", "Public", kdoc(paragraph("t33-restricted-block", "Restricted frozen text")))
	seed("t33doc_binding", "t33extra", "en", "Binding Target", "Public", kdoc(
		map[string]any{"type": "paragraph", "id": "t33-bind-block", "content": []any{
			map[string]any{"type": "text", "text": "binding block"},
			map[string]any{"type": "image", "id": "t33-bind-image", "attrs": map[string]any{"assetId": "t33asset"}},
		}},
	))
	seed("t33doc_no_approved", "t33extra", "en", "Unapproved Target", "Public", kdoc(paragraph("t33-unapproved-block", "draft only")))
	seed("t33doc_missing_block", "t33extra", "en", "Missing Block Target", "Public", kdoc(paragraph("t33-other-block", "other block")))
	seed("t33doc_archived_space", "t33arch", "en", "Archived Space Target", "Public", kdoc(paragraph("t33-archived-block", "archived space text")))
	seed("t33doc_foreign", "t33foreignspace", "en", "Foreign Secret Title", "Public", kdoc(paragraph("t33-foreign-block", "foreign text")))
	approveFirst("t33doc_target", "en")
	approveFirst("t33doc_outside", "en")
	approveFirst("t33doc_private", "en")
	approveFirst("t33doc_restricted", "en")
	approveFirst("t33doc_binding", "en")
	approveFirst("t33doc_missing_block", "en")
	approveFirst("t33doc_archived_space", "en")
	approveFirst("t33doc_foreign", "en")
	exec(`INSERT INTO assets(id,project_id,name) VALUES('t33asset','t33proj','Binding asset');
		INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES('t33asset',1,'t33/asset','image/png',3,repeat('a',64));`)

	sourceBody := kdoc(
		paragraph("t33-self-block", "Self anchor block"),
		anchorLink("t33-p-anchor-ok", "#t33-self-block", "jump inside"),
		anchorLink("t33-p-anchor-missing", "#t33-missing-anchor", "dangling anchor"),
		inline("t33-p-visible", "visible link", documentLink("t33-occ-visible", "t33doc_target", "t33-target-block")),
		inline("t33-p-hidden", "hidden link", documentLink("t33-occ-hidden", "t33doc_hidden", "")),
		inline("t33-p-foreign", "foreign link", documentLink("t33-occ-foreign", "t33doc_foreign", "t33-foreign-block")),
		documentRef("t33-ref-visible", "t33doc_target", "t33-target-block"),
		documentRef("t33-ref-outside", "t33doc_outside", "t33-out-block"),
		documentRef("t33-ref-private", "t33doc_private", "t33-private-block"),
		documentRef("t33-ref-restricted", "t33doc_restricted", "t33-restricted-block"),
		documentRef("t33-ref-binding", "t33doc_binding", "t33-bind-block"),
		documentRef("t33-ref-no-approved", "t33doc_no_approved", "t33-unapproved-block"),
		documentRef("t33-ref-missing-block", "t33doc_missing_block", "t33-nope"),
		documentRef("t33-ref-archived", "t33doc_archived_space", "t33-archived-block"),
		documentRef("t33-ref-foreign", "t33doc_foreign", "t33-foreign-block"),
	)
	seed("t33doc_source", "t33pub", "en", "Source Guide", "Public", sourceBody)
	approveFirst("t33doc_source", "en")
	exec(`UPDATE spaces SET lifecycle='archived' WHERE id='t33arch';`)

	status, _, created := request("t33admin", "POST", "/projects/t33proj/sites", map[string]any{
		"name": "T33 Links", "template": "help-center", "ownerUserId": "t33admin",
	}, nil)
	want(status, created, 201, "")
	site := created["siteId"].(string)
	base := "/sites/" + site
	_, siteTag, siteRead := request("t33admin", "GET", base, nil, nil)
	draft := siteRead["draft"].(map[string]any)
	draft["enabledLocales"] = []string{"en"}
	draft["missingLocalePolicy"] = "hide"
	draft["accessMode"] = "public"
	status, _, saved := request("t33admin", "PUT", base+"/draft", draft, map[string]string{"If-Match": siteTag})
	want(status, saved, 200, "")
	_, sourcesTag, _ := request("t33admin", "GET", base+"/sources", nil, nil)
	status, _, replaced := request("t33admin", "PUT", base+"/sources", map[string]any{"sources": []map[string]any{
		{"kind": "space", "label": "Public", "spaceId": "t33pub", "rootNodeId": nil},
	}}, map[string]string{"If-Match": sourcesTag})
	want(status, replaced, 200, "")

	// ---- Audience risk covers an available excerpt target outside sources ---
	status, _, unconfirmed := request("t33admin", "POST", base+"/publications", map[string]any{}, nil)
	want(status, unconfirmed, 422, "VALIDATION_FAILED")
	issues, _ := unconfirmed["errors"].([]any)
	if len(issues) != 1 || issues[0].(map[string]any)["pointer"] != "/documents/t33doc_private/audience" {
		t.Fatalf("unconfirmed excerpt audience must block the snapshot: %v", unconfirmed)
	}
	status, _, risk := request("t33admin", "GET", base+"/audience-risk", nil, nil)
	want(status, risk, 200, "")
	sawPrivate := false
	for _, raw := range risk["flagged"].([]any) {
		exposure := raw.(map[string]any)
		if exposure["documentId"] == "t33doc_private" && exposure["audience"] == "Customer" {
			sawPrivate = true
		}
	}
	if !sawPrivate {
		t.Fatalf("excerpt target missing from the Audience risk report: %v", risk)
	}
	status, _, confirmed := request("t33admin", "POST", base+"/audience-risk", map[string]any{
		"covered": []map[string]any{{"documentId": "t33doc_private", "audience": "Customer"}},
	}, nil)
	want(status, confirmed, 201, "")

	// ---- Snapshot: V2, frozen excerpts and non-blocking degradation ---------
	status, _, snapshot := request("t33admin", "POST", base+"/publications", map[string]any{}, nil)
	want(status, snapshot, 201, "")
	publication := snapshot["publicationId"].(string)
	summary := snapshot["summary"].(map[string]any)
	linkSummary := summary["documentLinks"].(map[string]any)
	if linkSummary["resolved"] != float64(1) || linkSummary["textOnly"] != float64(2) || linkSummary["anchorMissing"] != float64(1) {
		t.Fatalf("document link summary wrong: %v", linkSummary)
	}
	excerptSummary := summary["excerpts"].(map[string]any)
	if excerptSummary["total"] != float64(9) || excerptSummary["available"] != float64(3) ||
		excerptSummary["unavailable"] != float64(4) || excerptSummary["bindingUnsupported"] != float64(1) ||
		excerptSummary["scopeRestricted"] != float64(1) || excerptSummary["outsideSources"] != float64(2) ||
		excerptSummary["audienceRisk"] != float64(1) {
		t.Fatalf("excerpt summary wrong: %v", excerptSummary)
	}
	status, _, detail := request("t33admin", "GET", base+"/publications/"+publication, nil, nil)
	want(status, detail, 200, "")
	manifest := detail["manifest"].(map[string]any)
	if manifest["version"] != float64(3) {
		t.Fatalf("new publications must be V3: %v", manifest["version"])
	}
	if _, hasPV := manifest["productVersion"]; hasPV {
		t.Fatalf("V3 manifest must not contain productVersion: %v", manifest["productVersion"])
	}
	excerpts := manifest["excerpts"].([]any)
	if len(excerpts) != 9 {
		t.Fatalf("want nine frozen excerpts got %d", len(excerpts))
	}
	bySource := map[string]map[string]any{}
	for _, raw := range excerpts {
		entry := raw.(map[string]any)
		bySource[entry["sourceBlockId"].(string)] = entry
	}
	visible := bySource["t33-ref-visible"]
	if visible["available"] != true {
		t.Fatalf("visible excerpt unavailable: %v", visible)
	}
	visibleTarget := visible["target"].(map[string]any)
	if visibleTarget["documentId"] != "t33doc_target" || visibleTarget["revision"] != float64(1) ||
		visibleTarget["blockId"] != "t33-target-block" {
		t.Fatalf("visible excerpt target wrong: %v", visibleTarget)
	}
	if content, _ := json.Marshal(visibleTarget["content"]); !strings.Contains(string(content), "Frozen target text") {
		t.Fatalf("visible excerpt content not frozen: %s", content)
	}
	outside := bySource["t33-ref-outside"]
	if outside["available"] != true {
		t.Fatalf("outside-source excerpt must stay available: %v", outside)
	}
	private := bySource["t33-ref-private"]
	if private["available"] != true {
		t.Fatalf("private-audience excerpt must stay available under confirmation: %v", private)
	}
	for _, id := range []string{"t33-ref-restricted", "t33-ref-binding", "t33-ref-no-approved", "t33-ref-missing-block", "t33-ref-archived", "t33-ref-foreign"} {
		entry := bySource[id]
		if entry == nil || entry["available"] != false {
			t.Fatalf("excerpt %s must be target-less unavailable: %v", id, entry)
		}
		if _, hasTarget := entry["target"]; hasTarget {
			t.Fatalf("unavailable excerpt %s leaked a target: %v", id, entry)
		}
	}
	// Bindings exist only for resolved targets; dangling links stay text.
	sourceEntry := map[string]any{}
	for _, raw := range manifest["documents"].([]any) {
		entry := raw.(map[string]any)
		if entry["documentId"] == "t33doc_source" {
			sourceEntry = entry
		}
	}
	bindings := sourceEntry["bindings"].(map[string]any)["documents"].([]any)
	if len(bindings) != 2 {
		t.Fatalf("want two resolved document bindings got %v", bindings)
	}
	bound := map[string]map[string]any{}
	for _, raw := range bindings {
		binding := raw.(map[string]any)
		bound[binding["blockId"].(string)+"/"+fmt.Sprint(binding["occurrenceId"])] = binding
	}
	if bound["t33-p-visible/t33-occ-visible"] == nil || bound["t33-ref-visible/<nil>"] == nil {
		t.Fatalf("resolved bindings missing: %v", bound)
	}
	// Diagnostics are masked and locatable.
	diagnostics := detail["referenceDiagnostics"].([]any)
	if len(diagnostics) != 10 {
		t.Fatalf("want ten diagnostics got %d: %v", len(diagnostics), diagnostics)
	}
	rawDetail, _ := json.Marshal(detail)
	if strings.Contains(string(rawDetail), "Foreign Secret Title") {
		t.Fatalf("unreadable target title leaked: %s", rawDetail)
	}
	reasons := map[string]int{}
	for _, raw := range diagnostics {
		item := raw.(map[string]any)
		reason := item["reason"].(string)
		reasons[reason]++
		if item["reason"] == "target_unavailable" {
			if _, hasTarget := item["targetDocumentId"]; hasTarget {
				t.Fatalf("masked diagnostic carried a target identity: %v", item)
			}
		}
	}
	for reason, count := range map[string]int{
		"excerpt_outside_sources": 1, "excerpt_audience_risk": 1, "excerpt_scope_restricted": 1,
		"excerpt_binding_unsupported": 1, "target_unapproved": 2, "anchor_missing": 1,
		"target_archived": 1, "target_unavailable": 2,
	} {
		if reasons[reason] != count {
			t.Fatalf("diagnostic reason %s: want %d got %d (%v)", reason, count, reasons[reason], reasons)
		}
	}

	// ---- Build warnings and automatic activation ---------------------------
	status, _, build := request("t33admin", "POST", "/sites/"+site+"/publications/"+publication+"/builds", map[string]any{"retryOf": nil}, nil)
	want(status, build, 201, "")
	buildID := build["buildId"].(string)
	warnings := build["warnings"].([]any)
	wantWarnings := map[string]bool{
		"document_link_text_only": false, "anchor_missing": false, "excerpt_outside_sources": false,
		"excerpt_scope_restricted": false, "excerpt_unavailable": false,
		"excerpt_binding_unsupported": false, "excerpt_audience_risk": false,
	}
	for _, raw := range warnings {
		if _, ok := wantWarnings[raw.(string)]; ok {
			wantWarnings[raw.(string)] = true
		}
	}
	for warning, seen := range wantWarnings {
		if !seen {
			t.Fatalf("build warning %s missing from %v", warning, warnings)
		}
	}
	runBuild(buildID)
	if state := scalar(`SELECT state FROM publication_builds WHERE id=$1`, buildID); state != "succeeded" {
		t.Fatalf("degraded snapshot build must succeed, got %s", state)
	}
	status, _, auto := request("t33admin", "POST", "/sites/"+site+"/publications/"+publication+"/builds-with-activation", map[string]any{"autoActivate": true, "retryOf": nil}, nil)
	want(status, auto, 201, "")
	runBuild(auto["buildId"].(string))
	if status := scalar(`SELECT status FROM publication_build_intents WHERE id=$1`, auto["buildId"].(string)); status != "warnings" {
		t.Fatalf("warnings must disable automatic activation, got %s", status)
	}

	// ---- Explicit activation and the anonymous reader ----------------------
	status, _, activation := request("t33admin", "GET", "/sites/"+site+"/builds/"+buildID+"/activation", nil, nil)
	want(status, activation, 200, "")
	status, _, activated := request("t33admin", "POST", "/sites/"+site+"/builds/"+buildID+"/activation", map[string]any{
		"confirmed": true, "comparisonToken": activation["comparisonToken"],
	}, nil)
	want(status, activated, 201, "")
	public, e := http.Get(server.URL + "/api/v1/public/sites/" + site + "/publication")
	if e != nil {
		t.Fatal(e)
	}
	defer public.Body.Close()
	rawPublic, _ := io.ReadAll(public.Body)
	if public.StatusCode != 200 {
		t.Fatalf("public reader status %d: %s", public.StatusCode, rawPublic)
	}
	var readerBody map[string]any
	if e = json.Unmarshal(rawPublic, &readerBody); e != nil {
		t.Fatal(e)
	}
	readerManifest, _ := readerBody["manifest"].(map[string]any)
	if readerManifest["version"] != float64(3) {
		t.Fatalf("reader did not receive V3: %v", readerManifest["version"])
	}
	if _, hasPV := readerManifest["productVersion"]; hasPV {
		t.Fatalf("reader V3 manifest must not contain productVersion: %v", readerManifest["productVersion"])
	}
	if _, leaked := readerBody["links"]; leaked {
		t.Fatal("anonymous reader envelope must not carry cross-site links")
	}

	// ---- Frozen snapshot survives later target edits -----------------------
	before := scalar(`SELECT md5(manifest::text) FROM publications WHERE id=$1`, publication)
	approve("t33doc_target", "en", kdoc(paragraph("t33-target-block", "Changed target text")))
	after := scalar(`SELECT md5(manifest::text) FROM publications WHERE id=$1`, publication)
	if before != after {
		t.Fatal("later approvals must not rewrite an existing snapshot")
	}
	status, _, reread := request("t33admin", "GET", base+"/publications/"+publication, nil, nil)
	want(status, reread, 200, "")
	frozen := map[string]any{}
	for _, raw := range reread["manifest"].(map[string]any)["excerpts"].([]any) {
		entry := raw.(map[string]any)
		if entry["sourceBlockId"] == "t33-ref-visible" {
			frozen = entry["target"].(map[string]any)
		}
	}
	if frozen["revision"] != float64(1) {
		t.Fatalf("snapshot must keep the original revision: %v", frozen)
	}
	if content, _ := json.Marshal(frozen["content"]); !strings.Contains(string(content), "Frozen target text") {
		t.Fatalf("snapshot content changed after approval: %s", content)
	}

	// ---- Adding the restricted Space makes its excerpt available -----------
	_, sourcesTag2, _ := request("t33admin", "GET", base+"/sources", nil, nil)
	status, _, replaced2 := request("t33admin", "PUT", base+"/sources", map[string]any{"sources": []map[string]any{
		{"kind": "space", "label": "Public", "spaceId": "t33pub", "rootNodeId": nil},
		{"kind": "space", "label": "Private", "spaceId": "t33priv", "rootNodeId": nil},
	}}, map[string]string{"If-Match": sourcesTag2})
	want(status, replaced2, 200, "")
	status, _, second := request("t33admin", "POST", base+"/publications", map[string]any{}, nil)
	want(status, second, 201, "")
	status, _, secondDetail := request("t33admin", "GET", base+"/publications/"+second["publicationId"].(string), nil, nil)
	want(status, secondDetail, 200, "")
	restrictedAvailable := false
	for _, raw := range secondDetail["manifest"].(map[string]any)["excerpts"].([]any) {
		entry := raw.(map[string]any)
		if entry["sourceBlockId"] == "t33-ref-restricted" && entry["available"] == true {
			restrictedAvailable = true
			if target := entry["target"].(map[string]any); target["documentId"] != "t33doc_restricted" || target["blockId"] != "t33-restricted-block" {
				t.Fatalf("restricted excerpt target wrong: %v", target)
			}
		}
	}
	if !restrictedAvailable {
		t.Fatalf("explicit source listing must unfreeze the restricted excerpt: %s", secondDetail["manifest"])
	}

	// ---- V1 manifests stay readable and buildable --------------------------
	v1Manifest := map[string]any{
		"schema": "publication", "version": 1, "publicationId": "t33v1pub",
		"site":           map[string]any{"siteId": site, "projectId": "t33proj", "name": "T33 Links", "access": map[string]any{"mode": "public"}},
		"theme":          map[string]any{"name": "help-center", "tokens": map[string]any{"primaryColor": "#111111", "backgroundColor": "#FFFFFF", "textColor": "#000000", "fontFamily": "system-sans"}},
		"locales":        map[string]any{"default": "en", "targets": []string{"en"}, "missingTranslation": "hide"},
		"productVersion": nil,
		"navigation":     []any{},
		"documents":      []any{},
		"snippets":       []any{},
		"faqs":           []any{},
		"apis":           []any{},
		"assets":         []any{},
		"resolution":     map[string]any{"hidden": []any{}, "archivedSpaces": []any{}},
	}
	rawV1, _ := json.Marshal(v1Manifest)
	exec(`INSERT INTO publications(id,site_id,project_id,snapshot_no,manifest,effective_theme,summary,created_by,metadata_version)
		SELECT 't33v1pub',$1::core_id,'t33proj',(SELECT COALESCE(MAX(snapshot_no),0)+1 FROM publications WHERE site_id=$1::core_id),$2::jsonb,effective_theme,'{}'::jsonb,'t33admin','t33v1'
		FROM publications WHERE id=$3`, site, string(rawV1), publication)
	status, _, v1Build := request("t33admin", "POST", "/sites/"+site+"/publications/t33v1pub/builds", map[string]any{"retryOf": nil}, nil)
	want(status, v1Build, 201, "")
	runBuild(v1Build["buildId"].(string))
	if state := scalar(`SELECT state FROM publication_builds WHERE id=$1`, v1Build["buildId"].(string)); state != "succeeded" {
		t.Fatalf("historical V1 manifest must still build, got %s", state)
	}
	status, _, v1Detail := request("t33admin", "GET", base+"/publications/t33v1pub", nil, nil)
	want(status, v1Detail, 200, "")
	if v1Detail["manifest"].(map[string]any)["version"] != float64(1) {
		t.Fatalf("V1 manifest was rewritten: %v", v1Detail["manifest"])
	}
	if items, _ := v1Detail["referenceDiagnostics"].([]any); len(items) != 0 {
		t.Fatalf("historical V1 publication must read an empty diagnostic page: %v", items)
	}

	// ---- Current-content health distinguishes excerpt binding blocks -------
	status, _, health := request("t33admin", "GET", "/documents/t33doc_source/health", nil, nil)
	want(status, health, 200, "")
	sawBindingUnsupported := false
	for _, raw := range health["contexts"].([]any) {
		context := raw.(map[string]any)
		for _, issueRaw := range context["issues"].([]any) {
			issue := issueRaw.(map[string]any)
			if issue["blockId"] == "t33-ref-binding" && issue["reason"] == "excerpt_binding_unsupported" {
				sawBindingUnsupported = true
			}
		}
	}
	if !sawBindingUnsupported {
		t.Fatalf("current-content health must report the binding-type excerpt block: %v", health)
	}
}
