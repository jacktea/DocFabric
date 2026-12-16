package core

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"reflect"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

// AssetVersionDetail describes an immutable asset version row.
type AssetVersionDetail struct {
	Version   int       `json:"version"`
	MediaType string    `json:"mediaType"`
	ByteSize  int64     `json:"byteSize"`
	SHA256    string    `json:"sha256"`
	CreatedAt time.Time `json:"createdAt"`
}

// GetAssetInput selects an Asset for read access.
type GetAssetInput struct {
	AssetID        string
	ExcludeRetired bool
	Operation      string
}

// GetAssetResult returns the REST DTO plus latest version/folder metadata for MCP.
type GetAssetResult struct {
	Asset         coreapi.Asset
	FolderID      *string
	LatestVersion AssetVersionDetail
	ETag          string
}

// CreateAssetInput configures atomic or deduplicated Asset creation.
type CreateAssetInput struct {
	ProjectID        string
	FolderID         *string
	RawFolder        json.RawMessage
	HasRawFolder     bool
	IdempotencyKey   string // empty allowed only for MCP when omitted? If set, validated and recorded
	HasIdempotency   bool
	Fingerprint      string
	DeduplicateBySHA bool
	PlannedSlot      string
	Operation        string
	Upload           assetUpload
	ReturnDTOOnHit   bool
	ParseUpload      func() (assetUpload, json.RawMessage, bool, *DomainError)
}

// CreateAssetResult returns the created, deduplicated, or replayed Asset representation.
type CreateAssetResult struct {
	Asset         coreapi.Asset
	FolderID      *string
	LatestVersion AssetVersionDetail
	ETag          string
	Reused        bool
	Replayed      bool
}

// ImportAssetFromURLInput configures SSRF-hardened external image import.
type ImportAssetFromURLInput struct {
	ProjectID      string
	URL            string
	Name           *string
	AltText        string
	FolderID       *string
	RawFolder      json.RawMessage
	HasRawFolder   bool
	IdempotencyKey string
	HasIdempotency bool
	Fingerprint    string
	DeduplicateSHA bool
	Operation      string
	ValidateURL    bool
	ParseBody      func() (importAssetFromURLInput, string, string, *DomainError)
}

// QueryAssetsMCPInput lists active assets in a Project with optional folderId
// and sha256 filters using stateless signed keyset pagination.
type QueryAssetsMCPInput struct {
	ProjectID string
	FolderID  *string
	SHA256    *string
	Limit     int
	Cursor    *string
}

// MCPAssetListItem mirrors MCP list_assets item JSON layout.
type MCPAssetListItem struct {
	AssetID         string  `json:"assetId"`
	ProjectID       string  `json:"projectId"`
	FolderID        *string `json:"folderId"`
	Name            string  `json:"name"`
	DefaultAltText  string  `json:"defaultAltText"`
	CurrentVersion  int     `json:"currentVersion"`
	LatestMediaType string  `json:"latestMediaType"`
	LatestByteSize  int64   `json:"latestByteSize"`
	LatestSha256    string  `json:"latestSha256"`
	ETag            string  `json:"etag"`
}

// QueryAssetsMCPResult returns one page of active assets for MCP list_assets.
type QueryAssetsMCPResult struct {
	Items      []MCPAssetListItem `json:"items"`
	NextCursor *string            `json:"nextCursor"`
}

// QueryAssetsRESTInput executes REST POST/GET asset query over DomainRuntime.
type QueryAssetsRESTInput struct {
	ProjectID    string
	Query        assetQuery
	ParseQuery   func() (assetQuery, *DomainError)
	FolderRaw    string
	HasFolder    bool
	ScopeRaw     string
	HasScope     bool
	UngroupedRaw string
	HasUngrouped bool
	Cursor       *string
}

type assetQueryCursorWrite struct {
	handle      string
	projectID   string
	principalID string
	generation  int64
	fingerprint string
	sortValue   string
	assetID     string
	expiry      time.Time
}

