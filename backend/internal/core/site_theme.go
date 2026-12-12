package core

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

// Site presentation theme is draft configuration (P3-T004, extended by P3-T039
// / ADR-058): a closed set of eight color-token overrides plus controlled
// SiteAppearance resolved against the five dual-mode template presets. Nothing
// mutates current Publication pointers or content entities.
const selectSiteTheme = `SELECT overrides,appearance,metadata_version FROM site_theme`

var themeColorPattern = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)
var appearanceSafeURLPattern = regexp.MustCompile(`^(?:/$|/[^/\s\x00-\x1f\x7f<>"\\][^\s\x00-\x1f\x7f<>"\\]*|https?://[^\s\x00-\x1f\x7f<>"\\]+)$`)

var safeAppearanceImageMediaTypes = map[string]bool{
	"image/png":     true,
	"image/jpeg":    true,
	"image/webp":    true,
	"image/svg+xml": true,
	"image/x-icon":  true,
}

// IsSafeAppearanceImageMediaType reports whether mediaType is allowed for
// Site appearance branding assets (Logo, Dark Logo, Favicon).
func IsSafeAppearanceImageMediaType(mediaType string) bool {
	return safeAppearanceImageMediaTypes[mediaType]
}

type siteThemeRow struct {
	overrides  []byte
	appearance []byte
	version    string
}

func (s *projectSession) loadSiteTheme(site string, write bool) (siteThemeRow, error) {
	lock := " FOR SHARE"
	if write {
		lock = " FOR UPDATE"
	}
	var r siteThemeRow
	err := s.tx.QueryRow(s.ctx, selectSiteTheme+" WHERE site_id=$1"+lock, site).Scan(&r.overrides, &r.appearance, &r.version)
	if errors.Is(err, pgx.ErrNoRows) {
		return siteThemeRow{overrides: []byte("{}"), appearance: []byte("{}"), version: "empty"}, nil
	}
	if err == nil && len(r.appearance) == 0 {
		r.appearance = []byte("{}")
	}
	return r, err
}

func (s *projectSession) siteThemeETag(site, presetKey string, row siteThemeRow, auth coreapi.AuthorizationContext) string {
	// The stored overrides/appearance are jsonb, whose canonical key order
	// differs from the wire marshal; the rotating metadata token plus draft
	// preset key is the change detector.
	return `"` + etagFromJSON(row.version+site+presetKey, auth) + `"`
}

// themeBaseline is the legacy frozen baseline kept as the fallback palette when
// a Site carries an unrecognized themePreset (recognized=false).
var themeBaseline = map[string]coreapi.ThemeColor{
	"brandPrimary":        "#4338CA",
	"pageBackground":      "#FFFFFF",
	"bodyText":            "#1E293B",
	"bodyLink":            "",
	"sidebarBackground":   "#F8FAFC",
	"mutedText":           "#64748B",
	"borderDivider":       "#E2E8F0",
	"containerBackground": "#F1F5F9",
}

// darkThemeBaseline is the paired dark-mode fallback for unrecognized presets.
var darkThemeBaseline = map[string]coreapi.ThemeColor{
	"brandPrimary":        "#818CF8",
	"pageBackground":      "#0E0E11",
	"bodyText":            "#F4F4F5",
	"bodyLink":            "",
	"sidebarBackground":   "#15151A",
	"mutedText":           "#A1A1AA",
	"borderDivider":       "#2E2E38",
	"containerBackground": "#15151A",
}

type siteThemePresetSpec struct {
	label               string
	description         string
	recommendedHomeMode coreapi.SiteHomeMode
	recommendedWidth    coreapi.SiteContentWidth
	light               map[string]coreapi.ThemeColor
	dark                map[string]coreapi.ThemeColor
}

