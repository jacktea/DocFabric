package typst

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/jacktea/DocFabric/pkg/transfer"
)

func envMap(entries []string) map[string]string {
	out := make(map[string]string, len(entries))
	for _, entry := range entries {
		k, v, ok := strings.Cut(entry, "=")
		if ok {
			out[k] = v
		}
	}
	return out
}

func TestCompilerEffectiveFontPathsMergeAndDedup(t *testing.T) {
	t.Parallel()

	c := NewCompiler(CompilerConfig{
		FontDir: " /fonts/a ",
		FontPaths: []string{
			"",
			"   ",
			"/fonts/a",
			"/fonts/b",
			" /fonts/c ",
			"/fonts/b",
		},
	})
	got := c.effectiveFontPaths()
	want := []string{"/fonts/a", "/fonts/b", "/fonts/c"}
	if len(got) != len(want) {
		t.Fatalf("effectiveFontPaths() = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("effectiveFontPaths()[%d] = %q, want %q", i, got[i], want[i])
		}
	}

	empty := NewCompiler(CompilerConfig{})
	if got := empty.effectiveFontPaths(); len(got) != 0 {
		t.Fatalf("expected empty font paths, got %v", got)
	}
}

func TestSandboxEnvForOSCrossPlatformAndSecretIsolation(t *testing.T) {
	t.Parallel()

	c := NewCompiler(CompilerConfig{
		PackageCacheDir: "/offline/typst/packages",
	})

	// Unix (macOS / Linux): passes host PATH instead of hardcoded Unix PATH, isolates secrets.
	unixVars := map[string]string{
		"PATH":           "/opt/homebrew/bin:/usr/bin:/bin",
		"DATABASE_URL":   "postgres://secret",
		"AWS_SECRET_KEY": "super-secret",
		"DOCFABRIC_KEY":  "internal-secret",
	}
	for _, goos := range []string{"darwin", "linux"} {
		env := envMap(c.sandboxEnvForOS(goos, "/tmp/sbx", func(k string) string { return unixVars[k] }))
		if env["HOME"] != "/tmp/sbx" || env["TMPDIR"] != "/tmp/sbx" || env["XDG_CACHE_HOME"] != "/tmp/sbx" || env["XDG_CONFIG_HOME"] != "/tmp/sbx" {
			t.Fatalf("%s sandbox dirs mismatch: %+v", goos, env)
		}
		if env["PATH"] != unixVars["PATH"] {
			t.Fatalf("%s PATH = %q, want host PATH %q", goos, env["PATH"], unixVars["PATH"])
		}
		if env["TYPST_PACKAGE_CACHE_PATH"] != "/offline/typst/packages" {
			t.Fatalf("%s TYPST_PACKAGE_CACHE_PATH missing: %+v", goos, env)
		}
		for _, forbidden := range []string{"DATABASE_URL", "AWS_SECRET_KEY", "DOCFABRIC_KEY"} {
			if _, leaked := env[forbidden]; leaked {
				t.Fatalf("%s leaked sensitive env %s", goos, forbidden)
			}
		}
	}

	// Unix without host PATH: must NOT inject hardcoded "/usr/local/bin:/usr/bin:/bin".
	emptyPathUnix := envMap(c.sandboxEnvForOS("linux", "/tmp/sbx", func(string) string { return "" }))
	if _, hasPath := emptyPathUnix["PATH"]; hasPath {
		t.Fatalf("expected no hardcoded PATH when host PATH is empty, got %q", emptyPathUnix["PATH"])
	}

	// Windows with explicit PATH & system vars.
	winVars := map[string]string{
		"PATH":         `C:\Windows\System32;C:\Tools`,
		"SystemRoot":   `C:\Windows`,
		"WINDIR":       `C:\Windows`,
		"SYSTEMDRIVE":  `C:`,
		"ComSpec":      `C:\Windows\System32\cmd.exe`,
		"DATABASE_URL": "postgres://secret",
	}
	winEnv := envMap(c.sandboxEnvForOS("windows", `C:\temp\sbx`, func(k string) string { return winVars[k] }))
	for _, k := range []string{"USERPROFILE", "HOME", "TEMP", "TMP", "APPDATA", "LOCALAPPDATA"} {
		if winEnv[k] != `C:\temp\sbx` {
			t.Fatalf("windows %s = %q, want C:\\temp\\sbx", k, winEnv[k])
		}
	}
	if winEnv["PATH"] != winVars["PATH"] || winEnv["SystemRoot"] != `C:\Windows` || winEnv["WINDIR"] != `C:\Windows` || winEnv["SYSTEMDRIVE"] != "C:" || winEnv["ComSpec"] != winVars["ComSpec"] {
		t.Fatalf("windows system env mismatch: %+v", winEnv)
	}
	if winEnv["TYPST_PACKAGE_CACHE_PATH"] != "/offline/typst/packages" {
		t.Fatalf("windows TYPST_PACKAGE_CACHE_PATH missing: %+v", winEnv)
	}
	if _, leaked := winEnv["DATABASE_URL"]; leaked {
		t.Fatalf("windows leaked DATABASE_URL")
	}

	// Windows without host PATH falls back to SystemRoot\System32;SystemRoot (never Unix PATH).
	winFallback := envMap(c.sandboxEnvForOS("windows", `C:\temp\sbx`, func(k string) string {
		if k == "SystemRoot" {
			return `C:\WinNT`
		}
		return ""
	}))
	if winFallback["PATH"] != `C:\WinNT\System32;C:\WinNT` {
		t.Fatalf("windows fallback PATH = %q, want C:\\WinNT\\System32;C:\\WinNT", winFallback["PATH"])
	}
}

