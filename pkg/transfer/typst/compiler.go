package typst

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/jacktea/DocFabric/pkg/transfer"
)

const (
	// DefaultCompileTimeout bounds the total `ExportPDF` lifecycle (fast path +
	// bounded fallback probing + final compilation) when no caller timeout or
	// Worker DOCFABRIC_EXPORT_TIMEOUT is supplied.
	DefaultCompileTimeout = 5 * time.Minute
	// defaultFallbackBudget caps the total wall time spent in bounded fallback
	// isolation and degradation per ExportPDF call.
	defaultFallbackBudget = 90 * time.Second
	// defaultProbeTimeout caps each individual fallback probe compilation.
	defaultProbeTimeout = 15 * time.Second
	// defaultMaxFallbackRounds bounds fallback isolation iterations.
	defaultMaxFallbackRounds = 16
	// maxTypstDiagnosticBytes caps captured stdout/stderr. A hostile or noisy
	// compiler cannot grow worker heap without bound; the tail is marked
	// truncated in diagnostics.
	maxTypstDiagnosticBytes = 1 << 20

	// ErrorCodeRendererUnavailable is the canonical OpenAPI error code
	// (ExportRendererUnavailableProblem / 503) returned when typst is absent.
	ErrorCodeRendererUnavailable = "EXPORT_RENDERER_UNAVAILABLE"

	msgCoverAssetUnavailable  = "Cover image asset unavailable during PDF export"
	msgRenderBlockDegraded    = "Some content blocks were simplified due to PDF layout compatibility"
	msgRenderDocumentDegraded = "Some documents were rendered as plain text due to PDF layout compatibility"
)

var (
	// ErrRendererUnavailable indicates the typst binary is unconfigured,
	// missing, or non-executable in the current runtime environment.
	ErrRendererUnavailable = errors.New("transfer/typst: typst renderer unavailable (" + ErrorCodeRendererUnavailable + ")")

	// ErrCompileTimeout indicates `typst compile` exceeded its configured deadline.
	ErrCompileTimeout = errors.New("transfer/typst: typst compile timed out")

	// ErrRenderFailed indicates `typst compile` failed deterministically (syntax,
	// layout, missing reference, or invalid output) rather than timing out or
	// lacking the renderer binary. Workers must not retry it.
	ErrRenderFailed = errors.New("transfer/typst: typst render failed")

	// errProbeTimeout distinguishes a per-probe deadline expiration from the
	// top-level export deadline.
	errProbeTimeout = errors.New("transfer/typst: probe compile timed out")
)

// DegradationDiagnostic records internal compiler diagnostics for a bounded
// fallback degradation action (logged by the Worker via slog.Warn, never leaked
// verbatim in author-facing ExportWarning.message).
type DegradationDiagnostic struct {
	Code       transfer.ExportWarningCode
	DocumentID string
	DocRelPath string
	BlockIdx   int
	BlockID    string
	BlockType  string
	Reason     string
}

// CompilerConfig configures sandboxed `typst compile` execution.
type CompilerConfig struct {
	// BinPath is the path or executable name of the `typst` binary
	// (DOCFABRIC_TYPST_BIN). Empty means unconfigured -> ErrRendererUnavailable.
	BinPath string
	// FontDir is the legacy single offline font directory passed via `--font-path`
	// (DOCFABRIC_TYPST_FONT_DIR). Merged before FontPaths with deduplication.
	FontDir string
	// FontPaths lists additional offline font directories passed via repeated
	// `--font-path` flags in order (deduplicated against FontDir).
	FontPaths []string
	// PackageCacheDir is passed to Typst via `TYPST_PACKAGE_CACHE_PATH`
	// (DOCFABRIC_TYPST_PACKAGE_CACHE) for offline packages such as mitex.
	PackageCacheDir string
	// Timeout bounds each compilation lifecycle (DOCFABRIC_EXPORT_TIMEOUT).
	// Zero or negative falls back to DefaultCompileTimeout.
	Timeout time.Duration
}

