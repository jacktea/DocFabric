package kdoc

import "strconv"

// DocumentLink is one contiguous occurrence in a structurally valid body.
type DocumentLink struct {
	OccurrenceID  string
	SourceBlockID string
	DocumentID    string
	BlockID       string
	Pointer       string
}

// InspectDocumentLinks groups adjacent text runs and reports invalid reuse and
// overlaps. The first mark pointer is local to this exact body.
func InspectDocumentLinks(document any) (map[string]DocumentLink, []Issue) {
	occurrences := map[string]DocumentLink{}
	var issues []Issue
	var walk func(any, string)
	walk = func(value any, path string) {
		node, _ := value.(map[string]any)
		sourceBlockID, _ := node["id"].(string)
		content, _ := node["content"].([]any)
		var previous string
		for i, child := range content {
			childPath := path + "/content/" + strconv.Itoa(i)
			text, _ := child.(map[string]any)
			marks, _ := text["marks"].([]any)
			linkIndex, linkCount := -1, 0
			var attrs map[string]any
			for j, item := range marks {
				mark, _ := item.(map[string]any)
				switch mark["type"] {
				case "link":
					linkCount++
				case "documentLink":
					linkCount++
					if linkIndex == -1 {
						linkIndex = j
						attrs, _ = mark["attrs"].(map[string]any)
					}
				}
			}
			id, _ := attrs["occurrenceId"].(string)
			if sourceBlockID != "" && id != "" {
				pointer := childPath + "/marks/" + strconv.Itoa(linkIndex)
				documentID, _ := attrs["documentId"].(string)
				blockID, _ := attrs["blockId"].(string)
				if linkCount > 1 {
					issues = append(issues, Issue{pointer, "document_link_overlap", "text cannot carry overlapping links"})
				}
				seen, exists := occurrences[id]
				if !exists {
					occurrences[id] = DocumentLink{id, sourceBlockID, documentID, blockID, pointer}
				} else if previous != id || seen.DocumentID != documentID || seen.BlockID != blockID {
					issues = append(issues, Issue{pointer + "/attrs/occurrenceId", "document_link_occurrence", "document link ID must identify one contiguous range with one target"})
				}
			}
			previous = id
			walk(child, childPath)
		}
	}
	walk(document, "")
	return occurrences, issues
}

// ValidForWrite keeps new syntax out of stored content during the read-first
// rollout. The formal validator still accepts it for compatible consumers.
func (v *Validator) ValidForWrite(document any) bool {
	if verdict, _ := v.Validate(document); verdict != VerdictValid {
		return false
	}
	links, _ := InspectDocumentLinks(document)
	return len(links) == 0
}
