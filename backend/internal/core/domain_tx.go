package core

import (
	"context"
	"errors"
	"fmt"
	"slices"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

type lockLevel uint8

const (
	lockLevelNone lockLevel = iota
	lockLevelOrg
	lockLevelProject
	lockLevelSpace
	lockLevelResource
	lockLevelVariant
)

// DomainTx wraps an active ReadCommitted database transaction with hierarchical
// capability handles and an explicit lock-order watermark. It deliberately holds
// no ObjectStore field so open transactions cannot perform synchronous object I/O.
type DomainTx struct {
	ctx              context.Context
	tx               pgx.Tx
	rt               *DomainRuntime
	principal        *CallerPrincipal
	operation        string
	objects          *objectWriteState
	storageAvailable bool
	storageKeyFn     func(rel string) string
	addObjectCleanup func(key string)
	afterCommit      []func()
	afterAbort       []func()
	aclMutation      bool
	orgLocks         map[string]string
	orgGenerations   map[string]int64
	lockWatermark    lockLevel
}

// Principal returns the active CallerPrincipal for the current transaction.
func (d *DomainTx) Principal() *CallerPrincipal {
	return d.principal
}

// Tx returns the underlying pgx.Tx for domain queries inside the transaction.
func (d *DomainTx) Tx() pgx.Tx {
	return d.tx
}

// Context returns the transaction context.
func (d *DomainTx) Context() context.Context {
	return d.ctx
}

// SetOperation overrides docfabric.operation inside the current transaction
// (e.g. "draft-save" vs "mcp.update_document_draft" or keeping exact sub-op audit tags).
func (d *DomainTx) SetOperation(op string) error {
	d.operation = op
	_, err := d.tx.Exec(d.ctx, `SELECT set_config('docfabric.operation',$1,true)`, op)
	return err
}

// MarkACLMutation ensures every held or future Organization lock is taken FOR UPDATE
// before writing ACL-deriving tables.
func (d *DomainTx) MarkACLMutation() error {
	if d.aclMutation {
		return nil
	}
	d.aclMutation = true
	held := make([]string, 0, len(d.orgLocks))
	for id, mode := range d.orgLocks {
		if mode != "UPDATE" {
			held = append(held, id)
		}
	}
	slices.Sort(held)
	for _, id := range held {
		if err := d.lockOrganization(id); err != nil {
			return err
		}
	}
	return nil
}

// AfterCommit registers a hook executed only after tx.Commit succeeds.
func (d *DomainTx) AfterCommit(fn func()) {
	if fn != nil {
		d.afterCommit = append(d.afterCommit, fn)
	}
}

// AfterAbort registers a hook executed only if the final transaction fails
// (never after a rolled-back two-phase validation pass).
func (d *DomainTx) AfterAbort(fn func()) {
	if fn != nil {
		d.afterAbort = append(d.afterAbort, fn)
	}
}

// StorageAvailable reports whether an ObjectStore is configured.
func (d *DomainTx) StorageAvailable() bool {
	return d.storageAvailable
}

// StorageKey computes the backend object key for a relative storage path.
func (d *DomainTx) StorageKey(rel string) string {
	if d.storageKeyFn == nil {
		return ""
	}
	return d.storageKeyFn(rel)
}

// PlannedID reserves a stable entity ID across validation and authoritative passes.
func (d *DomainTx) PlannedID(slot, prefix string) string {
	if d.objects == nil || d.objects.planned == nil {
		return newEntityID(prefix)
	}
	if id, ok := d.objects.planned[slot]; ok {
		return id
	}
	id := newEntityID(prefix)
	d.objects.planned[slot] = id
	return id
}

// StagePut schedules an object byte upload outside the open DB transaction and
// registers abort cleanup on the authoritative pass.
func (d *DomainTx) StagePut(key string, body []byte, mediaType string) error {
	if !d.storageAvailable {
		return domainProblem("STORAGE_UNAVAILABLE")
	}
	object := objectWrite{key: key, body: body, mediaType: mediaType}
	if err := d.stageWrite(object); err != nil {
		return err
	}
	if d.addObjectCleanup != nil {
		d.addObjectCleanup(key)
	}
	return nil
}

func (d *DomainTx) stageWrite(object objectWrite) error {
	if d.objects == nil {
		return errors.New("object writes require two-phase transaction")
	}
	if d.objects.uploaded == nil {
		d.objects.staged = append(d.objects.staged, object)
		return nil
	}
	if d.objects.failed[object.key] {
		return errObjectNotStored
	}
	if !d.objects.uploaded[object.key] {
		if object.bestEffort {
			return errObjectNotStored
		}
		return errStagedObjectsChanged
	}
	d.objects.used[object.key] = true
	return nil
}

// StageRemove schedules an object deletion between validation and authoritative passes.
func (d *DomainTx) StageRemove(key string) error {
	if d.objects == nil {
		return errors.New("object removals require two-phase transaction")
	}
	if d.objects.uploaded == nil {
		d.objects.removals = append(d.objects.removals, key)
		return nil
	}
	if !d.objects.removed[key] {
		return errStagedObjectsChanged
	}
	return nil
}

func (d *DomainTx) advanceLock(level lockLevel) error {
	if level < d.lockWatermark {
		return fmt.Errorf("%w: cannot acquire level %d while level %d is already held", ErrLockOrderViolation, level, d.lockWatermark)
	}
	d.lockWatermark = level
	return nil
}

func (d *DomainTx) orgLockMode() string {
	if d.aclMutation {
		return "UPDATE"
	}
	return "SHARE"
}

func (d *DomainTx) rememberOrganizationLock(id, mode string, generation int64) {
	if d.orgGenerations == nil {
		d.orgGenerations = make(map[string]int64, 1)
	}
	d.orgGenerations[id] = generation
	if d.orgLocks == nil {
		d.orgLocks = make(map[string]string, 1)
	}
	d.orgLocks[id] = mode
}

func (d *DomainTx) lockOrganization(id string) error {
	mode := d.orgLockMode()
	if held := d.orgLocks[id]; held == "UPDATE" || held == mode {
		return nil
	}
	if err := d.advanceLock(lockLevelOrg); err != nil {
		return err
	}
	var generation int64
	if err := d.tx.QueryRow(d.ctx, "SELECT permission_generation FROM organizations WHERE id=$1"+organizationLockClause(mode), id).Scan(&generation); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return domainProblem("NOT_FOUND")
		}
		return err
	}
	d.rememberOrganizationLock(id, mode, generation)
	return nil
}