// CompileResult holds the compiled PDF bytes, diagnostic output, and warnings.
type CompileResult struct {
	PDF         []byte
	Stderr      string
	Warnings    []transfer.ExportWarning
	Diagnostics []DegradationDiagnostic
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

// Compile writes pkg into an isolated temporary directory, executes a single
// `typst compile` with `--root <tmpDir>`, optional `--font-path`, and offline
// `TYPST_PACKAGE_CACHE_PATH`, and returns the resulting PDF bytes without fallback.
func (c *Compiler) Compile(ctx context.Context, pkg *SourcePackage) (*CompileResult, error) {
	if pkg == nil || strings.TrimSpace(pkg.MainTypst) == "" {
		return nil, transfer.ErrEmptyScope
	}
	binPath, err := c.ResolveBinary()
	if err != nil {
		return nil, err
	}

	timeout := c.effectiveTimeout()
	runCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	sess, err := newCompileSession(ctx, topDeadlineFromCtx(runCtx), c, binPath, pkg, Options{StrictMode: true})
	if err != nil {
		return nil, err
	}
	defer sess.close()

	pdfBytes, stderrStr, err := sess.compileFile(runCtx, "main.typ", "output.pdf", false)
	if err != nil {
		return nil, err
	}
	return &CompileResult{
		PDF:      pdfBytes,
		Stderr:   stderrStr,
		Warnings: append([]transfer.ExportWarning(nil), pkg.Warnings...),
	}, nil
}

// CompileWithFallback executes Fast Path compilation inside a shared sandbox
// and, when deterministic render errors occur with StrictMode == false, runs
// bounded step-by-step isolation and safe block/document degradation.
func (c *Compiler) CompileWithFallback(ctx context.Context, pkg *SourcePackage, opts Options) (*CompileResult, error) {
	if pkg == nil || strings.TrimSpace(pkg.MainTypst) == "" {
		return nil, transfer.ErrEmptyScope
	}
	binPath, err := c.ResolveBinary()
	if err != nil {
		return nil, err
	}

	timeout := c.effectiveTimeout()
	topCtx, topCancel := context.WithTimeout(ctx, timeout)
	defer topCancel()

	sess, err := newCompileSession(ctx, topDeadlineFromCtx(topCtx), c, binPath, pkg, opts)
	if err != nil {
		return nil, err
	}
	defer sess.close()

	// Fast Path: zero extra overhead when the document compiles cleanly.
	pdfBytes, lastStderr, fastErr := sess.compileFile(topCtx, "main.typ", "output.pdf", false)
	if fastErr == nil {
		return &CompileResult{
			PDF:      pdfBytes,
			Stderr:   lastStderr,
			Warnings: sess.warnings,
		}, nil
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if errors.Is(fastErr, ErrCompileTimeout) || errors.Is(fastErr, ErrRendererUnavailable) {
		return nil, fastErr
	}
	if opts.StrictMode || !errors.Is(fastErr, ErrRenderFailed) || len(pkg.DocFiles) == 0 {
		return nil, fastErr
	}

	// Bounded Fallback Budget: min(remaining top-level deadline, 90s).
	fallbackDeadline := time.Now().Add(defaultFallbackBudget)
	if sess.topDeadline.Before(fallbackDeadline) {
		fallbackDeadline = sess.topDeadline
	}
	sess.fallbackDeadline = fallbackDeadline

	// Step 0: Empty shell pre-check (separates bad cover images from template/env faults).
	coveredRecovered, shellErr := sess.runStep0EmptyShell(topCtx)
	if shellErr != nil {
		return nil, shellErr
	}
	if coveredRecovered {
		pdfBytes, lastStderr, fastErr = sess.compileFile(topCtx, "main.typ", "output.pdf", false)
		if fastErr == nil {
			return &CompileResult{
				PDF:         pdfBytes,
				Stderr:      lastStderr,
				Warnings:    sess.warnings,
				Diagnostics: sess.diagnostics,
			}, nil
		}
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		if errors.Is(fastErr, ErrCompileTimeout) || errors.Is(fastErr, ErrRendererUnavailable) {
			return nil, fastErr
		}
		if !errors.Is(fastErr, ErrRenderFailed) {
			return nil, fastErr
		}
	}

	maxDegraded := maxDegradedDocsLimit(len(pkg.DocFiles), opts.SingleDocument)

	// Step 1 + Step 2 + Step 3 bounded loop.
	for round := 0; round < defaultMaxFallbackRounds; round++ {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		if topCtx.Err() != nil {
			return nil, fmt.Errorf("%w (%s)", ErrCompileTimeout, timeout)
		}
		if !time.Now().Before(sess.fallbackDeadline) {
			return nil, fmt.Errorf("%w: fallback budget exhausted before resolving render errors", ErrRenderFailed)
		}

		// Step 1a: scan full human stderr stack trace for failing docs/*.typ.
		hits := sess.extractFailingDocsFromStderr(lastStderr)
		if len(hits) == 0 {
			// Step 1b: binary search with probe_stubs.typ.
			docIdx, lines, probeErr := sess.binaryIsolateFailingDoc(topCtx)
			if probeErr != nil {
				return nil, probeErr
			}
			hits = []docTraceHit{{docIdx: docIdx, lines: lines}}
		}

		for _, hit := range hits {
			if sess.docDegraded[hit.docIdx] == transfer.ExportWarningRenderDocumentDegraded {
				return nil, fmt.Errorf("%w: document %q still failed after plain-text degradation", ErrRenderFailed, pkg.DocFiles[hit.docIdx].DocumentID)
			}
			if _, already := sess.docDegraded[hit.docIdx]; !already && len(sess.docDegraded)+1 > maxDegraded {
				return nil, fmt.Errorf("%w: degraded documents exceeded circuit breaker limit (%d/%d)", ErrRenderFailed, len(sess.docDegraded)+1, maxDegraded)
			}
			if err := sess.degradeDocument(topCtx, hit.docIdx, hit.lines, lastStderr); err != nil {
				return nil, err
			}
		}

		// Step 3: recompile full main.typ in the same shared sandbox.
		pdfBytes, lastStderr, fastErr = sess.compileFile(topCtx, "main.typ", "output.pdf", false)
		if fastErr == nil {
			return &CompileResult{
				PDF:         pdfBytes,
				Stderr:      lastStderr,
				Warnings:    sess.warnings,
				Diagnostics: sess.diagnostics,
			}, nil
		}
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		if errors.Is(fastErr, ErrCompileTimeout) || errors.Is(fastErr, ErrRendererUnavailable) {
			return nil, fastErr
		}
		if !errors.Is(fastErr, ErrRenderFailed) {
			return nil, fastErr
		}
	}

	return nil, fmt.Errorf("%w: exceeded maximum fallback rounds (%d)", ErrRenderFailed, defaultMaxFallbackRounds)
}

func (c *Compiler) effectiveTimeout() time.Duration {
	if c.cfg.Timeout <= 0 {
		return DefaultCompileTimeout
	}
	return c.cfg.Timeout
}

func topDeadlineFromCtx(ctx context.Context) time.Time {
	if d, ok := ctx.Deadline(); ok {
		return d
	}
	return time.Now().Add(DefaultCompileTimeout)
}

func maxDegradedDocsLimit(totalDocs int, singleDoc bool) int {
	if singleDoc || totalDocs <= 1 {
		return 1
	}
	limit := totalDocs / 10
	if limit < 5 {
		limit = 5
	}
	if limit > 20 {
		limit = 20
	}
	return limit
}

type docTraceHit struct {
	docIdx int
	lines  []int
}

type compileSession struct {
	parentCtx        context.Context
	topDeadline      time.Time
	fallbackDeadline time.Time
	compiler         *Compiler
	binPath          string
	pkg              *SourcePackage
	opts             Options
	tmpDir           string
	ro               resolvedOptions

	docIndexByRel    map[string]int
	curBlockRanges   [][]BlockLineRange
	degradedBlocks   map[int]map[int]bool
	docDegraded      map[int]transfer.ExportWarningCode
	externalModified map[int]bool
	warnings         []transfer.ExportWarning
	diagnostics      []DegradationDiagnostic
}

func newCompileSession(parentCtx context.Context, topDeadline time.Time, compiler *Compiler, binPath string, pkg *SourcePackage, opts Options) (*compileSession, error) {
	tmpDir, err := os.MkdirTemp("", "docfabric-typst-*")
	if err != nil {
		return nil, fmt.Errorf("create typst sandbox dir: %w", err)
	}

	// Stage auxiliary files (template.typ, assets/*, attachments/*, docs/*.typ) once.
	for _, f := range pkg.Files {
		targetPath, pathErr := safeJoinUnder(tmpDir, f.RelPath)
		if pathErr != nil {
			_ = os.RemoveAll(tmpDir)
			return nil, pathErr
		}
		if mkErr := os.MkdirAll(filepath.Dir(targetPath), 0o750); mkErr != nil {
			_ = os.RemoveAll(tmpDir)
			return nil, fmt.Errorf("create typst asset dir: %w", mkErr)
		}
		if wrErr := os.WriteFile(targetPath, f.Data, 0o600); wrErr != nil {
			_ = os.RemoveAll(tmpDir)
			return nil, fmt.Errorf("write typst file %q: %w", f.RelPath, wrErr)
		}
	}
	if err := os.WriteFile(filepath.Join(tmpDir, "main.typ"), []byte(pkg.MainTypst), 0o600); err != nil {
		_ = os.RemoveAll(tmpDir)
		return nil, fmt.Errorf("write main.typ: %w", err)
	}

	docIndexByRel := make(map[string]int, len(pkg.DocFiles))
	curRanges := make([][]BlockLineRange, len(pkg.DocFiles))
	extMod := make(map[int]bool)
	for i, df := range pkg.DocFiles {
		cleanRel := filepath.ToSlash(filepath.Clean(strings.TrimPrefix(df.RelPath, "/")))
		docIndexByRel[cleanRel] = i
		copiedRanges := make([]BlockLineRange, len(df.BlockRanges))
		copy(copiedRanges, df.BlockRanges)
		curRanges[i] = copiedRanges
		if len(df.BlockSources) > 0 {
			rebuilt, _ := assembleDocFileSource(df.BlockSources, df.BlockRanges, df.UsesMitex)
			if rebuilt != df.Source {
				extMod[i] = true
			}
		} else {
			extMod[i] = true
		}
	}

	return &compileSession{
		parentCtx:        parentCtx,
		topDeadline:      topDeadline,
		compiler:         compiler,
		binPath:          binPath,
		pkg:              pkg,
		opts:             opts,
		tmpDir:           tmpDir,
		ro:               pkg.ro,
		docIndexByRel:    docIndexByRel,
		curBlockRanges:   curRanges,
		degradedBlocks:   make(map[int]map[int]bool),
		docDegraded:      make(map[int]transfer.ExportWarningCode),
		externalModified: extMod,
		warnings:         append([]transfer.ExportWarning(nil), pkg.Warnings...),
	}, nil
}

func (s *compileSession) close() {
	if s != nil && s.tmpDir != "" {
		_ = os.RemoveAll(s.tmpDir)
		s.tmpDir = ""
	}
}

func (s *compileSession) writeSandboxFile(relPath string, data []byte) error {
	targetPath, err := safeJoinUnder(s.tmpDir, relPath)
	if err != nil {
		return err
	}
	if mkErr := os.MkdirAll(filepath.Dir(targetPath), 0o750); mkErr != nil {
		return fmt.Errorf("create typst dir for %q: %w", relPath, mkErr)
	}
	if wrErr := os.WriteFile(targetPath, data, 0o600); wrErr != nil {
		return fmt.Errorf("write typst file %q: %w", relPath, wrErr)
	}
	return nil
}

func (s *compileSession) probeContext(topCtx context.Context) (context.Context, context.CancelFunc, error) {
	if s.parentCtx.Err() != nil {
		return nil, func() {}, s.parentCtx.Err()
	}
	if topCtx.Err() != nil {
		return nil, func() {}, fmt.Errorf("%w (%s)", ErrCompileTimeout, s.compiler.effectiveTimeout())
	}
	remaining := time.Until(s.fallbackDeadline)
	if remaining <= 0 {
		return nil, func() {}, fmt.Errorf("%w: fallback budget exhausted", ErrRenderFailed)
	}
	probeDur := defaultProbeTimeout
	if remaining < probeDur {
		probeDur = remaining
	}
	pCtx, cancel := context.WithTimeout(topCtx, probeDur)
	return pCtx, cancel, nil
}

func (s *compileSession) compileFile(runCtx context.Context, entryRel, outRel string, isProbe bool) ([]byte, string, error) {
	entryPath, err := safeJoinUnder(s.tmpDir, entryRel)
	if err != nil {
		return nil, "", err
	}
	outPath, err := safeJoinUnder(s.tmpDir, outRel)
	if err != nil {
		return nil, "", err
	}
	_ = os.Remove(outPath)

	args := []string{
		"compile",
		"--root", s.tmpDir,
	}
	for _, fontPath := range s.compiler.effectiveFontPaths() {
		args = append(args, "--font-path", fontPath)
	}
	args = append(args, entryPath, outPath)

	cmd := exec.CommandContext(runCtx, s.binPath, args...)
	cmd.Dir = s.tmpDir
	cmd.Env = s.compiler.sandboxEnv(s.tmpDir)
	// Ensure killed subprocesses don't hang waiting on open pipes.
	cmd.WaitDelay = 2 * time.Second

	var stdout, stderr boundedBuffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	runErr := cmd.Run()
	stderrStr := strings.TrimSpace(stderr.String())
	if s.parentCtx.Err() != nil {
		return nil, stderrStr, s.parentCtx.Err()
	}
	if errors.Is(runCtx.Err(), context.DeadlineExceeded) {
		if isProbe && time.Now().Before(s.topDeadline) {
			return nil, stderrStr, fmt.Errorf("%w: %s", errProbeTimeout, stderrStr)
		}
		return nil, stderrStr, fmt.Errorf("%w (%s): %s", ErrCompileTimeout, s.compiler.effectiveTimeout(), stderrStr)
	}
	if runCtx.Err() != nil {
		return nil, stderrStr, runCtx.Err()
	}
	if runErr != nil {
		if errors.Is(runErr, exec.ErrNotFound) {
			return nil, stderrStr, fmt.Errorf("%w: %v", ErrRendererUnavailable, runErr)
		}
		var exitErr *exec.ExitError
		if errors.As(runErr, &exitErr) && exitErr.ExitCode() > 0 {
			return nil, stderrStr, fmt.Errorf("%w: %v: %s", ErrRenderFailed, runErr, stderrStr)
		}
		return nil, stderrStr, fmt.Errorf("typst compile failed: %w: %s", runErr, stderrStr)
	}

	pdfBytes, err := os.ReadFile(outPath)
	if err != nil {
		return nil, stderrStr, fmt.Errorf("%w: read compiled pdf: %v", ErrRenderFailed, err)
	}
	if !bytes.HasPrefix(pdfBytes, []byte("%PDF-")) {
		return nil, stderrStr, fmt.Errorf("%w: typst produced invalid PDF output (%d bytes)", ErrRenderFailed, len(pdfBytes))
	}
	return pdfBytes, stderrStr, nil
}

func (s *compileSession) runShellProbe(topCtx context.Context, ro resolvedOptions) (string, error) {
	shellSrc := buildMainTypst(ro, s.pkg.attachmentLines, "#metadata(\"shell\")\n")
	if err := s.writeSandboxFile("probe_shell.typ", []byte(shellSrc)); err != nil {
		return "", err
	}
	pCtx, cancel, err := s.probeContext(topCtx)
	if err != nil {
		return "", err
	}
	defer cancel()
	_, stderrStr, compileErr := s.compileFile(pCtx, "probe_shell.typ", "probe_shell.pdf", true)
	return stderrStr, compileErr
}

func (s *compileSession) runStep0EmptyShell(topCtx context.Context) (bool, error) {
	stderrStr, err := s.runShellProbe(topCtx, s.ro)
	if err == nil {
		return false, nil
	}
	if s.parentCtx.Err() != nil {
		return false, s.parentCtx.Err()
	}
	if errors.Is(err, ErrCompileTimeout) || errors.Is(err, ErrRendererUnavailable) {
		return false, err
	}
	if !s.ro.includeCover || (s.ro.coverImagePath == "" && s.ro.coverLogoPath == "") {
		return false, fmt.Errorf("%w: empty shell failed: %v", ErrRenderFailed, err)
	}

	type coverStripAttempt struct {
		stripImage bool
		stripLogo  bool
	}
	var attempts []coverStripAttempt
	if s.ro.coverImagePath != "" {
		attempts = append(attempts, coverStripAttempt{stripImage: true})
	}
	if s.ro.coverLogoPath != "" {
		attempts = append(attempts, coverStripAttempt{stripLogo: true})
	}
	if s.ro.coverImagePath != "" && s.ro.coverLogoPath != "" {
		attempts = append(attempts, coverStripAttempt{stripImage: true, stripLogo: true})
	}

	for _, att := range attempts {
		trial := s.ro
		if att.stripImage {
			trial.coverImagePath = ""
		}
		if att.stripLogo {
			trial.coverLogoPath = ""
		}
		if _, tryErr := s.runShellProbe(topCtx, trial); tryErr == nil {
			if att.stripImage {
				s.ro.coverImagePath = ""
				appendExportWarning(&s.warnings, transfer.ExportWarningImageUnavailable, msgCoverAssetUnavailable, "")
				s.diagnostics = append(s.diagnostics, DegradationDiagnostic{
					Code:      transfer.ExportWarningImageUnavailable,
					BlockIdx:  -1,
					BlockType: "coverImage",
					Reason:    compactDiagnosticReason(stderrStr),
				})
			}
			if att.stripLogo {
				s.ro.coverLogoPath = ""
				appendExportWarning(&s.warnings, transfer.ExportWarningImageUnavailable, msgCoverAssetUnavailable, "")
				s.diagnostics = append(s.diagnostics, DegradationDiagnostic{
					Code:      transfer.ExportWarningImageUnavailable,
					BlockIdx:  -1,
					BlockType: "coverLogo",
					Reason:    compactDiagnosticReason(stderrStr),
				})
			}
			updatedMain := buildMainTypst(s.ro, s.pkg.attachmentLines, s.pkg.skeletonBody)
			if wrErr := s.writeSandboxFile("main.typ", []byte(updatedMain)); wrErr != nil {
				return false, wrErr
			}
			return true, nil
		} else if s.parentCtx.Err() != nil {
			return false, s.parentCtx.Err()
		} else if errors.Is(tryErr, ErrCompileTimeout) || errors.Is(tryErr, ErrRendererUnavailable) {
			return false, tryErr
		}
	}

	return false, fmt.Errorf("%w: empty shell failed even after stripping cover assets: %v", ErrRenderFailed, err)
}

var (
	stderrLinePathRe    = regexp.MustCompile(`(?:^|[\s/\\` + "`" + `'"])(docs[/\\][A-Za-z0-9_.-]+\.typ):(\d+)(?::\d+)?`)
	stderrIncludePathRe = regexp.MustCompile(`(?:include[^"\n]*"|while including\s+` + "`" + `)[/\\]?(docs[/\\][A-Za-z0-9_.-]+\.typ)["` + "`" + `]`)
)

func (s *compileSession) extractFailingDocsFromStderr(stderrStr string) []docTraceHit {
	if stderrStr == "" || len(s.docIndexByRel) == 0 {
		return nil
	}
	linesByDoc := make(map[int][]int)
	seenLine := make(map[int]map[int]bool)
	order := make([]int, 0, 4)

	addDoc := func(rel string, lineNum int) {
		norm := strings.ReplaceAll(rel, "\\", "/")
		clean := filepath.ToSlash(filepath.Clean(strings.TrimPrefix(norm, "/")))
		docIdx, ok := s.docIndexByRel[clean]
		if !ok {
			return
		}
		if _, exists := linesByDoc[docIdx]; !exists {
			linesByDoc[docIdx] = nil
			seenLine[docIdx] = make(map[int]bool)
			order = append(order, docIdx)
		}
		if lineNum > 0 && !seenLine[docIdx][lineNum] {
			seenLine[docIdx][lineNum] = true
			linesByDoc[docIdx] = append(linesByDoc[docIdx], lineNum)
		}
	}

	for _, m := range stderrLinePathRe.FindAllStringSubmatch(stderrStr, -1) {
		lineNum, _ := strconv.Atoi(m[2])
		addDoc(m[1], lineNum)
	}
	for _, m := range stderrIncludePathRe.FindAllStringSubmatch(stderrStr, -1) {
		addDoc(m[1], 0)
	}
	if len(order) == 0 {
		return nil
	}
	hits := make([]docTraceHit, 0, len(order))
	for _, idx := range order {
		hits = append(hits, docTraceHit{docIdx: idx, lines: linesByDoc[idx]})
	}
	return hits
}

func (s *compileSession) writeProbeForSubset(subset []int) error {
	subsetDeclared := make(map[string]bool)
	for _, dIdx := range subset {
		for _, lbl := range s.pkg.DocFiles[dIdx].DeclaredLabels {
			subsetDeclared[lbl] = true
		}
	}

	var stubBuf strings.Builder
	for _, lbl := range s.pkg.allLabels {
		if lbl != "" && !subsetDeclared[lbl] {
			fmt.Fprintf(&stubBuf, "#metadata(\"stub\") <%s>\n", lbl)
		}
	}
	if err := s.writeSandboxFile("probe_stubs.typ", []byte(stubBuf.String())); err != nil {
		return err
	}

	var body strings.Builder
	for _, dIdx := range subset {
		fmt.Fprintf(&body, "#include %s\n\n", typstString(rootAbsPath(s.pkg.DocFiles[dIdx].RelPath)))
	}
	body.WriteString("#include \"/probe_stubs.typ\"\n")

	probeRO := s.ro
	probeRO.includeCover = false
	probeRO.includeToc = false
	probeRO.numberSections = false
	probeRO.headerText = ""
	probeRO.footerText = ""
	probeSrc := buildMainTypst(probeRO, "", body.String())
	return s.writeSandboxFile("probe.typ", []byte(probeSrc))
}

func (s *compileSession) probeSubset(topCtx context.Context, subset []int) (string, error) {
	if err := s.writeProbeForSubset(subset); err != nil {
		return "", err
	}
	pCtx, cancel, err := s.probeContext(topCtx)
	if err != nil {
		return "", err
	}
	defer cancel()
	_, stderrStr, compileErr := s.compileFile(pCtx, "probe.typ", "probe.pdf", true)
	return stderrStr, compileErr
}

func (s *compileSession) binaryIsolateFailingDoc(topCtx context.Context) (int, []int, error) {
	candidates := make([]int, 0, len(s.pkg.DocFiles))
	for i := range s.pkg.DocFiles {
		if s.docDegraded[i] != transfer.ExportWarningRenderDocumentDegraded {
			candidates = append(candidates, i)
		}
	}
	if len(candidates) == 0 {
		return -1, nil, fmt.Errorf("%w: no remaining candidate documents to isolate", ErrRenderFailed)
	}
	return s.binarySearchCandidates(topCtx, candidates, false, "")
}

func (s *compileSession) binarySearchCandidates(topCtx context.Context, candidates []int, provenFailing bool, lastStderr string) (int, []int, error) {
	if len(candidates) == 0 {
		return -1, nil, fmt.Errorf("%w: empty binary search range", ErrRenderFailed)
	}
	if len(candidates) == 1 {
		docIdx := candidates[0]
		if !provenFailing || lastStderr == "" {
			stderrStr, err := s.probeSubset(topCtx, []int{docIdx})
			if err == nil {
				return -1, nil, fmt.Errorf("%w: unable to isolate single failing document", ErrRenderFailed)
			}
			if s.parentCtx.Err() != nil {
				return -1, nil, s.parentCtx.Err()
			}
			if errors.Is(err, ErrCompileTimeout) || errors.Is(err, ErrRendererUnavailable) {
				return -1, nil, err
			}
			lastStderr = stderrStr
		}
		var lines []int
		for _, h := range s.extractFailingDocsFromStderr(lastStderr) {
			if h.docIdx == docIdx {
				lines = h.lines
				break
			}
		}
		return docIdx, lines, nil
	}

	mid := len(candidates) / 2
	left := candidates[:mid]
	right := candidates[mid:]

	stderrStr, err := s.probeSubset(topCtx, left)
	if err == nil {
		return s.binarySearchCandidates(topCtx, right, provenFailing, "")
	}
	if s.parentCtx.Err() != nil {
		return -1, nil, s.parentCtx.Err()
	}
	if errors.Is(err, ErrCompileTimeout) || errors.Is(err, ErrRendererUnavailable) {
		return -1, nil, err
	}

	// Short-circuit immediately if stderr already points to a specific doc inside left.
	inLeft := make(map[int]bool, len(left))
	for _, idx := range left {
		inLeft[idx] = true
	}
	for _, h := range s.extractFailingDocsFromStderr(stderrStr) {
		if inLeft[h.docIdx] {
			return h.docIdx, h.lines, nil
		}
	}
	return s.binarySearchCandidates(topCtx, left, true, stderrStr)
}

func (s *compileSession) degradeDocument(topCtx context.Context, docIdx int, initialLines []int, initialStderr string) error {
	df := s.pkg.DocFiles[docIdx]
	baseDegraded := cloneIntBoolMap(s.degradedBlocks[docIdx])
	curRanges := s.curBlockRanges[docIdx]
	lastReason := compactDiagnosticReason(initialStderr)

	commitBlocks := func(degraded map[int]bool, newRanges []BlockLineRange, reason string) {
		newlyDegraded := make([]int, 0, len(degraded))
		for idx, on := range degraded {
			if on && !baseDegraded[idx] {
				newlyDegraded = append(newlyDegraded, idx)
			}
		}
		sortInts(newlyDegraded)
		s.degradedBlocks[docIdx] = degraded
		s.curBlockRanges[docIdx] = newRanges
		s.docDegraded[docIdx] = transfer.ExportWarningRenderBlockDegraded
		appendExportWarning(&s.warnings, transfer.ExportWarningRenderBlockDegraded, msgRenderBlockDegraded, df.DocumentID)
		for _, bIdx := range newlyDegraded {
			var blockID, blockType string
			if bIdx >= 0 && bIdx < len(df.PreparedBlocks) {
				blockID = df.PreparedBlocks[bIdx].ID
				blockType = df.PreparedBlocks[bIdx].Type
			}
			s.diagnostics = append(s.diagnostics, DegradationDiagnostic{
				Code:       transfer.ExportWarningRenderBlockDegraded,
				DocumentID: df.DocumentID,
				DocRelPath: df.RelPath,
				BlockIdx:   bIdx,
				BlockID:    blockID,
				BlockType:  blockType,
				Reason:     reason,
			})
		}
	}

	if !s.externalModified[docIdx] && len(df.BlockSources) > 0 {
		// Step 2a: O(1) lineRange -> blockIdx targeted block degradation (up to 4 iterations).
		hitLines := initialLines
		trialDegraded := cloneIntBoolMap(baseDegraded)
		trialRanges := curRanges

		for iter := 0; iter < 4 && len(hitLines) > 0; iter++ {
			added := false
			for _, ln := range hitLines {
				if bIdx, ok := mapLineToBlockIdx(trialRanges, ln); ok && !trialDegraded[bIdx] {
					trialDegraded[bIdx] = true
					added = true
				}
			}
			if !added || len(trialDegraded) >= len(df.BlockSources) {
				break
			}
			rebuiltSrc, newRanges := renderDocFileWithDegradedBlocks(df, trialDegraded, s.ro.locale)
			if err := s.writeSandboxFile(df.RelPath, []byte(rebuiltSrc)); err != nil {
				return err
			}
			stderrStr, probeErr := s.probeSubset(topCtx, []int{docIdx})
			if probeErr == nil {
				commitBlocks(trialDegraded, newRanges, lastReason)
				return nil
			}
			if s.parentCtx.Err() != nil {
				return s.parentCtx.Err()
			}
			if errors.Is(probeErr, ErrCompileTimeout) || errors.Is(probeErr, ErrRendererUnavailable) {
				return probeErr
			}
			lastReason = compactDiagnosticReason(stderrStr)
			trialRanges = newRanges
			var nextLines []int
			for _, h := range s.extractFailingDocsFromStderr(stderrStr) {
				if h.docIdx == docIdx {
					nextLines = h.lines
					break
				}
			}
			hitLines = nextLines
		}

		// Keep line-localized failing blocks when advancing from Step 2a to Step 2b.
		step2bBase := cloneIntBoolMap(trialDegraded)
		curRanges = trialRanges

		// Step 2b: 4-category hazard trial strip (math -> media -> table -> container).
		hazardMatchers := []func(BlockLineRange) bool{
			func(r BlockLineRange) bool { return r.HasMath },
			func(r BlockLineRange) bool { return r.HasMedia },
			func(r BlockLineRange) bool { return r.HasTable },
			func(r BlockLineRange) bool { return r.IsContainer },
		}
		for _, matchFn := range hazardMatchers {
			candidate := cloneIntBoolMap(step2bBase)
			matchedNew := false
			for _, r := range curRanges {
				if !candidate[r.BlockIdx] && matchFn(r) {
					candidate[r.BlockIdx] = true
					matchedNew = true
				}
			}
			if !matchedNew {
				continue
			}
			rebuiltSrc, newRanges := renderDocFileWithDegradedBlocks(df, candidate, s.ro.locale)
			if err := s.writeSandboxFile(df.RelPath, []byte(rebuiltSrc)); err != nil {
				return err
			}
			stderrStr, probeErr := s.probeSubset(topCtx, []int{docIdx})
			if probeErr == nil {
				commitBlocks(candidate, newRanges, lastReason)
				return nil
			}
			if s.parentCtx.Err() != nil {
				return s.parentCtx.Err()
			}
			if errors.Is(probeErr, ErrCompileTimeout) || errors.Is(probeErr, ErrRendererUnavailable) {
				return probeErr
			}
			if stderrStr != "" {
				lastReason = compactDiagnosticReason(stderrStr)
			}
		}
	}

	// Step 2c: Document-level safe plain-text fallback strictly from ResolvedBlocks.
	plainSrc := renderDegradedDocumentPlainText(df, s.pkg.referencedLabels, s.ro.locale)
	if err := s.writeSandboxFile(df.RelPath, []byte(plainSrc)); err != nil {
		return err
	}
	stderrStr, probeErr := s.probeSubset(topCtx, []int{docIdx})
	if probeErr != nil {
		if s.parentCtx.Err() != nil {
			return s.parentCtx.Err()
		}
		if errors.Is(probeErr, ErrCompileTimeout) || errors.Is(probeErr, ErrRendererUnavailable) {
			return probeErr
		}
		return fmt.Errorf("%w: document %q failed plain-text safe fallback (%s): %v", ErrRenderFailed, df.DocumentID, compactDiagnosticReason(stderrStr), probeErr)
	}

	s.docDegraded[docIdx] = transfer.ExportWarningRenderDocumentDegraded
	appendExportWarning(&s.warnings, transfer.ExportWarningRenderDocumentDegraded, msgRenderDocumentDegraded, df.DocumentID)
	s.diagnostics = append(s.diagnostics, DegradationDiagnostic{
		Code:       transfer.ExportWarningRenderDocumentDegraded,
		DocumentID: df.DocumentID,
		DocRelPath: df.RelPath,
		BlockIdx:   -1,
		BlockType:  "document",
		Reason:     lastReason,
	})
	return nil
}

func mapLineToBlockIdx(ranges []BlockLineRange, line int) (int, bool) {
	if line <= 0 || len(ranges) == 0 {
		return 0, false
	}
	for _, r := range ranges {
		if r.StartLine > 0 && line >= r.StartLine && line <= r.EndLine {
			return r.BlockIdx, true
		}
	}
	bestIdx := -1
	for _, r := range ranges {
		if r.StartLine > 0 && r.StartLine <= line {
			bestIdx = r.BlockIdx
		}
	}
	if bestIdx >= 0 {
		return bestIdx, true
	}
	return 0, false
}

func cloneIntBoolMap(src map[int]bool) map[int]bool {
	out := make(map[int]bool, len(src))
	for k, v := range src {
		if v {
			out[k] = true
		}
	}
	return out
}

func sortInts(vals []int) {
	for i := 1; i < len(vals); i++ {
		for j := i; j > 0 && vals[j] < vals[j-1]; j-- {
			vals[j], vals[j-1] = vals[j-1], vals[j]
		}
	}
}

func compactDiagnosticReason(stderrStr string) string {
	trimmed := strings.TrimSpace(stderrStr)
	if trimmed == "" {
		return ""
	}
	for _, line := range strings.Split(trimmed, "\n") {
		l := strings.TrimSpace(line)
		if strings.HasPrefix(l, "error:") {
			return truncateRunes(l, 240)
		}
	}
	firstLine := strings.TrimSpace(strings.SplitN(trimmed, "\n", 2)[0])
	return truncateRunes(firstLine, 240)
}

func appendExportWarning(warnings *[]transfer.ExportWarning, code transfer.ExportWarningCode, message, docID string) {
	if warnings == nil {
		return
	}
	for i := range *warnings {
		if (*warnings)[i].Code == code {
			if docID != "" {
				w := &(*warnings)[i]
				for _, existing := range w.DocumentIDs {
					if existing == docID {
						return
					}
				}
				if len(w.DocumentIDs) < 1000 {
					w.DocumentIDs = append(w.DocumentIDs, docID)
				}
			}
			return
		}
	}
	if len(*warnings) >= 1000 {
		return
	}
	docIDs := []string{}
	if docID != "" {
		docIDs = []string{docID}
	}
	*warnings = append(*warnings, transfer.ExportWarning{
		Code:        code,
		Message:     message,
		DocumentIDs: docIDs,
	})
}

func (c *Compiler) effectiveFontPaths() []string {
	total := len(c.cfg.FontPaths)
	if strings.TrimSpace(c.cfg.FontDir) != "" {
		total++
	}
	if total == 0 {
		return nil
	}
	seen := make(map[string]bool, total)
	out := make([]string, 0, total)
	add := func(raw string) {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" || seen[trimmed] {
			return
		}
		seen[trimmed] = true
		out = append(out, trimmed)
	}
	add(c.cfg.FontDir)
	for _, fp := range c.cfg.FontPaths {
		add(fp)
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func (c *Compiler) sandboxEnv(tmpDir string) []string {
	return c.sandboxEnvForOS(runtime.GOOS, tmpDir, os.Getenv)
}

func (c *Compiler) sandboxEnvForOS(goos, tmpDir string, getenv func(string) string) []string {
	if getenv == nil {
		getenv = func(string) string { return "" }
	}
	var env []string
	if goos == "windows" {
		env = []string{
			"USERPROFILE=" + tmpDir,
			"HOME=" + tmpDir,
			"TEMP=" + tmpDir,
			"TMP=" + tmpDir,
			"APPDATA=" + tmpDir,
			"LOCALAPPDATA=" + tmpDir,
		}
		for _, key := range []string{"SystemRoot", "WINDIR", "SYSTEMDRIVE", "ComSpec"} {
			if val := strings.TrimSpace(getenv(key)); val != "" {
				env = append(env, key+"="+val)
			}
		}
		if pathVal := getenv("PATH"); pathVal != "" {
			env = append(env, "PATH="+pathVal)
		} else if sysRoot := strings.TrimSpace(getenv("SystemRoot")); sysRoot != "" {
			env = append(env, "PATH="+sysRoot+`\System32;`+sysRoot)
		}
	} else {
		env = []string{
			"HOME=" + tmpDir,
			"TMPDIR=" + tmpDir,
			"XDG_CACHE_HOME=" + tmpDir,
			"XDG_CONFIG_HOME=" + tmpDir,
		}
		if pathVal := getenv("PATH"); pathVal != "" {
			env = append(env, "PATH="+pathVal)
		}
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

// ExportSingleDocumentPDF builds a single-document ExportBundle and compiles it
// to PDF via ExportPDF with SingleDocument forced to true.
func ExportSingleDocumentPDF(ctx context.Context, doc *transfer.DocumentContent, opts Options, resolver transfer.Resolver, compiler *Compiler) (*CompileResult, error) {
	bundle, err := transfer.BuildSingleDocumentBundle(ctx, doc, resolver)
	if err != nil {
		return nil, err
	}
	opts.SingleDocument = true
	return ExportPDF(ctx, bundle, opts, resolver, compiler)
}

// ExportPDF generates Typst source from bundle (resolving CoverLogoAssetId and
// CoverImageAssetId if present on opts.PdfOptions and not already passed) and
// compiles it to PDF using bounded isolation and fallback degradation.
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
		var coverMode *transfer.CoverImageMode
		var explicitCoverID transfer.Optional[string]
		var explicitLogoID transfer.Optional[string]
		if opts.PdfOptions != nil {
			coverMode = opts.PdfOptions.CoverImageMode
			explicitCoverID = opts.PdfOptions.CoverImageAssetID
			explicitLogoID = opts.PdfOptions.CoverLogoAssetID
		}
		if opts.CoverLogoAsset == nil {
			if logoID, ok := explicitLogoID.Get(); ok {
				opts.CoverLogoAsset = transfer.ResolveOptionalCoverAsset(ctx, resolver, logoID, "cover logo", bundle)
			}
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
	return compiler.CompileWithFallback(ctx, pkg, opts)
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