func persistAssetQueryCursor(ctx context.Context, db *pgxpool.Pool, cursor *assetQueryCursorWrite) error {
	if cursor == nil || db == nil {
		return nil
	}
	tx, err := db.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err = tx.Exec(ctx, `INSERT INTO asset_query_cursors
  (handle, project_id, principal_id, permission_generation, query_fingerprint, sort_value, asset_id, expires_at)
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
		cursor.handle, cursor.projectID, cursor.principalID, cursor.generation, cursor.fingerprint, cursor.sortValue, cursor.assetID, cursor.expiry); err != nil {
		return err
	}
	if _, err = tx.Exec(ctx, `DELETE FROM asset_query_cursors WHERE handle IN (
  SELECT handle FROM asset_query_cursors WHERE expires_at<=statement_timestamp()
  ORDER BY expires_at,handle LIMIT 100 FOR UPDATE SKIP LOCKED)`); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func validateAssetQueryCursorTx(ctx context.Context, tx pgx.Tx, handle, projectID, principal string, generation int64, fingerprint string) (sortVal, assetID string, expiresAt time.Time, err error) {
	if !assetQueryCursorPattern.MatchString(handle) {
		return "", "", time.Time{}, domainProblem("INVALID_CURSOR")
	}
	err = tx.QueryRow(ctx, `SELECT sort_value,asset_id,expires_at FROM asset_query_cursors
 WHERE handle=$1 AND project_id=$2 AND principal_id=$3 AND permission_generation=$4
   AND query_fingerprint=$5 AND expires_at>clock_timestamp()`,
		handle, projectID, principal, generation, fingerprint).Scan(&sortVal, &assetID, &expiresAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", time.Time{}, domainProblem("INVALID_CURSOR")
	}
	if err != nil {
		return "", "", time.Time{}, err
	}
	return sortVal, assetID, expiresAt, nil
}

// GetAsset reads an active Asset representation and its latest immutable version.
func (rt *DomainRuntime) GetAsset(ctx context.Context, auth CallerAuth, in GetAssetInput) (GetAssetResult, error) {
	op := in.Operation
	if op == "" {
		op = "asset-get"
	}
	return runDomainRead(ctx, rt, auth, TxSpec{Operation: op}, func(d *DomainTx) (GetAssetResult, error) {
		var zero GetAssetResult
		scope, err := d.OpenAsset(in.AssetID, false, in.ExcludeRetired)
		if err != nil {
			return zero, err
		}
		var (
			folderID  *string
			verNum    int
			mediaType string
			byteSize  int64
			sha       string
			createdAt time.Time
		)
		err = d.Tx().QueryRow(d.Context(), `SELECT a.folder_id, v.version, v.media_type, v.byte_size, v.sha256, v.created_at
  FROM assets a
  JOIN LATERAL (
    SELECT version, media_type, byte_size, sha256, created_at
    FROM asset_versions
    WHERE asset_id = a.id
    ORDER BY version DESC
    LIMIT 1
  ) v ON true
  WHERE a.id = $1`, scope.Asset.id).
			Scan(&folderID, &verNum, &mediaType, &byteSize, &sha, &createdAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return zero, domainProblem("NOT_FOUND")
		}
		if err != nil {
			return zero, err
		}
		dto := assetOf(scope.Asset, scope.Project.OrganizationId, d.Principal().UserID, string(scope.Project.Authorization.Role))
		return GetAssetResult{
			Asset:    dto,
			FolderID: folderID,
			LatestVersion: AssetVersionDetail{
				Version:   verNum,
				MediaType: mediaType,
				ByteSize:  byteSize,
				SHA256:    sha,
				CreatedAt: createdAt.UTC(),
			},
			ETag: assetETag(dto, scope.Asset.version),
		}, nil
	})
}

// QueryAssetsMCP runs paginated asset listing with optional folder/sha256 filters
// using stateless HMAC-signed keyset cursors (ADR-073), issuing zero DB writes.
func (rt *DomainRuntime) QueryAssetsMCP(ctx context.Context, auth CallerAuth, in QueryAssetsMCPInput) (QueryAssetsMCPResult, error) {
	return runDomainRead(ctx, rt, auth, TxSpec{Operation: "mcp.list_assets"}, func(d *DomainTx) (QueryAssetsMCPResult, error) {
		var zero QueryAssetsMCPResult
		proj, err := d.OpenProject(in.ProjectID, false)
		if err != nil {
			return zero, err
		}
		var folderArg any
		if in.FolderID != nil {
			var found string
			err = d.Tx().QueryRow(d.Context(), "SELECT id FROM asset_folders WHERE id=$1 AND project_id=$2", *in.FolderID, in.ProjectID).Scan(&found)
			if errors.Is(err, pgx.ErrNoRows) {
				return zero, domainProblem("NOT_FOUND")
			}
			if err != nil {
				return zero, err
			}
			folderArg = found
		}
		var shaArg any
		if in.SHA256 != nil {
			shaArg = *in.SHA256
		}
		var generation int64
		if err = d.Tx().QueryRow(d.Context(), `SELECT permission_generation FROM organizations WHERE id=$1`, proj.Project.OrganizationId).
			Scan(&generation); err != nil {
			return zero, err
		}
		limit := in.Limit
		if limit <= 0 {
			limit = 50
		}
		folderToken := "<none>"
		if in.FolderID != nil {
			folderToken = *in.FolderID
		}
		shaToken := "<none>"
		if in.SHA256 != nil {
			shaToken = *in.SHA256
		}
		filterDigest := keysetFilterDigest("role="+string(proj.Project.Authorization.Role), "folder="+folderToken, "sha256="+shaToken)
		signingKey := keysetCursorSigningKeyFromParts(rt.cursorSecret, rt.identitySecret, rt.rendererSecret)
		ttl := keysetCursorTTLFromAtomic(rt.cursorTTL)

		var anchorArg any
		if in.Cursor != nil {
			keys, cErr := decodeKeysetCursorWith(signingKey, d.Principal().UserID, *in.Cursor, "mcp.list_assets", in.ProjectID, generation, limit, filterDigest, 1)
			if cErr != nil {
				return zero, cErr
			}
			anchorArg = keys[0]
		}

		rows, err := d.Tx().Query(d.Context(), `SELECT a.id, a.project_id, a.folder_id, a.name, a.default_alt_text, a.metadata_version,
       v.version, v.media_type, v.byte_size, v.sha256
  FROM assets a
  JOIN LATERAL (
    SELECT version, media_type, byte_size, sha256
    FROM asset_versions
    WHERE asset_id = a.id
    ORDER BY version DESC
    LIMIT 1
  ) v ON true
  WHERE a.project_id = $1
    AND NOT EXISTS (
      SELECT 1 FROM asset_cleanup_candidates c
      WHERE c.asset_id = a.id AND c.retired_at IS NOT NULL
    )
    AND ($2::text IS NULL OR a.folder_id = $2::text)
    AND ($3::text IS NULL OR v.sha256 = $3::text)
    AND ($4::text IS NULL OR a.id COLLATE "C" > $4::text)
  ORDER BY a.id COLLATE "C" ASC
  LIMIT $5`, in.ProjectID, folderArg, shaArg, anchorArg, limit+1)
		if err != nil {
			return zero, err
		}
		defer rows.Close()

		items := []MCPAssetListItem{}
		hasNext := false
		for rows.Next() {
			var (
				assetID, projID, name, altText, metaVersion, mediaType, sha string
				folderID                                                    *string
				curVersion                                                  int
				byteSize                                                    int64
			)
			if scanErr := rows.Scan(&assetID, &projID, &folderID, &name, &altText, &metaVersion, &curVersion, &mediaType, &byteSize, &sha); scanErr != nil {
				return zero, scanErr
			}
			if len(items) == limit {
				hasNext = true
				break
			}
			dto := assetOf(assetRow{
				id: assetID, project: projID, name: name, altText: altText, version: metaVersion, current: curVersion,
			}, proj.Project.OrganizationId, d.Principal().UserID, string(proj.Project.Authorization.Role))
			items = append(items, MCPAssetListItem{
				AssetID: assetID, ProjectID: projID, FolderID: folderID,
				Name: name, DefaultAltText: altText, CurrentVersion: curVersion,
				LatestMediaType: mediaType, LatestByteSize: byteSize, LatestSha256: sha,
				ETag: assetETag(dto, metaVersion),
			})
		}
		if err = rows.Err(); err != nil {
			return zero, err
		}
		rows.Close()

		var nextCursor *string
		if hasNext && len(items) > 0 {
			lastID := items[len(items)-1].AssetID
			encoded := encodeKeysetCursorWith(signingKey, ttl, d.Principal().UserID, "mcp.list_assets", in.ProjectID, generation, limit, filterDigest, lastID)
			nextCursor = &encoded
		}
		return QueryAssetsMCPResult{Items: items, NextCursor: nextCursor}, nil
	})
}

// QueryAssetsREST runs REST asset query over DomainRuntime, persisting any
// pagination cursor outside the read transaction so read-only tokens and
// concurrent reads never contend on cursor housekeeping.
func (rt *DomainRuntime) QueryAssetsREST(ctx context.Context, auth CallerAuth, in QueryAssetsRESTInput) (coreapi.AssetQueryPage, error) {
	type txOut struct {
		page   coreapi.AssetQueryPage
		cursor *assetQueryCursorWrite
	}
	out, err := runDomainRead(ctx, rt, auth, TxSpec{Operation: "asset-query"}, func(d *DomainTx) (txOut, error) {
		var zero txOut
		proj, err := d.OpenProject(in.ProjectID, false)
		if err != nil {
			return zero, err
		}
		q := in.Query
		if in.ParseQuery != nil {
			var pErr *DomainError
			q, pErr = in.ParseQuery()
			if pErr != nil {
				return zero, pErr
			}
		}
		if in.HasFolder {
			if !idPattern.MatchString(in.FolderRaw) {
				return zero, domainInvalid("/folderId")
			}
			var found string
			err = d.Tx().QueryRow(d.Context(), "SELECT id FROM asset_folders WHERE id=$1 AND project_id=$2 FOR SHARE", in.FolderRaw, in.ProjectID).Scan(&found)
			if errors.Is(err, pgx.ErrNoRows) {
				return zero, domainProblem("NOT_FOUND")
			}
			if err != nil {
				return zero, err
			}
			q.folder = found
		}
		if in.HasScope {
			if in.HasFolder {
				return zero, domainInvalid("/scope")
			}
			switch in.ScopeRaw {
			case "all":
				q.ungrouped = false
			case "ungrouped":
				q.ungrouped = true
			default:
				return zero, domainInvalid("/scope")
			}
		} else if in.HasUngrouped {
			switch in.UngroupedRaw {
			case "true", "false":
				q.ungrouped = in.UngroupedRaw == "true"
			default:
				return zero, domainInvalid("/ungrouped")
			}
		}

		var generation int64
		var expiry time.Time
		if err = d.Tx().QueryRow(d.Context(), `SELECT lower($2),permission_generation,clock_timestamp()+interval '15 minutes'
 FROM organizations WHERE id=$1`, proj.Project.OrganizationId, q.keyword).Scan(&q.keyword, &generation, &expiry); err != nil {
			return zero, err
		}
		scope := []any{proj.Project.Authorization.Role, q.keyword, q.mediaType, q.sort, q.direction, q.limit, q.folder, q.ungrouped}
		if q.canInsertImage != nil {
			scope = append(scope, *q.canInsertImage)
		}
		fingerprint := etagFromJSON("", scope)
		var folderArg any
		if q.folder != "" {
			folderArg = q.folder
		}
		args := []any{in.ProjectID, q.keyword, q.mediaType, q.limit + 1, q.canInsertImage, folderArg, q.ungrouped}
		continuing := in.Cursor != nil
		if continuing {
			position, anchor, curExp, cErr := validateAssetQueryCursorTx(d.Context(), d.Tx(), *in.Cursor, in.ProjectID, d.Principal().UserID, generation, fingerprint)
			if cErr != nil {
				return zero, cErr
			}
			expiry = curExp
			args = append(args, position, anchor)
		}

		rows, err := d.Tx().Query(d.Context(), assetQuerySQL(q, continuing), args...)
		if err != nil {
			return zero, err
		}
		defer rows.Close()
		page := coreapi.AssetQueryPage{
			Items:      make([]coreapi.AssetQueryItem, 0, q.limit),
			NextCursor: nullable.NewNullNullable[string](),
		}
		var lastPosition string
		for len(page.Items) < q.limit && rows.Next() {
			var item coreapi.AssetQueryItem
			v := &item.CurrentVersion
			var inspection []byte
			var itemFolder, itemFolderName *string
			if err = rows.Scan(&item.AssetId, &item.Name, &item.DefaultAltText, &v.Version, &v.MediaType,
				&v.ByteSize, &item.AddedAt, &v.CreatedAt, &lastPosition,
				&inspection, &v.Image.PreviewState, &v.Image.PreviewIssue,
				&item.MetadataVersion, &itemFolder, &itemFolderName); err != nil {
				return zero, err
			}
			item.FolderId = nullable.NewNullNullable[string]()
			item.FolderName = nullable.NewNullNullable[string]()
			if itemFolder != nil {
				item.FolderId = nullable.NewNullableWithValue(*itemFolder)
				if itemFolderName != nil {
					item.FolderName = nullable.NewNullableWithValue(*itemFolderName)
				}
			}
			if err = decodeAssetInspection(inspection, &v.Image.Inspection); err != nil {
				return zero, err
			}
			item.AddedAt = item.AddedAt.UTC()
			v.CreatedAt = v.CreatedAt.UTC()
			page.Items = append(page.Items, item)
		}
		hasNext := len(page.Items) == q.limit && rows.Next()
		rows.Close()
		if err = rows.Err(); err != nil {
			return zero, err
		}

		var pending *assetQueryCursorWrite
		if hasNext && len(page.Items) > 0 {
			handle := randomSecretToken()
			pending = &assetQueryCursorWrite{
				handle: handle, projectID: in.ProjectID, principalID: d.Principal().UserID,
				generation: generation, fingerprint: fingerprint, sortValue: lastPosition,
				assetID: page.Items[len(page.Items)-1].AssetId, expiry: expiry,
			}
			page.NextCursor = nullable.NewNullableWithValue(handle)
		}
		return txOut{page: page, cursor: pending}, nil
	})
	if err != nil {
		return coreapi.AssetQueryPage{}, err
	}
	if out.cursor != nil {
		if cErr := persistAssetQueryCursor(ctx, rt.db, out.cursor); cErr != nil {
			return coreapi.AssetQueryPage{}, cErr
		}
	}
	return out.page, nil
}

func resolveAssetFolderTargetTx(ctx context.Context, tx pgx.Tx, projectID string, folderID *string, raw json.RawMessage, hasRaw bool) (any, error) {
	if hasRaw {
		switch string(raw) {
		case "null":
			return nil, nil
		case "":
			return nil, domainInvalid("")
		}
		var id string
		if json.Unmarshal(raw, &id) != nil || !idPattern.MatchString(id) {
			return nil, domainInvalid("/folderId")
		}
		folderID = &id
	}
	if folderID == nil {
		return nil, nil
	}
	if !idPattern.MatchString(*folderID) {
		return nil, domainInvalid("/folderId")
	}
	var found string
	err := tx.QueryRow(ctx, "SELECT id FROM asset_folders WHERE id=$1 AND project_id=$2 FOR SHARE", *folderID, projectID).Scan(&found)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, domainProblem("NOT_FOUND")
	}
	if err != nil {
		return nil, err
	}
	return found, nil
}

// CreateAsset creates a new Asset + version 1 (or reuses an existing Asset when
// DeduplicateBySHA is set and an active version with matching SHA-256 exists)
// using two-phase off-transaction ObjectStore staging.
func (rt *DomainRuntime) CreateAsset(ctx context.Context, auth CallerAuth, in CreateAssetInput) (CreateAssetResult, error) {
	op := in.Operation
	if op == "" {
		op = "asset-create"
	}
	slot := in.PlannedSlot
	if slot == "" {
		slot = "asset-create"
	}
	var (
		parsedUploadOnce   bool
		cachedUpload       assetUpload
		cachedRawFolder    json.RawMessage
		cachedHasRawFolder bool
	)
	return runDomainWrite(ctx, rt, auth, TxSpec{Operation: op}, func(d *DomainTx) (CreateAssetResult, error) {
		var zero CreateAssetResult
		proj, err := d.OpenProject(in.ProjectID, false)
		if err != nil {
			return zero, err
		}
		if err := proj.RequireAssetEdit(); err != nil {
			return zero, err
		}
		if in.ParseUpload != nil {
			if !parsedUploadOnce {
				parsedUp, rawFolder, hasRawFolder, pErr := in.ParseUpload()
				if pErr != nil {
					return zero, pErr
				}
				cachedUpload = parsedUp
				cachedRawFolder = rawFolder
				cachedHasRawFolder = hasRawFolder
				parsedUploadOnce = true
			}
			in.Upload = cachedUpload
			in.RawFolder = cachedRawFolder
			in.HasRawFolder = cachedHasRawFolder
		}

		folder, err := resolveAssetFolderTargetTx(d.Context(), d.Tx(), in.ProjectID, in.FolderID, in.RawFolder, in.HasRawFolder)
		if err != nil {
			return zero, err
		}

		if in.HasIdempotency {
			if !keyPattern.MatchString(in.IdempotencyKey) {
				return zero, domainProblem("MALFORMED_REQUEST")
			}
			var acquired bool
			if err := d.Tx().QueryRow(d.Context(), "SELECT pg_try_advisory_xact_lock(hashtextextended($1,0))", d.Principal().UserID+":"+in.IdempotencyKey).Scan(&acquired); err != nil {
				return zero, err
			}
			if !acquired {
				return zero, domainProblem("IDEMPOTENCY_IN_PROGRESS")
			}

			var storedFingerprint, assetID, storedETag string
			var storedBody []byte
			err = d.Tx().QueryRow(d.Context(), `SELECT fingerprint,asset_id,response_body,response_etag FROM asset_create_requests
 WHERE principal_id=$1 AND project_id=$3 AND request_key=$2 AND completed_at>clock_timestamp()-interval '24 hours'`, d.Principal().UserID, in.IdempotencyKey, in.ProjectID).
				Scan(&storedFingerprint, &assetID, &storedBody, &storedETag)
			if err == nil {
				if err := d.advanceLock(lockLevelResource); err != nil {
					return zero, err
				}
				current, lErr := scanAsset(d.Tx().QueryRow(d.Context(), selectAsset+" WHERE a.id=$1 FOR SHARE OF a", assetID))
				if errors.Is(lErr, pgx.ErrNoRows) {
					return zero, domainProblem("NOT_FOUND")
				}
				if lErr != nil {
					return zero, lErr
				}
				if storedFingerprint != in.Fingerprint {
					return zero, domainProblem("IDEMPOTENCY_KEY_REUSED")
				}
				var original coreapi.Asset
				if uErr := json.Unmarshal(storedBody, &original); uErr != nil {
					return zero, uErr
				}
				now := assetOf(current, proj.Project.OrganizationId, d.Principal().UserID, string(proj.Project.Authorization.Role))
				if !reflect.DeepEqual(original.Authorization, now.Authorization) {
					original.Authorization = now.Authorization
					storedETag = assetETag(original, current.version)
				}
				v, _, vErr := scanAssetVersion(d.Tx().QueryRow(d.Context(), selectAssetVersion+" WHERE asset_id=$1 AND version=$2", assetID, current.current))
				if vErr != nil {
					return zero, vErr
				}
				return CreateAssetResult{
					Asset: original,
					LatestVersion: AssetVersionDetail{
						Version: v.Version, MediaType: v.MediaType, ByteSize: int64(v.ByteSize), SHA256: v.Sha256, CreatedAt: v.CreatedAt.UTC(),
					},
					ETag:     storedETag,
					Replayed: true,
				}, nil
			}
			if !errors.Is(err, pgx.ErrNoRows) {
				return zero, err
			}
			if _, err = d.Tx().Exec(d.Context(), "DELETE FROM asset_create_requests WHERE principal_id=$1 AND project_id=$3 AND request_key=$2", d.Principal().UserID, in.IdempotencyKey, in.ProjectID); err != nil {
				return zero, err
			}
		}

		if in.DeduplicateBySHA {
			existingID, hit, fErr := findImportAsset(d.Context(), d.Tx(), in.ProjectID, in.Upload.sha)
			if fErr != nil {
				return zero, fErr
			}
			if hit {
				if err := d.advanceLock(lockLevelResource); err != nil {
					return zero, err
				}
				r, lErr := scanAsset(d.Tx().QueryRow(d.Context(), selectAsset+" WHERE a.id=$1 FOR SHARE OF a", existingID))
				if errors.Is(lErr, pgx.ErrNoRows) {
					return zero, domainProblem("NOT_FOUND")
				}
				if lErr != nil {
					return zero, lErr
				}
				v, _, vErr := scanAssetVersion(d.Tx().QueryRow(d.Context(), selectAssetVersion+" WHERE asset_id=$1 AND version=$2", existingID, r.current))
				if vErr != nil {
					return zero, vErr
				}
				dto := assetOf(r, proj.Project.OrganizationId, d.Principal().UserID, string(proj.Project.Authorization.Role))
				tag := assetETag(dto, r.version)
				if in.HasIdempotency {
					b, mErr := json.Marshal(dto)
					if mErr != nil {
						return zero, mErr
					}
					if _, err = d.Tx().Exec(d.Context(), `INSERT INTO asset_create_requests(principal_id,project_id,request_key,fingerprint,asset_id,response_body,response_etag) VALUES($1,$2,$3,$4,$5,$6,$7)`,
						d.Principal().UserID, in.ProjectID, in.IdempotencyKey, in.Fingerprint, existingID, b, tag); err != nil {
						return zero, err
					}
				}
				return CreateAssetResult{
					Asset: dto,
					LatestVersion: AssetVersionDetail{
						Version: v.Version, MediaType: v.MediaType, ByteSize: int64(v.ByteSize), SHA256: v.Sha256, CreatedAt: v.CreatedAt.UTC(),
					},
					ETag:   tag,
					Reused: true,
				}, nil
			}
		}

		id := d.PlannedID(slot, "a")
		key := d.StorageKey("projects/" + in.ProjectID + "/assets/" + id + "/1-" + in.Upload.sha)
		if err := d.StagePut(key, in.Upload.body, in.Upload.mediaType); err != nil {
			if errors.Is(err, errStagedObjectsChanged) {
				return zero, err
			}
			if _, ok := asDomainError(err); ok {
				return zero, err
			}
			slog.Default().Warn("asset object write failed; no metadata committed", "operation", "put", "error", err.Error())
			return zero, domainProblem("STORAGE_UNAVAILABLE")
		}
		if _, err = d.Tx().Exec(d.Context(), `INSERT INTO assets(id,project_id,name,default_alt_text,metadata_version,folder_id) VALUES($1,$2,$3,$4,$5,$6)`,
			id, in.ProjectID, in.Upload.name, in.Upload.altText, randomSecretToken(), folder); err != nil {
			return zero, err
		}
		if _, err = d.Tx().Exec(d.Context(), `INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES($1,1,$2,$3,$4,$5)`,
			id, key, in.Upload.mediaType, len(in.Upload.body), in.Upload.sha); err != nil {
			return zero, err
		}
		if err := d.advanceLock(lockLevelResource); err != nil {
			return zero, err
		}
		r, err := scanAsset(d.Tx().QueryRow(d.Context(), selectAsset+" WHERE a.id=$1 FOR SHARE OF a", id))
		if err != nil {
			return zero, err
		}
		v, _, err := scanAssetVersion(d.Tx().QueryRow(d.Context(), selectAssetVersion+" WHERE asset_id=$1 AND version=$2", id, r.current))
		if err != nil {
			return zero, err
		}
		created := assetOf(r, proj.Project.OrganizationId, d.Principal().UserID, string(proj.Project.Authorization.Role))
		tag := assetETag(created, r.version)
		if in.HasIdempotency {
			b, mErr := json.Marshal(created)
			if mErr != nil {
				return zero, mErr
			}
			if _, err = d.Tx().Exec(d.Context(), `INSERT INTO asset_create_requests(principal_id,project_id,request_key,fingerprint,asset_id,response_body,response_etag) VALUES($1,$2,$3,$4,$5,$6,$7)`,
				d.Principal().UserID, in.ProjectID, in.IdempotencyKey, in.Fingerprint, id, b, tag); err != nil {
				return zero, err
			}
		}
		return CreateAssetResult{
			Asset: created,
			LatestVersion: AssetVersionDetail{
				Version: v.Version, MediaType: v.MediaType, ByteSize: int64(v.ByteSize), SHA256: v.Sha256, CreatedAt: v.CreatedAt.UTC(),
			},
			ETag: tag,
		}, nil
	})
}

// ImportAssetFromURL executes strict 3-phase external image import:
// Phase 1 (short read tx): auth, RBAC, archive check, storage availability, folder, idempotency replay.
// Phase 2 (off-tx): ExternalImageFetcher URL validation, SSRF protection, download, normalization.
// Phase 3 (two-phase write tx): CreateAsset uploads S3 bytes outside any open DB tx and commits metadata atomically.
func (rt *DomainRuntime) ImportAssetFromURL(ctx context.Context, auth CallerAuth, in ImportAssetFromURLInput) (CreateAssetResult, error) {
	var zero CreateAssetResult
	if rt == nil || rt.db == nil || rt.imageFetcher == nil {
		return zero, ErrNotImplemented
	}
	readOp := in.Operation
	if readOp == "" {
		readOp = "asset-import-url"
	}

	// Phase 1: short read tx for auth + project RBAC + archive + folder + replay short-circuit.
	// Note: pass Spec.Write=true for auth check? No, read tx runs READ, so explicitly verify readOnlyBearerWrite!
	replay, err := runDomainRead(ctx, rt, auth, TxSpec{Operation: readOp}, func(d *DomainTx) (*CreateAssetResult, error) {
		if d.Principal().Method == "bearer" && d.Principal().AccessScope == apiTokenScopeReadOnly {
			return nil, domainReadOnlyToken()
		}
		proj, err := d.OpenProject(in.ProjectID, false)
		if err != nil {
			return nil, err
		}
		if err := proj.RequireAssetEdit(); err != nil {
			return nil, err
		}
		if in.ParseBody != nil {
			parsed, key, fp, pErr := in.ParseBody()
			if pErr != nil {
				return nil, pErr
			}
			in.URL = parsed.url
			if parsed.hasName {
				n := parsed.name
				in.Name = &n
			} else {
				in.Name = nil
			}
			in.AltText = parsed.altText
			in.RawFolder = parsed.rawFolder
			in.HasRawFolder = parsed.hasFolder
			in.IdempotencyKey = key
			in.HasIdempotency = true
			in.Fingerprint = fp
		}
		if _, err := resolveAssetFolderTargetTx(d.Context(), d.Tx(), in.ProjectID, in.FolderID, in.RawFolder, in.HasRawFolder); err != nil {
			return nil, err
		}
		if in.HasIdempotency {
			if !keyPattern.MatchString(in.IdempotencyKey) {
				return nil, domainProblem("MALFORMED_REQUEST")
			}
			var acquired bool
			if err := d.Tx().QueryRow(d.Context(), "SELECT pg_try_advisory_xact_lock(hashtextextended($1,0))", d.Principal().UserID+":"+in.IdempotencyKey).Scan(&acquired); err != nil {
				return nil, err
			}
			if !acquired {
				return nil, domainProblem("IDEMPOTENCY_IN_PROGRESS")
			}
			var storedFingerprint, assetID, storedETag string
			var storedBody []byte
			err = d.Tx().QueryRow(d.Context(), `SELECT fingerprint,asset_id,response_body,response_etag FROM asset_create_requests
 WHERE principal_id=$1 AND project_id=$3 AND request_key=$2 AND completed_at>clock_timestamp()-interval '24 hours'`, d.Principal().UserID, in.IdempotencyKey, in.ProjectID).
				Scan(&storedFingerprint, &assetID, &storedBody, &storedETag)
			if err == nil {
				if err := d.advanceLock(lockLevelResource); err != nil {
					return nil, err
				}
				current, lErr := scanAsset(d.Tx().QueryRow(d.Context(), selectAsset+" WHERE a.id=$1 FOR SHARE OF a", assetID))
				if errors.Is(lErr, pgx.ErrNoRows) {
					return nil, domainProblem("NOT_FOUND")
				}
				if lErr != nil {
					return nil, lErr
				}
				if storedFingerprint != in.Fingerprint {
					return nil, domainProblem("IDEMPOTENCY_KEY_REUSED")
				}
				var original coreapi.Asset
				if uErr := json.Unmarshal(storedBody, &original); uErr != nil {
					return nil, uErr
				}
				now := assetOf(current, proj.Project.OrganizationId, d.Principal().UserID, string(proj.Project.Authorization.Role))
				if !reflect.DeepEqual(original.Authorization, now.Authorization) {
					original.Authorization = now.Authorization
					storedETag = assetETag(original, current.version)
				}
				v, _, vErr := scanAssetVersion(d.Tx().QueryRow(d.Context(), selectAssetVersion+" WHERE asset_id=$1 AND version=$2", assetID, current.current))
				if vErr != nil {
					return nil, vErr
				}
				return &CreateAssetResult{
					Asset: original,
					LatestVersion: AssetVersionDetail{
						Version: v.Version, MediaType: v.MediaType, ByteSize: int64(v.ByteSize), SHA256: v.Sha256, CreatedAt: v.CreatedAt.UTC(),
					},
					ETag:     storedETag,
					Replayed: true,
				}, nil
			}
			if !errors.Is(err, pgx.ErrNoRows) {
				return nil, err
			}
		}
		if !d.StorageAvailable() {
			return nil, domainProblem("STORAGE_UNAVAILABLE")
		}
		return nil, nil
	})
	if err != nil {
		return zero, err
	}
	if replay != nil {
		return *replay, nil
	}

	// Phase 2: outbound SSRF-hardened image fetch outside any database transaction.
	fetched, dErr, err := rt.imageFetcher.ValidateAndFetch(ctx, in.URL, in.Name)
	if err != nil {
		return zero, err
	}
	if dErr != nil {
		return zero, dErr
	}

	// Phase 3: two-phase write tx uploading S3 object between validation and commit.
	return rt.CreateAsset(ctx, auth, CreateAssetInput{
		ProjectID:        in.ProjectID,
		FolderID:         in.FolderID,
		RawFolder:        in.RawFolder,
		HasRawFolder:     in.HasRawFolder,
		IdempotencyKey:   in.IdempotencyKey,
		HasIdempotency:   in.HasIdempotency,
		Fingerprint:      in.Fingerprint,
		DeduplicateBySHA: in.DeduplicateSHA,
		PlannedSlot:      "asset-import",
		Operation:        readOp,
		Upload: assetUpload{
			name:      fetched.Name,
			altText:   in.AltText,
			mediaType: fetched.MediaType,
			sha:       fetched.SHA256,
			body:      fetched.Data,
		},
	})
}
