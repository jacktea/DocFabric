package source

import (
	"context"
	"errors"
	"fmt"
	"io"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/pkg/transfer"
	"github.com/jacktea/DocFabric/pkg/transfer/nativepkg"
)

// NativeExportResult summarizes a completed .dfpkg streaming export.
type NativeExportResult struct {
	Manifest *nativepkg.Manifest
	Filename string
	Warnings []coreapi.ExportWarning
}

// WarningCodes returns the deduplicated, deterministically sorted warning codes
// for X-DocFabric-Export-Warnings HTTP response headers.
func (r *NativeExportResult) WarningCodes() []coreapi.ExportWarningCode {
	if r == nil || len(r.Warnings) == 0 {
		return []coreapi.ExportWarningCode{}
	}
	seen := make(map[coreapi.ExportWarningCode]bool, len(r.Warnings))
	codes := make([]coreapi.ExportWarningCode, 0, len(r.Warnings))
	for _, w := range r.Warnings {
		if !seen[w.Code] {
			seen[w.Code] = true
			codes = append(codes, w.Code)
		}
	}
	sort.Slice(codes, func(i, j int) bool { return codes[i] < codes[j] })
	return codes
}

type nativeWarningCollector struct {
	warnings  []coreapi.ExportWarning
	warnIndex map[coreapi.ExportWarningCode]int
}

func newNativeWarningCollector() *nativeWarningCollector {
	return &nativeWarningCollector{
		warnings:  []coreapi.ExportWarning{},
		warnIndex: make(map[coreapi.ExportWarningCode]int),
	}
}

func (c *nativeWarningCollector) add(code coreapi.ExportWarningCode, message, documentID string) {
	if idx, exists := c.warnIndex[code]; exists {
		if documentID != "" {
			w := &c.warnings[idx]
			for _, existing := range w.DocumentIds {
				if existing == documentID {
					return
				}
			}
			w.DocumentIds = append(w.DocumentIds, documentID)
		}
		return
	}
	docIDs := []string{}
	if documentID != "" {
		docIDs = []string{documentID}
	}
	c.warnIndex[code] = len(c.warnings)
	c.warnings = append(c.warnings, coreapi.ExportWarning{
		Code:        code,
		Message:     message,
		DocumentIds: docIDs,
	})
}

func (c *nativeWarningCollector) list() []coreapi.ExportWarning {
	if len(c.warnings) == 0 {
		return []coreapi.ExportWarning{}
	}
	return c.warnings
}