func (d *DomainTx) lockOrganizationThrough(ownerSQL, id string) (projectID, organizationID string, err error) {
	if err := d.advanceLock(lockLevelOrg); err != nil {
		return "", "", err
	}
	mode := d.orgLockMode()
	scope := ""
	if d.principal != nil && d.principal.OrganizationScope != nil {
		scope = *d.principal.OrganizationScope
	}
	var generation int64
	err = d.tx.QueryRow(d.ctx, `WITH owner AS (`+ownerSQL+`)
SELECT owner.project_id,o.id,o.permission_generation FROM owner
 JOIN organizations o ON o.id=owner.organization_id WHERE ($2='' OR o.id=$2)`+organizationLockClause(mode)+" OF o", id, scope).
		Scan(&projectID, &organizationID, &generation)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", "", domainProblem("NOT_FOUND")
		}
		return "", "", err
	}
	d.rememberOrganizationLock(organizationID, mode, generation)
	return projectID, organizationID, nil
}

// OrgScope represents a locked, verified Organization membership capability.
type OrgScope struct {
	tx             *DomainTx
	OrganizationID string
	Role           string
}

// RequireAdmin verifies Organization administrator permissions in memory.
func (o *OrgScope) RequireAdmin() error {
	if o == nil || o.Role != "administrator" {
		return domainProblem("FORBIDDEN")
	}
	return nil
}

