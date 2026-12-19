package core

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/transfer"
)

var (
	ErrImportScopeGone     = errors.New("import target Space or Project is gone")
	ErrImportArchived      = errors.New("import target Space is archived")
	ErrImportParentInvalid = errors.New("import parent node is invalid")
	ErrImportBodyInvalid   = errors.New("import document body is invalid")
)

type ImportDocInput struct {
	PlaceholderDocID string
	EntryPath        string
	Body             map[string]any
}

type ImportTreeNodeInput struct {
	Kind             coreapi.SpaceNodeKind
	Title            string
	PlaceholderDocID string
	Children         []ImportTreeNodeInput
}

type SpaceImportCommitInput struct {
	ProjectID            string
	SpaceID              string
	ActorID              string
	Locale               string
	Audience             string
	ParentNodeID         string
	AssetFolderID        string
	ImportExternalImages bool
	ArchiveWarnings      []coreapi.ImportWarning
	ImageRefs            []coreapi.ImportImageRef
	ImageBytes           map[string][]byte
	Drawings             []ImportDrawingSpec
	Tree                 []ImportTreeNodeInput
	OrderedDocs          []ImportDocInput
	ImageLoader          func(placeholderAssetID string) ([]byte, error)
	VerifyFence          func(ctx context.Context, tx pgx.Tx) error
	OnPrepareProgress    func(done, total int)
	OnProgress           func(ctx context.Context, documentsCreated int) error
	OnCommitTx           func(ctx context.Context, tx pgx.Tx, res SpaceImportCommitResult) error
}

type SpaceImportCommitResult struct {
	DocumentsCreated int
	FoldersCreated   int
	AssetsUploaded   int
	AssetsReused     int
	Warnings         []coreapi.ImportWarning
}

