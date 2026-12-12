package typst

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/oapi-codegen/nullable"
)

const (
	// DefaultCompileTimeout bounds a single `typst compile` invocation when no
	// caller timeout or Worker DOCFABRIC_EXPORT_TIMEOUT is supplied.
	DefaultCompileTimeout = 5 * time.Minute
	// maxTypstDiagnosticBytes caps captured stdout/stderr. A hostile or noisy
	// compiler cannot grow worker heap without bound; the tail is marked
	// truncated in diagnostics.
	maxTypstDiagnosticBytes = 1 << 20

	// ErrorCodeRendererUnavailable is the canonical OpenAPI error code
	// (ExportRendererUnavailableProblem / 503) returned when typst is absent.
	ErrorCodeRendererUnavailable = "EXPORT_RENDERER_UNAVAILABLE"
)

var (
	// ErrRendererUnavailable indicates the typst binary is unconfigured,
	// missing, or non-executable in the current runtime environment.
	ErrRendererUnavailable = errors.New("transfer/typst: typst renderer unavailable (" + ErrorCodeRendererUnavailable + ")")

	// ErrCompileTimeout indicates `typst compile` exceeded its configured deadline.
	ErrCompileTimeout = errors.New("transfer/typst: typst compile timed out")
)

// CompilerConfig configures sandboxed `typst compile` execution.
type CompilerConfig struct {
	// BinPath is the path or executable name of the `typst` binary
	// (DOCFABRIC_TYPST_BIN). Empty means unconfigured -> ErrRendererUnavailable.
	BinPath string
	// FontDir is the offline font directory passed via `--font-path`
	// (DOCFABRIC_TYPST_FONT_DIR).
	FontDir string
	// PackageCacheDir is passed to Typst via `TYPST_PACKAGE_CACHE_PATH`
	// (DOCFABRIC_TYPST_PACKAGE_CACHE) for offline packages such as mitex.
	PackageCacheDir string
	// Timeout bounds each compilation subprocess (DOCFABRIC_EXPORT_TIMEOUT).
	// Zero or negative falls back to DefaultCompileTimeout.
	Timeout time.Duration
}

// CompileResult holds the compiled PDF bytes and diagnostic output.
type CompileResult struct {
	PDF      []byte
	Stderr   string
	Warnings []coreapi.ExportWarning
}

// Compiler executes `typst compile` inside an isolated temporary `--root`
// sandbox directory.
type Compiler struct {
	cfg CompilerConfig
}

// NewCompiler creates a sandboxed Typst compiler wrapper.
func NewCompiler(cfg CompilerConfig) *Compiler {
	if cfg.Timeout <= 0 {
		cfg.Timeout = DefaultCompileTimeout
	}
	return &Compiler{cfg: cfg}
}

// ResolveBinary resolves the configured Typst executable path or returns
// ErrRendererUnavailable when missing or non-executable.
func (c *Compiler) ResolveBinary() (string, error) {
	bin := strings.TrimSpace(c.cfg.BinPath)
	if bin == "" {
		return "", ErrRendererUnavailable
	}
	resolved, err := exec.LookPath(bin)
	if err != nil {
		return "", fmt.Errorf("%w: %v", ErrRendererUnavailable, err)
	}
	info, err := os.Stat(resolved)
	if err != nil || info.IsDir() {
		return "", fmt.Errorf("%w: invalid binary %q", ErrRendererUnavailable, resolved)
	}
	return resolved, nil
}

