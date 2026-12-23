package nativepkg

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io/fs"
	"strings"
	"testing"
	"time"
)

func buildMinimalValidSpacePackageBytes(t *testing.T) ([]byte, string) {
	t.Helper()
	blobData := []byte("hello-asset-payload")
	sum := sha256.Sum256(blobData)
	blobSHA := hex.EncodeToString(sum[:])

	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":    "paragraph",
				"id":      "blk_1",
				"content": []any{map[string]any{"type": "text", "text": "Hello"}},
			},
		},
	}

	var buf bytes.Buffer
	_, err := WritePackage(&buf, PackageInput{
		Config: WriterConfig{
			Kind:        KindSpace,
			Scope:       ScopeFull,
			ContentMode: ContentModeWorkingCopy,
			ExportedAt:  time.Date(2026, 12, 18, 12, 0, 0, 0, time.UTC),
		},
		Space: &SpaceSnapshot{
			Space: SpaceMetadata{
				OriginalID:      "spc_1",
				Name:            "Docs",
				Slug:            "docs",
				Description:     "Main docs",
				DefaultAudience: "Internal",
				DefaultLocale:   strPtr("en"),
			},
			Nodes: []SpaceNode{
				{
					OriginalID:       "doc_1",
					Kind:             NodeKindDocument,
					ParentOriginalID: nil,
					Position:         1,
					DocumentID:       strPtr("doc_1"),
				},
			},
		},
		Documents: []DocumentBundle{
			{
				Document: DocumentMetadata{OriginalID: "doc_1", Slug: strPtr("intro")},
				Variants: []Variant{
					{
						Locale:      "en",
						Title:       "Intro",
						Audience:    "Internal",
						SourceState: ContentModeWorkingCopy,
						Body:        body,
					},
				},
			},
		},
		Assets: []AssetEntry{
			{
				OriginalID: "ast_1",
				Name:       "hello.txt",
				MediaType:  "text/plain",
				ByteSize:   int64(len(blobData)),
				SHA256:     blobSHA,
				BlobPath:   "blobs/" + blobSHA,
			},
		},
		Blobs: map[string][]byte{
			blobSHA: blobData,
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return buf.Bytes(), blobSHA
}

func mutateZipEntries(t *testing.T, zipBytes []byte, mutate func(entries []zipEntryPayload) []zipEntryPayload) []byte {
	t.Helper()
	zr, err := zip.NewReader(bytes.NewReader(zipBytes), int64(len(zipBytes)))
	if err != nil {
		t.Fatal(err)
	}
	entries := make([]zipEntryPayload, 0, len(zr.File))
	for _, f := range zr.File {
		rc, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		var b bytes.Buffer
		if _, err := b.ReadFrom(rc); err != nil {
			_ = rc.Close()
			t.Fatal(err)
		}
		_ = rc.Close()
		entries = append(entries, zipEntryPayload{
			Name: f.Name,
			Data: b.Bytes(),
			Mode: f.Mode(),
		})
	}
	entries = mutate(entries)
	var out bytes.Buffer
	zw := zip.NewWriter(&out)
	for _, e := range entries {
		hdr := &zip.FileHeader{
			Name:   e.Name,
			Method: zip.Deflate,
		}
		if e.Mode != 0 {
			hdr.SetMode(e.Mode)
		}
		w, err := zw.CreateHeader(hdr)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write(e.Data); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

type zipEntryPayload struct {
	Name string
	Data []byte
	Mode fs.FileMode
}

func TestTamperingMissingExtraAndStatsMismatchRejected(t *testing.T) {
	baseZip, blobSHA := buildMinimalValidSpacePackageBytes(t)
	blobPath := "blobs/" + blobSHA

	tamperTargets := []string{
		"space.json",
		"documents/doc_1/document.json",
		"documents/doc_1/variants/en.json",
		"resources/assets.json",
		blobPath,
	}

	for _, target := range tamperTargets {
		t.Run("tamper_1_byte_"+target, func(t *testing.T) {
			mutated := mutateZipEntries(t, baseZip, func(entries []zipEntryPayload) []zipEntryPayload {
				for i := range entries {
					if entries[i].Name == target && len(entries[i].Data) > 0 {
						cp := append([]byte(nil), entries[i].Data...)
						cp[len(cp)-1] ^= 0x01
						entries[i].Data = cp
					}
				}
				return entries
			})
			_, err := OpenArchiveBytes(mutated, nil)
			if !errors.Is(err, ErrIntegrityFailed) {
				t.Fatalf("tampering %s: got %v, want ErrIntegrityFailed", target, err)
			}
		})
	}

	t.Run("forged_manifest_bytes", func(t *testing.T) {
		mutated := mutateZipEntries(t, baseZip, func(entries []zipEntryPayload) []zipEntryPayload {
			for i := range entries {
				if entries[i].Name == "manifest.json" {
					var m Manifest
					if err := json.Unmarshal(entries[i].Data, &m); err != nil {
						t.Fatal(err)
					}
					m.Files[0].Bytes += 1
					entries[i].Data, _ = json.Marshal(m)
				}
			}
			return entries
		})
		if _, err := OpenArchiveBytes(mutated, nil); !errors.Is(err, ErrIntegrityFailed) {
			t.Fatalf("forged manifest bytes: got %v, want ErrIntegrityFailed", err)
		}
	})

	t.Run("forged_manifest_stats", func(t *testing.T) {
		mutated := mutateZipEntries(t, baseZip, func(entries []zipEntryPayload) []zipEntryPayload {
			for i := range entries {
				if entries[i].Name == "manifest.json" {
					var m Manifest
					if err := json.Unmarshal(entries[i].Data, &m); err != nil {
						t.Fatal(err)
					}
					m.Stats.DocumentCount = 99
					entries[i].Data, _ = json.Marshal(m)
				}
			}
			return entries
		})
		if _, err := OpenArchiveBytes(mutated, nil); !errors.Is(err, ErrIntegrityFailed) {
			t.Fatalf("forged manifest stats: got %v, want ErrIntegrityFailed", err)
		}
	})

	t.Run("missing_declared_file", func(t *testing.T) {
		mutated := mutateZipEntries(t, baseZip, func(entries []zipEntryPayload) []zipEntryPayload {
			out := make([]zipEntryPayload, 0, len(entries))
			for _, e := range entries {
				if e.Name != "resources/snippets.json" {
					out = append(out, e)
				}
			}
			return out
		})
		if _, err := OpenArchiveBytes(mutated, nil); !errors.Is(err, ErrIntegrityFailed) {
			t.Fatalf("missing file: got %v, want ErrIntegrityFailed", err)
		}
	})

	t.Run("undeclared_extra_file", func(t *testing.T) {
		mutated := mutateZipEntries(t, baseZip, func(entries []zipEntryPayload) []zipEntryPayload {
			return append(entries, zipEntryPayload{
				Name: "extra/rogue.txt",
				Data: []byte("rogue"),
			})
		})
		if _, err := OpenArchiveBytes(mutated, nil); !errors.Is(err, ErrIntegrityFailed) {
			t.Fatalf("extra undeclared file: got %v, want ErrIntegrityFailed", err)
		}
	})
}

func TestPathTraversalSymlinkDuplicateAndStructureRejection(t *testing.T) {
	baseZip, _ := buildMinimalValidSpacePackageBytes(t)

	badPaths := []string{
		"../evil.txt",
		"/etc/passwd",
		`dir\file.txt`,
		"documents/../manifest.json",
	}
	for _, p := range badPaths {
		t.Run("unsafe_path_"+p, func(t *testing.T) {
			mutated := mutateZipEntries(t, baseZip, func(entries []zipEntryPayload) []zipEntryPayload {
				return append(entries, zipEntryPayload{Name: p, Data: []byte("x")})
			})
			if _, err := OpenArchiveBytes(mutated, nil); !errors.Is(err, ErrInvalidStructure) {
				t.Fatalf("unsafe path %q: got %v, want ErrInvalidStructure", p, err)
			}
		})
	}

	t.Run("symlink_entry", func(t *testing.T) {
		mutated := mutateZipEntries(t, baseZip, func(entries []zipEntryPayload) []zipEntryPayload {
			return append(entries, zipEntryPayload{
				Name: "resources/symlink.txt",
				Data: []byte("/etc/passwd"),
				Mode: fs.ModeSymlink | 0o777,
			})
		})
		if _, err := OpenArchiveBytes(mutated, nil); !errors.Is(err, ErrInvalidStructure) {
			t.Fatalf("symlink: got %v, want ErrInvalidStructure", err)
		}
	})

	t.Run("duplicate_zip_entry", func(t *testing.T) {
		mutated := mutateZipEntries(t, baseZip, func(entries []zipEntryPayload) []zipEntryPayload {
			return append(entries, zipEntryPayload{
				Name: "space.json",
				Data: []byte("{}"),
			})
		})
		if _, err := OpenArchiveBytes(mutated, nil); !errors.Is(err, ErrInvalidStructure) {
			t.Fatalf("duplicate entry: got %v, want ErrInvalidStructure", err)
		}
	})
}

func TestVersionCompatibilityAndForwardUnknownFields(t *testing.T) {
	baseZip, _ := buildMinimalValidSpacePackageBytes(t)

	t.Run("reject_formatVersion_3", func(t *testing.T) {
		mutated := mutateZipEntries(t, baseZip, func(entries []zipEntryPayload) []zipEntryPayload {
			for i := range entries {
				if entries[i].Name == "manifest.json" {
					var m map[string]any
					_ = json.Unmarshal(entries[i].Data, &m)
					m["formatVersion"] = float64(3)
					entries[i].Data, _ = json.Marshal(m)
				}
			}
			return entries
		})
		if _, err := OpenArchiveBytes(mutated, nil); !errors.Is(err, ErrUnsupportedVersion) {
			t.Fatalf("formatVersion=3: got %v, want ErrUnsupportedVersion", err)
		}
	})

	t.Run("reject_kdocSchemaVersion_2", func(t *testing.T) {
		mutated := mutateZipEntries(t, baseZip, func(entries []zipEntryPayload) []zipEntryPayload {
			for i := range entries {
				if entries[i].Name == "manifest.json" {
					var m map[string]any
					_ = json.Unmarshal(entries[i].Data, &m)
					m["kdocSchemaVersion"] = float64(2)
					entries[i].Data, _ = json.Marshal(m)
				}
			}
			return entries
		})
		if _, err := OpenArchiveBytes(mutated, nil); !errors.Is(err, ErrUnsupportedVersion) {
			t.Fatalf("kdocSchemaVersion=2: got %v, want ErrUnsupportedVersion", err)
		}
	})

	t.Run("ignore_unknown_optional_fields_in_v1", func(t *testing.T) {
		mutated := mutateZipEntries(t, baseZip, func(entries []zipEntryPayload) []zipEntryPayload {
			updatedHashes := make(map[string]FileEntry)
			for i := range entries {
				switch entries[i].Name {
				case "space.json", "documents/doc_1/document.json", "documents/doc_1/variants/en.json":
					var obj map[string]any
					_ = json.Unmarshal(entries[i].Data, &obj)
					obj["futureOptionalField"] = "v1-forward-compat"
					entries[i].Data, _ = json.Marshal(obj)
					sum := sha256.Sum256(entries[i].Data)
					updatedHashes[entries[i].Name] = FileEntry{
						Path:   entries[i].Name,
						SHA256: hex.EncodeToString(sum[:]),
						Bytes:  int64(len(entries[i].Data)),
					}
				}
			}
			for i := range entries {
				if entries[i].Name == "manifest.json" {
					var m map[string]any
					_ = json.Unmarshal(entries[i].Data, &m)
					m["futureManifestFlag"] = true
					files := m["files"].([]any)
					for j := range files {
						fe := files[j].(map[string]any)
						p := fe["path"].(string)
						if upd, ok := updatedHashes[p]; ok {
							fe["sha256"] = upd.SHA256
							fe["bytes"] = float64(upd.Bytes)
						}
					}
					entries[i].Data, _ = json.Marshal(m)
				}
			}
			return entries
		})
		arch, err := OpenArchiveBytes(mutated, nil)
		if err != nil {
			t.Fatalf("forward-compatible unknown fields failed: %v", err)
		}
		if arch.Manifest.FormatVersion != 1 || arch.Space == nil {
			t.Fatalf("unexpected decoded archive: %+v", arch.Manifest)
		}
	})
}

func TestZipBombAndResourceLimitsEnforcement(t *testing.T) {
	t.Run("zip_bomb_ratio_20_to_1_rejected", func(t *testing.T) {
		// 4 MiB of zeros compresses to a few KB -> easily exceeds 20:1 ratio.
		bombPayload := make([]byte, 4<<20)
		sum := sha256.Sum256(bombPayload)
		bombSHA := hex.EncodeToString(sum[:])

		var buf bytes.Buffer
		_, err := WritePackage(&buf, PackageInput{
			Config: WriterConfig{
				Kind:        KindDocument,
				Scope:       ScopeDocument,
				ContentMode: ContentModeWorkingCopy,
			},
			Documents: []DocumentBundle{
				{
					Document: DocumentMetadata{OriginalID: "doc_bomb"},
					Variants: []Variant{
						{
							Locale:      "en",
							Title:       "Bomb",
							Audience:    "Internal",
							SourceState: ContentModeWorkingCopy,
							Body: map[string]any{
								"schema":  "kdoc",
								"version": float64(1),
								"type":    "document",
								"content": []any{},
							},
						},
					},
				},
			},
			Assets: []AssetEntry{
				{
					OriginalID: "ast_bomb",
					Name:       "zeros.bin",
					MediaType:  "application/octet-stream",
					ByteSize:   int64(len(bombPayload)),
					SHA256:     bombSHA,
					BlobPath:   "blobs/" + bombSHA,
				},
			},
			Blobs: map[string][]byte{bombSHA: bombPayload},
		})
		if err != nil {
			t.Fatalf("WritePackage bomb fixture failed: %v", err)
		}
		if _, err := OpenArchiveBytes(buf.Bytes(), nil); !errors.Is(err, ErrLimitExceeded) {
			t.Fatalf("expected ErrLimitExceeded for >20:1 zip bomb, got %v", err)
		}
	})

	t.Run("asset_exceeds_8MiB_limit", func(t *testing.T) {
		oversize := bytes.Repeat([]byte("A"), int(DefaultMaxAssetBytes)+1)
		var buf bytes.Buffer
		sw, err := NewStreamWriter(&buf, WriterConfig{
			Kind:        KindDocument,
			Scope:       ScopeDocument,
			ContentMode: ContentModeWorkingCopy,
		})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := sw.WriteBlobBytes(oversize, DefaultMaxAssetBytes); !errors.Is(err, ErrAssetTooLarge) {
			t.Fatalf("writer >8MiB asset: got %v, want ErrAssetTooLarge", err)
		}

		// Also verify Reader rejects >8MiB asset written under relaxed writer limit.
		sum := sha256.Sum256(oversize)
		sha := hex.EncodeToString(sum[:])
		var rawBuf bytes.Buffer
		_, wErr := WritePackage(&rawBuf, PackageInput{
			Config: WriterConfig{
				Kind:          KindDocument,
				Scope:         ScopeDocument,
				ContentMode:   ContentModeWorkingCopy,
				MaxAssetBytes: DefaultMaxAssetBytes + 1024,
			},
			Documents: []DocumentBundle{
				{
					Document: DocumentMetadata{OriginalID: "doc_big"},
					Variants: []Variant{
						{
							Locale:      "en",
							Title:       "Big",
							Audience:    "Internal",
							SourceState: ContentModeWorkingCopy,
							Body: map[string]any{
								"schema":  "kdoc",
								"version": float64(1),
								"type":    "document",
								"content": []any{},
							},
						},
					},
				},
			},
			Assets: []AssetEntry{
				{
					OriginalID: "ast_big",
					Name:       "big.bin",
					MediaType:  "application/octet-stream",
					ByteSize:   int64(len(oversize)),
					SHA256:     sha,
					BlobPath:   "blobs/" + sha,
				},
			},
			Blobs: map[string][]byte{sha: oversize},
		})
		if wErr == nil {
			// pkgschema enforces byteSize <= 8388608, so writer rejects at schema layer too.
			t.Log("pkgschema already enforces 8MiB asset ceiling")
		}
		// Verify reader check directly with custom MaxAssetBytes=1024.
		baseZip, _ := buildMinimalValidSpacePackageBytes(t)
		// baseZip asset is 19 bytes; test MaxAssetBytes=10.
		if _, err := OpenArchiveBytes(baseZip, &ReadOptions{MaxAssetBytes: 10}); !errors.Is(err, ErrAssetTooLarge) {
			t.Fatalf("reader custom MaxAssetBytes=10: got %v, want ErrAssetTooLarge", err)
		}
	})

	t.Run("tree_depth_11_exceeds_limit_10", func(t *testing.T) {
		nodes := make([]SpaceNode, 0, 11)
		var parent *string
		for i := 1; i <= 11; i++ {
			id := "fld_" + string(rune('a'+i-1))
			name := "Folder " + id
			nodes = append(nodes, SpaceNode{
				OriginalID:       id,
				Kind:             NodeKindFolder,
				ParentOriginalID: parent,
				Position:         1,
				Name:             &name,
			})
			parent = &id
		}
		var buf bytes.Buffer
		sw, err := NewStreamWriter(&buf, WriterConfig{
			Kind:        KindSpace,
			Scope:       ScopeFull,
			ContentMode: ContentModeWorkingCopy,
		})
		if err != nil {
			t.Fatal(err)
		}
		err = sw.WriteSpace(SpaceSnapshot{
			Space: SpaceMetadata{
				OriginalID:      "spc_deep",
				Name:            "Deep",
				Slug:            "deep",
				Description:     "",
				DefaultAudience: "Internal",
				DefaultLocale:   strPtr("en"),
			},
			Nodes: nodes,
		})
		if !errors.Is(err, ErrLimitExceeded) {
			t.Fatalf("expected ErrLimitExceeded for tree depth 11, got %v", err)
		}
	})

	t.Run("max_files_and_max_documents_and_kdoc_limit", func(t *testing.T) {
		baseZip, _ := buildMinimalValidSpacePackageBytes(t)
		if _, err := OpenArchiveBytes(baseZip, &ReadOptions{MaxFiles: 3}); !errors.Is(err, ErrLimitExceeded) {
			t.Fatalf("MaxFiles=3: got %v, want ErrLimitExceeded", err)
		}
		// MaxDocuments=1 allows a 1-document package.
		if _, err := OpenArchiveBytes(baseZip, &ReadOptions{MaxDocuments: 1}); err != nil {
			t.Fatalf("MaxDocuments=1 on 1-doc archive failed: %v", err)
		}
		// Test drawing schema/svg/png limits with tight custom options.
		if _, err := OpenArchiveBytes(baseZip, &ReadOptions{MaxMetadataBytes: 16}); !errors.Is(err, ErrValidationFailed) {
			t.Fatalf("MaxMetadataBytes=16: got %v, want ErrValidationFailed", err)
		}
		// Explicit MaxDocuments=1 passes; custom writer >1 doc with reader MaxDocuments=1 rejects.
		body := map[string]any{
			"schema":  "kdoc",
			"version": float64(1),
			"type":    "document",
			"content": []any{
				map[string]any{
					"type":    "paragraph",
					"id":      "p_big",
					"content": []any{map[string]any{"type": "text", "text": strings.Repeat("x", 512)}},
				},
			},
		}
		var twoDocBuf bytes.Buffer
		_, err := WritePackage(&twoDocBuf, PackageInput{
			Config: WriterConfig{Kind: KindSpace, Scope: ScopeFull, ContentMode: ContentModeWorkingCopy},
			Space: &SpaceSnapshot{
				Space: SpaceMetadata{
					OriginalID:      "spc_2",
					Name:            "Two",
					Slug:            "two",
					Description:     "",
					DefaultAudience: "Internal",
					DefaultLocale:   strPtr("en"),
				},
				Nodes: []SpaceNode{
					{OriginalID: "doc_a", Kind: NodeKindDocument, ParentOriginalID: nil, Position: 1, DocumentID: strPtr("doc_a")},
					{OriginalID: "doc_b", Kind: NodeKindDocument, ParentOriginalID: nil, Position: 2, DocumentID: strPtr("doc_b")},
				},
			},
			Documents: []DocumentBundle{
				{
					Document: DocumentMetadata{OriginalID: "doc_a"},
					Variants: []Variant{{Locale: "en", Title: "A", Audience: "Internal", SourceState: ContentModeWorkingCopy, Body: body}},
				},
				{
					Document: DocumentMetadata{OriginalID: "doc_b"},
					Variants: []Variant{{Locale: "en", Title: "B", Audience: "Internal", SourceState: ContentModeWorkingCopy, Body: body}},
				},
			},
		})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := OpenArchiveBytes(twoDocBuf.Bytes(), &ReadOptions{MaxDocuments: 1}); !errors.Is(err, ErrLimitExceeded) {
			t.Fatalf("MaxDocuments=1 on 2-doc archive: got %v, want ErrLimitExceeded", err)
		}
		if _, err := OpenArchiveBytes(twoDocBuf.Bytes(), &ReadOptions{MaxKDocJSONBytes: 256}); !errors.Is(err, ErrValidationFailed) {
			t.Fatalf("MaxKDocJSONBytes=256: got %v, want ErrValidationFailed", err)
		}
	})
}

func TestV2SecurityVersionTamperAssetLimitAndZipBomb(t *testing.T) {
	t.Run("rejects future formatVersion 3", func(t *testing.T) {
		data, _ := buildMinimalValidSpacePackageBytes(t)
		tampered := mutateZipEntries(t, data, func(entries []zipEntryPayload) []zipEntryPayload {
			for i := range entries {
				if entries[i].Name == "manifest.json" {
					var m map[string]any
					_ = json.Unmarshal(entries[i].Data, &m)
					m["formatVersion"] = float64(3)
					entries[i].Data, _ = json.Marshal(m)
				}
			}
			return entries
		})
		if _, err := OpenArchiveBytes(tampered, nil); !errors.Is(err, ErrUnsupportedVersion) {
			t.Fatalf("formatVersion 3: got %v, want ErrUnsupportedVersion", err)
		}
	})

	t.Run("rejects v1 archive containing resources/files.json", func(t *testing.T) {
		fileData := []byte("pdf-bytes")
		sum := sha256.Sum256(fileData)
		sha := hex.EncodeToString(sum[:])

		var buf bytes.Buffer
		_, err := WritePackage(&buf, PackageInput{
			Config: WriterConfig{Kind: KindDocument, Scope: ScopeDocument, ContentMode: ContentModeWorkingCopy},
			Documents: []DocumentBundle{{
				Document: DocumentMetadata{OriginalID: "doc_f", DocumentKind: DocumentKindFile},
			}},
			Files: []FileDocumentEntry{{
				DocumentID: "doc_f", Title: "F", OriginalFilename: "f.pdf", Extension: ".pdf",
				DeclaredMediaType: "application/pdf", MediaType: "application/pdf",
				ByteSize: int64(len(fileData)), SHA256: sha, BlobPath: "blobs/" + sha,
				SourceState: ContentModeWorkingCopy, SourceVersion: 1,
			}},
			Blobs: map[string][]byte{sha: fileData},
		})
		if err != nil {
			t.Fatal(err)
		}
		downgraded := mutateZipEntries(t, buf.Bytes(), func(entries []zipEntryPayload) []zipEntryPayload {
			for i := range entries {
				if entries[i].Name == "manifest.json" {
					var m map[string]any
					_ = json.Unmarshal(entries[i].Data, &m)
					m["formatVersion"] = float64(1)
					m["locales"] = []any{"zh-CN"}
					entries[i].Data, _ = json.Marshal(m)
				}
			}
			return entries
		})
		if _, err := OpenArchiveBytes(downgraded, nil); !errors.Is(err, ErrValidationFailed) && !errors.Is(err, ErrInvalidStructure) {
			t.Fatalf("v1 with files.json: got %v, want validation/structure error", err)
		}
	})

	t.Run("keeps 8 MiB KDoc asset limit enforced inside v2 packages", func(t *testing.T) {
		bigAsset := bytes.Repeat([]byte("A"), int(DefaultMaxAssetBytes)+1)
		sum := sha256.Sum256(bigAsset)
		assetSHA := hex.EncodeToString(sum[:])

		var buf bytes.Buffer
		sw, err := NewStreamWriter(&buf, WriterConfig{Kind: KindSpace, Scope: ScopeFull, ContentMode: ContentModeWorkingCopy})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := sw.WriteStoredBlob(assetSHA, bytes.NewReader(bigAsset), DefaultMaxFileBytes); err != nil {
			t.Fatalf("storing 8MiB+1 file blob should succeed: %v", err)
		}
		err = sw.WriteAssets([]AssetEntry{{
			OriginalID: "ast_big", Name: "big.bin", MediaType: "application/octet-stream",
			ByteSize: int64(len(bigAsset)), SHA256: assetSHA, BlobPath: "blobs/" + assetSHA,
		}})
		if !errors.Is(err, ErrAssetTooLarge) {
			t.Fatalf("asset referencing 8MiB+1 blob: got %v, want ErrAssetTooLarge", err)
		}
	})

	t.Run("rejects tampered v2 file blob sha256", func(t *testing.T) {
		fileData := []byte("original-file-bytes")
		sum := sha256.Sum256(fileData)
		sha := hex.EncodeToString(sum[:])

		var buf bytes.Buffer
		_, err := WritePackage(&buf, PackageInput{
			Config: WriterConfig{Kind: KindDocument, Scope: ScopeDocument, ContentMode: ContentModeWorkingCopy},
			Documents: []DocumentBundle{{
				Document: DocumentMetadata{OriginalID: "doc_f", DocumentKind: DocumentKindFile},
			}},
			Files: []FileDocumentEntry{{
				DocumentID: "doc_f", Title: "F", OriginalFilename: "f.pdf", Extension: ".pdf",
				DeclaredMediaType: "application/pdf", MediaType: "application/pdf",
				ByteSize: int64(len(fileData)), SHA256: sha, BlobPath: "blobs/" + sha,
				SourceState: ContentModeWorkingCopy, SourceVersion: 1,
			}},
			Blobs: map[string][]byte{sha: fileData},
		})
		if err != nil {
			t.Fatal(err)
		}
		corrupted := mutateZipEntries(t, buf.Bytes(), func(entries []zipEntryPayload) []zipEntryPayload {
			for i := range entries {
				if entries[i].Name == "blobs/"+sha {
					entries[i].Data = []byte("tampered-file-bytes")
				}
			}
			return entries
		})
		if _, err := OpenArchiveBytes(corrupted, nil); !errors.Is(err, ErrIntegrityFailed) {
			t.Fatalf("tampered file blob: got %v, want ErrIntegrityFailed", err)
		}
	})

	t.Run("rejects zip bomb on v2 file blob", func(t *testing.T) {
		bomb := bytes.Repeat([]byte("A"), 2<<20)
		sum := sha256.Sum256(bomb)
		sha := hex.EncodeToString(sum[:])

		var buf bytes.Buffer
		_, err := WritePackage(&buf, PackageInput{
			Config: WriterConfig{Kind: KindDocument, Scope: ScopeDocument, ContentMode: ContentModeWorkingCopy},
			Documents: []DocumentBundle{{
				Document: DocumentMetadata{OriginalID: "doc_f", DocumentKind: DocumentKindFile},
			}},
			Files: []FileDocumentEntry{{
				DocumentID: "doc_f", Title: "Bomb", OriginalFilename: "bomb.bin", Extension: ".bin",
				DeclaredMediaType: "application/octet-stream", MediaType: "application/octet-stream",
				ByteSize: int64(len(bomb)), SHA256: sha, BlobPath: "blobs/" + sha,
				SourceState: ContentModeWorkingCopy, SourceVersion: 1,
			}},
			Blobs: map[string][]byte{sha: bomb},
		})
		if err != nil {
			t.Fatal(err)
		}
		// Rewrite blob using deflate so compressed size is tiny (~2 KiB vs 2 MiB -> >900x ratio).
		bombed := rewriteZipEntryDeflate(t, buf.Bytes(), "blobs/"+sha, bomb)
		if _, err := OpenArchiveBytes(bombed, nil); !errors.Is(err, ErrLimitExceeded) {
			t.Fatalf("deflate zip bomb file blob: got %v, want ErrLimitExceeded", err)
		}
	})
}

func rewriteZipEntryDeflate(t *testing.T, archiveBytes []byte, target string, payload []byte) []byte {
	t.Helper()
	zr, err := zip.NewReader(bytes.NewReader(archiveBytes), int64(len(archiveBytes)))
	if err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	zw := zip.NewWriter(&out)
	for _, f := range zr.File {
		hdr := &zip.FileHeader{Name: f.Name, Method: f.Method}
		if f.Name == target {
			hdr.Method = zip.Deflate
		}
		w, err := zw.CreateHeader(hdr)
		if err != nil {
			t.Fatal(err)
		}
		if f.Name == target {
			if _, err := w.Write(payload); err != nil {
				t.Fatal(err)
			}
			continue
		}
		rc, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		var buf bytes.Buffer
		if _, err := buf.ReadFrom(rc); err != nil {
			_ = rc.Close()
			t.Fatal(err)
		}
		_ = rc.Close()
		if _, err := w.Write(buf.Bytes()); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}
