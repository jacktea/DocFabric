package kdoc

import (
	"fmt"
	"strconv"
)

// MaxStructuralNestingDepth is the maximum allowed depth of nested
// structural containers (details, tabs, callout, steps, table, blockquote, columns).
const MaxStructuralNestingDepth = 3

const maxStructuralNestingDepth = MaxStructuralNestingDepth

var structuralContainers = map[string]bool{
	"details":    true,
	"tabs":       true,
	"callout":    true,
	"steps":      true,
	"table":      true,
	"blockquote": true,
	"columns":    true,
}

// IsStructuralContainer reports whether nodeType counts toward structural
// container nesting depth (lists do not increment depth).
func IsStructuralContainer(nodeType string) bool {
	return structuralContainers[nodeType]
}

// nestingIssues enforces the P2-T127 / P2-T145 authoring nesting rules on a
// structurally valid document: no table inside table, no tabs inside tabs,
// no columns inside columns, no columns inside table, and structural container
// depth <= 3 (lists do not increment depth). The stored-content
// ValidateIntegrity layer deliberately excludes these authoring rules so
// historical revisions and publications remain readable.
func nestingIssues(document any) []Issue {
	var issues []Issue
	var walk func(value any, path string, inTable bool, inTabs bool, inColumns bool, depth int)
	walk = func(value any, path string, inTable bool, inTabs bool, inColumns bool, depth int) {
		node, ok := value.(map[string]any)
		if !ok {
			return
		}
		nodeType, _ := node["type"].(string)
		isStructural := structuralContainers[nodeType]
		nextDepth := depth
		if isStructural {
			nextDepth++
		}
		if nodeType == "table" && inTable {
			issues = append(issues, Issue{
				Path:    path,
				Code:    "nested_table",
				Message: "tables cannot be nested inside another table",
			})
		}
		if nodeType == "tabs" && inTabs {
			issues = append(issues, Issue{
				Path:    path,
				Code:    "nested_tabs",
				Message: "tabs cannot be nested inside another tabs block",
			})
		}
		if nodeType == "columns" && inColumns {
			issues = append(issues, Issue{
				Path:    path,
				Code:    "nested_columns",
				Message: "columns cannot be nested inside another columns block",
			})
		}
		if nodeType == "columns" && inTable {
			issues = append(issues, Issue{
				Path:    path,
				Code:    "columns_in_table",
				Message: "columns cannot be nested inside a table",
			})
		}
		if isStructural && nextDepth > maxStructuralNestingDepth {
			issues = append(issues, Issue{
				Path:    path,
				Code:    "max_nesting_depth",
				Message: fmt.Sprintf("structural containers cannot be nested deeper than %d levels", maxStructuralNestingDepth),
			})
		}
		content, ok := node["content"].([]any)
		if !ok {
			return
		}
		nextInTable := inTable || nodeType == "table"
		nextInTabs := inTabs || nodeType == "tabs"
		nextInColumns := inColumns || nodeType == "columns"
		for index, child := range content {
			walk(child, path+"/content/"+strconv.Itoa(index), nextInTable, nextInTabs, nextInColumns, nextDepth)
		}
	}
	walk(document, "", false, false, false, 0)
	return issues
}
