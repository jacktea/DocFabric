package core

import (
	"encoding/json"
	"regexp"
	"strings"
	"unicode/utf8"
)

var spaceSlugPattern = regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+)*$`)

func parseSpaceMetadata(body map[string]json.RawMessage, metadata spaceMetadata, create bool) (spaceMetadata, string, *projectResponse) {
	if create && body["name"] == nil {
		return metadata, "", invalid("/name")
	}
	if len(body) == 0 {
		return metadata, "", invalid("")
	}
	var slug string
	for key, raw := range body {
		pointer := "/" + key
		switch key {
		case "name", "slug", "description", "defaultAudience", "defaultLocale", "ownerTeamId", "ownerUserId", "coverImageAssetId":
		default:
			return metadata, "", invalid("")
		}

		var value *string
		if !utf8.Valid(raw) || json.Unmarshal(raw, &value) != nil ||
			(value != nil && strings.ContainsRune(*value, 0)) {
			return metadata, "", invalid(pointer)
		}
		if value == nil {
			switch key {
			case "defaultLocale":
				metadata.locale = nil
			case "ownerTeamId":
				metadata.team = nil
			case "ownerUserId":
				metadata.user = nil
			case "coverImageAssetId":
				metadata.coverImage = nil
			default:
				return metadata, "", invalid(pointer)
			}
			continue
		}
		switch key {
		case "name":
			metadata.name = strings.TrimSpace(*value)
			if metadata.name == "" {
				return metadata, "", invalid(pointer)
			}
		case "slug":
			slug = *value
			if !create || (slug != "" && (len(slug) < 3 || len(slug) > 64 || !spaceSlugPattern.MatchString(slug))) {
				return metadata, "", invalid(pointer)
			}
		case "description":
			if utf8.RuneCountInString(*value) > 2000 {
				return metadata, "", invalid(pointer)
			}
			metadata.description = *value
			if strings.TrimSpace(*value) == "" {
				metadata.description = ""
			}
		case "defaultAudience":
			switch *value {
			case "Public", "Customer", "Partner", "Internal", "Private":
				metadata.audience = *value
			default:
				return metadata, "", invalid(pointer)
			}
		case "defaultLocale":
			if !localePattern.MatchString(*value) {
				return metadata, "", invalid(pointer)
			}
			normalized := normalizeLocale(*value)
			metadata.locale = &normalized
		case "ownerTeamId", "ownerUserId", "coverImageAssetId":
			if !idPattern.MatchString(*value) {
				return metadata, "", invalid(pointer)
			}
			switch key {
			case "ownerTeamId":
				metadata.team = value
			case "ownerUserId":
				metadata.user = value
			case "coverImageAssetId":
				metadata.coverImage = value
			}
		}
	}
	return metadata, slug, nil
}
