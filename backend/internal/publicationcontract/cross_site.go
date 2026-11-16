// Package publicationcontract verifies versioned publication data without any
// dependency on storage, databases, Reader authorization or target serving.
package publicationcontract

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"reflect"
	"strconv"
	"unicode/utf8"

	"github.com/jacktea/DocFabric/backend/internal/kdoc"
)

const publicationV1 = "https://docfabric.dev/schemas/publication/v1/schema.json"
const publicationV2 = "https://docfabric.dev/schemas/publication/v2/schema.json"
const candidateV2 = "https://docfabric.dev/schemas/publication-candidate/v2/schema.json"
const faqV1 = "https://docfabric.dev/schemas/publication-faq-payload/v1/schema.json"
const faqV2 = "https://docfabric.dev/schemas/publication-faq-payload/v2/schema.json"

type object = map[string]any

func digest(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func decode(data []byte) (object, error) {
	var value object
	if !utf8.Valid(data) || json.Unmarshal(data, &value) != nil || value == nil {
		return nil, fmt.Errorf("invalid JSON object")
	}
	err := rejectDuplicateKeys(json.NewDecoder(bytes.NewReader(data)))
	return value, err
}

// The first parse establishes syntax and single-value framing; walking tokens
// also rejects duplicate object names, including escaped aliases.
func rejectDuplicateKeys(decoder *json.Decoder) error {
	token, err := decoder.Token()
	if err != nil {
		return err
	}
	switch token {
	case json.Delim('{'):
		seen := map[string]bool{}
		for decoder.More() {
			name, err := decoder.Token()
			if err != nil {
				return err
			}
			key := name.(string)
			if seen[key] {
				return fmt.Errorf("duplicate JSON property")
			}
			seen[key] = true
			if err := rejectDuplicateKeys(decoder); err != nil {
				return err
			}
		}
	case json.Delim('['):
		for decoder.More() {
			if err := rejectDuplicateKeys(decoder); err != nil {
				return err
			}
		}
	default:
		return nil
	}
	_, err = decoder.Token()
	return err
}

func valid(id string, value object) bool {
	return len(kdoc.FormalSchema(id).ValidateStructure(value)) == 0
}

// ReadKDoc accepts either exact editorial version. Write admission remains
// bound to NewFormal (V1), even when existing inline-site writes are enabled.
func ReadKDoc(body any) (string, []kdoc.Issue) {
	parsed, _ := body.(object)
	if parsed["version"] == float64(2) {
		return kdoc.NewFormalV2().Validate(body)
	}
	return kdoc.NewFormal().Validate(body)
}

// ReadPublication returns the V1-shaped immediately readable manifest and
// separate opaque link locators from either Reader version. Use the candidate
// verifier to establish that V2 handles actually match frozen decisions.
func ReadPublication(data []byte) (manifest object, links []any, err error) {
	reader, err := decode(data)
	if err != nil {
		return nil, nil, err
	}
	if valid(publicationV1, reader) {
		return reader, nil, nil
	}
	if valid(publicationV2, reader) {
		return reader["manifest"].(object), reader["links"].([]any), nil
	}
	return nil, nil, fmt.Errorf("reader_schema")
}

type projectedFAQ struct {
	version float64
	payload object
	links   []any
}

func readFAQ(data []byte) (*projectedFAQ, error) {
	reader, err := decode(data)
	if err != nil {
		return nil, err
	}
	if valid(faqV1, reader) {
		return &projectedFAQ{version: 1, payload: reader}, nil
	}
	if valid(faqV2, reader) {
		return &projectedFAQ{version: 2, payload: reader["payload"].(object), links: reader["links"].([]any)}, nil
	}
	return nil, fmt.Errorf("faq_schema")
}

type sourceKey struct {
	kind, id, locale string
	revision         float64
}

type projectedSource struct {
	body    object
	pointer string
	faq     *projectedFAQ
}

func fixedResourcesMatch(manifest object, resources map[string][]byte) bool {
	paths := map[string]bool{}
	for _, group := range []string{"assets", "apis", "faqs"} {
		field := "payload"
		if group == "assets" {
			field = "resource"
		}
		for _, value := range manifest[group].([]any) {
			ref := value.(object)[field].(object)
			path := ref["path"].(string)
			data := resources[path]
			if paths[path] || len(data) == 0 || digest(data) != ref["sha256"] {
				return false
			}
			paths[path] = true
		}
	}
	return len(paths) == len(resources)
}

func projectedSources(manifest object, resources map[string][]byte) (map[sourceKey]projectedSource, error) {
	entries := map[sourceKey]projectedSource{}
	for _, group := range []string{"documents", "snippets", "faqs"} {
		kind := map[string]string{"documents": "document", "snippets": "snippet", "faqs": "faq"}[group]
		for i, value := range manifest[group].([]any) {
			entry := value.(object)
			source := projectedSource{pointer: "/" + group + "/" + strconv.Itoa(i) + "/body"}
			locale, _ := entry["locale"].(string)
			if group != "snippets" {
				locale = entry["locale"].(object)["target"].(string)
			}
			key := sourceKey{kind, entry[kind+"Id"].(string), locale, entry["revision"].(float64)}
			if _, ok := entries[key]; ok {
				return nil, fmt.Errorf("source_closure")
			}
			if group == "faqs" {
				ref := entry["payload"].(object)
				faq, err := readFAQ(resources[ref["path"].(string)])
				if err != nil {
					return nil, fmt.Errorf("faq_schema")
				}
				project := manifest["site"].(object)["projectId"]
				payload := faq.payload
				if entry["projectId"] != project || payload["projectId"] != project ||
					payload["faqId"] != entry["faqId"] || payload["revision"] != entry["revision"] ||
					!reflect.DeepEqual(payload["locale"], entry["locale"]) ||
					payload["question"] != entry["title"] || payload["audience"] != entry["audience"] ||
					ref["mediaType"] != "application/json" {
					return nil, fmt.Errorf("source_closure")
				}
				source = projectedSource{body: payload["answer"].(object), pointer: "/answer", faq: faq}
			} else {
				source.body = entry["body"].(object)
			}
			entries[key] = source
		}
	}
	return entries, nil
}

func sameLinks(actual []any, expected map[string]object) bool {
	if len(actual) != len(expected) {
		return false
	}
	seen := map[string]bool{}
	for _, item := range actual {
		link := item.(object)
		pointer := link["pointer"].(string)
		if seen[pointer] || !reflect.DeepEqual(link, expected[pointer]) {
			return false
		}
		seen[pointer] = true
	}
	return true
}

func verifyBindings(source object, entry projectedSource, site object, handles map[string]bool) (map[string]object, error) {
	discovered, _ := kdoc.InspectCrossSiteDocumentLinks(source["body"])
	positions := make(map[string]kdoc.CrossSiteLink, len(discovered))
	for _, link := range discovered {
		positions[link.Pointer] = link
	}
	expected := map[string]object{}
	for _, value := range source["links"].([]any) {
		binding := value.(object)
		pointer := binding["pointer"].(string)
		link, present := positions[pointer]
		occurrence, _ := binding["occurrenceId"].(string)
		target := binding["target"].(object)
		anchor, _ := target["blockId"].(string)
		if !present || binding["sourceBlockId"] != link.SourceBlockID || occurrence != link.OccurrenceID ||
			target["siteId"] != link.Target.SiteID || target["documentId"] != link.Target.DocumentID || anchor != link.Target.BlockID {
			return nil, fmt.Errorf("binding_closure")
		}
		delete(positions, pointer)
		sameSite := site["siteId"] == link.Target.SiteID
		if binding["outcome"] == "text" {
			if (binding["diagnostic"] == "same_site") != sameSite {
				return nil, fmt.Errorf("binding_policy")
			}
			continue
		}
		if sameSite || (site["access"].(object)["mode"] == "public" && binding["targetAccess"] == "restricted") {
			return nil, fmt.Errorf("binding_policy")
		}
		handle := binding["handle"].(string)
		if handles[handle] {
			return nil, fmt.Errorf("handle_reuse")
		}
		handles[handle] = true
		readerPointer := entry.pointer + link.ReaderPointer
		projected := object{"pointer": readerPointer, "handle": handle}
		if link.RunCount != 0 {
			projected["runCount"] = float64(link.RunCount)
		}
		expected[readerPointer] = projected
	}
	if len(positions) != 0 {
		return nil, fmt.Errorf("binding_closure")
	}
	return expected, nil
}

// ValidateCandidate checks the V2 extension over fixed inputs. The caller
// still applies existing V1 business and dependency admission to the base
// manifest. Candidate bytes are server-owned; only the Reader bytes and
// verified projected resources are eligible for distribution.
func ValidateCandidate(candidateBytes, readerBytes []byte, resources map[string][]byte) error {
	candidate, err := decode(candidateBytes)
	if err != nil {
		return fmt.Errorf("json")
	}
	reader, err := decode(readerBytes)
	if err != nil {
		return fmt.Errorf("json")
	}
	if !valid(candidateV2, candidate) || !valid(publicationV2, reader) {
		return fmt.Errorf("schema")
	}
	manifest := reader["manifest"].(object)
	site := manifest["site"].(object)
	if candidate["publicationId"] != manifest["publicationId"] || candidate["siteId"] != site["siteId"] ||
		candidate["projectId"] != site["projectId"] || candidate["readerSha256"] != digest(readerBytes) {
		return fmt.Errorf("reader_identity_or_digest")
	}
	if !fixedResourcesMatch(manifest, resources) {
		return fmt.Errorf("resource_digest")
	}
	entries, err := projectedSources(manifest, resources)
	if err != nil {
		return err
	}
	readerLinks := map[string]object{}
	handles := map[string]bool{}
	for _, item := range candidate["sources"].([]any) {
		source := item.(object)
		key := sourceKey{source["kind"].(string), source["id"].(string),
			source["requestLocale"].(string), source["revision"].(float64)}
		entry, ok := entries[key]
		if !ok {
			return fmt.Errorf("source_closure")
		}
		delete(entries, key)
		body := source["body"].(object)
		if verdict, _ := ReadKDoc(body); verdict != kdoc.VerdictValid {
			return fmt.Errorf("body")
		}
		if !reflect.DeepEqual(entry.body, kdoc.ProjectCrossSiteBody(body)) ||
			(entry.faq != nil && entry.faq.version != body["version"]) {
			return fmt.Errorf("body_projection")
		}
		expected, err := verifyBindings(source, entry, site, handles)
		if err != nil {
			return err
		}
		if entry.faq != nil {
			if !sameLinks(entry.faq.links, expected) {
				return fmt.Errorf("link_projection")
			}
		} else {
			for pointer, link := range expected {
				readerLinks[pointer] = link
			}
		}
	}
	if len(entries) != 0 {
		return fmt.Errorf("source_closure")
	}
	if !sameLinks(reader["links"].([]any), readerLinks) {
		return fmt.Errorf("link_projection")
	}
	return nil
}

// ValidHandoffRecord validates a server-owned envelope and its time bounds.
// HMAC verification, authorization and single-use consumption belong to the
// runtime that owns the handoff store.
func ValidHandoffRecord(value object, now int64) bool {
	if !valid("https://docfabric.dev/schemas/cross-site-handoff/v1/schema.json", value) ||
		now < 1 || now > 9007199254740991 {
		return false
	}
	issued := int64(value["issuedAt"].(float64))
	expires := int64(value["expiresAt"].(float64))
	return value["source"].(object)["siteId"] != value["target"].(object)["siteId"] &&
		issued <= now && now < expires && expires-issued <= 60
}