var siteThemePresetCatalog = map[string]siteThemePresetSpec{
	"help-center": {
		label:               "Help Center",
		description:         "Product support portal with search hero, topic cards, and featured FAQ",
		recommendedHomeMode: coreapi.SiteHomeMode("portal"),
		recommendedWidth:    coreapi.SiteContentWidth("standard"),
		light: map[string]coreapi.ThemeColor{
			"brandPrimary":        "#2563EB",
			"pageBackground":      "#FFFFFF",
			"bodyText":            "#0F172A",
			"bodyLink":            "",
			"sidebarBackground":   "#F8FAFC",
			"mutedText":           "#5B6B82",
			"borderDivider":       "#E2E8F0",
			"containerBackground": "#F8FAFC",
		},
		dark: map[string]coreapi.ThemeColor{
			"brandPrimary":        "#60A5FA",
			"pageBackground":      "#0B0F17",
			"bodyText":            "#F1F5F9",
			"bodyLink":            "",
			"sidebarBackground":   "#111827",
			"mutedText":           "#94A3B8",
			"borderDivider":       "#263246",
			"containerBackground": "#111827",
		},
	},
	"developer-portal": {
		label:               "Developer Portal",
		description:         "Engineering guides, CLI quickstart, and OpenAPI reference",
		recommendedHomeMode: coreapi.SiteHomeMode("portal"),
		recommendedWidth:    coreapi.SiteContentWidth("wide"),
		light: map[string]coreapi.ThemeColor{
			"brandPrimary":        "#0F766E",
			"pageBackground":      "#FFFFFF",
			"bodyText":            "#0F172A",
			"bodyLink":            "",
			"sidebarBackground":   "#F7F9FA",
			"mutedText":           "#5A697D",
			"borderDivider":       "#DCE3E8",
			"containerBackground": "#F7F9FA",
		},
		dark: map[string]coreapi.ThemeColor{
			"brandPrimary":        "#2DD4BF",
			"pageBackground":      "#090D11",
			"bodyText":            "#EDF2F7",
			"bodyLink":            "",
			"sidebarBackground":   "#0F141B",
			"mutedText":           "#93A3B8",
			"borderDivider":       "#25303F",
			"containerBackground": "#0F141B",
		},
	},
	"internal-knowledge": {
		label:               "Internal Knowledge",
		description:         "High-density internal wiki with space tree overview and recent revisions",
		recommendedHomeMode: coreapi.SiteHomeMode("portal"),
		recommendedWidth:    coreapi.SiteContentWidth("standard"),
		light: map[string]coreapi.ThemeColor{
			"brandPrimary":        "#4338CA",
			"pageBackground":      "#FFFFFF",
			"bodyText":            "#18181B",
			"bodyLink":            "",
			"sidebarBackground":   "#FAFAFA",
			"mutedText":           "#5F5F69",
			"borderDivider":       "#E4E4E7",
			"containerBackground": "#FAFAFA",
		},
		dark: map[string]coreapi.ThemeColor{
			"brandPrimary":        "#818CF8",
			"pageBackground":      "#0E0E11",
			"bodyText":            "#F4F4F5",
			"bodyLink":            "",
			"sidebarBackground":   "#15151A",
			"mutedText":           "#A1A1AA",
			"borderDivider":       "#2E2E38",
			"containerBackground": "#15151A",
		},
	},
	"partner-portal": {
		label:               "Partner Portal",
		description:         "Solution partner portal with snapshot resource metrics and delivery guides",
		recommendedHomeMode: coreapi.SiteHomeMode("portal"),
		recommendedWidth:    coreapi.SiteContentWidth("standard"),
		light: map[string]coreapi.ThemeColor{
			"brandPrimary":        "#15614B",
			"pageBackground":      "#FCFCFB",
			"bodyText":            "#1A2421",
			"bodyLink":            "",
			"sidebarBackground":   "#F4F6F4",
			"mutedText":           "#52645D",
			"borderDivider":       "#DCE3DF",
			"containerBackground": "#F4F6F4",
		},
		dark: map[string]coreapi.ThemeColor{
			"brandPrimary":        "#34D399",
			"pageBackground":      "#0C1210",
			"bodyText":            "#ECF3F0",
			"bodyLink":            "",
			"sidebarBackground":   "#121B18",
			"mutedText":           "#91AAA0",
			"borderDivider":       "#293A34",
			"containerBackground": "#121B18",
		},
	},
	"blank": {
		label:               "Blank Site",
		description:         "Minimalist reader-first documentation layout",
		recommendedHomeMode: coreapi.SiteHomeMode("first-doc"),
		recommendedWidth:    coreapi.SiteContentWidth("standard"),
		light: map[string]coreapi.ThemeColor{
			"brandPrimary":        "#111827",
			"pageBackground":      "#FFFFFF",
			"bodyText":            "#111827",
			"bodyLink":            "",
			"sidebarBackground":   "#FFFFFF",
			"mutedText":           "#59606D",
			"borderDivider":       "#E5E7EB",
			"containerBackground": "#FFFFFF",
		},
		dark: map[string]coreapi.ThemeColor{
			"brandPrimary":        "#F4F4F5",
			"pageBackground":      "#0A0A0A",
			"bodyText":            "#F4F4F5",
			"bodyLink":            "",
			"sidebarBackground":   "#111111",
			"mutedText":           "#9CA3AF",
			"borderDivider":       "#262626",
			"containerBackground": "#111111",
		},
	},
}

func resolvePresetSpec(key string) (siteThemePresetSpec, bool) {
	if spec, ok := siteThemePresetCatalog[key]; ok {
		return spec, true
	}
	return siteThemePresetSpec{
		label:               key,
		recommendedHomeMode: coreapi.SiteHomeMode("portal"),
		recommendedWidth:    coreapi.SiteContentWidth("standard"),
		light:               themeBaseline,
		dark:                darkThemeBaseline,
	}, false
}

// emptyThemeOverrides is the explicit all-null wire shape for a Site without
// a stored row: the zero value of nullable.Nullable would marshal as "",
// not the contract's null.
func emptyThemeOverrides() coreapi.ThemeTokenOverrides {
	return coreapi.ThemeTokenOverrides{
		BrandPrimary:        nullable.NewNullNullable[coreapi.ThemeColor](),
		PageBackground:      nullable.NewNullNullable[coreapi.ThemeColor](),
		BodyText:            nullable.NewNullNullable[coreapi.ThemeColor](),
		BodyLink:            nullable.NewNullNullable[coreapi.ThemeColor](),
		SidebarBackground:   nullable.NewNullNullable[coreapi.ThemeColor](),
		MutedText:           nullable.NewNullNullable[coreapi.ThemeColor](),
		BorderDivider:       nullable.NewNullNullable[coreapi.ThemeColor](),
		ContainerBackground: nullable.NewNullNullable[coreapi.ThemeColor](),
	}
}

