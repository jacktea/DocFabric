package core

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

var assetQueryCursorPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)

type assetQuery struct {
	keyword, mediaType, sort, direction string
	limit                               int
	canInsertImage                      *bool
	// P2-T039 location filters: one exact folder, or the "未分组" view. Both
	// empty means the whole Project.
	folder    string
	ungrouped bool
}

func parseAssetQuery(q url.Values) (assetQuery, *projectResponse) {
	in := assetQuery{limit: 50, sort: "updatedAt", direction: "desc"}
	raw := q.Get("q")
	if !utf8.ValidString(raw) || utf8.RuneCountInString(raw) > 200 || strings.ContainsRune(raw, 0) {
		return in, invalid("/q")
	}
	in.keyword = strings.TrimSpace(raw)
	if q.Has("mediaType") {
		in.mediaType = q.Get("mediaType")
		if len(in.mediaType) > 255 || !mediaTypePattern.MatchString(in.mediaType) {
			return in, invalid("/mediaType")
		}
	}
	if q.Has("canInsertImage") {
		switch q.Get("canInsertImage") {
		case "true", "false":
			value := q.Get("canInsertImage") == "true"
			in.canInsertImage = &value
		default:
			return in, invalid("/canInsertImage")
		}
	}
	if q.Has("sort") {
		in.sort = q.Get("sort")
		switch in.sort {
		case "name":
			in.direction = "asc"
		case "byteSize", "addedAt", "updatedAt":
		default:
			return in, invalid("/sort")
		}
	}
	if q.Has("direction") {
		in.direction = q.Get("direction")
		if in.direction != "asc" && in.direction != "desc" {
			return in, invalid("/direction")
		}
	}
	if q.Has("limit") {
		limit, err := strconv.Atoi(q.Get("limit"))
		if err != nil || limit < 1 || limit > 100 {
			return in, invalid("/limit")
		}
		in.limit = limit
	}
	return in, nil
}

// assetQuerySQL uses the existing (asset_id, version) primary key for both
// version lookups. Each page reads the identity, both versions and the current
// primary location within a single SQL statement and returns at most limit+1
// rows to Core. Location columns are joined, never fetched per row.
func assetQuerySQL(in assetQuery, continuing bool) string {
	key, cast := "v.created_at", "timestamptz"
	switch in.sort {
	case "name":
		key, cast = `a.name COLLATE "C"`, "text"
	case "byteSize":
		key, cast = "v.byte_size", "bigint"
	case "addedAt":
		key = "initial.created_at"
	}
	statement := fmt.Sprintf(`SELECT a.id,a.name,a.default_alt_text,v.version,v.media_type,v.byte_size,
 initial.created_at,v.created_at,to_jsonb(%s) #>> '{}',p.inspection,coalesce(p.state,'pending'),p.issue,
 a.metadata_version,a.folder_id,af.name
 FROM assets a
 JOIN asset_versions initial ON initial.asset_id=a.id AND initial.version=1
 JOIN LATERAL (
   SELECT version,media_type,byte_size,created_at FROM asset_versions
   WHERE asset_id=a.id ORDER BY version DESC LIMIT 1
 ) v ON true
 LEFT JOIN asset_preview_jobs p ON p.asset_id=a.id AND p.version=v.version
 LEFT JOIN asset_folders af ON af.id=a.folder_id
 WHERE a.project_id=$1
   AND ($2='' OR strpos(lower(a.name),$2)>0 OR strpos(lower(a.default_alt_text),$2)>0)
   AND ($3='' OR v.media_type=$3)
   AND ($5::boolean IS NULL OR coalesce((p.inspection->>'canInsertImage')::boolean,false)=$5)
   AND ($6::text IS NULL OR a.folder_id=$6::text)
   AND ($7::boolean IS NOT TRUE OR a.folder_id IS NULL)`, key)
	if continuing {
		compare := ">"
		if in.direction == "desc" {
			compare = "<"
		}
		// The primary comparison follows the requested direction. Tied IDs
		// always ascend. The position is stored independently of the Asset.
		statement += fmt.Sprintf(` AND (%[1]s %[2]s $8::text::%[3]s
   OR (%[1]s = $8::text::%[3]s AND a.id COLLATE "C" > $9))`, key, compare, cast)
	}
	return statement + fmt.Sprintf(` ORDER BY %s %s,a.id COLLATE "C" ASC LIMIT $4`, key, in.direction)
}