// OpenOrg validates id format, acquires the Organization lock respecting
// hierarchy order, and verifies active membership + user/credential/session state.
func (d *DomainTx) OpenOrg(id string) (*OrgScope, error) {
	if !idPattern.MatchString(id) {
		return nil, domainInvalid("/organizationId")
	}
	if d.principal == nil {
		return nil, domainProblem("UNAUTHENTICATED")
	}
	if d.principal.OrganizationScope != nil && *d.principal.OrganizationScope != id {
		return nil, domainProblem("NOT_FOUND")
	}
	if err := d.lockOrganization(id); err != nil {
		return nil, err
	}
	credID := d.principal.CredentialID
	sessID := d.principal.SessionID
	checkAuth := true
	var role string
	var active bool
	err := d.tx.QueryRow(d.ctx, `SELECT m.role,
  (NOT $3::boolean OR (
    u.status='active'
    AND ($4='' OR EXISTS (SELECT 1 FROM identity_credentials c WHERE c.id=$4 AND c.revoked_at IS NULL AND c.expires_at>clock_timestamp()))
    AND ($5='' OR EXISTS (SELECT 1 FROM auth_sessions a WHERE a.id=$5 AND a.revoked_at IS NULL AND a.expires_at>clock_timestamp()))
  ))
 FROM organization_memberships m JOIN users u ON u.id=m.user_id
 WHERE m.organization_id=$1 AND m.user_id=$2`, id, d.principal.UserID, checkAuth, credID, sessID).Scan(&role, &active)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, domainProblem("NOT_FOUND")
	}
	if err != nil {
		return nil, err
	}
	if !active {
		return nil, domainProblem("UNAUTHENTICATED")
	}
	return &OrgScope{tx: d, OrganizationID: id, Role: role}, nil
}

// ProjectScope represents a locked, verified Project capability.
type ProjectScope struct {
	tx      *DomainTx
	Project coreapi.Project
	Version string
}

// OpenProject opens a Project under an already-locked OrgScope.
func (o *OrgScope) OpenProject(projectID string, write bool) (*ProjectScope, error) {
	if !idPattern.MatchString(projectID) {
		return nil, domainInvalid("/projectId")
	}
	return o.tx.openProjectOfOrganization(projectID, o.OrganizationID, write)
}

// OpenProject locks owning Organization then Project.
func (d *DomainTx) OpenProject(id string, write bool) (*ProjectScope, error) {
	if !idPattern.MatchString(id) {
		return nil, domainInvalid("/projectId")
	}
	var org string
	err := d.tx.QueryRow(d.ctx, "SELECT organization_id FROM projects WHERE id=$1", id).Scan(&org)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, domainProblem("NOT_FOUND")
	}
	if err != nil {
		return nil, err
	}
	return d.openProjectOfOrganization(id, org, write)
}

func (d *DomainTx) openProjectOfOrganization(id, org string, write bool) (*ProjectScope, error) {
	if d.principal == nil {
		return nil, domainProblem("UNAUTHENTICATED")
	}
	if d.principal.OrganizationScope != nil && *d.principal.OrganizationScope != org {
		return nil, domainProblem("NOT_FOUND")
	}
	if err := d.lockOrganization(org); err != nil {
		return nil, err
	}
	if err := d.advanceLock(lockLevelProject); err != nil {
		return nil, err
	}
	lock := " FOR SHARE OF p"
	if write {
		lock = " FOR UPDATE OF p"
	}
	credID := d.principal.CredentialID
	sessID := d.principal.SessionID
	checkAuth := true
	result, version, active, err := scanProjectWithActive(d.tx.QueryRow(d.ctx, `SELECT p.id,p.organization_id,p.name,p.lifecycle,p.default_locale,p.metadata_version,core_project_role(p.id,$2),
  (NOT $3::boolean OR (
    u.status='active'
    AND ($4='' OR EXISTS (SELECT 1 FROM identity_credentials c WHERE c.id=$4 AND c.revoked_at IS NULL AND c.expires_at>clock_timestamp()))
    AND ($5='' OR EXISTS (SELECT 1 FROM auth_sessions a WHERE a.id=$5 AND a.revoked_at IS NULL AND a.expires_at>clock_timestamp()))
  ))
 FROM projects p
 JOIN organization_memberships o ON o.organization_id=p.organization_id AND o.user_id=$2
 JOIN users u ON u.id=o.user_id
 WHERE p.id=$1 AND core_project_role(p.id,$2) IS NOT NULL`+lock, id, d.principal.UserID, checkAuth, credID, sessID), d.principal.UserID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, domainProblem("NOT_FOUND")
	}
	if err != nil {
		return nil, err
	}
	if !active {
		return nil, domainProblem("UNAUTHENTICATED")
	}
	return &ProjectScope{tx: d, Project: result, Version: version}, nil
}

