package transfer

import (
	"context"
	"fmt"
	"strings"
)

// ResolveCoverImageAssetID resolves the effective cover hero image asset ID
// from an explicit CoverImageMode + CoverImageAssetID pair and the Space's
// default cover image.
func ResolveCoverImageAssetID(
	mode *CoverImageMode,
	explicit Optional[string],
	spaceCoverAssetID string,
	allowInheritDefault bool,
) string {
	if mode != nil {
		switch *mode {
		case CoverImageModeInherit:
			return strings.TrimSpace(spaceCoverAssetID)
		case CoverImageModeCustom:
			if v, ok := explicit.Get(); ok {
				return strings.TrimSpace(v)
			}
			return ""
		case CoverImageModeNone:
			return ""
		}
	}
	if explicit.IsSpecified() {
		if v, ok := explicit.Get(); ok {
			return strings.TrimSpace(v)
		}
		return ""
	}
	if allowInheritDefault {
		return strings.TrimSpace(spaceCoverAssetID)
	}
	return ""
}

// ResolveOptionalCoverAsset loads a cover logo or cover image asset via
// resolver, emitting a structured image_unavailable warning on failure.
func ResolveOptionalCoverAsset(ctx context.Context, resolver Resolver, assetID, kind string, bundle *ExportBundle) *ExportAsset {
	assetID = strings.TrimSpace(assetID)
	if assetID == "" || resolver == nil {
		return nil
	}
	if asset, err := resolver.ResolveAsset(ctx, assetID); err == nil && asset != nil {
		return asset
	}
	if bundle != nil {
		bundle.AddWarning(ExportWarningImageUnavailable, fmt.Sprintf("%s asset %q unavailable", kind, assetID), "")
	}
	return nil
}
