package core

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"github.com/oapi-codegen/nullable"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

// P3-T077/ADR-076: a deployment serves the docfabric CLI builds bundled with
// the server image (`/opt/docfabric/cli`, DOCFABRIC_CLI_DIST_DIR). The
// directory is produced by scripts/cli-dist.sh: one
// `docfabric-<os>-<arch>[.exe]` per platform plus `VERSION` and SHA256SUMS.
// Both operations are plain authenticated reads: any principal with a valid
// session or API token (read_only included) may download.

// cliDistFilePattern is the only set of names the endpoints will ever serve;
// anything else in the directory is ignored, and a request for any other name
// stays a masked 404.
var cliDistFilePattern = regexp.MustCompile(`^docfabric-(linux|darwin|windows)-(amd64|arm64)(\.exe)?$`)

// Display order independent of directory iteration order.
var (
	cliDistOSOrder   = map[string]int{"linux": 0, "darwin": 1, "windows": 2}
	cliDistArchOrder = map[string]int{"amd64": 0, "arm64": 1}
)

type cliDistSnapshot struct {
	version string
	files   []coreapi.CliDownload
}

// WithCliDist configures the directory of bundled docfabric CLI builds. An
// empty directory keeps both download operations reporting an unavailable
// deployment (`available: false` and a masked 404) instead of failing startup.
func (a *API) WithCliDist(dir string) *API {
	a.cliDistDir = dir
	return a
}

// cliDist loads the bundled builds once per process. A missing directory is
// an unavailable deployment, not an error; unreadable entries are reported so
// a broken mount stays diagnosable instead of looking like an empty bundle.
func (a *API) cliDistSnapshot() (*cliDistSnapshot, error) {
	a.cliDistMu.Lock()
	defer a.cliDistMu.Unlock()
	if a.cliDist != nil {
		return a.cliDist, nil
	}
	if a.cliDistDir == "" {
		return nil, nil
	}
	entries, err := os.ReadDir(a.cliDistDir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, nil
		}
		return nil, fmt.Errorf("read CLI dist %s: %w", a.cliDistDir, err)
	}
	version := ""
	if raw, readErr := os.ReadFile(filepath.Join(a.cliDistDir, "VERSION")); readErr == nil {
		version = strings.TrimSpace(string(raw))
	} else if !errors.Is(readErr, os.ErrNotExist) {
		return nil, fmt.Errorf("read CLI dist VERSION: %w", readErr)
	}
	snapshot := &cliDistSnapshot{version: version}
	for _, entry := range entries {
		name := entry.Name()
		match := cliDistFilePattern.FindStringSubmatch(name)
		if match == nil || !entry.Type().IsRegular() {
			continue
		}
		osName, arch, exe := match[1], match[2], match[3]
		if (osName == "windows") != (exe == ".exe") {
			// Only scripts/cli-dist.sh naming is advertised: a Windows build
			// without .exe (or a non-Windows build with one) is not ours.
			continue
		}
		data, readErr := os.ReadFile(filepath.Join(a.cliDistDir, name))
		if readErr != nil {
			return nil, fmt.Errorf("read CLI build %s: %w", name, readErr)
		}
		sum := sha256.Sum256(data)
		snapshot.files = append(snapshot.files, coreapi.CliDownload{
			FileName: coreapi.CliDownloadFileName(name),
			Os:       coreapi.CliDownloadOs(osName),
			Arch:     coreapi.CliDownloadArch(arch),
			Size:     len(data),
			Sha256:   hex.EncodeToString(sum[:]),
		})
	}
	if len(snapshot.files) == 0 {
		return nil, nil
	}
	sort.Slice(snapshot.files, func(i, j int) bool {
		left, right := snapshot.files[i], snapshot.files[j]
		if cliDistOSOrder[string(left.Os)] != cliDistOSOrder[string(right.Os)] {
			return cliDistOSOrder[string(left.Os)] < cliDistOSOrder[string(right.Os)]
		}
		return cliDistArchOrder[string(left.Arch)] < cliDistArchOrder[string(right.Arch)]
	})
	a.cliDist = snapshot
	return snapshot, nil
}

// readCliDownloadPrincipal authenticates the request in a short read
// transaction; these endpoints read nothing else from the database.
func (a *API) readCliDownloadPrincipal(ctx context.Context) (*projectResponse, error) {
	wire, ok := ctx.Value(projectWireKey{}).(*projectWire)
	if !ok || wire == nil || wire.request == nil {
		// The legacy middleware matches decoded path segments, so an encoded
		// slash inside a file name (for example `..%2Fetc%2Fpasswd`) decodes
		// into extra segments and never reaches its dispatch. The strict
		// handler then runs without the transport context; such a path cannot
		// name a bundled build, so answer the same masked 404 as any unknown
		// name instead of an internal error.
		return problem("NOT_FOUND"), nil
	}
	tx, err := a.db.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	_, reject, err := readRequestPrincipal(ctx, tx, wire.request, false)
	if reject != nil || err != nil {
		return reject, err
	}
	return nil, nil
}

// ListCliDownloads implements StrictServerInterface. Running servers dispatch
// through ProjectHandler like every other Core operation.
func (a *API) ListCliDownloads(ctx context.Context, _ coreapi.ListCliDownloadsRequestObject) (coreapi.ListCliDownloadsResponseObject, error) {
	if a.db == nil {
		return nil, ErrNotImplemented
	}
	if reject, err := a.readCliDownloadPrincipal(ctx); reject != nil || err != nil {
		return reject, err
	}
	snapshot, err := a.cliDistSnapshot()
	if err != nil {
		return nil, err
	}
	list := coreapi.CliDownloadList{
		Available: snapshot != nil,
		Files:     []coreapi.CliDownload{},
		Version:   nullable.NewNullNullable[string](),
	}
	if snapshot != nil {
		list.Files = snapshot.files
		list.Version = nullable.NewNullableWithValue(snapshot.version)
	}
	return &projectResponse{status: http.StatusOK, body: list}, nil
}

// DownloadCliBuild implements StrictServerInterface. The file name is looked
// up in the bundled manifest, never joined into a path from user input, so the
// directory layout cannot be probed and traversal is impossible.
func (a *API) DownloadCliBuild(ctx context.Context, r coreapi.DownloadCliBuildRequestObject) (coreapi.DownloadCliBuildResponseObject, error) {
	if a.db == nil {
		return nil, ErrNotImplemented
	}
	if reject, err := a.readCliDownloadPrincipal(ctx); reject != nil || err != nil {
		return reject, err
	}
	snapshot, err := a.cliDistSnapshot()
	if err != nil {
		return nil, err
	}
	if snapshot == nil {
		return problem("NOT_FOUND"), nil
	}
	name := string(r.FileName)
	known := false
	for _, file := range snapshot.files {
		if string(file.FileName) == name {
			known = true
			break
		}
	}
	if !known {
		return problem("NOT_FOUND"), nil
	}
	data, err := os.ReadFile(filepath.Join(a.cliDistDir, name))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			// The bundle changed after the manifest was cached.
			return problem("NOT_FOUND"), nil
		}
		return nil, fmt.Errorf("read CLI build %s: %w", name, err)
	}
	return &projectResponse{
		status:      http.StatusOK,
		raw:         data,
		contentType: "application/octet-stream",
		headers: map[string]string{
			"Content-Disposition":    contentDisposition(name),
			"X-Content-Type-Options": "nosniff",
		},
	}, nil
}