// RequireAdmin verifies Project administrator permissions and unarchived lifecycle.
func (p *ProjectScope) RequireAdmin() error {
	if p == nil || p.Project.Authorization.Role != "administrator" {
		return domainProblem("FORBIDDEN")
	}
	if p.Project.Lifecycle == "archived" {
		return domainProblem("ARCHIVED")
	}
	return nil
}

// RequireAssetEdit verifies Project edit permissions and unarchived lifecycle.
func (p *ProjectScope) RequireAssetEdit() error {
	if p == nil || !slices.Contains(actionsFor(string(p.Project.Authorization.Role)), "edit") {
		return domainProblem("FORBIDDEN")
	}
	if p.Project.Lifecycle == "archived" {
		return domainProblem("ARCHIVED")
	}
	return nil
}

// RequireFaqEdit verifies Project-scoped FAQ edit permissions and unarchived lifecycle.
func (p *ProjectScope) RequireFaqEdit() error {
	if p == nil || !slices.Contains(actionsFor(string(p.Project.Authorization.Role)), coreapi.PermissionAction("edit")) {
		return domainProblem("FORBIDDEN")
	}
	if p.Project.Lifecycle == "archived" {
		return domainProblem("ARCHIVED")
	}
	return nil
}

// SpaceScope represents a locked, readable/writable Space capability.
type SpaceScope struct {
	tx      *DomainTx
	Project coreapi.Project
	Space   spaceRow
}

// OpenSpace locks Org -> Project -> Space using the given spaceID and optional
// expectedProject constraint.
func (d *DomainTx) OpenSpace(spaceID, expectedProject string, write bool) (*SpaceScope, error) {
	if !idPattern.MatchString(spaceID) {
		return nil, domainInvalid("/spaceId")
	}
	projectID, orgID, err := d.lockOrganizationThrough(
		`SELECT p.organization_id,p.id AS project_id FROM projects p JOIN spaces s ON s.project_id=p.id WHERE s.id=$1`,
		spaceID,
	)
	if err != nil {
		return nil, err
	}
	if expectedProject != "" && projectID != expectedProject {
		return nil, domainProblem("NOT_FOUND")
	}
	proj, err := d.openProjectOfOrganization(projectID, orgID, false)
	if err != nil {
		return nil, err
	}
	return proj.OpenSpace(spaceID, write)
}

// OpenSpace opens a Space under an already-locked ProjectScope.
func (p *ProjectScope) OpenSpace(spaceID string, write bool) (*SpaceScope, error) {
	if !idPattern.MatchString(spaceID) {
		return nil, domainInvalid("/spaceId")
	}
	if err := p.tx.advanceLock(lockLevelSpace); err != nil {
		return nil, err
	}
	lock := " FOR SHARE OF s"
	if write {
		lock = " FOR UPDATE OF s"
	}
	r, err := scanSpace(p.tx.tx.QueryRow(p.tx.ctx, selectSpace+" WHERE s.id=$1 AND s.project_id=$3"+lock, spaceID, p.tx.principal.UserID, p.Project.ProjectId))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, domainProblem("NOT_FOUND")
	}
	if err != nil {
		return nil, err
	}
	if r.role == "" {
		return nil, domainProblem("NOT_FOUND")
	}
	return &SpaceScope{tx: p.tx, Project: p.Project, Space: r}, nil
}

// RequireEdit verifies Space edit permission and unarchived Project/Space lifecycle.
func (s *SpaceScope) RequireEdit() error {
	if s == nil || !slices.Contains(actionsFor(s.Space.role), coreapi.PermissionAction("edit")) {
		return domainProblem("FORBIDDEN")
	}
	if s.Project.Lifecycle == "archived" || s.Space.lifecycle == "archived" {
		return domainProblem("ARCHIVED")
	}
	return nil
}

// DocumentScope represents a locked active Document capability.
type DocumentScope struct {
	tx       *DomainTx
	Project  coreapi.Project
	Document documentRow
}