// CommitSpaceImportTree runs off-transaction image/drawing staging followed by a
// single transaction that acquires Organization -> Project -> Space locks,
// validates fencing/audit config, resolves assets/drawings, writes tree nodes
// and documents, and invokes OnCommitTx before committing.
func CommitSpaceImportTree(ctx context.Context, pool *pgxpool.Pool, store ObjectStore, in SpaceImportCommitInput) (SpaceImportCommitResult, error) {
	result := SpaceImportCommitResult{
		Warnings: ImportWarningsOrEmpty(in.ArchiveWarnings),
	}
	pipeline := newImportImagePipeline(ctx, nil, store, nil)
	if in.ImageLoader != nil {
		pipeline.setImageLoader(in.ImageLoader)
	}
	pipeline.onPrepareProgress = in.OnPrepareProgress
	pipeline.prepareWorkerObjects(ctx, pool, in.ProjectID, in.ImageRefs, in.ImageBytes, in.ImportExternalImages, in.Drawings)
	committed := false
	defer func() {
		if !committed {
			pipeline.rollback()
		}
	}()

	tx, err := pool.Begin(ctx)
	if err != nil {
		return result, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	// Lock Organization -> Project -> Space in canonical order so concurrent
	// archive operations and sibling/slug allocation serialize cleanly.
	var orgGen int64
	if err := tx.QueryRow(ctx, `SELECT o.permission_generation FROM projects p
 JOIN organizations o ON o.id=p.organization_id WHERE p.id=$1 FOR SHARE OF o`, in.ProjectID).Scan(&orgGen); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return result, ErrImportScopeGone
		}
		return result, err
	}
	var projLifecycle, spaceLifecycle string
	if err := tx.QueryRow(ctx, `SELECT lifecycle FROM projects WHERE id=$1 FOR SHARE`, in.ProjectID).Scan(&projLifecycle); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return result, ErrImportScopeGone
		}
		return result, err
	}
	if err := tx.QueryRow(ctx, `SELECT lifecycle FROM spaces WHERE id=$1 AND project_id=$2 FOR UPDATE`, in.SpaceID, in.ProjectID).Scan(&spaceLifecycle); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return result, ErrImportScopeGone
		}
		return result, err
	}
	if projLifecycle == "archived" || spaceLifecycle == "archived" {
		return result, ErrImportArchived
	}

	if in.VerifyFence != nil {
		if err := in.VerifyFence(ctx, tx); err != nil {
			return result, err
		}
	}

	if strings.TrimSpace(in.ActorID) != "" {
		if _, err := tx.Exec(ctx, `SELECT set_config('docfabric.actor_id',$1,true),
 set_config('docfabric.operation','document-create',true),
 set_config('docfabric.mutation_id',$2,true)`,
			in.ActorID, randomSecretToken()); err != nil {
			return result, err
		}
	}

	folder, reject, err := resolveImportAssetFolder(ctx, tx, in.ProjectID, in.AssetFolderID)
	if reject != nil {
		return result, ErrImportScopeGone
	}
	if err != nil {
		return result, err
	}
	pipeline.bindTx(ctx, tx)
	images, err := pipeline.resolve(in.ProjectID, folder, in.ImageRefs, in.ImageBytes, in.ImportExternalImages)
	if err != nil {
		return result, err
	}
	drawingsOut, err := pipeline.resolveDrawings(in.ProjectID, in.ActorID, in.Drawings)
	if err != nil {
		return result, err
	}
	result.AssetsUploaded = images.Uploaded
	result.AssetsReused = images.Reused
	result.Warnings = mergeImportWarnings(in.ArchiveWarnings, images.Warnings, drawingsOut.Warnings)

	var parentNode *string
	if in.ParentNodeID != "" {
		if !idPattern.MatchString(in.ParentNodeID) {
			return result, ErrImportParentInvalid
		}
		parentNode = &in.ParentNodeID
	}

	docIDs := make(map[string]string, len(in.OrderedDocs))
	bodyByDoc := make(map[string]map[string]any, len(in.OrderedDocs))
	if err := allocateImportDocIDs(in.OrderedDocs, in.ImageRefs, images.AssetIDs, drawingsOut.DrawingIDs, docIDs, bodyByDoc); err != nil {
		return result, err
	}
	usedSlugs, err := loadImportSpaceSlugs(ctx, tx, in.SpaceID)
	if err != nil {
		return result, err
	}
	siblings, err := countImportSpaceSiblings(ctx, tx, in.SpaceID, parentNode)
	if err != nil {
		return result, err
	}

	builder := &importCommitTreeBuilder{
		ctx:       ctx,
		tx:        tx,
		spaceID:   in.SpaceID,
		projectID: in.ProjectID,
		locale:    in.Locale,
		audience:  in.Audience,
		usedSlugs: usedSlugs,
		docIDs:    docIDs,
		bodyByDoc: bodyByDoc,
		progress:  in.OnProgress,
	}
	if _, err := builder.buildNodes(in.Tree, parentNode, siblings, &result); err != nil {
		return result, err
	}

	if in.OnCommitTx != nil {
		if err := in.OnCommitTx(ctx, tx, result); err != nil {
			return result, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return result, err
	}
	committed = true
	return result, nil
}

func allocateImportDocIDs(
	orderedDocs []ImportDocInput,
	imageRefs []coreapi.ImportImageRef,
	assetIDs map[string]string,
	drawingIDs map[string]string,
	docIDs map[string]string,
	bodyByDoc map[string]map[string]any,
) error {
	for _, target := range orderedDocs {
		docIDs[target.PlaceholderDocID] = newEntityID("d")
	}
	for _, target := range orderedDocs {
		body, err := replaceImportImagePlaceholders(target.Body, assetIDs, imageRefs)
		if err != nil {
			return fmt.Errorf("%w: %s (%v)", ErrImportBodyInvalid, target.EntryPath, err)
		}
		body, err = replaceImportDrawingPlaceholders(body, drawingIDs)
		if err != nil {
			return fmt.Errorf("%w: %s (%v)", ErrImportBodyInvalid, target.EntryPath, err)
		}
		rewriteDocumentLinkPlaceholders(body, docIDs)
		if err := transfer.ValidateKDocBody(body); err != nil {
			return fmt.Errorf("%w: %s", ErrImportBodyInvalid, target.EntryPath)
		}
		bodyByDoc[target.PlaceholderDocID] = body
	}
	return nil
}

