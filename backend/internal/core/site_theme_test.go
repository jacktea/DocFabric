package core

import (
	"testing"

	"github.com/oapi-codegen/nullable"
)

func TestFiveTemplatePalettesMeetWCAGAA(t *testing.T) {
	expectedPresets := []struct {
		key      string
		homeMode string
		width    string
		lightPri string
		darkPri  string
	}{
		{"help-center", "portal", "standard", "#2563EB", "#60A5FA"},
		{"developer-portal", "portal", "wide", "#0F766E", "#2DD4BF"},
		{"internal-knowledge", "portal", "standard", "#4338CA", "#818CF8"},
		{"partner-portal", "portal", "standard", "#15614B", "#34D399"},
		{"blank", "first-doc", "standard", "#111827", "#F4F4F5"},
	}
	for _, tc := range expectedPresets {
		spec, ok := resolvePresetSpec(tc.key)
		if !ok {
			t.Fatalf("preset %q must be recognized", tc.key)
		}
		if string(spec.recommendedHomeMode) != tc.homeMode || string(spec.recommendedWidth) != tc.width {
			t.Fatalf("%s metadata = (%s,%s), want (%s,%s)", tc.key, spec.recommendedHomeMode, spec.recommendedWidth, tc.homeMode, tc.width)
		}
		light := effectiveThemeTokens(emptyThemeOverrides(), spec.light)
		dark := effectiveDarkThemeTokens(emptyThemeOverrides(), spec.dark)
		if light.BrandPrimary != tc.lightPri || dark.BrandPrimary != tc.darkPri {
			t.Fatalf("%s brand = (%s,%s), want (%s,%s)", tc.key, light.BrandPrimary, dark.BrandPrimary, tc.lightPri, tc.darkPri)
		}
		for _, pair := range [][3]string{
			{"light bodyText/page", light.BodyText, light.PageBackground},
			{"light bodyLink/page", light.BodyLink, light.PageBackground},
			{"light muted/page", light.MutedText, light.PageBackground},
			{"light brand/page", light.BrandPrimary, light.PageBackground},
			{"light bodyText/sidebar", light.BodyText, light.SidebarBackground},
			{"light muted/sidebar", light.MutedText, light.SidebarBackground},
			{"dark bodyText/page", dark.BodyText, dark.PageBackground},
			{"dark bodyLink/page", dark.BodyLink, dark.PageBackground},
			{"dark muted/page", dark.MutedText, dark.PageBackground},
			{"dark brand/page", dark.BrandPrimary, dark.PageBackground},
			{"dark brand/container", dark.BrandPrimary, dark.ContainerBackground},
			{"dark bodyText/sidebar", dark.BodyText, dark.SidebarBackground},
			{"dark muted/sidebar", dark.MutedText, dark.SidebarBackground},
		} {
			if ratio := themeRatio(pair[1], pair[2]); ratio < 4.5 {
				t.Fatalf("%s %s (%s on %s) contrast = %.2f < 4.5", tc.key, pair[0], pair[1], pair[2], ratio)
			}
		}
	}

	unknown, ok := resolvePresetSpec("unknown-legacy-preset")
	if ok {
		t.Fatal("unknown preset should report recognized=false")
	}
	if unknown.light["brandPrimary"] != "#4338CA" || unknown.light["pageBackground"] != "#FFFFFF" {
		t.Fatalf("unknown preset must fall back to frozen baseline, got %v", unknown.light)
	}
}

func TestCustomBrandPrimaryDarkModeAdaptation(t *testing.T) {
	darkColors := []string{"#000000", "#1E293B", "#1D4ED8", "#4338CA", "#7C2D12"}
	for key, spec := range siteThemePresetCatalog {
		for _, custom := range darkColors {
			overrides := emptyThemeOverrides()
			overrides.BrandPrimary = nullable.NewNullableWithValue(custom)
			dark := effectiveDarkThemeTokens(overrides, spec.dark)
			if r := themeRatio(dark.BrandPrimary, dark.ContainerBackground); r < 4.5 {
				t.Fatalf("%s custom %s -> %s contrast on container %s = %.2f < 4.5", key, custom, dark.BrandPrimary, dark.ContainerBackground, r)
			}
			if r := themeRatio(dark.BrandPrimary, dark.PageBackground); r < 4.5 {
				t.Fatalf("%s custom %s -> %s contrast on page %s = %.2f < 4.5", key, custom, dark.BrandPrimary, dark.PageBackground, r)
			}
			if dark.BodyLink != dark.BrandPrimary {
				t.Fatalf("%s unset bodyLink must follow adapted dark brandPrimary", key)
			}
			whiteRatio := themeRatio("#FFFFFF", dark.BrandPrimary)
			darkRatio := themeRatio("#090D11", dark.BrandPrimary)
			if whiteRatio < 4.5 && darkRatio < 4.5 {
				t.Fatalf("%s adapted %s has no >=4.5 foreground (white=%.2f, dark=%.2f)", key, dark.BrandPrimary, whiteRatio, darkRatio)
			}
		}
	}
}

func TestSafeAppearanceURL(t *testing.T) {
	valid := []string{"/", "/en/guide", "/docs/v2?tab=api#head", "https://docs.example.test/api", "http://localhost:3000/docs"}
	for _, u := range valid {
		if !isSafeAppearanceURL(u) {
			t.Fatalf("expected valid URL %q", u)
		}
	}
	invalidURLs := []string{
		"",
		"//evil.example/redirect",
		"javascript:alert(1)",
		"JAVASCRIPT:alert(1)",
		"data:text/html,<script>alert(1)</script>",
		"vbscript:msgbox(1)",
		"https://",
		"/bad path",
		"/bad\npath",
		"/bad<tag>",
		"ftp://example.com/file",
	}
	for _, u := range invalidURLs {
		if isSafeAppearanceURL(u) {
			t.Fatalf("expected invalid URL %q to be rejected", u)
		}
	}
}