func defaultSiteAppearance(presetKey string) coreapi.SiteAppearance {
	spec, _ := resolvePresetSpec(presetKey)
	links := []coreapi.SiteAppearanceLink{}
	return coreapi.SiteAppearance{
		ColorMode:       coreapi.SiteColorMode("light"),
		HomeMode:        spec.recommendedHomeMode,
		ContentWidth:    spec.recommendedWidth,
		BrandSubtitle:   nullable.NewNullNullable[string](),
		LogoAssetId:     nullable.NewNullNullable[string](),
		DarkLogoAssetId: nullable.NewNullNullable[string](),
		FaviconAssetId:  nullable.NewNullNullable[string](),
		Announcement:    nullable.NewNullNullable[coreapi.SiteAppearanceAnnouncement](),
		Hero:            nullable.NewNullNullable[coreapi.SiteAppearanceHero](),
		HeaderLinks:     &links,
		Footer:          nullable.NewNullNullable[coreapi.SiteAppearanceFooter](),
	}
}

func resolveStoredAppearance(presetKey string, raw []byte) (coreapi.SiteAppearance, error) {
	out := defaultSiteAppearance(presetKey)
	if len(raw) <= 2 {
		return out, nil
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return out, err
	}
	if len(fields) == 0 {
		return out, nil
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return out, err
	}
	defaults := defaultSiteAppearance(presetKey)
	if out.ColorMode == "" {
		out.ColorMode = defaults.ColorMode
	}
	if out.HomeMode == "" {
		out.HomeMode = defaults.HomeMode
	}
	if out.ContentWidth == "" {
		out.ContentWidth = defaults.ContentWidth
	}
	if out.HeaderLinks == nil {
		empty := []coreapi.SiteAppearanceLink{}
		out.HeaderLinks = &empty
	}
	return out, nil
}

var themeTokenKeys = []string{
	"brandPrimary", "pageBackground", "bodyText", "bodyLink",
	"sidebarBackground", "mutedText", "borderDivider", "containerBackground",
}

func validateThemeOverrides(raw json.RawMessage) (coreapi.ThemeTokenOverrides, *projectResponse) {
	if string(raw) == "null" {
		return coreapi.ThemeTokenOverrides{}, invalid("/overrides")
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal(raw, &fields) != nil || fields == nil {
		return coreapi.ThemeTokenOverrides{}, invalid("/overrides")
	}
	known := map[string]bool{}
	for _, key := range themeTokenKeys {
		known[key] = true
	}
	if len(fields) != len(themeTokenKeys) {
		return coreapi.ThemeTokenOverrides{}, invalid("/overrides")
	}
	for key, value := range fields {
		if !known[key] {
			return coreapi.ThemeTokenOverrides{}, invalid("/overrides")
		}
		var color *string
		if json.Unmarshal(value, &color) != nil || (color != nil && !themeColorPattern.MatchString(*color)) {
			return coreapi.ThemeTokenOverrides{}, invalid("/overrides")
		}
	}
	var overrides coreapi.ThemeTokenOverrides
	if json.Unmarshal(raw, &overrides) != nil {
		return coreapi.ThemeTokenOverrides{}, invalid("/overrides")
	}
	return overrides, nil
}

func isSafeAppearanceURL(raw string) bool {
	if n := utf8.RuneCountInString(raw); n < 1 || n > 2048 {
		return false
	}
	if !appearanceSafeURLPattern.MatchString(raw) {
		return false
	}
	if strings.HasPrefix(raw, "http://") || strings.HasPrefix(raw, "https://") {
		u, err := url.Parse(raw)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" {
			return false
		}
	}
	return true
}