func (s *projectSession) queryAssets(project string, q url.Values) (*projectResponse, error) {
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	in, reject := parseAssetQuery(q)
	if reject != nil {
		return reject, nil
	}
	folder, ungrouped, reject, err := s.folderFilter(project, q)
	if reject != nil || err != nil {
		return reject, err
	}
	in.folder, in.ungrouped = folder, ungrouped

	// loadProject holds the Organization permission lock until commit. The
	// database lowercases both the search input and stored text in its locale.
	var generation int64
	var expiry time.Time
	err = s.tx.QueryRow(s.ctx, `SELECT lower($2),permission_generation,clock_timestamp()+interval '15 minutes'
 FROM organizations WHERE id=$1`, p.OrganizationId, in.keyword).Scan(&in.keyword, &generation, &expiry)
	if err != nil {
		return nil, err
	}
	scope := []any{p.Authorization.Role, in.keyword, in.mediaType, in.sort, in.direction, in.limit, in.folder, in.ungrouped}
	if in.canInsertImage != nil {
		scope = append(scope, *in.canInsertImage)
	}
	binding, _ := json.Marshal(scope)
	fingerprint := digest(string(binding))
	var folderArg any
	if in.folder != "" {
		folderArg = in.folder
	}
	args := []any{project, in.keyword, in.mediaType, in.limit + 1, in.canInsertImage, folderArg, in.ungrouped}
	continuing := q.Has("cursor")
	if continuing {
		handle := q.Get("cursor")
		if !assetQueryCursorPattern.MatchString(handle) {
			return problem("INVALID_CURSOR"), nil
		}
		var position, anchor string
		err = s.tx.QueryRow(s.ctx, `SELECT sort_value,asset_id,expires_at FROM asset_query_cursors
 WHERE handle=$1 AND project_id=$2 AND principal_id=$3 AND permission_generation=$4
   AND query_fingerprint=$5 AND expires_at>clock_timestamp()`,
			handle, project, s.principal, generation, fingerprint).Scan(&position, &anchor, &expiry)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("INVALID_CURSOR"), nil
		}
		if err != nil {
			return nil, err
		}
		args = append(args, position, anchor)
	}

	rows, err := s.tx.Query(s.ctx, assetQuerySQL(in, continuing), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	page := coreapi.AssetQueryPage{
		Items:      make([]coreapi.AssetQueryItem, 0, in.limit),
		NextCursor: nullable.NewNullNullable[string](),
	}
	var lastPosition string
	for len(page.Items) < in.limit && rows.Next() {
		var item coreapi.AssetQueryItem
		v := &item.CurrentVersion
		var inspection []byte
		var itemFolder, itemFolderName *string
		if err = rows.Scan(&item.AssetId, &item.Name, &item.DefaultAltText, &v.Version, &v.MediaType,
			&v.ByteSize, &item.AddedAt, &v.CreatedAt, &lastPosition,
			&inspection, &v.Image.PreviewState, &v.Image.PreviewIssue,
			&item.MetadataVersion, &itemFolder, &itemFolderName); err != nil {
			return nil, err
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
			return nil, err
		}
		item.AddedAt = item.AddedAt.UTC()
		v.CreatedAt = v.CreatedAt.UTC()
		page.Items = append(page.Items, item)
	}
	hasNext := len(page.Items) == in.limit && rows.Next()
	rows.Close()
	if err = rows.Err(); err != nil {
		return nil, err
	}
	if hasNext {
		handle := randomSecretToken()
		_, err = s.tx.Exec(s.ctx, `INSERT INTO asset_query_cursors
 (handle,project_id,principal_id,permission_generation,query_fingerprint,sort_value,asset_id,expires_at)
 VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, handle, project, s.principal, generation, fingerprint,
			lastPosition, page.Items[len(page.Items)-1].AssetId, expiry)
		if err != nil {
			return nil, err
		}
		page.NextCursor = nullable.NewNullableWithValue(handle)
	}
	_, err = s.tx.Exec(s.ctx, `DELETE FROM asset_query_cursors WHERE handle IN (
 SELECT handle FROM asset_query_cursors WHERE expires_at<=statement_timestamp()
 ORDER BY expires_at,handle LIMIT 100 FOR UPDATE SKIP LOCKED)`)
	return &projectResponse{status: 200, body: page}, err
}