type importCommitTreeBuilder struct {
	ctx       context.Context
	tx        pgx.Tx
	spaceID   string
	projectID string
	locale    string
	audience  string
	usedSlugs map[string]bool
	docIDs    map[string]string
	bodyByDoc map[string]map[string]any
	progress  func(ctx context.Context, documentsCreated int) error
}

func (b *importCommitTreeBuilder) buildNodes(nodes []ImportTreeNodeInput, parent *string, startPosition int, out *SpaceImportCommitResult) (int, error) {
	position := startPosition
	for _, node := range nodes {
		position++
		var nodeID string
		switch node.Kind {
		case coreapi.SpaceNodeKindFolder:
			id, err := b.createFolder(node.Title, parent, position)
			if err != nil {
				return position, err
			}
			nodeID = id
			out.FoldersCreated++
			if _, err := b.buildNodes(node.Children, &nodeID, 0, out); err != nil {
				return position, err
			}
		case coreapi.SpaceNodeKindDocument:
			docID := b.docIDs[node.PlaceholderDocID]
			body := b.bodyByDoc[node.PlaceholderDocID]
			if docID == "" || body == nil {
				return position, ErrImportBodyInvalid
			}
			docNodeID, err := b.createDocument(node.Title, docID, body, parent, position)
			if err != nil {
				return position, err
			}
			out.DocumentsCreated++
			if b.progress != nil {
				if err := b.progress(b.ctx, out.DocumentsCreated); err != nil {
					return position, err
				}
			}
			nodeID = docNodeID
			if _, err := b.buildNodes(node.Children, &nodeID, 0, out); err != nil {
				return position, err
			}
		default:
			return position, ErrImportBodyInvalid
		}
	}
	return position, nil
}

func (b *importCommitTreeBuilder) createFolder(title string, parent *string, position int) (string, error) {
	id := newEntityID("f")
	slug := b.allocateSlug(title, "folder")
	if _, err := b.tx.Exec(b.ctx, `INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,slug,metadata_version)
 VALUES($1,$2,'folder',$3,$4,$5,$6,$7)`,
		id, b.spaceID, parent, position, title, slug, randomSecretToken()); err != nil {
		return "", err
	}
	return id, nil
}

func (b *importCommitTreeBuilder) createDocument(title, documentID string, body map[string]any, parent *string, position int) (string, error) {
	slug := b.allocateSlug(title, "page")
	bodyRaw, err := json.Marshal(body)
	if err != nil {
		return "", err
	}
	batch := &pgx.Batch{}
	batch.Queue(`INSERT INTO documents(id,project_id,space_id,metadata_version,slug)
 VALUES($1,$2,$3,$4,$5)`, documentID, b.projectID, b.spaceID, randomSecretToken(), slug)
	batch.Queue(`INSERT INTO document_variants(document_id,locale) VALUES($1,$2)`, documentID, b.locale)
	batch.Queue(`INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
 VALUES($1,$2,$3,$4,$5,$6)`, documentID, b.locale, randomSecretToken(), title, b.audience, bodyRaw)
	batch.Queue(`INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version)
 VALUES($1,$2,'document',$3,$4,$1,$5)`, documentID, b.spaceID, parent, position, randomSecretToken())
	if err := b.tx.SendBatch(b.ctx, batch).Close(); err != nil {
		return "", err
	}
	return documentID, nil
}

func (b *importCommitTreeBuilder) allocateSlug(title, fallback string) string {
	base := slugFromTitle(title, fallback)
	candidate := base
	for suffix := 2; b.usedSlugs[candidate]; suffix++ {
		tail := fmt.Sprintf("-%d", suffix)
		trimmed := base
		if len(trimmed)+len(tail) > 64 {
			trimmed = strings.TrimRight(trimmed[:64-len(tail)], "-")
		}
		candidate = trimmed + tail
	}
	b.usedSlugs[candidate] = true
	return candidate
}

