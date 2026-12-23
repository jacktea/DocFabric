package core

import (
	"bytes"
	"encoding/json"
	"errors"
	"maps"
	"sort"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

// Site navigation is draft configuration (P3-T003, updated by P2-T077 / ADR-056):
// manual group/page nodes plus dynamic space_nodes subtree references whose
// expanded children are computed dynamically at preview and snapshot time.
// Nothing here mutates Spaces, Documents, WorkingCopies or the current
// Publication pointer; resolution recomputes from current state only.
const selectSiteNavigation = `SELECT nodes,metadata_version FROM site_navigation`
const (
	maxNavigationRoute = 512
	maxNavigationNodes = 10000
	maxNavigationDepth = 4
)

type siteNavigationRow struct {
	body    []byte
	version string
}

func generatedNavigationID(nodeID, targetID string) string {
	return "gen_" + digest(nodeID + "/" + targetID)[:12]
}

func uniqueGeneratedNavID(seen, reserved map[string]bool, subtreeNodeID, targetID string) string {
	base := generatedNavigationID(subtreeNodeID, targetID)
	candidate := base
	for suffix := 2; seen[candidate] || reserved[candidate]; suffix++ {
		candidate = base + "-" + strconv.Itoa(suffix)
	}
	seen[candidate] = true
	return candidate
}

func folderRouteSlug(folderID string, slug *string) string {
	if slug != nil && *slug != "" {
		return *slug
	}
	return "folder-" + digest(folderID)[:10]
}

type subtreeSpaceNode struct {
	ID           string
	Kind         string // "folder" | "document"
	ParentNodeID *string
	Position     int
	Name         *string
	Labels       map[string]string
	Slug         *string
	DocumentID   *string
	Children     []*subtreeSpaceNode
}

type navigationSubtree struct {
	SpaceDefaultLocale string
	Root               *subtreeSpaceNode
	ExpandSeeds        []*subtreeSpaceNode // folder => Root.Children; document => [Root]
	Documents          []*subtreeSpaceNode // pre-order documents inside ExpandSeeds
}

func resolveSubtreeFolderLabel(name *string, labels map[string]string, targetLocale, spaceDefaultLocale, fallbackLocale, nodeID string) string {
	if v, ok := findFolderLabel(labels, targetLocale); ok {
		return v
	}
	if spaceDefaultLocale != "" && strings.EqualFold(targetLocale, spaceDefaultLocale) && name != nil && *name != "" {
		return *name
	}
	if fallbackLocale != "" {
		if v, ok := findFolderLabel(labels, fallbackLocale); ok {
			return v
		}
		if spaceDefaultLocale != "" && strings.EqualFold(fallbackLocale, spaceDefaultLocale) && name != nil && *name != "" {
			return *name
		}
	}
	if name != nil && *name != "" {
		return *name
	}
	if spaceDefaultLocale != "" {
		if v, ok := findFolderLabel(labels, spaceDefaultLocale); ok {
			return v
		}
	}
	if len(labels) > 0 {
		keys := make([]string, 0, len(labels))
		for k := range labels {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			if strings.TrimSpace(labels[k]) != "" {
				return labels[k]
			}
		}
	}
	return nodeID
}

func previewFolderLabels(name *string, labels map[string]string, spaceDefaultLocale, siteDefaultLocale string) *map[string]string {
	if len(labels) == 0 && (name == nil || *name == "" || spaceDefaultLocale == "" || strings.EqualFold(spaceDefaultLocale, siteDefaultLocale)) {
		return nil
	}
	out := maps.Clone(labels)
	if out == nil {
		out = make(map[string]string)
	}
	if name != nil && *name != "" && spaceDefaultLocale != "" && !strings.EqualFold(spaceDefaultLocale, siteDefaultLocale) {
		if _, ok := findFolderLabel(out, spaceDefaultLocale); !ok {
			out[spaceDefaultLocale] = *name
		}
	}
	if len(out) == 0 {
		return nil
	}
	return &out
}

func buildNavigationSubtree(rootID string, nodes []*subtreeSpaceNode) *navigationSubtree {
	if len(nodes) == 0 {
		return nil
	}
	byID := make(map[string]*subtreeSpaceNode, len(nodes))
	for _, n := range nodes {
		n.Children = nil
		byID[n.ID] = n
	}
	root := byID[rootID]
	if root == nil {
		return nil
	}
	for _, n := range nodes {
		if n.ID == rootID || n.ParentNodeID == nil {
			continue
		}
		if parent := byID[*n.ParentNodeID]; parent != nil {
			parent.Children = append(parent.Children, n)
		}
	}
	for _, n := range nodes {
		if len(n.Children) > 1 {
			sort.Slice(n.Children, func(i, j int) bool {
				if n.Children[i].Position != n.Children[j].Position {
					return n.Children[i].Position < n.Children[j].Position
				}
				return n.Children[i].ID < n.Children[j].ID
			})
		}
	}
	seeds := root.Children
	if root.Kind == "document" {
		seeds = []*subtreeSpaceNode{root}
	}
	var docs []*subtreeSpaceNode
	var collect func(list []*subtreeSpaceNode)
	collect = func(list []*subtreeSpaceNode) {
		for _, n := range list {
			if n.Kind == "document" && n.DocumentID != nil {
				docs = append(docs, n)
			}
			collect(n.Children)
		}
	}
	collect(seeds)
	return &navigationSubtree{
		Root:        root,
		ExpandSeeds: seeds,
		Documents:   docs,
	}
}

type navSubtreeKey struct {
	spaceID    string
	rootNodeID string
}

// loadSpaceLifecycles fetches lifecycle values for a deduplicated batch of
// Spaces belonging to projectID in a single query.
func (s *projectSession) loadSpaceLifecycles(projectID string, spaceIDs []string) (map[string]string, error) {
	out := make(map[string]string, len(spaceIDs))
	unique := make([]string, 0, len(spaceIDs))
	seen := make(map[string]bool, len(spaceIDs))
	for _, id := range spaceIDs {
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		unique = append(unique, id)
	}
	if len(unique) == 0 {
		return out, nil
	}
	rows, err := s.tx.Query(s.ctx, `SELECT id, lifecycle FROM spaces WHERE project_id=$1 AND id = ANY($2)`, projectID, unique)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id, lifecycle string
		if err := rows.Scan(&id, &lifecycle); err != nil {
			return nil, err
		}
		out[id] = lifecycle
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// loadSpaceDocumentIDs fetches non-deleted Document IDs for a batch of Spaces
// in a single query, preserving deterministic C-collation ordering per Space.
func (s *projectSession) loadSpaceDocumentIDs(spaceIDs []string) (map[string][]string, error) {
	out := make(map[string][]string, len(spaceIDs))
	unique := make([]string, 0, len(spaceIDs))
	seen := make(map[string]bool, len(spaceIDs))
	for _, id := range spaceIDs {
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		unique = append(unique, id)
	}
	if len(unique) == 0 {
		return out, nil
	}
	rows, err := s.tx.Query(s.ctx, `SELECT space_id, id FROM documents WHERE space_id = ANY($1) AND deleted_at IS NULL ORDER BY space_id, id COLLATE "C"`, unique)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var spaceID, docID string
		if err := rows.Scan(&spaceID, &docID); err != nil {
			return nil, err
		}
		out[spaceID] = append(out[spaceID], docID)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// loadSubtreeDocumentIDs resolves distinct non-deleted Document IDs under each
// (spaceID, rootNodeID) pair in a single recursive query.
func (s *projectSession) loadSubtreeDocumentIDs(keys []navSubtreeKey) (map[navSubtreeKey][]string, error) {
	out := make(map[navSubtreeKey][]string, len(keys))
	unique := make([]navSubtreeKey, 0, len(keys))
	seen := make(map[navSubtreeKey]bool, len(keys))
	spaces := make([]string, 0, len(keys))
	roots := make([]string, 0, len(keys))
	for _, k := range keys {
		if k.spaceID == "" || k.rootNodeID == "" || seen[k] {
			continue
		}
		seen[k] = true
		unique = append(unique, k)
		spaces = append(spaces, k.spaceID)
		roots = append(roots, k.rootNodeID)
	}
	if len(unique) == 0 {
		return out, nil
	}
	rows, err := s.tx.Query(s.ctx, `WITH RECURSIVE seeds AS (
  SELECT space_id, root_node_id
    FROM unnest($1::text[], $2::text[]) AS t(space_id, root_node_id)
), sub AS (
  SELECT sd.space_id AS seed_space_id, sd.root_node_id AS seed_root_node_id, n.id, n.document_id
    FROM seeds sd
    JOIN space_nodes n ON n.space_id = sd.space_id AND n.id = sd.root_node_id
  UNION ALL
  SELECT sub.seed_space_id, sub.seed_root_node_id, c.id, c.document_id
    FROM space_nodes c
    JOIN sub ON c.space_id = sub.seed_space_id AND c.parent_node_id = sub.id
)
SELECT seed_space_id, seed_root_node_id, document_id
  FROM (
    SELECT DISTINCT sub.seed_space_id, sub.seed_root_node_id, sub.document_id
      FROM sub
      JOIN documents d ON d.id = sub.document_id
     WHERE sub.document_id IS NOT NULL AND d.deleted_at IS NULL
  ) docs
 ORDER BY seed_space_id, seed_root_node_id, document_id COLLATE "C"`, spaces, roots)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var spaceID, rootNodeID, docID string
		if err := rows.Scan(&spaceID, &rootNodeID, &docID); err != nil {
			return nil, err
		}
		k := navSubtreeKey{spaceID: spaceID, rootNodeID: rootNodeID}
		out[k] = append(out[k], docID)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// loadNavigationSubtrees reads the ordered space_nodes hierarchies for a batch
// of (spaceID, rootNodeID) keys in one recursive query. Archived Spaces resolve
// to nil (omitted from the returned map).
func (s *projectSession) loadNavigationSubtrees(keys []navSubtreeKey) (map[navSubtreeKey]*navigationSubtree, error) {
	out := make(map[navSubtreeKey]*navigationSubtree, len(keys))
	unique := make([]navSubtreeKey, 0, len(keys))
	seen := make(map[navSubtreeKey]bool, len(keys))
	spaces := make([]string, 0, len(keys))
	roots := make([]string, 0, len(keys))
	for _, k := range keys {
		if k.spaceID == "" || k.rootNodeID == "" || seen[k] {
			continue
		}
		seen[k] = true
		unique = append(unique, k)
		spaces = append(spaces, k.spaceID)
		roots = append(roots, k.rootNodeID)
	}
	if len(unique) == 0 {
		return out, nil
	}
	rows, err := s.tx.Query(s.ctx, `WITH RECURSIVE seeds AS (
  SELECT space_id, root_node_id
    FROM unnest($1::text[], $2::text[]) AS t(space_id, root_node_id)
), sub AS (
  SELECT sd.space_id AS seed_space_id, sd.root_node_id AS seed_root_node_id,
         n.id, n.kind, n.parent_node_id, n.position, n.name, n.labels, n.slug AS folder_slug, n.document_id,
         COALESCE(NULLIF(sp.default_locale,''), pr.default_locale) AS space_default_locale, 1 AS depth
    FROM seeds sd
    JOIN space_nodes n ON n.id = sd.root_node_id AND n.space_id = sd.space_id
    JOIN spaces sp ON sp.id = n.space_id
    JOIN projects pr ON pr.id = sp.project_id
   WHERE sp.lifecycle <> 'archived'
  UNION ALL
  SELECT sub.seed_space_id, sub.seed_root_node_id,
         c.id, c.kind, c.parent_node_id, c.position, c.name, c.labels, c.slug AS folder_slug, c.document_id,
         sub.space_default_locale, sub.depth + 1
    FROM space_nodes c
    JOIN sub ON c.space_id = sub.seed_space_id AND c.parent_node_id = sub.id
   WHERE sub.depth < 32
)
SELECT sub.seed_space_id, sub.seed_root_node_id,
       sub.id, sub.kind, sub.parent_node_id, sub.position, sub.name, sub.labels,
       CASE WHEN sub.kind = 'document' THEN d.slug ELSE sub.folder_slug END AS slug,
       sub.document_id, sub.space_default_locale
  FROM sub
  LEFT JOIN documents d ON d.id = sub.document_id
 WHERE sub.kind <> 'document' OR d.deleted_at IS NULL
 ORDER BY sub.seed_space_id, sub.seed_root_node_id, sub.depth ASC, sub.position ASC, sub.id COLLATE "C" ASC`, spaces, roots)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	grouped := make(map[navSubtreeKey][]*subtreeSpaceNode, len(unique))
	locales := make(map[navSubtreeKey]string, len(unique))
	for rows.Next() {
		var seedSpaceID, seedRootNodeID, spaceDefaultLocale string
		var n subtreeSpaceNode
		var rawLabels []byte
		if err := rows.Scan(&seedSpaceID, &seedRootNodeID, &n.ID, &n.Kind, &n.ParentNodeID, &n.Position, &n.Name, &rawLabels, &n.Slug, &n.DocumentID, &spaceDefaultLocale); err != nil {
			return nil, err
		}
		if n.Labels, err = decodeFolderLabels(rawLabels); err != nil {
			return nil, err
		}
		k := navSubtreeKey{spaceID: seedSpaceID, rootNodeID: seedRootNodeID}
		grouped[k] = append(grouped[k], &n)
		if spaceDefaultLocale != "" && locales[k] == "" {
			locales[k] = spaceDefaultLocale
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for _, k := range unique {
		tree := buildNavigationSubtree(k.rootNodeID, grouped[k])
		if tree != nil && locales[k] != "" {
			tree.SpaceDefaultLocale = normalizeLocale(locales[k])
		}
		out[k] = tree
	}
	return out, nil
}

// loadNavigationSubtree reads the ordered space_nodes hierarchy under rootNodeID
// for preview and Publication snapshot generation. Archived Spaces resolve to nil.
func (s *projectSession) loadNavigationSubtree(spaceID, rootNodeID string) (*navigationSubtree, error) {
	k := navSubtreeKey{spaceID: spaceID, rootNodeID: rootNodeID}
	trees, err := s.loadNavigationSubtrees([]navSubtreeKey{k})
	if err != nil {
		return nil, err
	}
	return trees[k], nil
}

// Reserve authored paths before allocating derived document paths. Documents
// claim clean slugs before generated preview folders; competing claims receive
// stable short suffixes.
func assignSubtreeRoutes(stored []navEntry, subtrees map[string]*navigationSubtree) (map[string]map[string]string, map[string]bool, bool) {
	claimed := map[string]bool{"/faq": true, "/api": true}
	for _, e := range stored {
		claimed[slugRouteKey(string(e.node.Route))] = true
	}
	routes := make(map[string]map[string]string, len(subtrees))
	for _, e := range stored {
		if e.node.Kind != "subtree" {
			continue
		}
		node := string(e.node.NodeId)
		tree := subtrees[node]
		if tree == nil || len(tree.Documents) == 0 {
			continue
		}
		routes[node] = make(map[string]string, len(tree.Documents))
		prefix := strings.TrimRight(string(e.node.Route), "/")
		for _, member := range tree.Documents {
			docID := *member.DocumentID
			route := claimContentRoute(claimed, prefix, documentRouteSlug(docID, member.Slug), docID)
			if route == "" {
				return nil, nil, false
			}
			routes[node][docID] = route
		}
	}
	return routes, claimed, true
}

func cloneRouteClaims(src map[string]bool) map[string]bool {
	out := make(map[string]bool, len(src))
	for k, v := range src {
		out[k] = v
	}
	return out
}

func navigationEntries(nodes []coreapi.SiteNavigationNode) []navEntry {
	stored := make([]navEntry, 0, 16)
	var walk func(list []coreapi.SiteNavigationNode, depth int)
	walk = func(list []coreapi.SiteNavigationNode, depth int) {
		for i := range list {
			stored = append(stored, navEntry{node: &list[i], depth: depth})
			children, _ := list[i].Children.Get()
			walk(children, depth+1)
		}
	}
	walk(nodes, 1)
	return stored
}

func (s *projectSession) loadSiteNavigation(site string, write bool) (siteNavigationRow, error) {
	lock := " FOR SHARE"
	if write {
		lock = " FOR UPDATE"
	}
	var r siteNavigationRow
	err := s.tx.QueryRow(s.ctx, selectSiteNavigation+" WHERE site_id=$1"+lock, site).Scan(&r.body, &r.version)
	if errors.Is(err, pgx.ErrNoRows) {
		return siteNavigationRow{body: []byte("[]"), version: "empty"}, nil
	}
	return r, err
}

func (s *projectSession) siteNavigationETag(site string, row siteNavigationRow, auth coreapi.AuthorizationContext) string {
	// The stored tree is jsonb, whose canonical key order differs from the
	// wire marshal; the rotating metadata token is the change detector.
	return `"` + etagFromJSON(row.version+site, auth) + `"`
}

type navEntry struct {
	node  *coreapi.SiteNavigationNode
	depth int
}

func navScope(v nullable.Nullable[coreapi.NullableId]) (string, bool) {
	if v.IsNull() {
		return "", false
	}
	value, err := v.Get()
	if err != nil {
		return "", false
	}
	return string(value), true
}

// validateSiteNavigation decodes a complete replacement tree. Structure,
// unique ids/routes, the reserved home route and same-Project references are
// enforced here and again by the 0018 trigger, so trusted direct SQL cannot
// park an illegal tree either.
func (s *projectSession) validateSiteNavigation(project string) ([]coreapi.SiteNavigationNode, *projectResponse, error) {
	raw, ok := s.wire.body["nodes"]
	if len(s.wire.body) != 1 || !ok {
		return nil, invalid(""), nil
	}
	var nodes []coreapi.SiteNavigationNode
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if dec.Decode(&nodes) != nil || dec.More() || nodes == nil {
		return nil, invalid("/nodes"), nil
	}
	entries := make([]navEntry, 0, 16)
	var walk func(list []coreapi.SiteNavigationNode, depth int) bool
	walk = func(list []coreapi.SiteNavigationNode, depth int) bool {
		if len(list) == 0 {
			// An absent or empty child list carries no node, so the depth
			// bound only applies to real entries; without this guard a leaf
			// at maxNavigationDepth would fail through its empty walk.
			return true
		}
		if depth > maxNavigationDepth || len(entries)+len(list) > s.api.siteNavigationMaxNodes() {
			return false
		}
		for i := range list {
			entries = append(entries, navEntry{node: &list[i], depth: depth})
			children := []coreapi.SiteNavigationNode{}
			if !list[i].Children.IsNull() {
				children, _ = list[i].Children.Get()
			}
			if !walk(children, depth+1) {
				return false
			}
		}
		return true
	}
	if !walk(nodes, 1) {
		return nil, invalid("/nodes"), nil
	}
	seenNode, seenRoute := map[string]bool{}, map[string]bool{}
	for _, e := range entries {
		n := e.node
		if !idPattern.MatchString(string(n.NodeId)) || seenNode[string(n.NodeId)] {
			return nil, invalid("/nodes"), nil
		}
		seenNode[string(n.NodeId)] = true
		label := []rune(n.Label)
		if len(label) < 1 || len(label) > 200 {
			return nil, invalid("/nodes"), nil
		}
		if n.Labels != nil {
			if len(*n.Labels) > 50 {
				return nil, invalid("/nodes"), nil
			}
			seenLocale := make(map[string]bool, len(*n.Labels))
			for loc, localized := range *n.Labels {
				if !localePattern.MatchString(loc) {
					return nil, invalid("/nodes"), nil
				}
				norm := normalizeLocale(loc)
				if seenLocale[norm] {
					return nil, invalid("/nodes"), nil
				}
				seenLocale[norm] = true
				trimmed := strings.TrimSpace(localized)
				if trimmed == "" || len([]rune(localized)) > 200 {
					return nil, invalid("/nodes"), nil
				}
			}
		}
		if len(n.Route) > maxNavigationRoute || !sitePathPattern.MatchString(string(n.Route)) || n.Route == "/" {
			return nil, invalid("/nodes"), nil
		}
		if seenRoute[string(n.Route)] {
			return nil, invalid("/nodes"), nil
		}
		seenRoute[string(n.Route)] = true
		switch n.Kind {
		case "group":
			if n.Children.IsNull() || !n.DocumentId.IsNull() || !n.SpaceId.IsNull() || !n.RootNodeId.IsNull() {
				return nil, invalid("/nodes"), nil
			}
		case "page":
			// A page is both a navigable document and an optional wiki parent:
			// its children (pages/groups) are validated by the same walk.
			if _, extra := navScope(n.SpaceId); extra {
				return nil, invalid("/nodes"), nil
			}
			if _, extra := navScope(n.RootNodeId); extra {
				return nil, invalid("/nodes"), nil
			}
			document, ok := navScope(n.DocumentId)
			if !ok || !idPattern.MatchString(document) {
				return nil, invalid("/nodes"), nil
			}
			var exists bool
			if err := s.tx.QueryRow(s.ctx, `SELECT EXISTS(SELECT 1 FROM documents d JOIN spaces sp ON sp.id=d.space_id WHERE d.id=$1 AND sp.project_id=$2 AND d.deleted_at IS NULL)`, document, project).Scan(&exists); err != nil {
				return nil, nil, err
			}
			if !exists {
				return nil, invalid("/nodes"), nil
			}
		case "subtree":
			if !n.Children.IsNull() {
				return nil, invalid("/nodes"), nil
			}
			if _, extra := navScope(n.DocumentId); extra {
				return nil, invalid("/nodes"), nil
			}
			space, hasSpace := navScope(n.SpaceId)
			rootNode, hasRoot := navScope(n.RootNodeId)
			if !hasSpace || !idPattern.MatchString(space) || !hasRoot || !idPattern.MatchString(rootNode) {
				return nil, invalid("/nodes"), nil
			}
			var exists bool
			if err := s.tx.QueryRow(s.ctx, `SELECT EXISTS(SELECT 1 FROM space_nodes n JOIN spaces sp ON sp.id=n.space_id LEFT JOIN documents d ON d.id=n.document_id WHERE n.id=$1 AND n.space_id=$2 AND sp.project_id=$3 AND (n.kind <> 'document' OR d.deleted_at IS NULL))`, rootNode, space, project).Scan(&exists); err != nil {
				return nil, nil, err
			}
			if !exists {
				return nil, invalid("/nodes"), nil
			}
		default:
			return nil, invalid("/nodes"), nil
		}
	}
	return nodes, nil, nil
}

func (s *projectSession) siteNavigation(id string, write bool) (*projectResponse, error) {
	project, reject, err := s.siteProject(id)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, write)
	if reject != nil || err != nil {
		return reject, err
	}
	r, err := s.loadSite(id, p, write)
	if err != nil {
		return nil, err
	}
	if p.Authorization.Role != "administrator" && r.site.OwnerUserId != s.principal {
		return problem("FORBIDDEN"), nil
	}
	row, err := s.loadSiteNavigation(id, write)
	if err != nil {
		return nil, err
	}
	tag := s.siteNavigationETag(id, row, p.Authorization)
	maxNodes := s.api.siteNavigationMaxNodes()
	tree := func() (coreapi.SiteNavigation, error) {
		out := coreapi.SiteNavigation{SiteId: id, ProjectId: project, MaxNodes: &maxNodes, Nodes: []coreapi.SiteNavigationNode{}}
		if len(row.body) > 2 {
			if e := json.Unmarshal(row.body, &out.Nodes); e != nil {
				return out, e
			}
		}
		return out, nil
	}
	if !write {
		saved, e := tree()
		if e != nil {
			return nil, e
		}
		return &projectResponse{status: 200, body: saved, etag: tag}, nil
	}
	if p.Lifecycle == "archived" || r.site.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	if reject = s.siteCondition(tag); reject != nil {
		return reject, nil
	}
	nodes, reject, e := s.validateSiteNavigation(project)
	if reject != nil || e != nil {
		return reject, e
	}
	data, err := json.Marshal(nodes)
	if err != nil {
		return nil, err
	}
	row = siteNavigationRow{body: data, version: randomSecretToken()}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO site_navigation(site_id,nodes,metadata_version) VALUES($1,$2,$3) ON CONFLICT(site_id) DO UPDATE SET nodes=excluded.nodes,metadata_version=excluded.metadata_version`, id, data, row.version); err != nil {
		return nil, err
	}
	return &projectResponse{status: 200, body: coreapi.SiteNavigation{SiteId: id, ProjectId: project, MaxNodes: &maxNodes, Nodes: nodes}, etag: s.siteNavigationETag(id, row, p.Authorization)}, nil
}

// navContent is the ADR-021 funnel result for one document identity under the
// Site default Locale: exact approved revisions decide usability; the
// configured fallback Locale is counted explicitly and never masquerades as a
// native translation.
type navContent struct {
	publishable bool
	fallback    bool
	reason      nullable.Nullable[coreapi.NavigationUnusableReason]
}

func unusable(reason coreapi.NavigationUnusableReason) navContent {
	return navContent{reason: nullable.NewNullableWithValue(reason)}
}

func usableNav(fallback bool) navContent {
	return navContent{publishable: true, fallback: fallback, reason: nullable.NewNullNullable[coreapi.NavigationUnusableReason]()}
}

// siteNavigationResolution recomputes the builder preview from current state:
// generated children for Collection references, lost-source states, route
// conflicts across stored and generated nodes and the source-scope palette.
// It stores nothing and stays readable on archived Projects.
func (s *projectSession) siteNavigationResolution(id string) (*projectResponse, error) {
	project, reject, err := s.siteProject(id)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	r, err := s.loadSite(id, p, false)
	if err != nil {
		return nil, err
	}
	if p.Authorization.Role != "administrator" && r.site.OwnerUserId != s.principal {
		return problem("FORBIDDEN"), nil
	}
	row, err := s.loadSiteNavigation(id, false)
	if err != nil {
		return nil, err
	}
	nodes := []coreapi.SiteNavigationNode{}
	if len(row.body) > 2 {
		if err = json.Unmarshal(row.body, &nodes); err != nil {
			return nil, err
		}
	}
	stored := navigationEntries(nodes)

	sources, err := s.loadSiteSources(id, false)
	if err != nil {
		return nil, err
	}
	sourceEntries := []coreapi.SiteSource{}
	if len(sources.body) > 2 {
		if err = json.Unmarshal(sources.body, &sourceEntries); err != nil {
			return nil, err
		}
	}
	covered, err := func(spaceId, rootNodeId string) (bool, error) {
		var subtreeRoots []string
		for _, src := range sourceEntries {
			if (src.Kind != "space" && src.Kind != "subtree") || src.SpaceId.IsNull() {
				continue
			}
			space, _ := src.SpaceId.Get()
			if space != spaceId {
				continue
			}
			if src.Kind == "space" {
				return true, nil
			}
			if !src.RootNodeId.IsNull() {
				value, _ := src.RootNodeId.Get()
				if string(value) == rootNodeId {
					return true, nil
				}
				subtreeRoots = append(subtreeRoots, string(value))
			}
		}
		if len(subtreeRoots) == 0 {
			return false, nil
		}
		var ok bool
		err := s.tx.QueryRow(s.ctx, `WITH RECURSIVE anc AS (
  SELECT id, parent_node_id, 1 AS depth
    FROM space_nodes
   WHERE space_id=$1 AND id=$2
  UNION ALL
  SELECT p.id, p.parent_node_id, anc.depth + 1
    FROM space_nodes p
    JOIN anc ON p.space_id=$1 AND p.id=anc.parent_node_id
   WHERE anc.depth < 32
)
SELECT EXISTS(SELECT 1 FROM anc WHERE id = ANY($3))`, spaceId, rootNodeId, subtreeRoots).Scan(&ok)
		return ok, err
	}, error(nil)
	_ = err

	defaultKey := normalizeLocale(r.site.Draft.DefaultLocale)
	fallbackKey := ""
	if r.site.Draft.MissingLocalePolicy == "fallback" && !r.site.Draft.FallbackLocale.IsNull() {
		fallbackValue, _ := r.site.Draft.FallbackLocale.Get()
		fallbackKey = normalizeLocale(fallbackValue)
	}

	// Collect every document identity the preview evaluates: palette scopes,
	// generated subtree trees and manual page links.
	palette := map[string][]string{} // scope key -> document ids
	generated := map[string]*navigationSubtree{}
	coveredCache := map[string]bool{}
	pageDocs := map[string]bool{}
	archived := map[string]bool{}
	archivedList := []string{}
	allSpaceIDs := make([]string, 0, len(sourceEntries)+len(stored))
	for _, src := range sourceEntries {
		if (src.Kind != "space" && src.Kind != "subtree") || src.SpaceId.IsNull() {
			continue
		}
		space, _ := src.SpaceId.Get()
		allSpaceIDs = append(allSpaceIDs, space)
	}
	for _, e := range stored {
		if e.node.Kind != "subtree" {
			continue
		}
		spaceId, _ := navScope(e.node.SpaceId)
		allSpaceIDs = append(allSpaceIDs, spaceId)
	}
	lifecycles, err := s.loadSpaceLifecycles(project, allSpaceIDs)
	if err != nil {
		return nil, err
	}
	paletteSpaceIDs := []string{}
	paletteSubtrees := []navSubtreeKey{}
	for _, src := range sourceEntries {
		if (src.Kind != "space" && src.Kind != "subtree") || src.SpaceId.IsNull() {
			continue
		}
		space, _ := src.SpaceId.Get()
		lifecycle, exists := lifecycles[space]
		if !exists || lifecycle == "archived" {
			continue
		}
		if src.Kind == "space" {
			paletteSpaceIDs = append(paletteSpaceIDs, space)
		} else {
			rootNode, _ := src.RootNodeId.Get()
			paletteSubtrees = append(paletteSubtrees, navSubtreeKey{spaceID: space, rootNodeID: string(rootNode)})
		}
	}
	spaceDocs, err := s.loadSpaceDocumentIDs(paletteSpaceIDs)
	if err != nil {
		return nil, err
	}
	subtreeDocs, err := s.loadSubtreeDocumentIDs(paletteSubtrees)
	if err != nil {
		return nil, err
	}
	for _, src := range sourceEntries {
		if (src.Kind != "space" && src.Kind != "subtree") || src.SpaceId.IsNull() {
			// FAQ categories and API definitions do not enter the document
			// navigation builder palette (ADR-034, ADR-038).
			continue
		}
		space, _ := src.SpaceId.Get()
		key := string(src.Kind) + ":" + space + ":"
		var rootNode string
		if !src.RootNodeId.IsNull() {
			value, _ := src.RootNodeId.Get()
			rootNode = string(value)
			key += rootNode
		}
		lifecycle, exists := lifecycles[space]
		if !exists {
			palette[key] = []string{}
			continue
		}
		if lifecycle == "archived" {
			palette[key] = []string{}
			if !archived[space] {
				archived[space] = true
				archivedList = append(archivedList, space)
			}
			continue
		}
		var ids []string
		if src.Kind == "space" {
			ids = spaceDocs[space]
		} else {
			ids = subtreeDocs[navSubtreeKey{spaceID: space, rootNodeID: rootNode}]
		}
		if ids == nil {
			ids = []string{}
		}
		palette[key] = ids
	}
	subtreeKeysToLoad := []navSubtreeKey{}
	pendingSubtrees := []struct {
		nodeID string
		key    navSubtreeKey
	}{}
	for _, e := range stored {
		if e.node.Kind != "subtree" {
			if e.node.Kind == "page" {
				if document, ok := navScope(e.node.DocumentId); ok {
					pageDocs[document] = true
				}
			}
			continue
		}
		spaceId, _ := navScope(e.node.SpaceId)
		lifecycle, exists := lifecycles[spaceId]
		if !exists {
			continue
		}
		if lifecycle == "archived" {
			if !archived[spaceId] {
				archived[spaceId] = true
				archivedList = append(archivedList, spaceId)
			}
			continue
		}
		rootNode, _ := e.node.RootNodeId.Get()
		isCovered, err := covered(spaceId, string(rootNode))
		if err != nil {
			return nil, err
		}
		nodeID := string(e.node.NodeId)
		coveredCache[nodeID] = isCovered
		if !isCovered {
			continue
		}
		key := navSubtreeKey{spaceID: spaceId, rootNodeID: string(rootNode)}
		subtreeKeysToLoad = append(subtreeKeysToLoad, key)
		pendingSubtrees = append(pendingSubtrees, struct {
			nodeID string
			key    navSubtreeKey
		}{nodeID: nodeID, key: key})
	}
	loadedSubtrees, err := s.loadNavigationSubtrees(subtreeKeysToLoad)
	if err != nil {
		return nil, err
	}
	for _, item := range pendingSubtrees {
		if tree := loadedSubtrees[item.key]; tree != nil {
			generated[item.nodeID] = tree
		}
	}
	subtreeRoutes, claimedRoutes, ok := assignSubtreeRoutes(stored, generated)
	if !ok {
		return invalid("/nodes"), nil
	}
	previewClaimed := cloneRouteClaims(claimedRoutes)

	// Variant facts per (normalized Locale, document): editorial state, exact
	// approved pointer presence and default-Locale title.
	needed := map[string]bool{}
	for _, ids := range palette {
		for _, document := range ids {
			needed[document] = true
		}
	}
	for _, tree := range generated {
		for _, member := range tree.Documents {
			needed[*member.DocumentID] = true
		}
	}
	for document := range pageDocs {
		needed[document] = true
	}
	ids := make([]string, 0, len(needed))
	for document := range needed {
		ids = append(ids, document)
	}
	includeNonKdoc := siteIncludesNonKdocFiles(r.site.Draft)
	type variantFact struct {
		state    string
		approved bool
		title    string
	}
	variants := map[string]map[string]variantFact{}
	draftTitles := map[string]map[string]string{}
	nonKdocKinds := map[string]string{}
	nonKdocStates := map[string]variantFact{}
	slugs := map[string]*string{}
	if len(ids) > 0 {
		rows, err := s.tx.Query(s.ctx, "SELECT id,slug,document_kind FROM documents WHERE id = ANY($1) AND deleted_at IS NULL", ids)
		if err != nil {
			return nil, err
		}
		kdocIDs := make([]string, 0, len(ids))
		fileIDs := []string{}
		boardIDs := []string{}
		for rows.Next() {
			var docID, kind string
			var slug *string
			if e := rows.Scan(&docID, &slug, &kind); e != nil {
				rows.Close()
				return nil, e
			}
			slugs[docID] = slug
			switch kind {
			case "file":
				nonKdocKinds[docID] = "file"
				if includeNonKdoc {
					fileIDs = append(fileIDs, docID)
				}
			case "board":
				nonKdocKinds[docID] = "board"
				if includeNonKdoc {
					boardIDs = append(boardIDs, docID)
				}
			default:
				kdocIDs = append(kdocIDs, docID)
			}
		}
		if e := rows.Err(); e != nil {
			rows.Close()
			return nil, e
		}
		rows.Close()

		if len(kdocIDs) > 0 {
			rows, err = s.tx.Query(s.ctx, `SELECT dv.document_id,dv.locale,dv.editorial_state,dv.approved_revision,coalesce(dr.title,'') FROM document_variants dv
 LEFT JOIN document_revisions dr ON dr.document_id=dv.document_id AND dr.locale=dv.locale AND dr.revision_no=dv.approved_revision
 WHERE dv.document_id = ANY($1) AND dv.deleted_at IS NULL ORDER BY dv.document_id,dv.locale`, kdocIDs)
			if err != nil {
				return nil, err
			}
			for rows.Next() {
				var document, locale, state, title string
				var approved *int64
				if e := rows.Scan(&document, &locale, &state, &approved, &title); e != nil {
					rows.Close()
					return nil, e
				}
				key := normalizeLocale(locale)
				if variants[key] == nil {
					variants[key] = map[string]variantFact{}
				}
				variants[key][document] = variantFact{state: state, approved: approved != nil, title: title}
			}
			if e := rows.Err(); e != nil {
				rows.Close()
				return nil, e
			}
			rows.Close()
			rows, err = s.tx.Query(s.ctx, "SELECT w.document_id,w.locale,w.title FROM document_working_copies w JOIN document_variants dv USING(document_id,locale) WHERE w.document_id = ANY($1) AND dv.deleted_at IS NULL ORDER BY w.document_id,w.locale", kdocIDs)
			if err != nil {
				return nil, err
			}
			for rows.Next() {
				var document, locale, title string
				if e := rows.Scan(&document, &locale, &title); e != nil {
					rows.Close()
					return nil, e
				}
				key := normalizeLocale(locale)
				if draftTitles[key] == nil {
					draftTitles[key] = map[string]string{}
				}
				draftTitles[key][document] = title
			}
			if e := rows.Err(); e != nil {
				rows.Close()
				return nil, e
			}
			rows.Close()
		}
		if len(fileIDs) > 0 {
			rows, err = s.tx.Query(s.ctx, `SELECT fs.document_id, fs.editorial_state::text, fs.approved_version, fs.title, COALESCE(fv.original_filename, '')
 FROM document_file_states fs
 JOIN documents d ON d.id = fs.document_id
 LEFT JOIN document_file_versions fv ON fv.document_id = fs.document_id AND fv.version = COALESCE(fs.approved_version, fs.current_version)
 WHERE fs.document_id = ANY($1) AND d.deleted_at IS NULL`, fileIDs)
			if err != nil {
				return nil, err
			}
			for rows.Next() {
				var document, state, title, origFilename string
				var approved *int
				if e := rows.Scan(&document, &state, &approved, &title, &origFilename); e != nil {
					rows.Close()
					return nil, e
				}
				if strings.TrimSpace(title) == "" && origFilename != "" {
					title = defaultTitleFromFilename(origFilename)
				}
				nonKdocStates[document] = variantFact{state: state, approved: approved != nil, title: title}
			}
			if e := rows.Err(); e != nil {
				rows.Close()
				return nil, e
			}
			rows.Close()
		}
		if len(boardIDs) > 0 {
			rows, err = s.tx.Query(s.ctx, `SELECT bs.document_id, bs.editorial_state::text, bs.approved_version, bs.title
 FROM document_board_states bs
 JOIN documents d ON d.id = bs.document_id
 WHERE bs.document_id = ANY($1) AND d.deleted_at IS NULL`, boardIDs)
			if err != nil {
				return nil, err
			}
			for rows.Next() {
				var document, state, title string
				var approved *int
				if e := rows.Scan(&document, &state, &approved, &title); e != nil {
					rows.Close()
					return nil, e
				}
				nonKdocStates[document] = variantFact{state: state, approved: approved != nil, title: title}
			}
			if e := rows.Err(); e != nil {
				rows.Close()
				return nil, e
			}
			rows.Close()
		}
	}
	content := func(document string) navContent {
		if _, isNonKdoc := nonKdocKinds[document]; isNonKdoc {
			if !includeNonKdoc {
				return unusable(coreapi.MissingApprovedTranslation)
			}
			fact, has := nonKdocStates[document]
			switch {
			case has && fact.state != "archived" && fact.approved:
				return usableNav(false)
			case !has:
				return unusable(coreapi.MissingApprovedTranslation)
			case fact.state == "archived":
				return unusable(coreapi.ArchivedVariant)
			default:
				return unusable(coreapi.NoApprovedRevision)
			}
		}
		fact, has := variants[defaultKey][document]
		if has && fact.state != "archived" && fact.approved {
			return usableNav(false)
		}
		if fallbackKey != "" && fallbackKey != defaultKey {
			if fallback, ok := variants[fallbackKey][document]; ok && fallback.state != "archived" && fallback.approved {
				return usableNav(true)
			}
		}
		switch {
		case !has:
			return unusable(coreapi.MissingApprovedTranslation)
		case fact.state == "archived":
			return unusable(coreapi.ArchivedVariant)
		default:
			return unusable(coreapi.NoApprovedRevision)
		}
	}
	// Label cascade: the exact approved revision title that would publish,
	// then the fallback's approved title, then WorkingCopy draft titles, then
	// the identity itself. The builder labels what the build would label.
	navLabel := func(document string) string {
		if _, isNonKdoc := nonKdocKinds[document]; isNonKdoc {
			if fact, ok := nonKdocStates[document]; ok && strings.TrimSpace(fact.title) != "" {
				return fact.title
			}
			return document
		}
		if fact, ok := variants[defaultKey][document]; ok && fact.title != "" {
			return fact.title
		}
		if fallbackKey != "" {
			if fact, ok := variants[fallbackKey][document]; ok && fact.title != "" {
				return fact.title
			}
		}
		if title, ok := draftTitles[defaultKey][document]; ok && title != "" {
			return title
		}
		keys := make([]string, 0, len(draftTitles))
		for key := range draftTitles {
			keys = append(keys, key)
		}
		sort.Strings(keys)
		for _, key := range keys {
			if title, ok := draftTitles[key][document]; ok && title != "" {
				return title
			}
		}
		return document
	}

	// Resolve the stored tree depth-first; subtree references expand the
	// space_nodes hierarchy with reference-health state, everything else passes through.
	conflicts := map[string][]string{}
	claim := func(route string, nodeId string) {
		conflicts[route] = append(conflicts[route], nodeId)
	}
	reservedIDs := make(map[string]bool, len(stored))
	for _, e := range stored {
		reservedIDs[string(e.node.NodeId)] = true
	}
	seenNode := map[string]bool{}
	remainingBudget := max(0, s.api.siteNavigationMaxNodes()-len(stored))
	lost := []coreapi.NavigationLostSource{}
	var resolve func(list []coreapi.SiteNavigationNode, depth int) ([]coreapi.ResolvedNavigationNode, bool, error)
	resolve = func(list []coreapi.SiteNavigationNode, depth int) ([]coreapi.ResolvedNavigationNode, bool, error) {
		out := make([]coreapi.ResolvedNavigationNode, 0, len(list))
		for i := range list {
			n := &list[i]
			item := coreapi.ResolvedNavigationNode{
				Kind: coreapi.ResolvedNavigationNodeKind(n.Kind), NodeId: n.NodeId, Label: n.Label, Labels: n.Labels,
				Route: n.Route, DocumentId: n.DocumentId, SpaceId: n.SpaceId, RootNodeId: n.RootNodeId,
				State: coreapi.ResolvedNavigationNodeStateOk, Publishable: false, Fallback: false,
				UnusableReason: nullable.NewNullNullable[coreapi.NavigationUnusableReason](),
				Children:       nullable.NewNullNullable[[]coreapi.ResolvedNavigationNode](),
			}
			switch n.Kind {
			case "group":
				children := []coreapi.SiteNavigationNode{}
				if !n.Children.IsNull() {
					children, _ = n.Children.Get()
				}
				resolved, ok, err := resolve(children, depth+1)
				if err != nil {
					return nil, false, err
				}
				if !ok {
					return nil, false, nil
				}
				if len(resolved) > 0 {
					item.Children = nullable.NewNullableWithValue(resolved)
				}
				claim(string(n.Route), string(n.NodeId))
			case "page":
				document, _ := navScope(n.DocumentId)
				state := content(document)
				item.Publishable, item.Fallback, item.UnusableReason = state.publishable, state.fallback, state.reason
				claim(string(n.Route), string(n.NodeId))
				// A page may carry manual child pages (wiki hierarchy); the
				// parent stays a real document link and each child resolves
				// with the same visibility rules.
				if !n.Children.IsNull() {
					children, _ := n.Children.Get()
					resolved, ok, err := resolve(children, depth+1)
					if err != nil {
						return nil, false, err
					}
					if !ok {
						return nil, false, nil
					}
					if len(resolved) > 0 {
						item.Children = nullable.NewNullableWithValue(resolved)
					}
				}
			case "subtree":
				spaceId, _ := navScope(n.SpaceId)
				rootNodeId, _ := navScope(n.RootNodeId)
				var exists bool
				if err := s.tx.QueryRow(s.ctx, `SELECT EXISTS(SELECT 1 FROM space_nodes n JOIN spaces sp ON sp.id=n.space_id WHERE n.id=$1 AND n.space_id=$2 AND sp.project_id=$3)`, rootNodeId, spaceId, project).Scan(&exists); err != nil {
					return nil, false, err
				}
				claim(string(n.Route), string(n.NodeId))
				switch {
				case !exists:
					item.State = coreapi.ResolvedNavigationNodeStateMissingNode
					lost = append(lost, coreapi.NavigationLostSource{NodeId: n.NodeId, SpaceId: coreapi.Id(spaceId), RootNodeId: n.RootNodeId, Reason: coreapi.NavigationLostSourceReasonMissingNode})
				case archived[spaceId]:
					item.State = coreapi.ResolvedNavigationNodeStateArchivedSpace
					lost = append(lost, coreapi.NavigationLostSource{NodeId: n.NodeId, SpaceId: coreapi.Id(spaceId), RootNodeId: n.RootNodeId, Reason: coreapi.NavigationLostSourceReasonArchivedSpace})
				case !coveredCache[string(n.NodeId)]:
					item.State = coreapi.ResolvedNavigationNodeStateOutsideSources
					lost = append(lost, coreapi.NavigationLostSource{NodeId: n.NodeId, SpaceId: coreapi.Id(spaceId), RootNodeId: n.RootNodeId, Reason: coreapi.NavigationLostSourceReasonOutsideSources})
				default:
					tree := generated[string(n.NodeId)]
					var seeds []*subtreeSpaceNode
					spaceDefault := ""
					if tree != nil {
						seeds = tree.ExpandSeeds
						spaceDefault = tree.SpaceDefaultLocale
					}
					folderLabel := func(fn *subtreeSpaceNode) (string, *map[string]string) {
						label := resolveSubtreeFolderLabel(fn.Name, fn.Labels, defaultKey, spaceDefault, fallbackKey, fn.ID)
						labels := previewFolderLabels(fn.Name, fn.Labels, spaceDefault, defaultKey)
						return label, labels
					}
					prefix := strings.TrimRight(string(n.Route), "/")
					children, stats, ok := expandSubtreeForPreview(
						string(n.NodeId), prefix, depth+1, seeds,
						subtreeRoutes[string(n.NodeId)], previewClaimed,
						seenNode, reservedIDs, &remainingBudget,
						content, navLabel, folderLabel, claim,
					)
					if !ok {
						return nil, false, nil
					}
					if children == nil {
						children = []coreapi.ResolvedNavigationNode{}
					}
					item.GeneratedCount = stats.generatedCount
					item.PublishableCount = stats.publishableCount
					item.Children = nullable.NewNullableWithValue(children)
				}
			}
			out = append(out, item)
		}
		return out, true, nil
	}
	resolved, ok, err := resolve(nodes, 1)
	if err != nil {
		return nil, err
	}
	if !ok {
		return invalid("/nodes"), nil
	}
	conflictList := []coreapi.NavigationRouteConflict{}
	for route, owners := range conflicts {
		if len(owners) < 2 {
			continue
		}
		unique := append([]string{}, owners...)
		sort.Strings(unique)
		deduped := unique[:0]
		for i, owner := range unique {
			if i == 0 || owner != unique[i-1] {
				deduped = append(deduped, owner)
			}
		}
		nodeIds := make([]coreapi.Id, 0, len(deduped))
		for _, owner := range deduped {
			nodeIds = append(nodeIds, coreapi.Id(owner))
		}
		conflictList = append(conflictList, coreapi.NavigationRouteConflict{Route: coreapi.NavigationRoute(route), NodeIds: nodeIds})
	}
	sort.Slice(conflictList, func(i, j int) bool { return conflictList[i].Route < conflictList[j].Route })
	available := []coreapi.NavigationAvailableEntry{}
	for _, src := range sourceEntries {
		if (src.Kind != "space" && src.Kind != "subtree") || src.SpaceId.IsNull() {
			continue
		}
		space, _ := src.SpaceId.Get()
		key := string(src.Kind) + ":" + space + ":"
		if !src.RootNodeId.IsNull() {
			value, _ := src.RootNodeId.Get()
			key += string(value)
		}
		entry := coreapi.NavigationAvailableEntry{
			Kind: coreapi.NavigationAvailableEntryKind(src.Kind), Label: src.Label,
			SpaceId: coreapi.Id(space), RootNodeId: src.RootNodeId, ArchivedSpace: archived[space],
			Documents: []coreapi.NavigationAvailableDocument{},
		}
		for _, document := range palette[key] {
			state := content(document)
			entry.Documents = append(entry.Documents, coreapi.NavigationAvailableDocument{
				DocumentId: coreapi.Id(document), Label: navLabel(document), Slug: slugs[document],
				Publishable: state.publishable, Fallback: state.fallback, UnusableReason: state.reason,
			})
		}
		available = append(available, entry)
	}
	maxNodes := s.api.siteNavigationMaxNodes()
	return &projectResponse{status: 200, body: coreapi.SiteNavigationResolution{
		SiteId: id, ProjectId: project, MaxNodes: &maxNodes,
		DefaultLocale: r.site.Draft.DefaultLocale, FallbackLocale: r.site.Draft.FallbackLocale,
		MissingLocalePolicy: coreapi.SiteNavigationResolutionMissingLocalePolicy(r.site.Draft.MissingLocalePolicy),
		Nodes:               resolved, Conflicts: conflictList, LostSources: lost,
		ArchivedSpaces: archivedList, Available: available,
	}}, nil
}

type previewSubtreeStats struct {
	generatedCount   int
	publishableCount int
}

func subtreeHasAnyDoc(node *subtreeSpaceNode) bool {
	if node == nil {
		return false
	}
	if node.Kind == "document" && node.DocumentID != nil {
		return true
	}
	for _, child := range node.Children {
		if subtreeHasAnyDoc(child) {
			return true
		}
	}
	return false
}

func expandSubtreeForPreview(
	subtreeNodeID, prefix string,
	curDepth int,
	seeds []*subtreeSpaceNode,
	docRoutes map[string]string,
	previewClaimed map[string]bool,
	seenNode, reservedIDs map[string]bool,
	budget *int,
	content func(string) navContent,
	navLabel func(string) string,
	folderLabel func(*subtreeSpaceNode) (string, *map[string]string),
	claim func(route, nodeID string),
) ([]coreapi.ResolvedNavigationNode, previewSubtreeStats, bool) {
	var flatten func(list []*subtreeSpaceNode) ([]coreapi.ResolvedNavigationNode, previewSubtreeStats, bool)
	flatten = func(list []*subtreeSpaceNode) ([]coreapi.ResolvedNavigationNode, previewSubtreeStats, bool) {
		var out []coreapi.ResolvedNavigationNode
		var stats previewSubtreeStats
		for _, node := range list {
			if *budget <= 0 {
				break
			}
			if node.Kind == "folder" {
				flat, subStats, ok := flatten(node.Children)
				if !ok {
					return nil, previewSubtreeStats{}, false
				}
				out = append(out, flat...)
				stats.generatedCount += subStats.generatedCount
				stats.publishableCount += subStats.publishableCount
				continue
			}
			if node.DocumentID == nil {
				continue
			}
			*budget--
			docID := *node.DocumentID
			state := content(docID)
			childID := uniqueGeneratedNavID(seenNode, reservedIDs, subtreeNodeID, docID)
			route := docRoutes[docID]
			claim(route, childID)
			out = append(out, coreapi.ResolvedNavigationNode{
				Kind: coreapi.ResolvedNavigationNodeKindPage, NodeId: coreapi.Id(childID),
				Label: navLabel(docID), Route: coreapi.NavigationRoute(route),
				DocumentId:  nullable.NewNullableWithValue(coreapi.NullableId(docID)),
				SpaceId:     nullable.NewNullNullable[coreapi.NullableId](),
				RootNodeId:  nullable.NewNullNullable[coreapi.NullableId](),
				State:       coreapi.ResolvedNavigationNodeStateOk,
				Publishable: state.publishable, Fallback: state.fallback, UnusableReason: state.reason,
				Children: nullable.NewNullNullable[[]coreapi.ResolvedNavigationNode](),
			})
			stats.generatedCount++
			if state.publishable {
				stats.publishableCount++
			}
			if *budget > 0 && len(node.Children) > 0 {
				flat, subStats, ok := flatten(node.Children)
				if !ok {
					return nil, previewSubtreeStats{}, false
				}
				out = append(out, flat...)
				stats.generatedCount += subStats.generatedCount
				stats.publishableCount += subStats.publishableCount
			}
		}
		return out, stats, true
	}

	if curDepth >= maxNavigationDepth {
		return flatten(seeds)
	}

	var out []coreapi.ResolvedNavigationNode
	var stats previewSubtreeStats
	for _, node := range seeds {
		if *budget <= 0 {
			break
		}
		if node.Kind == "folder" {
			if !subtreeHasAnyDoc(node) {
				continue
			}
			if *budget >= 2 {
				*budget--
				children, subStats, ok := expandSubtreeForPreview(
					subtreeNodeID, prefix, curDepth+1, node.Children,
					docRoutes, previewClaimed, seenNode, reservedIDs, budget,
					content, navLabel, folderLabel, claim,
				)
				if !ok {
					return nil, previewSubtreeStats{}, false
				}
				if len(children) == 0 {
					*budget++
					continue
				}
				groupID := uniqueGeneratedNavID(seenNode, reservedIDs, subtreeNodeID, node.ID)
				route := claimContentRoute(previewClaimed, prefix, folderRouteSlug(node.ID, node.Slug), node.ID)
				if route == "" {
					return nil, previewSubtreeStats{}, false
				}
				claim(route, groupID)
				label := stringOrEmpty(node.Name)
				var labels *map[string]string
				if folderLabel != nil {
					label, labels = folderLabel(node)
				}
				if label == "" {
					label = node.ID
				}
				out = append(out, coreapi.ResolvedNavigationNode{
					Kind: coreapi.ResolvedNavigationNodeKindGroup, NodeId: coreapi.Id(groupID),
					Label: label, Labels: labels, Route: coreapi.NavigationRoute(route),
					DocumentId:       nullable.NewNullNullable[coreapi.NullableId](),
					SpaceId:          nullable.NewNullNullable[coreapi.NullableId](),
					RootNodeId:       nullable.NewNullNullable[coreapi.NullableId](),
					State:            coreapi.ResolvedNavigationNodeStateOk,
					Publishable:      subStats.publishableCount > 0,
					Fallback:         false,
					UnusableReason:   nullable.NewNullNullable[coreapi.NavigationUnusableReason](),
					GeneratedCount:   subStats.generatedCount,
					PublishableCount: subStats.publishableCount,
					Children:         nullable.NewNullableWithValue(children),
				})
				stats.generatedCount += subStats.generatedCount
				stats.publishableCount += subStats.publishableCount
			} else {
				flat, flatStats, ok := flatten(node.Children)
				if !ok {
					return nil, previewSubtreeStats{}, false
				}
				out = append(out, flat...)
				stats.generatedCount += flatStats.generatedCount
				stats.publishableCount += flatStats.publishableCount
			}
			continue
		}
		if node.DocumentID == nil {
			continue
		}
		*budget--
		docID := *node.DocumentID
		state := content(docID)
		childID := uniqueGeneratedNavID(seenNode, reservedIDs, subtreeNodeID, docID)
		route := docRoutes[docID]
		claim(route, childID)
		var children []coreapi.ResolvedNavigationNode
		var subStats previewSubtreeStats
		if *budget > 0 && len(node.Children) > 0 {
			var ok bool
			children, subStats, ok = expandSubtreeForPreview(
				subtreeNodeID, prefix, curDepth+1, node.Children,
				docRoutes, previewClaimed, seenNode, reservedIDs, budget,
				content, navLabel, folderLabel, claim,
			)
			if !ok {
				return nil, previewSubtreeStats{}, false
			}
		}
		child := coreapi.ResolvedNavigationNode{
			Kind: coreapi.ResolvedNavigationNodeKindPage, NodeId: coreapi.Id(childID),
			Label: navLabel(docID), Route: coreapi.NavigationRoute(route),
			DocumentId:  nullable.NewNullableWithValue(coreapi.NullableId(docID)),
			SpaceId:     nullable.NewNullNullable[coreapi.NullableId](),
			RootNodeId:  nullable.NewNullNullable[coreapi.NullableId](),
			State:       coreapi.ResolvedNavigationNodeStateOk,
			Publishable: state.publishable, Fallback: state.fallback, UnusableReason: state.reason,
			GeneratedCount:   subStats.generatedCount,
			PublishableCount: subStats.publishableCount,
			Children:         nullable.NewNullNullable[[]coreapi.ResolvedNavigationNode](),
		}
		if len(children) > 0 {
			child.Children = nullable.NewNullableWithValue(children)
		}
		out = append(out, child)
		stats.generatedCount += 1 + subStats.generatedCount
		if state.publishable {
			stats.publishableCount++
		}
		stats.publishableCount += subStats.publishableCount
	}
	return out, stats, true
}