// ExportableNativeDocument checks in PostgreSQL (without touching object storage)
// whether a single-Document native export request has at least one exportable
// variant (for kdoc) or snapshot (for file/board) under the requested basis.
func (l *Loader) ExportableNativeDocument(ctx context.Context, meta DocumentMeta, locales []string, basis string, revision int64) error {
	docKind := meta.DocumentKind
	if docKind == "" {
		if err := l.Q.QueryRow(ctx, `SELECT document_kind FROM documents WHERE id=$1 AND project_id=$2 AND deleted_at IS NULL`, meta.DocumentID, l.ProjectID).Scan(&docKind); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return ErrNotReadable
			}
			return err
		}
	}
	if docKind == "file" {
		switch basis {
		case "working_copy", "":
			var ok bool
			if err := l.Q.QueryRow(ctx, `SELECT EXISTS(
 SELECT 1 FROM document_file_states fs
 JOIN document_file_versions fv ON fv.document_id=fs.document_id AND fv.version=fs.current_version
 WHERE fs.document_id=$1)`, meta.DocumentID).Scan(&ok); err != nil {
				return err
			}
			if !ok {
				return ErrNoVariant
			}
			return nil
		case "approved":
			var hasState, hasApproved bool
			if err := l.Q.QueryRow(ctx, `SELECT
 EXISTS(SELECT 1 FROM document_file_states WHERE document_id=$1),
 EXISTS(SELECT 1 FROM document_file_states fs
   JOIN document_file_versions fv ON fv.document_id=fs.document_id AND fv.version=fs.approved_version
   WHERE fs.document_id=$1)`, meta.DocumentID).Scan(&hasState, &hasApproved); err != nil {
				return err
			}
			if !hasState {
				return ErrNoVariant
			}
			if !hasApproved {
				return ErrNoApproved
			}
			return nil
		case "revision":
			if revision < 1 {
				return ErrNoRevision
			}
			var ok bool
			if err := l.Q.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM document_file_versions WHERE document_id=$1 AND version=$2)`, meta.DocumentID, revision).Scan(&ok); err != nil {
				return err
			}
			if !ok {
				return ErrNoRevision
			}
			return nil
		default:
			return fmt.Errorf("transfer/source: unknown basis %q", basis)
		}
	}
	if docKind == "board" {
		switch basis {
		case "working_copy", "":
			var ok bool
			if err := l.Q.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM document_board_states WHERE document_id=$1)`, meta.DocumentID).Scan(&ok); err != nil {
				return err
			}
			if !ok {
				return ErrNoVariant
			}
			return nil
		case "approved":
			var hasState, hasApproved bool
			if err := l.Q.QueryRow(ctx, `SELECT
 EXISTS(SELECT 1 FROM document_board_states WHERE document_id=$1),
 EXISTS(SELECT 1 FROM document_board_states bs
   JOIN document_board_versions bv ON bv.document_id=bs.document_id AND bv.version=bs.approved_version
   WHERE bs.document_id=$1)`, meta.DocumentID).Scan(&hasState, &hasApproved); err != nil {
				return err
			}
			if !hasState {
				return ErrNoVariant
			}
			if !hasApproved {
				return ErrNoApproved
			}
			return nil
		case "revision":
			if revision < 1 {
				return ErrNoRevision
			}
			var ok bool
			if err := l.Q.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM document_board_versions WHERE document_id=$1 AND version=$2)`, meta.DocumentID, revision).Scan(&ok); err != nil {
				return err
			}
			if !ok {
				return ErrNoRevision
			}
			return nil
		default:
			return fmt.Errorf("transfer/source: unknown basis %q", basis)
		}
	}
	locales = normalizeLocaleSlice(locales)
	switch basis {
	case "revision":
		if len(locales) != 1 || revision < 1 {
			return ErrNoRevision
		}
		var ok bool
		err := l.Q.QueryRow(ctx, `SELECT EXISTS(
 SELECT 1 FROM document_revisions r
 JOIN document_variants v ON v.document_id=r.document_id AND v.locale=r.locale AND v.deleted_at IS NULL
 WHERE r.document_id=$1 AND r.locale=$2 AND r.revision_no=$3
)`, meta.DocumentID, locales[0], revision).Scan(&ok)
		if err != nil {
			return err
		}
		if !ok {
			return ErrNoRevision
		}
		return nil

	case "working_copy":
		var ok bool
		var err error
		if len(locales) > 0 {
			err = l.Q.QueryRow(ctx, `SELECT EXISTS(
 SELECT 1 FROM document_variants v
 JOIN document_working_copies w ON w.document_id=v.document_id AND w.locale=v.locale
 WHERE v.document_id=$1 AND v.deleted_at IS NULL AND v.locale = ANY($2::text[])
)`, meta.DocumentID, locales).Scan(&ok)
		} else {
			err = l.Q.QueryRow(ctx, `SELECT EXISTS(
 SELECT 1 FROM document_variants v
 JOIN document_working_copies w ON w.document_id=v.document_id AND w.locale=v.locale
 WHERE v.document_id=$1 AND v.deleted_at IS NULL
)`, meta.DocumentID).Scan(&ok)
		}
		if err != nil {
			return err
		}
		if !ok {
			return ErrNoVariant
		}
		return nil

	case "approved":
		var hasVariant, hasApproved bool
		var err error
		if len(locales) > 0 {
			err = l.Q.QueryRow(ctx, `SELECT
 EXISTS(SELECT 1 FROM document_variants v WHERE v.document_id=$1 AND v.deleted_at IS NULL AND v.locale = ANY($2::text[])),
 EXISTS(SELECT 1 FROM document_variants v
   JOIN document_revisions dr ON dr.document_id=v.document_id AND dr.locale=v.locale AND dr.revision_no=v.approved_revision
   WHERE v.document_id=$1 AND v.deleted_at IS NULL AND v.locale = ANY($2::text[]))`,
				meta.DocumentID, locales).Scan(&hasVariant, &hasApproved)
		} else {
			err = l.Q.QueryRow(ctx, `SELECT
 EXISTS(SELECT 1 FROM document_variants v WHERE v.document_id=$1 AND v.deleted_at IS NULL),
 EXISTS(SELECT 1 FROM document_variants v
   JOIN document_revisions dr ON dr.document_id=v.document_id AND dr.locale=v.locale AND dr.revision_no=v.approved_revision
   WHERE v.document_id=$1 AND v.deleted_at IS NULL)`,
				meta.DocumentID).Scan(&hasVariant, &hasApproved)
		}
		if err != nil {
			return err
		}
		if !hasVariant {
			return ErrNoVariant
		}
		if !hasApproved {
			return ErrNoApproved
		}
		return nil

	default:
		return fmt.Errorf("transfer/source: unknown basis %q", basis)
	}
}

// NativeSpaceStats counts documents in the Space or subtree at rootNodeID for
// native_package admission, supporting multi-locale filtering (empty = all
// non-deleted locales).
func (l *Loader) NativeSpaceStats(ctx context.Context, spaceID, rootNodeID string, locales []string) (ScopeStats, error) {
	if strings.TrimSpace(rootNodeID) == "" {
		rootNodeID = ""
	}
	locales = normalizeLocaleSlice(locales)
	var stats ScopeStats
	var rootExists bool
	err := l.Q.QueryRow(ctx, `WITH RECURSIVE sub AS (
 SELECT n.id,n.parent_node_id,n.document_id FROM space_nodes n
 WHERE n.space_id=$1 AND ($2='' OR n.id=$2)
 UNION ALL
 SELECT c.id,c.parent_node_id,c.document_id FROM space_nodes c
 JOIN sub ON c.space_id=$1 AND c.parent_node_id=sub.id
 WHERE $2<>''
), judged AS (
 SELECT sub.document_id,
  COALESCE(core_project_role(d.project_id,$3),'')<>'' AND (
    core_project_role(d.project_id,$3)='administrator'
    OR (sp.permission_mode='inherit' AND d.permission_mode<>'custom')
    OR (d.permission_mode<>'custom' AND COALESCE((SELECT CASE max(core_role_rank(role_name))
       WHEN 4 THEN 'administrator' WHEN 3 THEN 'reviewer' WHEN 2 THEN 'editor' WHEN 1 THEN 'viewer' END FROM (
       SELECT g.role::text AS role_name FROM space_role_grants g WHERE g.space_id=d.space_id AND g.user_id=$3
       UNION ALL
       SELECT tg.role::text AS role_name FROM space_team_role_grants tg
        JOIN team_memberships tm ON tm.team_id=tg.team_id
       WHERE tg.space_id=d.space_id AND tm.user_id=$3
      ) sg),'')<>'')
    OR COALESCE(dg.role::text,'')<>'') AS readable,
  CASE
  WHEN d.document_kind = 'file' THEN (
    CASE WHEN $4 THEN EXISTS (
      SELECT 1 FROM document_file_states fs
      JOIN document_file_versions fv ON fv.document_id=fs.document_id AND fv.version=fs.approved_version
      WHERE fs.document_id=sub.document_id)
    ELSE EXISTS (
      SELECT 1 FROM document_file_states fs
      JOIN document_file_versions fv ON fv.document_id=fs.document_id AND fv.version=fs.current_version
      WHERE fs.document_id=sub.document_id) END
  )
  WHEN d.document_kind = 'board' THEN (
    CASE WHEN $4 THEN EXISTS (
      SELECT 1 FROM document_board_states bs
      JOIN document_board_versions bv ON bv.document_id=bs.document_id AND bv.version=bs.approved_version
      WHERE bs.document_id=sub.document_id)
    ELSE EXISTS (
      SELECT 1 FROM document_board_states bs
      WHERE bs.document_id=sub.document_id) END
  )
  WHEN $4 THEN EXISTS (
    SELECT 1 FROM document_variants v JOIN document_revisions dr
     ON dr.document_id=v.document_id AND dr.locale=v.locale AND dr.revision_no=v.approved_revision
    WHERE v.document_id=sub.document_id AND v.deleted_at IS NULL
      AND (COALESCE(cardinality($5::text[]),0)=0 OR v.locale = ANY($5::text[])))
  ELSE EXISTS (
    SELECT 1 FROM document_variants v JOIN document_working_copies w
     ON w.document_id=v.document_id AND w.locale=v.locale
    WHERE v.document_id=sub.document_id AND v.deleted_at IS NULL
      AND (COALESCE(cardinality($5::text[]),0)=0 OR v.locale = ANY($5::text[]))) END AS exportable
 FROM sub
 LEFT JOIN documents d ON d.id=sub.document_id AND d.project_id=$6 AND d.deleted_at IS NULL
 LEFT JOIN spaces sp ON sp.id=d.space_id
 LEFT JOIN document_role_grants dg ON dg.document_id=sub.document_id AND dg.user_id=$3
 WHERE sub.document_id IS NOT NULL
)
SELECT (SELECT count(*) FROM space_nodes WHERE space_id=$1 AND id=$2)>0 OR $2='',
 (SELECT count(*) FROM judged),
 (SELECT count(*) FROM judged WHERE readable),
 (SELECT count(*) FROM judged WHERE readable AND exportable)`,
		spaceID, rootNodeID, l.PrincipalID, l.Mode == transfer.ContentModeApproved, locales, l.ProjectID).
		Scan(&rootExists, &stats.Documents, &stats.Readable, &stats.Exportable)
	if err != nil {
		return ScopeStats{}, err
	}
	if !rootExists {
		return ScopeStats{}, ErrNoRoot
	}
	return stats, nil
}

// WriteNativeDocumentPackage streams a single Document .dfpkg archive to dst.
func (l *Loader) WriteNativeDocumentPackage(
	ctx context.Context,
	dst io.Writer,
	meta DocumentMeta,
	orgID string,
	locales []string,
	basis string,
	revision int64,
) (*NativeExportResult, error) {
	locales = normalizeLocaleSlice(locales)
	warnings := newNativeWarningCollector()

	docMeta, err := l.loadNativeDocumentMetadata(ctx, meta.DocumentID)
	if err != nil {
		return nil, err
	}

	if docMeta.EffectiveKind() == nativepkg.DocumentKindFile || docMeta.EffectiveKind() == nativepkg.DocumentKindBoard {
		var (
			contentMode       nativepkg.ContentMode
			skippedUnapproved int
			fileInputs        []nativeFileStreamInput
			boardInputs       []nativeBoardStreamInput
			baseName          = meta.Slug
		)
		if basis == "approved" {
			contentMode = nativepkg.ContentModeApproved
		} else if basis == "revision" {
			contentMode = nativepkg.ContentModeApproved
		} else {
			contentMode = nativepkg.ContentModeWorkingCopy
		}
		if docMeta.EffectiveKind() == nativepkg.DocumentKindFile {
			fileIn, hasFile, hasState, fErr := l.loadNativeFileEntry(ctx, meta.DocumentID, basis, revision)
			if fErr != nil {
				return nil, fErr
			}
			if !hasFile {
				if basis == "revision" {
					return nil, ErrNoRevision
				}
				if hasState {
					return nil, ErrNoApproved
				}
				return nil, ErrNoVariant
			}
			fileInputs = []nativeFileStreamInput{fileIn}
			if strings.TrimSpace(baseName) == "" {
				baseName = fileIn.Entry.Title
			}
		} else {
			boardIn, hasBoard, hasState, bErr := l.loadNativeBoardEntry(ctx, meta.DocumentID, basis, revision)
			if bErr != nil {
				return nil, bErr
			}
			if !hasBoard {
				if basis == "revision" {
					return nil, ErrNoRevision
				}
				if hasState {
					return nil, ErrNoApproved
				}
				return nil, ErrNoVariant
			}
			boardInputs = []nativeBoardStreamInput{boardIn}
			if strings.TrimSpace(baseName) == "" {
				baseName = boardIn.Entry.Title
			}
		}
		sanitized, _ := transfer.SanitizeFilename(baseName, "document")
		filename := strings.TrimSuffix(sanitized, nativepkg.FileExtension) + nativepkg.FileExtension
		var orgPtr *string
		if strings.TrimSpace(orgID) != "" {
			o := strings.TrimSpace(orgID)
			orgPtr = &o
		}
		projID := l.ProjectID
		spaceID := meta.SpaceID
		docID := meta.DocumentID
		cfg := nativepkg.WriterConfig{
			Kind:                   nativepkg.KindDocument,
			Scope:                  nativepkg.ScopeDocument,
			ContentMode:            contentMode,
			MaxDocuments:           l.MaxDocuments,
			MaxFiles:               l.MaxFiles,
			SkippedUnapprovedCount: skippedUnapproved,
			Source: nativepkg.ManifestSource{
				OrganizationID: orgPtr,
				ProjectID:      &projID,
				SpaceID:        &spaceID,
				RootDocumentID: &docID,
			},
		}
		manifest, err := l.streamNativePackageV2(ctx, dst, cfg, nil, []nativepkg.DocumentBundle{{Document: docMeta}}, fileInputs, boardInputs, warnings)
		if err != nil {
			return nil, err
		}
		return &NativeExportResult{
			Manifest: manifest,
			Filename: filename,
			Warnings: warnings.list(),
		}, nil
	}

	var (
		variants          []nativepkg.Variant
		skippedUnapproved int
		contentMode       nativepkg.ContentMode
		maxUpdatedAt      *time.Time
	)

	switch basis {
	case "working_copy", "":
		contentMode = nativepkg.ContentModeWorkingCopy
		var missCount int
		variants, maxUpdatedAt, missCount, err = l.loadDocumentWorkingCopyVariants(ctx, meta.DocumentID, locales, warnings)
		_ = missCount
		if err != nil {
			return nil, err
		}
		if len(variants) == 0 {
			return nil, ErrNoVariant
		}
	case "approved":
		contentMode = nativepkg.ContentModeApproved
		var hasAnyVariant bool
		variants, skippedUnapproved, hasAnyVariant, err = l.loadDocumentApprovedVariants(ctx, meta.DocumentID, locales, warnings)
		if err != nil {
			return nil, err
		}
		if len(variants) == 0 {
			if hasAnyVariant {
				return nil, ErrNoApproved
			}
			return nil, ErrNoVariant
		}
	case "revision":
		if len(locales) != 1 || revision < 1 {
			return nil, ErrNoRevision
		}
		contentMode = nativepkg.ContentModeApproved
		variant, revErr := l.loadDocumentRevisionVariant(ctx, meta.DocumentID, locales[0], revision)
		if revErr != nil {
			return nil, revErr
		}
		variants = []nativepkg.Variant{variant}
	default:
		return nil, fmt.Errorf("transfer/source: unknown basis %q", basis)
	}

	if maxUpdatedAt != nil {
		ts := maxUpdatedAt.UTC().Format(time.RFC3339Nano)
		docMeta.UpdatedAt = &ts
	}

	bundle := nativepkg.DocumentBundle{
		Document: docMeta,
		Variants: variants,
	}

	baseName := meta.Slug
	if strings.TrimSpace(baseName) == "" && len(variants) > 0 {
		baseName = variants[0].Title
	}
	sanitized, _ := transfer.SanitizeFilename(baseName, "document")
	filename := strings.TrimSuffix(sanitized, nativepkg.FileExtension) + nativepkg.FileExtension

	var orgPtr *string
	if strings.TrimSpace(orgID) != "" {
		o := strings.TrimSpace(orgID)
		orgPtr = &o
	}
	projID := l.ProjectID
	spaceID := meta.SpaceID
	docID := meta.DocumentID

	cfg := nativepkg.WriterConfig{
		Kind:                   nativepkg.KindDocument,
		Scope:                  nativepkg.ScopeDocument,
		ContentMode:            contentMode,
		MaxDocuments:           l.MaxDocuments,
		MaxFiles:               l.MaxFiles,
		SkippedUnapprovedCount: skippedUnapproved,
		Source: nativepkg.ManifestSource{
			OrganizationID: orgPtr,
			ProjectID:      &projID,
			SpaceID:        &spaceID,
			RootDocumentID: &docID,
		},
	}

	manifest, err := l.streamNativePackage(ctx, dst, cfg, nil, []nativepkg.DocumentBundle{bundle}, warnings)
	if err != nil {
		return nil, err
	}
	return &NativeExportResult{
		Manifest: manifest,
		Filename: filename,
		Warnings: warnings.list(),
	}, nil
}

// NativeTemplatePackageMeta describes one document template exported as a
// standard kind="document" .dfpkg V1 archive with optional manifest.templateMeta.
type NativeTemplatePackageMeta struct {
	TemplateID      string
	Name            string
	Description     string
	Category        string
	Locale          string
	DefaultAudience string
	TitlePattern    string
	Body            map[string]any
}

// WriteNativeTemplatePackage streams one template as a standard kind="document"
// .dfpkg V1 archive. It reuses the same dependency closure (assets, drawings,
// snippets) and streaming guards as document export and attaches optional
// manifest.templateMeta without changing formatVersion (ADR-078 D8 / ADR-079 D1).
func (l *Loader) WriteNativeTemplatePackage(
	ctx context.Context,
	dst io.Writer,
	meta NativeTemplatePackageMeta,
	orgID string,
) (*NativeExportResult, error) {
	warnings := newNativeWarningCollector()
	body := meta.Body
	if body == nil {
		return nil, transfer.ErrInvalidKDoc
	}
	transfer.NormalizeKDocArrays(body)
	if err := transfer.ValidateKDocBody(body); err != nil {
		return nil, err
	}
	title := strings.TrimSpace(meta.Name)
	if title == "" {
		title = "Template"
	}
	audience := strings.TrimSpace(meta.DefaultAudience)
	if audience == "" {
		audience = "Internal"
	}
	docID := strings.TrimSpace(meta.TemplateID)
	if docID == "" {
		docID = "template"
	}
	locale := strings.TrimSpace(meta.Locale)
	if locale == "" {
		locale = "en-US"
	}
	bundle := nativepkg.DocumentBundle{
		Document: nativepkg.DocumentMetadata{OriginalID: docID},
		Variants: []nativepkg.Variant{{
			Locale:      locale,
			Title:       title,
			Audience:    audience,
			SourceState: nativepkg.ContentModeWorkingCopy,
			Body:        body,
		}},
	}
	sanitized, _ := transfer.SanitizeFilename(title, "template")
	filename := strings.TrimSuffix(sanitized, nativepkg.FileExtension) + nativepkg.FileExtension

	var orgPtr *string
	if strings.TrimSpace(orgID) != "" {
		o := strings.TrimSpace(orgID)
		orgPtr = &o
	}
	projID := l.ProjectID
	templateID := docID
	cfg := nativepkg.WriterConfig{
		Kind:         nativepkg.KindDocument,
		Scope:        nativepkg.ScopeDocument,
		ContentMode:  nativepkg.ContentModeWorkingCopy,
		Locales:      []string{locale},
		MaxDocuments: l.MaxDocuments,
		MaxFiles:     l.MaxFiles,
		Source: nativepkg.ManifestSource{
			OrganizationID: orgPtr,
			ProjectID:      &projID,
			RootDocumentID: &templateID,
		},
		TemplateMeta: &nativepkg.TemplateMeta{
			Name:         meta.Name,
			Description:  meta.Description,
			Category:     meta.Category,
			TitlePattern: meta.TitlePattern,
		},
	}
	manifest, err := l.streamNativePackage(ctx, dst, cfg, nil, []nativepkg.DocumentBundle{bundle}, warnings)
	if err != nil {
		return nil, err
	}
	return &NativeExportResult{
		Manifest: manifest,
		Filename: filename,
		Warnings: warnings.list(),
	}, nil
}

// WriteNativeSpacePackage streams a whole-Space or subtree .dfpkg archive to dst
// with permission zero-leak trimming and empty-folder skeleton preservation.
func (l *Loader) WriteNativeSpacePackage(
	ctx context.Context,
	dst io.Writer,
	spaceID, rootNodeID string,
	locales []string,
) (*NativeExportResult, error) {
	locales = normalizeLocaleSlice(locales)
	warnings := newNativeWarningCollector()

	spaceInfo, spaceRole, err := l.loadNativeSpaceMetadata(ctx, spaceID)
	if err != nil {
		return nil, err
	}
	if spaceRole != "editor" && spaceRole != "administrator" {
		return nil, ErrNotReadable
	}

	nodes, err := l.nodes(ctx, spaceID)
	if err != nil {
		return nil, err
	}
	selected, err := selectSubtree(nodes, rootNodeID)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(rootNodeID) != "" && len(selected) > 0 {
		// Re-root the subtree by detaching the root's parent pointer.
		selected[0].parent = nil
	}

	// Build raw adjacency and check live read permissions for document nodes in
	// deterministic selected order.
	rawDocSeen := make(map[string]bool)
	var rawDocIDs []string
	for _, n := range selected {
		if n.kind == string(transfer.NodeKindDocument) && n.documentID != nil && !rawDocSeen[*n.documentID] {
			rawDocSeen[*n.documentID] = true
			rawDocIDs = append(rawDocIDs, *n.documentID)
		}
	}

	// Pre-resolve readable document IDs and their content in deterministic order.
	readableDocs := make(map[string]nativepkg.DocumentBundle)
	fileInputByDoc := make(map[string]nativeFileStreamInput)
	boardInputByDoc := make(map[string]nativeBoardStreamInput)
	skippedUnapproved := 0
	totalDocs := len(rawDocIDs)
	basis := "working_copy"
	if l.Mode == transfer.ContentModeApproved {
		basis = "approved"
	}
	for idx, docID := range rawDocIDs {
		reportProgress := func() {
			if l.OnProgress != nil && totalDocs > 0 {
				l.OnProgress(idx+1, totalDocs)
			}
		}
		meta, docErr := l.Document(ctx, docID)
		if docErr != nil {
			if errors.Is(docErr, ErrNotReadable) {
				reportProgress()
				// Zero-leak: silent skip, zero warnings, zero counts.
				continue
			}
			return nil, docErr
		}
		docMeta, metaErr := l.loadNativeDocumentMetadata(ctx, meta.DocumentID)
		if metaErr != nil {
			if errors.Is(metaErr, ErrNotReadable) {
				reportProgress()
				continue
			}
			return nil, metaErr
		}

		if docMeta.EffectiveKind() == nativepkg.DocumentKindFile {
			fileIn, hasFile, hasState, fErr := l.loadNativeFileEntry(ctx, meta.DocumentID, basis, 0)
			if fErr != nil {
				return nil, fErr
			}
			if !hasFile {
				if l.Mode == transfer.ContentModeApproved && hasState {
					skippedUnapproved++
					warnings.add(
						coreapi.ExportWarningNoApprovedRevision,
						"skipped file document without approved version",
						meta.DocumentID,
					)
				}
				reportProgress()
				continue
			}
			fileInputByDoc[docID] = fileIn
			readableDocs[docID] = nativepkg.DocumentBundle{Document: docMeta}
			reportProgress()
			continue
		}
		if docMeta.EffectiveKind() == nativepkg.DocumentKindBoard {
			boardIn, hasBoard, hasState, bErr := l.loadNativeBoardEntry(ctx, meta.DocumentID, basis, 0)
			if bErr != nil {
				return nil, bErr
			}
			if !hasBoard {
				if l.Mode == transfer.ContentModeApproved && hasState {
					skippedUnapproved++
					warnings.add(
						coreapi.ExportWarningNoApprovedRevision,
						"skipped board document without approved version",
						meta.DocumentID,
					)
				}
				reportProgress()
				continue
			}
			boardInputByDoc[docID] = boardIn
			readableDocs[docID] = nativepkg.DocumentBundle{Document: docMeta}
			reportProgress()
			continue
		}

		var variants []nativepkg.Variant
		if l.Mode == transfer.ContentModeApproved {
			var docSkipped int
			var vErr error
			variants, docSkipped, _, vErr = l.loadDocumentApprovedVariants(ctx, meta.DocumentID, locales, warnings)
			if vErr != nil {
				return nil, vErr
			}
			skippedUnapproved += docSkipped
		} else {
			var maxUpd *time.Time
			var vErr error
			variants, maxUpd, _, vErr = l.loadDocumentWorkingCopyVariants(ctx, meta.DocumentID, locales, warnings)
			if vErr != nil {
				return nil, vErr
			}
			if maxUpd != nil {
				ts := maxUpd.UTC().Format(time.RFC3339Nano)
				docMeta.UpdatedAt = &ts
			}
		}
		if len(variants) == 0 {
			reportProgress()
			continue
		}
		readableDocs[docID] = nativepkg.DocumentBundle{
			Document: docMeta,
			Variants: variants,
		}
		reportProgress()
	}

	pkgNodes, docIDs := projectNativeSpaceTree(selected, readableDocs)
	if len(docIDs) == 0 {
		return nil, transfer.ErrEmptyScope
	}

	hasNonKdoc := len(fileInputByDoc) > 0 || len(boardInputByDoc) > 0
	if hasNonKdoc {
		for i := range pkgNodes {
			if pkgNodes[i].Kind == nativepkg.NodeKindDocument && pkgNodes[i].DocumentID != nil {
				if bundle, ok := readableDocs[*pkgNodes[i].DocumentID]; ok {
					pkgNodes[i].DocumentKind = bundle.Document.EffectiveKind()
				}
			}
		}
	}

	docs := make([]nativepkg.DocumentBundle, 0, len(docIDs))
	fileInputs := make([]nativeFileStreamInput, 0, len(fileInputByDoc))
	boardInputs := make([]nativeBoardStreamInput, 0, len(boardInputByDoc))
	for _, docID := range docIDs {
		docs = append(docs, readableDocs[docID])
		if fi, ok := fileInputByDoc[docID]; ok {
			fileInputs = append(fileInputs, fi)
		}
		if bi, ok := boardInputByDoc[docID]; ok {
			boardInputs = append(boardInputs, bi)
		}
	}

	contentMode := nativepkg.ContentModeWorkingCopy
	if l.Mode == transfer.ContentModeApproved {
		contentMode = nativepkg.ContentModeApproved
	}
	scope := nativepkg.ScopeFull
	var rootPtr *string
	if strings.TrimSpace(rootNodeID) != "" {
		scope = nativepkg.ScopeSubtree
		r := strings.TrimSpace(rootNodeID)
		rootPtr = &r
	}

	projID := l.ProjectID
	spID := spaceID
	cfg := nativepkg.WriterConfig{
		Kind:                   nativepkg.KindSpace,
		Scope:                  scope,
		ContentMode:            contentMode,
		MaxDocuments:           l.MaxDocuments,
		MaxFiles:               l.MaxFiles,
		SkippedUnapprovedCount: skippedUnapproved,
		Source: nativepkg.ManifestSource{
			OrganizationID: &spaceInfo.orgID,
			ProjectID:      &projID,
			SpaceID:        &spID,
			RootNodeID:     rootPtr,
		},
	}

	snapshot := &nativepkg.SpaceSnapshot{
		Space: spaceInfo.meta,
		Nodes: pkgNodes,
	}

	manifest, err := l.streamNativePackageV2(ctx, dst, cfg, snapshot, docs, fileInputs, boardInputs, warnings)
	if err != nil {
		return nil, err
	}

	sanitized, _ := transfer.SanitizeFilename(spaceInfo.meta.Name, "space")
	filename := strings.TrimSuffix(sanitized, nativepkg.FileExtension) + nativepkg.FileExtension

	return &NativeExportResult{
		Manifest: manifest,
		Filename: filename,
		Warnings: warnings.list(),
	}, nil
}

// projectNativeSpaceTree performs pre-order tree projection:
//   - Folders are always kept (preserving empty folder skeletons after approved
//     or locale filtering, and keeping folder structure independent of doc ACLs);
//   - Documents missing from readableDocs (unreadable or filtered out) are omitted
//     and their visible descendants float up to the nearest visible parent;
//   - Sibling positions are renumbered densely starting at 1 per visible parent.
func projectNativeSpaceTree(selected []spaceNode, readableDocs map[string]nativepkg.DocumentBundle) ([]nativepkg.SpaceNode, []string) {
	children := make(map[string][]spaceNode, len(selected))
	for _, node := range selected {
		children[parentKey(node.parent)] = append(children[parentKey(node.parent)], node)
	}
	for k := range children {
		sort.SliceStable(children[k], func(i, j int) bool {
			if children[k][i].position != children[k][j].position {
				return children[k][i].position < children[k][j].position
			}
			return children[k][i].id < children[k][j].id
		})
	}

	siblingCounts := make(map[string]int)
	outNodes := make([]nativepkg.SpaceNode, 0, len(selected))
	docIDs := make([]string, 0, len(readableDocs))

	var visit func(rawParent string, visibleParent *string)
	visit = func(rawParent string, visibleParent *string) {
		for _, n := range children[rawParent] {
			if n.kind == string(transfer.NodeKindFolder) {
				pk := parentKey(visibleParent)
				siblingCounts[pk]++
				pos := siblingCounts[pk]
				var parentCopy *string
				if visibleParent != nil {
					v := *visibleParent
					parentCopy = &v
				}
				var namePtr *string
				if n.name != nil && strings.TrimSpace(*n.name) != "" {
					v := *n.name
					namePtr = &v
				}
				var slugPtr *string
				if n.slug != nil && strings.TrimSpace(*n.slug) != "" {
					v := *n.slug
					slugPtr = &v
				}
				var labels map[string]string
				if len(n.labels) > 0 {
					labels = make(map[string]string, len(n.labels))
					for loc, val := range n.labels {
						labels[loc] = val
					}
				}
				outNodes = append(outNodes, nativepkg.SpaceNode{
					OriginalID:       n.id,
					Kind:             nativepkg.NodeKindFolder,
					ParentOriginalID: parentCopy,
					Position:         pos,
					Name:             namePtr,
					Slug:             slugPtr,
					Labels:           labels,
				})
				idCopy := n.id
				visit(n.id, &idCopy)
				continue
			}

			if n.documentID == nil {
				continue
			}
			docID := *n.documentID
			if _, ok := readableDocs[docID]; !ok {
				// Unreadable or filtered-out parent document: omit and float
				// visible descendants to nearest visible parent.
				visit(n.id, visibleParent)
				continue
			}

			pk := parentKey(visibleParent)
			siblingCounts[pk]++
			pos := siblingCounts[pk]
			var parentCopy *string
			if visibleParent != nil {
				v := *visibleParent
				parentCopy = &v
			}
			docIDCopy := docID
			outNodes = append(outNodes, nativepkg.SpaceNode{
				OriginalID:       n.id,
				Kind:             nativepkg.NodeKindDocument,
				ParentOriginalID: parentCopy,
				Position:         pos,
				DocumentID:       &docIDCopy,
			})
			docIDs = append(docIDs, docID)
			idCopy := n.id
			visit(n.id, &idCopy)
		}
	}
	visit("", nil)
	return outNodes, docIDs
}

type nativeSpaceInfo struct {
	orgID string
	meta  nativepkg.SpaceMetadata
}

func (l *Loader) loadNativeSpaceMetadata(ctx context.Context, spaceID string) (nativeSpaceInfo, string, error) {
	var (
		info      nativeSpaceInfo
		spaceRole string
		coverID   *string
	)
	err := l.Q.QueryRow(ctx, `SELECT p.organization_id, s.id, s.name, s.slug, s.description,
 s.default_audience::text, s.default_locale, NULLIF(s.cover_image_asset_id,''),
 NULLIF(s.owner_user_id,''), NULLIF(s.owner_team_id,''),
 CASE WHEN core_project_role(s.project_id,$2) IS NULL THEN ''
      ELSE COALESCE(core_space_role(s.id,$2),'') END
 FROM spaces s
 JOIN projects p ON p.id=s.project_id
 WHERE s.id=$1 AND s.project_id=$3`, spaceID, l.PrincipalID, l.ProjectID).
		Scan(&info.orgID, &info.meta.OriginalID, &info.meta.Name, &info.meta.Slug, &info.meta.Description,
			&info.meta.DefaultAudience, &info.meta.DefaultLocale, &coverID,
			&info.meta.OwnerUserID, &info.meta.OwnerTeamID, &spaceRole)
	if errors.Is(err, pgx.ErrNoRows) {
		return info, "", ErrNoSpace
	}
	if err != nil {
		return info, "", err
	}
	if info.meta.DefaultLocale != nil && strings.TrimSpace(*info.meta.DefaultLocale) == "" {
		info.meta.DefaultLocale = nil
	}
	info.meta.CoverImageAssetID = coverID
	if spaceRole == "" {
		return info, "", ErrNoSpace
	}
	return info, spaceRole, nil
}

func (l *Loader) loadNativeDocumentMetadata(ctx context.Context, documentID string) (nativepkg.DocumentMetadata, error) {
	var (
		meta        nativepkg.DocumentMetadata
		docKind     string
		description string
		slug        *string
		reviewDate  *time.Time
		expDate     *time.Time
		ownerID     *string
		createdAt   time.Time
	)
	err := l.Q.QueryRow(ctx, `SELECT id, document_kind, description, NULLIF(slug,''), review_date, expiration_date, NULLIF(owner_user_id,''), created_at
 FROM documents
 WHERE id=$1 AND project_id=$2 AND deleted_at IS NULL`, documentID, l.ProjectID).
		Scan(&meta.OriginalID, &docKind, &description, &slug, &reviewDate, &expDate, &ownerID, &createdAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return meta, ErrNotReadable
	}
	if err != nil {
		return meta, err
	}
	if docKind != "" && docKind != "kdoc" {
		meta.DocumentKind = nativepkg.DocumentKind(docKind)
	}
	if description != "" {
		meta.Description = description
	}
	meta.Slug = slug
	if reviewDate != nil {
		s := reviewDate.UTC().Format("2006-01-02")
		meta.ReviewDate = &s
	}
	if expDate != nil {
		s := expDate.UTC().Format("2006-01-02")
		meta.ExpirationDate = &s
	}
	meta.OwnerUserID = ownerID
	c := createdAt.UTC().Format(time.RFC3339Nano)
	meta.CreatedAt = &c
	return meta, nil
}

type nativeFileStreamInput struct {
	Entry     nativepkg.FileDocumentEntry
	ObjectKey string
}

type nativeBoardStreamInput struct {
	Entry     nativepkg.BoardDocumentEntry
	SchemaKey string
	SVGKey    string
	PNGKey    string
}

func (l *Loader) loadNativeFileEntry(ctx context.Context, documentID, basis string, revision int64) (nativeFileStreamInput, bool, bool, error) {
	var (
		hasState    bool
		title       string
		currentVer  int
		approvedVer *int
	)
	err := l.Q.QueryRow(ctx, `SELECT title, current_version, approved_version FROM document_file_states WHERE document_id=$1 AND project_id=$2`,
		documentID, l.ProjectID).Scan(&title, &currentVer, &approvedVer)
	if errors.Is(err, pgx.ErrNoRows) {
		return nativeFileStreamInput{}, false, false, nil
	}
	if err != nil {
		return nativeFileStreamInput{}, false, false, err
	}
	hasState = true
	var (
		targetVer   int
		sourceState nativepkg.ContentMode
	)
	switch basis {
	case "approved":
		if approvedVer == nil {
			return nativeFileStreamInput{}, false, hasState, nil
		}
		targetVer = *approvedVer
		sourceState = nativepkg.ContentModeApproved
	case "revision":
		targetVer = int(revision)
		sourceState = nativepkg.ContentModeApproved
	default:
		targetVer = currentVer
		sourceState = nativepkg.ContentModeWorkingCopy
	}
	var (
		objectKey, origFilename, ext, declaredMedia, mediaType, shaHex, note string
		byteSize                                                             int64
	)
	err = l.Q.QueryRow(ctx, `SELECT object_key, original_filename, extension, declared_media_type, media_type, byte_size, sha256, note
 FROM document_file_versions
 WHERE document_id=$1 AND project_id=$2 AND version=$3`, documentID, l.ProjectID, targetVer).
		Scan(&objectKey, &origFilename, &ext, &declaredMedia, &mediaType, &byteSize, &shaHex, &note)
	if errors.Is(err, pgx.ErrNoRows) {
		return nativeFileStreamInput{}, false, hasState, nil
	}
	if err != nil {
		return nativeFileStreamInput{}, false, hasState, err
	}
	var notePtr *string
	if note != "" {
		notePtr = &note
	}
	return nativeFileStreamInput{
		ObjectKey: objectKey,
		Entry: nativepkg.FileDocumentEntry{
			DocumentID:        documentID,
			Title:             title,
			OriginalFilename:  origFilename,
			Extension:         ext,
			DeclaredMediaType: declaredMedia,
			MediaType:         mediaType,
			ByteSize:          byteSize,
			SHA256:            shaHex,
			Note:              notePtr,
			BlobPath:          "blobs/" + shaHex,
			SourceState:       sourceState,
			SourceVersion:     targetVer,
		},
	}, true, hasState, nil
}

func (l *Loader) loadNativeBoardEntry(ctx context.Context, documentID, basis string, revision int64) (nativeBoardStreamInput, bool, bool, error) {
	var (
		title, schemaKey, schemaSHA, svgKey, svgSHA, extracted string
		schemaSize, svgSize                                    int64
		widthPx, heightPx                                      int
		hasUnapproved                                          bool
		currentVer, approvedVer                                *int
	)
	err := l.Q.QueryRow(ctx, `SELECT title, draft_schema_object_key, draft_schema_sha256, draft_schema_byte_size,
 draft_svg_object_key, draft_svg_sha256, draft_svg_byte_size,
 draft_width_px, draft_height_px, draft_extracted_text,
 has_unapproved_changes, current_version, approved_version
 FROM document_board_states WHERE document_id=$1 AND project_id=$2`, documentID, l.ProjectID).
		Scan(&title, &schemaKey, &schemaSHA, &schemaSize,
			&svgKey, &svgSHA, &svgSize,
			&widthPx, &heightPx, &extracted,
			&hasUnapproved, &currentVer, &approvedVer)
	if errors.Is(err, pgx.ErrNoRows) {
		return nativeBoardStreamInput{}, false, false, nil
	}
	if err != nil {
		return nativeBoardStreamInput{}, false, false, err
	}

	loadVersion := func(ver int, mode nativepkg.ContentMode) (nativeBoardStreamInput, bool, error) {
		var (
			note, sKey, sSHA, vKey, vSHA, extText string
			sSize, vSize                          int64
			pKey, pSHA                            *string
			pSize                                 *int64
			wPx, hPx                              int
		)
		vErr := l.Q.QueryRow(ctx, `SELECT bv.note,
 dr.schema_object_key, dr.schema_sha256, dr.schema_byte_size,
 dr.svg_object_key, dr.svg_sha256, dr.svg_byte_size,
 dr.png_object_key, dr.png_sha256, dr.png_byte_size,
 dr.width_px, dr.height_px, dr.extracted_text
 FROM document_board_versions bv
 JOIN drawing_revisions dr ON dr.drawing_id=bv.drawing_id AND dr.version=bv.drawing_version AND dr.project_id=bv.project_id
 WHERE bv.document_id=$1 AND bv.project_id=$2 AND bv.version=$3`, documentID, l.ProjectID, ver).
			Scan(&note, &sKey, &sSHA, &sSize, &vKey, &vSHA, &vSize, &pKey, &pSHA, &pSize, &wPx, &hPx, &extText)
		if errors.Is(vErr, pgx.ErrNoRows) {
			return nativeBoardStreamInput{}, false, nil
		}
		if vErr != nil {
			return nativeBoardStreamInput{}, false, vErr
		}
		verCopy := ver
		entry := nativepkg.BoardDocumentEntry{
			DocumentID:     documentID,
			Title:          title,
			SourceState:    mode,
			SourceVersion:  &verCopy,
			WidthPx:        wPx,
			HeightPx:       hPx,
			SchemaSHA256:   sSHA,
			SchemaBytes:    sSize,
			SchemaBlobPath: "blobs/" + sSHA,
			SVGSHA256:      vSHA,
			SVGBytes:       vSize,
			SVGBlobPath:    "blobs/" + vSHA,
		}
		if note != "" {
			entry.Note = &note
		}
		if extText != "" {
			entry.ExtractedText = &extText
		}
		pngKey := ""
		if pKey != nil && *pKey != "" && pSHA != nil && pSize != nil && *pSize <= nativepkg.DefaultMaxDrawingPNGBytes {
			pngKey = *pKey
			ps := *pSHA
			pb := *pSize
			pp := "blobs/" + ps
			entry.PNGSHA256 = &ps
			entry.PNGBytes = &pb
			entry.PNGBlobPath = &pp
		}
		return nativeBoardStreamInput{
			Entry:     entry,
			SchemaKey: sKey,
			SVGKey:    vKey,
			PNGKey:    pngKey,
		}, true, nil
	}

	switch basis {
	case "approved":
		if approvedVer == nil {
			return nativeBoardStreamInput{}, false, true, nil
		}
		in, ok, lErr := loadVersion(*approvedVer, nativepkg.ContentModeApproved)
		return in, ok, true, lErr
	case "revision":
		in, ok, lErr := loadVersion(int(revision), nativepkg.ContentModeApproved)
		return in, ok, true, lErr
	default:
		if !hasUnapproved && currentVer != nil {
			if in, ok, lErr := loadVersion(*currentVer, nativepkg.ContentModeWorkingCopy); lErr != nil {
				return nativeBoardStreamInput{}, false, true, lErr
			} else if ok {
				return in, true, true, nil
			}
		}
		entry := nativepkg.BoardDocumentEntry{
			DocumentID:     documentID,
			Title:          title,
			SourceState:    nativepkg.ContentModeWorkingCopy,
			WidthPx:        widthPx,
			HeightPx:       heightPx,
			SchemaSHA256:   schemaSHA,
			SchemaBytes:    schemaSize,
			SchemaBlobPath: "blobs/" + schemaSHA,
			SVGSHA256:      svgSHA,
			SVGBytes:       svgSize,
			SVGBlobPath:    "blobs/" + svgSHA,
		}
		if extracted != "" {
			entry.ExtractedText = &extracted
		}
		return nativeBoardStreamInput{
			Entry:     entry,
			SchemaKey: schemaKey,
			SVGKey:    svgKey,
		}, true, true, nil
	}
}

func (l *Loader) loadDocumentWorkingCopyVariants(
	ctx context.Context,
	documentID string,
	locales []string,
	warnings *nativeWarningCollector,
) ([]nativepkg.Variant, *time.Time, int, error) {
	query := `SELECT v.locale, w.title, w.audience::text, w.body, w.updated_at
 FROM document_variants v
 JOIN document_working_copies w ON w.document_id=v.document_id AND w.locale=v.locale
 WHERE v.document_id=$1 AND v.deleted_at IS NULL`
	args := []any{documentID}
	if len(locales) > 0 {
		query += ` AND v.locale = ANY($2::text[])`
		args = append(args, locales)
	}
	query += ` ORDER BY v.locale COLLATE "C" ASC`

	rows, err := l.Q.Query(ctx, query, args...)
	if err != nil {
		return nil, nil, 0, err
	}
	defer rows.Close()

	var (
		variants     []nativepkg.Variant
		foundLocales = make(map[string]bool)
		maxUpdatedAt *time.Time
	)
	for rows.Next() {
		var (
			locale, title, audience string
			rawBody                 []byte
			updatedAt               time.Time
		)
		if scanErr := rows.Scan(&locale, &title, &audience, &rawBody, &updatedAt); scanErr != nil {
			return nil, nil, 0, scanErr
		}
		body, decErr := decodeBody(rawBody)
		if decErr != nil {
			return nil, nil, 0, decErr
		}
		transfer.NormalizeKDocArrays(body)
		if strings.TrimSpace(title) == "" {
			title = documentID
		}
		variants = append(variants, nativepkg.Variant{
			Locale:      locale,
			Title:       title,
			Audience:    audience,
			SourceState: nativepkg.ContentModeWorkingCopy,
			Body:        body,
		})
		foundLocales[locale] = true
		if maxUpdatedAt == nil || updatedAt.After(*maxUpdatedAt) {
			t := updatedAt
			maxUpdatedAt = &t
		}
	}
	if err := rows.Err(); err != nil {
		return nil, nil, 0, err
	}
	missingCount := 0
	for _, want := range locales {
		if !foundLocales[want] {
			missingCount++
			if warnings != nil {
				warnings.add(
					coreapi.ExportWarningMissingLocale,
					fmt.Sprintf("skipped missing locale %q", want),
					documentID,
				)
			}
		}
	}
	return variants, maxUpdatedAt, missingCount, nil
}

func (l *Loader) loadDocumentApprovedVariants(
	ctx context.Context,
	documentID string,
	locales []string,
	warnings *nativeWarningCollector,
) ([]nativepkg.Variant, int, bool, error) {
	query := `SELECT v.locale, v.approved_revision, dr.title, dr.audience::text, dr.body
 FROM document_variants v
 LEFT JOIN document_revisions dr
   ON dr.document_id=v.document_id AND dr.locale=v.locale AND dr.revision_no=v.approved_revision
 WHERE v.document_id=$1 AND v.deleted_at IS NULL`
	args := []any{documentID}
	if len(locales) > 0 {
		query += ` AND v.locale = ANY($2::text[])`
		args = append(args, locales)
	}
	query += ` ORDER BY v.locale COLLATE "C" ASC`

	rows, err := l.Q.Query(ctx, query, args...)
	if err != nil {
		return nil, 0, false, err
	}
	defer rows.Close()

	var (
		variants          []nativepkg.Variant
		skippedUnapproved int
		hasAnyVariant     bool
		foundLocales      = make(map[string]bool)
	)
	for rows.Next() {
		hasAnyVariant = true
		var (
			locale          string
			approvedRev     *int64
			title, audience *string
			rawBody         []byte
		)
		if scanErr := rows.Scan(&locale, &approvedRev, &title, &audience, &rawBody); scanErr != nil {
			return nil, 0, false, scanErr
		}
		foundLocales[locale] = true
		if approvedRev == nil || title == nil || audience == nil || len(rawBody) == 0 {
			skippedUnapproved++
			if warnings != nil {
				warnings.add(
					coreapi.ExportWarningNoApprovedRevision,
					fmt.Sprintf("skipped variant without approved revision in locale %q", locale),
					documentID,
				)
			}
			continue
		}
		body, decErr := decodeBody(rawBody)
		if decErr != nil {
			return nil, 0, false, decErr
		}
		transfer.NormalizeKDocArrays(body)
		revInt := int(*approvedRev)
		t := *title
		if strings.TrimSpace(t) == "" {
			t = documentID
		}
		variants = append(variants, nativepkg.Variant{
			Locale:           locale,
			Title:            t,
			Audience:         *audience,
			SourceState:      nativepkg.ContentModeApproved,
			SourceRevisionNo: &revInt,
			Body:             body,
		})
	}
	if err := rows.Err(); err != nil {
		return nil, 0, false, err
	}
	for _, want := range locales {
		if !foundLocales[want] && warnings != nil {
			warnings.add(
				coreapi.ExportWarningMissingLocale,
				fmt.Sprintf("skipped missing locale %q", want),
				documentID,
			)
		}
	}
	return variants, skippedUnapproved, hasAnyVariant, nil
}

func (l *Loader) loadDocumentRevisionVariant(ctx context.Context, documentID, locale string, revision int64) (nativepkg.Variant, error) {
	var (
		title, audience string
		rawBody         []byte
	)
	err := l.Q.QueryRow(ctx, `SELECT dr.title, dr.audience::text, dr.body
 FROM document_revisions dr
 JOIN document_variants v ON v.document_id=dr.document_id AND v.locale=dr.locale AND v.deleted_at IS NULL
 WHERE dr.document_id=$1 AND dr.locale=$2 AND dr.revision_no=$3`, documentID, locale, revision).
		Scan(&title, &audience, &rawBody)
	if errors.Is(err, pgx.ErrNoRows) {
		return nativepkg.Variant{}, ErrNoRevision
	}
	if err != nil {
		return nativepkg.Variant{}, err
	}
	body, err := decodeBody(rawBody)
	if err != nil {
		return nativepkg.Variant{}, err
	}
	transfer.NormalizeKDocArrays(body)
	if strings.TrimSpace(title) == "" {
		title = documentID
	}
	revInt := int(revision)
	return nativepkg.Variant{
		Locale:           locale,
		Title:            title,
		Audience:         audience,
		SourceState:      nativepkg.ContentModeApproved,
		SourceRevisionNo: &revInt,
		Body:             body,
	}, nil
}

type snippetLocaleKey struct {
	ref    nativepkg.SnippetRef
	locale string
}

// streamNativePackage collects all transitive dependencies (snippets, assets,
// drawings), streams binary blobs into blobs/<sha256> without full-file RAM
// buffering, validates all JSON manifests against pkgschema/kdoc, and closes
// the .dfpkg archive.
func (l *Loader) streamNativePackage(
	ctx context.Context,
	dst io.Writer,
	cfg nativepkg.WriterConfig,
	space *nativepkg.SpaceSnapshot,
	docs []nativepkg.DocumentBundle,
	warnings *nativeWarningCollector,
) (*nativepkg.Manifest, error) {
	return l.streamNativePackageV2(ctx, dst, cfg, space, docs, nil, nil, warnings)
}

func (l *Loader) streamNativePackageV2(
	ctx context.Context,
	dst io.Writer,
	cfg nativepkg.WriterConfig,
	space *nativepkg.SpaceSnapshot,
	docs []nativepkg.DocumentBundle,
	fileInputs []nativeFileStreamInput,
	boardInputs []nativeBoardStreamInput,
	warnings *nativeWarningCollector,
) (*nativepkg.Manifest, error) {
	assetDocs := make(map[string]map[string]bool)
	drawingDocs := make(map[nativepkg.DrawingRef]map[string]bool)
	snippetDemand := make(map[snippetLocaleKey]map[string]bool)
	var snippetQueue []snippetLocaleKey

	addAssetRef := func(assetID, docID string) {
		if assetID == "" {
			return
		}
		if assetDocs[assetID] == nil {
			assetDocs[assetID] = make(map[string]bool)
		}
		if docID != "" {
			assetDocs[assetID][docID] = true
		}
	}
	addDrawingRef := func(dr nativepkg.DrawingRef, docID string) {
		if dr.DrawingID == "" || dr.Version < 1 {
			return
		}
		if drawingDocs[dr] == nil {
			drawingDocs[dr] = make(map[string]bool)
		}
		if docID != "" {
			drawingDocs[dr][docID] = true
		}
	}
	addSnippetRef := func(sr nativepkg.SnippetRef, locale, docID string) {
		if sr.SnippetID == "" || sr.Revision < 1 || locale == "" {
			return
		}
		key := snippetLocaleKey{ref: sr, locale: locale}
		if snippetDemand[key] == nil {
			snippetDemand[key] = make(map[string]bool)
			snippetQueue = append(snippetQueue, key)
		}
		if docID != "" {
			snippetDemand[key][docID] = true
		}
	}

	if space != nil && space.Space.CoverImageAssetID != nil && *space.Space.CoverImageAssetID != "" {
		addAssetRef(*space.Space.CoverImageAssetID, "")
	}

	for _, bundle := range docs {
		for _, v := range bundle.Variants {
			refs := nativepkg.InspectReferences(v.Body)
			for _, assetID := range refs.AssetIDs {
				addAssetRef(assetID, bundle.Document.OriginalID)
			}
			for _, dr := range refs.Drawings {
				addDrawingRef(dr, bundle.Document.OriginalID)
			}
			for _, sr := range refs.Snippets {
				addSnippetRef(sr, v.Locale, bundle.Document.OriginalID)
			}
		}
	}

	// BFS over transitive snippet references so nested snippet assets/drawings/
	// snippets are all packaged self-contained.
	snippetEntriesMap := make(map[nativepkg.SnippetRef]*nativepkg.SnippetEntry)
	seenSnippetLocale := make(map[snippetLocaleKey]bool)
	for len(snippetQueue) > 0 {
		item := snippetQueue[0]
		snippetQueue = snippetQueue[1:]
		if seenSnippetLocale[item] {
			continue
		}
		seenSnippetLocale[item] = true

		var (
			name    string
			rawBody []byte
			appr    bool
		)
		err := l.Q.QueryRow(ctx, `SELECT s.name, r.body, (r.approved_at IS NOT NULL AND r.approved_by IS NOT NULL)
 FROM snippet_revisions r
 JOIN snippets s ON s.id=r.snippet_id
 WHERE r.snippet_id=$1 AND r.revision_no=$2 AND r.locale=$3 AND s.project_id=$4`,
			item.ref.SnippetID, item.ref.Revision, item.locale, l.ProjectID).
			Scan(&name, &rawBody, &appr)
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && !appr) {
			for _, docID := range sortedSetKeys(snippetDemand[item]) {
				warnings.add(
					coreapi.ExportWarningSnippetUnavailable,
					fmt.Sprintf("referenced snippet %s (revision %d, locale %q) is unavailable or unapproved", item.ref.SnippetID, item.ref.Revision, item.locale),
					docID,
				)
			}
			continue
		}
		if err != nil {
			return nil, err
		}
		body, decErr := decodeBody(rawBody)
		if decErr != nil {
			return nil, decErr
		}
		transfer.NormalizeKDocArrays(body)
		sumHex, shaErr := nativepkg.CanonicalJSONSHA256(body)
		if shaErr != nil {
			return nil, shaErr
		}
		if strings.TrimSpace(name) == "" {
			name = item.ref.SnippetID
		}
		entry := snippetEntriesMap[item.ref]
		if entry == nil {
			entry = &nativepkg.SnippetEntry{
				OriginalID: item.ref.SnippetID,
				Name:       name,
				Revision:   item.ref.Revision,
			}
			snippetEntriesMap[item.ref] = entry
		}
		entry.Variants = append(entry.Variants, nativepkg.SnippetVariant{
			Locale:     item.locale,
			BodySHA256: sumHex,
			Body:       body,
		})

		nested := nativepkg.InspectReferences(body)
		for _, aid := range nested.AssetIDs {
			for docID := range snippetDemand[item] {
				addAssetRef(aid, docID)
			}
			if len(snippetDemand[item]) == 0 {
				addAssetRef(aid, "")
			}
		}
		for _, dr := range nested.Drawings {
			for docID := range snippetDemand[item] {
				addDrawingRef(dr, docID)
			}
			if len(snippetDemand[item]) == 0 {
				addDrawingRef(dr, "")
			}
		}
		for _, sr := range nested.Snippets {
			for docID := range snippetDemand[item] {
				addSnippetRef(sr, item.locale, docID)
			}
			if len(snippetDemand[item]) == 0 {
				addSnippetRef(sr, item.locale, "")
			}
		}
	}

	sw, err := nativepkg.NewStreamWriter(dst, cfg)
	if err != nil {
		return nil, err
	}

	// Collect and stream Assets.
	assetIDs := make([]string, 0, len(assetDocs))
	for aid := range assetDocs {
		assetIDs = append(assetIDs, aid)
	}
	sort.Strings(assetIDs)

	var assetEntries []nativepkg.AssetEntry
	collectedAssets := make(map[string]bool, len(assetIDs))
	for _, assetID := range assetIDs {
		entry, ok, aErr := l.collectAndStreamAsset(ctx, sw, assetID)
		if aErr != nil {
			return nil, aErr
		}
		if !ok {
			docIDs := sortedSetKeys(assetDocs[assetID])
			if len(docIDs) == 0 {
				warnings.add(
					coreapi.ExportWarningImageUnavailable,
					fmt.Sprintf("referenced asset %s is unavailable or corrupt", assetID),
					"",
				)
			} else {
				for _, docID := range docIDs {
					warnings.add(
						coreapi.ExportWarningImageUnavailable,
						fmt.Sprintf("referenced asset %s is unavailable or corrupt", assetID),
						docID,
					)
				}
			}
			continue
		}
		collectedAssets[assetID] = true
		assetEntries = append(assetEntries, entry)
	}

	// Ensure Space coverImageAssetId never breaks StreamWriter.Close() if missing.
	if space != nil && space.Space.CoverImageAssetID != nil && !collectedAssets[*space.Space.CoverImageAssetID] {
		space.Space.CoverImageAssetID = nil
	}

	// Collect and stream Drawings.
	drawingRefs := make([]nativepkg.DrawingRef, 0, len(drawingDocs))
	for dr := range drawingDocs {
		drawingRefs = append(drawingRefs, dr)
	}
	sort.Slice(drawingRefs, func(i, j int) bool {
		if drawingRefs[i].DrawingID != drawingRefs[j].DrawingID {
			return drawingRefs[i].DrawingID < drawingRefs[j].DrawingID
		}
		return drawingRefs[i].Version < drawingRefs[j].Version
	})

	var drawingEntries []nativepkg.DrawingEntry
	for _, dr := range drawingRefs {
		entry, ok, dErr := l.collectAndStreamDrawing(ctx, sw, dr)
		if dErr != nil {
			return nil, dErr
		}
		if !ok {
			for _, docID := range sortedSetKeys(drawingDocs[dr]) {
				warnings.add(
					coreapi.ExportWarningImageUnavailable,
					fmt.Sprintf("referenced drawing %s v%d is unavailable or corrupt", dr.DrawingID, dr.Version),
					docID,
				)
			}
			continue
		}
		drawingEntries = append(drawingEntries, entry)
	}

	// Sort snippets deterministically.
	snippetRefs := make([]nativepkg.SnippetRef, 0, len(snippetEntriesMap))
	for sr := range snippetEntriesMap {
		snippetRefs = append(snippetRefs, sr)
	}
	sort.Slice(snippetRefs, func(i, j int) bool {
		if snippetRefs[i].SnippetID != snippetRefs[j].SnippetID {
			return snippetRefs[i].SnippetID < snippetRefs[j].SnippetID
		}
		return snippetRefs[i].Revision < snippetRefs[j].Revision
	})
	snippetEntries := make([]nativepkg.SnippetEntry, 0, len(snippetRefs))
	for _, sr := range snippetRefs {
		entry := snippetEntriesMap[sr]
		if len(entry.Variants) == 0 {
			continue
		}
		sort.Slice(entry.Variants, func(i, j int) bool {
			return entry.Variants[i].Locale < entry.Variants[j].Locale
		})
		snippetEntries = append(snippetEntries, *entry)
	}

	if space != nil {
		if err := sw.WriteSpace(*space); err != nil {
			return nil, err
		}
	}

	sortedDocs := make([]nativepkg.DocumentBundle, len(docs))
	copy(sortedDocs, docs)
	sort.Slice(sortedDocs, func(i, j int) bool {
		return sortedDocs[i].Document.OriginalID < sortedDocs[j].Document.OriginalID
	})
	for _, bundle := range sortedDocs {
		if err := sw.WriteDocument(bundle.Document); err != nil {
			return nil, err
		}
		vars := make([]nativepkg.Variant, len(bundle.Variants))
		copy(vars, bundle.Variants)
		sort.Slice(vars, func(i, j int) bool {
			return vars[i].Locale < vars[j].Locale
		})
		for _, v := range vars {
			if err := sw.WriteVariant(bundle.Document.OriginalID, v); err != nil {
				return nil, err
			}
		}
	}

	// Stream file document blobs (zip.Store, up to 100 MiB) and board artifacts.
	fileEntries := make([]nativepkg.FileDocumentEntry, 0, len(fileInputs))
	sort.Slice(fileInputs, func(i, j int) bool { return fileInputs[i].Entry.DocumentID < fileInputs[j].Entry.DocumentID })
	for _, fi := range fileInputs {
		if l.Store == nil {
			return nil, errors.New("object storage unavailable")
		}
		if fi.Entry.ByteSize > nativepkg.DefaultMaxFileBytes {
			return nil, fmt.Errorf("%w: file %s size %d exceeds %d", nativepkg.ErrAssetTooLarge, fi.Entry.DocumentID, fi.Entry.ByteSize, nativepkg.DefaultMaxFileBytes)
		}
		if !sw.HasBlob(fi.Entry.SHA256) {
			if _, statSize, statErr := l.Store.StatMeta(ctx, fi.ObjectKey); statErr != nil || statSize != fi.Entry.ByteSize {
				return nil, fmt.Errorf("file document %s object missing or size mismatch", fi.Entry.DocumentID)
			}
			rc, streamErr := l.Store.GetStream(ctx, fi.ObjectKey, fi.Entry.ByteSize)
			if streamErr != nil {
				return nil, streamErr
			}
			_, wErr := sw.WriteStoredBlob(fi.Entry.SHA256, rc, nativepkg.DefaultMaxFileBytes)
			_ = rc.Close()
			if wErr != nil {
				return nil, wErr
			}
		}
		fileEntries = append(fileEntries, fi.Entry)
	}

	boardEntries := make([]nativepkg.BoardDocumentEntry, 0, len(boardInputs))
	sort.Slice(boardInputs, func(i, j int) bool { return boardInputs[i].Entry.DocumentID < boardInputs[j].Entry.DocumentID })
	for _, bi := range boardInputs {
		if l.Store == nil {
			return nil, errors.New("object storage unavailable")
		}
		if !sw.HasBlob(bi.Entry.SchemaSHA256) {
			if _, sz, sErr := l.Store.StatMeta(ctx, bi.SchemaKey); sErr != nil || sz != bi.Entry.SchemaBytes {
				return nil, fmt.Errorf("board document %s schema object missing or size mismatch", bi.Entry.DocumentID)
			}
		}
		if !sw.HasBlob(bi.Entry.SVGSHA256) {
			if _, sz, sErr := l.Store.StatMeta(ctx, bi.SVGKey); sErr != nil || sz != bi.Entry.SVGBytes {
				return nil, fmt.Errorf("board document %s svg object missing or size mismatch", bi.Entry.DocumentID)
			}
		}
		includePNG := bi.PNGKey != "" && bi.Entry.PNGSHA256 != nil && bi.Entry.PNGBytes != nil
		if includePNG && !sw.HasBlob(*bi.Entry.PNGSHA256) {
			if _, sz, sErr := l.Store.StatMeta(ctx, bi.PNGKey); sErr != nil || sz != *bi.Entry.PNGBytes {
				includePNG = false
			}
		}
		if err := l.streamObjectBlob(ctx, sw, bi.SchemaKey, bi.Entry.SchemaSHA256, nativepkg.DefaultMaxDrawingSchemaBytes); err != nil {
			return nil, err
		}
		if err := l.streamObjectBlob(ctx, sw, bi.SVGKey, bi.Entry.SVGSHA256, nativepkg.DefaultMaxDrawingSVGBytes); err != nil {
			return nil, err
		}
		if includePNG {
			if err := l.streamObjectBlob(ctx, sw, bi.PNGKey, *bi.Entry.PNGSHA256, nativepkg.DefaultMaxDrawingPNGBytes); err != nil {
				return nil, err
			}
		} else {
			bi.Entry.PNGSHA256 = nil
			bi.Entry.PNGBytes = nil
			bi.Entry.PNGBlobPath = nil
		}
		boardEntries = append(boardEntries, bi.Entry)
	}

	if err := sw.WriteAssets(assetEntries); err != nil {
		return nil, err
	}
	if err := sw.WriteDrawings(drawingEntries); err != nil {
		return nil, err
	}
	if err := sw.WriteSnippets(snippetEntries); err != nil {
		return nil, err
	}
	if len(fileEntries) > 0 {
		if err := sw.WriteFiles(fileEntries); err != nil {
			return nil, err
		}
	}
	if len(boardEntries) > 0 {
		if err := sw.WriteBoards(boardEntries); err != nil {
			return nil, err
		}
	}

	return sw.Close()
}

func (l *Loader) collectAndStreamAsset(ctx context.Context, sw *nativepkg.StreamWriter, assetID string) (nativepkg.AssetEntry, bool, error) {
	var (
		name, defaultAlt, mediaType, shaHex, objectKey string
		byteSize                                       int64
		folderName                                     *string
	)
	err := l.Q.QueryRow(ctx, `SELECT a.name, a.default_alt_text, v.media_type, v.byte_size, v.sha256, v.object_key, NULLIF(f.name,'')
 FROM asset_versions v
 JOIN assets a ON a.id=v.asset_id
 LEFT JOIN asset_folders f ON f.id=a.folder_id AND f.project_id=a.project_id
 WHERE v.asset_id=$1 AND a.project_id=$2
   AND v.version=(SELECT max(version) FROM asset_versions WHERE asset_id=$1)`,
		assetID, l.ProjectID).
		Scan(&name, &defaultAlt, &mediaType, &byteSize, &shaHex, &objectKey, &folderName)
	if errors.Is(err, pgx.ErrNoRows) {
		return nativepkg.AssetEntry{}, false, nil
	}
	if err != nil {
		return nativepkg.AssetEntry{}, false, err
	}
	if byteSize > nativepkg.DefaultMaxAssetBytes {
		return nativepkg.AssetEntry{}, false, fmt.Errorf("%w: asset %s size %d exceeds %d", nativepkg.ErrAssetTooLarge, assetID, byteSize, nativepkg.DefaultMaxAssetBytes)
	}
	if l.Store == nil {
		return nativepkg.AssetEntry{}, false, errors.New("object storage unavailable")
	}
	if !sw.HasBlob(shaHex) {
		// Pre-check existence and exact byte length before opening the stream so a
		// missing/corrupt object never writes an orphan or partial ZIP entry.
		_, statSize, statErr := l.Store.StatMeta(ctx, objectKey)
		if statErr != nil || statSize != byteSize {
			return nativepkg.AssetEntry{}, false, nil
		}
		rc, streamErr := l.Store.GetStream(ctx, objectKey, 0)
		if streamErr != nil {
			return nativepkg.AssetEntry{}, false, streamErr
		}
		_, writeErr := sw.WriteBlob(shaHex, rc, nativepkg.DefaultMaxAssetBytes)
		_ = rc.Close()
		if writeErr != nil {
			return nativepkg.AssetEntry{}, false, writeErr
		}
	}

	var altPtr *string
	if defaultAlt != "" {
		altPtr = &defaultAlt
	}
	return nativepkg.AssetEntry{
		OriginalID:     assetID,
		Name:           name,
		MediaType:      normalizeMediaType(mediaType),
		ByteSize:       byteSize,
		SHA256:         shaHex,
		DefaultAltText: altPtr,
		FolderName:     folderName,
		BlobPath:       "blobs/" + shaHex,
	}, true, nil
}

func (l *Loader) collectAndStreamDrawing(ctx context.Context, sw *nativepkg.StreamWriter, ref nativepkg.DrawingRef) (nativepkg.DrawingEntry, bool, error) {
	var (
		title, schemaKey, schemaSha, svgKey, svgSha string
		schemaSize, svgSize                         int64
		pngKey, pngSha                              *string
		pngSize                                     *int64
		widthPx, heightPx                           int
		extractedText                               string
	)
	err := l.Q.QueryRow(ctx, `SELECT d.title,
 dr.schema_object_key, dr.schema_sha256, dr.schema_byte_size,
 dr.svg_object_key, dr.svg_sha256, dr.svg_byte_size,
 dr.png_object_key, dr.png_sha256, dr.png_byte_size,
 dr.width_px, dr.height_px, dr.extracted_text
 FROM drawing_revisions dr
 JOIN drawings d ON d.id=dr.drawing_id AND d.project_id=dr.project_id
 WHERE dr.drawing_id=$1 AND dr.version=$2 AND dr.project_id=$3`,
		ref.DrawingID, ref.Version, l.ProjectID).
		Scan(&title, &schemaKey, &schemaSha, &schemaSize,
			&svgKey, &svgSha, &svgSize,
			&pngKey, &pngSha, &pngSize,
			&widthPx, &heightPx, &extractedText)
	if errors.Is(err, pgx.ErrNoRows) {
		return nativepkg.DrawingEntry{}, false, nil
	}
	if err != nil {
		return nativepkg.DrawingEntry{}, false, err
	}
	if l.Store == nil {
		return nativepkg.DrawingEntry{}, false, errors.New("object storage unavailable")
	}
	if schemaSize > nativepkg.DefaultMaxDrawingSchemaBytes || svgSize > nativepkg.DefaultMaxDrawingSVGBytes {
		return nativepkg.DrawingEntry{}, false, fmt.Errorf("%w: drawing %s v%d exceeds size limit", nativepkg.ErrAssetTooLarge, ref.DrawingID, ref.Version)
	}

	// Pre-flight both required artifacts (Schema + SVG) before writing any blob,
	// preventing orphan blobs if one artifact is missing.
	if !sw.HasBlob(schemaSha) {
		if _, sz, sErr := l.Store.StatMeta(ctx, schemaKey); sErr != nil || sz != schemaSize {
			return nativepkg.DrawingEntry{}, false, nil
		}
	}
	if !sw.HasBlob(svgSha) {
		if _, sz, sErr := l.Store.StatMeta(ctx, svgKey); sErr != nil || sz != svgSize {
			return nativepkg.DrawingEntry{}, false, nil
		}
	}

	includePNG := pngKey != nil && *pngKey != "" && pngSha != nil && pngSize != nil && *pngSize <= nativepkg.DefaultMaxDrawingPNGBytes
	if includePNG && !sw.HasBlob(*pngSha) {
		if _, sz, sErr := l.Store.StatMeta(ctx, *pngKey); sErr != nil || sz != *pngSize {
			includePNG = false
		}
	}

	if err := l.streamObjectBlob(ctx, sw, schemaKey, schemaSha, nativepkg.DefaultMaxDrawingSchemaBytes); err != nil {
		return nativepkg.DrawingEntry{}, false, err
	}
	if err := l.streamObjectBlob(ctx, sw, svgKey, svgSha, nativepkg.DefaultMaxDrawingSVGBytes); err != nil {
		return nativepkg.DrawingEntry{}, false, err
	}
	if includePNG {
		if err := l.streamObjectBlob(ctx, sw, *pngKey, *pngSha, nativepkg.DefaultMaxDrawingPNGBytes); err != nil {
			return nativepkg.DrawingEntry{}, false, err
		}
	}

	if strings.TrimSpace(title) == "" {
		title = "Untitled Drawing"
	}
	entry := nativepkg.DrawingEntry{
		OriginalID:     ref.DrawingID,
		Version:        ref.Version,
		Title:          title,
		WidthPx:        widthPx,
		HeightPx:       heightPx,
		SchemaSHA256:   schemaSha,
		SchemaBytes:    schemaSize,
		SchemaBlobPath: "blobs/" + schemaSha,
		SVGSHA256:      svgSha,
		SVGBytes:       svgSize,
		SVGBlobPath:    "blobs/" + svgSha,
	}
	if extractedText != "" {
		entry.ExtractedText = &extractedText
	}
	if includePNG {
		pSha := *pngSha
		pBytes := *pngSize
		pPath := "blobs/" + pSha
		entry.PNGSHA256 = &pSha
		entry.PNGBytes = &pBytes
		entry.PNGBlobPath = &pPath
	}
	return entry, true, nil
}

func (l *Loader) streamObjectBlob(ctx context.Context, sw *nativepkg.StreamWriter, key, shaHex string, maxBytes int64) error {
	if sw.HasBlob(shaHex) {
		return nil
	}
	rc, err := l.Store.GetStream(ctx, key, 0)
	if err != nil {
		return err
	}
	_, wErr := sw.WriteBlob(shaHex, rc, maxBytes)
	_ = rc.Close()
	return wErr
}

func normalizeLocaleSlice(locales []string) []string {
	if len(locales) == 0 {
		return nil
	}
	seen := make(map[string]bool, len(locales))
	out := make([]string, 0, len(locales))
	for _, loc := range locales {
		loc = strings.TrimSpace(loc)
		if loc == "" || seen[loc] {
			continue
		}
		seen[loc] = true
		out = append(out, loc)
	}
	return out
}

func sortedSetKeys(set map[string]bool) []string {
	if len(set) == 0 {
		return nil
	}
	keys := make([]string, 0, len(set))
	for k := range set {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

func normalizeMediaType(mt string) string {
	if idx := strings.IndexByte(mt, ';'); idx >= 0 {
		mt = mt[:idx]
	}
	mt = strings.ToLower(strings.TrimSpace(mt))
	if mt == "" {
		return "application/octet-stream"
	}
	return mt
}
