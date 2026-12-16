package core

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
)

// AccessMode declares the lock strength needed for a transaction scope upfront.
type AccessMode uint8

const (
	// AccessRead acquires Organization FOR SHARE and Project FOR SHARE.
	AccessRead AccessMode = iota
	// AccessWrite acquires Organization FOR SHARE and Project FOR UPDATE.
	AccessWrite
	// AccessACLWrite acquires Organization FOR UPDATE and Project FOR SHARE.
	AccessACLWrite
	// AccessACLProjectWrite acquires Organization FOR UPDATE and Project FOR UPDATE.
	AccessACLProjectWrite
)

func (m AccessMode) orgLockMode() string {
	if m == AccessACLWrite || m == AccessACLProjectWrite {
		return "UPDATE"
	}
	return "SHARE"
}

func (m AccessMode) projectWrite() bool {
	return m == AccessWrite || m == AccessACLProjectWrite
}

func (m AccessMode) isACLWrite() bool {
	return m == AccessACLWrite || m == AccessACLProjectWrite
}

type lockLevel uint8

const (
	lockLevelNone lockLevel = iota
	lockLevelOrg
	lockLevelProject
	lockLevelSpace
	lockLevelResource
	lockLevelVariant
)

func organizationLockClause(mode string) string {
	if mode == "UPDATE" {
		return " FOR UPDATE"
	}
	return " FOR SHARE"
}

// txLockLedger enforces strict hierarchical lock acquisition order
// (Organization -> Project -> Space -> Resource -> Variant) and rejects
// late FOR SHARE -> FOR UPDATE Organization lock escalations within a
// transaction.
type txLockLedger struct {
	watermark      lockLevel
	aclMutation    bool
	orgLocks       map[string]string
	orgGenerations map[string]int64
}

func newTxLockLedger(aclMutation bool) txLockLedger {
	return txLockLedger{aclMutation: aclMutation}
}

func (l *txLockLedger) advance(level lockLevel) error {
	if level < l.watermark {
		return fmt.Errorf("%w: cannot acquire level %d while level %d is already held", ErrLockOrderViolation, level, l.watermark)
	}
	l.watermark = level
	return nil
}

func (l *txLockLedger) effectiveOrgMode(mode AccessMode) string {
	if l.aclMutation || mode.isACLWrite() {
		return "UPDATE"
	}
	return mode.orgLockMode()
}

func (l *txLockLedger) hasShareLock() bool {
	for _, held := range l.orgLocks {
		if held == "SHARE" {
			return true
		}
	}
	return false
}

func (l *txLockLedger) rememberOrganization(id, mode string, generation int64) {
	if l.orgGenerations == nil {
		l.orgGenerations = make(map[string]int64, 1)
	}
	l.orgGenerations[id] = generation
	if l.orgLocks == nil {
		l.orgLocks = make(map[string]string, 1)
	}
	l.orgLocks[id] = mode
}

func (l *txLockLedger) invalidatePermissionGeneration(organizationID string) {
	if l.orgGenerations != nil {
		delete(l.orgGenerations, organizationID)
	}
}

func (l *txLockLedger) permissionGeneration(ctx context.Context, tx pgx.Tx, organizationID string) (int64, error) {
	if l.orgGenerations != nil {
		if gen, ok := l.orgGenerations[organizationID]; ok {
			return gen, nil
		}
	}
	var generation int64
	if err := tx.QueryRow(ctx, "SELECT permission_generation FROM organizations WHERE id=$1", organizationID).Scan(&generation); err != nil {
		return 0, err
	}
	if l.orgGenerations == nil {
		l.orgGenerations = make(map[string]int64, 1)
	}
	l.orgGenerations[organizationID] = generation
	return generation, nil
}

func (l *txLockLedger) lockOrganization(ctx context.Context, tx pgx.Tx, id string, mode AccessMode) (bool, error) {
	want := l.effectiveOrgMode(mode)
	if held := l.orgLocks[id]; held != "" {
		if held == "UPDATE" {
			return true, nil
		}
		if want == "UPDATE" {
			return false, fmt.Errorf("%w: cannot upgrade organization %s lock from FOR SHARE to FOR UPDATE", ErrLockOrderViolation, id)
		}
		return true, nil
	}
	if want == "UPDATE" && l.hasShareLock() {
		return false, fmt.Errorf("%w: cannot acquire FOR UPDATE organization lock while a FOR SHARE organization lock is already held", ErrLockOrderViolation)
	}
	if err := l.advance(lockLevelOrg); err != nil {
		return false, err
	}
	var generation int64
	if err := tx.QueryRow(ctx, "SELECT permission_generation FROM organizations WHERE id=$1"+organizationLockClause(want), id).Scan(&generation); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return false, nil
		}
		return false, err
	}
	if want == "UPDATE" {
		l.aclMutation = true
	}
	l.rememberOrganization(id, want, generation)
	return true, nil
}

func (l *txLockLedger) lockOrganizationThrough(ctx context.Context, tx pgx.Tx, ownerSQL, id, orgScope string, mode AccessMode) (projectID, organizationID string, found bool, err error) {
	want := l.effectiveOrgMode(mode)
	if want == "UPDATE" && l.hasShareLock() {
		return "", "", false, fmt.Errorf("%w: cannot acquire FOR UPDATE organization lock while a FOR SHARE organization lock is already held", ErrLockOrderViolation)
	}
	if err := l.advance(lockLevelOrg); err != nil {
		return "", "", false, err
	}
	var generation int64
	err = tx.QueryRow(ctx, `WITH owner AS (`+ownerSQL+`)
SELECT owner.project_id,o.id,o.permission_generation FROM owner
 JOIN organizations o ON o.id=owner.organization_id WHERE ($2='' OR o.id=$2)`+organizationLockClause(want)+" OF o", id, orgScope).
		Scan(&projectID, &organizationID, &generation)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", "", false, nil
		}
		return "", "", false, err
	}
	if l.orgLocks[organizationID] == "UPDATE" {
		want = "UPDATE"
	} else if want == "UPDATE" {
		l.aclMutation = true
	}
	l.rememberOrganization(organizationID, want, generation)
	return projectID, organizationID, true, nil
}