// Compile writes pkg into an isolated temporary directory, executes `typst
// compile` with `--root <tmpDir>`, optional `--font-path`, and offline
// `TYPST_PACKAGE_CACHE_PATH`, and returns the resulting PDF bytes.
func (c *Compiler) Compile(ctx context.Context, pkg *SourcePackage) (*CompileResult, error) {
	if pkg == nil || strings.TrimSpace(pkg.MainTypst) == "" {
		return nil, transfer.ErrEmptyScope
	}

	binPath, err := c.ResolveBinary()
	if err != nil {
		return nil, err
	}

	tmpDir, err := os.MkdirTemp("", "docfabric-typst-*")
	if err != nil {
		return nil, fmt.Errorf("create typst sandbox dir: %w", err)
	}
	defer func() { _ = os.RemoveAll(tmpDir) }()

	// Write auxiliary files (template.typ, assets/*) strictly inside tmpDir.
	for _, f := range pkg.Files {
		targetPath, pathErr := safeJoinUnder(tmpDir, f.RelPath)
		if pathErr != nil {
			return nil, pathErr
		}
		if mkErr := os.MkdirAll(filepath.Dir(targetPath), 0o750); mkErr != nil {
			return nil, fmt.Errorf("create typst asset dir: %w", mkErr)
		}
		if wrErr := os.WriteFile(targetPath, f.Data, 0o600); wrErr != nil {
			return nil, fmt.Errorf("write typst file %q: %w", f.RelPath, wrErr)
		}
	}

	mainPath := filepath.Join(tmpDir, "main.typ")
	outPath := filepath.Join(tmpDir, "output.pdf")
	if err := os.WriteFile(mainPath, []byte(pkg.MainTypst), 0o600); err != nil {
		return nil, fmt.Errorf("write main.typ: %w", err)
	}

	timeout := c.cfg.Timeout
	if timeout <= 0 {
		timeout = DefaultCompileTimeout
	}
	runCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	args := []string{
		"compile",
		"--root", tmpDir,
	}
	if fontDir := strings.TrimSpace(c.cfg.FontDir); fontDir != "" {
		args = append(args, "--font-path", fontDir)
	}
	args = append(args, mainPath, outPath)

	cmd := exec.CommandContext(runCtx, binPath, args...)
	cmd.Dir = tmpDir
	cmd.Env = c.sandboxEnv(tmpDir)
	// Ensure killed subprocesses don't hang waiting on open pipes.
	cmd.WaitDelay = 2 * time.Second

	var stdout, stderr boundedBuffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	runErr := cmd.Run()
	if errors.Is(runCtx.Err(), context.DeadlineExceeded) {
		return nil, fmt.Errorf("%w (%s): %s", ErrCompileTimeout, timeout, strings.TrimSpace(stderr.String()))
	}
	if runErr != nil {
		if errors.Is(runErr, exec.ErrNotFound) {
			return nil, fmt.Errorf("%w: %v", ErrRendererUnavailable, runErr)
		}
		return nil, fmt.Errorf("typst compile failed: %w: %s", runErr, strings.TrimSpace(stderr.String()))
	}

	pdfBytes, err := os.ReadFile(outPath)
	if err != nil {
		return nil, fmt.Errorf("read compiled pdf: %w", err)
	}
	if !bytes.HasPrefix(pdfBytes, []byte("%PDF-")) {
		return nil, fmt.Errorf("typst produced invalid PDF output (%d bytes)", len(pdfBytes))
	}

	return &CompileResult{
		PDF:      pdfBytes,
		Stderr:   stderr.String(),
		Warnings: append([]coreapi.ExportWarning(nil), pkg.Warnings...),
	}, nil
}

func (c *Compiler) sandboxEnv(tmpDir string) []string {
	env := []string{
		"HOME=" + tmpDir,
		"TMPDIR=" + tmpDir,
		"PATH=/usr/local/bin:/usr/bin:/bin",
	}
	if cacheDir := strings.TrimSpace(c.cfg.PackageCacheDir); cacheDir != "" {
		env = append(env, "TYPST_PACKAGE_CACHE_PATH="+cacheDir)
	}
	return env
}

