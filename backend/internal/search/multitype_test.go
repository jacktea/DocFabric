package search

import (
	"strings"
	"testing"
	"time"
)

func TestBuildAdminFileAndBoardDocuments(t *testing.T) {
	now := time.Date(2026, 12, 23, 6, 0, 0, 123456000, time.UTC)
	owner := "u_owner"
	appRev := int64(2)

	fileDoc, err := BuildAdminFileDocument(FileTruthRow{
		DocumentID:       "df_handbook",
		ProjectID:        "proj_1",
		SpaceID:          "sp_1",
		OwnerUserID:      &owner,
		EditorialState:   "approved",
		Approved:         &appRev,
		MetadataVersion:  "mv_file_1",
		Title:            "Operations Manual",
		Description:      "Production runbook for cluster failover",
		OriginalFilename: "Ops-Manual-2026.pdf",
		Extension:        ".pdf",
		MediaType:        "application/pdf",
		Audience:         "Internal",
		UpdatedAt:        now,
	})
	if err != nil {
		t.Fatalf("BuildAdminFileDocument: %v", err)
	}
	if verdict, issues, err := ValidateAdminDocument(fileDoc); err != nil || verdict != VerdictValid {
		t.Fatalf("invalid admin file doc: verdict=%s issues=%v err=%v", verdict, issues, err)
	}
	if fileDoc.Locale != "und" || fileDoc.DocumentKind != "file" {
		t.Fatalf("unexpected file identity: locale=%q documentKind=%q", fileDoc.Locale, fileDoc.DocumentKind)
	}
	if fileDoc.FileExtension != ".pdf" || fileDoc.OriginalFilename != "Ops-Manual-2026.pdf" || fileDoc.MediaType != "application/pdf" {
		t.Fatalf("unexpected file metadata: %+v", fileDoc)
	}
	for _, token := range []string{"Ops-Manual-2026.pdf", "Production runbook", ".pdf", "pdf"} {
		if !strings.Contains(fileDoc.BodyText, token) {
			t.Fatalf("expected file bodyText %q to contain %q", fileDoc.BodyText, token)
		}
	}

	boardDoc, err := BuildAdminBoardDocument(BoardTruthRow{
		DocumentID:     "bd_arch",
		ProjectID:      "proj_1",
		SpaceID:        "sp_1",
		EditorialState: "draft",
		DraftVersion:   "dv_board_1",
		Title:          "Gateway Topology",
		Description:    "Ingress routing overview",
		ExtractedText:  "EdgeProxy CoreRouter WorkerPool",
		Audience:       "Public",
		UpdatedAt:      now,
	})
	if err != nil {
		t.Fatalf("BuildAdminBoardDocument: %v", err)
	}
	if verdict, issues, err := ValidateAdminDocument(boardDoc); err != nil || verdict != VerdictValid {
		t.Fatalf("invalid admin board doc: verdict=%s issues=%v err=%v", verdict, issues, err)
	}
	if boardDoc.Locale != "und" || boardDoc.DocumentKind != "board" {
		t.Fatalf("unexpected board identity: locale=%q documentKind=%q", boardDoc.Locale, boardDoc.DocumentKind)
	}
	for _, token := range []string{"Ingress routing overview", "EdgeProxy", "CoreRouter", "WorkerPool"} {
		if !strings.Contains(boardDoc.BodyText, token) {
			t.Fatalf("expected board bodyText %q to contain %q", boardDoc.BodyText, token)
		}
	}
}

