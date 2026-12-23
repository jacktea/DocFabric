package publicationcontract

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jacktea/DocFabric/pkg/kdoc"
)

var v3ManifestKeys = []string{
	"schema", "version", "publicationId", "site", "theme", "locales",
	"navigation", "documents", "snippets", "faqs", "apis", "assets",
	"resolution", "excerpts",
}

var v3ManifestKeySet = func() map[string]bool {
	set := make(map[string]bool, len(v3ManifestKeys)+4)
	for _, k := range v3ManifestKeys {
		set[k] = true
	}
	set["drawings"] = true
	set["files"] = true
	set["boards"] = true
	// Optional ADR-068 timestamp anchor for sitemap.xml <lastmod>. Historical
	// snapshots without it stay valid.
	set["generatedAt"] = true
	return set
}()

var v3FaqPayloadKeys = []string{
	"schema", "version", "projectId", "faqId", "revision", "locale",
	"question", "audience", "answer", "bindings", "categories",
}

var v3FaqPayloadKeySet = func() map[string]bool {
	set := make(map[string]bool, len(v3FaqPayloadKeys))
	for _, k := range v3FaqPayloadKeys {
		set[k] = true
	}
	return set
}()

// ValidateV3 checks one V3 manifest and its FAQ payload (plus any staged
// asset/API resource) bytes. Unlike V2, V3 enforces the closed top-level V3
// manifest and FAQ Payload V3 envelopes (rejecting productVersion and
// applicableProductVersionIds), checks resource digest consistency, and preserves
// the frozen excerpt closure and binding checks.
func ValidateV3(raw []byte, files map[string][]byte) error {
	var manifest map[string]any
	if err := json.Unmarshal(raw, &manifest); err != nil {
		return fmt.Errorf("publication manifest is not JSON: %w", err)
	}
	targets, projectID, err := validateV3Envelope(manifest)
	if err != nil {
		return err
	}

	documents := objects(manifest["documents"])
	snippets := objects(manifest["snippets"])
	faqs := objects(manifest["faqs"])
	apis := objects(manifest["apis"])
	assets := objects(manifest["assets"])
	var drawings []map[string]any
	if rawDrawings, hasDrawings := manifest["drawings"]; hasDrawings {
		items, ok := rawDrawings.([]any)
		if !ok {
			return fmt.Errorf("publication V3 manifest field \"drawings\" is not an array")
		}
		for i, item := range items {
			entry, ok := item.(map[string]any)
			if !ok {
				return fmt.Errorf("drawing %d must be an object", i)
			}
			drawings = append(drawings, entry)
		}
	}
	var fileEntries []map[string]any
	if rawFiles, hasFiles := manifest["files"]; hasFiles {
		items, ok := rawFiles.([]any)
		if !ok {
			return fmt.Errorf("publication V3 manifest field \"files\" is not an array")
		}
		for i, item := range items {
			entry, ok := item.(map[string]any)
			if !ok {
				return fmt.Errorf("file %d must be an object", i)
			}
			fileEntries = append(fileEntries, entry)
		}
	}
	var boardEntries []map[string]any
	if rawBoards, hasBoards := manifest["boards"]; hasBoards {
		items, ok := rawBoards.([]any)
		if !ok {
			return fmt.Errorf("publication V3 manifest field \"boards\" is not an array")
		}
		for i, item := range items {
			entry, ok := item.(map[string]any)
			if !ok {
				return fmt.Errorf("board %d must be an object", i)
			}
			boardEntries = append(boardEntries, entry)
		}
	}

	documentLocales := map[string]map[string]bool{}
	documentBodies := map[string]map[string]map[string]any{}
	for _, entry := range documents {
		locale := object(entry["locale"])
		documentID := text(entry["documentId"])
		targetLocale := text(locale["target"])
		if locale == nil || !targets[targetLocale] {
			return fmt.Errorf("document %q carries an unconfigured target locale", documentID)
		}
		if documentLocales[documentID] == nil {
			documentLocales[documentID] = map[string]bool{}
			documentBodies[documentID] = map[string]map[string]any{}
		}
		documentLocales[documentID][targetLocale] = true
		documentBodies[documentID][targetLocale] = object(entry["body"])
	}

	snippetKeys := map[string]bool{}
	for _, entry := range snippets {
		snippetKeys[snippetKey(text(entry["snippetId"]), number(entry["revision"]), text(entry["locale"]))] = true
	}
	assetKeys := map[string]bool{}
	assetPaths := map[string]string{}
	allowedAssetKeys := map[string]bool{
		"assetId": true, "version": true, "resource": true, "defaultAltText": true,
		"name": true, "byteSize": true,
	}
	for i, entry := range assets {
		if err := validateV3ClosedKeys(entry, allowedAssetKeys, fmt.Sprintf("assets[%d]", i)); err != nil {
			return err
		}
		if rawName, hasName := entry["name"]; hasName {
			name, ok := rawName.(string)
			if !ok || name == "" {
				return fmt.Errorf("asset %d has invalid name", i)
			}
		}
		if rawSize, hasSize := entry["byteSize"]; hasSize {
			sizeVal, ok := rawSize.(float64)
			if !ok || sizeVal < 0 || sizeVal != float64(int64(sizeVal)) {
				return fmt.Errorf("asset %d has invalid byteSize", i)
			}
		}
		key := text(entry["assetId"]) + "/" + strconv.FormatInt(number(entry["version"]), 10)
		assetKeys[key] = true
		if res := object(entry["resource"]); res != nil {
			assetPaths[key] = text(res["path"])
		}
	}
	if err := validateV3Theme(object(manifest["theme"]), assetPaths); err != nil {
		return err
	}
	apiKeys := map[string]bool{}
	for _, entry := range apis {
		apiKeys[text(entry["apiDefinitionId"])+"/"+strconv.FormatInt(number(entry["definitionRevision"]), 10)+"/"+text(object(entry["locale"])["target"])] = true
	}
	drawingKeys := map[string]bool{}
	for i, entry := range drawings {
		if err := validateV3ClosedKeys(entry, map[string]bool{"drawingId": true, "version": true, "resource": true}, fmt.Sprintf("drawings[%d]", i)); err != nil {
			return err
		}
		drawingID := text(entry["drawingId"])
		ver := number(entry["version"])
		if !v3IDPattern.MatchString(drawingID) || ver < 1 {
			return fmt.Errorf("drawing %d has invalid identity or version", i)
		}
		key := drawingID + "/" + strconv.FormatInt(ver, 10)
		if drawingKeys[key] {
			return fmt.Errorf("duplicate drawing snapshot identity %q", key)
		}
		drawingKeys[key] = true
	}

	nonKdocLocales := map[string]map[string]bool{}
	seenNonKdocFile := map[string]bool{}
	seenNonKdocBoard := map[string]bool{}
	allowedFileKeys := map[string]bool{
		"documentId": true, "spaceId": true, "version": true, "locale": true,
		"audience": true, "title": true, "description": true, "route": true,
		"originalFilename": true, "extension": true, "mediaType": true,
		"byteSize": true, "previewKind": true, "resource": true,
	}
	allowedBoardKeys := map[string]bool{
		"documentId": true, "spaceId": true, "version": true,
		"drawingId": true, "drawingVersion": true, "locale": true,
		"audience": true, "title": true, "description": true, "route": true,
		"extractedText": true, "svg": true, "png": true,
	}
	for i, entry := range fileEntries {
		if err := validateV3ClosedKeys(entry, allowedFileKeys, fmt.Sprintf("files[%d]", i)); err != nil {
			return err
		}
		for _, req := range []string{"documentId", "spaceId", "version", "locale", "audience", "title", "description", "route", "originalFilename", "extension", "mediaType", "byteSize", "previewKind", "resource"} {
			if _, ok := entry[req]; !ok {
				return fmt.Errorf("file %d missing required field %q", i, req)
			}
		}
		docID := text(entry["documentId"])
		spaceID := text(entry["spaceId"])
		ver := number(entry["version"])
		loc := object(entry["locale"])
		targetLocale := text(loc["target"])
		if !v3IDPattern.MatchString(docID) || !v3IDPattern.MatchString(spaceID) || ver < 1 {
			return fmt.Errorf("file %d has invalid identity or version", i)
		}
		if loc == nil || !targets[targetLocale] {
			return fmt.Errorf("file %q carries an unconfigured target locale", docID)
		}
		dupKey := docID + "\x00" + targetLocale
		if seenNonKdocFile[dupKey] {
			return fmt.Errorf("duplicate file snapshot identity %q", dupKey)
		}
		seenNonKdocFile[dupKey] = true
		pk := text(entry["previewKind"])
		if pk != "pdf" && pk != "image" && pk != "text" && pk != "download" {
			return fmt.Errorf("file %q has invalid previewKind %q", docID, pk)
		}
		if sizeVal, ok := entry["byteSize"].(float64); !ok || sizeVal < 1 || sizeVal != float64(int64(sizeVal)) {
			return fmt.Errorf("file %q has invalid byteSize", docID)
		}
		if text(entry["title"]) == "" || text(entry["originalFilename"]) == "" || text(entry["mediaType"]) == "" || text(entry["route"]) == "" {
			return fmt.Errorf("file %q has empty required metadata", docID)
		}
		if nonKdocLocales[docID] == nil {
			nonKdocLocales[docID] = map[string]bool{}
		}
		nonKdocLocales[docID][targetLocale] = true
	}
	for i, entry := range boardEntries {
		if err := validateV3ClosedKeys(entry, allowedBoardKeys, fmt.Sprintf("boards[%d]", i)); err != nil {
			return err
		}
		for _, req := range []string{"documentId", "spaceId", "version", "drawingId", "drawingVersion", "locale", "audience", "title", "description", "route", "svg"} {
			if _, ok := entry[req]; !ok {
				return fmt.Errorf("board %d missing required field %q", i, req)
			}
		}
		docID := text(entry["documentId"])
		spaceID := text(entry["spaceId"])
		drawingID := text(entry["drawingId"])
		ver := number(entry["version"])
		drawingVer := number(entry["drawingVersion"])
		loc := object(entry["locale"])
		targetLocale := text(loc["target"])
		if !v3IDPattern.MatchString(docID) || !v3IDPattern.MatchString(spaceID) || !v3IDPattern.MatchString(drawingID) || ver < 1 || drawingVer < 1 {
			return fmt.Errorf("board %d has invalid identity or version", i)
		}
		if loc == nil || !targets[targetLocale] {
			return fmt.Errorf("board %q carries an unconfigured target locale", docID)
		}
		dupKey := docID + "\x00" + targetLocale
		if seenNonKdocBoard[dupKey] {
			return fmt.Errorf("duplicate board snapshot identity %q", dupKey)
		}
		seenNonKdocBoard[dupKey] = true
		if text(entry["title"]) == "" || text(entry["route"]) == "" {
			return fmt.Errorf("board %q has empty required metadata", docID)
		}
		if rawExt, hasExt := entry["extractedText"]; hasExt {
			if _, ok := rawExt.(string); !ok {
				return fmt.Errorf("board %q extractedText must be a string", docID)
			}
		}
		if nonKdocLocales[docID] == nil {
			nonKdocLocales[docID] = map[string]bool{}
		}
		nonKdocLocales[docID][targetLocale] = true
	}

	if err := validateV3Resources(assets, drawings, fileEntries, boardEntries, faqs, apis, files); err != nil {
		return err
	}

	refs, refOrder, err := collectV3DocumentRefs(documents, snippets, targets)
	if err != nil {
		return err
	}
	if err := validateV3Excerpts(objects(manifest["excerpts"]), refs, refOrder, targets); err != nil {
		return err
	}

	for _, entry := range documents {
		locale := text(object(entry["locale"])["target"])
		if err := validateEntryBindingsWithTargets(object(entry["body"]), object(entry["bindings"]), locale, documentLocales, nonKdocLocales, documentBodies, snippetKeys, assetKeys, apiKeys, drawingKeys); err != nil {
			return fmt.Errorf("document %q: %w", text(entry["documentId"]), err)
		}
	}
	for _, entry := range snippets {
		locale := text(entry["locale"])
		if err := validateEntryBindingsWithTargets(object(entry["body"]), object(entry["bindings"]), locale, documentLocales, nonKdocLocales, documentBodies, snippetKeys, assetKeys, apiKeys, drawingKeys); err != nil {
			return fmt.Errorf("snippet %q: %w", text(entry["snippetId"]), err)
		}
	}
	return validateV3Faqs(faqs, projectID, files, documentLocales, nonKdocLocales, documentBodies, snippetKeys, assetKeys, apiKeys, drawingKeys)
}