func TestCompilerPassesRepeatedFontPathsAndParsesWindowsStderr(t *testing.T) {
	t.Parallel()
	if runtime.GOOS == "windows" {
		t.Skip("shell script fake binary test runs on Unix hosts")
	}

	tmpDir := t.TempDir()
	argsFile := filepath.Join(tmpDir, "args.txt")
	envFile := filepath.Join(tmpDir, "env.txt")
	fakeBin := filepath.Join(tmpDir, "fake-typst")
	script := "#!/bin/sh\n" +
		"echo \"$@\" > " + argsFile + "\n" +
		"env > " + envFile + "\n" +
		"if [ \"$1\" = \"compile\" ]; then\n" +
		"  eval out=\"\\${$#}\"\n" +
		"  printf '%%PDF-1.7\\n%%ok\\n' > \"$out\"\n" +
		"  exit 0\n" +
		"fi\n" +
		"exit 1\n"
	if err := os.WriteFile(fakeBin, []byte(script), 0o755); err != nil {
		t.Fatalf("write fake typst: %v", err)
	}

	compiler := NewCompiler(CompilerConfig{
		BinPath:         fakeBin,
		FontDir:         "/fonts/primary",
		FontPaths:       []string{"/fonts/primary", "/fonts/cjk", "/fonts/mono"},
		PackageCacheDir: "/offline/cache",
		Timeout:         10 * time.Second,
	})
	doc := &transfer.DocumentContent{
		DocumentID: "doc_fp",
		Locale:     "en",
		Title:      "Fonts",
		Body: map[string]any{
			"schema": "kdoc", "version": float64(1), "type": "document",
			"content": []any{
				map[string]any{"type": "paragraph", "id": "p1", "content": []any{map[string]any{"type": "text", "text": "Hello"}}},
			},
		},
	}
	res, err := ExportSingleDocumentPDF(context.Background(), doc, Options{}, nil, compiler)
	if err != nil {
		t.Fatalf("ExportSingleDocumentPDF failed: %v", err)
	}
	if len(res.PDF) == 0 || string(res.PDF[:5]) != "%PDF-" {
		t.Fatalf("unexpected PDF bytes: %q", string(res.PDF))
	}

	gotArgsBytes, err := os.ReadFile(argsFile)
	if err != nil {
		t.Fatalf("read args: %v", err)
	}
	gotArgs := string(gotArgsBytes)
	for _, want := range []string{"--font-path /fonts/primary", "--font-path /fonts/cjk", "--font-path /fonts/mono"} {
		if !strings.Contains(gotArgs, want) {
			t.Fatalf("expected %q in args: %s", want, gotArgs)
		}
	}
	if strings.Count(gotArgs, "--font-path /fonts/primary") != 1 {
		t.Fatalf("expected deduplicated FontDir/FontPaths in args: %s", gotArgs)
	}

	gotEnvBytes, err := os.ReadFile(envFile)
	if err != nil {
		t.Fatalf("read env: %v", err)
	}
	if !strings.Contains(string(gotEnvBytes), "TYPST_PACKAGE_CACHE_PATH=/offline/cache") {
		t.Fatalf("missing TYPST_PACKAGE_CACHE_PATH in env:\n%s", string(gotEnvBytes))
	}

	// Verify Windows backslash stderr path extraction.
	sess := &compileSession{
		docIndexByRel: map[string]int{"docs/001-intro.typ": 0},
	}
	hits := sess.extractFailingDocsFromStderr(`error: failed at C:\temp\sbx\docs\001-intro.typ:12:4`)
	if len(hits) != 1 || hits[0].docIdx != 0 || len(hits[0].lines) != 1 || hits[0].lines[0] != 12 {
		t.Fatalf("unexpected windows stderr hits: %+v", hits)
	}
}
