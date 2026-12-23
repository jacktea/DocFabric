package core

import (
	"encoding/json"
	"strconv"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/pkg/kdoc"
)

// ValidPublicationDocumentReferences checks the actual immutable build inputs,
// including FAQ bytes already digest-checked by the Worker. It never looks
// up live targets or reuses a UI/preflight verdict.
//
// V2 relaxes the V1 completeness rule: a documentRef excerpt may be
// unavailable and a documentLink may degrade to text, so an absent document
// binding is expected. Bindings that do exist must still resolve exactly.
func ValidPublicationDocumentReferences(raw []byte, files map[string][]byte) bool {
	var manifest map[string]any
	if json.Unmarshal(raw, &manifest) != nil {
		return false
	}
	strict := manifestNumber(manifest, "version") == 1
	closure := publicationHealthClosure(manifest)
	check := func(entry map[string]any, bodyKey, locale string) bool {
		body, _ := entry[bodyKey].(map[string]any)
		if verdict, _ := documentValidator.ValidateIntegrity(body); verdict != kdoc.VerdictValid {
			return false
		}
		bindings, _ := entry["bindings"].(map[string]any)
		return checkFrozenDocumentReferences(closure, body, bindings, locale, strict, func(string, string, coreapi.PublicationHealthReason) {})
	}
	for _, doc := range manifestEntries(manifest["documents"]) {
		locale, _ := manifestLocale(doc)
		if !check(doc, "body", locale) {
			return false
		}
	}
	for _, snippet := range manifestEntries(manifest["snippets"]) {
		locale, _ := snippet["locale"].(string)
		if !check(snippet, "body", locale) {
			return false
		}
	}
	for _, faq := range manifestEntries(manifest["faqs"]) {
		locale, _ := manifestLocale(faq)
		resource, _ := faq["payload"].(map[string]any)
		path, _ := resource["path"].(string)
		var payload map[string]any
		if json.Unmarshal(files[path], &payload) != nil || !check(payload, "answer", locale) {
			return false
		}
	}
	return true
}

// The Worker and frozen audit use the same exact binding checks. Block
// references and inline occurrences have distinct identity spaces. In V2
// (strict=false) a reference without a binding is the expected degradation;
// only malformed, mismatched or orphan bindings are reported.
func checkFrozenDocumentReferences(closure *publicationClosure, body map[string]any, bindings map[string]any, locale string, strict bool, issue func(string, string, coreapi.PublicationHealthReason)) bool {
	type identity struct{ block, occurrence string }
	keyFor := func(block, occurrence string) identity {
		if occurrence != "" {
			return identity{occurrence: occurrence}
		}
		return identity{block: block}
	}
	pins := map[identity]map[string]any{}
	valid := true
	report := func(pointer, target string, reason coreapi.PublicationHealthReason) {
		valid = false
		issue(pointer, target, reason)
	}
	for i, pin := range bindingEntries(bindings, "documents") {
		block, _ := pin["blockId"].(string)
		occurrence, _ := pin["occurrenceId"].(string)
		doc, _ := pin["documentId"].(string)
		key := keyFor(block, occurrence)
		_, hasOccurrence := pin["occurrenceId"]
		if block == "" || (hasOccurrence && occurrence == "") || pins[key] != nil {
			report("/bindings/documents/"+strconv.Itoa(i), doc, coreapi.InvalidDocumentBinding)
			continue
		}
		pins[key] = pin
	}
	for _, ref := range kdocHealthRefs(body) {
		if ref.referenceType != coreapi.HealthReferenceTypeDocumentReference {
			continue
		}
		key := keyFor(ref.blockID, ref.occurrenceID)
		pin := pins[key]
		delete(pins, key)
		pointer := ref.pointer
		if ref.occurrenceID == "" {
			pointer = "/blocks/" + ref.blockID
		}
		if pin == nil {
			if strict {
				report(pointer, ref.targetID, coreapi.InvalidDocumentBinding)
			}
			continue
		}
		if pin["blockId"] != ref.blockID || pin["documentId"] != ref.targetID || pin["targetLocale"] != locale {
			report(pointer, ref.targetID, coreapi.InvalidDocumentBinding)
			continue
		}
		normLocale := normalizeLocale(locale)
		target := closure.documents[normLocale][ref.targetID]
		isNonKdoc := ref.occurrenceID != "" && closure.nonKdocDocs[normLocale][ref.targetID]
		switch {
		case target == nil && !isNonKdoc:
			report(pointer, ref.targetID, coreapi.MissingManifestDocument)
		case target != nil && ref.anchor != "" && !hasBlockId(target, ref.anchor):
			report(pointer, ref.targetID, coreapi.MissingAnchor)
		}
	}
	for _, pin := range pins {
		block, _ := pin["blockId"].(string)
		doc, _ := pin["documentId"].(string)
		report("/blocks/"+block, doc, coreapi.InvalidDocumentBinding)
	}
	return valid
}
