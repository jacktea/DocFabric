package core

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image/png"
	"slices"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/transfer/source"
	"github.com/jacktea/DocFabric/pkg/transfer"
	"github.com/jacktea/DocFabric/pkg/transfer/nativepkg"
	"github.com/oapi-codegen/nullable"
)

type nativePreviewMode string

const (
	nativePreviewNewSpace      nativePreviewMode = "new_space"
	nativePreviewExistingSpace nativePreviewMode = "existing_space"
	nativePreviewDocumentApply nativePreviewMode = "document_apply"
)

func canApproveSnippets(projectRole string) bool {
	return projectRole == "reviewer" || projectRole == "administrator"
}

func projectRoleFor(ctx context.Context, q rowQuerier, projectID, principal string) (string, error) {
	var role *string
	if err := q.QueryRow(ctx, `SELECT core_project_role($1,$2)`, projectID, principal).Scan(&role); err != nil {
		return "", err
	}
	if role == nil {
		return "", nil
	}
	return *role, nil
}

func coverImageMediaTypeAllowed(mediaType string) bool {
	switch normalizeTransferMediaType(mediaType) {
	case "image/png", "image/jpeg", "image/webp", "image/gif", "image/svg+xml":
		return true
	default:
		return false
	}
}

func normalizeTransferMediaType(mt string) string {
	if idx := strings.IndexByte(mt, ';'); idx >= 0 {
		mt = mt[:idx]
	}
	return strings.ToLower(strings.TrimSpace(mt))
}

func appendNativeWarning(dst *[]coreapi.ImportWarning, code coreapi.ImportWarningCode, message, path string) {
	if dst == nil || len(*dst) >= transfer.MaxImportWarnings {
		return
	}
	msg := strings.TrimSpace(message)
	if msg == "" {
		msg = string(code)
	}
	if utf8.RuneCountInString(msg) > 500 {
		msg = string([]rune(msg)[:500])
	}
	p := strings.TrimSpace(path)
	if utf8.RuneCountInString(p) > 1024 {
		p = string([]rune(p)[:1024])
	}
	*dst = append(*dst, source.NewCoreAPIImportWarning(code, msg, p))
}

type nativeAssetDedupResult struct {
	ExistingBySHA map[string]string
	AssetIDMap    map[string]string
	Reused        int
	Created       int
}

func findNativeAssetDedups(ctx context.Context, q rowQuerier, projectID string, assets []nativepkg.AssetEntry) (nativeAssetDedupResult, error) {
	res := nativeAssetDedupResult{
		ExistingBySHA: make(map[string]string),
		AssetIDMap:    make(map[string]string, len(assets)),
	}
	if len(assets) == 0 {
		return res, nil
	}
	shaSet := make(map[string]bool, len(assets))
	shas := make([]string, 0, len(assets))
	for _, a := range assets {
		if a.SHA256 != "" && !shaSet[a.SHA256] {
			shaSet[a.SHA256] = true
			shas = append(shas, a.SHA256)
		}
	}
	if len(shas) > 0 {
		rows, err := q.Query(ctx, `SELECT a.id, v.sha256
 FROM assets a
 JOIN asset_versions v ON v.asset_id=a.id
   AND v.version=(SELECT max(version) FROM asset_versions WHERE asset_id=a.id)
 WHERE a.project_id=$1 AND v.sha256 = ANY($2::text[])
   AND NOT EXISTS (SELECT 1 FROM asset_cleanup_candidates c
     WHERE c.asset_id=a.id AND c.retired_at IS NOT NULL)
 ORDER BY v.sha256, a.id COLLATE "C"`, projectID, shas)
		if err != nil {
			return res, err
		}
		for rows.Next() {
			var id, sha string
			if scanErr := rows.Scan(&id, &sha); scanErr != nil {
				rows.Close()
				return res, scanErr
			}
			if _, exists := res.ExistingBySHA[sha]; !exists {
				res.ExistingBySHA[sha] = id
			}
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return res, err
		}
		rows.Close()
	}

	seenNewSHA := make(map[string]bool, len(assets))
	for _, a := range assets {
		if existingID, hit := res.ExistingBySHA[a.SHA256]; hit {
			res.AssetIDMap[a.OriginalID] = existingID
			res.Reused++
			continue
		}
		if seenNewSHA[a.SHA256] {
			res.Reused++
			continue
		}
		seenNewSHA[a.SHA256] = true
		res.Created++
	}
	return res, nil
}

type nativeDrawingDedupResult struct {
	DrawingMap map[nativepkg.DrawingRef]nativepkg.DrawingRef
	Reused     int
	Created    int
}

func findNativeDrawingDedups(ctx context.Context, q rowQuerier, projectID string, drawings []nativepkg.DrawingEntry) (nativeDrawingDedupResult, error) {
	res := nativeDrawingDedupResult{
		DrawingMap: make(map[nativepkg.DrawingRef]nativepkg.DrawingRef, len(drawings)),
	}
	if len(drawings) == 0 {
		return res, nil
	}
	for _, d := range drawings {
		var foundID string
		var foundVer int
		err := q.QueryRow(ctx, `SELECT dr.drawing_id, dr.version
 FROM drawing_revisions dr
 WHERE dr.project_id=$1 AND dr.drawing_id=$2 AND dr.version=$3 AND dr.schema_sha256=$4
 LIMIT 1`, projectID, d.OriginalID, d.Version, d.SchemaSHA256).Scan(&foundID, &foundVer)
		if err == nil {
			ref := nativepkg.DrawingRef{DrawingID: d.OriginalID, Version: d.Version}
			res.DrawingMap[ref] = nativepkg.DrawingRef{DrawingID: foundID, Version: foundVer}
			res.Reused++
			continue
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return res, err
		}
		res.Created++
	}
	return res, nil
}

