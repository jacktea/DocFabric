package core

import (
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	pinyin "github.com/mozillazg/go-pinyin"
	"golang.org/x/text/unicode/norm"
)

const maxContentSlug = 64

var contentSlugPattern = regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+)*$`)

func requestedContentSlug(body map[string]json.RawMessage) (*string, *projectResponse) {
	raw, ok := body["slug"]
	if !ok {
		return nil, nil
	}
	var slug string
	if json.Unmarshal(raw, &slug) != nil || len(slug) > maxContentSlug || !contentSlugPattern.MatchString(slug) {
		return nil, invalid("/slug")
	}
	return &slug, nil
}

func slugFromTitle(title, fallback string) string {
	var words []string
	var latin strings.Builder
	flush := func() {
		if latin.Len() > 0 {
			words = append(words, latin.String())
			latin.Reset()
		}
	}
	args := pinyin.NewArgs()
	for _, r := range norm.NFKD.String(strings.ToLower(title)) {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9':
			latin.WriteRune(r)
		case unicode.IsMark(r):
		case unicode.Is(unicode.Han, r):
			flush()
			syllables := pinyin.SinglePinyin(r, args)
			if len(syllables) > 0 && contentSlugPattern.MatchString(syllables[0]) {
				words = append(words, syllables[0])
			}
		default:
			flush()
		}
	}
	flush()
	if len(words) == 0 {
		return fallback
	}
	return truncateSlug(strings.Join(words, "-"), maxContentSlug)
}

func truncateSlug(value string, limit int) string {
	if len(value) <= limit {
		return value
	}
	return strings.TrimRight(value[:limit], "-")
}

// Creation holds the Project's write lock. All other Core writes to these
// columns hold at least its read lock, so allocation sees each committed slug.
// Database uniqueness also guards against writes outside Core.
func (s *projectSession) allocateContentSlug(space, title, kind string, explicit *string) (string, error) {
	if explicit != nil {
		return *explicit, nil
	}
	query := "SELECT slug FROM documents WHERE space_id=$1 AND slug IS NOT NULL AND deleted_at IS NULL"
	fallback := "page"
	if kind == "folder" {
		query = "SELECT slug FROM space_nodes WHERE space_id=$1 AND kind='folder' AND slug IS NOT NULL"
		fallback = "folder"
	}
	rows, err := s.tx.Query(s.ctx, query, space)
	if err != nil {
		return "", err
	}
	values, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return "", err
	}
	base := slugFromTitle(title, fallback)
	used := make(map[string]bool, len(values))
	for _, slug := range values {
		used[slug] = true
	}
	slug := base
	for suffix := 2; used[slug]; suffix++ {
		tail := "-" + strconv.Itoa(suffix)
		slug = truncateSlug(base, maxContentSlug-len(tail)) + tail
	}
	return slug, nil
}

func contentSlugWriteError(err error) (*projectResponse, error) {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" &&
		slices.Contains([]string{"documents_space_slug_key", "documents_space_slug_active_key", "space_nodes_space_slug_key"}, pgErr.ConstraintName) {
		reject := invalid("/slug")
		reject.body.(map[string]any)["errors"] = []map[string]string{{"pointer": "/slug", "code": "slug_taken"}}
		return reject, nil
	}
	return nil, err
}

func documentRouteSlug(document string, slug *string) string {
	if slug != nil {
		return *slug
	}
	return "page-" + digest(document)[:10]
}

// Paths may coexist with authored routes that differ only by capitalization or
// trailing slash on the HTTP surface but resolve to the same static file.
func slugRouteKey(route string) string {
	return strings.ToLower(strings.TrimRight(route, "/"))
}

func claimContentRoute(claimed map[string]bool, prefix, slug, document string) string {
	limit := min(maxContentSlug, maxNavigationRoute-len(prefix)-1)
	if limit < 1 {
		return ""
	}
	slug = truncateSlug(slug, limit)
	route := prefix + "/" + slug
	if claimed[slugRouteKey(route)] {
		tail := "-" + digest(document)[:8]
		if len(tail) >= limit {
			return ""
		}
		base := truncateSlug(slug, limit-len(tail)) + tail
		route = prefix + "/" + base
		for suffix := 2; claimed[slugRouteKey(route)]; suffix++ {
			tail := "-" + strconv.Itoa(suffix)
			if len(tail) >= limit {
				return ""
			}
			route = prefix + "/" + truncateSlug(base, limit-len(tail)) + tail
		}
	}
	claimed[slugRouteKey(route)] = true
	return route
}