func safeJoinUnder(root, rel string) (string, error) {
	cleaned := filepath.Clean(filepath.FromSlash(strings.TrimSpace(rel)))
	if cleaned == "." || cleaned == "" || filepath.IsAbs(cleaned) ||
		cleaned == ".." || strings.HasPrefix(cleaned, ".."+string(filepath.Separator)) {
		return "", fmt.Errorf("unsafe sandbox relative path %q", rel)
	}
	joined := filepath.Join(root, cleaned)
	absRoot, err := filepath.Abs(root)
	if err != nil {
		return "", err
	}
	absJoined, err := filepath.Abs(joined)
	if err != nil {
		return "", err
	}
	if !strings.HasPrefix(absJoined, absRoot+string(filepath.Separator)) {
		return "", fmt.Errorf("sandbox path escape %q", rel)
	}
	return absJoined, nil
}

// ExportPDF generates Typst source from bundle (resolving CoverLogoAssetId and
// CoverImageAssetId if present on opts.PdfOptions and not already passed) and
// compiles it to PDF.
func ExportPDF(ctx context.Context, bundle *transfer.ExportBundle, opts Options, resolver transfer.Resolver, compiler *Compiler) (*CompileResult, error) {
	if bundle == nil || bundle.DocumentCount == 0 {
		return nil, transfer.ErrEmptyScope
	}
	if compiler == nil {
		return nil, ErrRendererUnavailable
	}
	// Resolve binary before generating files if caller wants fast 503 failure.
	if _, err := compiler.ResolveBinary(); err != nil {
		return nil, err
	}

	includeCover := !opts.SingleDocument
	if opts.PdfOptions != nil && opts.PdfOptions.IncludeCover != nil {
		includeCover = *opts.PdfOptions.IncludeCover
	}
	if includeCover {
		var coverMode *coreapi.CoverImageMode
		var explicitCoverID nullable.Nullable[coreapi.Id]
		var explicitLogoID nullable.Nullable[coreapi.Id]
		if opts.PdfOptions != nil {
			coverMode = opts.PdfOptions.CoverImageMode
			explicitCoverID = opts.PdfOptions.CoverImageAssetId
			explicitLogoID = opts.PdfOptions.CoverLogoAssetId
		}
		if opts.CoverLogoAsset == nil && explicitLogoID.IsSpecified() && !explicitLogoID.IsNull() {
			opts.CoverLogoAsset = transfer.ResolveOptionalCoverAsset(ctx, resolver, string(explicitLogoID.MustGet()), "cover logo", bundle)
		}
		if opts.CoverImageAsset == nil {
			if coverID := transfer.ResolveCoverImageAssetID(coverMode, explicitCoverID, bundle.SpaceCoverImageAssetID, !opts.SingleDocument); coverID != "" {
				opts.CoverImageAsset = transfer.ResolveOptionalCoverAsset(ctx, resolver, coverID, "cover image", bundle)
			}
		}
	}

	pkg, err := Generate(bundle, opts)
	if err != nil {
		return nil, err
	}
	return compiler.Compile(ctx, pkg)
}

// boundedBuffer keeps at most maxTypstDiagnosticBytes of compiler output. The
// writer still reports full consumption so the subprocess never blocks on a
// full pipe, while excess bytes are discarded and flagged.
type boundedBuffer struct {
	buf       bytes.Buffer
	truncated bool
}

func (b *boundedBuffer) Write(p []byte) (int, error) {
	if b.truncated {
		return len(p), nil
	}
	remaining := maxTypstDiagnosticBytes - b.buf.Len()
	if remaining <= 0 {
		b.truncated = true
		return len(p), nil
	}
	if len(p) > remaining {
		_, _ = b.buf.Write(p[:remaining])
		b.truncated = true
		return len(p), nil
	}
	_, _ = b.buf.Write(p)
	return len(p), nil
}

func (b *boundedBuffer) String() string {
	if b == nil {
		return ""
	}
	out := b.buf.String()
	if b.truncated {
		out += "\n[compiler output truncated]"
	}
	return out
}