func TestNormalizeFileSearchTextLabels(t *testing.T) {
	cases := []struct {
		ext   string
		media string
		want  string
	}{
		{".docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "word"},
		{".xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "excel"},
		{".pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation", "powerpoint"},
		{".png", "image/png", "image"},
		{".txt", "text/plain", "text"},
		{".md", "text/markdown", "markdown"},
	}
	for _, tc := range cases {
		got := strings.ToLower(NormalizeFileSearchText("sample"+tc.ext, "desc", tc.ext, tc.media))
		if !strings.Contains(got, tc.want) {
			t.Fatalf("ext %s: got %q, want label %q", tc.ext, got, tc.want)
		}
	}
}

func TestBuildReaderDocumentsProjectsFilesAndBoardsFromManifestV3(t *testing.T) {
	manifestV3 := []byte(`{
		"schema": "publication",
		"version": 3,
		"publicationId": "pub_v3",
		"site": { "siteId": "site_1", "projectId": "proj_1" },
		"documents": [
			{
				"documentId": "doc_1",
				"spaceId": "sp_1",
				"revision": 1,
				"locale": { "target": "en", "actual": "en", "fallback": false },
				"audience": "Public",
				"title": "Welcome",
				"route": "/en/welcome",
				"body": { "type": "doc", "content": [] }
			}
		],
		"files": [
			{
				"documentId": "df_1",
				"spaceId": "sp_1",
				"version": 2,
				"locale": { "target": "en", "actual": "en", "fallback": false },
				"audience": "Public",
				"title": "Budget Sheet",
				"description": "FY27 quarterly plan",
				"route": "/en/files/budget-sheet",
				"originalFilename": "fy27-budget.xlsx",
				"extension": ".xlsx",
				"mediaType": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
				"byteSize": 4096,
				"previewKind": "download"
			}
		],
		"boards": [
			{
				"documentId": "bd_1",
				"spaceId": "sp_1",
				"version": 3,
				"drawingId": "drw_1",
				"drawingVersion": 3,
				"locale": { "target": "en", "actual": "en", "fallback": false },
				"audience": "Public",
				"title": "Deployment Flow",
				"description": "Blue-green release diagram",
				"route": "/en/boards/deployment-flow",
				"extractedText": "LoadBalancer BlueCluster GreenCluster"
			}
		]
	}`)

	docs, err := BuildReaderDocumentsWithDrawings("site_1", "pub_v3", manifestV3, nil)
	if err != nil {
		t.Fatalf("BuildReaderDocumentsWithDrawings: %v", err)
	}
	if len(docs) != 3 {
		t.Fatalf("got %d docs, want 3: %+v", len(docs), docs)
	}
	byID := map[string]ReaderDocument{}
	for _, doc := range docs {
		if verdict, issues, vErr := ValidateReaderDocument(doc); vErr != nil || verdict != VerdictValid {
			t.Fatalf("invalid reader doc %s: verdict=%s issues=%v err=%v", doc.DocumentID, verdict, issues, vErr)
		}
		byID[doc.DocumentID] = doc
	}
	fileDoc := byID["df_1"]
	if fileDoc.DocumentKind != "file" || fileDoc.Revision != 2 || fileDoc.FileExtension != ".xlsx" || fileDoc.OriginalFilename != "fy27-budget.xlsx" {
		t.Fatalf("unexpected reader file doc: %+v", fileDoc)
	}
	if !strings.Contains(strings.ToLower(fileDoc.BodyText), "excel") || !strings.Contains(fileDoc.BodyText, "fy27-budget.xlsx") {
		t.Fatalf("unexpected reader file bodyText: %q", fileDoc.BodyText)
	}
	boardDoc := byID["bd_1"]
	if boardDoc.DocumentKind != "board" || boardDoc.Revision != 3 {
		t.Fatalf("unexpected reader board doc: %+v", boardDoc)
	}
	if !strings.Contains(boardDoc.BodyText, "BlueCluster") || !strings.Contains(boardDoc.BodyText, "Blue-green release diagram") {
		t.Fatalf("unexpected reader board bodyText: %q", boardDoc.BodyText)
	}

	// Disabling includeNonKdocFiles omits files[] and boards[] in the next publication.
	manifestDisabled := []byte(`{
		"schema": "publication",
		"version": 3,
		"publicationId": "pub_v3_off",
		"site": { "siteId": "site_1", "projectId": "proj_1" },
		"documents": [
			{
				"documentId": "doc_1",
				"spaceId": "sp_1",
				"revision": 1,
				"locale": { "target": "en", "actual": "en", "fallback": false },
				"audience": "Public",
				"title": "Welcome",
				"route": "/en/welcome",
				"body": { "type": "doc", "content": [] }
			}
		]
	}`)
	disabledDocs, err := BuildReaderDocumentsWithDrawings("site_1", "pub_v3_off", manifestDisabled, nil)
	if err != nil {
		t.Fatalf("disabled manifest: %v", err)
	}
	if len(disabledDocs) != 1 || disabledDocs[0].DocumentID != "doc_1" {
		t.Fatalf("expected only kdoc doc when files/boards omitted, got %+v", disabledDocs)
	}
}
