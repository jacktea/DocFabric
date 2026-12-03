package transfer

import (
	"context"
	"fmt"
	"strings"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

// ResolveCoverImageAssetID resolves the effective cover hero image asset ID
// from an explicit CoverImageMode + CoverImageAssetId pair and the Space's
// default cover image.
func ResolveCoverImageAssetID(
	mode *coreapi.CoverImageMode,
	explicit nullable.Nullable[coreapi.Id],
	spaceCoverAssetID string,
	allowInheritDefault bool,
) string {
	if mode != nil {
		switch *mode {
		case coreapi.CoverImageModeInherit:
			return strings.TrimSpace(spaceCoverAssetID)
		case coreapi.CoverImageModeCustom:
			if explicit.IsSpecified() && !explicit.IsNull() {
				return strings.TrimSpace(string(explicit.MustGet()))
			}
			return ""
		case coreapi.CoverImageModeNone:
			return ""
		}
	}
	if explicit.IsSpecified() {
		if !explicit.IsNull() {
			return strings.TrimSpace(string(explicit.MustGet()))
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
		bundle.AddWarning(coreapi.ExportWarningImageUnavailable, fmt.Sprintf("%s asset %q unavailable", kind, assetID), "")
	}
	return nil
}
