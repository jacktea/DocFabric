package core

import (
	"encoding/json"
	"errors"
	"math"
	"regexp"
	"strconv"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

// Site presentation theme is draft configuration (P3-T004): a closed set of
// eight color-token overrides resolved against a fixed preset catalog.
// Nothing here mutates the Site draft, its current Publication pointer or any
// content entity; resolution recomputes from current state only and the
// activation baseline stays explicitly null until P3-T005+ deliver snapshots.
const selectSiteTheme = `SELECT overrides,metadata_version FROM site_theme`

var themeColorPattern = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)

type siteThemeRow struct {
	body    []byte
	version string
}

func (s *projectSession) loadSiteTheme(site string, write bool) (siteThemeRow, error) {
	lock := " FOR SHARE"
	if write {
		lock = " FOR UPDATE"
	}
	var r siteThemeRow
	err := s.tx.QueryRow(s.ctx, selectSiteTheme+" WHERE site_id=$1"+lock, site).Scan(&r.body, &r.version)
	if errors.Is(err, pgx.ErrNoRows) {
		return siteThemeRow{body: []byte("{}"), version: "empty"}, nil
	}
	return r, err
}

func (s *projectSession) siteThemeETag(site string, row siteThemeRow, auth coreapi.AuthorizationContext) string {
	// The stored overrides are jsonb, whose canonical key order differs from
	// the wire marshal; the rotating metadata token is the change detector.
	data, _ := json.Marshal(auth)
	return `"` + digest(row.version+site+string(data)) + `"`
}

// themeBaseline is the only frozen visual baseline (prototype 10b42562). The
// five template-initialized presets share it today; per-module palette tuning
// happens after implementation per the frozen design note. An empty bodyLink
// means "follow the effective brand primary".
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

var siteThemePresets = map[string]string{
	"help-center":        "Help Center",
	"developer-portal":   "Developer Portal",
	"internal-knowledge": "Internal Knowledge",
	"partner-portal":     "Partner Portal",
	"blank":              "Blank Site",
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

var themeTokenKeys = []string{
	"brandPrimary", "pageBackground", "bodyText", "bodyLink",
	"sidebarBackground", "mutedText", "borderDivider", "containerBackground",
}

// validateSiteTheme decodes a complete replacement override set. The closed
// eight-token shape is enforced here and again by the 0019 trigger, so
// trusted direct SQL cannot park arbitrary tokens or styles either.
func (s *projectSession) validateSiteTheme() (coreapi.ThemeTokenOverrides, *projectResponse, error) {
	raw, ok := s.wire.body["overrides"]
	if len(s.wire.body) != 1 || !ok {
		return coreapi.ThemeTokenOverrides{}, invalid(""), nil
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal(raw, &fields) != nil || fields == nil {
		return coreapi.ThemeTokenOverrides{}, invalid("/overrides"), nil
	}
	known := map[string]bool{}
	for _, key := range themeTokenKeys {
		known[key] = true
	}
	if len(fields) != len(themeTokenKeys) {
		return coreapi.ThemeTokenOverrides{}, invalid("/overrides"), nil
	}
	for key, value := range fields {
		if !known[key] {
			return coreapi.ThemeTokenOverrides{}, invalid("/overrides"), nil
		}
		var color *string
		if json.Unmarshal(value, &color) != nil || (color != nil && !themeColorPattern.MatchString(*color)) {
			return coreapi.ThemeTokenOverrides{}, invalid("/overrides"), nil
		}
	}
	var overrides coreapi.ThemeTokenOverrides
	if json.Unmarshal(raw, &overrides) != nil {
		return coreapi.ThemeTokenOverrides{}, invalid("/overrides"), nil
	}
	return overrides, nil, nil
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
	tag := s.siteThemeETag(id, row, p.Authorization)
	saved := func() (coreapi.SiteTheme, error) {
		out := coreapi.SiteTheme{
			SiteId: coreapi.Id(id), ProjectId: coreapi.Id(project),
			Overrides: emptyThemeOverrides(),
		}
		if len(row.body) > 2 {
			if e := json.Unmarshal(row.body, &out.Overrides); e != nil {
				return out, e
			}
		}
		return out, nil
	}
	if !write {
		body, e := saved()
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
	overrides, reject, e := s.validateSiteTheme()
	if reject != nil || e != nil {
		return reject, e
	}
	data, _ := json.Marshal(overrides)
	row = siteThemeRow{body: data, version: randomSecretToken()}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO site_theme(site_id,overrides,metadata_version) VALUES($1,$2,$3) ON CONFLICT(site_id) DO UPDATE SET overrides=excluded.overrides,metadata_version=excluded.metadata_version`, id, data, row.version); err != nil {
		return nil, err
	}
	return &projectResponse{status: 200, body: coreapi.SiteTheme{SiteId: coreapi.Id(id), ProjectId: coreapi.Id(project), Overrides: overrides}, etag: s.siteThemeETag(id, row, p.Authorization)}, nil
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

// siteThemeResolution recomputes the admin preview: preset identity and
// defaults, effective tokens, the advisory contrast report over the fixed
// pair list, and the activation baseline — explicitly null until publication
// snapshots exist (P3-T005+). It stores nothing and stays readable on
// archived Projects.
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
	if len(row.body) > 2 {
		if err = json.Unmarshal(row.body, &overrides); err != nil {
			return nil, err
		}
	}
	key := r.site.Draft.ThemePreset
	label, recognized := siteThemePresets[key]
	if !recognized {
		// An unrecognized preset key resolves against the one frozen visual
		// baseline and is reported as such; the UI prompts for a known preset.
		label = key
	}
	presetTokens := effectiveThemeTokens(emptyThemeOverrides(), themeBaseline)
	preset := coreapi.ThemePreset{Key: key, Label: label, Recognized: recognized, Tokens: presetTokens}
	effective := effectiveThemeTokens(overrides, themeBaseline)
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
		Contrast:            contrast,
		ActivePublicationId: r.site.CurrentPublicationId,
		ActiveSnapshotNo:    r.site.CurrentSnapshotNo,
		ActiveTokens:        nullable.NewNullNullable[coreapi.ThemeTokenSet](),
	}}, nil
}
