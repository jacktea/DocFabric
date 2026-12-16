package core

import (
	"go/ast"
	"go/parser"
	"go/token"
	"path/filepath"
	"strings"
	"testing"
)

func TestDomainLayerSeamGuard(t *testing.T) {
	matches, err := filepath.Glob("domain_*.go")
	if err != nil {
		t.Fatalf("glob domain_*.go: %v", err)
	}
	if len(matches) == 0 {
		t.Fatal("expected at least one domain_*.go file")
	}

	forbiddenImports := map[string]bool{
		"net/http": true,
		"github.com/jacktea/DocFabric/backend/internal/mcp":               true,
		"github.com/jacktea/DocFabric/backend/internal/transfer/markdown": true,
	}
	forbiddenIdents := map[string]bool{
		"projectWire":                true,
		"projectSession":             true,
		"projectResponse":            true,
		"projectResponseToDomainErr": true,
		"domainErrToProjectResponse": true,
		"domainErrToToolError":       true,
		"problem":                    true,
		"invalid":                    true,
		"API":                        true,
		"Serializable":               true,
	}
	forbiddenSuffixes := []string{"RequestObject", "ResponseObject"}

	retiredStorageInterfaces := map[string]bool{
		"ObjectStreamStore":    true,
		"ObjectStatStore":      true,
		"ObjectRangeStore":     true,
		"ObjectMultipartStore": true,
	}
	restrictedStorageIdents := map[string]bool{
		"ObjectStore":   true,
		"ObjectDeleter": true,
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

		for _, imp := range f.Imports {
			importPath := strings.Trim(imp.Path.Value, `"`)
			if forbiddenImports[importPath] {
				t.Errorf("%s imports forbidden package %q (domain_*.go must stay transport-free)", file, importPath)
			}
			if file != "domain_object_io.go" && importPath == "github.com/jacktea/DocFabric/backend/internal/storage" {
				t.Errorf("%s imports %q; ObjectStore access in domain_*.go is restricted to domain_object_io.go", file, importPath)
			}
		}

		ast.Inspect(f, func(n ast.Node) bool {
			id, ok := n.(*ast.Ident)
			if !ok {
				return true
			}
			if forbiddenIdents[id.Name] {
				pos := fset.Position(id.Pos())
				t.Errorf("%s:%d references forbidden transport identifier %q", file, pos.Line, id.Name)
			}
			for _, suffix := range forbiddenSuffixes {
				if strings.HasSuffix(id.Name, suffix) {
					pos := fset.Position(id.Pos())
					t.Errorf("%s:%d references forbidden generated HTTP wrapper type %q", file, pos.Line, id.Name)
				}
			}
			if retiredStorageInterfaces[id.Name] {
				pos := fset.Position(id.Pos())
				t.Errorf("%s:%d references retired storage interface %q", file, pos.Line, id.Name)
			}
			if file != "domain_object_io.go" && restrictedStorageIdents[id.Name] {
				pos := fset.Position(id.Pos())
				t.Errorf("%s:%d references %q directly; ObjectStore access in domain_*.go is restricted to domain_object_io.go", file, pos.Line, id.Name)
			}
			return true
		})
	}
}
