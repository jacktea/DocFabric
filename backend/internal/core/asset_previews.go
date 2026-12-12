package core

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/assetpreview"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

func decodeAssetInspection(data []byte, into *coreapi.AssetImageInspection) error {
	if len(data) == 0 {
		*into = coreapi.AssetImageInspection{Kind: "pending", ContentStatus: "pending"}
		return nil
	}
	return json.Unmarshal(data, into)
}

func (s *projectSession) readAssetImage(id string, version int, variant coreapi.AssetPreviewVariant) (coreapi.AssetImageInfo, string, []byte, error) {
	info := coreapi.AssetImageInfo{PreviewState: "pending"}
	var inspection, receipt []byte
	var key *string
	err := s.tx.QueryRow(s.ctx, `SELECT j.inspection,j.state,j.issue,
 CASE $3 WHEN 'thumbnail' THEN a.thumbnail_key WHEN 'large' THEN a.large_key END,
 CASE $3 WHEN 'thumbnail' THEN a.thumbnail WHEN 'large' THEN a.large END
 FROM asset_preview_jobs j LEFT JOIN asset_preview_attempts a
 ON j.asset_id=a.asset_id AND j.version=a.version AND j.attempts=a.attempt AND j.state='ready'
 WHERE j.asset_id=$1 AND j.version=$2`, id, version, variant).Scan(
		&inspection, &info.PreviewState, &info.PreviewIssue, &key, &receipt)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return info, "", nil, err
	}
	var objectKey string
	if key != nil {
		objectKey = *key
	}
	return info, objectKey, receipt, decodeAssetInspection(inspection, &info.Inspection)
}

func (s *projectSession) assetPreview(id string, version int, variant coreapi.AssetPreviewVariant) (*projectResponse, error) {
	spec, ok := assetpreview.Spec(variant)
	if !ok {
		return invalid("/variant"), nil
	}
	_, _, reject, err := s.loadExactAssetVersion(id, version)
	if reject != nil || err != nil {
		return reject, err
	}
	info, key, stored, err := s.readAssetImage(id, version, variant)
	if err != nil {
		return nil, err
	}
	body := coreapi.AssetPreviewResponse{AssetId: id, Version: version, Variant: variant, Image: info}
	// The tag names everything the answer carries by its committed values: the
	// image state with its inspection and, once ready, the receipt of the
	// preview bytes. A caller holding this answer is not sent it again, and
	// object storage is not read for that. The answer itself stays no-store.
	image, err := json.Marshal(info)
	if err != nil {
		return nil, err
	}
	etag := `"` + digest(string(image)+"\x00"+string(stored)) + `"`
	if s.notModified(etag) {
		return notModifiedResponse(etag, ""), nil
	}
	if info.PreviewState != "ready" {
		return &projectResponse{status: 200, body: body, etag: etag}, nil
	}
	var receipt assetpreview.Receipt
	if err = json.Unmarshal(stored, &receipt); err != nil {
		return nil, err
	}
	// The preview bytes are read once the transaction has committed.
	return s.deferredRead(func(ctx context.Context, storage ObjectStore) (*projectResponse, error) {
		reader, ok := storage.(interface {
			GetLimited(context.Context, string, int) ([]byte, error)
		})
		if !ok {
			return problem("STORAGE_UNAVAILABLE"), nil
		}
		data, err := reader.GetLimited(ctx, key, spec.Bytes)
		if err != nil || !receipt.Matches(data, spec) {
			return problem("STORAGE_UNAVAILABLE"), nil
		}
		body.Preview = &coreapi.AssetPreviewBytes{
			MediaType: "image/png", Width: receipt.Width, Height: receipt.Height, ByteSize: receipt.ByteSize,
			Sha256: receipt.SHA256, Content: data,
		}
		return &projectResponse{status: 200, body: body, etag: etag}, nil
	})
}