func loadImportSpaceSlugs(ctx context.Context, tx pgx.Tx, spaceID string) (map[string]bool, error) {
	used := map[string]bool{}
	rows, err := tx.Query(ctx, `SELECT slug FROM documents WHERE space_id=$1 AND slug IS NOT NULL
 UNION ALL SELECT slug FROM space_nodes WHERE space_id=$1 AND slug IS NOT NULL`, spaceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var slug string
		if err := rows.Scan(&slug); err != nil {
			return nil, err
		}
		used[slug] = true
	}
	return used, rows.Err()
}

func countImportSpaceSiblings(ctx context.Context, tx pgx.Tx, spaceID string, parent *string) (int, error) {
	var count int
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM space_nodes
 WHERE space_id=$1 AND parent_node_id IS NOT DISTINCT FROM $2`, spaceID, parent).Scan(&count); err != nil {
		return 0, err
	}
	if parent != nil {
		var kind string
		if err := tx.QueryRow(ctx, "SELECT kind FROM space_nodes WHERE space_id=$1 AND id=$2", spaceID, *parent).Scan(&kind); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return 0, ErrImportParentInvalid
			}
			return 0, err
		}
		if kind != "folder" {
			return 0, ErrImportParentInvalid
		}
	}
	return count, nil
}

type FinalizePublicationBuildInput struct {
	BuildID          string
	PublicationID    string
	SiteID           string
	ActorID          string
	FailureCode      string
	ArtifactKey      string
	ArtifactSHA      string
	ArtifactSize     int64
	Manifest         []byte
	Theme            []byte
	OnFailedTx       func(ctx context.Context, tx pgx.Tx, code string)
	OnBeforeCommitTx func(ctx context.Context, tx pgx.Tx, succeeded bool, code string) error
}

// FinalizePublicationBuild persists a build's terminal artifact, state, and
// auto-activation decision in one transaction, running storage verification off
// any DB transaction and retrying once if the active head changed concurrently.
func FinalizePublicationBuild(
	ctx context.Context,
	pool *pgxpool.Pool,
	txStarter interface {
		Begin(context.Context) (pgx.Tx, error)
	},
	store ObjectStore,
	in FinalizePublicationBuildInput,
) error {
	if txStarter == nil {
		return errors.New("finalize publication build: nil tx starter")
	}
	for attempt := 0; attempt < 2; attempt++ {
		finishCode := in.FailureCode
		var verified, verifyFailed map[string]bool
		if finishCode == "" {
			var candidate *pendingBuildArtifact
			if in.ArtifactKey != "" && in.ArtifactSize > 0 {
				candidate = &pendingBuildArtifact{
					ObjectKey: in.ArtifactKey,
					SHA256:    in.ArtifactSHA,
					ByteSize:  in.ArtifactSize,
					Manifest:  in.Manifest,
					Theme:     in.Theme,
				}
			}
			var prepErr error
			verified, verifyFailed, prepErr = prepareAutoActivationVerification(ctx, pool, store, in.ActorID, in.SiteID, in.BuildID, candidate)
			if prepErr != nil {
				return prepErr
			}
		}
		retry, err := finalizePublicationBuildAttempt(ctx, txStarter, store, in, finishCode, verified, verifyFailed, attempt == 0)
		if retry {
			continue
		}
		if err != nil {
			return err
		}
		return nil
	}
	return errActivationVerificationStale
}

func finalizePublicationBuildAttempt(
	ctx context.Context,
	txStarter interface {
		Begin(context.Context) (pgx.Tx, error)
	},
	store ObjectStore,
	in FinalizePublicationBuildInput,
	finishCode string,
	verified, verifyFailed map[string]bool,
	canRetryStale bool,
) (bool, error) {
	tx, err := txStarter.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if finishCode == "" {
		finishCode, err = BuildAdmission(ctx, tx, in.ActorID, in.SiteID, in.PublicationID)
		if err != nil {
			return false, err
		}
	}
	next := "failed"
	var errorValue any = finishCode
	if finishCode == "" {
		next = "succeeded"
		errorValue = nil
		if _, err = tx.Exec(ctx,
			`INSERT INTO publication_build_artifacts(build_id,object_key,sha256,byte_size,media_type) VALUES($1,$2,$3,$4,'application/zip')`,
			in.BuildID, in.ArtifactKey, in.ArtifactSHA, in.ArtifactSize,
		); err != nil {
			return false, err
		}
	}
	tag, err := tx.Exec(ctx,
		`UPDATE publication_builds SET state=$2,error=$3,updated_at=clock_timestamp(),history=history||jsonb_build_array(jsonb_build_object('state',$2::text,'at',clock_timestamp())) WHERE id=$1`,
		in.BuildID, next, errorValue,
	)
	if err != nil {
		return false, err
	}
	if tag.RowsAffected() != 1 {
		return false, fmt.Errorf("finalize publication build %s: expected 1 row updated, got %d", in.BuildID, tag.RowsAffected())
	}
	if next == "failed" && in.OnFailedTx != nil {
		in.OnFailedTx(ctx, tx, finishCode)
	}
	if err = completeBuildActivationWithVerified(ctx, tx, store, in.ActorID, in.SiteID, in.BuildID, next == "succeeded", verified, verifyFailed); err != nil {
		if errors.Is(err, errActivationVerificationStale) && canRetryStale {
			return true, nil
		}
		return false, err
	}
	if in.OnBeforeCommitTx != nil {
		if err = in.OnBeforeCommitTx(ctx, tx, next == "succeeded", finishCode); err != nil {
			return false, err
		}
	}
	return false, tx.Commit(ctx)
}

type AITranslatedVariantCommitInput struct {
	DocumentID      string
	ProjectID       string
	SourceLocale    string
	TargetLocale    string
	SourceAudience  string
	TranslatedTitle string
	TranslatedBody  map[string]any
	CreatedByUserID *string
	VerifyFence     func(ctx context.Context, tx pgx.Tx) (bool, error)
	OnRejectTx      func(ctx context.Context, tx pgx.Tx, code, msg string) error
	OnSucceededTx   func(ctx context.Context, tx pgx.Tx, targetLocale string, applied bool) error
}

type AITranslatedVariantCommitResult struct {
	FailCode  string
	FailMsg   string
	Cancelled bool
}

// CommitAITranslatedVariant acquires canonical locks (Organization -> Project ->
// Space -> Document -> DocumentVariant), verifies fencing and snippet approvals,
// writes the new target variant draft if absent, and invokes OnSucceededTx in
// the same transaction.
func CommitAITranslatedVariant(
	ctx context.Context,
	db interface {
		Begin(context.Context) (pgx.Tx, error)
	},
	in AITranslatedVariantCommitInput,
) (AITranslatedVariantCommitResult, error) {
	tx, err := db.Begin(ctx)
	if err != nil {
		return AITranslatedVariantCommitResult{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	fenceChecked := false
	checkFence := func() (bool, error) {
		if fenceChecked || in.VerifyFence == nil {
			return true, nil
		}
		fenceChecked = true
		return in.VerifyFence(ctx, tx)
	}

	reject := func(code, msg string) (AITranslatedVariantCommitResult, error) {
		owned, fErr := checkFence()
		if fErr != nil {
			return AITranslatedVariantCommitResult{}, fErr
		}
		if !owned {
			return AITranslatedVariantCommitResult{Cancelled: true}, nil
		}
		if in.OnRejectTx != nil {
			if err := in.OnRejectTx(ctx, tx, code, msg); err != nil {
				return AITranslatedVariantCommitResult{}, err
			}
		}
		if err := tx.Commit(ctx); err != nil {
			return AITranslatedVariantCommitResult{}, err
		}
		return AITranslatedVariantCommitResult{FailCode: code, FailMsg: msg}, nil
	}

	// Lock Organization -> Project -> Space -> Document in canonical order before
	// locking ai_jobs via VerifyFence, avoiding AB-BA deadlocks with cancel/delete.
	var projectID, spaceID string
	err = tx.QueryRow(ctx, `
		SELECT d.project_id, d.space_id
		FROM documents d
		JOIN projects p ON p.id = d.project_id
		JOIN organizations o ON o.id = p.organization_id
		WHERE d.id = $1
		FOR SHARE OF o`, in.DocumentID,
	).Scan(&projectID, &spaceID)
	if errors.Is(err, pgx.ErrNoRows) {
		return reject("SOURCE_NOT_FOUND", "document no longer exists")
	}
	if err != nil {
		return AITranslatedVariantCommitResult{}, err
	}
	var projLifecycle, spaceLifecycle string
	err = tx.QueryRow(ctx, `SELECT lifecycle::text FROM projects WHERE id = $1 FOR SHARE`, projectID).Scan(&projLifecycle)
	if errors.Is(err, pgx.ErrNoRows) {
		return reject("SOURCE_NOT_FOUND", "project no longer exists")
	}
	if err != nil {
		return AITranslatedVariantCommitResult{}, err
	}
	err = tx.QueryRow(ctx, `SELECT lifecycle::text FROM spaces WHERE id = $1 FOR SHARE`, spaceID).Scan(&spaceLifecycle)
	if errors.Is(err, pgx.ErrNoRows) {
		return reject("SOURCE_NOT_FOUND", "space no longer exists")
	}
	if err != nil {
		return AITranslatedVariantCommitResult{}, err
	}
	var docDeletedAt *time.Time
	err = tx.QueryRow(ctx, `SELECT deleted_at FROM documents WHERE id = $1 FOR UPDATE`, in.DocumentID).Scan(&docDeletedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return reject("SOURCE_NOT_FOUND", "document no longer exists")
	}
	if err != nil {
		return AITranslatedVariantCommitResult{}, err
	}
	owned, err := checkFence()
	if err != nil {
		return AITranslatedVariantCommitResult{}, err
	}
	if !owned {
		return AITranslatedVariantCommitResult{Cancelled: true}, nil
	}
	if in.ProjectID != "" && in.ProjectID != projectID {
		return reject("SOURCE_NOT_FOUND", "document project scope mismatch")
	}
	if docDeletedAt != nil {
		return reject("CONTENT_DELETED", "document was deleted during translation")
	}
	if projLifecycle == "archived" || spaceLifecycle == "archived" {
		return reject("ARCHIVED", "project or space was archived during translation")
	}

	var srcDeletedAt *time.Time
	err = tx.QueryRow(ctx, `
		SELECT deleted_at
		FROM document_variants
		WHERE document_id = $1 AND (locale = $2 OR lower(locale) = lower($2))
		ORDER BY (locale = $2) DESC, locale COLLATE "C" ASC
		LIMIT 1
		FOR UPDATE`, in.DocumentID, in.SourceLocale,
	).Scan(&srcDeletedAt)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && srcDeletedAt != nil) {
		return reject("CONTENT_DELETED", "source locale variant was deleted during translation")
	}
	if err != nil {
		return AITranslatedVariantCommitResult{}, err
	}

	var existingTargetLocale, existingState string
	var targetDeletedAt *time.Time
	err = tx.QueryRow(ctx, `
		SELECT locale, editorial_state::text, deleted_at
		FROM document_variants
		WHERE document_id = $1 AND (locale = $2 OR lower(locale) = lower($2))
		ORDER BY (locale = $2) DESC, locale COLLATE "C" ASC
		LIMIT 1
		FOR UPDATE`, in.DocumentID, in.TargetLocale,
	).Scan(&existingTargetLocale, &existingState, &targetDeletedAt)
	targetExists := err == nil
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return AITranslatedVariantCommitResult{}, err
	}

	effectiveTargetLocale := in.TargetLocale
	if targetExists {
		if targetDeletedAt != nil {
			return reject("CONTENT_DELETED", "target locale variant was deleted during translation")
		}
		if existingState == "archived" {
			return reject("ARCHIVED", "target locale variant is archived")
		}
		effectiveTargetLocale = existingTargetLocale
	}

	approved, err := translationSnippetRefsApproved(ctx, tx, projectID, effectiveTargetLocale, in.TranslatedBody)
	if err != nil {
		return AITranslatedVariantCommitResult{}, err
	}
	if !approved {
		return reject("SNIPPET_REF_UNAPPROVED", "snippet reference has no approved revision in the target locale")
	}

	if !targetExists {
		bodyJSON, err := json.Marshal(in.TranslatedBody)
		if err != nil {
			return AITranslatedVariantCommitResult{}, err
		}
		if in.CreatedByUserID != nil && *in.CreatedByUserID != "" {
			if _, err = tx.Exec(ctx, `
				SELECT set_config('docfabric.actor_id', $1, true),
				       set_config('docfabric.operation', 'document-variant-create', true),
				       set_config('docfabric.mutation_id', $2, true)`,
				*in.CreatedByUserID, randomSecretToken(),
			); err != nil {
				return AITranslatedVariantCommitResult{}, err
			}
		}
		if _, err = tx.Exec(ctx, `INSERT INTO document_variants (document_id, locale) VALUES ($1, $2)`,
			in.DocumentID, effectiveTargetLocale,
		); err != nil {
			return AITranslatedVariantCommitResult{}, err
		}
		if _, err = tx.Exec(ctx, `
			INSERT INTO document_working_copies (document_id, locale, version, title, audience, body)
			VALUES ($1, $2, $3, $4, $5::core_audience, $6::jsonb)`,
			in.DocumentID, effectiveTargetLocale, randomSecretToken(), in.TranslatedTitle, in.SourceAudience, string(bodyJSON),
		); err != nil {
			return AITranslatedVariantCommitResult{}, err
		}
		if _, err = tx.Exec(ctx, `UPDATE documents SET metadata_version = $2 WHERE id = $1`,
			in.DocumentID, randomSecretToken(),
		); err != nil {
			return AITranslatedVariantCommitResult{}, err
		}
	}

	if in.OnSucceededTx != nil {
		if err = in.OnSucceededTx(ctx, tx, effectiveTargetLocale, !targetExists); err != nil {
			return AITranslatedVariantCommitResult{}, err
		}
	}
	if err = tx.Commit(ctx); err != nil {
		return AITranslatedVariantCommitResult{}, err
	}
	return AITranslatedVariantCommitResult{}, nil
}

type translatedSnippetRef struct {
	snippetID string
	revision  int
}

func collectTranslatedSnippetRefs(value any) []translatedSnippetRef {
	var refs []translatedSnippetRef
	var walk func(any)
	walk = func(value any) {
		switch node := value.(type) {
		case map[string]any:
			if node["type"] == "snippetRef" {
				if attrs, ok := node["attrs"].(map[string]any); ok {
					snippetID, _ := attrs["snippetId"].(string)
					revision := 0
					switch n := attrs["revision"].(type) {
					case float64:
						revision = int(n)
					case int:
						revision = n
					case int64:
						revision = int(n)
					case json.Number:
						parsed, _ := n.Int64()
						revision = int(parsed)
					}
					if snippetID != "" && revision > 0 {
						refs = append(refs, translatedSnippetRef{snippetID: snippetID, revision: revision})
					}
				}
			}
			for _, child := range node {
				walk(child)
			}
		case []any:
			for _, child := range node {
				walk(child)
			}
		}
	}
	walk(value)
	return refs
}

func translationSnippetRefsApproved(
	ctx context.Context,
	tx pgx.Tx,
	projectID, locale string,
	body map[string]any,
) (bool, error) {
	for _, ref := range collectTranslatedSnippetRefs(body) {
		var approved bool
		err := tx.QueryRow(ctx, `
			SELECT EXISTS(
				SELECT 1
				FROM snippets s
				JOIN snippet_revisions r ON r.snippet_id = s.id
				WHERE s.id = $1
				  AND s.project_id = $2
				  AND r.revision_no = $3
				  AND r.locale = $4
				  AND r.approved_at IS NOT NULL
				  AND r.approved_by IS NOT NULL
			)`, ref.snippetID, projectID, ref.revision, locale).Scan(&approved)
		if err != nil {
			return false, err
		}
		if !approved {
			return false, nil
		}
	}
	return true, nil
}