// OpenDocument resolves and locks Org -> Project -> Document in strict lock order.
func (d *DomainTx) OpenDocument(docID, expectedProject string, write bool) (*DocumentScope, error) {
	if !idPattern.MatchString(docID) {
		return nil, domainInvalid("/documentId")
	}
	projectID, orgID, err := d.lockOrganizationThrough(
		`SELECT p.organization_id,p.id AS project_id FROM projects p JOIN documents d ON d.project_id=p.id WHERE d.id=$1`,
		docID,
	)
	if err != nil {
		return nil, err
	}
	if expectedProject != "" && projectID != expectedProject {
		return nil, domainProblem("NOT_FOUND")
	}
	proj, err := d.openProjectOfOrganization(projectID, orgID, false)
	if err != nil {
		return nil, err
	}
	if err := d.advanceLock(lockLevelResource); err != nil {
		return nil, err
	}
	lock := " FOR SHARE OF d"
	if write {
		lock = " FOR UPDATE OF d"
	}
	r, err := scanDocument(d.tx.QueryRow(d.ctx, selectDocument+" WHERE d.id=$1 AND d.deleted_at IS NULL"+lock, docID, d.principal.UserID))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, domainProblem("NOT_FOUND")
	}
	if err != nil {
		return nil, err
	}
	if r.role() == "" {
		return nil, domainProblem("NOT_FOUND")
	}
	return &DocumentScope{tx: d, Project: proj.Project, Document: r}, nil
}

// RequireRead verifies read access on the Document.
func (doc *DocumentScope) RequireRead() error {
	if doc == nil || !slices.Contains(actionsFor(doc.Document.role()), coreapi.PermissionAction("read")) {
		return domainProblem("NOT_FOUND")
	}
	return nil
}

// RequireAction verifies a Document-level permission action (e.g. "edit",
// "submit_review", "approve_reject") and unarchived lifecycle when mutating.
func (doc *DocumentScope) RequireAction(action string, write bool) error {
	if doc == nil || !slices.Contains(actionsFor(doc.Document.role()), coreapi.PermissionAction(action)) {
		return domainProblem("FORBIDDEN")
	}
	if write && (doc.Project.Lifecycle == "archived" || doc.Document.spaceArchived) {
		return domainProblem("ARCHIVED")
	}
	return nil
}

// DocumentVariantScope represents a locked Document locale variant working copy.
type DocumentVariantScope struct {
	Document *DocumentScope
	Locale   string
}

// OpenVariant acquires a variant-level lock on an active Document locale variant.
func (doc *DocumentScope) OpenVariant(locale string, write bool) (*DocumentVariantScope, error) {
	if err := doc.tx.advanceLock(lockLevelVariant); err != nil {
		return nil, err
	}
	lock := " FOR SHARE"
	if write {
		lock = " FOR UPDATE"
	}
	var found string
	err := doc.tx.tx.QueryRow(doc.tx.ctx, `SELECT locale FROM document_variants WHERE document_id=$1 AND locale=$2 AND deleted_at IS NULL`+lock, doc.Document.id, locale).Scan(&found)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, domainProblem("NOT_FOUND")
	}
	if err != nil {
		return nil, err
	}
	return &DocumentVariantScope{Document: doc, Locale: found}, nil
}

// FaqScope represents a locked active FAQ capability.
type FaqScope struct {
	tx      *DomainTx
	Project coreapi.Project
	FaqID   string
	Version string
}

// OpenFaq resolves and locks Org -> Project -> FAQ in strict lock order.
func (d *DomainTx) OpenFaq(faqID, expectedProject string, write bool) (*FaqScope, error) {
	if !idPattern.MatchString(faqID) {
		return nil, domainInvalid("/faqId")
	}
	projectID, orgID, err := d.lockOrganizationThrough(
		`SELECT p.organization_id,p.id AS project_id FROM projects p JOIN faqs f ON f.project_id=p.id WHERE f.id=$1 AND f.deleted_at IS NULL`,
		faqID,
	)
	if err != nil {
		return nil, err
	}
	if expectedProject != "" && projectID != expectedProject {
		return nil, domainProblem("NOT_FOUND")
	}
	proj, err := d.openProjectOfOrganization(projectID, orgID, false)
	if err != nil {
		return nil, err
	}
	if err := d.advanceLock(lockLevelResource); err != nil {
		return nil, err
	}
	lock := " FOR SHARE OF f"
	if write {
		lock = " FOR UPDATE OF f"
	}
	var version string
	err = d.tx.QueryRow(d.ctx, `SELECT metadata_version FROM faqs f WHERE f.id=$1 AND f.deleted_at IS NULL`+lock, faqID).Scan(&version)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, domainProblem("NOT_FOUND")
	}
	if err != nil {
		return nil, err
	}
	return &FaqScope{tx: d, Project: proj.Project, FaqID: faqID, Version: version}, nil
}