func validateV3Envelope(manifest map[string]any) (map[string]bool, string, error) {
	if _, has := manifest["productVersion"]; has {
		return nil, "", fmt.Errorf("publication V3 manifest must not contain productVersion")
	}
	if text(manifest["schema"]) != "publication" {
		return nil, "", fmt.Errorf("publication manifest schema is not publication")
	}
	v, ok := manifest["version"].(float64)
	if !ok || v != 3 {
		return nil, "", fmt.Errorf("publication manifest is not version 3")
	}
	for _, key := range v3ManifestKeys {
		if _, present := manifest[key]; !present {
			return nil, "", fmt.Errorf("publication V3 manifest missing required field %q", key)
		}
	}
	for key := range manifest {
		if !v3ManifestKeySet[key] {
			return nil, "", fmt.Errorf("publication V3 manifest contains unexpected field %q", key)
		}
	}
	if text(manifest["publicationId"]) == "" {
		return nil, "", fmt.Errorf("publication V3 manifest has empty publicationId")
	}
	if rawGeneratedAt, has := manifest["generatedAt"]; has {
		generatedAt, ok := rawGeneratedAt.(string)
		if !ok {
			return nil, "", fmt.Errorf("publication V3 manifest generatedAt is not a string")
		}
		if _, err := time.Parse(time.RFC3339, generatedAt); err != nil {
			return nil, "", fmt.Errorf("publication V3 manifest generatedAt is not RFC3339")
		}
	}
	site := object(manifest["site"])
	projectID := text(site["projectId"])
	if site == nil || text(site["siteId"]) == "" || projectID == "" {
		return nil, "", fmt.Errorf("publication V3 manifest has invalid site")
	}
	if object(manifest["theme"]) == nil || object(manifest["resolution"]) == nil {
		return nil, "", fmt.Errorf("publication V3 manifest has invalid theme or resolution")
	}
	for _, arrayKey := range []string{"navigation", "documents", "snippets", "faqs", "apis", "assets", "excerpts"} {
		if _, isArr := manifest[arrayKey].([]any); !isArr {
			return nil, "", fmt.Errorf("publication V3 manifest field %q is not an array", arrayKey)
		}
	}
	locales := object(manifest["locales"])
	if locales == nil {
		return nil, "", fmt.Errorf("publication V3 manifest has invalid locales")
	}
	targets := stringSet(locales["targets"])
	if len(targets) == 0 || targets[""] {
		return nil, "", fmt.Errorf("publication V3 manifest has no valid target locales")
	}
	if !targets[text(locales["default"])] {
		return nil, "", fmt.Errorf("publication V3 default locale is not in targets")
	}
	missing := text(locales["missingTranslation"])
	if missing != "hide" && missing != "fallback-to-default" {
		return nil, "", fmt.Errorf("publication V3 manifest has invalid missingTranslation policy %q", missing)
	}
	return targets, projectID, nil
}

