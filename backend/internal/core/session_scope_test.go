package core

import (
	"context"
	"errors"
	"go/ast"
	"go/parser"
	"go/token"
	"path/filepath"
	"strings"
	"testing"
)

func TestTxLockLedgerMonotonicAndNoLateUpgrade(t *testing.T) {
	t.Run("monotonic_levels_and_reentry", func(t *testing.T) {
		var ledger txLockLedger
		ascending := []lockLevel{
			lockLevelOrg,
			lockLevelOrg,
			lockLevelProject,
			lockLevelProject,
			lockLevelSpace,
			lockLevelSpace,
			lockLevelResource,
			lockLevelResource,
			lockLevelVariant,
			lockLevelVariant,
		}
		for _, lvl := range ascending {
			if err := ledger.advance(lvl); err != nil {
				t.Fatalf("advance(%d) unexpected error: %v", lvl, err)
			}
		}

		allLevels := []lockLevel{lockLevelOrg, lockLevelProject, lockLevelSpace, lockLevelResource, lockLevelVariant}
		for _, held := range allLevels {
			for _, target := range allLevels {
				if target >= held {
					continue
				}
				l := txLockLedger{watermark: held}
				err := l.advance(target)
				if !errors.Is(err, ErrLockOrderViolation) {
					t.Fatalf("advance(%d -> %d) error = %v, want ErrLockOrderViolation", held, target, err)
				}
			}
		}
	})

	t.Run("rejects_late_share_to_update_escalation", func(t *testing.T) {
		ctx := context.Background()
		ledger := txLockLedger{
			watermark: lockLevelOrg,
			orgLocks:  map[string]string{"org_a": "SHARE"},
		}
		for _, mode := range []AccessMode{AccessACLWrite, AccessACLProjectWrite} {
			if found, err := ledger.lockOrganization(ctx, nil, "org_a", mode); found || !errors.Is(err, ErrLockOrderViolation) {
				t.Fatalf("same-org late upgrade (%v) = (%v, %v), want (false, ErrLockOrderViolation)", mode, found, err)
			}
			if found, err := ledger.lockOrganization(ctx, nil, "org_b", mode); found || !errors.Is(err, ErrLockOrderViolation) {
				t.Fatalf("cross-org late upgrade (%v) = (%v, %v), want (false, ErrLockOrderViolation)", mode, found, err)
			}
			if _, _, found, err := ledger.lockOrganizationThrough(ctx, nil, "SELECT 1", "id", "", mode); found || !errors.Is(err, ErrLockOrderViolation) {
				t.Fatalf("lockOrganizationThrough late upgrade (%v) = (%v, %v), want (false, ErrLockOrderViolation)", mode, found, err)
			}
		}
	})

	t.Run("allows_update_to_share_reentry_and_preserves_acl_mode", func(t *testing.T) {
		ctx := context.Background()
		ledger := txLockLedger{
			watermark:      lockLevelOrg,
			aclMutation:    true,
			orgLocks:       map[string]string{"org_a": "UPDATE"},
			orgGenerations: map[string]int64{"org_a": 7, "org_b": 11},
		}
		for _, mode := range []AccessMode{AccessRead, AccessWrite, AccessACLWrite, AccessACLProjectWrite} {
			found, err := ledger.lockOrganization(ctx, nil, "org_a", mode)
			if err != nil || !found {
				t.Fatalf("UPDATE re-entry (%v) = (%v, %v), want (true, nil)", mode, found, err)
			}
		}
		if got := ledger.effectiveOrgMode(AccessRead); got != "UPDATE" {
			t.Fatalf("effectiveOrgMode(AccessRead) after ACL mutation = %q, want UPDATE", got)
		}
		if err := ledger.advance(lockLevelProject); err != nil {
			t.Fatalf("advance to project after UPDATE org lock: %v", err)
		}
		// Re-entering the already-locked organization for Project/Space follow-up
		// must still work even after watermark moved past lockLevelOrg.
		found, err := ledger.lockOrganization(ctx, nil, "org_a", AccessRead)
		if err != nil || !found {
			t.Fatalf("re-entry after watermark=project = (%v, %v), want (true, nil)", found, err)
		}
		// Acquiring a brand-new organization once watermark > lockLevelOrg must fail.
		if found, err := ledger.lockOrganization(ctx, nil, "org_b", AccessRead); found || !errors.Is(err, ErrLockOrderViolation) {
			t.Fatalf("new org lock after project watermark = (%v, %v), want (false, ErrLockOrderViolation)", found, err)
		}
	})

	t.Run("invalidate_permission_generation", func(t *testing.T) {
		ledger := txLockLedger{
			orgGenerations: map[string]int64{"org_a": 5, "org_b": 9},
		}
		ledger.invalidatePermissionGeneration("org_a")
		if _, ok := ledger.orgGenerations["org_a"]; ok {
			t.Fatal("expected org_a generation cache entry to be invalidated")
		}
		if got := ledger.orgGenerations["org_b"]; got != 9 {
			t.Fatalf("org_b generation = %d, want 9", got)
		}
	})
}

