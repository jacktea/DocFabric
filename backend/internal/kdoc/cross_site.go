package kdoc

import "strconv"

// CrossSiteTarget is editorial identity. It has no routing or authorization data.
type CrossSiteTarget struct {
	SiteID     string `json:"siteId"`
	DocumentID string `json:"documentId"`
	BlockID    string `json:"blockId,omitempty"`
}

type CrossSiteLink struct {
	SourceBlockID string
	OccurrenceID  string
	Pointer       string
	ReaderPointer string
	RunCount      int
	Target        CrossSiteTarget
}

func crossSiteTarget(attrs map[string]any) CrossSiteTarget {
	site, _ := attrs["siteId"].(string)
	document, _ := attrs["documentId"].(string)
	block, _ := attrs["blockId"].(string)
	return CrossSiteTarget{SiteID: site, DocumentID: document, BlockID: block}
}

// InspectCrossSiteDocumentLinks enumerates the exact positions in a structurally
// validated body. It groups contiguous runs with the same occurrence and target.
func InspectCrossSiteDocumentLinks(body any) ([]CrossSiteLink, []Issue) {
	var links []CrossSiteLink
	var issues []Issue
	occurrences := map[string]int{}
	var walk func(any, string)
	walk = func(value any, path string) {
		node := value.(map[string]any)
		id, _ := node["id"].(string)
		if node["type"] == "crossSiteDocumentRef" {
			links = append(links, CrossSiteLink{SourceBlockID: id, Pointer: path, ReaderPointer: path,
				Target: crossSiteTarget(node["attrs"].(map[string]any))})
		}
		content, _ := node["content"].([]any)
		previous := ""
		for index, child := range content {
			childPath := path + "/content/" + strconv.Itoa(index)
			marks, _ := child.(map[string]any)["marks"].([]any)
			markIndex, linkCount := -1, 0
			for j, item := range marks {
				mark := item.(map[string]any)
				switch mark["type"] {
				case "link", "documentLink":
					linkCount++
				case "crossSiteDocumentLink":
					linkCount++
					if markIndex < 0 {
						markIndex = j
					}
				}
			}
			occurrence := ""
			if markIndex >= 0 {
				pointer := childPath + "/marks/" + strconv.Itoa(markIndex)
				attrs := marks[markIndex].(map[string]any)["attrs"].(map[string]any)
				occurrence = attrs["occurrenceId"].(string)
				target := crossSiteTarget(attrs)
				if linkCount > 1 {
					issues = append(issues, Issue{pointer, "cross_site_link_overlap", "text cannot carry overlapping links"})
				}
				if seen, ok := occurrences[occurrence]; !ok {
					occurrences[occurrence] = len(links)
					links = append(links, CrossSiteLink{
						SourceBlockID: id, OccurrenceID: occurrence, Pointer: pointer,
						ReaderPointer: childPath, RunCount: 1, Target: target,
					})
				} else if previous != occurrence || links[seen].Target != target {
					issues = append(issues, Issue{pointer + "/attrs/occurrenceId", "cross_site_link_occurrence",
						"cross-site link ID must identify one contiguous range with one target"})
				} else {
					links[seen].RunCount++
				}
			}
			previous = occurrence
			walk(child, childPath)
		}
	}
	walk(body, "")
	return links, issues
}

// ProjectCrossSiteBody derives a text-only V1 view from a validated body.
// The caller owns the returned copy and must keep the original editorial body.
func ProjectCrossSiteBody(body map[string]any) map[string]any {
	var project func(map[string]any) map[string]any
	project = func(node map[string]any) map[string]any {
		if node["type"] == "crossSiteDocumentRef" {
			return map[string]any{"type": "paragraph", "id": node["id"], "content": []any{
				map[string]any{"type": "text", "text": node["attrs"].(map[string]any)["label"]},
			}}
		}
		copyNode := make(map[string]any, len(node))
		for key, value := range node {
			if key != "content" {
				copyNode[key] = copyJSON(value)
			}
		}
		if children, ok := node["content"].([]any); ok {
			content := make([]any, len(children))
			for i, child := range children {
				content[i] = project(child.(map[string]any))
			}
			copyNode["content"] = content
		}
		if old, ok := node["marks"].([]any); ok {
			marks := make([]any, 0, len(old))
			for _, mark := range copyNode["marks"].([]any) {
				if mark.(map[string]any)["type"] != "crossSiteDocumentLink" {
					marks = append(marks, mark)
				}
			}
			if len(old) > 0 && len(marks) == 0 {
				delete(copyNode, "marks")
			} else {
				copyNode["marks"] = marks
			}
		}
		return copyNode
	}
	projected := project(body)
	projected["version"] = float64(1)
	return projected
}

func copyJSON(value any) any {
	switch node := value.(type) {
	case map[string]any:
		out := make(map[string]any, len(node))
		for key, child := range node {
			out[key] = copyJSON(child)
		}
		return out
	case []any:
		out := make([]any, len(node))
		for i, child := range node {
			out[i] = copyJSON(child)
		}
		return out
	default:
		return value
	}
}