func validateV3Resources(assets, drawings, fileEntries, boardEntries, faqs, apis []map[string]any, files map[string][]byte) error {
	seen := map[string][2]string{}
	record := func(kind string, resource map[string]any, verifyFile bool) error {
		if resource == nil {
			return fmt.Errorf("%s entry missing resource metadata", kind)
		}
		if err := validateV3ClosedKeys(resource, map[string]bool{"path": true, "sha256": true, "mediaType": true}, kind+" resource"); err != nil {
			return err
		}
		path := text(resource["path"])
		sha := text(resource["sha256"])
		mediaType := text(resource["mediaType"])
		if !v3ResourcePathPattern.MatchString(path) || !isSHA256Hex(sha) || mediaType == "" {
			return fmt.Errorf("%s resource %q has malformed path, sha256 or mediaType", kind, path)
		}
		if prev, exists := seen[path]; exists && (prev[0] != sha || prev[1] != mediaType) {
			return fmt.Errorf("resource path %q has conflicting immutable metadata", path)
		}
		seen[path] = [2]string{sha, mediaType}
		if verifyFile {
			if raw, ok := files[path]; ok && sha256Hex(raw) != sha {
				return fmt.Errorf("%s resource %q sha256 mismatch", kind, path)
			}
		}
		return nil
	}
	for _, entry := range assets {
		if err := record("asset", object(entry["resource"]), true); err != nil {
			return err
		}
	}
	for _, entry := range drawings {
		res := object(entry["resource"])
		if err := record("drawing", res, true); err != nil {
			return err
		}
		if text(res["mediaType"]) != "image/svg+xml" {
			return fmt.Errorf("drawing resource %q must use image/svg+xml mediaType", text(res["path"]))
		}
	}
	for _, entry := range fileEntries {
		if err := record("file", object(entry["resource"]), true); err != nil {
			return err
		}
	}
	for _, entry := range boardEntries {
		svg := object(entry["svg"])
		if err := record("board svg", svg, true); err != nil {
			return err
		}
		if text(svg["mediaType"]) != "image/svg+xml" {
			return fmt.Errorf("board svg resource %q must use image/svg+xml mediaType", text(svg["path"]))
		}
		if rawPng, hasPng := entry["png"]; hasPng && rawPng != nil {
			if err := record("board png", object(rawPng), true); err != nil {
				return err
			}
		}
	}
	for _, entry := range apis {
		if err := record("API", object(entry["payload"]), true); err != nil {
			return err
		}
	}
	for _, entry := range faqs {
		if err := record("FAQ", object(entry["payload"]), false); err != nil {
			return err
		}
	}
	return nil
}