func decodeClosedObject(raw json.RawMessage, allowed []string, pointer string) (map[string]json.RawMessage, *projectResponse) {
	if string(raw) == "null" {
		return nil, invalid(pointer)
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal(raw, &fields) != nil || fields == nil {
		return nil, invalid(pointer)
	}
	allowSet := make(map[string]bool, len(allowed))
	for _, k := range allowed {
		allowSet[k] = true
	}
	for k := range fields {
		if !allowSet[k] {
			return nil, invalid(pointer + "/" + k)
		}
	}
	return fields, nil
}

func validateAppearanceLinks(raw json.RawMessage, maxCount int, pointer string) ([]coreapi.SiteAppearanceLink, *projectResponse) {
	if string(raw) == "null" {
		return nil, invalid(pointer)
	}
	var rawItems []json.RawMessage
	if json.Unmarshal(raw, &rawItems) != nil || rawItems == nil {
		return nil, invalid(pointer)
	}
	if len(rawItems) > maxCount {
		return nil, invalid(pointer)
	}
	out := make([]coreapi.SiteAppearanceLink, 0, len(rawItems))
	for i, itemRaw := range rawItems {
		itemPtr := fmt.Sprintf("%s/%d", pointer, i)
		fields, reject := decodeClosedObject(itemRaw, []string{"label", "url"}, itemPtr)
		if reject != nil {
			return nil, reject
		}
		labelRaw, hasLabel := fields["label"]
		var label string
		if !hasLabel || string(labelRaw) == "null" || json.Unmarshal(labelRaw, &label) != nil {
			return nil, invalid(itemPtr + "/label")
		}
		if n := utf8.RuneCountInString(label); n < 1 || n > 40 {
			return nil, invalid(itemPtr + "/label")
		}
		urlRaw, hasURL := fields["url"]
		var linkURL string
		if !hasURL || string(urlRaw) == "null" || json.Unmarshal(urlRaw, &linkURL) != nil || !isSafeAppearanceURL(linkURL) {
			return nil, invalid(itemPtr + "/url")
		}
		out = append(out, coreapi.SiteAppearanceLink{Label: label, Url: linkURL})
	}
	return out, nil
}

func validateNullableString(fields map[string]json.RawMessage, key string, maxRunes int, pointer string) (nullable.Nullable[string], *projectResponse) {
	raw, exists := fields[key]
	if !exists || string(raw) == "null" {
		return nullable.NewNullNullable[string](), nil
	}
	var val string
	if json.Unmarshal(raw, &val) != nil || utf8.RuneCountInString(val) > maxRunes {
		return nullable.NewNullNullable[string](), invalid(pointer)
	}
	return nullable.NewNullableWithValue(val), nil
}

func (s *projectSession) validateAppearanceAsset(project string, fields map[string]json.RawMessage, key, pointer string) (nullable.Nullable[string], *projectResponse, error) {
	raw, exists := fields[key]
	if !exists || string(raw) == "null" {
		return nullable.NewNullNullable[string](), nil, nil
	}
	var assetID string
	if json.Unmarshal(raw, &assetID) != nil || !idPattern.MatchString(assetID) {
		return nullable.NewNullNullable[string](), invalid(pointer), nil
	}
	var mediaType string
	err := s.tx.QueryRow(s.ctx, `SELECT v.media_type
		FROM assets a
		JOIN asset_versions v ON v.asset_id=a.id
		WHERE a.id=$1 AND a.project_id=$2
		  AND NOT EXISTS (
		    SELECT 1 FROM asset_cleanup_candidates c
		    WHERE c.asset_id=a.id AND c.retired_at IS NOT NULL
		  )
		ORDER BY v.version DESC LIMIT 1`, assetID, project).Scan(&mediaType)
	if errors.Is(err, pgx.ErrNoRows) {
		return nullable.NewNullNullable[string](), invalid(pointer), nil
	}
	if err != nil {
		return nullable.NewNullNullable[string](), nil, err
	}
	if !safeAppearanceImageMediaTypes[mediaType] {
		return nullable.NewNullNullable[string](), invalid(pointer), nil
	}
	return nullable.NewNullableWithValue(assetID), nil, nil
}

func (s *projectSession) validateSiteAppearance(raw json.RawMessage, project string) (coreapi.SiteAppearance, *projectResponse, error) {
	var zero coreapi.SiteAppearance
	fields, reject := decodeClosedObject(raw, []string{
		"colorMode", "homeMode", "contentWidth", "brandSubtitle",
		"logoAssetId", "darkLogoAssetId", "faviconAssetId",
		"announcement", "hero", "headerLinks", "footer",
	}, "/appearance")
	if reject != nil {
		return zero, reject, nil
	}
	var colorMode string
	if rawCM, ok := fields["colorMode"]; !ok || string(rawCM) == "null" || json.Unmarshal(rawCM, &colorMode) != nil ||
		(colorMode != "light" && colorMode != "dark" && colorMode != "system") {
		return zero, invalid("/appearance/colorMode"), nil
	}
	var homeMode string
	if rawHM, ok := fields["homeMode"]; !ok || string(rawHM) == "null" || json.Unmarshal(rawHM, &homeMode) != nil ||
		(homeMode != "portal" && homeMode != "first-doc") {
		return zero, invalid("/appearance/homeMode"), nil
	}
	var contentWidth string
	if rawCW, ok := fields["contentWidth"]; !ok || string(rawCW) == "null" || json.Unmarshal(rawCW, &contentWidth) != nil ||
		(contentWidth != "standard" && contentWidth != "wide") {
		return zero, invalid("/appearance/contentWidth"), nil
	}
	brandSubtitle, reject := validateNullableString(fields, "brandSubtitle", 60, "/appearance/brandSubtitle")
	if reject != nil {
		return zero, reject, nil
	}
	logoAssetID, reject, err := s.validateAppearanceAsset(project, fields, "logoAssetId", "/appearance/logoAssetId")
	if reject != nil || err != nil {
		return zero, reject, err
	}
	darkLogoAssetID, reject, err := s.validateAppearanceAsset(project, fields, "darkLogoAssetId", "/appearance/darkLogoAssetId")
	if reject != nil || err != nil {
		return zero, reject, err
	}
	faviconAssetID, reject, err := s.validateAppearanceAsset(project, fields, "faviconAssetId", "/appearance/faviconAssetId")
	if reject != nil || err != nil {
		return zero, reject, err
	}
	announcement := nullable.NewNullNullable[coreapi.SiteAppearanceAnnouncement]()
	if rawAnn, ok := fields["announcement"]; ok && string(rawAnn) != "null" {
		annFields, rej := decodeClosedObject(rawAnn, []string{"enabled", "text", "linkLabel", "linkUrl"}, "/appearance/announcement")
		if rej != nil {
			return zero, rej, nil
		}
		var enabled bool
		if rawEn, hasEn := annFields["enabled"]; !hasEn || string(rawEn) == "null" || json.Unmarshal(rawEn, &enabled) != nil {
			return zero, invalid("/appearance/announcement/enabled"), nil
		}
		var text string
		if rawTxt, hasTxt := annFields["text"]; !hasTxt || string(rawTxt) == "null" || json.Unmarshal(rawTxt, &text) != nil || utf8.RuneCountInString(text) > 160 {
			return zero, invalid("/appearance/announcement/text"), nil
		}
		linkLabel, rej := validateNullableString(annFields, "linkLabel", 40, "/appearance/announcement/linkLabel")
		if rej != nil {
			return zero, rej, nil
		}
		linkURL := nullable.NewNullNullable[string]()
		if rawLU, hasLU := annFields["linkUrl"]; hasLU && string(rawLU) != "null" {
			var u string
			if json.Unmarshal(rawLU, &u) != nil || !isSafeAppearanceURL(u) {
				return zero, invalid("/appearance/announcement/linkUrl"), nil
			}
			linkURL = nullable.NewNullableWithValue(u)
		}
		announcement = nullable.NewNullableWithValue(coreapi.SiteAppearanceAnnouncement{
			Enabled:   enabled,
			Text:      text,
			LinkLabel: linkLabel,
			LinkUrl:   linkURL,
		})
	}
	hero := nullable.NewNullNullable[coreapi.SiteAppearanceHero]()
	if rawHero, ok := fields["hero"]; ok && string(rawHero) != "null" {
		heroFields, rej := decodeClosedObject(rawHero, []string{"title", "subtitle", "cliCommand", "quickTopics"}, "/appearance/hero")
		if rej != nil {
			return zero, rej, nil
		}
		title, rej := validateNullableString(heroFields, "title", 100, "/appearance/hero/title")
		if rej != nil {
			return zero, rej, nil
		}
		subtitle, rej := validateNullableString(heroFields, "subtitle", 240, "/appearance/hero/subtitle")
		if rej != nil {
			return zero, rej, nil
		}
		cliCommand, rej := validateNullableString(heroFields, "cliCommand", 160, "/appearance/hero/cliCommand")
		if rej != nil {
			return zero, rej, nil
		}
		var quickTopicsPtr *[]coreapi.SiteAppearanceLink
		if rawQT, hasQT := heroFields["quickTopics"]; hasQT {
			topics, rej := validateAppearanceLinks(rawQT, 6, "/appearance/hero/quickTopics")
			if rej != nil {
				return zero, rej, nil
			}
			quickTopicsPtr = &topics
		}
		hero = nullable.NewNullableWithValue(coreapi.SiteAppearanceHero{
			Title:       title,
			Subtitle:    subtitle,
			CliCommand:  cliCommand,
			QuickTopics: quickTopicsPtr,
		})
	}
	headerLinks := []coreapi.SiteAppearanceLink{}
	if rawHL, ok := fields["headerLinks"]; ok {
		links, rej := validateAppearanceLinks(rawHL, 5, "/appearance/headerLinks")
		if rej != nil {
			return zero, rej, nil
		}
		headerLinks = links
	}
	footer := nullable.NewNullNullable[coreapi.SiteAppearanceFooter]()
	if rawFooter, ok := fields["footer"]; ok && string(rawFooter) != "null" {
		footerFields, rej := decodeClosedObject(rawFooter, []string{"copyright", "columns"}, "/appearance/footer")
		if rej != nil {
			return zero, rej, nil
		}
		copyright, rej := validateNullableString(footerFields, "copyright", 160, "/appearance/footer/copyright")
		if rej != nil {
			return zero, rej, nil
		}
		var columnsPtr *[]coreapi.SiteAppearanceFooterColumn
		if rawCols, hasCols := footerFields["columns"]; hasCols {
			if string(rawCols) == "null" {
				return zero, invalid("/appearance/footer/columns"), nil
			}
			var rawColItems []json.RawMessage
			if json.Unmarshal(rawCols, &rawColItems) != nil || rawColItems == nil || len(rawColItems) > 2 {
				return zero, invalid("/appearance/footer/columns"), nil
			}
			cols := make([]coreapi.SiteAppearanceFooterColumn, 0, len(rawColItems))
			for i, colRaw := range rawColItems {
				colPtr := fmt.Sprintf("/appearance/footer/columns/%d", i)
				colFields, rej := decodeClosedObject(colRaw, []string{"title", "links"}, colPtr)
				if rej != nil {
					return zero, rej, nil
				}
				var title string
				if rawTitle, hasTitle := colFields["title"]; !hasTitle || string(rawTitle) == "null" || json.Unmarshal(rawTitle, &title) != nil {
					return zero, invalid(colPtr + "/title"), nil
				}
				if n := utf8.RuneCountInString(title); n < 1 || n > 40 {
					return zero, invalid(colPtr + "/title"), nil
				}
				rawLinks, hasLinks := colFields["links"]
				if !hasLinks {
					return zero, invalid(colPtr + "/links"), nil
				}
				links, rej := validateAppearanceLinks(rawLinks, 6, colPtr+"/links")
				if rej != nil {
					return zero, rej, nil
				}
				cols = append(cols, coreapi.SiteAppearanceFooterColumn{Title: title, Links: links})
			}
			columnsPtr = &cols
		}
		footer = nullable.NewNullableWithValue(coreapi.SiteAppearanceFooter{
			Copyright: copyright,
			Columns:   columnsPtr,
		})
	}
	return coreapi.SiteAppearance{
		ColorMode:       coreapi.SiteColorMode(colorMode),
		HomeMode:        coreapi.SiteHomeMode(homeMode),
		ContentWidth:    coreapi.SiteContentWidth(contentWidth),
		BrandSubtitle:   brandSubtitle,
		LogoAssetId:     logoAssetID,
		DarkLogoAssetId: darkLogoAssetID,
		FaviconAssetId:  faviconAssetID,
		Announcement:    announcement,
		Hero:            hero,
		HeaderLinks:     &headerLinks,
		Footer:          footer,
	}, nil, nil
}

type replaceThemeInput struct {
	hasPreset     bool
	presetKey     string
	hasOverrides  bool
	overrides     coreapi.ThemeTokenOverrides
	hasAppearance bool
	appearance    coreapi.SiteAppearance
}

func (s *projectSession) validateSiteThemeReplace(project string) (replaceThemeInput, *projectResponse, error) {
	var in replaceThemeInput
	if len(s.wire.body) == 0 {
		return in, invalid(""), nil
	}
	for k := range s.wire.body {
		if k != "presetKey" && k != "overrides" && k != "appearance" {
			return in, invalid(""), nil
		}
	}
	if rawPreset, ok := s.wire.body["presetKey"]; ok {
		if string(rawPreset) == "null" || json.Unmarshal(rawPreset, &in.presetKey) != nil || !siteThemePattern.MatchString(in.presetKey) {
			return in, invalid("/presetKey"), nil
		}
		in.hasPreset = true
	}
	if rawOverrides, ok := s.wire.body["overrides"]; ok {
		overrides, reject := validateThemeOverrides(rawOverrides)
		if reject != nil {
			return in, reject, nil
		}
		in.overrides = overrides
		in.hasOverrides = true
	}
	if rawAppearance, ok := s.wire.body["appearance"]; ok {
		appearance, reject, err := s.validateSiteAppearance(rawAppearance, project)
		if reject != nil || err != nil {
			return in, reject, err
		}
		in.appearance = appearance
		in.hasAppearance = true
	}
	return in, nil, nil
}

func (s *projectSession) siteTheme(id string, write bool) (*projectResponse, error) {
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
	row, err := s.loadSiteTheme(id, write)
	if err != nil {
		return nil, err
	}
	tag := s.siteThemeETag(id, r.site.Draft.ThemePreset, row, p.Authorization)
	saved := func(presetKey string, overridesBytes, appearanceBytes []byte) (coreapi.SiteTheme, error) {
		out := coreapi.SiteTheme{
			SiteId: coreapi.Id(id), ProjectId: coreapi.Id(project),
			PresetKey: &presetKey,
			Overrides: emptyThemeOverrides(),
		}
		if len(overridesBytes) > 2 {
			if e := json.Unmarshal(overridesBytes, &out.Overrides); e != nil {
				return out, e
			}
		}
		appearance, e := resolveStoredAppearance(presetKey, appearanceBytes)
		if e != nil {
			return out, e
		}
		out.Appearance = &appearance
		return out, nil
	}
	if !write {
		body, e := saved(r.site.Draft.ThemePreset, row.overrides, row.appearance)
		if e != nil {
			return nil, e
		}
		return &projectResponse{status: 200, body: body, etag: tag}, nil
	}
	if p.Lifecycle == "archived" || r.site.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	if reject = s.siteCondition(tag); reject != nil {
		return reject, nil
	}
	in, reject, e := s.validateSiteThemeReplace(project)
	if reject != nil || e != nil {
		return reject, e
	}
	presetKey := r.site.Draft.ThemePreset
	if in.hasPreset {
		presetKey = in.presetKey
	}
	overrides := emptyThemeOverrides()
	if len(row.overrides) > 2 {
		if err = json.Unmarshal(row.overrides, &overrides); err != nil {
			return nil, err
		}
	}
	if in.hasOverrides {
		overrides = in.overrides
	}
	overridesData, err := json.Marshal(overrides)
	if err != nil {
		return nil, err
	}
	appearanceData := row.appearance
	if len(appearanceData) == 0 {
		appearanceData = []byte("{}")
	}
	if in.hasAppearance {
		appearanceData, err = json.Marshal(in.appearance)
		if err != nil {
			return nil, err
		}
	}
	if in.hasPreset && in.presetKey != r.site.Draft.ThemePreset {
		r.site.Draft.ThemePreset = in.presetKey
		r.version = randomSecretToken()
		draftData, mErr := json.Marshal(r.site.Draft)
		if mErr != nil {
			return nil, mErr
		}
		if _, err = s.tx.Exec(s.ctx, `UPDATE sites SET draft=$2,metadata_version=$3 WHERE id=$1`, id, draftData, r.version); err != nil {
			return nil, err
		}
	}
	row = siteThemeRow{overrides: overridesData, appearance: appearanceData, version: randomSecretToken()}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO site_theme(site_id,overrides,appearance,metadata_version) VALUES($1,$2,$3,$4) ON CONFLICT(site_id) DO UPDATE SET overrides=excluded.overrides,appearance=excluded.appearance,metadata_version=excluded.metadata_version`, id, overridesData, appearanceData, row.version); err != nil {
		return nil, err
	}
	body, e := saved(presetKey, overridesData, appearanceData)
	if e != nil {
		return nil, e
	}
	return &projectResponse{status: 200, body: body, etag: s.siteThemeETag(id, presetKey, row, p.Authorization)}, nil
}

// themeLuminance/themeRatio follow the WCAG relative-luminance contrast
// definition (sRGB bytes at hex offsets 1-2, 3-4, 5-6); ratios round
// half-away-from-zero to two decimals and the level grades the rounded
// value, matching the contract fixtures exactly.
func themeLuminance(hex string) float64 {
	channel := func(i int) float64 {
		v, _ := strconv.ParseUint(hex[1+2*i:3+2*i], 16, 32)
		f := float64(v) / 255
		if f <= 0.03928 {
			return f / 12.92
		}
		return math.Pow((f+0.055)/1.055, 2.4)
	}
	return 0.2126*channel(0) + 0.7152*channel(1) + 0.0722*channel(2)
}

func themeRatio(foreground, background string) float64 {
	a, b := themeLuminance(foreground), themeLuminance(background)
	if a < b {
		a, b = b, a
	}
	return math.Round(((a+0.05)/(b+0.05))*100) / 100
}

func themeContrastLevel(ratio float64) coreapi.ThemeContrastLevel {
	switch {
	case ratio >= 4.5:
		return coreapi.ThemeContrastLevelOk
	case ratio >= 3:
		return coreapi.ThemeContrastLevelWarn
	default:
		return coreapi.ThemeContrastLevelFail
	}
}

func parseHexRGB(hex string) (uint8, uint8, uint8) {
	r, _ := strconv.ParseUint(hex[1:3], 16, 8)
	g, _ := strconv.ParseUint(hex[3:5], 16, 8)
	b, _ := strconv.ParseUint(hex[5:7], 16, 8)
	return uint8(r), uint8(g), uint8(b)
}

func formatHexRGB(r, g, b uint8) string {
	return fmt.Sprintf("#%02X%02X%02X", r, g, b)
}

// ensureDarkContrast deterministically mixes customHex toward towardHex until
// WCAG contrast against both dark surfaces (containerBackground and
// pageBackground) reaches at least minRatio.
func ensureDarkContrast(customHex, containerBg, pageBg, towardHex string, minRatio float64) string {
	r0, g0, b0 := parseHexRGB(customHex)
	upper := formatHexRGB(r0, g0, b0)
	if themeRatio(upper, containerBg) >= minRatio && themeRatio(upper, pageBg) >= minRatio {
		return upper
	}
	r1, g1, b1 := parseHexRGB(towardHex)
	const steps = 40
	for step := 1; step <= steps; step++ {
		t := float64(step) / float64(steps)
		r := uint8(math.Round(float64(r0) + float64(int(r1)-int(r0))*t))
		g := uint8(math.Round(float64(g0) + float64(int(g1)-int(g0))*t))
		b := uint8(math.Round(float64(b0) + float64(int(b1)-int(b0))*t))
		candidate := formatHexRGB(r, g, b)
		if themeRatio(candidate, containerBg) >= minRatio && themeRatio(candidate, pageBg) >= minRatio {
			return candidate
		}
	}
	rt, gt, bt := parseHexRGB(towardHex)
	return formatHexRGB(rt, gt, bt)
}

// effectiveThemeTokens resolves the wire overrides against a preset: every
// token falls back to the preset default and an unset bodyLink follows the
// effective brand primary.
func effectiveThemeTokens(overrides coreapi.ThemeTokenOverrides, preset map[string]coreapi.ThemeColor) coreapi.ThemeTokenSet {
	pick := func(value nullable.Nullable[coreapi.ThemeColor], fallback coreapi.ThemeColor) coreapi.ThemeColor {
		if value.IsNull() {
			return fallback
		}
		color, _ := value.Get()
		return color
	}
	brand := pick(overrides.BrandPrimary, preset["brandPrimary"])
	return coreapi.ThemeTokenSet{
		BrandPrimary:        brand,
		PageBackground:      pick(overrides.PageBackground, preset["pageBackground"]),
		BodyText:            pick(overrides.BodyText, preset["bodyText"]),
		BodyLink:            pick(overrides.BodyLink, brand),
		SidebarBackground:   pick(overrides.SidebarBackground, preset["sidebarBackground"]),
		MutedText:           pick(overrides.MutedText, preset["mutedText"]),
		BorderDivider:       pick(overrides.BorderDivider, preset["borderDivider"]),
		ContainerBackground: pick(overrides.ContainerBackground, preset["containerBackground"]),
	}
}

// effectiveDarkThemeTokens computes dark-mode effective tokens: surface, text,
// muted, and border tokens stay pinned to the template's tuned dark palette,
// while custom brandPrimary/bodyLink overrides are deterministically lifted to
// achieve >= 4.5:1 WCAG AA contrast on dark surfaces.
func effectiveDarkThemeTokens(overrides coreapi.ThemeTokenOverrides, darkPreset map[string]coreapi.ThemeColor) coreapi.ThemeTokenSet {
	brand := darkPreset["brandPrimary"]
	if !overrides.BrandPrimary.IsNull() {
		if custom, err := overrides.BrandPrimary.Get(); err == nil && themeColorPattern.MatchString(custom) {
			brand = ensureDarkContrast(custom, darkPreset["containerBackground"], darkPreset["pageBackground"], darkPreset["bodyText"], 4.5)
		}
	}
	link := brand
	if !overrides.BodyLink.IsNull() {
		if customLink, err := overrides.BodyLink.Get(); err == nil && themeColorPattern.MatchString(customLink) {
			link = ensureDarkContrast(customLink, darkPreset["containerBackground"], darkPreset["pageBackground"], darkPreset["bodyText"], 4.5)
		}
	}
	return coreapi.ThemeTokenSet{
		BrandPrimary:        brand,
		PageBackground:      darkPreset["pageBackground"],
		BodyText:            darkPreset["bodyText"],
		BodyLink:            link,
		SidebarBackground:   darkPreset["sidebarBackground"],
		MutedText:           darkPreset["mutedText"],
		BorderDivider:       darkPreset["borderDivider"],
		ContainerBackground: darkPreset["containerBackground"],
	}
}

// siteThemeResolution recomputes the admin preview: preset identity and
// dual-mode defaults, effective light/dark tokens, resolved appearance,
// advisory contrast report, and the activation baseline. It stores nothing and
// stays readable on archived Projects.
func (s *projectSession) siteThemeResolution(id string) (*projectResponse, error) {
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
	row, err := s.loadSiteTheme(id, false)
	if err != nil {
		return nil, err
	}
	overrides := emptyThemeOverrides()
	if len(row.overrides) > 2 {
		if err = json.Unmarshal(row.overrides, &overrides); err != nil {
			return nil, err
		}
	}
	key := r.site.Draft.ThemePreset
	spec, recognized := resolvePresetSpec(key)
	lightPresetTokens := effectiveThemeTokens(emptyThemeOverrides(), spec.light)
	darkPresetTokens := effectiveThemeTokens(emptyThemeOverrides(), spec.dark)
	recHome := spec.recommendedHomeMode
	recWidth := spec.recommendedWidth
	preset := coreapi.ThemePreset{
		Key:                 key,
		Label:               spec.label,
		Recognized:          recognized,
		Tokens:              lightPresetTokens,
		LightTokens:         &lightPresetTokens,
		DarkTokens:          &darkPresetTokens,
		RecommendedHomeMode: &recHome,
		RecommendedWidth:    &recWidth,
	}
	if recognized && spec.description != "" {
		desc := spec.description
		preset.Description = &desc
	}
	effective := effectiveThemeTokens(overrides, spec.light)
	darkEffective := effectiveDarkThemeTokens(overrides, spec.dark)
	appearance, err := resolveStoredAppearance(key, row.appearance)
	if err != nil {
		return nil, err
	}
	colors := map[string]coreapi.ThemeColor{
		"brandPrimary":        effective.BrandPrimary,
		"pageBackground":      effective.PageBackground,
		"bodyText":            effective.BodyText,
		"bodyLink":            effective.BodyLink,
		"sidebarBackground":   effective.SidebarBackground,
		"mutedText":           effective.MutedText,
		"borderDivider":       effective.BorderDivider,
		"containerBackground": effective.ContainerBackground,
	}
	pairs := [][2]string{
		{"bodyText", "pageBackground"},
		{"bodyLink", "pageBackground"},
		{"mutedText", "pageBackground"},
		{"brandPrimary", "pageBackground"},
		{"bodyText", "sidebarBackground"},
		{"mutedText", "sidebarBackground"},
	}
	contrast := make([]coreapi.ThemeContrastCheck, 0, len(pairs))
	for _, pair := range pairs {
		ratio := themeRatio(colors[pair[0]], colors[pair[1]])
		contrast = append(contrast, coreapi.ThemeContrastCheck{
			Foreground: coreapi.ThemeTokenKey(pair[0]),
			Background: coreapi.ThemeTokenKey(pair[1]),
			Ratio:      float32(ratio),
			Level:      themeContrastLevel(ratio),
		})
	}
	return &projectResponse{status: 200, body: coreapi.SiteThemeResolution{
		SiteId: coreapi.Id(id), ProjectId: coreapi.Id(project),
		Preset: preset, Overrides: overrides, EffectiveTokens: effective,
		DarkTokens:          &darkEffective,
		Appearance:          &appearance,
		Contrast:            contrast,
		ActivePublicationId: r.site.CurrentPublicationId,
		ActiveSnapshotNo:    r.site.CurrentSnapshotNo,
		ActiveTokens:        nullable.NewNullNullable[coreapi.ThemeTokenSet](),
		ActiveAppearance:    nullable.NewNullNullable[coreapi.SiteAppearance](),
	}}, nil
}
