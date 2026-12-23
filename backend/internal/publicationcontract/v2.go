// Package publicationcontract owns the Go-side snapshot-integrity checks for
// the frozen Publication Manifest. V1 keeps its historical completeness rule
// in the Core package; this package implements the V2 excerpt closure that the
// Worker must verify before any artifact is stored.
package publicationcontract

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"

	"github.com/jacktea/DocFabric/pkg/kdoc"
)

var formal = kdoc.NewFormal()

var bindingBlockTypes = map[string]bool{
	"image": true, "attachment": true, "snippetRef": true,
	"documentRef": true, "apiRef": true, "embed": true, "drawingBlock": true,
}

type documentRef struct {
	sourceKind string
	sourceID   string
	locale     string
	pointer    string
	documentID string
	blockID    string
}

func documentRefKey(id, locale string) string { return id + "\x00" + locale }

type documentBinding struct {
	blockID, occurrenceID, documentID, targetLocale string
}

// ValidateV2 checks one V2 manifest and its FAQ payload bytes. Every
// documentRef in the manifest documents and snippets must own exactly one
// frozen excerpt; every available excerpt must match that reference identity,
// use a configured target locale and carry valid, binding-free KDoc. Bindings
// that exist must resolve the exact frozen dependency. Dangling document links
// and unavailable excerpts are valid degradation, not errors.
func ValidateV2(raw []byte, files map[string][]byte) error {
	var manifest map[string]any
	if err := json.Unmarshal(raw, &manifest); err != nil {
		return fmt.Errorf("publication manifest is not JSON: %w", err)
	}
	if text(manifest["schema"]) != "publication" || number(manifest["version"]) != 2 {
		return fmt.Errorf("publication manifest is not version 2")
	}
	locales := object(manifest["locales"])
	targets := stringSet(locales["targets"])
	if len(targets) == 0 {
		return fmt.Errorf("publication manifest has no target locales")
	}
	documents := objects(manifest["documents"])
	snippets := objects(manifest["snippets"])
	faqs := objects(manifest["faqs"])
	apis := objects(manifest["apis"])
	assets := objects(manifest["assets"])
	if manifest["documents"] == nil || manifest["snippets"] == nil || manifest["faqs"] == nil ||
		manifest["apis"] == nil || manifest["assets"] == nil || manifest["excerpts"] == nil {
		return fmt.Errorf("publication manifest is missing a required top-level array")
	}

	documentLocales := map[string]map[string]bool{}
	documentBodies := map[string]map[string]map[string]any{}
	for _, entry := range documents {
		locale := object(entry["locale"])
		documentID := text(entry["documentId"])
		if locale == nil || !targets[text(locale["target"])] {
			return fmt.Errorf("document %q carries an unconfigured target locale", documentID)
		}
		if documentLocales[documentID] == nil {
			documentLocales[documentID] = map[string]bool{}
			documentBodies[documentID] = map[string]map[string]any{}
		}
		documentLocales[documentID][text(locale["target"])] = true
		documentBodies[documentID][text(locale["target"])] = object(entry["body"])
	}
	snippetKeys := map[string]bool{}
	for _, entry := range snippets {
		snippetKeys[snippetKey(text(entry["snippetId"]), number(entry["revision"]), text(entry["locale"]))] = true
	}
	assetKeys := map[string]bool{}
	for _, entry := range assets {
		assetKeys[text(entry["assetId"])+"/"+strconv.FormatInt(number(entry["version"]), 10)] = true
	}
	apiKeys := map[string]bool{}
	for _, entry := range apis {
		apiKeys[text(entry["apiDefinitionId"])+"/"+strconv.FormatInt(number(entry["definitionRevision"]), 10)+"/"+text(object(entry["locale"])["target"])] = true
	}

	refs := map[string]documentRef{}
	refOrder := []string{}
	collect := func(sourceKind, sourceID, sourceLocale string, body map[string]any) error {
		if verdict, issues := formal.ValidateIntegrity(body); verdict != kdoc.VerdictValid {
			return fmt.Errorf("%s %q body is not valid KDoc: %v", sourceKind, sourceID, issues)
		}
		if !targets[sourceLocale] {
			return fmt.Errorf("%s %q carries an unconfigured source locale %q", sourceKind, sourceID, sourceLocale)
		}
		for _, node := range walkDocumentRefs(body) {
			id := text(node["id"])
			if id == "" {
				return fmt.Errorf("%s %q has a documentRef without a stable block id", sourceKind, sourceID)
			}
			key := documentRefKey(id, sourceLocale)
			if _, duplicate := refs[key]; duplicate {
				return fmt.Errorf("documentRef source block id %q is not unique per source locale", id)
			}
			attrs := object(node["attrs"])
			refs[key] = documentRef{
				sourceKind: sourceKind, sourceID: sourceID, locale: sourceLocale,
				documentID: text(attrs["documentId"]), blockID: text(attrs["blockId"]),
			}
			refOrder = append(refOrder, key)
		}
		return nil
	}
	for _, entry := range documents {
		body := object(entry["body"])
		if body == nil {
			return fmt.Errorf("document %q has no body", text(entry["documentId"]))
		}
		if err := collect("document", text(entry["documentId"]), text(object(entry["locale"])["target"]), body); err != nil {
			return err
		}
	}
	for _, entry := range snippets {
		body := object(entry["body"])
		if body == nil {
			return fmt.Errorf("snippet %q has no body", text(entry["snippetId"]))
		}
		if err := collect("snippet", text(entry["snippetId"]), text(entry["locale"]), body); err != nil {
			return err
		}
	}

	covered := map[string]bool{}
	for _, entry := range objects(manifest["excerpts"]) {
		sourceBlockID := text(entry["sourceBlockId"])
		refKey := ""
		if sourceLocale := text(entry["sourceLocale"]); sourceLocale != "" {
			refKey = documentRefKey(sourceBlockID, sourceLocale)
		} else {
			matches := []string{}
			for key := range refs {
				if strings.HasPrefix(key, sourceBlockID+"\x00") {
					matches = append(matches, key)
				}
			}
			switch len(matches) {
			case 0:
				return fmt.Errorf("excerpt %q does not name a manifest documentRef", sourceBlockID)
			case 1:
				refKey = matches[0]
			default:
				return fmt.Errorf("excerpt %q must name its source locale when the block is frozen for several locales", sourceBlockID)
			}
		}
		ref, known := refs[refKey]
		if !known {
			return fmt.Errorf("excerpt %q does not name a manifest documentRef", sourceBlockID)
		}
		if covered[refKey] {
			return fmt.Errorf("excerpt %q@%s appears more than once", sourceBlockID, ref.locale)
		}
		covered[refKey] = true
		if locale := text(entry["sourceLocale"]); locale != "" && locale != ref.locale {
			return fmt.Errorf("excerpt %q source locale does not match its documentRef entry", sourceBlockID)
		}
		available, _ := entry["available"].(bool)
		if !available {
			if entry["target"] != nil {
				return fmt.Errorf("unavailable excerpt %q carries a target", sourceBlockID)
			}
			continue
		}
		target := object(entry["target"])
		if target == nil {
			return fmt.Errorf("available excerpt %q has no target", sourceBlockID)
		}
		if text(target["documentId"]) != ref.documentID || text(target["blockId"]) != ref.blockID {
			return fmt.Errorf("excerpt %q target does not match its documentRef identity", sourceBlockID)
		}
		if number(target["revision"]) < 1 || text(target["title"]) == "" {
			return fmt.Errorf("excerpt %q target is missing a revision or title", sourceBlockID)
		}
		locale := object(target["locale"])
		if locale == nil || !targets[text(locale["target"])] {
			return fmt.Errorf("excerpt %q locale is not a configured target", sourceBlockID)
		}
		if text(locale["target"]) != ref.locale {
			return fmt.Errorf("excerpt %q must freeze the source document's target locale", sourceBlockID)
		}
		if fallback, _ := locale["fallback"].(bool); fallback || text(locale["target"]) != text(locale["actual"]) {
			return fmt.Errorf("excerpt %q must freeze the exact target locale without fallback", sourceBlockID)
		}
		content, _ := target["content"].([]any)
		if len(content) == 0 {
			return fmt.Errorf("excerpt %q has no frozen content", sourceBlockID)
		}
		for _, item := range content {
			block, _ := item.(map[string]any)
			if block == nil || containsBindingBlock(block) {
				return fmt.Errorf("excerpt %q content is not text-only KDoc", sourceBlockID)
			}
		}
		frozen := map[string]any{"schema": "kdoc", "version": float64(1), "type": "document", "content": content}
		if verdict, issues := formal.ValidateIntegrity(frozen); verdict != kdoc.VerdictValid {
			return fmt.Errorf("excerpt %q content is not valid KDoc: %v", sourceBlockID, issues)
		}
	}
	for _, refKey := range refOrder {
		if !covered[refKey] {
			ref := refs[refKey]
			return fmt.Errorf("documentRef %q@%s has no excerpt", ref.documentID, ref.locale)
		}
	}

	for _, entry := range documents {
		locale := text(object(entry["locale"])["target"])
		body := object(entry["body"])
		if err := validateEntryBindings(body, object(entry["bindings"]), locale, documentLocales, documentBodies, snippetKeys, assetKeys, apiKeys, nil); err != nil {
			return fmt.Errorf("document %q: %w", text(entry["documentId"]), err)
		}
	}
	for _, entry := range snippets {
		locale := text(entry["locale"])
		if err := validateEntryBindings(object(entry["body"]), object(entry["bindings"]), locale, documentLocales, documentBodies, snippetKeys, assetKeys, apiKeys, nil); err != nil {
			return fmt.Errorf("snippet %q: %w", text(entry["snippetId"]), err)
		}
	}
	for _, entry := range faqs {
		locale := text(object(entry["locale"])["target"])
		resource := object(entry["payload"])
		path := text(resource["path"])
		rawPayload, ok := files[path]
		if !ok {
			return fmt.Errorf("FAQ %q payload %q is missing", text(entry["faqId"]), path)
		}
		var payload map[string]any
		if json.Unmarshal(rawPayload, &payload) != nil {
			return fmt.Errorf("FAQ %q payload is not JSON", text(entry["faqId"]))
		}
		if text(payload["schema"]) != "faq-payload" || number(payload["version"]) != 1 {
			return fmt.Errorf("FAQ %q payload is not a V1 faq-payload", text(entry["faqId"]))
		}
		answer := object(payload["answer"])
		if answer == nil {
			return fmt.Errorf("FAQ %q payload has no answer", text(entry["faqId"]))
		}
		if verdict, issues := formal.ValidateIntegrity(answer); verdict != kdoc.VerdictValid {
			return fmt.Errorf("FAQ %q answer is not valid KDoc: %v", text(entry["faqId"]), issues)
		}
		if err := validateEntryBindings(answer, object(payload["bindings"]), locale, documentLocales, documentBodies, snippetKeys, assetKeys, apiKeys, nil); err != nil {
			return fmt.Errorf("FAQ %q: %w", text(entry["faqId"]), err)
		}
	}
	return nil
}

