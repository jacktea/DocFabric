package core

import (
	"encoding/json"
	"errors"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

// P8-T002: immutable Publication dependency-closure audit. This validator reads
// only the stored manifest and the write-once FAQ payload rows. It never
// resolves current Documents, Snippets, Assets or API Definitions, so current
// content drift cannot change an old snapshot's health and this operation never
// repairs, rebuilds or activates anything.

type publicationClosure struct {
	documents map[string]map[string]map[string]any // normalized locale -> documentId -> body
	snippets  map[string]map[string]any            // snippetId/revision/locale -> entry
	assets    map[string]int                       // assetId -> pinned version
	apis      map[string]int                       // apiDefinitionId -> pinned definition revision
	faqs      map[string]bool                      // faqId/locale -> manifest entry present
}

func manifestEntries(value any) []map[string]any {
	items, _ := value.([]any)
	out := make([]map[string]any, 0, len(items))
	for _, item := range items {
		if entry, ok := item.(map[string]any); ok {
			out = append(out, entry)
		}
	}
	return out
}

func manifestLocale(entry map[string]any) (target, actual string) {
	locale, _ := entry["locale"].(map[string]any)
	target, _ = locale["target"].(string)
	actual, _ = locale["actual"].(string)
	return target, actual
}

func manifestNumber(entry map[string]any, key string) int {
	value, _ := entry[key].(float64)
	return int(value)
}

func bindingEntries(bindings map[string]any, key string) []map[string]any {
	if bindings == nil {
		return nil
	}
	return manifestEntries(bindings[key])
}

func snippetBindingKey(snippetID string, revision int, locale string) string {
	return snippetID + "\x00" + strconv.Itoa(revision) + "\x00" + normalizeLocale(locale)
}

func publicationHealthClosure(manifest map[string]any) *publicationClosure {
	closure := &publicationClosure{
		documents: map[string]map[string]map[string]any{},
		snippets:  map[string]map[string]any{},
		assets:    map[string]int{},
		apis:      map[string]int{},
		faqs:      map[string]bool{},
	}
	for _, entry := range manifestEntries(manifest["documents"]) {
		target, _ := manifestLocale(entry)
		key := normalizeLocale(target)
		documentID, _ := entry["documentId"].(string)
		body, _ := entry["body"].(map[string]any)
		if closure.documents[key] == nil {
			closure.documents[key] = map[string]map[string]any{}
		}
		closure.documents[key][documentID] = body
	}
	for _, entry := range manifestEntries(manifest["snippets"]) {
		snippetID, _ := entry["snippetId"].(string)
		locale, _ := entry["locale"].(string)
		closure.snippets[snippetBindingKey(snippetID, manifestNumber(entry, "revision"), locale)] = entry
	}
	for _, entry := range manifestEntries(manifest["assets"]) {
		assetID, _ := entry["assetId"].(string)
		closure.assets[assetID] = manifestNumber(entry, "version")
	}
	for _, entry := range manifestEntries(manifest["apis"]) {
		apiID, _ := entry["apiDefinitionId"].(string)
		closure.apis[apiID] = manifestNumber(entry, "definitionRevision")
	}
	for _, entry := range manifestEntries(manifest["faqs"]) {
		faqID, _ := entry["faqId"].(string)
		target, _ := manifestLocale(entry)
		closure.faqs[faqID+"\x00"+normalizeLocale(target)] = true
	}
	return closure
}

type publicationIssueCollector struct {
	closure    *publicationClosure
	issues     []coreapi.PublicationHealthIssue
	references int
}

func (c *publicationIssueCollector) add(pointer, target string, referenceType coreapi.PublicationHealthReferenceType, reason coreapi.PublicationHealthReason) {
	c.issues = append(c.issues, coreapi.PublicationHealthIssue{
		Pointer: pointer, TargetId: target, ReferenceType: referenceType, Reason: reason,
	})
}

func (c *publicationIssueCollector) checkBindings(prefix, locale string, body map[string]any, bindings map[string]any) {
	if body == nil {
		body = map[string]any{}
	}
	key := normalizeLocale(locale)
	entryBody := map[string]any{"body": body}
	for _, binding := range bindingEntries(bindings, "documents") {
		c.references++
		documentID, _ := binding["documentId"].(string)
		blockID, _ := binding["blockId"].(string)
		pointer := prefix + "/blocks/" + blockID
		target := c.closure.documents[key][documentID]
		if target == nil {
			c.add(pointer, documentID, coreapi.PublicationHealthReferenceTypeDocumentReference, coreapi.MissingManifestDocument)
			continue
		}
		if anchor := documentRefAnchor(entryBody, blockID); anchor != "" && !hasBlockId(target, anchor) {
			c.add(pointer, documentID, coreapi.PublicationHealthReferenceTypeDocumentReference, coreapi.MissingAnchor)
		}
	}
	for _, binding := range bindingEntries(bindings, "snippets") {
		c.references++
		snippetID, _ := binding["snippetId"].(string)
		blockID, _ := binding["blockId"].(string)
		revision := manifestNumber(binding, "revision")
		bindingLocale, _ := binding["locale"].(string)
		if bindingLocale == "" {
			bindingLocale = locale
		}
		if c.closure.snippets[snippetBindingKey(snippetID, revision, bindingLocale)] == nil {
			c.add(prefix+"/blocks/"+blockID, snippetID, coreapi.PublicationHealthReferenceTypeSnippetReference, coreapi.MissingSnippetRevision)
		}
	}
	for _, binding := range bindingEntries(bindings, "assets") {
		c.references++
		assetID, _ := binding["assetId"].(string)
		blockID, _ := binding["blockId"].(string)
		version, has := c.closure.assets[assetID]
		if !has || version != manifestNumber(binding, "version") {
			c.add(prefix+"/blocks/"+blockID, assetID, coreapi.PublicationHealthReferenceTypeAssetReference, coreapi.MissingAssetVersion)
		}
	}
	for _, binding := range bindingEntries(bindings, "apis") {
		c.references++
		apiID, _ := binding["apiDefinitionId"].(string)
		blockID, _ := binding["blockId"].(string)
		revision, has := c.closure.apis[apiID]
		if !has || revision != manifestNumber(binding, "definitionRevision") {
			c.add(prefix+"/blocks/"+blockID, apiID, coreapi.PublicationHealthReferenceTypeApiReference, coreapi.MissingApiRevision)
		}
	}
}

func (s *projectSession) publicationHealth(site, id string) (*projectResponse, error) {
	project, reject, err := s.siteProject(site)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	r, err := s.loadSite(site, p, false)
	if err != nil {
		return nil, err
	}
	if p.Authorization.Role != "administrator" && r.site.OwnerUserId != s.principal {
		return problem("FORBIDDEN"), nil
	}
	if !idPattern.MatchString(id) {
		return invalid("/publicationId"), nil
	}
	row, err := s.loadPublication(site, id)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	var manifest map[string]any
	if err = json.Unmarshal(row.manifest, &manifest); err != nil {
		return nil, err
	}
	closure := publicationHealthClosure(manifest)
	collector := &publicationIssueCollector{closure: closure, issues: []coreapi.PublicationHealthIssue{}}
	for _, entry := range manifestEntries(manifest["documents"]) {
		documentID, _ := entry["documentId"].(string)
		target, actual := manifestLocale(entry)
		locale := actual
		if locale == "" {
			locale = target
		}
		body, _ := entry["body"].(map[string]any)
		bindings, _ := entry["bindings"].(map[string]any)
		collector.checkBindings("/documents/"+documentID, locale, body, bindings)
	}
	for _, entry := range manifestEntries(manifest["snippets"]) {
		snippetID, _ := entry["snippetId"].(string)
		revision := manifestNumber(entry, "revision")
		locale, _ := entry["locale"].(string)
		body, _ := entry["body"].(map[string]any)
		bindings, _ := entry["bindings"].(map[string]any)
		prefix := "/snippets/" + snippetID + "/r" + strconv.Itoa(revision) + "/" + locale
		collector.checkBindings(prefix, locale, body, bindings)
	}
	payloads := map[string]map[string]any{}
	rows, err := s.tx.Query(s.ctx, `SELECT faq_id,locale,content FROM publication_faq_payloads WHERE publication_id=$1 ORDER BY faq_id,locale`, id)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var faqID, locale string
		var content []byte
		if err = rows.Scan(&faqID, &locale, &content); err != nil {
			rows.Close()
			return nil, err
		}
		payload := map[string]any{}
		if err = json.Unmarshal(content, &payload); err != nil {
			rows.Close()
			return nil, err
		}
		payloads[faqID+"\x00"+normalizeLocale(locale)] = payload
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	for key := range closure.faqs {
		faqID, locale, _ := strings.Cut(key, "\x00")
		payload := payloads[key]
		if payload == nil {
			collector.references++
			collector.add("/faqs/"+faqID+"/locales/"+locale, faqID, coreapi.PublicationHealthReferenceTypeFaqPayload, coreapi.MissingFaqPayload)
			continue
		}
		answer, _ := payload["answer"].(map[string]any)
		bindings, _ := payload["bindings"].(map[string]any)
		collector.checkBindings("/faqs/"+faqID+"/locales/"+locale, locale, answer, bindings)
	}
	sort.SliceStable(collector.issues, func(i, j int) bool {
		left, right := collector.issues[i], collector.issues[j]
		if left.Pointer != right.Pointer {
			return left.Pointer < right.Pointer
		}
		return left.TargetId < right.TargetId
	})
	status := coreapi.PublicationHealthStatusHealthy
	if len(collector.issues) > 0 {
		status = coreapi.PublicationHealthStatusBroken
	}
	truncated := len(collector.issues) > healthIssueLimit
	issues := collector.issues
	if truncated {
		issues = issues[:healthIssueLimit]
	}
	report := coreapi.PublicationHealth{
		PublicationId: coreapi.Id(id), SiteId: coreapi.Id(site),
		EvaluatedOn: coreapi.BusinessDate{Time: time.Now().UTC()},
		Status:      status, Issues: issues, IssuesTruncated: truncated,
		Summary: coreapi.HealthIssueSummary{References: collector.references, Broken: len(collector.issues)},
	}
	return &projectResponse{status: http.StatusOK, body: report}, nil
}