// RequireAction verifies a Project-scoped FAQ action and unarchived lifecycle.
func (f *FaqScope) RequireAction(action string, write bool) error {
	if f == nil || !slices.Contains(actionsFor(string(f.Project.Authorization.Role)), coreapi.PermissionAction(action)) {
		return domainProblem("FORBIDDEN")
	}
	if write && f.Project.Lifecycle == "archived" {
		return domainProblem("ARCHIVED")
	}
	return nil
}

// FaqVariantScope represents a locked FAQ locale variant capability.
type FaqVariantScope struct {
	Faq    *FaqScope
	Locale string
}

// OpenVariant acquires a variant-level lock on an active FAQ locale variant.
func (f *FaqScope) OpenVariant(locale string, write bool) (*FaqVariantScope, error) {
	if err := f.tx.advanceLock(lockLevelVariant); err != nil {
		return nil, err
	}
	lock := " FOR SHARE"
	if write {
		lock = " FOR UPDATE"
	}
	var found string
	err := f.tx.tx.QueryRow(f.tx.ctx, `SELECT locale FROM faq_variants WHERE faq_id=$1 AND locale=$2 AND deleted_at IS NULL`+lock, f.FaqID, locale).Scan(&found)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, domainProblem("NOT_FOUND")
	}
	if err != nil {
		return nil, err
	}
	return &FaqVariantScope{Faq: f, Locale: found}, nil
}

// AssetScope represents a locked Asset capability.
type AssetScope struct {
	tx      *DomainTx
	Project coreapi.Project
	Asset   assetRow
}

// OpenAsset resolves and locks Org -> Project -> Asset in strict lock order.
func (d *DomainTx) OpenAsset(assetID string, write, excludeRetired bool) (*AssetScope, error) {
	if !idPattern.MatchString(assetID) {
		return nil, domainInvalid("/assetId")
	}
	projectID, orgID, err := d.lockOrganizationThrough(
		`SELECT p.organization_id,p.id AS project_id FROM projects p JOIN assets a ON a.project_id=p.id WHERE a.id=$1`,
		assetID,
	)
	if err != nil {
		return nil, err
	}
	proj, err := d.openProjectOfOrganization(projectID, orgID, false)
	if err != nil {
		return nil, err
	}
	if err := d.advanceLock(lockLevelResource); err != nil {
		return nil, err
	}
	var r assetRow
	if write {
		err = d.tx.QueryRow(d.ctx, `SELECT a.id,a.project_id,a.name,a.default_alt_text,a.metadata_version FROM assets a WHERE a.id=$1 FOR UPDATE OF a`, assetID).
			Scan(&r.id, &r.project, &r.name, &r.altText, &r.version)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, domainProblem("NOT_FOUND")
		}
		if err != nil {
			return nil, err
		}
		var current *int
		if err := d.tx.QueryRow(d.ctx, `SELECT max(version) FROM asset_versions WHERE asset_id=$1`, assetID).Scan(&current); err != nil {
			return nil, err
		}
		if current == nil {
			return nil, errors.New("asset " + r.id + " has no stored version")
		}
		r.current = *current
	} else {
		r, err = scanAsset(d.tx.QueryRow(d.ctx, selectAsset+" WHERE a.id=$1 FOR SHARE OF a", assetID))
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, domainProblem("NOT_FOUND")
		}
		if err != nil {
			return nil, err
		}
	}
	if excludeRetired {
		var retired bool
		if err := d.tx.QueryRow(d.ctx, `SELECT EXISTS(SELECT 1 FROM asset_cleanup_candidates WHERE asset_id=$1 AND retired_at IS NOT NULL)`, assetID).Scan(&retired); err != nil {
			return nil, err
		}
		if retired {
			return nil, domainProblem("NOT_FOUND")
		}
	}
	return &AssetScope{tx: d, Project: proj.Project, Asset: r}, nil
}

// RequireEdit verifies Asset edit permission and unarchived Project lifecycle.
func (a *AssetScope) RequireEdit() error {
	if a == nil || !slices.Contains(actionsFor(string(a.Project.Authorization.Role)), "edit") {
		return domainProblem("FORBIDDEN")
	}
	if a.Project.Lifecycle == "archived" {
		return domainProblem("ARCHIVED")
	}
	return nil
}