type nativeSnippetDedupResult struct {
	SnippetMap map[nativepkg.SnippetRef]nativepkg.SnippetRef
	Missing    []nativepkg.SnippetEntry
	Reused     int
	Created    int
}

type dbSnippetRevVariant struct {
	Locale string
	SHA256 string
}

type dbSnippetRevGroup struct {
	SnippetID string
	Revision  int
	Variants  map[string]string // normalized/exact locale -> sha256
}

func resolveNativeSnippets(ctx context.Context, q rowQuerier, projectID string, snippets []nativepkg.SnippetEntry) (nativeSnippetDedupResult, error) {
	res := nativeSnippetDedupResult{
		SnippetMap: make(map[nativepkg.SnippetRef]nativepkg.SnippetRef, len(snippets)),
	}
	if len(snippets) == 0 {
		return res, nil
	}

	matchGroup := func(entry nativepkg.SnippetEntry, variants map[string]string) bool {
		if len(entry.Variants) == 0 || len(variants) == 0 {
			return false
		}
		for _, v := range entry.Variants {
			dbSHA, ok := variants[v.Locale]
			if !ok {
				// Fallback case-insensitive locale lookup.
				for k, s := range variants {
					if strings.EqualFold(k, v.Locale) {
						dbSHA = s
						ok = true
						break
					}
				}
			}
			if !ok || dbSHA != v.BodySHA256 {
				return false
			}
		}
		return true
	}

	for _, entry := range snippets {
		origRef := nativepkg.SnippetRef{SnippetID: entry.OriginalID, Revision: entry.Revision}

		// Rule 1: match by exact snippet id + revision + approved + matching body_sha256 for all packaged locales.
		rows, err := q.Query(ctx, `SELECT r.locale, r.body
 FROM snippets s
 JOIN snippet_revisions r ON r.snippet_id=s.id
 WHERE s.id=$1 AND s.project_id=$2 AND r.revision_no=$3
   AND r.approved_at IS NOT NULL AND r.approved_by IS NOT NULL`,
			entry.OriginalID, projectID, entry.Revision)
		if err != nil {
			return res, err
		}
		byIDVariants := make(map[string]string)
		for rows.Next() {
			var loc string
			var rawBody []byte
			if scanErr := rows.Scan(&loc, &rawBody); scanErr != nil {
				rows.Close()
				return res, scanErr
			}
			sha, shaErr := canonicalSnippetBodySHA256(rawBody)
			if shaErr != nil {
				rows.Close()
				return res, shaErr
			}
			byIDVariants[loc] = sha
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return res, err
		}
		rows.Close()
		if matchGroup(entry, byIDVariants) {
			res.SnippetMap[origRef] = origRef
			res.Reused++
			continue
		}

		// Rule 2: match by snippet name + approved revision with matching (locale, body_sha256) for all packaged variants.
		nameRows, err := q.Query(ctx, `SELECT s.id, r.revision_no, r.locale, r.body
 FROM snippets s
 JOIN snippet_revisions r ON r.snippet_id=s.id
 WHERE s.project_id=$1 AND s.name=$2
   AND r.approved_at IS NOT NULL AND r.approved_by IS NOT NULL
 ORDER BY s.id COLLATE "C" ASC, r.revision_no DESC, r.locale COLLATE "C" ASC`,
			projectID, entry.Name)
		if err != nil {
			return res, err
		}
		var groups []*dbSnippetRevGroup
		groupIndex := make(map[nativepkg.SnippetRef]*dbSnippetRevGroup)
		for nameRows.Next() {
			var sid, loc string
			var rev int
			var rawBody []byte
			if scanErr := nameRows.Scan(&sid, &rev, &loc, &rawBody); scanErr != nil {
				nameRows.Close()
				return res, scanErr
			}
			sha, shaErr := canonicalSnippetBodySHA256(rawBody)
			if shaErr != nil {
				nameRows.Close()
				return res, shaErr
			}
			key := nativepkg.SnippetRef{SnippetID: sid, Revision: rev}
			grp := groupIndex[key]
			if grp == nil {
				grp = &dbSnippetRevGroup{SnippetID: sid, Revision: rev, Variants: make(map[string]string)}
				groupIndex[key] = grp
				groups = append(groups, grp)
			}
			grp.Variants[loc] = sha
		}
		if err := nameRows.Err(); err != nil {
			nameRows.Close()
			return res, err
		}
		nameRows.Close()

		matched := false
		for _, grp := range groups {
			if matchGroup(entry, grp.Variants) {
				res.SnippetMap[origRef] = nativepkg.SnippetRef{SnippetID: grp.SnippetID, Revision: grp.Revision}
				res.Reused++
				matched = true
				break
			}
		}
		if matched {
			continue
		}

		res.Missing = append(res.Missing, entry)
		res.Created++
	}
	return res, nil
}

func canonicalSnippetBodySHA256(rawBody []byte) (string, error) {
	var body map[string]any
	if err := json.Unmarshal(rawBody, &body); err != nil {
		return "", err
	}
	transfer.NormalizeKDocArrays(body)
	return nativepkg.CanonicalJSONSHA256(body)
}

func toMissingSnippetsAPI(entries []nativepkg.SnippetEntry) []coreapi.NativePackageMissingSnippet {
	if len(entries) == 0 {
		return []coreapi.NativePackageMissingSnippet{}
	}
	sorted := make([]nativepkg.SnippetEntry, len(entries))
	copy(sorted, entries)
	sort.Slice(sorted, func(i, j int) bool {
		if sorted[i].OriginalID != sorted[j].OriginalID {
			return sorted[i].OriginalID < sorted[j].OriginalID
		}
		return sorted[i].Revision < sorted[j].Revision
	})
	out := make([]coreapi.NativePackageMissingSnippet, 0, len(sorted))
	for _, entry := range sorted {
		locs := make([]coreapi.Locale, 0, len(entry.Variants))
		for _, v := range entry.Variants {
			locs = append(locs, coreapi.Locale(v.Locale))
		}
		sort.Slice(locs, func(i, j int) bool { return locs[i] < locs[j] })
		name := strings.TrimSpace(entry.Name)
		if name == "" {
			name = entry.OriginalID
		}
		out = append(out, coreapi.NativePackageMissingSnippet{
			OriginalId: coreapi.Id(entry.OriginalID),
			Name:       name,
			Revision:   coreapi.RevisionNumber(entry.Revision),
			Locales:    locs,
		})
	}
	return out
}

