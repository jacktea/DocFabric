package worker

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"sync"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/storage"
	"github.com/jacktea/DocFabric/backend/internal/transfer/source"
	"github.com/jacktea/DocFabric/pkg/transfer"
	"github.com/jacktea/DocFabric/pkg/transfer/nativepkg"
)

func TestTransferNativeV2MixedRoundtripApprovedFilterRollbackAndCrossFormatSkip(t *testing.T) {
	pool := requireDatabase(t)
	ctx := context.Background()

	org, proj, space, admin, _ := seedNativeImportDBFixture(t, pool, "nv2rt")
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("sql failed (%s): %v", sql, err)
		}
	}

	mem := storage.NewMemoryStore()
	var mu sync.Mutex
	var puts []string
	var deleted []string
	store := storage.WrapHooks(mem, storage.StoreHooks{
		AfterWrite: func(_ context.Context, _, key string) {
			mu.Lock()
			puts = append(puts, key)
			mu.Unlock()
		},
		AfterDelete: func(_ context.Context, key string) {
			mu.Lock()
			deleted = append(deleted, key)
			mu.Unlock()
		},
	})

	fileApprovedBytes := []byte("%PDF-1.4\napproved-manual-v2-bytes\n%%EOF\n")
	fileDraftBytes := []byte("plain-draft-notes-v1")
	boardSchemaV1 := []byte(`{"schemaVersion":1,"elements":[{"id":"b1","type":"rectangle","text":"Flow V1"}],"edges":[]}`)
	boardSVGV1 := []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect width="120" height="60"/></svg>`)
	boardPNGV1 := mustDecodeWorkerBase64(t, importWorkerPNG)
	boardSchemaDraft := []byte(`{"schemaVersion":1,"elements":[{"id":"b2","type":"rectangle","text":"Flow Draft"}],"edges":[]}`)
	boardSVGDraft := []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="160" height="80"><rect width="160" height="80"/></svg>`)

	mem.Set("nv2/file/approved-v2.pdf", fileApprovedBytes, "application/pdf")
	mem.Set("nv2/file/draft-v1.txt", fileDraftBytes, "text/plain")
	mem.Set("nv2/board/v1.schema.json", boardSchemaV1, "application/json")
	mem.Set("nv2/board/v1.svg", boardSVGV1, "image/svg+xml")
	mem.Set("nv2/board/v1.png", boardPNGV1, "image/png")
	mem.Set("nv2/board2/v1.schema.json", boardSchemaV1, "application/json")
	mem.Set("nv2/board2/v1.svg", boardSVGV1, "image/svg+xml")
	mem.Set("nv2/board2/v1.png", boardPNGV1, "image/png")
	mem.Set("nv2/board/draft.schema.json", boardSchemaDraft, "application/json")
	mem.Set("nv2/board/draft.svg", boardSVGDraft, "image/svg+xml")

	kdocID := "nv2rt-kdoc"
	fileApprovedID := "nv2rt-file-app"
	fileDraftID := "nv2rt-file-dft"
	boardApprovedID := "nv2rt-board-app"
	boardCleanID := "nv2rt-board-clean"
	nonKdocOnlySpace := "nv2rt-only-nk"

	exec(`INSERT INTO spaces(id,project_id,name,slug,permission_mode) VALUES($1,$2,'Non-KDoc Only','non-kdoc-only','inherit')`,
		nonKdocOnlySpace, proj)
	exec(`INSERT INTO documents(id,project_id,space_id,document_kind,slug,description,metadata_version) VALUES
 ($1,$3,$4,'kdoc','overview','','m1'),
 ($2,$3,$4,'file','manual-pdf','Approved PDF manual','m2'),
 ('nv2rt-file-dft',$3,$4,'file','draft-notes','Draft only text file','m3'),
 ('nv2rt-board-app',$3,$4,'board','arch-board','Board with unapproved draft','m4'),
 ('nv2rt-board-clean',$3,$4,'board','clean-board','Clean approved board','m5'),
 ('nv2rt-nk-file',$3,$5,'file','nk-file','Only file','m6'),
 ('nv2rt-nk-board',$3,$5,'board','nk-board','Only board','m7')`,
		kdocID, fileApprovedID, proj, space, nonKdocOnlySpace)

	exec(`INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,labels,metadata_version) VALUES
 ($1,$2,'document',NULL,10,$1,'{}'::jsonb,'n1'),
 ($3,$2,'document',NULL,20,$3,'{}'::jsonb,'n2'),
 ($4,$2,'document',NULL,30,$4,'{}'::jsonb,'n3'),
 ($5,$2,'document',NULL,40,$5,'{}'::jsonb,'n4'),
 ($6,$2,'document',NULL,50,$6,'{}'::jsonb,'n5'),
 ('nv2rt-nk-file',$7,'document',NULL,10,'nv2rt-nk-file','{}'::jsonb,'n6'),
 ('nv2rt-nk-board',$7,'document',NULL,20,'nv2rt-nk-board','{}'::jsonb,'n7')`,
		kdocID, space, fileApprovedID, fileDraftID, boardApprovedID, boardCleanID, nonKdocOnlySpace)

	// KDoc with internal documentLinks pointing to file and board documents.
	kdocBody, _ := json.Marshal(map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{
				"type": "paragraph", "id": "p_links",
				"content": []any{
					map[string]any{"type": "text", "text": "See "},
					map[string]any{
						"type": "text", "text": "Manual",
						"marks": []any{map[string]any{"type": "documentLink", "attrs": map[string]any{
							"documentId": fileApprovedID, "occurrenceId": "occ_file_1",
						}}},
					},
					map[string]any{"type": "text", "text": " and "},
					map[string]any{
						"type": "text", "text": "Architecture",
						"marks": []any{map[string]any{"type": "documentLink", "attrs": map[string]any{
							"documentId": boardApprovedID, "occurrenceId": "occ_board_1",
						}}},
					},
				},
			},
		},
	})
	exec(`INSERT INTO document_variants(document_id,locale) VALUES($1,'en')`, kdocID)
	exec(`INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
 VALUES($1,'en','wc_nv2_1','Overview','Internal',$2::jsonb)`, kdocID, string(kdocBody))
	exec(`INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
 VALUES($1,'en',1,'wc_nv2_1','Overview','Internal',$2::jsonb)`, kdocID, string(kdocBody))
	exec(`UPDATE document_variants SET approved_revision=1 WHERE document_id=$1 AND locale='en'`, kdocID)

	// File 1: v1 & v2, v2 approved.
	exec(`INSERT INTO document_file_versions(document_id,version,project_id,object_key,original_filename,extension,declared_media_type,media_type,byte_size,sha256,note,created_by_user_id) VALUES
 ($1,1,$2,'nv2/file/draft-v1.txt','old.txt','.txt','text/plain','text/plain',$3,$4,'v1',$5),
 ($1,2,$2,'nv2/file/approved-v2.pdf','manual.pdf','.pdf','application/pdf','application/pdf',$6,$7,'v2 approved',$5)`,
		fileApprovedID, proj,
		int64(len(fileDraftBytes)), sha256Hex(fileDraftBytes), admin,
		int64(len(fileApprovedBytes)), sha256Hex(fileApprovedBytes))
	exec(`INSERT INTO document_file_states(document_id,project_id,title,current_version,editorial_state,approved_version)
 VALUES($1,$2,'Product Manual',2,'approved',2)`, fileApprovedID, proj)

	// File 2: v1 draft only (unapproved).
	exec(`INSERT INTO document_file_versions(document_id,version,project_id,object_key,original_filename,extension,declared_media_type,media_type,byte_size,sha256,note,created_by_user_id) VALUES
 ($1,1,$2,'nv2/file/draft-v1.txt','notes.txt','.txt','text/plain','text/plain',$3,$4,'draft only',$5)`,
		fileDraftID, proj, int64(len(fileDraftBytes)), sha256Hex(fileDraftBytes), admin)
	exec(`INSERT INTO document_file_states(document_id,project_id,title,current_version,editorial_state,approved_version)
 VALUES($1,$2,'Draft Notes',1,'draft',NULL)`, fileDraftID, proj)

	// Boards: one with approved v1 + unapproved draft edits, one clean approved v1 (should export PNG).
	exec(`INSERT INTO drawings(id,project_id,title,current_version,created_by_user_id) VALUES
 ('nv2rt-drw-1',$1,'Arch V1',1,$2),
 ('nv2rt-drw-2',$1,'Clean V1',1,$2)`, proj, admin)
	exec(`INSERT INTO drawing_revisions(drawing_id,version,project_id,schema_object_key,schema_sha256,schema_byte_size,svg_object_key,svg_sha256,svg_byte_size,png_object_key,png_sha256,png_byte_size,width_px,height_px,extracted_text,created_by_user_id) VALUES
 ('nv2rt-drw-1',1,$1,'nv2/board/v1.schema.json',$2,$3,'nv2/board/v1.svg',$4,$5,'nv2/board/v1.png',$6,$7,120,60,'Flow V1',$8),
 ('nv2rt-drw-2',1,$1,'nv2/board2/v1.schema.json',$2,$3,'nv2/board2/v1.svg',$4,$5,'nv2/board2/v1.png',$6,$7,120,60,'Flow V1',$8)`,
		proj,
		sha256Hex(boardSchemaV1), int64(len(boardSchemaV1)),
		sha256Hex(boardSVGV1), int64(len(boardSVGV1)),
		sha256Hex(boardPNGV1), int64(len(boardPNGV1)),
		admin)
	exec(`INSERT INTO document_board_states(document_id,project_id,title,draft_version,draft_schema_object_key,draft_schema_sha256,draft_schema_byte_size,draft_svg_object_key,draft_svg_sha256,draft_svg_byte_size,draft_width_px,draft_height_px,draft_extracted_text,draft_updated_by_user_id,has_unapproved_changes,current_version,editorial_state,approved_version) VALUES
 ($1,$2,'Arch Board','bd_tok_1','nv2/board/draft.schema.json',$3,$4,'nv2/board/draft.svg',$5,$6,160,80,'Flow Draft',$7,true,NULL,'draft',NULL),
 ($8,$2,'Clean Board','bd_tok_2','nv2/board2/v1.schema.json',$9,$10,'nv2/board2/v1.svg',$11,$12,120,60,'Flow V1',$7,false,NULL,'draft',NULL)`,
		boardApprovedID, proj,
		sha256Hex(boardSchemaDraft), int64(len(boardSchemaDraft)),
		sha256Hex(boardSVGDraft), int64(len(boardSVGDraft)),
		admin, boardCleanID,
		sha256Hex(boardSchemaV1), int64(len(boardSchemaV1)),
		sha256Hex(boardSVGV1), int64(len(boardSVGV1)))
	exec(`INSERT INTO document_board_versions(document_id,version,project_id,drawing_id,drawing_version,note,created_by_user_id) VALUES
 ($1,1,$3,'nv2rt-drw-1',1,'approved v1',$4),
 ($2,1,$3,'nv2rt-drw-2',1,'clean v1',$4)`, boardApprovedID, boardCleanID, proj, admin)
	exec(`UPDATE document_board_states SET current_version=1, editorial_state='approved', approved_version=1 WHERE document_id IN ($1,$2)`, boardApprovedID, boardCleanID)

	// 1. Cross-format Stats skip file/board docs; non-KDoc-only space yields Exportable=0.
	wcLoader := source.New(pool, store, proj, admin, "en", transfer.ContentModeLatestDraft)
	mixedStats, err := wcLoader.Stats(ctx, space, "")
	if err != nil {
		t.Fatalf("Stats(mixed): %v", err)
	}
	if mixedStats.Exportable != 1 || mixedStats.SkippedNonKdoc != 4 {
		t.Fatalf("Stats(mixed) = %+v, want exportable=1 skippedNonKdoc=4", mixedStats)
	}
	nkStats, err := wcLoader.Stats(ctx, nonKdocOnlySpace, "")
	if err != nil {
		t.Fatalf("Stats(nonKdocOnly): %v", err)
	}
	if nkStats.Exportable != 0 || nkStats.SkippedNonKdoc != 2 {
		t.Fatalf("Stats(nonKdocOnly) = %+v, want exportable=0 skippedNonKdoc=2", nkStats)
	}

	// 2. Native export working_copy emits formatVersion 2 with all 5 docs (no full history).
	var wcBuf bytes.Buffer
	wcRes, err := wcLoader.WriteNativeSpacePackage(ctx, &wcBuf, space, "", nil)
	if err != nil {
		t.Fatalf("WriteNativeSpacePackage(working_copy): %v", err)
	}
	if wcRes.Manifest.FormatVersion != nativepkg.FormatVersionV2 {
		t.Fatalf("formatVersion=%d, want 2", wcRes.Manifest.FormatVersion)
	}
	if wcRes.Manifest.Stats.FileCount != 2 || wcRes.Manifest.Stats.BoardCount != 2 || wcRes.Manifest.Stats.DocumentCount != 5 {
		t.Fatalf("unexpected v2 stats: %+v", wcRes.Manifest.Stats)
	}
	wcArch, err := nativepkg.OpenArchiveBytes(wcBuf.Bytes(), nil)
	if err != nil {
		t.Fatalf("OpenArchiveBytes(wc): %v", err)
	}
	findBoard := func(arch *nativepkg.Archive, docID string) *nativepkg.BoardDocumentEntry {
		for i := range arch.Boards {
			if arch.Boards[i].DocumentID == docID {
				return &arch.Boards[i]
			}
		}
		return nil
	}
	hasFile := func(arch *nativepkg.Archive, docID string) bool {
		for i := range arch.Files {
			if arch.Files[i].DocumentID == docID {
				return true
			}
		}
		return false
	}
	cleanBoard := findBoard(wcArch, boardCleanID)
	if cleanBoard == nil || cleanBoard.PNGBlobPath == nil {
		t.Fatalf("clean approved board should export PNG snapshot, got %+v", cleanBoard)
	}
	dirtyBoard := findBoard(wcArch, boardApprovedID)
	if dirtyBoard == nil || dirtyBoard.WidthPx != 160 {
		t.Fatalf("dirty board in working_copy should export draft (width=160), got %+v", dirtyBoard)
	}

	// 3. Native export approved skips unapproved file and exports board's approved v1 snapshot.
	appLoader := source.New(pool, store, proj, admin, "en", transfer.ContentModeApproved)
	var appBuf bytes.Buffer
	appRes, err := appLoader.WriteNativeSpacePackage(ctx, &appBuf, space, "", nil)
	if err != nil {
		t.Fatalf("WriteNativeSpacePackage(approved): %v", err)
	}
	if appRes.Manifest.FormatVersion != nativepkg.FormatVersionV2 {
		t.Fatalf("approved formatVersion=%d, want 2", appRes.Manifest.FormatVersion)
	}
	if appRes.Manifest.Stats.FileCount != 1 || appRes.Manifest.Stats.BoardCount != 2 || appRes.Manifest.Stats.DocumentCount != 4 {
		t.Fatalf("unexpected approved stats: %+v", appRes.Manifest.Stats)
	}
	appArch, err := nativepkg.OpenArchiveBytes(appBuf.Bytes(), nil)
	if err != nil {
		t.Fatalf("OpenArchiveBytes(app): %v", err)
	}
	appBoard := findBoard(appArch, boardApprovedID)
	if appBoard == nil || appBoard.WidthPx != 120 || appBoard.PNGBlobPath == nil {
		t.Fatalf("approved board should export v1 snapshot (width=120 + PNG), got %+v", appBoard)
	}
	if hasFile(appArch, fileDraftID) {
		t.Fatalf("unapproved file should not appear in approved export")
	}

	// 4. Import v2 package into a new space -> all docs reset to v1 draft + links remapped.
	nameOverride := "Imported Mixed V2"
	slugOverride := "imported-mixed-v2"
	impRes, err := core.CommitNativePackageImport(ctx, pool, store, core.NativeImportCommitInput{
		OrganizationID:      org,
		ProjectID:           proj,
		ActorID:             admin,
		Mode:                core.NativeImportModeNewSpace,
		SpaceNameOverride:   &nameOverride,
		SpaceSlugOverride:   &slugOverride,
		SnippetFallbackMode: "strict",
		Archive:             appArch,
	})
	if err != nil {
		t.Fatalf("CommitNativePackageImport(v2): %v", err)
	}
	if impRes.FilesCreated != 1 || impRes.BoardsCreated != 2 || impRes.DocumentsCreated != 4 {
		t.Fatalf("unexpected import counts: %+v", impRes)
	}
	var badFiles, badBoards int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM document_file_states fs
 JOIN documents d ON d.id=fs.document_id
 WHERE d.space_id=$1 AND (fs.current_version<>1 OR fs.editorial_state<>'draft' OR fs.approved_version IS NOT NULL OR fs.review_version IS NOT NULL)`,
		impRes.CreatedSpaceID).Scan(&badFiles); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM document_board_states bs
 JOIN documents d ON d.id=bs.document_id
 WHERE d.space_id=$1 AND (bs.current_version<>1 OR bs.editorial_state<>'draft' OR bs.approved_version IS NOT NULL OR bs.review_version IS NOT NULL)`,
		impRes.CreatedSpaceID).Scan(&badBoards); err != nil {
		t.Fatal(err)
	}
	if badFiles != 0 || badBoards != 0 {
		t.Fatalf("imported file/board must reset to v1 draft: badFiles=%d badBoards=%d", badFiles, badBoards)
	}
	var remappedBodyRaw []byte
	if err := pool.QueryRow(ctx, `SELECT wc.body FROM document_working_copies wc
 JOIN documents d ON d.id=wc.document_id
 WHERE d.space_id=$1 AND d.document_kind='kdoc' LIMIT 1`, impRes.CreatedSpaceID).Scan(&remappedBodyRaw); err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(remappedBodyRaw, []byte(fileApprovedID)) || bytes.Contains(remappedBodyRaw, []byte(boardApprovedID)) {
		t.Fatalf("expected original file/board IDs to be remapped, got %s", remappedBodyRaw)
	}
	if impRes.LinksResolved != 2 {
		t.Fatalf("expected 2 resolved links to imported file/board, got %d (unresolved=%d)", impRes.LinksResolved, impRes.LinksUnresolved)
	}

	// 5. Forced failure during commit leaves zero DB residue and cleans up uploaded orphan keys.
	mu.Lock()
	putsBefore := len(puts)
	delBefore := len(deleted)
	mu.Unlock()
	sentinel := errors.New("forced progress failure")
	rbName := "Rollback Mixed V2"
	rbSlug := "rollback-mixed-v2"
	_, failErr := core.CommitNativePackageImport(ctx, pool, store, core.NativeImportCommitInput{
		OrganizationID:      org,
		ProjectID:           proj,
		ActorID:             admin,
		Mode:                core.NativeImportModeNewSpace,
		SpaceNameOverride:   &rbName,
		SpaceSlugOverride:   &rbSlug,
		SnippetFallbackMode: "strict",
		Archive:             appArch,
		OnProgress: func(context.Context, int) error {
			return sentinel
		},
	})
	if !errors.Is(failErr, sentinel) {
		t.Fatalf("expected sentinel rollback error, got %v", failErr)
	}
	var leakedSpaces int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM spaces WHERE project_id=$1 AND slug='rollback-mixed-v2'`, proj).Scan(&leakedSpaces); err != nil {
		t.Fatal(err)
	}
	if leakedSpaces != 0 {
		t.Fatalf("rollback leaked %d spaces", leakedSpaces)
	}
	mu.Lock()
	uploadedOnFail := len(puts) - putsBefore
	deletedOnFail := len(deleted) - delBefore
	mu.Unlock()
	if uploadedOnFail == 0 || deletedOnFail < uploadedOnFail {
		t.Fatalf("expected all %d orphan uploaded blobs cleaned up on rollback, deleted=%d", uploadedOnFail, deletedOnFail)
	}
}

func TestTransferNativeV2ImportValidatesFileMagicBytesAndSVG(t *testing.T) {
	pool := requireDatabase(t)
	ctx := context.Background()
	org, proj, _, admin, _ := seedNativeImportDBFixture(t, pool, "nv2sec")
	store := storage.NewMemoryStore()

	buildPkg := func(files []struct {
		docID, name, ext, mediaType string
		data                        []byte
	}) *nativepkg.Archive {
		t.Helper()
		var buf bytes.Buffer
		sw, err := nativepkg.NewStreamWriter(&buf, nativepkg.WriterConfig{
			Kind:        nativepkg.KindSpace,
			Scope:       nativepkg.ScopeFull,
			ContentMode: nativepkg.ContentModeWorkingCopy,
		})
		if err != nil {
			t.Fatal(err)
		}
		var nodes []nativepkg.SpaceNode
		var entries []nativepkg.FileDocumentEntry
		for i, f := range files {
			sum := sha256Hex(f.data)
			ref, err := sw.WriteStoredBlob(sum, bytes.NewReader(f.data), nativepkg.DefaultMaxFileBytes)
			if err != nil {
				t.Fatal(err)
			}
			docID := f.docID
			nodes = append(nodes, nativepkg.SpaceNode{
				OriginalID: docID, Kind: nativepkg.NodeKindDocument, Position: i + 1, DocumentID: &docID, DocumentKind: nativepkg.DocumentKindFile,
			})
			if err := sw.WriteDocument(nativepkg.DocumentMetadata{OriginalID: docID, DocumentKind: nativepkg.DocumentKindFile}); err != nil {
				t.Fatal(err)
			}
			entries = append(entries, nativepkg.FileDocumentEntry{
				DocumentID:        docID,
				Title:             f.name,
				OriginalFilename:  f.name,
				Extension:         f.ext,
				DeclaredMediaType: f.mediaType,
				MediaType:         f.mediaType,
				ByteSize:          ref.Bytes,
				SHA256:            ref.SHA256,
				BlobPath:          ref.Path,
				SourceState:       nativepkg.ContentModeWorkingCopy,
				SourceVersion:     1,
			})
		}
		if err := sw.WriteSpace(nativepkg.SpaceSnapshot{
			Space: nativepkg.SpaceMetadata{OriginalID: "sp_nv2sec", Name: "Sec Space", Slug: "sec-space", DefaultAudience: "Internal"},
			Nodes: nodes,
		}); err != nil {
			t.Fatal(err)
		}
		if err := sw.WriteFiles(entries); err != nil {
			t.Fatal(err)
		}
		if _, err := sw.Close(); err != nil {
			t.Fatal(err)
		}
		arch, err := nativepkg.OpenArchiveBytes(buf.Bytes(), nil)
		if err != nil {
			t.Fatal(err)
		}
		return arch
	}

	arch := buildPkg([]struct {
		docID, name, ext, mediaType string
		data                        []byte
	}{
		{"nv2sec-spoof-pdf", "spoof.pdf", ".pdf", "application/pdf", []byte("<!doctype html><script>alert(1)</script>")},
		{"nv2sec-evil-svg", "evil.svg", ".svg", "image/svg+xml", []byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`)},
		{"nv2sec-valid-pdf", "valid.pdf", ".pdf", "application/pdf", []byte("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n")},
	})

	nameOverride := "Imported Sec V2"
	slugOverride := "imported-sec-v2"
	res, err := core.CommitNativePackageImport(ctx, pool, store, core.NativeImportCommitInput{
		OrganizationID:      org,
		ProjectID:           proj,
		ActorID:             admin,
		Mode:                core.NativeImportModeNewSpace,
		SpaceNameOverride:   &nameOverride,
		SpaceSlugOverride:   &slugOverride,
		SnippetFallbackMode: "strict",
		Archive:             arch,
	})
	if err != nil {
		t.Fatalf("CommitNativePackageImport(nv2sec): %v", err)
	}
	got := map[string][2]string{}
	rows, err := pool.Query(ctx, `SELECT fv.original_filename, fv.media_type, fv.declared_media_type
 FROM document_file_versions fv
 JOIN documents d ON d.id=fv.document_id
 WHERE d.space_id=$1`, res.CreatedSpaceID)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	for rows.Next() {
		var name, mt, declared string
		if err := rows.Scan(&name, &mt, &declared); err != nil {
			t.Fatal(err)
		}
		got[name] = [2]string{mt, declared}
	}
	if got["spoof.pdf"] != [2]string{"application/octet-stream", "application/pdf"} {
		t.Fatalf("spoof.pdf not downgraded: got %v", got["spoof.pdf"])
	}
	if got["evil.svg"] != [2]string{"application/octet-stream", "image/svg+xml"} {
		t.Fatalf("evil.svg not downgraded: got %v", got["evil.svg"])
	}
	if got["valid.pdf"] != [2]string{"application/pdf", "application/pdf"} {
		t.Fatalf("valid.pdf should stay application/pdf: got %v", got["valid.pdf"])
	}

	// Blocked extension disguised via raw Extension field must be rejected.
	badArch := buildPkg([]struct {
		docID, name, ext, mediaType string
		data                        []byte
	}{
		{"nv2sec-exe", "notes.txt", ".exe", "application/octet-stream", []byte("MZ")},
	})
	badName := "Imported Bad Ext"
	badSlug := "imported-bad-ext"
	_, badErr := core.CommitNativePackageImport(ctx, pool, store, core.NativeImportCommitInput{
		OrganizationID:      org,
		ProjectID:           proj,
		ActorID:             admin,
		Mode:                core.NativeImportModeNewSpace,
		SpaceNameOverride:   &badName,
		SpaceSlugOverride:   &badSlug,
		SnippetFallbackMode: "strict",
		Archive:             badArch,
	})
	if !errors.Is(badErr, core.ErrImportBodyInvalid) {
		t.Fatalf("expected ErrImportBodyInvalid for blocked extension, got %v", badErr)
	}
}
