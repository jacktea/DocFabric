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
	documents   map[string]map[string]map[string]any // normalized locale -> documentId -> body
	nonKdocDocs map[string]map[string]bool           // normalized locale -> file/board documentId -> true
	docTitles   map[string]string                    // documentId -> title
	snippets    map[string]map[string]any            // snippetId/revision/locale -> entry
	snipTitles  map[string]string                    // snippetId -> name/title
	assets      map[string]int                       // assetId -> pinned version
	assetTitles map[string]string                    // assetId -> name
	apis        map[string]int                       // apiDefinitionId -> pinned definition revision
	apiTitles   map[string]string                    // apiDefinitionId -> name
	faqs        map[string]bool                      // faqId/locale -> manifest entry present
	faqTitles   map[string]string                    // faqId -> question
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
		documents:   map[string]map[string]map[string]any{},
		nonKdocDocs: map[string]map[string]bool{},
		docTitles:   map[string]string{},
		snippets:    map[string]map[string]any{},
		snipTitles:  map[string]string{},
		assets:      map[string]int{},
		assetTitles: map[string]string{},
		apis:        map[string]int{},
		apiTitles:   map[string]string{},
		faqs:        map[string]bool{},
		faqTitles:   map[string]string{},
	}
	for _, entry := range manifestEntries(manifest["documents"]) {
		target, _ := manifestLocale(entry)
		key := normalizeLocale(target)
		documentID, _ := entry["documentId"].(string)
		body, _ := entry["body"].(map[string]any)
		if title, _ := entry["title"].(string); title != "" && closure.docTitles[documentID] == "" {
			closure.docTitles[documentID] = title
		}
		if closure.documents[key] == nil {
			closure.documents[key] = map[string]map[string]any{}
		}
		closure.documents[key][documentID] = body
	}
	for _, collection := range []string{"files", "boards"} {
		for _, entry := range manifestEntries(manifest[collection]) {
			target, _ := manifestLocale(entry)
			key := normalizeLocale(target)
			documentID, _ := entry["documentId"].(string)
			if title, _ := entry["title"].(string); title != "" && closure.docTitles[documentID] == "" {
				closure.docTitles[documentID] = title
			}
			if closure.nonKdocDocs[key] == nil {
				closure.nonKdocDocs[key] = map[string]bool{}
			}
			closure.nonKdocDocs[key][documentID] = true
		}
	}
	for _, entry := range manifestEntries(manifest["snippets"]) {
		snippetID, _ := entry["snippetId"].(string)
		locale, _ := entry["locale"].(string)
		if name, _ := entry["name"].(string); name != "" && closure.snipTitles[snippetID] == "" {
			closure.snipTitles[snippetID] = name
		} else if title, _ := entry["title"].(string); title != "" && closure.snipTitles[snippetID] == "" {
			closure.snipTitles[snippetID] = title
		}
		closure.snippets[snippetBindingKey(snippetID, manifestNumber(entry, "revision"), locale)] = entry
	}
	for _, entry := range manifestEntries(manifest["assets"]) {
		assetID, _ := entry["assetId"].(string)
		if name, _ := entry["name"].(string); name != "" && closure.assetTitles[assetID] == "" {
			closure.assetTitles[assetID] = name
		}
		closure.assets[assetID] = manifestNumber(entry, "version")
	}
	for _, entry := range manifestEntries(manifest["apis"]) {
		apiID, _ := entry["apiDefinitionId"].(string)
		if name, _ := entry["name"].(string); name != "" && closure.apiTitles[apiID] == "" {
			closure.apiTitles[apiID] = name
		}
		closure.apis[apiID] = manifestNumber(entry, "definitionRevision")
	}
	for _, entry := range manifestEntries(manifest["faqs"]) {
		faqID, _ := entry["faqId"].(string)
		target, _ := manifestLocale(entry)
		if question, _ := entry["question"].(string); question != "" && closure.faqTitles[faqID] == "" {
			closure.faqTitles[faqID] = question
		}
		closure.faqs[faqID+"\x00"+normalizeLocale(target)] = true
	}
	return closure
}

type publicationIssueCollector struct {
	closure    *publicationClosure
	strict     bool
	issues     []coreapi.PublicationHealthIssue
	references int
}

func (c *publicationIssueCollector) add(pointer, target string, referenceType coreapi.PublicationHealthReferenceType, reason coreapi.PublicationHealthReason, sourceTitle, targetTitle, blockExcerpt string) {
	c.issues = append(c.issues, coreapi.PublicationHealthIssue{
		Pointer: pointer, TargetId: target, ReferenceType: referenceType, Reason: reason,
		SourceTitle:  nullableText(sourceTitle),
		TargetTitle:  nullableText(targetTitle),
		BlockExcerpt: nullableText(blockExcerpt),
	})
}