// validateEntryBindings verifies that every existing binding resolves an exact
// frozen dependency. References without bindings are valid in V2.
func validateEntryBindings(body, bindings map[string]any, locale string, documentLocales map[string]map[string]bool, documentBodies map[string]map[string]map[string]any, snippetKeys, assetKeys, apiKeys, drawingKeys map[string]bool) error {
	return validateEntryBindingsWithTargets(body, bindings, locale, documentLocales, nil, documentBodies, snippetKeys, assetKeys, apiKeys, drawingKeys)
}

func validateEntryBindingsWithTargets(body, bindings map[string]any, locale string, documentLocales, nonKdocLocales map[string]map[string]bool, documentBodies map[string]map[string]map[string]any, snippetKeys, assetKeys, apiKeys, drawingKeys map[string]bool) error {
	if bindings == nil {
		return nil
	}
	references := map[string]map[string]any{}
	occurrences := map[string]map[string]any{}
	for _, ref := range walkDocumentRefs(body) {
		references[text(ref["id"])] = ref
	}
	if links, _ := kdoc.InspectDocumentLinks(body); links != nil {
		for occurrenceID, link := range links {
			occurrences[occurrenceID] = map[string]any{
				"documentId": link.DocumentID, "blockId": link.BlockID,
				"block": link.SourceBlockID, "occurrence": occurrenceID,
			}
		}
	}
	seen := map[string]bool{}
	for i, binding := range objects(bindings["documents"]) {
		blockID := text(binding["blockId"])
		occurrenceID := text(binding["occurrenceId"])
		documentID := text(binding["documentId"])
		targetLocale := text(binding["targetLocale"])
		key := blockID + "\x00" + occurrenceID
		if blockID == "" || documentID == "" || seen[key] {
			return fmt.Errorf("document binding %d is malformed or duplicated", i)
		}
		seen[key] = true
		if targetLocale != locale {
			return fmt.Errorf("document binding %d target locale does not match its source", i)
		}
		isKdoc := documentLocales[documentID][targetLocale]
		isNonKdoc := occurrenceID != "" && nonKdocLocales != nil && nonKdocLocales[documentID][targetLocale]
		if !isKdoc && !isNonKdoc {
			return fmt.Errorf("document binding %d target is absent from the snapshot", i)
		}
		var anchor string
		if occurrenceID != "" {
			ref := occurrences[occurrenceID]
			if ref == nil || text(ref["documentId"]) != documentID {
				return fmt.Errorf("document binding %d does not match an inline occurrence", i)
			}
			anchor = text(ref["blockId"])
			if text(ref["block"]) != blockID {
				return fmt.Errorf("document binding %d source block does not match its occurrence", i)
			}
		} else {
			ref := references[blockID]
			if ref == nil {
				return fmt.Errorf("document binding %d does not match a documentRef block", i)
			}
			attrs := object(ref["attrs"])
			if text(attrs["documentId"]) != documentID {
				return fmt.Errorf("document binding %d does not match its documentRef target", i)
			}
			anchor = text(attrs["blockId"])
		}
		if isKdoc && anchor != "" && !bodyHasBlock(documentBodies[documentID][targetLocale], anchor) {
			return fmt.Errorf("document binding %d anchor is absent from the frozen target", i)
		}
	}
	for i, binding := range objects(bindings["snippets"]) {
		key := snippetKey(text(binding["snippetId"]), number(binding["revision"]), text(binding["locale"]))
		if text(binding["blockId"]) == "" || !snippetKeys[key] {
			return fmt.Errorf("snippet binding %d does not resolve an exact frozen revision", i)
		}
	}
	for i, binding := range objects(bindings["assets"]) {
		key := text(binding["assetId"]) + "/" + strconv.FormatInt(number(binding["version"]), 10)
		if text(binding["blockId"]) == "" || !assetKeys[key] {
			return fmt.Errorf("asset binding %d does not resolve an exact frozen version", i)
		}
	}
	for i, binding := range objects(bindings["apis"]) {
		key := text(binding["apiDefinitionId"]) + "/" + strconv.FormatInt(number(binding["definitionRevision"]), 10) + "/" + text(binding["targetLocale"])
		if text(binding["blockId"]) == "" || !apiKeys[key] {
			return fmt.Errorf("API binding %d does not resolve an exact frozen revision", i)
		}
	}
	if rawDrawings, hasDrawings := bindings["drawings"]; hasDrawings {
		drawingItems, ok := rawDrawings.([]any)
		if !ok {
			return fmt.Errorf("drawing bindings must be an array")
		}
		drawingBlocks := map[string]map[string]any{}
		for _, node := range walkDrawingBlocks(body) {
			drawingBlocks[text(node["id"])] = node
		}
		for i, rawItem := range drawingItems {
			binding, ok := rawItem.(map[string]any)
			if !ok {
				return fmt.Errorf("drawing binding %d must be an object", i)
			}
			for key := range binding {
				if key != "blockId" && key != "drawingId" && key != "version" && key != "title" {
					return fmt.Errorf("drawing binding %d contains unexpected field %q", i, key)
				}
			}
			blockID := text(binding["blockId"])
			drawingID := text(binding["drawingId"])
			version := number(binding["version"])
			if !v3IDPattern.MatchString(blockID) || !v3IDPattern.MatchString(drawingID) || version < 1 {
				return fmt.Errorf("drawing binding %d is malformed", i)
			}
			if rawTitle, hasTitle := binding["title"]; hasTitle {
				titleStr, ok := rawTitle.(string)
				if !ok || len([]rune(titleStr)) > 200 {
					return fmt.Errorf("drawing binding %d title is invalid", i)
				}
			}
			block := drawingBlocks[blockID]
			if block == nil {
				return fmt.Errorf("drawing binding %d does not match a drawingBlock", i)
			}
			attrs := object(block["attrs"])
			if text(attrs["drawingId"]) != drawingID || number(attrs["version"]) != version {
				return fmt.Errorf("drawing binding %d does not match its drawingBlock attrs", i)
			}
			key := drawingID + "/" + strconv.FormatInt(version, 10)
			if !drawingKeys[key] {
				return fmt.Errorf("drawing binding %d does not resolve an exact frozen version", i)
			}
		}
	}
	return nil
}