type validatedNativeDrawing struct {
	Entry         nativepkg.DrawingEntry
	Title         string
	WidthPx       int
	HeightPx      int
	ExtractedText string
	SchemaBytes   []byte
	SVGBytes      []byte
	PNGBytes      []byte
	HasPNG        bool
}

func validateNativePackageAssetsAndDrawings(
	arch *nativepkg.Archive,
	checkCover bool,
	reusedDrawings map[nativepkg.DrawingRef]nativepkg.DrawingRef,
) (map[nativepkg.DrawingRef]validatedNativeDrawing, error) {
	assetByID := make(map[string]nativepkg.AssetEntry, len(arch.Assets))
	for _, a := range arch.Assets {
		mt := normalizeTransferMediaType(a.MediaType)
		if len(mt) == 0 || len(mt) > 255 || !mediaTypePattern.MatchString(mt) {
			return nil, fmt.Errorf("asset %s has invalid mediaType %q", a.OriginalID, a.MediaType)
		}
		if a.FolderName != nil {
			trimmed := strings.TrimSpace(*a.FolderName)
			if utf8.RuneCountInString(trimmed) > 120 {
				return nil, fmt.Errorf("asset %s folderName exceeds 120 characters", a.OriginalID)
			}
		}
		assetByID[a.OriginalID] = a
	}
	if checkCover && arch.Space != nil && arch.Space.Space.CoverImageAssetID != nil && *arch.Space.Space.CoverImageAssetID != "" {
		coverID := *arch.Space.Space.CoverImageAssetID
		a, ok := assetByID[coverID]
		if !ok || !coverImageMediaTypeAllowed(a.MediaType) {
			return nil, fmt.Errorf("coverImageAssetId %s is missing or unsupported media type", coverID)
		}
	}

	validatedDrawings := make(map[nativepkg.DrawingRef]validatedNativeDrawing, len(arch.Drawings))
	for _, d := range arch.Drawings {
		ref := nativepkg.DrawingRef{DrawingID: d.OriginalID, Version: d.Version}
		if _, reused := reusedDrawings[ref]; reused {
			continue
		}
		if d.WidthPx < 1 || d.WidthPx > maxDrawingDimensionPx || d.HeightPx < 1 || d.HeightPx > maxDrawingDimensionPx {
			return nil, fmt.Errorf("drawing %s dimensions out of range", d.OriginalID)
		}
		schemaBytes, err := arch.ReadBlobBytes(d.SchemaSHA256)
		if err != nil {
			return nil, err
		}
		if int64(len(schemaBytes)) > maxDrawingSchemaBytes {
			return nil, fmt.Errorf("drawing %s schema too large", d.OriginalID)
		}
		schemaObj, err := transfer.ValidateDrawingSchema(string(schemaBytes))
		if err != nil {
			return nil, err
		}
		svgBytes, err := arch.ReadBlobBytes(d.SVGSHA256)
		if err != nil {
			return nil, err
		}
		if int64(len(svgBytes)) > maxDrawingSvgBytes {
			return nil, fmt.Errorf("drawing %s svg too large", d.OriginalID)
		}
		if err := transfer.ValidateDrawingSVG(svgBytes); err != nil {
			return nil, err
		}
		var (
			pngBytes []byte
			hasPNG   bool
		)
		if d.PNGSHA256 != nil && *d.PNGSHA256 != "" {
			pngBytes, err = arch.ReadBlobBytes(*d.PNGSHA256)
			if err != nil {
				return nil, err
			}
			if int64(len(pngBytes)) > maxDrawingPngBytes || !bytes.HasPrefix(pngBytes, pngMagicHeader) {
				return nil, fmt.Errorf("drawing %s png invalid", d.OriginalID)
			}
			cfg, err := png.DecodeConfig(bytes.NewReader(pngBytes))
			if err != nil || cfg.Width < 1 || cfg.Height < 1 {
				return nil, fmt.Errorf("drawing %s png corrupt", d.OriginalID)
			}
			hasPNG = true
		}

		title := strings.TrimSpace(d.Title)
		if utf8.RuneCountInString(title) > maxDrawingTitleRunes {
			title = strings.TrimSpace(string([]rune(title)[:maxDrawingTitleRunes]))
		}
		extracted := transfer.ExtractDrawingText(schemaObj)
		if d.ExtractedText != nil && strings.TrimSpace(*d.ExtractedText) != "" && utf8.RuneCountInString(*d.ExtractedText) <= 32768 {
			extracted = *d.ExtractedText
		}
		validatedDrawings[ref] = validatedNativeDrawing{
			Entry:         d,
			Title:         title,
			WidthPx:       d.WidthPx,
			HeightPx:      d.HeightPx,
			ExtractedText: extracted,
			SchemaBytes:   schemaBytes,
			SVGBytes:      svgBytes,
			PNGBytes:      pngBytes,
			HasPNG:        hasPNG,
		}
	}
	return validatedDrawings, nil
}

type nativeExternalRefLookup struct {
	ReadableDocIDs map[string]bool
	KnownAPIs      map[string]bool
	KnownUsers     map[string]bool
}

