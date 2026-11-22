package kdoc

import "strconv"

// documentRefIssues enforces the P3-T032 authoring rule: a documentRef block
// always identifies the exact target block it excerpts. The structural schema
// keeps blockId optional so older stored bodies stay readable; new writes must
// carry a non-empty blockId through this semantic layer.
func documentRefIssues(document any) []Issue {
	var issues []Issue
	var walk func(any, string)
	walk = func(value any, path string) {
		node, ok := value.(map[string]any)
		if !ok {
			return
		}
		if node["type"] == "documentRef" {
			attrs, _ := node["attrs"].(map[string]any)
			blockID, _ := attrs["blockId"].(string)
			if blockID == "" {
				issues = append(issues, Issue{
					Path:    path + "/attrs/blockId",
					Code:    "document_ref_block_id_required",
					Message: "documentRef must carry a non-empty blockId",
				})
			}
		}
		content, _ := node["content"].([]any)
		for index, child := range content {
			walk(child, path+"/content/"+strconv.Itoa(index))
		}
	}
	walk(document, "")
	return issues
}