func TestSessionLockSeamGuard(t *testing.T) {
	matches, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatalf("glob *.go: %v", err)
	}
	if len(matches) == 0 {
		t.Fatal("expected Go files in internal/core")
	}

	alwaysForbidden := map[string]bool{
		"markAclMutation":         true,
		"MarkACLMutation":         true,
		"organizationForMutation": true,
	}
	lockHelperAllowedFiles := map[string]bool{
		"lock_ledger.go":   true,
		"session_scope.go": true,
		"domain_tx.go":     true,
	}
	restrictedLockHelpers := map[string]bool{
		"lockOrganization":          true,
		"lockOrganizationThrough":   true,
		"loadProjectOfOrganization": true,
	}
	ledgerPrivateFields := map[string]bool{
		"orgLocks":       true,
		"orgGenerations": true,
		"aclMutation":    true,
		"watermark":      true,
	}

	fset := token.NewFileSet()
	for _, file := range matches {
		if strings.HasSuffix(file, "_test.go") {
			continue
		}
		f, parseErr := parser.ParseFile(fset, file, nil, 0)
		if parseErr != nil {
			t.Fatalf("parse %s: %v", file, parseErr)
		}
		ast.Inspect(f, func(n ast.Node) bool {
			id, ok := n.(*ast.Ident)
			if !ok {
				return true
			}
			pos := fset.Position(id.Pos())
			if alwaysForbidden[id.Name] {
				t.Errorf("%s:%d references retired lock helper %q; use AccessMode with openOrgScope/openProjectScope/openProjectThrough", file, pos.Line, id.Name)
			}
			if restrictedLockHelpers[id.Name] && !lockHelperAllowedFiles[file] {
				t.Errorf("%s:%d references %q outside lock_ledger.go/session_scope.go/domain_tx.go", file, pos.Line, id.Name)
			}
			if ledgerPrivateFields[id.Name] && file != "lock_ledger.go" {
				t.Errorf("%s:%d references txLockLedger internal %q outside lock_ledger.go", file, pos.Line, id.Name)
			}
			return true
		})
	}
}

func TestNoTwentySeventhZPrefixIntegrationFile(t *testing.T) {
	matches, err := filepath.Glob(filepath.Join("..", "server", "*_test.go"))
	if err != nil {
		t.Fatalf("glob server tests: %v", err)
	}
	if len(matches) == 0 {
		t.Fatal("expected test files in ../server")
	}
	for _, path := range matches {
		base := filepath.Base(path)
		zCount := 0
		for zCount < len(base) && base[zCount] == 'z' {
			zCount++
		}
		if zCount > 26 {
			t.Errorf("%s has %d leading 'z' prefixes (limit 26); place new isolated PostgreSQL tests in internal/core using openIsolatedCoreDB", base, zCount)
		}
	}
}