func bodyHasBlock(body map[string]any, id string) bool {
	if body == nil {
		return false
	}
	var walk func(node map[string]any) bool
	walk = func(node map[string]any) bool {
		if text(node["id"]) == id && text(node["type"]) != "text" {
			return true
		}
		for _, child := range array(node["content"]) {
			if nested, ok := child.(map[string]any); ok && walk(nested) {
				return true
			}
		}
		return false
	}
	return walk(body)
}

func containsBindingBlock(node map[string]any) bool {
	if bindingBlockTypes[text(node["type"])] {
		return true
	}
	for _, child := range array(node["content"]) {
		if nested, ok := child.(map[string]any); ok && containsBindingBlock(nested) {
			return true
		}
	}
	return false
}

func walkDocumentRefs(body map[string]any) []map[string]any {
	return walkBlocksByType(body, "documentRef")
}

func walkDrawingBlocks(body map[string]any) []map[string]any {
	return walkBlocksByType(body, "drawingBlock")
}

func walkBlocksByType(body map[string]any, blockType string) []map[string]any {
	out := []map[string]any{}
	var walk func(node map[string]any)
	walk = func(node map[string]any) {
		if text(node["type"]) == blockType {
			out = append(out, node)
		}
		for _, child := range array(node["content"]) {
			if nested, ok := child.(map[string]any); ok {
				walk(nested)
			}
		}
	}
	walk(body)
	return out
}

func snippetKey(id string, revision int64, locale string) string {
	return id + "\x00" + strconv.FormatInt(revision, 10) + "\x00" + locale
}

func object(value any) map[string]any {
	typed, _ := value.(map[string]any)
	return typed
}

func array(value any) []any {
	typed, _ := value.([]any)
	return typed
}

func objects(value any) []map[string]any {
	items := array(value)
	out := make([]map[string]any, 0, len(items))
	for _, item := range items {
		if entry, ok := item.(map[string]any); ok {
			out = append(out, entry)
		}
	}
	return out
}

func text(value any) string {
	typed, _ := value.(string)
	return typed
}

func number(value any) int64 {
	switch typed := value.(type) {
	case float64:
		return int64(typed)
	case json.Number:
		parsed, _ := typed.Int64()
		return parsed
	case int64:
		return typed
	case int:
		return int64(typed)
	}
	return 0
}

func stringSet(value any) map[string]bool {
	out := map[string]bool{}
	for _, item := range array(value) {
		out[text(item)] = true
	}
	return out
}