func collectV3DocumentRefs(documents, snippets []map[string]any, targets map[string]bool) (map[string]documentRef, []string, error) {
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
			return nil, nil, fmt.Errorf("document %q has no body", text(entry["documentId"]))
		}
		if err := collect("document", text(entry["documentId"]), text(object(entry["locale"])["target"]), body); err != nil {
			return nil, nil, err
		}
	}
	for _, entry := range snippets {
		body := object(entry["body"])
		if body == nil {
			return nil, nil, fmt.Errorf("snippet %q has no body", text(entry["snippetId"]))
		}
		if err := collect("snippet", text(entry["snippetId"]), text(entry["locale"]), body); err != nil {
			return nil, nil, err
		}
	}
	return refs, refOrder, nil
}

func validateV3Excerpts(excerpts []map[string]any, refs map[string]documentRef, refOrder []string, targets map[string]bool) error {
	covered := map[string]bool{}
	for _, entry := range excerpts {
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
			if _, hasTarget := entry["target"]; hasTarget {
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
	return nil
}

func validateV3Faqs(
	faqs []map[string]any,
	projectID string,
	files map[string][]byte,
	documentLocales map[string]map[string]bool,
	nonKdocLocales map[string]map[string]bool,
	documentBodies map[string]map[string]map[string]any,
	snippetKeys, assetKeys, apiKeys, drawingKeys map[string]bool,
) error {
	for _, entry := range faqs {
		faqID := text(entry["faqId"])
		entryLocale := object(entry["locale"])
		locale := text(entryLocale["target"])
		resource := object(entry["payload"])
		path := text(resource["path"])
		rawPayload, ok := files[path]
		if !ok {
			return fmt.Errorf("FAQ %q payload %q is missing", faqID, path)
		}
		if sha256Hex(rawPayload) != text(resource["sha256"]) {
			return fmt.Errorf("FAQ %q payload %q sha256 mismatch", faqID, path)
		}
		var payload map[string]any
		if json.Unmarshal(rawPayload, &payload) != nil {
			return fmt.Errorf("FAQ %q payload is not JSON", faqID)
		}
		if _, has := payload["applicableProductVersionIds"]; has {
			return fmt.Errorf("FAQ %q V3 payload must not contain applicableProductVersionIds", faqID)
		}
		for _, key := range v3FaqPayloadKeys {
			if _, present := payload[key]; !present {
				return fmt.Errorf("FAQ %q V3 payload missing required field %q", faqID, key)
			}
		}
		for key := range payload {
			if !v3FaqPayloadKeySet[key] {
				return fmt.Errorf("FAQ %q V3 payload contains unexpected field %q", faqID, key)
			}
		}
		pv, ok := payload["version"].(float64)
		if text(payload["schema"]) != "faq-payload" || !ok || pv != 3 {
			return fmt.Errorf("FAQ %q payload is not a V3 faq-payload", faqID)
		}
		if text(payload["faqId"]) != faqID || text(payload["projectId"]) != projectID {
			return fmt.Errorf("FAQ %q payload identity mismatch", faqID)
		}
		if number(payload["revision"]) < 1 || number(payload["revision"]) != number(entry["revision"]) {
			return fmt.Errorf("FAQ %q payload revision mismatch", faqID)
		}
		if text(payload["question"]) == "" || text(payload["audience"]) == "" {
			return fmt.Errorf("FAQ %q payload missing question or audience", faqID)
		}
		payloadLocale := object(payload["locale"])
		if payloadLocale == nil || text(payloadLocale["target"]) != locale {
			return fmt.Errorf("FAQ %q payload locale mismatch", faqID)
		}
		if _, isArr := payload["categories"].([]any); !isArr {
			return fmt.Errorf("FAQ %q payload categories is not an array", faqID)
		}
		answer := object(payload["answer"])
		if answer == nil {
			return fmt.Errorf("FAQ %q payload has no answer", faqID)
		}
		if verdict, issues := formal.ValidateIntegrity(answer); verdict != kdoc.VerdictValid {
			return fmt.Errorf("FAQ %q answer is not valid KDoc: %v", faqID, issues)
		}
		bindings := object(payload["bindings"])
		if bindings == nil {
			return fmt.Errorf("FAQ %q payload has no bindings object", faqID)
		}
		if err := validateEntryBindingsWithTargets(answer, bindings, locale, documentLocales, nonKdocLocales, documentBodies, snippetKeys, assetKeys, apiKeys, drawingKeys); err != nil {
			return fmt.Errorf("FAQ %q: %w", faqID, err)
		}
	}
	return nil
}

func sha256Hex(raw []byte) string {
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func isSHA256Hex(value string) bool {
	if len(value) != 64 {
		return false
	}
	for i := 0; i < len(value); i++ {
		c := value[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return true
}

var (
	v3HexColorPattern      = regexp.MustCompile(`^#[A-Fa-f0-9]{6}$`)
	v3IDPattern            = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`)
	v3PresetKeyPattern     = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`)
	v3ResourcePathPattern  = regexp.MustCompile(`^[A-Za-z0-9_-]+(/[A-Za-z0-9_-]+)*\.[A-Za-z0-9]+$`)
	v3AppearanceURLPattern = regexp.MustCompile(`^(?:/$|/[^/\s\x00-\x1f\x7f<>"\\][^\s\x00-\x1f\x7f<>"\\]*|https?://[^\s\x00-\x1f\x7f<>"\\]+)$`)
)

var v3ThemeKeys = map[string]bool{
	"name": true, "presetKey": true, "tokens": true, "darkTokens": true, "appearance": true,
}

var v3ThemeTokenKeys = []string{
	"brandPrimary", "pageBackground", "bodyText", "bodyLink",
	"sidebarBackground", "mutedText", "borderDivider", "containerBackground",
}

var v3AppearanceKeys = map[string]bool{
	"colorMode": true, "homeMode": true, "contentWidth": true, "brandSubtitle": true,
	"logo": true, "darkLogo": true, "favicon": true,
	"announcement": true, "hero": true, "headerLinks": true, "footer": true,
}

func validateV3ClosedKeys(obj map[string]any, allowed map[string]bool, label string) error {
	for k := range obj {
		if !allowed[k] {
			return fmt.Errorf("%s contains unexpected field %q", label, k)
		}
	}
	return nil
}

func validateV3SafeURL(raw string, label string) error {
	if n := utf8.RuneCountInString(raw); n < 1 || n > 2048 || !v3AppearanceURLPattern.MatchString(raw) {
		return fmt.Errorf("%s has unsafe or malformed URL", label)
	}
	return nil
}

func validateV3AppearanceLinks(raw any, maxCount int, label string) error {
	items, ok := raw.([]any)
	if !ok {
		return fmt.Errorf("%s must be an array", label)
	}
	if len(items) > maxCount {
		return fmt.Errorf("%s exceeds maximum length of %d", label, maxCount)
	}
	allowed := map[string]bool{"label": true, "url": true}
	for i, item := range items {
		obj, ok := item.(map[string]any)
		if !ok {
			return fmt.Errorf("%s[%d] must be an object", label, i)
		}
		if err := validateV3ClosedKeys(obj, allowed, fmt.Sprintf("%s[%d]", label, i)); err != nil {
			return err
		}
		lbl, ok := obj["label"].(string)
		if !ok || utf8.RuneCountInString(lbl) < 1 || utf8.RuneCountInString(lbl) > 40 {
			return fmt.Errorf("%s[%d].label must be 1..40 characters", label, i)
		}
		u, ok := obj["url"].(string)
		if !ok {
			return fmt.Errorf("%s[%d].url must be a string", label, i)
		}
		if err := validateV3SafeURL(u, fmt.Sprintf("%s[%d].url", label, i)); err != nil {
			return err
		}
	}
	return nil
}

func validateV3OptionalString(obj map[string]any, key string, maxRunes int, label string) error {
	val, present := obj[key]
	if !present || val == nil {
		return nil
	}
	s, ok := val.(string)
	if !ok || utf8.RuneCountInString(s) > maxRunes {
		return fmt.Errorf("%s must be null or <= %d characters", label, maxRunes)
	}
	return nil
}

func validateV3Theme(theme map[string]any, assetPaths map[string]string) error {
	if theme == nil {
		return fmt.Errorf("publication V3 manifest has invalid theme")
	}
	if err := validateV3ClosedKeys(theme, v3ThemeKeys, "theme"); err != nil {
		return err
	}
	if text(theme["name"]) == "" {
		return fmt.Errorf("theme.name must be a non-empty string")
	}
	if rawPK, hasPK := theme["presetKey"]; hasPK {
		pk, ok := rawPK.(string)
		if !ok || !v3PresetKeyPattern.MatchString(pk) {
			return fmt.Errorf("theme.presetKey is invalid")
		}
	}
	tokens := object(theme["tokens"])
	if tokens == nil {
		return fmt.Errorf("theme.tokens must be an object")
	}
	if err := validateV3ClosedKeys(tokens, map[string]bool{
		"primaryColor": true, "backgroundColor": true, "textColor": true, "fontFamily": true,
	}, "theme.tokens"); err != nil {
		return err
	}
	for _, ck := range []string{"primaryColor", "backgroundColor", "textColor"} {
		if !v3HexColorPattern.MatchString(text(tokens[ck])) {
			return fmt.Errorf("theme.tokens.%s must be a 6-digit hex color", ck)
		}
	}
	ff := text(tokens["fontFamily"])
	if ff != "system-sans" && ff != "system-serif" && ff != "monospace" {
		return fmt.Errorf("theme.tokens.fontFamily is invalid")
	}
	if rawDark, hasDark := theme["darkTokens"]; hasDark {
		dark := object(rawDark)
		if dark == nil {
			return fmt.Errorf("theme.darkTokens must be an object")
		}
		allowedDark := make(map[string]bool, len(v3ThemeTokenKeys))
		for _, k := range v3ThemeTokenKeys {
			allowedDark[k] = true
		}
		if err := validateV3ClosedKeys(dark, allowedDark, "theme.darkTokens"); err != nil {
			return err
		}
		for _, k := range v3ThemeTokenKeys {
			if !v3HexColorPattern.MatchString(text(dark[k])) {
				return fmt.Errorf("theme.darkTokens.%s must be a 6-digit hex color", k)
			}
		}
	}
	rawApp, hasApp := theme["appearance"]
	if !hasApp {
		return nil
	}
	app := object(rawApp)
	if app == nil {
		return fmt.Errorf("theme.appearance must be an object")
	}
	if err := validateV3ClosedKeys(app, v3AppearanceKeys, "theme.appearance"); err != nil {
		return err
	}
	cm := text(app["colorMode"])
	if cm != "light" && cm != "dark" && cm != "system" {
		return fmt.Errorf("theme.appearance.colorMode is invalid")
	}
	hm := text(app["homeMode"])
	if hm != "portal" && hm != "first-doc" {
		return fmt.Errorf("theme.appearance.homeMode is invalid")
	}
	cw := text(app["contentWidth"])
	if cw != "standard" && cw != "wide" {
		return fmt.Errorf("theme.appearance.contentWidth is invalid")
	}
	if err := validateV3OptionalString(app, "brandSubtitle", 60, "theme.appearance.brandSubtitle"); err != nil {
		return err
	}
	for _, slot := range []string{"logo", "darkLogo", "favicon"} {
		rawRef, present := app[slot]
		if !present || rawRef == nil {
			continue
		}
		ref := object(rawRef)
		if ref == nil {
			return fmt.Errorf("theme.appearance.%s must be an object or null", slot)
		}
		if err := validateV3ClosedKeys(ref, map[string]bool{"assetId": true, "version": true, "resourcePath": true}, "theme.appearance."+slot); err != nil {
			return err
		}
		aid := text(ref["assetId"])
		ver := number(ref["version"])
		rp := text(ref["resourcePath"])
		if !v3IDPattern.MatchString(aid) || ver < 1 || !v3ResourcePathPattern.MatchString(rp) {
			return fmt.Errorf("theme.appearance.%s has invalid asset reference", slot)
		}
		expectedPath, ok := assetPaths[aid+"/"+strconv.FormatInt(ver, 10)]
		if !ok || expectedPath != rp {
			return fmt.Errorf("theme.appearance.%s does not resolve an exact snapshot asset version", slot)
		}
	}
	if rawAnn, present := app["announcement"]; present && rawAnn != nil {
		ann := object(rawAnn)
		if ann == nil {
			return fmt.Errorf("theme.appearance.announcement must be an object or null")
		}
		if err := validateV3ClosedKeys(ann, map[string]bool{"enabled": true, "text": true, "linkLabel": true, "linkUrl": true}, "theme.appearance.announcement"); err != nil {
			return err
		}
		if _, ok := ann["enabled"].(bool); !ok {
			return fmt.Errorf("theme.appearance.announcement.enabled must be a boolean")
		}
		txt, ok := ann["text"].(string)
		if !ok || utf8.RuneCountInString(txt) > 160 {
			return fmt.Errorf("theme.appearance.announcement.text must be <= 160 characters")
		}
		if err := validateV3OptionalString(ann, "linkLabel", 40, "theme.appearance.announcement.linkLabel"); err != nil {
			return err
		}
		if rawURL, hasURL := ann["linkUrl"]; hasURL && rawURL != nil {
			u, ok := rawURL.(string)
			if !ok {
				return fmt.Errorf("theme.appearance.announcement.linkUrl must be a string or null")
			}
			if err := validateV3SafeURL(u, "theme.appearance.announcement.linkUrl"); err != nil {
				return err
			}
		}
	}
	if rawHero, present := app["hero"]; present && rawHero != nil {
		hero := object(rawHero)
		if hero == nil {
			return fmt.Errorf("theme.appearance.hero must be an object or null")
		}
		if err := validateV3ClosedKeys(hero, map[string]bool{"title": true, "subtitle": true, "cliCommand": true, "quickTopics": true}, "theme.appearance.hero"); err != nil {
			return err
		}
		if err := validateV3OptionalString(hero, "title", 100, "theme.appearance.hero.title"); err != nil {
			return err
		}
		if err := validateV3OptionalString(hero, "subtitle", 240, "theme.appearance.hero.subtitle"); err != nil {
			return err
		}
		if err := validateV3OptionalString(hero, "cliCommand", 160, "theme.appearance.hero.cliCommand"); err != nil {
			return err
		}
		if rawQT, hasQT := hero["quickTopics"]; hasQT {
			if err := validateV3AppearanceLinks(rawQT, 6, "theme.appearance.hero.quickTopics"); err != nil {
				return err
			}
		}
	}
	if rawHL, present := app["headerLinks"]; present {
		if err := validateV3AppearanceLinks(rawHL, 5, "theme.appearance.headerLinks"); err != nil {
			return err
		}
	}
	if rawFooter, present := app["footer"]; present && rawFooter != nil {
		footer := object(rawFooter)
		if footer == nil {
			return fmt.Errorf("theme.appearance.footer must be an object or null")
		}
		if err := validateV3ClosedKeys(footer, map[string]bool{"copyright": true, "columns": true}, "theme.appearance.footer"); err != nil {
			return err
		}
		if err := validateV3OptionalString(footer, "copyright", 160, "theme.appearance.footer.copyright"); err != nil {
			return err
		}
		if rawCols, hasCols := footer["columns"]; hasCols {
			cols, ok := rawCols.([]any)
			if !ok || len(cols) > 2 {
				return fmt.Errorf("theme.appearance.footer.columns must be an array of at most 2 items")
			}
			for i, colItem := range cols {
				col, ok := colItem.(map[string]any)
				if !ok {
					return fmt.Errorf("theme.appearance.footer.columns[%d] must be an object", i)
				}
				if err := validateV3ClosedKeys(col, map[string]bool{"title": true, "links": true}, fmt.Sprintf("theme.appearance.footer.columns[%d]", i)); err != nil {
					return err
				}
				title, ok := col["title"].(string)
				if !ok || utf8.RuneCountInString(title) < 1 || utf8.RuneCountInString(title) > 40 {
					return fmt.Errorf("theme.appearance.footer.columns[%d].title must be 1..40 characters", i)
				}
				if err := validateV3AppearanceLinks(col["links"], 6, fmt.Sprintf("theme.appearance.footer.columns[%d].links", i)); err != nil {
					return err
				}
			}
		}
	}
	return nil
}
