package server

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strconv"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/publicationcontract"
	"github.com/jacktea/DocFabric/backend/internal/storage"
	"github.com/jacktea/DocFabric/backend/internal/worker"
)

func testPNGBytes(t *testing.T, c color.RGBA) []byte {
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

func testLuminance(hexColor string) float64 {
	channel := func(i int) float64 {
		v, _ := strconv.ParseUint(hexColor[1+2*i:3+2*i], 16, 32)
		f := float64(v) / 255
		if f <= 0.03928 {
			return f / 12.92
		}
		return math.Pow((f+0.055)/1.055, 2.4)
	}
	return 0.2126*channel(0) + 0.7152*channel(1) + 0.0722*channel(2)
}

func testContrastRatio(fg, bg string) float64 {
	a, b := testLuminance(fg), testLuminance(bg)
	if a < b {
		a, b = b, a
	}
	return math.Round(((a+0.05)/(b+0.05))*100) / 100
}

// P3-T039: End-to-end integration tests for 5 dual-mode template palettes,
// adaptive dark brandPrimary contrast, controlled SiteAppearance validation &
// atomic preset switching, exact-version Logo/Favicon freezing into Publication
// V3, asset replacement immutability, soft-delete graceful omission, and
// V1/V2/V3 rollback compatibility.
func TestSiteAppearanceAndPublicationV3Integration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for disposable PostgreSQL + RustFS + HTTP")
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
	scalar := func(sql string, args ...any) string {
		t.Helper()
		var out string
		if e := pool.QueryRow(ctx, sql, args...).Scan(&out); e != nil {
			t.Fatal(e)
		}
		return out
	}

	exec(`INSERT INTO organizations(id,name) VALUES('ta39o','Theme39');
 INSERT INTO users(id,display_name) VALUES('ta39ad','Admin'),('ta39own','Owner'),('ta39view','Viewer');
 INSERT INTO organization_memberships VALUES('ta39o','ta39ad','administrator'),('ta39o','ta39own','viewer'),('ta39o','ta39view','viewer');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('ta39p','ta39o','MainProj','en','mv1'),('ta39p2','ta39o','OtherProj','en','mv1');
 INSERT INTO project_memberships VALUES('ta39p','ta39ad','administrator'),('ta39p','ta39own','viewer'),('ta39p','ta39view','viewer'),('ta39p2','ta39ad','administrator');
 INSERT INTO spaces(id,project_id,name) VALUES('ta39sp','ta39p','Guides');
 INSERT INTO documents(id,space_id,project_id,slug,metadata_version) VALUES('ta39doc','ta39sp','ta39p','intro','doc1');
 INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES('ta39doc','ta39sp','document',NULL,1,'ta39doc','nd1');
 INSERT INTO document_variants(document_id,locale,editorial_state,approved_revision) VALUES('ta39doc','en','draft',NULL);
 INSERT INTO document_working_copies(document_id,locale,title,audience,body,version) VALUES('ta39doc','en','Intro','Public','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"p1","content":[{"type":"text","text":"Hello world"}]}]}'::jsonb,'wc1');
 INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES('ta39doc','en',1,'wc1','Intro','Public','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"p1","content":[{"type":"text","text":"Hello world"}]}]}'::jsonb);
 UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id='ta39doc' AND locale='en';`)

	tokens := map[string]string{}
	for _, user := range []string{"ta39ad", "ta39own", "ta39view"} {
		tok := "ta39-" + user + strings.Repeat("x", 40)
		tokens[user] = tok
		sum := sha256.Sum256([]byte(tok))
		exec("INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')", hex.EncodeToString(sum[:]), user)
	}

	api := core.NewWithStorage(pool, store)
	server := httptest.NewServer(NewRouter(pool, api))
	defer server.Close()
	buildHandler := worker.PublicationBuildHandler(pool, store)

	reqCounter := 0
	requestRaw := func(method, path, user string, body any, headers map[string]string) (int, map[string]any, []byte, string) {
		t.Helper()
		reqCounter++
		var encoded []byte
		if body != nil {
			encoded, _ = json.Marshal(body)
		}
		r, e := http.NewRequest(method, server.URL+"/api/v1"+path, bytes.NewReader(encoded))
		if e != nil {
			t.Fatal(e)
		}
		if tokens[user] != "" {
			r.Header.Set("Authorization", "Bearer "+tokens[user])
		}
		if body != nil {
			r.Header.Set("Content-Type", "application/json")
		}
		if method == "POST" && (headers == nil || headers["Idempotency-Key"] == "") {
			r.Header.Set("Idempotency-Key", "ta39-idempotency-key-"+strconv.Itoa(reqCounter))
		}
		for k, v := range headers {
			r.Header.Set(k, v)
		}
		resp, e := http.DefaultClient.Do(r)
		if e != nil {
			t.Fatal(e)
		}
		defer resp.Body.Close()
		raw, _ := io.ReadAll(resp.Body)
		var decoded map[string]any
		_ = json.Unmarshal(raw, &decoded)
		return resp.StatusCode, decoded, raw, resp.Header.Get("ETag")
	}

	must := func(status int, body map[string]any, raw []byte, wantStatus int, wantCode string) {
		t.Helper()
		if status != wantStatus || (wantCode != "" && body["code"] != wantCode) {
			t.Fatalf("want %d %s, got %d %s", wantStatus, wantCode, status, string(raw))
		}
	}

	// Upload branding assets: PNG logo, SVG darkLogo, ICO favicon, PDF (rejected), cross-project PNG (rejected).
	logoV1Bytes := testPNGBytes(t, color.RGBA{R: 15, G: 118, B: 110, A: 255})
	logoV2Bytes := testPNGBytes(t, color.RGBA{R: 37, G: 99, B: 235, A: 255})
	darkLogoSVG := []byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" fill="#fff"/></svg>`)
	faviconICO := []byte{0, 0, 1, 0, 1, 0, 1, 1, 0, 0, 1, 0, 24, 0, 10, 0, 0, 0, 22, 0, 0, 0}

	uploadAsset := func(project, name, mediaType string, data []byte) string {
		st, b, raw, _ := requestRaw("POST", "/projects/"+project+"/assets", "ta39ad", map[string]any{
			"name":           name,
			"defaultAltText": name + " alt",
			"mediaType":      mediaType,
			"content":        base64.StdEncoding.EncodeToString(data),
		}, nil)
		must(st, b, raw, 201, "")
		return b["assetId"].(string)
	}
	logoID := uploadAsset("ta39p", "Logo", "image/png", logoV1Bytes)
	darkLogoID := uploadAsset("ta39p", "DarkLogo", "image/svg+xml", darkLogoSVG)
	faviconID := uploadAsset("ta39p", "Favicon", "image/x-icon", faviconICO)
	pdfID := uploadAsset("ta39p", "SpecPDF", "application/pdf", []byte("%PDF-1.4\n%%EOF\n"))
	foreignLogoID := uploadAsset("ta39p2", "ForeignLogo", "image/png", logoV1Bytes)

	// Create Site and configure source.
	st, siteBody, raw, _ := requestRaw("POST", "/projects/ta39p/sites", "ta39ad", map[string]any{
		"name": "DocFabric Docs", "template": "help-center", "ownerUserId": "ta39own",
	}, nil)
	must(st, siteBody, raw, 201, "")
	siteID := siteBody["siteId"].(string)
	base := "/sites/" + siteID

	_, _, _, srcETag := requestRaw("GET", base+"/sources", "ta39ad", nil, nil)
	st, sb, sraw, _ := requestRaw("PUT", base+"/sources", "ta39ad", map[string]any{
		"sources": []map[string]any{
			{"kind": "space", "label": "Guides", "spaceId": "ta39sp", "rootNodeId": nil, "categoryId": nil, "apiDefinitionId": nil},
		},
	}, map[string]string{"If-Match": srcETag})
	must(st, sb, sraw, 200, "")

	t.Run("five_presets_palettes_and_dark_brand_adaptation", func(t *testing.T) {
		expected := map[string][4]string{
			"help-center":        {"#2563EB", "#60A5FA", "portal", "standard"},
			"developer-portal":   {"#0F766E", "#2DD4BF", "portal", "wide"},
			"internal-knowledge": {"#4338CA", "#818CF8", "portal", "standard"},
			"partner-portal":     {"#15614B", "#34D399", "portal", "standard"},
			"blank":              {"#111827", "#F4F4F5", "first-doc", "standard"},
		}
		for key, wantVals := range expected {
			_, _, _, tag := requestRaw("GET", base+"/theme", "ta39own", nil, nil)
			st, tb, traw, _ := requestRaw("PUT", base+"/theme", "ta39own", map[string]any{"presetKey": key}, map[string]string{"If-Match": tag})
			must(st, tb, traw, 200, "")
			if tb["presetKey"] != key {
				t.Fatalf("want presetKey=%s got %v", key, tb["presetKey"])
			}
			st, res, rraw, _ := requestRaw("GET", base+"/theme/resolution-v2", "ta39own", nil, nil)
			must(st, res, rraw, 200, "")
			preset := res["preset"].(map[string]any)
			light := preset["lightTokens"].(map[string]any)
			dark := preset["darkTokens"].(map[string]any)
			if light["brandPrimary"] != wantVals[0] || dark["brandPrimary"] != wantVals[1] {
				t.Fatalf("%s tokens mismatch: light=%v dark=%v", key, light["brandPrimary"], dark["brandPrimary"])
			}
			if preset["recommendedHomeMode"] != wantVals[2] || preset["recommendedWidth"] != wantVals[3] {
				t.Fatalf("%s recommendation mismatch: %v", key, preset)
			}
		}

		// Apply a low-luminance custom brandPrimary and verify dark mode contrast >= 4.5:1.
		_, _, _, tag := requestRaw("GET", base+"/theme", "ta39own", nil, nil)
		st, tb, traw, _ := requestRaw("PUT", base+"/theme", "ta39own", map[string]any{
			"presetKey": "developer-portal",
			"overrides": map[string]any{
				"brandPrimary": "#0B1D51", "pageBackground": nil, "bodyText": nil, "bodyLink": nil,
				"sidebarBackground": nil, "mutedText": nil, "borderDivider": nil, "containerBackground": nil,
			},
		}, map[string]string{"If-Match": tag})
		must(st, tb, traw, 200, "")
		st, res, rraw, _ := requestRaw("GET", base+"/theme/resolution-v2", "ta39own", nil, nil)
		must(st, res, rraw, 200, "")
		dark := res["darkTokens"].(map[string]any)
		adapted := dark["brandPrimary"].(string)
		if r := testContrastRatio(adapted, dark["containerBackground"].(string)); r < 4.5 {
			t.Fatalf("adapted dark brandPrimary %s contrast on container = %.2f < 4.5", adapted, r)
		}
		if r := testContrastRatio(adapted, dark["pageBackground"].(string)); r < 4.5 {
			t.Fatalf("adapted dark brandPrimary %s contrast on page = %.2f < 4.5", adapted, r)
		}
	})

	t.Run("controlled_appearance_validation_and_atomic_replace", func(t *testing.T) {
		_, _, _, tag := requestRaw("GET", base+"/theme", "ta39own", nil, nil)

		badPayloads := map[string]any{
			"empty-body": map[string]any{},
			"javascript-header-link": map[string]any{
				"appearance": map[string]any{
					"colorMode": "light", "homeMode": "portal", "contentWidth": "standard",
					"headerLinks": []map[string]any{{"label": "XSS", "url": "javascript:alert(1)"}},
				},
			},
			"data-announcement-url": map[string]any{
				"appearance": map[string]any{
					"colorMode": "light", "homeMode": "portal", "contentWidth": "standard",
					"announcement": map[string]any{"enabled": true, "text": "Hi", "linkUrl": "data:text/html,hi"},
				},
			},
			"header-links-over-5": map[string]any{
				"appearance": map[string]any{
					"colorMode": "light", "homeMode": "portal", "contentWidth": "standard",
					"headerLinks": []map[string]any{
						{"label": "1", "url": "/1"}, {"label": "2", "url": "/2"}, {"label": "3", "url": "/3"},
						{"label": "4", "url": "/4"}, {"label": "5", "url": "/5"}, {"label": "6", "url": "/6"},
					},
				},
			},
			"quick-topics-over-6": map[string]any{
				"appearance": map[string]any{
					"colorMode": "light", "homeMode": "portal", "contentWidth": "standard",
					"hero": map[string]any{
						"quickTopics": []map[string]any{
							{"label": "1", "url": "/1"}, {"label": "2", "url": "/2"}, {"label": "3", "url": "/3"},
							{"label": "4", "url": "/4"}, {"label": "5", "url": "/5"}, {"label": "6", "url": "/6"},
							{"label": "7", "url": "/7"},
						},
					},
				},
			},
			"footer-columns-over-2": map[string]any{
				"appearance": map[string]any{
					"colorMode": "light", "homeMode": "portal", "contentWidth": "standard",
					"footer": map[string]any{
						"columns": []map[string]any{
							{"title": "A", "links": []any{}}, {"title": "B", "links": []any{}}, {"title": "C", "links": []any{}},
						},
					},
				},
			},
			"cross-project-logo": map[string]any{
				"appearance": map[string]any{
					"colorMode": "light", "homeMode": "portal", "contentWidth": "standard",
					"logoAssetId": foreignLogoID,
				},
			},
			"non-image-pdf-logo": map[string]any{
				"appearance": map[string]any{
					"colorMode": "light", "homeMode": "portal", "contentWidth": "standard",
					"logoAssetId": pdfID,
				},
			},
			"missing-favicon": map[string]any{
				"appearance": map[string]any{
					"colorMode": "light", "homeMode": "portal", "contentWidth": "standard",
					"faviconAssetId": "a_missing_999",
				},
			},
			"unknown-appearance-key": map[string]any{
				"appearance": map[string]any{
					"colorMode": "light", "homeMode": "portal", "contentWidth": "standard",
					"customCss": "body{}",
				},
			},
		}
		for name, payload := range badPayloads {
			st, b, raw, _ := requestRaw("PUT", base+"/theme", "ta39own", payload, map[string]string{"If-Match": tag})
			if st != 422 || b["code"] != "VALIDATION_FAILED" {
				t.Fatalf("%s: want 422 VALIDATION_FAILED got %d %s", name, st, string(raw))
			}
		}

		// Viewer forbidden (403) & missing If-Match (428) & stale If-Match (412).
		st, b, raw, _ := requestRaw("PUT", base+"/theme", "ta39view", map[string]any{"presetKey": "blank"}, map[string]string{"If-Match": tag})
		must(st, b, raw, 403, "FORBIDDEN")
		st, b, raw, _ = requestRaw("PUT", base+"/theme", "ta39own", map[string]any{"presetKey": "blank"}, nil)
		must(st, b, raw, 428, "PRECONDITION_REQUIRED")
		st, b, raw, _ = requestRaw("PUT", base+"/theme", "ta39own", map[string]any{"presetKey": "blank"}, map[string]string{"If-Match": `"stale"`})
		must(st, b, raw, 412, "RESOURCE_CONFLICT")

		// Valid full atomic replacement: switch presetKey -> developer-portal + keep overrides + save full appearance.
		st, saved, raw, newTag := requestRaw("PUT", base+"/theme", "ta39own", map[string]any{
			"presetKey": "developer-portal",
			"appearance": map[string]any{
				"colorMode":       "system",
				"homeMode":        "portal",
				"contentWidth":    "wide",
				"brandSubtitle":   "开发者文档",
				"logoAssetId":     logoID,
				"darkLogoAssetId": darkLogoID,
				"faviconAssetId":  faviconID,
				"announcement": map[string]any{
					"enabled": true, "text": "Release v3", "linkLabel": "Read", "linkUrl": "/en/intro",
				},
				"hero": map[string]any{
					"title": "Build fast", "subtitle": "API & SDK", "cliCommand": "npx docfabric init",
					"quickTopics": []map[string]any{{"label": "Intro", "url": "/en/intro"}},
				},
				"headerLinks": []map[string]any{
					{"label": "GitHub", "url": "https://github.com/example/repo"},
					{"label": "Status", "url": "/status"},
				},
				"footer": map[string]any{
					"copyright": "© 2026 DocFabric",
					"columns": []map[string]any{
						{"title": "Docs", "links": []map[string]any{{"label": "Intro", "url": "/en/intro"}}},
					},
				},
			},
		}, map[string]string{"If-Match": tag})
		must(st, saved, raw, 200, "")
		if newTag == "" || newTag == tag {
			t.Fatal("ETag must rotate")
		}
		// Existing overrides preserved!
		if saved["overrides"].(map[string]any)["brandPrimary"] != "#0B1D51" {
			t.Fatalf("omitted overrides must preserve existing value, got %v", saved["overrides"])
		}
	})

	t.Run("publication_v3_freezing_asset_replacement_soft_delete_and_rollback", func(t *testing.T) {
		// 1. Create Publication #1 (V3) with developer-portal + frozen Logo/DarkLogo/Favicon v1.
		st, pub1Body, raw, _ := requestRaw("POST", base+"/publications", "ta39ad", map[string]any{}, nil)
		must(st, pub1Body, raw, 201, "")
		pub1ID := pub1Body["publicationId"].(string)

		st, pub1Detail, raw, _ := requestRaw("GET", base+"/publications/"+pub1ID, "ta39ad", nil, nil)
		must(st, pub1Detail, raw, 200, "")
		manifest1 := pub1Detail["manifest"].(map[string]any)
		theme1 := manifest1["theme"].(map[string]any)
		if theme1["presetKey"] != "developer-portal" || theme1["darkTokens"] == nil {
			t.Fatalf("Publication V3 manifest missing presetKey/darkTokens: %v", theme1)
		}
		app1 := theme1["appearance"].(map[string]any)
		if app1["logo"].(map[string]any)["assetId"] != logoID || app1["logo"].(map[string]any)["version"] != float64(1) {
			t.Fatalf("Publication #1 logo must pin v1, got %v", app1["logo"])
		}
		if app1["darkLogo"].(map[string]any)["assetId"] != darkLogoID || app1["favicon"].(map[string]any)["assetId"] != faviconID {
			t.Fatalf("Publication #1 darkLogo/favicon mismatch: %v", app1)
		}
		logoPathV1 := app1["logo"].(map[string]any)["resourcePath"].(string)
		if !strings.HasSuffix(logoPathV1, "/v1.png") {
			t.Fatalf("unexpected logo resourcePath: %s", logoPathV1)
		}

		// 2. Build & activate Publication #1 via real Worker.
		st, build1Body, raw, _ := requestRaw("POST", base+"/publications/"+pub1ID+"/builds", "ta39ad", map[string]any{"retryOf": nil}, nil)
		must(st, build1Body, raw, 201, "")
		build1ID := build1Body["buildId"].(string)

		var ev worker.Event
		if err := pool.QueryRow(ctx, `SELECT id,project_id,event_type,aggregate_id,payload,occurred_at,available_at,attempts FROM outbox_events WHERE aggregate_id=$1 AND payload->>'operation'='publication-build-create'`, build1ID).
			Scan(&ev.ID, &ev.ProjectID, &ev.Type, &ev.AggregateID, &ev.Payload, &ev.OccurredAt, &ev.AvailableAt, &ev.Attempts); err != nil {
			t.Fatal(err)
		}
		if err := buildHandler(ctx, ev); err != nil {
			t.Fatalf("worker build1 failed: %v", err)
		}
		st, cmp1, raw, _ := requestRaw("GET", base+"/builds/"+build1ID+"/activation", "ta39ad", nil, nil)
		must(st, cmp1, raw, 200, "")
		st, act1, raw, _ := requestRaw("POST", base+"/builds/"+build1ID+"/activation", "ta39ad", map[string]any{
			"confirmed": true, "comparisonToken": cmp1["comparisonToken"],
		}, nil)
		must(st, act1, raw, 201, "")

		// Verify resolveSiteThemeV2 exposes activeAppearance matching frozen v1 assets.
		st, resV2, raw, _ := requestRaw("GET", base+"/theme/resolution-v2", "ta39ad", nil, nil)
		must(st, resV2, raw, 200, "")
		activeApp := resV2["activeAppearance"].(map[string]any)
		if activeApp == nil || activeApp["logoAssetId"] != logoID || activeApp["faviconAssetId"] != faviconID {
			t.Fatalf("resolveSiteThemeV2 activeAppearance mismatch: %v", resV2["activeAppearance"])
		}

		// Verify public reader serves frozen v1 Logo bytes.
		st, pubRead, raw, _ := requestRaw("GET", "/public/sites/"+siteID+"/publication", "", nil, nil)
		must(st, pubRead, raw, 200, "")
		st, resRead, raw, _ := requestRaw("GET", "/public/sites/"+siteID+"/publication/resources?path="+url.QueryEscape(logoPathV1), "", nil, nil)
		must(st, resRead, raw, 200, "")
		decodedLogo, _ := base64.StdEncoding.DecodeString(resRead["content"].(string))
		if !bytes.Equal(decodedLogo, logoV1Bytes) {
			t.Fatal("public reader did not return exact v1 logo bytes")
		}

		// 3. Replace Logo asset (v1 -> v2) and verify Publication #1 STILL pins v1 and v1 bytes!
		st, replBody, raw, _ := requestRaw("POST", "/assets/"+logoID+"/versions", "ta39ad", map[string]any{
			"mediaType": "image/png",
			"content":   base64.StdEncoding.EncodeToString(logoV2Bytes),
		}, nil)
		must(st, replBody, raw, 201, "")
		if replBody["version"] != float64(2) {
			t.Fatalf("expected asset version 2, got %v", replBody["version"])
		}
		if cnt := scalar(`SELECT count(*)::text FROM publication_builds WHERE site_id=$1`, siteID); cnt != "1" {
			t.Fatalf("asset replacement must not trigger rebuild, got %s builds", cnt)
		}
		st, pub1After, raw, _ := requestRaw("GET", base+"/publications/"+pub1ID, "ta39ad", nil, nil)
		must(st, pub1After, raw, 200, "")
		if pub1After["manifest"].(map[string]any)["theme"].(map[string]any)["appearance"].(map[string]any)["logo"].(map[string]any)["version"] != float64(1) {
			t.Fatal("existing publication logo version was mutated after asset replacement")
		}
		st, resAfter, raw, _ := requestRaw("GET", "/public/sites/"+siteID+"/publication/resources?path="+url.QueryEscape(logoPathV1), "", nil, nil)
		must(st, resAfter, raw, 200, "")
		decodedAfter, _ := base64.StdEncoding.DecodeString(resAfter["content"].(string))
		if !bytes.Equal(decodedAfter, logoV1Bytes) {
			t.Fatal("existing publication logo bytes changed after asset replacement")
		}

		// 4. Soft-delete / retire faviconAssetId before creating Publication #2:
		// Publication #2 must succeed, omit favicon gracefully, and pin Logo v2.
		// Attempting to bind the retired favicon in PUT /theme must be rejected 422.
		exec(`INSERT INTO asset_cleanup_jobs(id,project_id,started_by,confirmed_by,confirmed_at,state)
			VALUES('ta39ac1','ta39p','ta39ad','ta39ad',clock_timestamp(),'running')`)
		exec(`INSERT INTO asset_cleanup_candidates(job_id,asset_id,name,metadata_version,state,retired_at)
			VALUES('ta39ac1',$1,'Favicon','mv1','reclaiming',clock_timestamp())`, faviconID)

		_, _, _, curTagForRetired := requestRaw("GET", base+"/theme", "ta39own", nil, nil)
		st, retiredResp, retiredRaw, _ := requestRaw("PUT", base+"/theme", "ta39own", map[string]any{
			"appearance": map[string]any{
				"colorMode": "light", "homeMode": "portal", "contentWidth": "wide",
				"faviconAssetId": faviconID,
			},
		}, map[string]string{"If-Match": curTagForRetired})
		must(st, retiredResp, retiredRaw, 422, "VALIDATION_FAILED")

		st, pub2Body, raw, _ := requestRaw("POST", base+"/publications", "ta39ad", map[string]any{}, nil)
		must(st, pub2Body, raw, 201, "")
		pub2ID := pub2Body["publicationId"].(string)
		st, pub2Detail, raw, _ := requestRaw("GET", base+"/publications/"+pub2ID, "ta39ad", nil, nil)
		must(st, pub2Detail, raw, 200, "")
		app2 := pub2Detail["manifest"].(map[string]any)["theme"].(map[string]any)["appearance"].(map[string]any)
		if _, hasFav := app2["favicon"]; hasFav {
			t.Fatalf("deleted favicon should be omitted from Publication #2 appearance, got %v", app2["favicon"])
		}
		if app2["logo"].(map[string]any)["version"] != float64(2) {
			t.Fatalf("Publication #2 must freeze new logo v2, got %v", app2["logo"])
		}
		manifest2Bytes, _ := json.Marshal(pub2Detail["manifest"])
		if err := publicationcontract.ValidateV3(manifest2Bytes, nil); err != nil {
			t.Fatalf("Publication #2 V3 manifest invalid: %v", err)
		}

		// Build & activate Publication #2, then rollback to Publication #1 and verify activeAppearance reverts to v1!
		st, build2Body, raw, _ := requestRaw("POST", base+"/publications/"+pub2ID+"/builds", "ta39ad", map[string]any{"retryOf": nil}, nil)
		must(st, build2Body, raw, 201, "")
		build2ID := build2Body["buildId"].(string)
		if err := pool.QueryRow(ctx, `SELECT id,project_id,event_type,aggregate_id,payload,occurred_at,available_at,attempts FROM outbox_events WHERE aggregate_id=$1 AND payload->>'operation'='publication-build-create'`, build2ID).
			Scan(&ev.ID, &ev.ProjectID, &ev.Type, &ev.AggregateID, &ev.Payload, &ev.OccurredAt, &ev.AvailableAt, &ev.Attempts); err != nil {
			t.Fatal(err)
		}
		if err := buildHandler(ctx, ev); err != nil {
			t.Fatalf("worker build2 failed: %v", err)
		}
		st, cmp2, raw, _ := requestRaw("GET", base+"/builds/"+build2ID+"/activation", "ta39ad", nil, nil)
		must(st, cmp2, raw, 200, "")
		st, act2, raw, _ := requestRaw("POST", base+"/builds/"+build2ID+"/activation", "ta39ad", map[string]any{
			"confirmed": true, "comparisonToken": cmp2["comparisonToken"],
		}, nil)
		must(st, act2, raw, 201, "")

		// Rollback to build1 (Publication #1).
		st, rbCmp, raw, _ := requestRaw("GET", base+"/builds/"+build1ID+"/rollback", "ta39ad", nil, nil)
		must(st, rbCmp, raw, 200, "")
		st, rbRes, raw, _ := requestRaw("POST", base+"/builds/"+build1ID+"/rollback", "ta39ad", map[string]any{
			"confirmed": true, "comparisonToken": rbCmp["comparisonToken"], "policyConfirmed": false, "reason": "restore v1 logo",
		}, nil)
		must(st, rbRes, raw, 201, "")
		st, resV2AfterRB, raw, _ := requestRaw("GET", base+"/theme/resolution-v2", "ta39ad", nil, nil)
		must(st, resV2AfterRB, raw, 200, "")
		if resV2AfterRB["activePublicationId"] != pub1ID {
			t.Fatalf("rollback must restore activePublicationId=%s, got %v", pub1ID, resV2AfterRB["activePublicationId"])
		}
		if resV2AfterRB["activeAppearance"].(map[string]any)["faviconAssetId"] != faviconID {
			t.Fatalf("rollback must restore Publication #1 activeAppearance with faviconAssetId=%s", faviconID)
		}

		// 5. Seed a legacy V3 snapshot (without theme.darkTokens / theme.appearance) and
		// verify rollback to it succeeds with zero regression and safe default activeAppearance.
		legacyManifest := map[string]any{
			"schema":        "publication",
			"version":       3,
			"publicationId": "ta39legacyv3",
			"site":          map[string]any{"siteId": siteID, "projectId": "ta39p", "name": "DocFabric Docs", "access": map[string]any{"mode": "public"}},
			"theme": map[string]any{
				"name": "help-center",
				"tokens": map[string]any{
					"primaryColor": "#2563EB", "backgroundColor": "#FFFFFF", "textColor": "#0F172A", "fontFamily": "system-sans",
				},
			},
			"locales":    map[string]any{"default": "en", "targets": []string{"en"}, "missingTranslation": "hide"},
			"navigation": []any{map[string]any{"targetLocale": "en", "items": []any{}}},
			"documents":  []any{},
			"snippets":   []any{},
			"faqs":       []any{},
			"apis":       []any{},
			"assets":     []any{},
			"resolution": map[string]any{"hidden": []any{}, "archivedSpaces": []any{}},
			"excerpts":   []any{},
		}
		legacyManifestBytes, _ := json.Marshal(legacyManifest)
		if err := publicationcontract.ValidateV3(legacyManifestBytes, nil); err != nil {
			t.Fatalf("legacy V3 without appearance must pass ValidateV3: %v", err)
		}
		legacyThemeBytes, _ := json.Marshal(map[string]any{
			"brandPrimary": "#2563EB", "pageBackground": "#FFFFFF", "bodyText": "#0F172A", "bodyLink": "#2563EB",
			"sidebarBackground": "#F8FAFC", "mutedText": "#5B6B82", "borderDivider": "#E2E8F0", "containerBackground": "#F8FAFC",
		})
		var zipBuf bytes.Buffer
		zw := zip.NewWriter(&zipBuf)
		for name, content := range map[string][]byte{"manifest.json": legacyManifestBytes, "effective-theme.json": legacyThemeBytes} {
			w, e := zw.Create(name)
			if e != nil {
				t.Fatal(e)
			}
			if _, e := w.Write(content); e != nil {
				t.Fatal(e)
			}
		}
		if e := zw.Close(); e != nil {
			t.Fatal(e)
		}
		zipBytes := zipBuf.Bytes()
		zipSum := sha256.Sum256(zipBytes)
		zipSHA := hex.EncodeToString(zipSum[:])
		zipKey := store.Key("publication-builds/ta39legacybld/" + zipSHA + ".zip")
		if err := store.Put(ctx, zipKey, zipBytes, "application/zip"); err != nil {
			t.Fatal(err)
		}
		exec(`INSERT INTO publications(id,site_id,project_id,snapshot_no,manifest,effective_theme,summary,created_by,metadata_version)
			VALUES('ta39legacyv3',$1,'ta39p',3,$2::jsonb,$3::jsonb,'{"rawReferences":0,"dedupedCandidates":0,"visible":0,"fallback":0,"hidden":0,"hiddenMissingLocale":0,"hiddenNoApprovedRevision":0,"excludedArchivedVariant":0,"archivedSpaces":0,"navDroppedPages":0,"navigationTrees":1,"snippets":0,"assets":0}'::jsonb,'ta39ad','legmv1')`,
			siteID, string(legacyManifestBytes), string(legacyThemeBytes))
		exec(`INSERT INTO publication_builds(id,publication_id,site_id,project_id,build_no,state,created_by,metadata_version,warnings,history)
			VALUES('ta39legacybld','ta39legacyv3',$1,'ta39p',3,'queued','ta39ad','legbmv1','[]'::jsonb,'[]'::jsonb)`, siteID)
		exec(`UPDATE publication_builds SET state='resolving' WHERE id='ta39legacybld'`)
		exec(`UPDATE publication_builds SET state='validating' WHERE id='ta39legacybld'`)
		exec(`UPDATE publication_builds SET state='building' WHERE id='ta39legacybld'`)
		exec(`INSERT INTO publication_build_artifacts(build_id,object_key,sha256,byte_size,media_type)
			VALUES('ta39legacybld',$1,$2,$3,'application/zip')`, zipKey, zipSHA, len(zipBytes))
		exec(`UPDATE publication_builds SET state='succeeded' WHERE id='ta39legacybld'`)

		st, legCmp, raw, _ := requestRaw("GET", base+"/builds/ta39legacybld/rollback", "ta39ad", nil, nil)
		must(st, legCmp, raw, 200, "")
		st, legRB, raw, _ := requestRaw("POST", base+"/builds/ta39legacybld/rollback", "ta39ad", map[string]any{
			"confirmed": true, "comparisonToken": legCmp["comparisonToken"], "policyConfirmed": legCmp["policyChanged"], "reason": "rollback to legacy V3",
		}, nil)
		must(st, legRB, raw, 201, "")
		st, resV2Legacy, raw, _ := requestRaw("GET", base+"/theme/resolution-v2", "ta39ad", nil, nil)
		must(st, resV2Legacy, raw, 200, "")
		if resV2Legacy["activePublicationId"] != "ta39legacyv3" || resV2Legacy["activeAppearance"] == nil {
			t.Fatalf("legacy V3 rollback must derive safe activeAppearance, got %v", resV2Legacy)
		}

		// 6. Site archive freezes PUT /theme (409) while keeping GET readable (200).
		_, _, _, curTag := requestRaw("GET", base+"/theme", "ta39own", nil, nil)
		exec(`UPDATE sites SET lifecycle='archived' WHERE id=$1`, siteID)
		st, archRes, raw, _ := requestRaw("PUT", base+"/theme", "ta39own", map[string]any{"presetKey": "blank"}, map[string]string{"If-Match": curTag})
		must(st, archRes, raw, 409, "ARCHIVED")
		st, getArch, raw, _ := requestRaw("GET", base+"/theme", "ta39own", nil, nil)
		must(st, getArch, raw, 200, "")
	})
}
