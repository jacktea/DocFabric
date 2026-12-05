package transfer

import "strings"

var calloutLabelsByLang = map[string]map[string]string{
	"zh": {
		"info":    "说明",
		"tip":     "提示",
		"warning": "警告",
		"danger":  "重要",
	},
	"en": {
		"info":    "Note",
		"tip":     "Tip",
		"warning": "Warning",
		"danger":  "Important",
	},
	"ja": {
		"info":    "注記",
		"tip":     "ヒント",
		"warning": "警告",
		"danger":  "重要",
	},
	"ko": {
		"info":    "참고",
		"tip":     "팁",
		"warning": "경고",
		"danger":  "중요",
	},
	"fr": {
		"info":    "Note",
		"tip":     "Astuce",
		"warning": "Avertissement",
		"danger":  "Important",
	},
	"de": {
		"info":    "Hinweis",
		"tip":     "Tipp",
		"warning": "Warnung",
		"danger":  "Wichtig",
	},
	"es": {
		"info":    "Nota",
		"tip":     "Consejo",
		"warning": "Advertencia",
		"danger":  "Importante",
	},
}

var knownCalloutLabels = func() map[string]bool {
	set := map[string]bool{
		// Historical labels emitted by earlier DOCX/PDF/EPUB exports so round-trip
		// DOCX import remains backwards-compatible with previously exported files.
		"信息":     true,
		"危险":     true,
		"Info":   true,
		"Danger": true,
	}
	for _, table := range calloutLabelsByLang {
		for _, label := range table {
			set[label] = true
		}
	}
	return set
}()

// PrimaryLanguageSubtag returns the normalized lowercase primary language
// subtag of a BCP-47 locale (e.g. "zh-CN" -> "zh", "en_US" -> "en").
func PrimaryLanguageSubtag(locale string) string {
	trimmed := strings.ToLower(strings.TrimSpace(locale))
	if trimmed == "" {
		return ""
	}
	if idx := strings.IndexAny(trimmed, "-_"); idx >= 0 {
		return trimmed[:idx]
	}
	return trimmed
}

// IsChineseLocale reports whether locale resolves to Chinese ("zh" / "zh-*").
func IsChineseLocale(locale string) bool {
	return PrimaryLanguageSubtag(locale) == "zh"
}

// CalloutLabel returns the localized callout title matching @docfabric/kdoc-renderer
// and @docfabric/kdoc-editor for the given kind and document locale.
// Empty locales default to Chinese; unrecognized non-Chinese locales fall back to English.
func CalloutLabel(kind, locale string) string {
	lang := PrimaryLanguageSubtag(locale)
	if lang == "" {
		lang = "zh"
	}
	table, ok := calloutLabelsByLang[lang]
	if !ok {
		table = calloutLabelsByLang["en"]
	}
	if label, exists := table[kind]; exists {
		return label
	}
	return table["info"]
}

// IsKnownCalloutLabel reports whether text matches any localized callout title
// (or historical export label) so DOCX import can strip leading callout headers.
func IsKnownCalloutLabel(text string) bool {
	return knownCalloutLabels[strings.TrimSpace(text)]
}