func scanNativeExternalRefs(
	ctx context.Context,
	q rowQuerier,
	projectID, principal string,
	pkgDocIDs map[string]bool,
	bodies []map[string]any,
) (nativeExternalRefLookup, error) {
	out := nativeExternalRefLookup{
		ReadableDocIDs: make(map[string]bool),
		KnownAPIs:      make(map[string]bool),
		KnownUsers:     make(map[string]bool),
	}
	docSet := make(map[string]bool)
	apiSet := make(map[string]bool)
	userSet := make(map[string]bool)
	for _, body := range bodies {
		if body == nil {
			continue
		}
		refs := nativepkg.InspectReferences(body)
		for _, id := range refs.DocumentLinkDocIDs {
			if !pkgDocIDs[id] && idPattern.MatchString(id) {
				docSet[id] = true
			}
		}
		for _, id := range refs.DocumentRefDocIDs {
			if !pkgDocIDs[id] && idPattern.MatchString(id) {
				docSet[id] = true
			}
		}
		for _, id := range refs.APIDefinitionIDs {
			if idPattern.MatchString(id) {
				apiSet[id] = true
			}
		}
		for _, id := range refs.MentionUserIDs {
			if idPattern.MatchString(id) {
				userSet[id] = true
			}
		}
	}

	if len(docSet) > 0 {
		ids := sortedBoolSetKeys(docSet)
		rows, err := q.Query(ctx, selectDocument+` WHERE d.id = ANY($1::text[]) AND d.project_id=$3 AND d.deleted_at IS NULL`, ids, principal, projectID)
		if err != nil {
			return out, err
		}
		for rows.Next() {
			row, scanErr := scanDocument(rows)
			if scanErr != nil {
				rows.Close()
				return out, scanErr
			}
			if row.role() != "" {
				out.ReadableDocIDs[row.id] = true
			}
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return out, err
		}
		rows.Close()
	}

	if len(apiSet) > 0 {
		ids := sortedBoolSetKeys(apiSet)
		rows, err := q.Query(ctx, `SELECT id FROM api_definitions WHERE project_id=$1 AND id = ANY($2::text[]) AND deleted_at IS NULL`, projectID, ids)
		if err != nil {
			return out, err
		}
		for rows.Next() {
			var id string
			if scanErr := rows.Scan(&id); scanErr != nil {
				rows.Close()
				return out, scanErr
			}
			out.KnownAPIs[id] = true
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return out, err
		}
		rows.Close()
	}

	if len(userSet) > 0 {
		ids := sortedBoolSetKeys(userSet)
		rows, err := q.Query(ctx, `SELECT u.id
 FROM users u
 JOIN projects p ON p.id=$1
 JOIN organization_memberships om ON om.organization_id=p.organization_id AND om.user_id=u.id
 WHERE u.id = ANY($2::text[]) AND u.status='active' AND core_project_role($1, u.id) IS NOT NULL`, projectID, ids)
		if err != nil {
			return out, err
		}
		for rows.Next() {
			var id string
			if scanErr := rows.Scan(&id); scanErr != nil {
				rows.Close()
				return out, scanErr
			}
			out.KnownUsers[id] = true
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return out, err
		}
		rows.Close()
	}

	return out, nil
}

func sortedBoolSetKeys(m map[string]bool) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

func checkSpaceOwnerUserEligible(ctx context.Context, q rowQuerier, orgID, projectID string, userID *string) (bool, error) {
	if userID == nil || strings.TrimSpace(*userID) == "" || !idPattern.MatchString(*userID) {
		return false, nil
	}
	var ok bool
	err := q.QueryRow(ctx, `SELECT core_space_owner_user_eligible($1,$2,NULL,$3)`, orgID, projectID, *userID).Scan(&ok)
	return ok, err
}