func blockIDFromPointer(pointer string) string {
	if strings.HasPrefix(pointer, "/blocks/") {
		return strings.TrimPrefix(pointer, "/blocks/")
	}
	return ""
}

func (c *publicationIssueCollector) checkBindings(prefix, locale, targetLocale, sourceTitle string, body map[string]any, bindings map[string]any) {
	c.references += len(bindingEntries(bindings, "documents"))
	checkFrozenDocumentReferences(c.closure, body, bindings, targetLocale, c.strict, func(pointer, target string, reason coreapi.PublicationHealthReason) {
		if target == "" {
			target = prefix
		}
		targetTitle := ""
		if reason != coreapi.MissingManifestDocument {
			targetTitle = c.closure.docTitles[target]
		}
		excerpt := ""
		if reason != coreapi.MissingManifestDocument {
			excerpt = extractBlockExcerpt(body, blockIDFromPointer(pointer), pointer)
		}
		c.add(prefix+pointer, target, coreapi.PublicationHealthReferenceTypeDocumentReference, reason, sourceTitle, targetTitle, excerpt)
	})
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
			excerpt := extractBlockExcerpt(body, blockID, "")
			c.add(prefix+"/blocks/"+blockID, snippetID, coreapi.PublicationHealthReferenceTypeSnippetReference, coreapi.MissingSnippetRevision, sourceTitle, c.closure.snipTitles[snippetID], excerpt)
		}
	}
	for _, binding := range bindingEntries(bindings, "assets") {
		c.references++
		assetID, _ := binding["assetId"].(string)
		blockID, _ := binding["blockId"].(string)
		version, has := c.closure.assets[assetID]
		if !has || version != manifestNumber(binding, "version") {
			excerpt := extractBlockExcerpt(body, blockID, "")
			c.add(prefix+"/blocks/"+blockID, assetID, coreapi.PublicationHealthReferenceTypeAssetReference, coreapi.MissingAssetVersion, sourceTitle, c.closure.assetTitles[assetID], excerpt)
		}
	}
	for _, binding := range bindingEntries(bindings, "apis") {
		c.references++
		apiID, _ := binding["apiDefinitionId"].(string)
		blockID, _ := binding["blockId"].(string)
		revision, has := c.closure.apis[apiID]
		if !has || revision != manifestNumber(binding, "definitionRevision") {
			excerpt := extractBlockExcerpt(body, blockID, "")
			c.add(prefix+"/blocks/"+blockID, apiID, coreapi.PublicationHealthReferenceTypeApiReference, coreapi.MissingApiRevision, sourceTitle, c.closure.apiTitles[apiID], excerpt)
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
	collector := &publicationIssueCollector{closure: closure, strict: manifestNumber(manifest, "version") == 1, issues: []coreapi.PublicationHealthIssue{}}
	for _, entry := range manifestEntries(manifest["documents"]) {
		documentID, _ := entry["documentId"].(string)
		target, actual := manifestLocale(entry)
		locale := actual
		if locale == "" {
			locale = target
		}
		body, _ := entry["body"].(map[string]any)
		bindings, _ := entry["bindings"].(map[string]any)
		title, _ := entry["title"].(string)
		collector.checkBindings("/documents/"+documentID, locale, target, title, body, bindings)
	}
	for _, entry := range manifestEntries(manifest["snippets"]) {
		snippetID, _ := entry["snippetId"].(string)
		revision := manifestNumber(entry, "revision")
		locale, _ := entry["locale"].(string)
		body, _ := entry["body"].(map[string]any)
		bindings, _ := entry["bindings"].(map[string]any)
		prefix := "/snippets/" + snippetID + "/r" + strconv.Itoa(revision) + "/" + locale
		collector.checkBindings(prefix, locale, locale, closure.snipTitles[snippetID], body, bindings)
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
			collector.add("/faqs/"+faqID+"/locales/"+locale, faqID, coreapi.PublicationHealthReferenceTypeFaqPayload, coreapi.MissingFaqPayload, closure.faqTitles[faqID], closure.faqTitles[faqID], "")
			continue
		}
		answer, _ := payload["answer"].(map[string]any)
		bindings, _ := payload["bindings"].(map[string]any)
		question, _ := payload["question"].(string)
		if question == "" {
			question = closure.faqTitles[faqID]
		}
		collector.checkBindings("/faqs/"+faqID+"/locales/"+locale, locale, locale, question, answer, bindings)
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
