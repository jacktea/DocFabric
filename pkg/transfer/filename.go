package transfer

import (
	"path"
	"strings"
	"unicode/utf8"
)

const (
	// MaxFilenameRunes caps sanitized file and folder names across platforms.
	MaxFilenameRunes = 120
	defaultNodeName  = "untitled"
)

var windowsReservedNames = map[string]bool{
	"CON": true, "PRN": true, "AUX": true, "NUL": true,
	"COM1": true, "COM2": true, "COM3": true, "COM4": true, "COM5": true,
	"COM6": true, "COM7": true, "COM8": true, "COM9": true,
	"LPT1": true, "LPT2": true, "LPT3": true, "LPT4": true, "LPT5": true,
	"LPT6": true, "LPT7": true, "LPT8": true, "LPT9": true,
}

// SanitizeFilename normalizes a raw node or asset title into a cross-platform
// safe path segment (no slashes, control chars, reserved Windows device names,
// leading/trailing spaces or dots, and <= 120 runes). The boolean return value
// reports whether the input had to be altered.
func SanitizeFilename(raw, fallback string) (string, bool) {
	if strings.TrimSpace(fallback) == "" {
		fallback = defaultNodeName
	}
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		sanitized, _ := sanitizeSegment(fallback, defaultNodeName)
		return sanitized, true
	}
	sanitized, altered := sanitizeSegment(trimmed, fallback)
	if sanitized != raw {
		altered = true
	}
	return sanitized, altered
}

// SanitizeAssetFilename normalizes an asset filename while preserving its file
// extension within the 120-rune budget.
func SanitizeAssetFilename(raw, fallbackStem, fallbackExt string) (string, bool) {
	if fallbackStem == "" {
		fallbackStem = "asset"
	}
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		stem, _ := sanitizeSegment(fallbackStem, "asset")
		ext := sanitizeExt(fallbackExt)
		return stem + ext, true
	}
	// Strip any directory prefix to guard against path traversal.
	base := path.Base(strings.ReplaceAll(trimmed, "\\", "/"))
	ext := path.Ext(base)
	stemRaw := strings.TrimSuffix(base, ext)
	cleanExt := sanitizeExt(ext)
	if cleanExt == "" && fallbackExt != "" {
		cleanExt = sanitizeExt(fallbackExt)
	}
	maxStem := MaxFilenameRunes - utf8.RuneCountInString(cleanExt)
	if maxStem < 1 {
		maxStem = 1
	}
	stem, altered := sanitizeSegmentWithLimit(stemRaw, fallbackStem, maxStem)
	out := stem + cleanExt
	if out != raw {
		altered = true
	}
	return out, altered
}

func sanitizeExt(ext string) string {
	ext = strings.TrimSpace(ext)
	if ext == "" || ext == "." {
		return ""
	}
	if !strings.HasPrefix(ext, ".") {
		ext = "." + ext
	}
	var b strings.Builder
	b.WriteByte('.')
	for _, r := range ext[1:] {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
		}
	}
	if b.Len() <= 1 {
		return ""
	}
	return strings.ToLower(b.String())
}

func sanitizeSegment(raw, fallback string) (string, bool) {
	return sanitizeSegmentWithLimit(raw, fallback, MaxFilenameRunes)
}

func sanitizeSegmentWithLimit(raw, fallback string, limit int) (string, bool) {
	if limit < 1 {
		limit = 1
	}
	var b strings.Builder
	altered := false
	for _, r := range raw {
		if isIllegalFilenameRune(r) {
			b.WriteByte('-')
			altered = true
			continue
		}
		b.WriteRune(r)
	}
	s := strings.Trim(b.String(), " .")
	if s != b.String() {
		altered = true
	}
	if s == "" || s == "." || s == ".." {
		s = strings.Trim(fallback, " .")
		if s == "" || s == "." || s == ".." {
			s = defaultNodeName
		}
		altered = true
	}
	if utf8.RuneCountInString(s) > limit {
		s = truncateRunes(s, limit)
		s = strings.TrimRight(s, " .")
		if s == "" {
			s = defaultNodeName
		}
		altered = true
	}
	if windowsReservedNames[strings.ToUpper(s)] {
		suffix := "_"
		if utf8.RuneCountInString(s)+1 > limit {
			s = truncateRunes(s, limit-1)
		}
		s += suffix
		altered = true
	}
	return s, altered
}

func isIllegalFilenameRune(r rune) bool {
	if r < 0x20 || r == 0x7f {
		return true
	}
	switch r {
	case '/', '\\', ':', '*', '?', '"', '<', '>', '|':
		return true
	default:
		return false
	}
}

func truncateRunes(s string, maxRunes int) string {
	if maxRunes <= 0 {
		return ""
	}
	count := 0
	for i := range s {
		if count == maxRunes {
			return s[:i]
		}
		count++
	}
	return s
}

// NameDeduplicator allocates unique sibling names (case-insensitively) within
// one directory level by appending " (2)", " (3)", ... on collisions.
type NameDeduplicator struct {
	used map[string]int
}

// NewNameDeduplicator creates a fresh sibling name deduplicator.
func NewNameDeduplicator() *NameDeduplicator {
	return &NameDeduplicator{used: make(map[string]int)}
}

// Allocate returns a unique name in the current directory level and reports
// whether a deduplication suffix had to be added.
func (d *NameDeduplicator) Allocate(sanitized string) (string, bool) {
	if sanitized == "" {
		sanitized = defaultNodeName
	}
	key := strings.ToLower(sanitized)
	if _, exists := d.used[key]; !exists {
		d.used[key] = 1
		return sanitized, false
	}
	n := d.used[key] + 1
	for {
		suffix := " (" + itoa(n) + ")"
		maxBase := MaxFilenameRunes - utf8.RuneCountInString(suffix)
		if maxBase < 1 {
			maxBase = 1
		}
		base := truncateRunes(sanitized, maxBase)
		base = strings.TrimRight(base, " .")
		if base == "" {
			base = defaultNodeName
		}
		candidate := base + suffix
		candKey := strings.ToLower(candidate)
		if _, exists := d.used[candKey]; !exists {
			d.used[key] = n
			d.used[candKey] = 1
			return candidate, true
		}
		n++
	}
}

// AllocateWithExt deduplicates filenames that carry an extension (such as
// assets/<name>.<ext>), placing the " (2)" counter before the extension.
func (d *NameDeduplicator) AllocateWithExt(sanitized string) (string, bool) {
	if sanitized == "" {
		sanitized = defaultNodeName
	}
	key := strings.ToLower(sanitized)
	if _, exists := d.used[key]; !exists {
		d.used[key] = 1
		return sanitized, false
	}
	ext := path.Ext(sanitized)
	stem := strings.TrimSuffix(sanitized, ext)
	n := d.used[key] + 1
	for {
		suffix := " (" + itoa(n) + ")"
		maxStem := MaxFilenameRunes - utf8.RuneCountInString(ext) - utf8.RuneCountInString(suffix)
		if maxStem < 1 {
			maxStem = 1
		}
		base := truncateRunes(stem, maxStem)
		base = strings.TrimRight(base, " .")
		if base == "" {
			base = "asset"
		}
		candidate := base + suffix + ext
		candKey := strings.ToLower(candidate)
		if _, exists := d.used[candKey]; !exists {
			d.used[key] = n
			d.used[candKey] = 1
			return candidate, true
		}
		n++
	}
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var buf [20]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	return string(buf[i:])
}