func checkSpaceOwnerTeamEligible(ctx context.Context, q rowQuerier, orgID string, teamID *string) (bool, error) {
	if teamID == nil || strings.TrimSpace(*teamID) == "" || !idPattern.MatchString(*teamID) {
		return false, nil
	}
	var ok bool
	err := q.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM teams WHERE id=$1 AND organization_id=$2)`, *teamID, orgID).Scan(&ok)
	return ok, err
}

func checkDocumentOwnerEligible(ctx context.Context, q rowQuerier, projectID string, userID *string) (bool, error) {
	if userID == nil || strings.TrimSpace(*userID) == "" || !idPattern.MatchString(*userID) {
		return false, nil
	}
	var ok bool
	err := q.QueryRow(ctx, `SELECT EXISTS(
 SELECT 1 FROM project_memberships m
 JOIN projects p ON p.id=m.project_id
 JOIN organization_memberships o ON o.organization_id=p.organization_id AND o.user_id=m.user_id
 JOIN users u ON u.id=m.user_id
 WHERE m.project_id=$1 AND m.user_id=$2 AND u.status='active')`, projectID, *userID).Scan(&ok)
	return ok, err
}

func normalizeSpaceSlugBase(raw, fallbackTitle string) string {
	cand := strings.TrimSpace(raw)
	if cand == "" || len(cand) > maxContentSlug || !spaceSlugPattern.MatchString(cand) {
		cand = slugFromTitle(fallbackTitle, "space")
	}
	if len(cand) < 3 {
		if cand == "" {
			cand = "space"
		} else {
			cand = cand + "-space"
		}
	}
	return truncateSlug(cand, maxContentSlug)
}

func normalizeContentSlugBase(raw *string, fallbackTitle, fallback string) string {
	if raw != nil {
		trimmed := strings.TrimSpace(*raw)
		if trimmed != "" && len(trimmed) <= maxContentSlug && contentSlugPattern.MatchString(trimmed) {
			return trimmed
		}
	}
	return slugFromTitle(fallbackTitle, fallback)
}

func sanitizeNativeFolderLabels(labels map[string]string) map[string]string {
	if len(labels) == 0 {
		return nil
	}
	out := make(map[string]string, len(labels))
	for k, v := range labels {
		normKey := normalizeLocale(strings.TrimSpace(k))
		trimmedVal := strings.TrimSpace(v)
		if normKey == "" || !localePattern.MatchString(normKey) || trimmedVal == "" || utf8.RuneCountInString(trimmedVal) > maxSpaceFolderName {
			continue
		}
		out[normKey] = trimmedVal
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func nativePackageMaxDepth(arch *nativepkg.Archive) int {
	if arch == nil {
		return 0
	}
	if arch.Manifest.Kind == nativepkg.KindDocument || arch.Space == nil {
		return 1
	}
	if len(arch.Space.Nodes) == 0 {
		return 0
	}
	depths := make(map[string]int, len(arch.Space.Nodes))
	maxD := 0
	for _, n := range arch.Space.Nodes {
		d := 1
		if n.ParentOriginalID != nil && *n.ParentOriginalID != "" {
			if pd, ok := depths[*n.ParentOriginalID]; ok {
				d = pd + 1
			}
		}
		depths[n.OriginalID] = d
		if d > maxD {
			maxD = d
		}
	}
	return maxD
}

type nativePreviewAnalysis struct {
	Resources         coreapi.NativePackageResourceSummary
	MissingSnippets   []coreapi.NativePackageMissingSnippet
	RequiresReviewer  bool
	SlugAdjustments   []coreapi.NativePackageSlugAdjustment
	SpaceSummary      nullable.Nullable[coreapi.NativePackageSpaceSummary]
	Warnings          []coreapi.ImportWarning
	VariantPreviews   []coreapi.DocumentNativeImportVariantPreview
	PrimaryTitle      string
	PrimaryBody       coreapi.EditorialKDoc
	MaxTreeDepth      int
	HasFolders        bool
	HasTopLevelFolder bool
	SourceSHA256      string
	ByteSize          int
}

func analyzeNativePackagePreview(
	ctx context.Context,
	q rowQuerier,
	orgID, projectID, spaceID, documentID, targetLocale, principal, projectRole string,
	arch *nativepkg.Archive,
	mode nativePreviewMode,
	sourceSHA string,
	byteSize int,
) (nativePreviewAnalysis, *projectResponse, error) {
	var out nativePreviewAnalysis
	out.SourceSHA256 = sourceSHA
	out.ByteSize = byteSize
	out.SpaceSummary = nullable.NewNullNullable[coreapi.NativePackageSpaceSummary]()
	out.SlugAdjustments = []coreapi.NativePackageSlugAdjustment{}
	out.Warnings = []coreapi.ImportWarning{}

	assetDedup, err := findNativeAssetDedups(ctx, q, projectID, arch.Assets)
	if err != nil {
		return out, nil, err
	}
	drawingDedup, err := findNativeDrawingDedups(ctx, q, projectID, arch.Drawings)
	if err != nil {
		return out, nil, err
	}
	if _, valErr := validateNativePackageAssetsAndDrawings(arch, mode == nativePreviewNewSpace, drawingDedup.DrawingMap); valErr != nil {
		return out, invalid("/file"), nil
	}
	snippetDedup, err := resolveNativeSnippets(ctx, q, projectID, arch.Snippets)
	if err != nil {
		return out, nil, err
	}

	out.Resources = coreapi.NativePackageResourceSummary{
		AssetsReused:    assetDedup.Reused,
		AssetsCreated:   assetDedup.Created,
		DrawingsReused:  drawingDedup.Reused,
		DrawingsCreated: drawingDedup.Created,
		SnippetsReused:  snippetDedup.Reused,
		SnippetsCreated: snippetDedup.Created,
	}
	out.MissingSnippets = toMissingSnippetsAPI(snippetDedup.Missing)
	out.RequiresReviewer = len(out.MissingSnippets) > 0 && !canApproveSnippets(projectRole)

	for _, a := range arch.Assets {
		if existingID, hit := assetDedup.ExistingBySHA[a.SHA256]; hit {
			appendNativeWarning(&out.Warnings, coreapi.ImportWarningImageDeduplicated,
				fmt.Sprintf("asset %q matches existing Asset %s and will be reused", a.Name, existingID), a.Name)
		}
	}

	pkgDocIDs := make(map[string]bool, len(arch.Documents))
	docIDMap := make(map[string]string, len(arch.Documents))
	bodies := make([]map[string]any, 0, len(arch.Documents)+len(arch.Snippets))
	for _, doc := range arch.Documents {
		pkgDocIDs[doc.Document.OriginalID] = true
		if mode != nativePreviewDocumentApply {
			docIDMap[doc.Document.OriginalID] = doc.Document.OriginalID
		} else if documentID != "" {
			docIDMap[doc.Document.OriginalID] = documentID
		}
		for _, v := range doc.Variants {
			bodies = append(bodies, v.Body)
		}
	}
	for _, sn := range arch.Snippets {
		for _, sv := range sn.Variants {
			bodies = append(bodies, sv.Body)
		}
	}

	extRefs, err := scanNativeExternalRefs(ctx, q, projectID, principal, pkgDocIDs, bodies)
	if err != nil {
		return out, nil, err
	}

	// Build preview asset/drawing/snippet remap tables (preserving original IDs for new resources).
	previewAssetMap := make(map[string]string, len(arch.Assets))
	for _, a := range arch.Assets {
		if mapped, ok := assetDedup.AssetIDMap[a.OriginalID]; ok && mapped != "" {
			previewAssetMap[a.OriginalID] = mapped
		} else {
			previewAssetMap[a.OriginalID] = a.OriginalID
		}
	}
	previewDrawingMap := make(map[nativepkg.DrawingRef]nativepkg.DrawingRef, len(arch.Drawings))
	for _, d := range arch.Drawings {
		orig := nativepkg.DrawingRef{DrawingID: d.OriginalID, Version: d.Version}
		if mapped, ok := drawingDedup.DrawingMap[orig]; ok {
			previewDrawingMap[orig] = mapped
		} else {
			previewDrawingMap[orig] = nativepkg.DrawingRef{DrawingID: d.OriginalID, Version: 1}
		}
	}
	previewSnippetMap := make(map[nativepkg.SnippetRef]nativepkg.SnippetRef, len(arch.Snippets))
	for _, s := range arch.Snippets {
		orig := nativepkg.SnippetRef{SnippetID: s.OriginalID, Revision: s.Revision}
		if mapped, ok := snippetDedup.SnippetMap[orig]; ok {
			previewSnippetMap[orig] = mapped
		} else {
			previewSnippetMap[orig] = nativepkg.SnippetRef{SnippetID: s.OriginalID, Revision: 1}
		}
	}

	// Check external references across documents (and snippet bodies) to gather deduplicated warnings and variant previews.
	seenWarnKey := make(map[string]bool)
	recordRemapWarnings := func(docPath string, rw []nativepkg.RemapWarning) {
		for _, w := range rw {
			key := string(w.Code) + "|" + w.Message
			if seenWarnKey[key] {
				continue
			}
			seenWarnKey[key] = true
			appendNativeWarning(&out.Warnings, source.ToCoreAPIImportWarningCode(w.Code), w.Message, docPath)
		}
	}

	var existingDocLocales map[string]bool
	if mode == nativePreviewDocumentApply && documentID != "" {
		existingDocLocales = make(map[string]bool)
		rows, lErr := q.Query(ctx, `SELECT locale FROM document_variants WHERE document_id=$1 AND deleted_at IS NULL`, documentID)
		if lErr != nil {
			return out, nil, lErr
		}
		for rows.Next() {
			var loc string
			if scanErr := rows.Scan(&loc); scanErr != nil {
				rows.Close()
				return out, nil, scanErr
			}
			existingDocLocales[strings.ToLower(normalizeLocale(loc))] = true
		}
		if lErr := rows.Err(); lErr != nil {
			rows.Close()
			return out, nil, lErr
		}
		rows.Close()
	}

	remapOpts := nativepkg.RemapOptions{
		DocumentIDMap:          docIDMap,
		AssetIDMap:             previewAssetMap,
		DrawingMap:             previewDrawingMap,
		SnippetMap:             previewSnippetMap,
		ExpandSnippets:         false,
		ReadableExternalDocIDs: extRefs.ReadableDocIDs,
		KnownAPIDefinitionIDs:  extRefs.KnownAPIs,
		KnownUserIDs:           extRefs.KnownUsers,
	}

	// Check missing snippet bodies for external ref warnings as well.
	missingSet := make(map[nativepkg.SnippetRef]bool, len(snippetDedup.Missing))
	for _, ms := range snippetDedup.Missing {
		missingSet[nativepkg.SnippetRef{SnippetID: ms.OriginalID, Revision: ms.Revision}] = true
	}
	for _, sn := range arch.Snippets {
		ref := nativepkg.SnippetRef{SnippetID: sn.OriginalID, Revision: sn.Revision}
		if !missingSet[ref] {
			continue
		}
		for _, sv := range sn.Variants {
			_, remapRes, rErr := nativepkg.RemapKDocBody(sv.Body, remapOpts)
			if rErr != nil {
				return out, invalid("/file"), nil
			}
			recordRemapWarnings("resources/snippets.json", remapRes.Warnings)
		}
	}

	for docIdx, doc := range arch.Documents {
		docPath := "documents/" + doc.Document.OriginalID
		docKind := doc.Document.EffectiveKind()
		if mode != nativePreviewDocumentApply && doc.Document.OwnerUserID != nil && *doc.Document.OwnerUserID != "" {
			eligible, oErr := checkDocumentOwnerEligible(ctx, q, projectID, doc.Document.OwnerUserID)
			if oErr != nil {
				return out, nil, oErr
			}
			if !eligible {
				appendNativeWarning(&out.Warnings, coreapi.ImportWarningUnresolvedOwnerCleared,
					fmt.Sprintf("document %s owner %q is not an active member of target project and will be cleared", doc.Document.OriginalID, *doc.Document.OwnerUserID),
					docPath)
			}
		}
		if docKind != nativepkg.DocumentKindKDoc {
			continue
		}

		for varIdx, v := range doc.Variants {
			remappedBody, remapRes, rErr := nativepkg.RemapKDocBody(v.Body, remapOpts)
			if rErr != nil {
				return out, invalid("/file"), nil
			}
			recordRemapWarnings(docPath+"/variants/"+v.Locale+".json", remapRes.Warnings)

			if mode == nativePreviewDocumentApply && docIdx == 0 {
				kdocVal, kErr := source.ToCoreAPIKDoc(remappedBody)
				if kErr != nil {
					return out, invalid("/file"), nil
				}
				normLoc := normalizeLocale(v.Locale)
				exists := existingDocLocales[strings.ToLower(normLoc)]
				title := normalizeNativeTitle(v.Title)
				audience := v.Audience
				if !audienceAllowed(audience) {
					audience = "Customer"
				}
				out.VariantPreviews = append(out.VariantPreviews, coreapi.DocumentNativeImportVariantPreview{
					Locale:         coreapi.Locale(normLoc),
					Title:          title,
					Audience:       coreapi.Audience(audience),
					Body:           kdocVal,
					ExistsInTarget: exists,
				})
				if varIdx == 0 || strings.EqualFold(normLoc, normalizeLocale(targetLocale)) {
					out.PrimaryTitle = title
					out.PrimaryBody = kdocVal
				}
			}
		}
	}

	// Owner validation for Space metadata (new_space mode).
	if mode == nativePreviewNewSpace && arch.Space != nil {
		sp := arch.Space.Space
		if sp.OwnerUserID != nil && *sp.OwnerUserID != "" {
			ok, oErr := checkSpaceOwnerUserEligible(ctx, q, orgID, projectID, sp.OwnerUserID)
			if oErr != nil {
				return out, nil, oErr
			}
			if !ok {
				appendNativeWarning(&out.Warnings, coreapi.ImportWarningUnresolvedOwnerCleared,
					fmt.Sprintf("space owner user %q is not eligible in target project and will be cleared", *sp.OwnerUserID),
					"space.json")
			}
		}
		if sp.OwnerTeamID != nil && *sp.OwnerTeamID != "" {
			ok, tErr := checkSpaceOwnerTeamEligible(ctx, q, orgID, sp.OwnerTeamID)
			if tErr != nil {
				return out, nil, tErr
			}
			if !ok {
				appendNativeWarning(&out.Warnings, coreapi.ImportWarningUnresolvedOwnerCleared,
					fmt.Sprintf("space owner team %q does not exist in target organization and will be cleared", *sp.OwnerTeamID),
					"space.json")
			}
		}
	}

	// Slug disambiguation preview.
	reg := nativepkg.NewSlugRegistry()
	switch mode {
	case nativePreviewNewSpace:
		rows, sErr := q.Query(ctx, `SELECT slug FROM spaces WHERE project_id=$1`, projectID)
		if sErr != nil {
			return out, nil, sErr
		}
		for rows.Next() {
			var slug string
			if scanErr := rows.Scan(&slug); scanErr != nil {
				rows.Close()
				return out, nil, scanErr
			}
			reg.Seed("space", slug)
		}
		if sErr := rows.Err(); sErr != nil {
			rows.Close()
			return out, nil, sErr
		}
		rows.Close()

		sp := arch.Space.Space
		reqSlug := normalizeSpaceSlugBase(sp.Slug, sp.Name)
		resSlug, disambig := reg.Reserve("space", reqSlug)
		if disambig {
			out.SlugAdjustments = append(out.SlugAdjustments, coreapi.NativePackageSlugAdjustment{
				Kind:         coreapi.NativePackageSlugAdjustmentKindSpace,
				OriginalSlug: coreapi.ContentSlug(reqSlug),
				ResolvedSlug: coreapi.ContentSlug(resSlug),
			})
			appendNativeWarning(&out.Warnings, coreapi.ImportWarningSlugDisambiguated,
				fmt.Sprintf("space slug %q conflicts in target project and will be adjusted to %q", reqSlug, resSlug),
				"space.json")
		}
		spName := normalizeNativeSpaceName(sp.Name)
		spAud := sp.DefaultAudience
		if !audienceAllowed(spAud) {
			spAud = "Customer"
		}
		var defLoc nullable.Nullable[coreapi.Locale]
		if sp.DefaultLocale != nil && strings.TrimSpace(*sp.DefaultLocale) != "" {
			defLoc = nullable.NewNullableWithValue(coreapi.Locale(normalizeLocale(*sp.DefaultLocale)))
		} else {
			defLoc = nullable.NewNullNullable[coreapi.Locale]()
		}
		out.SpaceSummary = nullable.NewNullableWithValue(coreapi.NativePackageSpaceSummary{
			Name:            coreapi.Name(spName),
			RequestedSlug:   coreapi.ContentSlug(reqSlug),
			ResolvedSlug:    coreapi.ContentSlug(resSlug),
			DefaultAudience: coreapi.Audience(spAud),
			DefaultLocale:   defLoc,
		})

		previewTreeSlugs(arch, reg, &out.SlugAdjustments, &out.Warnings)

	case nativePreviewExistingSpace:
		if spaceID != "" {
			rows, sErr := q.Query(ctx, `SELECT 'document', slug FROM documents WHERE space_id=$1 AND deleted_at IS NULL AND slug IS NOT NULL
 UNION ALL SELECT 'folder', slug FROM space_nodes WHERE space_id=$1 AND kind='folder' AND slug IS NOT NULL`, spaceID)
			if sErr != nil {
				return out, nil, sErr
			}
			for rows.Next() {
				var kind, slug string
				if scanErr := rows.Scan(&kind, &slug); scanErr != nil {
					rows.Close()
					return out, nil, scanErr
				}
				reg.Seed(kind, slug)
			}
			if sErr := rows.Err(); sErr != nil {
				rows.Close()
				return out, nil, sErr
			}
			rows.Close()
		}
		previewTreeSlugs(arch, reg, &out.SlugAdjustments, &out.Warnings)
	}

	out.MaxTreeDepth = nativePackageMaxDepth(arch)
	out.HasTopLevelFolder = hasTopLevelNativeFolder(arch)
	if arch.Space != nil {
		for _, n := range arch.Space.Nodes {
			if n.Kind == nativepkg.NodeKindFolder {
				out.HasFolders = true
				break
			}
		}
	}

	return out, nil, nil
}

func normalizeNativeTitle(raw string) string {
	t := strings.TrimSpace(raw)
	if t == "" {
		t = "Untitled"
	}
	if utf8.RuneCountInString(t) > 200 {
		t = strings.TrimSpace(string([]rune(t)[:200]))
		if t == "" {
			t = "Untitled"
		}
	}
	return t
}

func normalizeNativeSpaceName(raw string) string {
	t := strings.TrimSpace(raw)
	if t == "" {
		t = "Imported Space"
	}
	if utf8.RuneCountInString(t) > 200 {
		t = strings.TrimSpace(string([]rune(t)[:200]))
		if t == "" {
			t = "Imported Space"
		}
	}
	return t
}

func previewTreeSlugs(
	arch *nativepkg.Archive,
	reg *nativepkg.SlugRegistry,
	adjustments *[]coreapi.NativePackageSlugAdjustment,
	warnings *[]coreapi.ImportWarning,
) {
	if arch.Manifest.Kind == nativepkg.KindDocument || arch.Space == nil {
		for _, doc := range arch.Documents {
			title := doc.Document.OriginalID
			if len(doc.Variants) > 0 && strings.TrimSpace(doc.Variants[0].Title) != "" {
				title = doc.Variants[0].Title
			}
			reqSlug := normalizeContentSlugBase(doc.Document.Slug, title, "page")
			resSlug, disambig := reg.Reserve("document", reqSlug)
			if disambig {
				*adjustments = append(*adjustments, coreapi.NativePackageSlugAdjustment{
					Kind:         coreapi.NativePackageSlugAdjustmentKindDocument,
					OriginalSlug: coreapi.ContentSlug(reqSlug),
					ResolvedSlug: coreapi.ContentSlug(resSlug),
				})
				appendNativeWarning(warnings, coreapi.ImportWarningSlugDisambiguated,
					fmt.Sprintf("document slug %q conflicts and will be adjusted to %q", reqSlug, resSlug),
					"documents/"+doc.Document.OriginalID+"/document.json")
			}
		}
		return
	}

	for _, n := range arch.Space.Nodes {
		switch n.Kind {
		case nativepkg.NodeKindFolder:
			name := "folder"
			if n.Name != nil && strings.TrimSpace(*n.Name) != "" {
				name = *n.Name
			}
			reqSlug := normalizeContentSlugBase(n.Slug, name, "folder")
			resSlug, disambig := reg.Reserve("folder", reqSlug)
			if disambig {
				*adjustments = append(*adjustments, coreapi.NativePackageSlugAdjustment{
					Kind:         coreapi.NativePackageSlugAdjustmentKindFolder,
					OriginalSlug: coreapi.ContentSlug(reqSlug),
					ResolvedSlug: coreapi.ContentSlug(resSlug),
				})
				appendNativeWarning(warnings, coreapi.ImportWarningSlugDisambiguated,
					fmt.Sprintf("folder slug %q conflicts and will be adjusted to %q", reqSlug, resSlug),
					"space.json")
			}
		case nativepkg.NodeKindDocument:
			if n.DocumentID == nil {
				continue
			}
			bundle, ok := arch.DocumentByID(*n.DocumentID)
			if !ok {
				continue
			}
			title := bundle.Document.OriginalID
			switch bundle.Document.EffectiveKind() {
			case nativepkg.DocumentKindFile:
				if fe, ok := arch.FileForDocument(bundle.Document.OriginalID); ok && strings.TrimSpace(fe.Title) != "" {
					title = fe.Title
				}
			case nativepkg.DocumentKindBoard:
				if be, ok := arch.BoardForDocument(bundle.Document.OriginalID); ok && strings.TrimSpace(be.Title) != "" {
					title = be.Title
				}
			default:
				if len(bundle.Variants) > 0 && strings.TrimSpace(bundle.Variants[0].Title) != "" {
					title = bundle.Variants[0].Title
				}
			}
			reqSlug := normalizeContentSlugBase(bundle.Document.Slug, title, "page")
			resSlug, disambig := reg.Reserve("document", reqSlug)
			if disambig {
				*adjustments = append(*adjustments, coreapi.NativePackageSlugAdjustment{
					Kind:         coreapi.NativePackageSlugAdjustmentKindDocument,
					OriginalSlug: coreapi.ContentSlug(reqSlug),
					ResolvedSlug: coreapi.ContentSlug(resSlug),
				})
				appendNativeWarning(warnings, coreapi.ImportWarningSlugDisambiguated,
					fmt.Sprintf("document slug %q conflicts and will be adjusted to %q", reqSlug, resSlug),
					"documents/"+bundle.Document.OriginalID+"/document.json")
			}
		}
	}
}

func buildNativePreviewResponse(arch *nativepkg.Archive, analysis nativePreviewAnalysis, jobID string, expiresAt time.Time) coreapi.NativePackageImportPreview {
	locales := make([]coreapi.Locale, 0, len(arch.Manifest.Locales))
	for _, l := range arch.Manifest.Locales {
		locales = append(locales, coreapi.Locale(l))
	}
	missing := analysis.MissingSnippets
	if missing == nil {
		missing = []coreapi.NativePackageMissingSnippet{}
	}
	adjustments := analysis.SlugAdjustments
	if adjustments == nil {
		adjustments = []coreapi.NativePackageSlugAdjustment{}
	}
	fileCount := arch.Manifest.Stats.FileCount
	boardCount := arch.Manifest.Stats.BoardCount
	return coreapi.NativePackageImportPreview{
		Mode:                        coreapi.NativePackageImportPreviewModeNativePackage,
		State:                       coreapi.ImportArchiveStateReady,
		Format:                      coreapi.NativePackageImportPreviewFormatNativePackage,
		Kind:                        coreapi.NativePackageImportPreviewKind(arch.Manifest.Kind),
		Scope:                       coreapi.NativePackageImportPreviewScope(arch.Manifest.Scope),
		ContentMode:                 coreapi.NativePackageImportPreviewContentMode(arch.Manifest.ContentMode),
		Locales:                     locales,
		SpaceSummary:                analysis.SpaceSummary,
		DocumentCount:               arch.Manifest.Stats.DocumentCount,
		VariantCount:                arch.Manifest.Stats.VariantCount,
		FolderCount:                 arch.Manifest.Stats.FolderCount,
		FileCount:                   &fileCount,
		BoardCount:                  &boardCount,
		Resources:                   analysis.Resources,
		MissingSnippets:             missing,
		RequiresReviewerForSnippets: analysis.RequiresReviewer,
		SlugAdjustments:             adjustments,
		Warnings:                    ImportWarningsOrEmpty(analysis.Warnings),
		BlockingErrors:              []coreapi.ImportBlockingError{},
		SourceSha256:                coreapi.Sha256(analysis.SourceSHA256),
		ByteSize:                    analysis.ByteSize,
		PreviewJobId:                nullable.NewNullableWithValue(coreapi.Id(jobID)),
		ExpiresAt:                   nullable.NewNullableWithValue(expiresAt.UTC()),
	}
}

var _ = slices.Contains[[]string, string]
