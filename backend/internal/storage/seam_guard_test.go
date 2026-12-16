package storage

import (
	"go/ast"
	"go/parser"
	"go/token"
	"path/filepath"
	"strings"
	"testing"
)

var (
	retiredStorageInterfaceNames = map[string]bool{
		"ObjectStreamStore":     true,
		"ObjectStatStore":       true,
		"ObjectRangeStore":      true,
		"ObjectMultipartStore":  true,
		"objectStatMetaStore":   true,
		"TransferStorage":       true,
		"transferStreamGetter":  true,
		"transferStreamPutter":  true,
		"streamObjectGetter":    true,
		"objectMetaStatter":     true,
		"AssetPreviewStorage":   true,
		"AssetCleanupStorage":   true,
		"DrawingCleanupStorage": true,
		"ObjectDeleteStorage":   true,
		"ObjectStore":           true,
	}

	forbiddenAssertionTypes = map[string]bool{
		"ObjectStreamStore":     true,
		"ObjectStatStore":       true,
		"ObjectRangeStore":      true,
		"ObjectMultipartStore":  true,
		"objectStatMetaStore":   true,
		"TransferStorage":       true,
		"transferStreamGetter":  true,
		"transferStreamPutter":  true,
		"streamObjectGetter":    true,
		"objectMetaStatter":     true,
		"AssetPreviewStorage":   true,
		"AssetCleanupStorage":   true,
		"DrawingCleanupStorage": true,
		"ObjectDeleteStorage":   true,
		"ObjectStore":           true,
		"ObjectDeleter":         true,
		"RangeGetter":           true,
	}

	storageCapabilityMethods = map[string]bool{
		"GetLimited":   true,
		"GetStream":    true,
		"PutStream":    true,
		"GetRange":     true,
		"StatMeta":     true,
		"PutMultipart": true,
	}
)

func collectStorageSeamViolations(fset *token.FileSet, label string, f *ast.File) []string {
	var violations []string
	ast.Inspect(f, func(n ast.Node) bool {
		switch node := n.(type) {
		case *ast.TypeSpec:
			if _, isIface := node.Type.(*ast.InterfaceType); isIface && retiredStorageInterfaceNames[node.Name.Name] {
				pos := fset.Position(node.Pos())
				violations = append(violations, posString(label, pos.Line)+" declares retired storage interface "+node.Name.Name)
			}
		case *ast.TypeAssertExpr:
			if node.Type == nil {
				// Ignore type switches (`x.(type)`).
				return true
			}
			switch ta := node.Type.(type) {
			case *ast.InterfaceType:
				if ta.Methods != nil {
					for _, field := range ta.Methods.List {
						for _, name := range field.Names {
							if storageCapabilityMethods[name.Name] {
								pos := fset.Position(node.Pos())
								violations = append(violations, posString(label, pos.Line)+" probes storage capability method "+name.Name+" via inline type assertion")
							}
						}
					}
				}
			case *ast.Ident:
				if forbiddenAssertionTypes[ta.Name] {
					pos := fset.Position(node.Pos())
					violations = append(violations, posString(label, pos.Line)+" asserts storage interface "+ta.Name)
				}
			case *ast.SelectorExpr:
				if forbiddenAssertionTypes[ta.Sel.Name] {
					pos := fset.Position(node.Pos())
					violations = append(violations, posString(label, pos.Line)+" asserts storage interface "+ta.Sel.Name)
				}
			}
		}
		return true
	})
	return violations
}

func posString(label string, line int) string {
	return label + ":" + stringInt(line)
}

func stringInt(v int) string {
	if v == 0 {
		return "0"
	}
	var buf [20]byte
	i := len(buf)
	for v > 0 {
		i--
		buf[i] = byte('0' + v%10)
		v /= 10
	}
	return string(buf[i:])
}

func TestStorageInterfaceSeamGuard(t *testing.T) {
	dirs := []string{
		filepath.Join("..", "core"),
		filepath.Join("..", "transfer", "source"),
		filepath.Join("..", "worker"),
	}

	fset := token.NewFileSet()
	checkedFiles := 0
	for _, dir := range dirs {
		matches, err := filepath.Glob(filepath.Join(dir, "*.go"))
		if err != nil {
			t.Fatalf("glob %s: %v", dir, err)
		}
		var prodCount int
		for _, path := range matches {
			if strings.HasSuffix(path, "_test.go") {
				continue
			}
			prodCount++
			checkedFiles++
			f, err := parser.ParseFile(fset, path, nil, 0)
			if err != nil {
				t.Fatalf("parse %s: %v", path, err)
			}
			for _, v := range collectStorageSeamViolations(fset, filepath.ToSlash(path), f) {
				t.Error(v)
			}
		}
		if prodCount == 0 {
			t.Fatalf("expected at least one non-test Go file in %s", dir)
		}
	}
	if checkedFiles == 0 {
		t.Fatal("expected to inspect production Go files")
	}

	t.Run("negative_self_check", func(t *testing.T) {
		fset := token.NewFileSet()
		badSrc := `package fake
type TransferStorage interface{ Key(string) string }
func probe(s any) {
	_, _ = s.(interface{ GetStream(any, string, int64) (any, error) })
	_, _ = s.(storage.RangeGetter)
	_, _ = s.(ObjectStreamStore)
}
`
		f, err := parser.ParseFile(fset, "bad.go", badSrc, 0)
		if err != nil {
			t.Fatalf("parse synthetic source: %v", err)
		}
		got := collectStorageSeamViolations(fset, "bad.go", f)
		if len(got) != 4 {
			t.Fatalf("expected 4 violations in negative self check, got %d: %v", len(got), got)
		}
	})
}
