package server

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/storage"
	"github.com/jacktea/DocFabric/backend/internal/worker"
)

func TestPublicationMultiTypeDocumentsIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for disposable real PostgreSQL + RustFS + HTTP")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()

	storeCfg, err := storage.LoadConfig(os.LookupEnv)
	if err != nil {
		t.Fatal(err)
	}
	store := storage.New(storeCfg)

	exec := func(sql string, args ...any) {
		t.Helper()
		if _, e := pool.Exec(ctx, sql, args...); e != nil {
			t.Fatal(e)
		}
	}
	scalar := func(sql string, args ...any) string {
		t.Helper()
		var out string
		if e := pool.QueryRow(ctx, sql, args...).Scan(&out); e != nil {
			t.Fatalf("%s: %v", sql, e)
		}
		return out
	}

	exec(`INSERT INTO organizations(id,name) VALUES('pmto','PMT Org'),('pmtfo','PMT Foreign Org');
 INSERT INTO users(id,display_name) VALUES
  ('pmta','PMT Admin'),('pmte','PMT Editor'),('pmtr','PMT Reviewer'),('pmtv','PMT Viewer'),('pmtf','PMT Foreign');
 INSERT INTO organization_memberships VALUES
  ('pmto','pmta','administrator'),('pmto','pmte','editor'),('pmto','pmtr','reviewer'),('pmto','pmtv','viewer'),('pmtfo','pmtf','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,lifecycle,metadata_version) VALUES
  ('pmtp','pmto','PMT Project','en','active','pmtp1'),
  ('pmtfp','pmtfo','PMT Foreign Project','en','active','pmtfp1');
 INSERT INTO project_memberships VALUES
  ('pmtp','pmta','administrator'),('pmtp','pmte','editor'),('pmtp','pmtr','reviewer'),('pmtp','pmtv','viewer'),('pmtfp','pmtf','administrator');
 INSERT INTO spaces(id,project_id,name,default_locale,default_audience,lifecycle) VALUES
  ('pmts_pub','pmtp','Public Space','en','Public','active'),
  ('pmts_cust','pmtp','Customer Space','en','Customer','active');`)

	tokens := map[string]string{}
	for _, user := range []string{"pmta", "pmte", "pmtr", "pmtv", "pmtf"} {
		token := "pmt-token-" + user + strings.Repeat("x", 36)
		tokens[user] = token
		hash := sha256.Sum256([]byte(token))
		exec("INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')", hex.EncodeToString(hash[:]), user)
	}

	srv := httptest.NewServer(NewRouter(pool, core.NewWithStorage(pool, store).WithInlineDocumentLinks(true)))
	defer srv.Close()
	client := &http.Client{Timeout: 30 * time.Second}

	padKey := func(k string) string {
		if len(k) >= 16 {
			return k
		}
		return k + strings.Repeat("0", 16-len(k))
	}

	type resp struct {
		status int
		etag   string
		header http.Header
		raw    []byte
		body   map[string]any
	}
	doReq := func(method, path, user, body string, headers map[string]string) resp {
		t.Helper()
		var reader io.Reader
		if body != "" {
			reader = strings.NewReader(body)
		}
		req, err := http.NewRequest(method, srv.URL+"/api/v1"+path, reader)
		if err != nil {
			t.Fatal(err)
		}
		if user != "" {
			req.Header.Set("Authorization", "Bearer "+tokens[user])
		}
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		for k, v := range headers {
			if strings.EqualFold(k, "Idempotency-Key") {
				v = padKey(v)
			}
			req.Header.Set(k, v)
		}
		r, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer r.Body.Close()
		raw, _ := io.ReadAll(r.Body)
		out := resp{status: r.StatusCode, etag: r.Header.Get("ETag"), header: r.Header.Clone(), raw: raw}
		if len(raw) > 0 && strings.Contains(r.Header.Get("Content-Type"), "json") {
			_ = json.Unmarshal(raw, &out.body)
		}
		return out
	}

	uploadFile := func(spaceID, filename string, payload []byte, idem string) resp {
		t.Helper()
		var buf bytes.Buffer
		mw := multipart.NewWriter(&buf)
		fw, err := mw.CreateFormFile("file", filename)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := fw.Write(payload); err != nil {
			t.Fatal(err)
		}
		_ = mw.Close()
		req, err := http.NewRequest(http.MethodPost, srv.URL+"/api/v1/spaces/"+spaceID+"/files", &buf)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer "+tokens["pmte"])
		req.Header.Set("Content-Type", mw.FormDataContentType())
		req.Header.Set("Idempotency-Key", padKey(idem))
		r, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer r.Body.Close()
		raw, _ := io.ReadAll(r.Body)
		out := resp{status: r.StatusCode, etag: r.Header.Get("ETag"), header: r.Header.Clone(), raw: raw}
		_ = json.Unmarshal(raw, &out.body)
		return out
	}

	uploadNewVersion := func(docID, filename string, payload []byte, note, ifMatch, idem string) resp {
		t.Helper()
		var buf bytes.Buffer
		mw := multipart.NewWriter(&buf)
		fw, err := mw.CreateFormFile("file", filename)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := fw.Write(payload); err != nil {
			t.Fatal(err)
		}
		if note != "" {
			_ = mw.WriteField("note", note)
		}
		_ = mw.Close()
		req, err := http.NewRequest(http.MethodPost, srv.URL+"/api/v1/documents/"+docID+"/file/versions", &buf)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer "+tokens["pmte"])
		req.Header.Set("Content-Type", mw.FormDataContentType())
		req.Header.Set("If-Match", ifMatch)
		req.Header.Set("Idempotency-Key", padKey(idem))
		r, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer r.Body.Close()
		raw, _ := io.ReadAll(r.Body)
		out := resp{status: r.StatusCode, etag: r.Header.Get("ETag"), header: r.Header.Clone(), raw: raw}
		_ = json.Unmarshal(raw, &out.body)
		return out
	}

	approveFile := func(docID string, version int, tag string) {
		t.Helper()
		edSub := doReq("GET", "/documents/"+docID+"/file/editorial", "pmte", "", nil)
		if edSub.status != 200 {
			t.Fatalf("get file editorial for submit %s: %d %s", docID, edSub.status, edSub.raw)
		}
		sub := doReq("POST", "/documents/"+docID+"/file/editorial", "pmte", fmt.Sprintf(`{"action":"submit","version":%d,"expectedApprovedVersion":null}`, version), map[string]string{"If-Match": edSub.etag, "Idempotency-Key": tag + "-sub"})
		if sub.status != 200 {
			t.Fatalf("submit file %s: %d %s", docID, sub.status, sub.raw)
		}
		edApp := doReq("GET", "/documents/"+docID+"/file/editorial", "pmtr", "", nil)
		if edApp.status != 200 {
			t.Fatalf("get file editorial for approve %s: %d %s", docID, edApp.status, edApp.raw)
		}
		app := doReq("POST", "/documents/"+docID+"/file/editorial", "pmtr", fmt.Sprintf(`{"action":"approve","version":%d,"expectedApprovedVersion":null}`, version), map[string]string{"If-Match": edApp.etag, "Idempotency-Key": tag + "-app"})
		if app.status != 200 {
			t.Fatalf("approve file %s: %d %s", docID, app.status, app.raw)
		}
	}

	makePNG := func() []byte {
		img := image.NewRGBA(image.Rect(0, 0, 8, 8))
		img.Set(0, 0, color.RGBA{R: 20, G: 120, B: 220, A: 255})
		var b bytes.Buffer
		if err := png.Encode(&b, img); err != nil {
			t.Fatal(err)
		}
		return b.Bytes()
	}

	// 1. Upload & approve PDF v1, then upload unapproved v2 (must never leak).
	pdfV1 := []byte("%PDF-1.4\n1 0 obj<<>>endobj\n" + strings.Repeat("APPROVED-V1-CONTENT\n", 10) + "%%EOF\n")
	pdfV2 := []byte("%PDF-1.4\n1 0 obj<<>>endobj\n" + strings.Repeat("UNAPPROVED-V2-LEAK\n", 10) + "%%EOF\n")
	pdfUp := uploadFile("pmts_pub", "manual.pdf", pdfV1, "pmt-pdf-upload-0001")
	if pdfUp.status != 201 {
		t.Fatalf("upload pdf: %d %s", pdfUp.status, pdfUp.raw)
	}
	pdfDocID := pdfUp.body["documentId"].(string)
	approveFile(pdfDocID, 1, "pmt-pdf-v1-key")
	pdfMeta := doReq("GET", "/documents/"+pdfDocID, "pmte", "", nil)
	if r := uploadNewVersion(pdfDocID, "manual.pdf", pdfV2, "draft update", pdfMeta.etag, "pmt-pdf-upload-0002"); r.status != 201 {
		t.Fatalf("upload pdf v2: %d %s", r.status, r.raw)
	}

	// 2. Upload & approve an HTML file (forced attachment + sandbox) and a draft-only file (must be omitted).
	htmlBytes := []byte("<!doctype html><script>alert(1)</script>")
	htmlUp := uploadFile("pmts_pub", "widget.html", htmlBytes, "pmt-html-upload-0001")
	if htmlUp.status != 201 {
		t.Fatalf("upload html: %d %s", htmlUp.status, htmlUp.raw)
	}
	htmlDocID := htmlUp.body["documentId"].(string)
	approveFile(htmlDocID, 1, "pmt-html-v1-key")

	draftOnlyUp := uploadFile("pmts_pub", "secret-draft.pdf", []byte("%PDF-1.4\nSECRET\n%%EOF\n"), "pmt-draft-upload-0001")
	if draftOnlyUp.status != 201 {
		t.Fatalf("upload draft pdf: %d %s", draftOnlyUp.status, draftOnlyUp.raw)
	}
	draftFileID := draftOnlyUp.body["documentId"].(string)

	// 3. Create & approve standalone board with extractedText & PNG, then mutate draft (must not leak).
	boardCreate := doReq("POST", "/spaces/pmts_pub/boards", "pmte", `{"title":"Arch Topology"}`, map[string]string{"Idempotency-Key": "pmt-board-create-0001"})
	if boardCreate.status != 201 {
		t.Fatalf("create board: %d %s", boardCreate.status, boardCreate.raw)
	}
	boardID := boardCreate.body["documentId"].(string)
	boardGet := doReq("GET", "/documents/"+boardID+"/board", "pmte", "", nil)
	if boardGet.status != 200 {
		t.Fatalf("get board draft: %d %s", boardGet.status, boardGet.raw)
	}
	svgApproved := `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100"><text>GatewayService</text></svg>`
	schemaApproved := `{"schemaVersion":1,"elements":[{"id":"e1","type":"rect","label":"GatewayService"}],"edges":[]}`
	draftSave := doReq("PUT", "/documents/"+boardID+"/board/draft", "pmte",
		fmt.Sprintf(`{"title":"Arch Topology","schemaJson":%q,"svgContent":%q,"widthPx":100,"heightPx":100}`, schemaApproved, svgApproved),
		map[string]string{"If-Match": boardGet.etag})
	if draftSave.status != 200 {
		t.Fatalf("save board draft: %d %s", draftSave.status, draftSave.raw)
	}
	pngB64 := base64.StdEncoding.EncodeToString(makePNG())
	snapBoard := doReq("POST", "/documents/"+boardID+"/board/versions", "pmte",
		fmt.Sprintf(`{"note":"v1 approved","pngBase64":%q}`, pngB64),
		map[string]string{"Idempotency-Key": "pmt-board-snap-0001"})
	if snapBoard.status != 201 {
		t.Fatalf("snapshot board: %d %s", snapBoard.status, snapBoard.raw)
	}
	boardEdSub := doReq("GET", "/documents/"+boardID+"/board/editorial", "pmte", "", nil)
	boardSub := doReq("POST", "/documents/"+boardID+"/board/editorial", "pmte", `{"action":"submit","version":1}`, map[string]string{"If-Match": boardEdSub.etag, "Idempotency-Key": "pmt-board-sub-0001"})
	if boardSub.status != 200 {
		t.Fatalf("submit board: %d %s", boardSub.status, boardSub.raw)
	}
	boardEdApp := doReq("GET", "/documents/"+boardID+"/board/editorial", "pmtr", "", nil)
	boardApp := doReq("POST", "/documents/"+boardID+"/board/editorial", "pmtr", `{"action":"approve","version":1}`, map[string]string{"If-Match": boardEdApp.etag, "Idempotency-Key": "pmt-board-app-0001"})
	if boardApp.status != 200 {
		t.Fatalf("approve board: %d %s", boardApp.status, boardApp.raw)
	}
	// Mutate board draft after approval — must never leak to publication.
	svgDraft := `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100"><text>LEAKED_DRAFT</text></svg>`
	boardGet2 := doReq("GET", "/documents/"+boardID+"/board", "pmte", "", nil)
	if r := doReq("PUT", "/documents/"+boardID+"/board/draft", "pmte",
		fmt.Sprintf(`{"title":"Arch Topology Draft","schemaJson":%q,"svgContent":%q,"widthPx":100,"heightPx":100}`, schemaApproved, svgDraft),
		map[string]string{"If-Match": boardGet2.etag}); r.status != 200 {
		t.Fatalf("mutate board draft: %d %s", r.status, r.raw)
	}

	// 4. Create KDoc with inline documentLink to pdfDocID and boardID.
	kdocBody := map[string]any{
		"locale": "en", "title": "Overview", "audience": "Public",
		"body": map[string]any{
			"schema": "kdoc", "version": 1, "type": "document",
			"content": []any{
				map[string]any{
					"type": "paragraph", "id": "p-links",
					"content": []any{
						map[string]any{"type": "text", "text": "Read "},
						map[string]any{"type": "text", "text": "Manual", "marks": []any{
							map[string]any{"type": "documentLink", "attrs": map[string]any{"occurrenceId": "occ-pdf", "documentId": pdfDocID}},
						}},
						map[string]any{"type": "text", "text": " and "},
						map[string]any{"type": "text", "text": "Topology", "marks": []any{
							map[string]any{"type": "documentLink", "attrs": map[string]any{"occurrenceId": "occ-brd", "documentId": boardID}},
						}},
					},
				},
			},
		},
	}
	kdocJSON, _ := json.Marshal(kdocBody)
	kdocRes := doReq("POST", "/spaces/pmts_pub/documents", "pmta", string(kdocJSON), map[string]string{"Idempotency-Key": "pmt-kdoc-create-0001"})
	if kdocRes.status != 201 {
		t.Fatalf("create kdoc: %d %s", kdocRes.status, kdocRes.raw)
	}
	kdocID := kdocRes.body["documentId"].(string)
	draftKdoc := doReq("GET", "/documents/"+kdocID+"/draft?locale=en", "pmta", "", nil)
	revRes := doReq("POST", "/documents/"+kdocID+"/revisions?locale=en", "pmta",
		fmt.Sprintf(`{"expectedWorkingCopyVersion":%q,"expectedApprovedRevision":null}`, draftKdoc.body["workingCopyVersion"].(string)),
		map[string]string{"Idempotency-Key": "pmt-kdoc-rev-0001"})
	if revRes.status != 201 {
		t.Fatalf("create kdoc rev: %d %s", revRes.status, revRes.raw)
	}
	edKdoc := doReq("GET", "/documents/"+kdocID+"/editorial?locale=en", "pmta", "", nil)
	subKdoc := doReq("POST", "/documents/"+kdocID+"/editorial?locale=en", "pmta", `{"action":"submit","revision":1,"expectedApprovedRevision":null}`, map[string]string{"If-Match": edKdoc.etag, "Idempotency-Key": "pmt-kdoc-sub-0001"})
	if subKdoc.status != 200 {
		t.Fatalf("submit kdoc: %d %s", subKdoc.status, subKdoc.raw)
	}
	edKdoc2 := doReq("GET", "/documents/"+kdocID+"/editorial?locale=en", "pmta", "", nil)
	appKdoc := doReq("POST", "/documents/"+kdocID+"/editorial?locale=en", "pmta", `{"action":"approve","revision":1,"expectedApprovedRevision":null,"reason":"approve overview"}`, map[string]string{"If-Match": edKdoc2.etag, "Idempotency-Key": "pmt-kdoc-app-0001"})
	if appKdoc.status != 200 {
		t.Fatalf("approve kdoc: %d %s", appKdoc.status, appKdoc.raw)
	}

	// 5. Create public site (default includeNonKdocFiles=true), enable two locales (en, zh-CN), verify switch validation.
	siteRes := doReq("POST", "/projects/pmtp/sites", "pmta", `{"name":"PMT Public","template":"help-center","ownerUserId":"pmta"}`, map[string]string{"Idempotency-Key": "pmt-site-create-0001"})
	if siteRes.status != 201 {
		t.Fatalf("create site: %d %s", siteRes.status, siteRes.raw)
	}
	siteID := siteRes.body["siteId"].(string)
	if got, ok := siteRes.body["draft"].(map[string]any)["includeNonKdocFiles"].(bool); !ok || !got {
		t.Fatalf("expected default includeNonKdocFiles=true, got %v", siteRes.body["draft"])
	}
	// Reject non-boolean includeNonKdocFiles.
	badDraft := doReq("PUT", "/sites/"+siteID+"/draft", "pmta", `{"name":"PMT Public","description":"","basePath":"/","canonicalUrl":"","defaultLocale":"en","enabledLocales":["en"],"missingLocalePolicy":"hide","fallbackLocale":null,"accessMode":"public","themePreset":"help-center","includeNonKdocFiles":"yes"}`, map[string]string{"If-Match": siteRes.etag})
	if badDraft.status != 422 {
		t.Fatalf("expected 422 for non-boolean includeNonKdocFiles, got %d %s", badDraft.status, badDraft.raw)
	}
	// Omitting includeNonKdocFiles defaults back to true and enables multi-locale.
	multiLocale := doReq("PUT", "/sites/"+siteID+"/draft", "pmta", `{"name":"PMT Public","description":"","basePath":"/","canonicalUrl":"","defaultLocale":"en","enabledLocales":["en","zh-CN"],"missingLocalePolicy":"hide","fallbackLocale":null,"accessMode":"public","themePreset":"help-center"}`, map[string]string{"If-Match": siteRes.etag})
	if multiLocale.status != 200 || multiLocale.body["draft"].(map[string]any)["includeNonKdocFiles"] != true {
		t.Fatalf("omitting includeNonKdocFiles should default to true: %d %s", multiLocale.status, multiLocale.raw)
	}
	_ = multiLocale.etag
	// Configure source = pmts_pub
	src := doReq("GET", "/sites/"+siteID+"/sources", "pmta", "", nil)
	if r := doReq("PUT", "/sites/"+siteID+"/sources", "pmta", `{"sources":[{"kind":"space","label":"Public","spaceId":"pmts_pub","rootNodeId":null}]}`, map[string]string{"If-Match": src.etag}); r.status != 200 {
		t.Fatalf("replace sources: %d %s", r.status, r.raw)
	}
	// Draft navigation preview matches formal snapshot inclusion rules for file/board.
	findAvailDoc := func(res resp, docID string) map[string]any {
		t.Helper()
		for _, entryRaw := range res.body["available"].([]any) {
			entry := entryRaw.(map[string]any)
			for _, dRaw := range entry["documents"].([]any) {
				d := dRaw.(map[string]any)
				if d["documentId"] == docID {
					return d
				}
			}
		}
		t.Fatalf("document %s missing from navigation resolution available palette: %s", docID, res.raw)
		return nil
	}
	navTrue := doReq("GET", "/sites/"+siteID+"/navigation/resolution", "pmta", "", nil)
	if navTrue.status != 200 {
		t.Fatalf("navigation resolution (includeNonKdocFiles=true): %d %s", navTrue.status, navTrue.raw)
	}
	if d := findAvailDoc(navTrue, pdfDocID); d["publishable"] != true || d["fallback"] != false {
		t.Fatalf("expected approved file publishable in draft nav preview, got %v", d)
	}
	if d := findAvailDoc(navTrue, boardID); d["publishable"] != true || d["fallback"] != false {
		t.Fatalf("expected approved board publishable in draft nav preview, got %v", d)
	}
	if d := findAvailDoc(navTrue, draftFileID); d["publishable"] != false || d["unusableReason"] != "no_approved_revision" {
		t.Fatalf("expected draft file unpublishable (no_approved_revision), got %v", d)
	}
	offDraft := doReq("PUT", "/sites/"+siteID+"/draft", "pmta", `{"name":"PMT Public","description":"","basePath":"/","canonicalUrl":"","defaultLocale":"en","enabledLocales":["en","zh-CN"],"missingLocalePolicy":"hide","fallbackLocale":null,"accessMode":"public","themePreset":"help-center","includeNonKdocFiles":false}`, map[string]string{"If-Match": multiLocale.etag})
	if offDraft.status != 200 {
		t.Fatalf("toggle draft off for nav preview: %d %s", offDraft.status, offDraft.raw)
	}
	navFalse := doReq("GET", "/sites/"+siteID+"/navigation/resolution", "pmta", "", nil)
	if navFalse.status != 200 {
		t.Fatalf("navigation resolution (includeNonKdocFiles=false): %d %s", navFalse.status, navFalse.raw)
	}
	if d := findAvailDoc(navFalse, pdfDocID); d["publishable"] != false {
		t.Fatalf("expected file unpublishable when includeNonKdocFiles=false, got %v", d)
	}
	if d := findAvailDoc(navFalse, boardID); d["publishable"] != false {
		t.Fatalf("expected board unpublishable when includeNonKdocFiles=false, got %v", d)
	}
	onDraft := doReq("PUT", "/sites/"+siteID+"/draft", "pmta", `{"name":"PMT Public","description":"","basePath":"/","canonicalUrl":"","defaultLocale":"en","enabledLocales":["en","zh-CN"],"missingLocalePolicy":"hide","fallbackLocale":null,"accessMode":"public","themePreset":"help-center","includeNonKdocFiles":true}`, map[string]string{"If-Match": offDraft.etag})
	if onDraft.status != 200 {
		t.Fatalf("toggle draft back on: %d %s", onDraft.status, onDraft.raw)
	}

	// 6. Generate snapshot 1 (includeNonKdocFiles=true): includes approved file & board across BOTH locales, omits draftFileID, resolves documentLinks!
	pub1 := doReq("POST", "/sites/"+siteID+"/publications", "pmta", "{}", map[string]string{"Idempotency-Key": "pmt-pub-create-0001"})
	if pub1.status != 201 {
		t.Fatalf("create pub1: %d %s", pub1.status, pub1.raw)
	}
	pub1ID := pub1.body["publicationId"].(string)
	pub1Detail := doReq("GET", "/sites/"+siteID+"/publications/"+pub1ID, "pmta", "", nil)
	manifest1 := pub1Detail.body["manifest"].(map[string]any)
	files1 := manifest1["files"].([]any)
	boards1 := manifest1["boards"].([]any)
	// 2 approved files × 2 locales = 4 entries; draft file excluded!
	if len(files1) != 4 {
		t.Fatalf("expected 4 multi-locale file entries (2 files × 2 locales), got %d: %v", len(files1), files1)
	}
	for _, raw := range files1 {
		f := raw.(map[string]any)
		if f["documentId"] == draftFileID {
			t.Fatal("draft file leaked into publication manifest")
		}
		if f["documentId"] == pdfDocID && int(f["version"].(float64)) != 1 {
			t.Fatalf("unapproved pdf version leaked: %v", f)
		}
	}
	// 1 approved board × 2 locales = 2 entries, with extractedText and png.
	if len(boards1) != 2 {
		t.Fatalf("expected 2 multi-locale board entries, got %d", len(boards1))
	}
	b0 := boards1[0].(map[string]any)
	if !strings.Contains(b0["extractedText"].(string), "GatewayService") || b0["png"] == nil {
		t.Fatalf("board entry missing extractedText or png: %v", b0)
	}
	// KDoc inline documentLinks bound to pdfDocID & boardID.
	doc0 := manifest1["documents"].([]any)[0].(map[string]any)
	docBindings := doc0["bindings"].(map[string]any)["documents"].([]any)
	if len(docBindings) != 2 {
		t.Fatalf("expected 2 inline documentLink bindings to file+board, got %v", docBindings)
	}

	// Helper to run Worker build on a publication.
	runBuild := func(pubID, idemPrefix string, maxBytes int64) (string, string) {
		t.Helper()
		bRes := doReq("POST", "/sites/"+siteID+"/publications/"+pubID+"/builds", "pmta", `{"retryOf":null}`, map[string]string{"Idempotency-Key": idemPrefix + "-build-0001"})
		if bRes.status != 201 {
			t.Fatalf("create build: %d %s", bRes.status, bRes.raw)
		}
		buildID := bRes.body["buildId"].(string)
		var ev worker.Event
		if err := pool.QueryRow(ctx, `SELECT id,project_id,event_type,aggregate_id,payload,occurred_at,available_at,attempts
 FROM outbox_events WHERE aggregate_id=$1 AND payload->'target'->>'kind'='publication_build'`, buildID).
			Scan(&ev.ID, &ev.ProjectID, &ev.Type, &ev.AggregateID, &ev.Payload, &ev.OccurredAt, &ev.AvailableAt, &ev.Attempts); err != nil {
			t.Fatal(err)
		}
		if err := worker.PublicationBuildHandlerWithMaxBytes(pool, store, maxBytes)(ctx, ev); err != nil {
			t.Fatalf("worker build failed: %v", err)
		}
		return buildID, scalar("SELECT state FROM publication_builds WHERE id=$1", buildID)
	}
	activateBuild := func(targetSiteID, buildID, idem string) {
		t.Helper()
		cmp := doReq("GET", fmt.Sprintf("/sites/%s/builds/%s/activation", targetSiteID, buildID), "pmta", "", nil)
		if cmp.status != 200 {
			t.Fatalf("get activation comparison: %d %s", cmp.status, cmp.raw)
		}
		act := doReq("POST", fmt.Sprintf("/sites/%s/builds/%s/activation", targetSiteID, buildID), "pmta",
			fmt.Sprintf(`{"confirmed":true,"comparisonToken":%q}`, cmp.body["comparisonToken"].(string)),
			map[string]string{"Idempotency-Key": idem})
		if act.status != 200 && act.status != 201 {
			t.Fatalf("activate build %s: %d %s", buildID, act.status, act.raw)
		}
	}

	// Test total archive limit rejection first.
	_, failState := runBuild(pub1ID, "pmt-limit", 10)
	if failState != "failed" {
		t.Fatalf("expected build exceeding maxBytes to fail, got %s", failState)
	}
	// Test single-file limit rejection via DOCFABRIC_FILE_MAX_BYTES.
	t.Setenv("DOCFABRIC_FILE_MAX_BYTES", "16")
	_, singleFailState := runBuild(pub1ID, "pmt-single-lim", 0)
	t.Setenv("DOCFABRIC_FILE_MAX_BYTES", "")
	if singleFailState != "failed" {
		t.Fatalf("expected build exceeding single-file limit to fail, got %s", singleFailState)
	}

	// Now build pub1 cleanly and verify zip.Store + deduplicated single copy per resource.
	build1ID, b1State := runBuild(pub1ID, "pmt-ok1", 0)
	if b1State != "succeeded" {
		t.Fatalf("build1 failed: state=%s error=%s", b1State, scalar("SELECT coalesce(error,'') FROM publication_builds WHERE id=$1", build1ID))
	}
	bc := doReq("GET", fmt.Sprintf("/sites/%s/builds/%s/content", siteID, build1ID), "pmta", "", nil)
	zipRaw, _ := base64.StdEncoding.DecodeString(bc.body["contentBase64"].(string))
	zr, err := zip.NewReader(bytes.NewReader(zipRaw), int64(len(zipRaw)))
	if err != nil {
		t.Fatal(err)
	}
	pdfEntryPath := core.PublicationFilePath(pdfDocID, 1, ".pdf")
	htmlEntryPath := core.PublicationFilePath(htmlDocID, 1, ".html")
	seenPDFCount := 0
	for _, zf := range zr.File {
		if zf.Name == pdfEntryPath {
			seenPDFCount++
			if zf.Method != zip.Store {
				t.Fatalf("expected zip.Store for %s, got method %d", zf.Name, zf.Method)
			}
		}
	}
	if seenPDFCount != 1 {
		t.Fatalf("expected 1 deduplicated ZIP entry for multi-locale PDF, got %d", seenPDFCount)
	}

	// Activate pub1.
	activateBuild(siteID, build1ID, "pmt-activate-0001")

	// 7. HTTP Range (206 / 416 / Accept-Ranges: bytes) and forced attachment + sandbox security headers!
	rangeRes := doReq("GET", fmt.Sprintf("/public/sites/%s/publication/resources?path=%s", siteID, pdfEntryPath), "", "", map[string]string{"Range": "bytes=0-15"})
	if rangeRes.status != http.StatusPartialContent {
		t.Fatalf("expected 206 Partial Content, got %d %s", rangeRes.status, rangeRes.raw)
	}
	if rangeRes.header.Get("Accept-Ranges") != "bytes" ||
		rangeRes.header.Get("Content-Range") != fmt.Sprintf("bytes 0-15/%d", len(pdfV1)) ||
		!bytes.Equal(rangeRes.raw, pdfV1[:16]) {
		t.Fatalf("unexpected Range 206 response: headers=%v body=%q", rangeRes.header, rangeRes.raw)
	}
	badRange := doReq("GET", fmt.Sprintf("/public/sites/%s/publication/resources?path=%s", siteID, pdfEntryPath), "", "", map[string]string{"Range": "bytes=999999-"})
	if badRange.status != http.StatusRequestedRangeNotSatisfiable ||
		badRange.header.Get("Content-Range") != fmt.Sprintf("bytes */%d", len(pdfV1)) {
		t.Fatalf("expected 416 Range Not Satisfiable, got %d headers=%v", badRange.status, badRange.header)
	}
	htmlRes := doReq("GET", fmt.Sprintf("/public/sites/%s/publication/resources?path=%s", siteID, htmlEntryPath), "", "", map[string]string{"Accept": "application/octet-stream"})
	if htmlRes.status != 200 ||
		!strings.HasPrefix(htmlRes.header.Get("Content-Disposition"), "attachment;") ||
		htmlRes.header.Get("X-Content-Type-Options") != "nosniff" ||
		htmlRes.header.Get("Content-Security-Policy") != "sandbox" {
		t.Fatalf("unexpected HTML security headers: status=%d headers=%v", htmlRes.status, htmlRes.header)
	}
	dlRes := doReq("GET", fmt.Sprintf("/public/sites/%s/publication/resources?path=%s&download=1", siteID, pdfEntryPath), "", "", nil)
	if dlRes.status != 200 ||
		!strings.HasPrefix(dlRes.header.Get("Content-Disposition"), "attachment;") ||
		dlRes.header.Get("Content-Security-Policy") != "sandbox" {
		t.Fatalf("expected ?download=1 attachment+sandbox headers, got status=%d headers=%v", dlRes.status, dlRes.header)
	}

	// 8. Purge source file & board from trash after publication -> active site serving MUST stay 100% intact!
	boardSVGPath := b0["svg"].(map[string]any)["path"].(string)
	for _, item := range []struct{ id, tag string }{{pdfDocID, "pdf"}, {boardID, "brd"}} {
		meta := doReq("GET", "/documents/"+item.id, "pmta", "", nil)
		if meta.status != 200 {
			t.Fatalf("get doc meta %s: %d %s", item.tag, meta.status, meta.raw)
		}
		delRes := doReq("DELETE", "/documents/"+item.id, "pmta", `{"childrenStrategy":"promote"}`, map[string]string{"If-Match": meta.etag})
		if delRes.status != 200 {
			t.Fatalf("soft-delete %s: %d %s", item.tag, delRes.status, delRes.raw)
		}
		trashList := doReq("GET", "/spaces/pmts_pub/trash", "pmta", "", nil)
		var trashETag string
		for _, rawItem := range trashList.body["documents"].([]any) {
			entry := rawItem.(map[string]any)
			if entry["documentId"] == item.id {
				trashETag = entry["etag"].(string)
			}
		}
		if trashETag == "" {
			t.Fatalf("trashed %s not found in space trash", item.tag)
		}
		purgeRes := doReq("DELETE", "/documents/"+item.id+"/purge", "pmta", `{"confirm":true}`, map[string]string{"If-Match": trashETag})
		if purgeRes.status != 204 {
			t.Fatalf("purge %s: %d %s", item.tag, purgeRes.status, purgeRes.raw)
		}
	}
	afterPurge := doReq("GET", fmt.Sprintf("/public/sites/%s/publication/resources?path=%s", siteID, pdfEntryPath), "", "", map[string]string{"Range": "bytes=0-15"})
	if afterPurge.status != http.StatusPartialContent || !bytes.Equal(afterPurge.raw, pdfV1[:16]) {
		t.Fatalf("active site serving broke after purging source file: %d %q", afterPurge.status, afterPurge.raw)
	}
	afterPurgeBoard := doReq("GET", fmt.Sprintf("/public/sites/%s/publication/resources?path=%s", siteID, boardSVGPath), "", "", map[string]string{"Accept": "application/octet-stream"})
	if afterPurgeBoard.status != 200 || !bytes.Contains(afterPurgeBoard.raw, []byte("GatewayService")) {
		t.Fatalf("active site serving broke after purging source board: %d %q", afterPurgeBoard.status, afterPurgeBoard.raw)
	}

	// 9. Turn off includeNonKdocFiles -> new snapshot omits all files/boards and degrades documentLinks to text-only!
	latestSite := doReq("GET", "/sites/"+siteID, "pmta", "", nil)
	toggleOff := doReq("PUT", "/sites/"+siteID+"/draft", "pmta", `{"name":"PMT Public","description":"","basePath":"/","canonicalUrl":"","defaultLocale":"en","enabledLocales":["en","zh-CN"],"missingLocalePolicy":"hide","fallbackLocale":null,"accessMode":"public","themePreset":"help-center","includeNonKdocFiles":false}`, map[string]string{"If-Match": latestSite.etag})
	if toggleOff.status != 200 {
		t.Fatalf("toggle includeNonKdocFiles=false: %d %s", toggleOff.status, toggleOff.raw)
	}
	pub2 := doReq("POST", "/sites/"+siteID+"/publications", "pmta", "{}", map[string]string{"Idempotency-Key": "pmt-pub-create-0002"})
	if pub2.status != 201 {
		t.Fatalf("create pub2: %d %s", pub2.status, pub2.raw)
	}
	pub2ID := pub2.body["publicationId"].(string)
	pub2Detail := doReq("GET", "/sites/"+siteID+"/publications/"+pub2ID, "pmta", "", nil)
	manifest2 := pub2Detail.body["manifest"].(map[string]any)
	if manifest2["files"] != nil || manifest2["boards"] != nil {
		t.Fatalf("expected files/boards omitted when includeNonKdocFiles=false, got files=%v boards=%v", manifest2["files"], manifest2["boards"])
	}
	dlSummary := pub2Detail.body["summary"].(map[string]any)["documentLinks"].(map[string]any)
	if int(dlSummary["textOnly"].(float64)) != 2 {
		t.Fatalf("expected both purged pdf & board documentLinks degraded to textOnly=2, got %v", dlSummary)
	}
	// Build & activate pub2, then roll back to pub1 (build1ID) after source purge -> frozen assets still serve!
	build2ID, b2State := runBuild(pub2ID, "pmt-ok2", 0)
	if b2State != "succeeded" {
		t.Fatalf("build2 failed: state=%s error=%s", b2State, scalar("SELECT coalesce(error,'') FROM publication_builds WHERE id=$1", build2ID))
	}
	activateBuild(siteID, build2ID, "pmt-activate-0002")
	cmp := doReq("GET", fmt.Sprintf("/sites/%s/builds/%s/rollback", siteID, build1ID), "pmta", "", nil)
	if cmp.status != 200 {
		t.Fatalf("rollback comparison: %d %s", cmp.status, cmp.raw)
	}
	rbBody := fmt.Sprintf(`{"comparisonToken":%q,"confirmed":true,"policyConfirmed":true,"reason":"verify purged rollback"}`, cmp.body["comparisonToken"].(string))
	if r := doReq("POST", fmt.Sprintf("/sites/%s/builds/%s/rollback", siteID, build1ID), "pmta", rbBody, map[string]string{"Idempotency-Key": "pmt-rollback-0001"}); r.status != 200 && r.status != 201 {
		t.Fatalf("rollback to pub1: %d %s", r.status, r.raw)
	}
	afterRollback := doReq("GET", fmt.Sprintf("/public/sites/%s/publication/resources?path=%s", siteID, pdfEntryPath), "", "", map[string]string{"Range": "bytes=0-15"})
	if afterRollback.status != http.StatusPartialContent || !bytes.Equal(afterRollback.raw, pdfV1[:16]) {
		t.Fatalf("rollback serving broke after purging source file: %d %q", afterRollback.status, afterRollback.raw)
	}

	// 10. Non-Public Audience risk confirmation gate on file in Customer Space!
	custPDF := uploadFile("pmts_cust", "customer-spec.pdf", pdfV1, "pmt-cust-pdf-up-0001")
	if custPDF.status != 201 {
		t.Fatalf("upload cust pdf: %d %s", custPDF.status, custPDF.raw)
	}
	custDocID := custPDF.body["documentId"].(string)
	approveFile(custDocID, 1, "pmt-cust-pdf-v1")
	siteRisk := doReq("POST", "/projects/pmtp/sites", "pmta", `{"name":"PMT Risk","template":"help-center","ownerUserId":"pmta"}`, map[string]string{"Idempotency-Key": "pmt-site-risk-0001"})
	riskSiteID := siteRisk.body["siteId"].(string)
	rSrc := doReq("GET", "/sites/"+riskSiteID+"/sources", "pmta", "", nil)
	doReq("PUT", "/sites/"+riskSiteID+"/sources", "pmta", `{"sources":[{"kind":"space","label":"Customer","spaceId":"pmts_cust","rootNodeId":null}]}`, map[string]string{"If-Match": rSrc.etag})
	blockedPub := doReq("POST", "/sites/"+riskSiteID+"/publications", "pmta", "{}", map[string]string{"Idempotency-Key": "pmt-risk-block-0001"})
	if blockedPub.status != 422 {
		t.Fatalf("expected 422 Audience risk block for Customer file on public site, got %d %s", blockedPub.status, blockedPub.raw)
	}
	riskReport := doReq("GET", "/sites/"+riskSiteID+"/audience-risk", "pmta", "", nil)
	if riskReport.status != 200 || len(riskReport.body["flagged"].([]any)) != 1 {
		t.Fatalf("expected 1 flagged Customer file, got %d %s", riskReport.status, riskReport.raw)
	}
	confirmBody := fmt.Sprintf(`{"covered":[{"documentId":%q,"audience":"Customer"}]}`, custDocID)
	if r := doReq("POST", "/sites/"+riskSiteID+"/audience-risk", "pmta", confirmBody, map[string]string{"Idempotency-Key": "pmt-risk-confirm-0001"}); r.status != 201 {
		t.Fatalf("confirm audience risk: %d %s", r.status, r.raw)
	}
	if r := doReq("POST", "/sites/"+riskSiteID+"/publications", "pmta", "{}", map[string]string{"Idempotency-Key": "pmt-risk-ok-pub-0001"}); r.status != 201 {
		t.Fatalf("expected publication to succeed after confirmation, got %d %s", r.status, r.raw)
	}

	// 11. Restricted site enforces live auth (401/403), Cache-Control: no-store, and allows authorized Range reads!
	restSite := doReq("POST", "/projects/pmtp/sites", "pmta", `{"name":"PMT Restricted","template":"internal-knowledge","ownerUserId":"pmta"}`, map[string]string{"Idempotency-Key": "pmt-site-rest-0001"})
	restSiteID := restSite.body["siteId"].(string)
	if restSite.body["draft"].(map[string]any)["accessMode"] != "restricted" {
		if r := doReq("PUT", "/sites/"+restSiteID+"/draft", "pmta", `{"name":"PMT Restricted","description":"","basePath":"/","canonicalUrl":"","defaultLocale":"en","enabledLocales":["en"],"missingLocalePolicy":"hide","fallbackLocale":null,"accessMode":"restricted","themePreset":"internal-knowledge","includeNonKdocFiles":true}`, map[string]string{"If-Match": restSite.etag}); r.status != 200 {
			t.Fatalf("set restricted accessMode: %d %s", r.status, r.raw)
		}
	}
	restSrc := doReq("GET", "/sites/"+restSiteID+"/sources", "pmta", "", nil)
	doReq("PUT", "/sites/"+restSiteID+"/sources", "pmta", `{"sources":[{"kind":"space","label":"Customer","spaceId":"pmts_cust","rootNodeId":null}]}`, map[string]string{"If-Match": restSrc.etag})
	restPub := doReq("POST", "/sites/"+restSiteID+"/publications", "pmta", "{}", map[string]string{"Idempotency-Key": "pmt-rest-pub-0001"})
	if restPub.status != 201 {
		t.Fatalf("create restricted pub: %d %s", restPub.status, restPub.raw)
	}
	restPubID := restPub.body["publicationId"].(string)
	restBld := doReq("POST", "/sites/"+restSiteID+"/publications/"+restPubID+"/builds", "pmta", `{"retryOf":null}`, map[string]string{"Idempotency-Key": "pmt-rest-bld-0001"})
	restBldID := restBld.body["buildId"].(string)
	var restEv worker.Event
	if err := pool.QueryRow(ctx, `SELECT id,project_id,event_type,aggregate_id,payload,occurred_at,available_at,attempts
 FROM outbox_events WHERE aggregate_id=$1 AND payload->'target'->>'kind'='publication_build'`, restBldID).
		Scan(&restEv.ID, &restEv.ProjectID, &restEv.Type, &restEv.AggregateID, &restEv.Payload, &restEv.OccurredAt, &restEv.AvailableAt, &restEv.Attempts); err != nil {
		t.Fatal(err)
	}
	if err := worker.PublicationBuildHandler(pool, store)(ctx, restEv); err != nil {
		t.Fatalf("restricted build failed: %v", err)
	}
	activateBuild(restSiteID, restBldID, "pmt-rest-act-0001")
	custPath := core.PublicationFilePath(custDocID, 1, ".pdf")
	unauth := doReq("GET", fmt.Sprintf("/public/sites/%s/publication/resources?path=%s", restSiteID, custPath), "", "", nil)
	if unauth.status != 401 || unauth.header.Get("Cache-Control") != "no-store" || bytes.Contains(unauth.raw, []byte("APPROVED-V1")) {
		t.Fatalf("restricted unauth leak: %d headers=%v body=%q", unauth.status, unauth.header, unauth.raw)
	}
	foreign := doReq("GET", fmt.Sprintf("/public/sites/%s/publication/resources?path=%s", restSiteID, custPath), "pmtf", "", nil)
	if foreign.status != 403 || foreign.header.Get("Cache-Control") != "no-store" || bytes.Contains(foreign.raw, []byte("APPROVED-V1")) {
		t.Fatalf("restricted foreign leak: %d headers=%v body=%q", foreign.status, foreign.header, foreign.raw)
	}
	member := doReq("GET", fmt.Sprintf("/public/sites/%s/publication/resources?path=%s", restSiteID, custPath), "pmtv", "", map[string]string{"Range": "bytes=0-15"})
	if member.status != http.StatusPartialContent || member.header.Get("Cache-Control") != "no-store" || !bytes.Equal(member.raw, pdfV1[:16]) {
		t.Fatalf("restricted authorized range read failed: %d headers=%v body=%q", member.status, member.header, member.raw)
	}
	// HEAD + Range on zip.Store exercises method-only context propagation.
	headRange := doReq("HEAD", fmt.Sprintf("/public/sites/%s/publication/resources?path=%s", restSiteID, custPath), "pmtv", "", map[string]string{"Range": "bytes=0-15"})
	if headRange.status != http.StatusPartialContent || headRange.header.Get("Content-Range") == "" || len(headRange.raw) != 0 {
		t.Fatalf("restricted HEAD range failed: %d headers=%v body=%q", headRange.status, headRange.header, headRange.raw)
	}

	// Repack the restricted site's archive as zip.Deflate so resource serving hits
	// the non-zip.Store publicResourceRawResponse fallback and verify security headers & Vary.
	origKey := scalar("SELECT object_key FROM publication_build_artifacts WHERE build_id=$1", restBldID)
	origZip, err := store.Get(ctx, origKey)
	if err != nil {
		t.Fatalf("get orig archive: %v", err)
	}
	zr, err = zip.NewReader(bytes.NewReader(origZip), int64(len(origZip)))
	if err != nil {
		t.Fatalf("open orig zip: %v", err)
	}
	var deflateBuf bytes.Buffer
	zw := zip.NewWriter(&deflateBuf)
	for _, f := range zr.File {
		rc, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		data, err := io.ReadAll(rc)
		_ = rc.Close()
		if err != nil {
			t.Fatal(err)
		}
		w, err := zw.CreateHeader(&zip.FileHeader{Name: f.Name, Method: zip.Deflate})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write(data); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	deflateBytes := deflateBuf.Bytes()
	deflateSum := sha256.Sum256(deflateBytes)
	deflateSHA := hex.EncodeToString(deflateSum[:])
	deflateBld := doReq("POST", "/sites/"+restSiteID+"/publications/"+restPubID+"/builds", "pmta", `{"retryOf":null}`, map[string]string{"Idempotency-Key": "pmt-rest-deflate-bld-0001"})
	if deflateBld.status != 201 {
		t.Fatalf("create deflate build: %d %s", deflateBld.status, deflateBld.raw)
	}
	deflateBldID := deflateBld.body["buildId"].(string)
	deflateKey := store.Key("publications/" + restSiteID + "/" + deflateBldID + ".zip")
	if err := store.Put(ctx, deflateKey, deflateBytes, "application/zip"); err != nil {
		t.Fatalf("put deflate archive: %v", err)
	}
	for _, st := range []string{"resolving", "validating", "building"} {
		if _, err := pool.Exec(ctx, `UPDATE publication_builds SET state=$2 WHERE id=$1`, deflateBldID, st); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := pool.Exec(ctx, `INSERT INTO publication_build_artifacts(build_id,object_key,sha256,byte_size,media_type) VALUES($1,$2,$3,$4,'application/zip')`,
		deflateBldID, deflateKey, deflateSHA, int64(len(deflateBytes))); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE publication_builds SET state='succeeded' WHERE id=$1`, deflateBldID); err != nil {
		t.Fatal(err)
	}
	activateBuild(restSiteID, deflateBldID, "pmt-rest-deflate-act-0001")

	deflateRaw := doReq("GET", fmt.Sprintf("/public/sites/%s/publication/resources?path=%s&format=raw", restSiteID, custPath), "pmtv", "", nil)
	if deflateRaw.status != http.StatusOK ||
		deflateRaw.header.Get("Cache-Control") != "no-store" ||
		deflateRaw.header.Get("X-Content-Type-Options") != "nosniff" ||
		deflateRaw.header.Get("Content-Security-Policy") != "sandbox" ||
		deflateRaw.header.Get("Vary") != "Cookie, Authorization" ||
		!bytes.Equal(deflateRaw.raw, pdfV1) {
		t.Fatalf("deflate fallback raw headers mismatch: status=%d headers=%v", deflateRaw.status, deflateRaw.header)
	}
	deflateDL := doReq("GET", fmt.Sprintf("/public/sites/%s/publication/resources?path=%s&download=1", restSiteID, custPath), "pmtv", "", nil)
	if deflateDL.status != http.StatusOK ||
		deflateDL.header.Get("Content-Type") != "application/octet-stream" ||
		!strings.HasPrefix(deflateDL.header.Get("Content-Disposition"), "attachment;") ||
		deflateDL.header.Get("Content-Security-Policy") != "sandbox" ||
		deflateDL.header.Get("X-Content-Type-Options") != "nosniff" ||
		deflateDL.header.Get("Vary") != "Cookie, Authorization" ||
		!bytes.Equal(deflateDL.raw, pdfV1) {
		t.Fatalf("deflate fallback download headers mismatch: status=%d headers=%v", deflateDL.status, deflateDL.header)
	}
}
