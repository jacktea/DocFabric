package nativepkg

import (
	"strconv"
	"strings"
)

const maxSlugLen = 64

// DisambiguateSlug resolves slug collisions within one scope by appending
// -2, -3, ... while keeping total length <= 64 and ensuring no trailing '-'.
func DisambiguateSlug(base string, taken map[string]bool) (string, bool) {
	clean := strings.Trim(base, "-")
	if clean == "" {
		clean = "item"
	}
	if len(clean) > maxSlugLen {
		clean = strings.TrimRight(clean[:maxSlugLen], "-")
		if clean == "" {
			clean = "item"
		}
	}
	if taken == nil || !taken[clean] {
		return clean, false
	}
	for suffixNum := 2; ; suffixNum++ {
		suffix := "-" + strconv.Itoa(suffixNum)
		maxBase := maxSlugLen - len(suffix)
		prefix := clean
		if len(prefix) > maxBase {
			prefix = strings.TrimRight(prefix[:maxBase], "-")
			if prefix == "" {
				prefix = "item"
				if len(prefix) > maxBase {
					prefix = "x"
				}
			}
		}
		candidate := prefix + suffix
		if !taken[candidate] {
			return candidate, true
		}
	}
}

// SlugRegistry tracks occupied slugs per scope key (for example parent node ID
// or "space" for space slugs) and deterministically disambiguates collisions.
type SlugRegistry struct {
	scopes map[string]map[string]bool
}

// NewSlugRegistry creates an empty SlugRegistry.
func NewSlugRegistry() *SlugRegistry {
	return &SlugRegistry{
		scopes: make(map[string]map[string]bool),
	}
}

// Seed marks an already-occupied slug in scopeKey (for example existing target
// sibling slugs before import begins).
func (r *SlugRegistry) Seed(scopeKey, slug string) {
	if r == nil || slug == "" {
		return
	}
	if r.scopes == nil {
		r.scopes = make(map[string]map[string]bool)
	}
	taken := r.scopes[scopeKey]
	if taken == nil {
		taken = make(map[string]bool)
		r.scopes[scopeKey] = taken
	}
	taken[slug] = true
}

// Reserve allocates a unique slug within scopeKey based on base and reports
// whether disambiguation (-2, -3, ...) occurred.
func (r *SlugRegistry) Reserve(scopeKey, base string) (string, bool) {
	if r == nil {
		return DisambiguateSlug(base, nil)
	}
	if r.scopes == nil {
		r.scopes = make(map[string]map[string]bool)
	}
	taken := r.scopes[scopeKey]
	if taken == nil {
		taken = make(map[string]bool)
		r.scopes[scopeKey] = taken
	}
	resolved, disambiguated := DisambiguateSlug(base, taken)
	taken[resolved] = true
	return resolved, disambiguated
}
