package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/mcp"
)

// P3-T079: `docfabric agent install` writes into the user's home, calls the
// user's agent clients and stores a token. These tests run every path against
// a temporary HOME, a recorded command runner and an in-process MCP endpoint,
// and assert on every case that the token never reaches argv or any output.

const (
	agentTestWriteToken = "tok-readwrite-0123456789abcdef"
	agentTestReadToken  = "tok-readonly-0123456789abcdef"
	agentTestServerVer  = "0.104.0"
)

type agentCall struct {
	Name string
	Args []string
}

type agentFixture struct {
	t          *testing.T
	home       string
	configPath string
	server     *httptest.Server

	mu        sync.Mutex
	auth      []string
	scopes    map[string]string // token -> read_only | read_write
	dropTools map[string]bool
	extra     []string
	sse       bool
	calls     []agentCall
	available map[string]bool
	addFails  map[string]bool

	// baseOverride points the install at a fixed address instead of the
	// live test server (used for the unreachable-deployment case).
	baseOverride string
}

func newAgentFixture(t *testing.T) *agentFixture {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("XDG_CONFIG_HOME", "")
	configPath := filepath.Join(home, "cfg", "config.json")
	t.Setenv("DOCFABRIC_CONFIG", configPath)
	t.Setenv("DOCFABRIC_TOKEN", "")
	t.Setenv("DOCFABRIC_BASE_URL", "")
	if err := os.MkdirAll(filepath.Dir(configPath), 0o755); err != nil {
		t.Fatalf("create config dir: %v", err)
	}
	f := &agentFixture{
		t:          t,
		home:       home,
		configPath: configPath,
		scopes:     map[string]string{agentTestWriteToken: "read_write", agentTestReadToken: "read_only"},
		dropTools:  map[string]bool{},
		available:  map[string]bool{},
		addFails:   map[string]bool{},
	}
	f.server = httptest.NewServer(http.HandlerFunc(f.serveMCP))
	t.Cleanup(f.server.Close)
	return f
}

func (f *agentFixture) serveMCP(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	var request struct {
		ID     any    `json:"id"`
		Method string `json:"method"`
	}
	_ = json.Unmarshal(body, &request)
	f.mu.Lock()
	auth := r.Header.Get("Authorization")
	f.auth = append(f.auth, auth)
	scope := f.scopes[strings.TrimPrefix(auth, "Bearer ")]
	f.mu.Unlock()
	w.Header().Set("Cache-Control", "no-store")
	if scope == "" {
		w.Header().Set("Content-Type", "application/problem+json")
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"title":"Unauthorized","status":401,"code":"UNAUTHORIZED"}`))
		return
	}
	var result map[string]any
	switch request.Method {
	case "initialize":
		result = map[string]any{
			"protocolVersion": agentMCPProtocol,
			"capabilities":    map[string]any{"tools": map[string]any{}},
			"serverInfo":      map[string]any{"name": "docfabric-admin-mcp", "version": agentTestServerVer},
		}
	case "tools/list":
		names := append([]string{}, mcp.AdminMCPReadToolNames...)
		if scope == "read_write" {
			names = append(names, mcp.AdminMCPWriteToolNames...)
		}
		f.mu.Lock()
		names = slices.DeleteFunc(names, func(name string) bool { return f.dropTools[name] })
		names = append(names, f.extra...)
		f.mu.Unlock()
		tools := make([]map[string]any, 0, len(names))
		for _, name := range names {
			tools = append(tools, map[string]any{"name": name, "description": "test", "inputSchema": map[string]any{"type": "object"}})
		}
		result = map[string]any{"tools": tools}
	default:
		w.WriteHeader(http.StatusAccepted)
		return
	}
	encoded, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": request.ID, "result": result})
	f.mu.Lock()
	sse := f.sse
	f.mu.Unlock()
	if sse {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = fmt.Fprintf(w, "event: message\ndata: %s\n\n", encoded)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(encoded)
}

func (f *agentFixture) installClients(dirs ...string) {
	f.t.Helper()
	for _, dir := range dirs {
		if err := os.MkdirAll(filepath.Join(f.home, filepath.FromSlash(dir)), 0o755); err != nil {
			f.t.Fatalf("create %s: %v", dir, err)
		}
	}
}

func (f *agentFixture) runner() agentRunner {
	return agentRunner{
		LookPath: func(name string) (string, error) {
			if f.available[name] {
				return "/usr/local/bin/" + name, nil
			}
			return "", exec.ErrNotFound
		},
		Run: func(_ context.Context, name string, args ...string) ([]byte, error) {
			f.mu.Lock()
			f.calls = append(f.calls, agentCall{Name: name, Args: append([]string{}, args...)})
			fails := f.addFails[name] && slices.Contains(args, "add")
			f.mu.Unlock()
			if fails {
				return []byte("Error: Failed to save"), errors.New("exit status 1")
			}
			return []byte(""), nil
		},
	}
}

func (f *agentFixture) run(args []string, stdin string) (code int, stdout, stderr string) {
	f.t.Helper()
	var out, errOut bytes.Buffer
	flags, rest, err := parseGlobalFlags(args)
	if err != nil {
		f.t.Fatalf("parse flags: %v", err)
	}
	app := &App{
		Flags:  flags,
		Stdin:  strings.NewReader(stdin),
		Stdout: &out,
		Stderr: &errOut,
		Out:    &Printer{JSON: flags.JSON, Quiet: flags.Quiet, Out: &out, Err: &errOut},
	}
	if err := app.loadConfig(); err != nil {
		return app.reportError(err), out.String(), errOut.String()
	}
	// runAgent takes the arguments after the top-level `agent` command.
	if len(rest) == 0 || rest[0] != "agent" {
		f.t.Fatalf("agent fixture expects an `agent` command, got %v", rest)
	}
	return app.runAgent(rest[1:], f.runner()), out.String(), errOut.String()
}

func (f *agentFixture) installArgs(extra ...string) []string {
	base := f.baseOverride
	if base == "" {
		base = f.server.URL
	}
	return append([]string{"--json", "agent", "install", "--base-url", base}, extra...)
}

func (f *agentFixture) recordedCalls() []agentCall {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]agentCall{}, f.calls...)
}

func (f *agentFixture) recordedAuth() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string{}, f.auth...)
}

func (f *agentFixture) path(parts ...string) string {
	return filepath.Join(append([]string{f.home}, parts...)...)
}

func (f *agentFixture) tokenPath() string {
	return filepath.Join(filepath.Dir(f.configPath), agentTokenFileName)
}

// assertNoToken fails if any secret shows up in the given text.
func (f *agentFixture) assertNoToken(text ...string) {
	f.t.Helper()
	for _, value := range text {
		if strings.Contains(value, agentTestWriteToken) || strings.Contains(value, agentTestReadToken) {
			f.t.Fatalf("output contains the API token: %q", value)
		}
	}
}

func (f *agentFixture) assertCallsHideToken() {
	f.t.Helper()
	for _, call := range f.recordedCalls() {
		f.assertNoToken(call.Name)
		f.assertNoToken(strings.Join(call.Args, " "))
	}
}

func decodeInstallReport(t *testing.T, stdout string) agentInstallReport {
	t.Helper()
	var report agentInstallReport
	if err := json.Unmarshal([]byte(stdout), &report); err != nil {
		t.Fatalf("stdout is not one JSON install report: %v\n%s", err, stdout)
	}
	return report
}

func assertEmbeddedSkillAt(t *testing.T, dir string) {
	t.Helper()
	files, err := agentSkillFileList()
	if err != nil {
		t.Fatalf("list embedded skill: %v", err)
	}
	for _, name := range files {
		want, _ := readAgentSkillFile(name)
		got, err := os.ReadFile(filepath.Join(dir, filepath.FromSlash(name)))
		if err != nil {
			t.Fatalf("installed skill is missing %s: %v", name, err)
		}
		if !bytes.Equal(got, want) {
			t.Fatalf("installed %s differs from the embedded copy", name)
		}
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("read %s: %v", dir, err)
	}
	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		names = append(names, entry.Name())
	}
	slices.Sort(names)
	expected := []string{"SKILL.md", "agents", "references"}
	if !slices.Equal(names, expected) {
		t.Fatalf("skill root has %v, want %v", names, expected)
	}
}

func requireTokenFileMode(t *testing.T, path string) {
	t.Helper()
	if runtime.GOOS == "windows" {
		return // permissions come from the user profile ACL
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatalf("stat token file: %v", err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("token file mode = %o, want 600", info.Mode().Perm())
	}
}

// AS-03, AS-06, AS-07, AS-09: the full happy path.
func TestAgentInstallWritesSkillLinksConfigAndRegisters(t *testing.T) {
	f := newAgentFixture(t)
	f.installClients(".claude", ".zcode", ".codex")
	f.available["claude"] = true
	f.available["codex"] = true
	code, stdout, stderr := f.run(f.installArgs("--token-stdin"), agentTestWriteToken+"\n")
	if code != exitOK {
		t.Fatalf("exit = %d, want 0\nstdout:\n%s\nstderr:\n%s", code, stdout, stderr)
	}
	f.assertNoToken(stdout, stderr)
	f.assertCallsHideToken()

	skillDir := f.path(".agents", "skills", agentSkillName)
	assertEmbeddedSkillAt(t, skillDir)

	if runtime.GOOS != "windows" {
		link := f.path(".claude", "skills", agentSkillName)
		target, err := os.Readlink(link)
		if err != nil {
			t.Fatalf("claude skill link: %v", err)
		}
		if filepath.IsAbs(target) || !strings.HasPrefix(target, "..") {
			t.Fatalf("claude skill link = %q, want a relative path", target)
		}
		resolved, err := filepath.EvalSymlinks(link)
		if err != nil || !samePath(resolved, skillDir) {
			t.Fatalf("claude skill link resolves to %q (%v), want %s", resolved, err, skillDir)
		}
	}
	if _, err := os.Lstat(f.path(".zcode", "skills", agentSkillName)); err != nil {
		t.Fatalf("zcode skill link missing: %v", err)
	}
	// Codex reads ~/.agents/skills natively: no link, and no invented directory.
	if _, err := os.Lstat(f.path(".codex", "skills")); !os.IsNotExist(err) {
		t.Fatalf("codex skills directory should not be created, stat err = %v", err)
	}
	if _, err := os.Lstat(f.path(".cursor")); !os.IsNotExist(err) {
		t.Fatalf("cursor is not installed and must not be created, stat err = %v", err)
	}

	report := decodeInstallReport(t, stdout)
	if !report.OK || !report.TokenSaved || report.SkillFiles != len(wantSkillFiles) {
		t.Fatalf("report = %+v", report)
	}
	if !reflect.DeepEqual(report.Registered, []string{"claude-code", "codex"}) || len(report.RegistrationErrors) != 0 {
		t.Fatalf("registered = %v, errors = %v", report.Registered, report.RegistrationErrors)
	}
	if report.Verify == nil || !report.Verify.OK || report.Verify.ToolCount != 25 || report.Verify.Scope != "read_write" || report.Verify.ServerVersion != agentTestServerVer {
		t.Fatalf("verify = %+v", report.Verify)
	}
	if len(report.Verify.MissingTools) != 0 || len(report.Verify.UnknownTools) != 0 {
		t.Fatalf("verify drift = missing %v unknown %v", report.Verify.MissingTools, report.Verify.UnknownTools)
	}

	calls := f.recordedCalls()
	want := []agentCall{
		{Name: "claude", Args: []string{"mcp", "remove", "docfabric"}},
		{Name: "claude", Args: []string{"mcp", "add", "--scope", "user", "docfabric", "--", agentExecutable(), "mcp", "--endpoint", f.server.URL + "/mcp/v1"}},
		{Name: "codex", Args: []string{"mcp", "remove", "docfabric"}},
		{Name: "codex", Args: []string{"mcp", "add", "docfabric", "--", agentExecutable(), "mcp", "--endpoint", f.server.URL + "/mcp/v1"}},
	}
	if !reflect.DeepEqual(calls, want) {
		t.Fatalf("client commands = %+v\nwant %+v", calls, want)
	}

	var config map[string]any
	configData, _ := os.ReadFile(f.configPath)
	if err := json.Unmarshal(configData, &config); err != nil {
		t.Fatalf("config.json: %v", err)
	}
	if config["baseUrl"] != f.server.URL+"/api/v1" || config["tokenFile"] != "token" {
		t.Fatalf("config.json = %s", configData)
	}
	tokenData, err := os.ReadFile(f.tokenPath())
	if err != nil || strings.TrimSpace(string(tokenData)) != agentTestWriteToken {
		t.Fatalf("token file = %q (%v)", tokenData, err)
	}
	requireTokenFileMode(t, f.tokenPath())
	if auth := f.recordedAuth(); len(auth) != 2 || slices.Contains(auth, "") {
		t.Fatalf("probe Authorization headers = %v", auth)
	}

	var manifest agentManifest
	manifestData, _ := os.ReadFile(filepath.Join(filepath.Dir(f.configPath), agentManifestName))
	if err := json.Unmarshal(manifestData, &manifest); err != nil {
		t.Fatalf("manifest: %v", err)
	}
	f.assertNoToken(string(manifestData))
	if manifest.SkillsDir != skillDir || !reflect.DeepEqual(manifest.Registered, []string{"claude-code", "codex"}) {
		t.Fatalf("manifest = %+v", manifest)
	}
}

// AS-04: symlinks unavailable (Windows without developer mode) falls back to a copy.
func TestAgentInstallCopiesSkillWhenSymlinkUnavailable(t *testing.T) {
	f := newAgentFixture(t)
	f.installClients(".claude")
	original := agentSymlink
	agentSymlink = func(string, string) error { return errors.New("A required privilege is not held by the client") }
	t.Cleanup(func() { agentSymlink = original })

	code, stdout, stderr := f.run(f.installArgs("--token-stdin", "--no-register", "--no-verify"), agentTestWriteToken+"\n")
	if code != exitOK {
		t.Fatalf("exit = %d, stderr:\n%s", code, stderr)
	}
	link := f.path(".claude", "skills", agentSkillName)
	info, err := os.Lstat(link)
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		t.Fatalf("expected a real directory copy at %s, got %+v (%v)", link, info, err)
	}
	assertEmbeddedSkillAt(t, link)
	report := decodeInstallReport(t, stdout)
	if len(report.Links) != 1 || report.Links[0].Mode != "copy" || report.Links[0].Client != "claude-code" {
		t.Fatalf("links = %+v", report.Links)
	}
}

// AS-05: a same-named directory that is not DocFabric's skill is never overwritten.
func TestAgentInstallRefusesForeignSkillAndKeepsIt(t *testing.T) {
	f := newAgentFixture(t)
	f.installClients(".claude")
	f.available["claude"] = true
	foreign := []byte("---\nname: docfabric\ndescription: customer written\n---\n# mine\n")
	skillDir := f.path(".agents", "skills", agentSkillName)
	if err := os.MkdirAll(skillDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(skillDir, "SKILL.md"), foreign, 0o644); err != nil {
		t.Fatal(err)
	}

	code, stdout, stderr := f.run(f.installArgs("--token-stdin"), agentTestWriteToken+"\n")
	if code != exitConflict {
		t.Fatalf("exit = %d, want %d\nstderr:\n%s", code, exitConflict, stderr)
	}
	f.assertNoToken(stdout, stderr)
	got, _ := os.ReadFile(filepath.Join(skillDir, "SKILL.md"))
	if !bytes.Equal(got, foreign) {
		t.Fatalf("foreign skill was modified:\n%s", got)
	}
	if len(f.recordedCalls()) != 0 {
		t.Fatalf("no client command may run when the skill is refused: %+v", f.recordedCalls())
	}
	if _, err := os.Stat(f.tokenPath()); !os.IsNotExist(err) {
		t.Fatalf("token file must not be written when the install is refused (err = %v)", err)
	}
	if _, err := os.Stat(f.configPath); !os.IsNotExist(err) {
		t.Fatalf("config must not be written when the install is refused (err = %v)", err)
	}
}

// AS-05: a foreign skill in one client's directory is skipped with a warning;
// the other clients and the registration still proceed.
func TestAgentInstallSkipsForeignClientSkillButContinues(t *testing.T) {
	f := newAgentFixture(t)
	f.installClients(".claude", ".zcode")
	f.available["claude"] = true
	foreignLink := f.path(".claude", "skills", agentSkillName)
	if err := os.MkdirAll(foreignLink, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(foreignLink, "SKILL.md"), []byte("---\nname: docfabric\ndescription: mine\n---\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	code, stdout, stderr := f.run(f.installArgs("--token-stdin"), agentTestWriteToken+"\n")
	if code != exitOK {
		t.Fatalf("exit = %d, stderr:\n%s", code, stderr)
	}
	if !strings.Contains(stderr, "skill link for Claude Code skipped") {
		t.Fatalf("expected a skip warning, stderr:\n%s", stderr)
	}
	if data, _ := os.ReadFile(filepath.Join(foreignLink, "SKILL.md")); !strings.Contains(string(data), "description: mine") {
		t.Fatalf("foreign client skill was modified: %s", data)
	}
	report := decodeInstallReport(t, stdout)
	if !slices.Contains(report.Links, agentLink{Client: "zcode", Path: f.path(".zcode", "skills", agentSkillName), Mode: "symlink"}) && runtime.GOOS != "windows" {
		t.Fatalf("zcode link missing: %+v", report.Links)
	}
	for _, link := range report.Links {
		if link.Client == "claude-code" {
			t.Fatalf("claude-code must not be recorded as linked: %+v", report.Links)
		}
	}
	if !slices.Contains(report.Registered, "claude-code") {
		t.Fatalf("claude-code should still be registered: %+v", report.Registered)
	}
}

// AS-05: reinstalling over DocFabric's own older skill replaces it completely.
func TestAgentInstallReplacesOwnStaleSkill(t *testing.T) {
	f := newAgentFixture(t)
	skillDir := f.path(".agents", "skills", agentSkillName)
	if err := os.MkdirAll(skillDir, 0o755); err != nil {
		t.Fatal(err)
	}
	stale, _ := readAgentSkillFile("SKILL.md")
	if err := os.WriteFile(filepath.Join(skillDir, "SKILL.md"), stale, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(skillDir, "removed-in-v2.md"), []byte("stale"), 0o644); err != nil {
		t.Fatal(err)
	}
	code, _, stderr := f.run(f.installArgs("--token-stdin", "--no-register", "--no-verify"), agentTestWriteToken+"\n")
	if code != exitOK {
		t.Fatalf("exit = %d, stderr:\n%s", code, stderr)
	}
	assertEmbeddedSkillAt(t, skillDir)
	if _, err := os.Stat(filepath.Join(skillDir, "removed-in-v2.md")); !os.IsNotExist(err) {
		t.Fatalf("stale file survived reinstall (err = %v)", err)
	}
}

// AS-06: config.json keeps the customer's own fields; tokens arrive by file,
// environment or an existing config tokenFile without leaking.
func TestAgentInstallConfigAndTokenSources(t *testing.T) {
	t.Run("keeps existing fields", func(t *testing.T) {
		f := newAgentFixture(t)
		existing := `{"baseUrl":"https://old.example.com","projectId":"prj_1","locale":"zh-CN"}`
		if err := os.WriteFile(f.configPath, []byte(existing), 0o644); err != nil {
			t.Fatal(err)
		}
		code, _, stderr := f.run(f.installArgs("--token-stdin", "--no-register", "--no-verify"), agentTestWriteToken+"\n")
		if code != exitOK {
			t.Fatalf("exit = %d, stderr:\n%s", code, stderr)
		}
		var config map[string]any
		data, _ := os.ReadFile(f.configPath)
		if err := json.Unmarshal(data, &config); err != nil {
			t.Fatalf("config: %v\n%s", err, data)
		}
		if config["projectId"] != "prj_1" || config["locale"] != "zh-CN" {
			t.Fatalf("existing fields lost: %s", data)
		}
		if config["baseUrl"] != f.server.URL+"/api/v1" || config["tokenFile"] != "token" {
			t.Fatalf("baseUrl/tokenFile not set: %s", data)
		}
	})
	t.Run("environment token is persisted for the bridge", func(t *testing.T) {
		f := newAgentFixture(t)
		t.Setenv("DOCFABRIC_TOKEN", agentTestWriteToken)
		code, stdout, stderr := f.run(f.installArgs("--no-register", "--no-verify"), "")
		if code != exitOK {
			t.Fatalf("exit = %d, stderr:\n%s", code, stderr)
		}
		f.assertNoToken(stdout, stderr)
		data, err := os.ReadFile(f.tokenPath())
		if err != nil || strings.TrimSpace(string(data)) != agentTestWriteToken {
			t.Fatalf("token file = %q (%v), want the environment token persisted", data, err)
		}
		requireTokenFileMode(t, f.tokenPath())
	})
	t.Run("existing config tokenFile is reused", func(t *testing.T) {
		f := newAgentFixture(t)
		existing := filepath.Join(filepath.Dir(f.configPath), "existing-token.txt")
		if err := os.WriteFile(existing, []byte(agentTestReadToken+"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(f.configPath, []byte(`{"tokenFile":"existing-token.txt"}`), 0o644); err != nil {
			t.Fatal(err)
		}
		code, stdout, stderr := f.run(f.installArgs("--no-register"), "")
		if code != exitOK {
			t.Fatalf("exit = %d, stderr:\n%s", code, stderr)
		}
		var config map[string]any
		data, _ := os.ReadFile(f.configPath)
		_ = json.Unmarshal(data, &config)
		if config["tokenFile"] != existing {
			t.Fatalf("tokenFile = %v, want the existing file %s", config["tokenFile"], existing)
		}
		if _, err := os.Stat(f.tokenPath()); !os.IsNotExist(err) {
			t.Fatalf("default token file must not be created when an existing tokenFile is reused (err = %v)", err)
		}
		report := decodeInstallReport(t, stdout)
		if report.TokenSaved || report.Verify == nil || report.Verify.Scope != "read_only" || report.Verify.ToolCount != 14 {
			t.Fatalf("report = %+v verify = %+v", report, report.Verify)
		}
	})
	t.Run("--token-file points config at that file", func(t *testing.T) {
		f := newAgentFixture(t)
		shared := filepath.Join(t.TempDir(), "shared-token")
		if err := os.WriteFile(shared, []byte(agentTestWriteToken), 0o600); err != nil {
			t.Fatal(err)
		}
		code, _, stderr := f.run(f.installArgs("--token-file", shared, "--no-register", "--no-verify"), "")
		if code != exitOK {
			t.Fatalf("exit = %d, stderr:\n%s", code, stderr)
		}
		var config map[string]any
		data, _ := os.ReadFile(f.configPath)
		_ = json.Unmarshal(data, &config)
		if config["tokenFile"] != shared {
			t.Fatalf("tokenFile = %v, want %s", config["tokenFile"], shared)
		}
		if _, err := os.Stat(f.tokenPath()); !os.IsNotExist(err) {
			t.Fatalf("default token file must not be created for --token-file (err = %v)", err)
		}
	})
}

// AS-07: reinstalling is idempotent (remove then add every time) and
// --no-register never invokes a client.
func TestAgentInstallRegistrationIsIdempotentAndOptional(t *testing.T) {
	f := newAgentFixture(t)
	f.installClients(".claude")
	f.available["claude"] = true
	for round := 0; round < 2; round++ {
		code, stdout, stderr := f.run(f.installArgs("--token-stdin"), agentTestWriteToken+"\n")
		if code != exitOK {
			t.Fatalf("round %d exit = %d, stderr:\n%s", round, code, stderr)
		}
		if report := decodeInstallReport(t, stdout); !reflect.DeepEqual(report.Registered, []string{"claude-code"}) {
			t.Fatalf("round %d registered = %v", round, report.Registered)
		}
	}
	calls := f.recordedCalls()
	if len(calls) != 4 {
		t.Fatalf("expected remove+add twice, got %+v", calls)
	}
	for i := 0; i < len(calls); i += 2 {
		if !slices.Contains(calls[i].Args, "remove") || !slices.Contains(calls[i+1].Args, "add") {
			t.Fatalf("each round must remove then add: %+v", calls)
		}
	}

	f.calls = nil
	code, stdout, stderr := f.run(f.installArgs("--token-stdin", "--no-register"), agentTestWriteToken+"\n")
	if code != exitOK {
		t.Fatalf("--no-register exit = %d, stderr:\n%s", code, stderr)
	}
	if len(f.recordedCalls()) != 0 {
		t.Fatalf("--no-register must not run client commands: %+v", f.recordedCalls())
	}
	report := decodeInstallReport(t, stdout)
	if len(report.Registered) != 0 || report.Snippet == nil || !slices.Contains(report.SnippetClients, "claude-code") {
		t.Fatalf("--no-register report = %+v", report)
	}
}

// AS-07: a failing client does not block the others, --client narrows the
// work, and naming a client whose CLI is missing is an error.
func TestAgentInstallRegistrationFailuresAndClientSelection(t *testing.T) {
	f := newAgentFixture(t)
	f.installClients(".claude", ".codex")
	f.available["claude"] = true
	f.available["codex"] = true
	f.addFails["claude"] = true
	code, stdout, stderr := f.run(f.installArgs("--token-stdin"), agentTestWriteToken+"\n")
	if code != exitRuntime {
		t.Fatalf("exit = %d, want 1\nstderr:\n%s", code, stderr)
	}
	report := decodeInstallReport(t, stdout)
	if report.OK || !reflect.DeepEqual(report.Registered, []string{"codex"}) || !strings.Contains(report.RegistrationErrors["claude-code"], "mcp add failed") {
		t.Fatalf("report = %+v", report)
	}
	f.assertNoToken(stdout, stderr)

	f.calls = nil
	f.available["codex"] = true
	code, stdout, _ = f.run(f.installArgs("--token-stdin", "--client", "claude-code", "--no-verify"), agentTestWriteToken+"\n")
	if code != exitRuntime {
		t.Fatalf("--client exit = %d, want 1", code)
	}
	for _, call := range f.recordedCalls() {
		if call.Name != "claude" {
			t.Fatalf("--client claude-code must not touch %s: %+v", call.Name, call)
		}
	}
	if report := decodeInstallReport(t, stdout); len(report.Links) != 1 || report.Links[0].Client != "claude-code" {
		t.Fatalf("--client must also narrow skill links: %+v", report.Links)
	}

	if code, _, stderr := f.run(f.installArgs("--token-stdin", "--client", "bogus"), agentTestWriteToken+"\n"); code != exitUsage {
		t.Fatalf("unknown --client exit = %d, want 2\nstderr:\n%s", code, stderr)
	}
	f.calls = nil
	code, _, _ = f.run(f.installArgs("--token-stdin", "--client", "gemini-cli", "--no-verify"), agentTestWriteToken+"\n")
	if code != exitRuntime {
		t.Fatalf("missing CLI exit = %d, want 1", code)
	}
	if len(f.recordedCalls()) != 0 {
		t.Fatalf("a client without its CLI on PATH must not be invoked: %+v", f.recordedCalls())
	}
}

// AS-08: clients without an `mcp add` command get a paste-in snippet; nothing
// is written into their configuration and absent clients are never touched.
func TestAgentInstallEmitsSnippetWithoutTouchingClientConfig(t *testing.T) {
	f := newAgentFixture(t)
	f.installClients(".cursor", ".config/opencode")
	code, stdout, stderr := f.run(f.installArgs("--token-stdin"), agentTestWriteToken+"\n")
	if code != exitOK {
		t.Fatalf("exit = %d, stderr:\n%s", code, stderr)
	}
	f.assertNoToken(stdout, stderr)
	if len(f.recordedCalls()) != 0 {
		t.Fatalf("no client command expected: %+v", f.recordedCalls())
	}
	report := decodeInstallReport(t, stdout)
	if !slices.Equal(report.SnippetClients, []string{"cursor", "opencode"}) {
		t.Fatalf("snippetClients = %v", report.SnippetClients)
	}
	entry := report.Snippet["mcpServers"].(map[string]any)["docfabric"].(map[string]any)
	if entry["command"] != agentExecutable() || !filepath.IsAbs(entry["command"].(string)) {
		t.Fatalf("snippet command = %v, want the absolute CLI path", entry["command"])
	}
	if !reflect.DeepEqual(entry["args"], []any{"mcp", "--endpoint", f.server.URL + "/mcp/v1"}) {
		t.Fatalf("snippet args = %v", entry["args"])
	}
	encoded, _ := json.Marshal(report.Snippet)
	f.assertNoToken(string(encoded))
	for _, unexpected := range []string{".cursor/mcp.json", ".config/opencode/opencode.json"} {
		if _, err := os.Stat(f.path(unexpected)); !os.IsNotExist(err) {
			t.Fatalf("client config %s must not be written (err = %v)", unexpected, err)
		}
	}
	if _, err := os.Lstat(f.path(".claude")); !os.IsNotExist(err) {
		t.Fatalf("an absent client must not be created (err = %v)", err)
	}

	// Human output carries the same snippet after the summary.
	code, humanOut, _ := f.run([]string{"agent", "install", "--base-url", f.server.URL, "--token-stdin"}, agentTestWriteToken+"\n")
	if code != exitOK || !strings.Contains(humanOut, "paste this into the MCP configuration of cursor, opencode") {
		t.Fatalf("human output should list the snippet clients, exit = %d:\n%s", code, humanOut)
	}
	f.assertNoToken(humanOut)
}

// AS-09: the probe maps failures onto the stable exit codes and reports drift.
func TestAgentInstallVerifyOutcomes(t *testing.T) {
	cases := []struct {
		name       string
		token      string
		mutate     func(f *agentFixture)
		wantExit   int
		wantStatus int
		check      func(t *testing.T, r *agentVerifyResult, stderr string)
	}{
		{name: "rejected token", token: "tok-rejected", wantExit: exitAuth, wantStatus: 401,
			check: func(t *testing.T, r *agentVerifyResult, stderr string) {
				if r.OK || !strings.Contains(r.Error, "HTTP 401") {
					t.Fatalf("verify = %+v", r)
				}
			}},
		{name: "unreachable deployment", token: agentTestWriteToken, wantExit: exitRuntime,
			mutate: func(f *agentFixture) { f.baseOverride = f.server.URL; f.server.Close() },
			check: func(t *testing.T, r *agentVerifyResult, _ string) {
				if r.OK || r.HTTPStatus != 0 || !strings.Contains(r.Error, "connect") && !strings.Contains(r.Error, "EOF") {
					t.Fatalf("verify = %+v", r)
				}
			}},
		{name: "no MCP endpoint at that address", token: agentTestWriteToken, wantExit: exitRuntime, wantStatus: 404,
			mutate: func(f *agentFixture) { f.server.Close(); f.server = httptest.NewServer(http.NotFoundHandler()) },
			check: func(t *testing.T, r *agentVerifyResult, _ string) {
				if r.OK || !strings.Contains(r.Error, "no MCP endpoint") {
					t.Fatalf("verify = %+v", r)
				}
			}},
		{name: "older server missing a tool", token: agentTestReadToken, wantExit: exitOK,
			mutate: func(f *agentFixture) { f.dropTools["get_asset"] = true },
			check: func(t *testing.T, r *agentVerifyResult, stderr string) {
				if !r.OK || !reflect.DeepEqual(r.MissingTools, []string{"get_asset"}) || !strings.Contains(stderr, "missing tools") {
					t.Fatalf("verify = %+v stderr:\n%s", r, stderr)
				}
			}},
		{name: "newer server with unknown tool", token: agentTestReadToken, wantExit: exitOK,
			mutate: func(f *agentFixture) { f.extra = []string{"list_widgets"} },
			check: func(t *testing.T, r *agentVerifyResult, stderr string) {
				if !r.OK || !reflect.DeepEqual(r.UnknownTools, []string{"list_widgets"}) || !strings.Contains(stderr, "upgrade docfabric") {
					t.Fatalf("verify = %+v stderr:\n%s", r, stderr)
				}
			}},
		{name: "SSE transport", token: agentTestWriteToken, wantExit: exitOK,
			mutate: func(f *agentFixture) { f.sse = true },
			check: func(t *testing.T, r *agentVerifyResult, _ string) {
				if !r.OK || r.ToolCount != 25 || r.ServerVersion != agentTestServerVer {
					t.Fatalf("verify = %+v", r)
				}
			}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f := newAgentFixture(t)
			if tc.mutate != nil {
				tc.mutate(f)
			}
			code, stdout, stderr := f.run(f.installArgs("--token-stdin"), tc.token+"\n")
			if code != tc.wantExit {
				t.Fatalf("exit = %d, want %d\nstdout:\n%s\nstderr:\n%s", code, tc.wantExit, stdout, stderr)
			}
			f.assertNoToken(stdout, stderr)
			report := decodeInstallReport(t, stdout)
			if report.Verify == nil || report.Verify.HTTPStatus != tc.wantStatus {
				t.Fatalf("verify = %+v, want HTTP status %d", report.Verify, tc.wantStatus)
			}
			if tc.wantExit != exitOK && report.OK {
				t.Fatalf("report must not be ok when the probe fails: %+v", report)
			}
			tc.check(t, report.Verify, stderr)
		})
	}

	t.Run("--no-verify skips the probe", func(t *testing.T) {
		f := newAgentFixture(t)
		code, stdout, _ := f.run(f.installArgs("--token-stdin", "--no-register", "--no-verify"), agentTestWriteToken+"\n")
		if code != exitOK {
			t.Fatalf("exit = %d", code)
		}
		if report := decodeInstallReport(t, stdout); report.Verify != nil || len(f.recordedAuth()) != 0 {
			t.Fatalf("probe must not run: %+v", report)
		}
	})
}

func TestAgentInstallRequiresBaseURLAndToken(t *testing.T) {
	f := newAgentFixture(t)
	if code, _, stderr := f.run([]string{"agent", "install", "--token-stdin"}, agentTestWriteToken+"\n"); code != exitUsage || !strings.Contains(stderr, "base URL is required") {
		t.Fatalf("missing base URL: exit = %d, stderr:\n%s", code, stderr)
	}
	f.assertNoToken()
	if code, _, stderr := f.run([]string{"agent", "install", "--base-url", f.server.URL, "--token-stdin"}, "\n"); code != exitUsage || !strings.Contains(stderr, "no token") {
		t.Fatalf("empty token: exit = %d, stderr:\n%s", code, stderr)
	}
	if code, _, stderr := f.run([]string{"agent", "install", "--base-url", f.server.URL}, ""); code != exitUsage || !strings.Contains(stderr, "API token is required") {
		t.Fatalf("no token source: exit = %d, stderr:\n%s", code, stderr)
	}
	if code, _, stderr := f.run(f.installArgs("--token-stdin"), agentTestWriteToken+"\n"); code != exitOK {
		t.Fatalf("env token should be accepted, exit = %d, stderr:\n%s", code, stderr)
	}
}

func TestAgentUsageAndEndpointDerivation(t *testing.T) {
	f := newAgentFixture(t)
	if code, _, stderr := f.run([]string{"agent"}, ""); code != exitUsage || !strings.Contains(stderr, "install|doctor|uninstall") {
		t.Fatalf("bare agent: exit = %d, stderr:\n%s", code, stderr)
	}
	if code, stdout, _ := f.run([]string{"agent", "help"}, ""); code != exitOK || !strings.Contains(stdout, "docfabric agent install") {
		t.Fatalf("agent help: exit = %d", code)
	}
	if code, stdout, _ := f.run([]string{"agent", "install", "--help"}, ""); code != exitOK || !strings.Contains(stdout, "--token-stdin") {
		t.Fatalf("install --help: exit = %d", code)
	}
	if code, _, stderr := f.run([]string{"agent", "explode"}, ""); code != exitUsage {
		t.Fatalf("unknown subcommand: exit = %d, stderr:\n%s", code, stderr)
	}
	if result := runWithInput(t, "", "help"); result.code != exitOK || !strings.Contains(result.stdout, "agent ") {
		t.Fatalf("global help must list the agent command, exit = %d", result.code)
	}
	for input, want := range map[string]string{
		"https://docs.example.com/api/v1":     "https://docs.example.com/mcp/v1",
		"https://docs.example.com":            "https://docs.example.com/mcp/v1",
		"http://127.0.0.1:8080/api/v1":        "http://127.0.0.1:8080/mcp/v1",
		"https://x.example.com/prefix/api/v1": "https://x.example.com/prefix/mcp/v1",
	} {
		base := input
		if !strings.HasSuffix(base, "/api/v1") {
			base += "/api/v1"
		}
		got, err := deriveMCPEndpoint(base)
		if err != nil || got != want {
			t.Fatalf("deriveMCPEndpoint(%s) = %q, %v; want %q", base, got, err, want)
		}
	}
}

// AS-10: uninstall removes exactly what the manifest records and leaves
// anything DocFabric did not write.
func TestAgentUninstallRemovesRecordedInstall(t *testing.T) {
	f := newAgentFixture(t)
	f.installClients(".claude", ".zcode")
	f.available["claude"] = true
	if code, _, stderr := f.run(f.installArgs("--token-stdin", "--no-verify"), agentTestWriteToken+"\n"); code != exitOK {
		t.Fatalf("install exit = %d, stderr:\n%s", code, stderr)
	}
	f.calls = nil
	code, stdout, stderr := f.run([]string{"--json", "agent", "uninstall", "--purge"}, "")
	if code != exitOK {
		t.Fatalf("uninstall exit = %d, stderr:\n%s", code, stderr)
	}
	f.assertNoToken(stdout, stderr)
	var report agentUninstallReport
	if err := json.Unmarshal([]byte(stdout), &report); err != nil || !report.OK {
		t.Fatalf("uninstall report: %v\n%s", err, stdout)
	}
	for _, gone := range []string{
		f.path(".agents", "skills", agentSkillName),
		f.path(".claude", "skills", agentSkillName),
		f.path(".zcode", "skills", agentSkillName),
		f.tokenPath(),
		filepath.Join(filepath.Dir(f.configPath), agentManifestName),
	} {
		if _, err := os.Lstat(gone); !os.IsNotExist(err) {
			t.Fatalf("%s should be removed (err = %v)", gone, err)
		}
	}
	if _, err := os.Stat(f.path(".claude")); err != nil {
		t.Fatalf("the client's own directory must survive: %v", err)
	}
	calls := f.recordedCalls()
	if len(calls) != 1 || calls[0].Name != "claude" || !reflect.DeepEqual(calls[0].Args, []string{"mcp", "remove", "docfabric"}) {
		t.Fatalf("uninstall commands = %+v", calls)
	}
	data, _ := os.ReadFile(f.configPath)
	var config map[string]any
	_ = json.Unmarshal(data, &config)
	if _, has := config["baseUrl"]; has {
		t.Fatalf("baseUrl should be purged: %s", data)
	}
	if _, has := config["tokenFile"]; has {
		t.Fatalf("tokenFile should be purged: %s", data)
	}
}

func TestAgentUninstallKeepsForeignContentAndForeignTokenFile(t *testing.T) {
	f := newAgentFixture(t)
	f.installClients(".claude")
	if code, _, stderr := f.run(f.installArgs("--token-stdin", "--no-register", "--no-verify"), agentTestWriteToken+"\n"); code != exitOK {
		t.Fatalf("install exit = %d, stderr:\n%s", code, stderr)
	}
	// Replace the claude link with a foreign skill directory.
	if err := os.RemoveAll(f.path(".claude", "skills", agentSkillName)); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(f.path(".claude", "skills", agentSkillName), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(f.path(".claude", "skills", agentSkillName, "SKILL.md"), []byte("---\nname: docfabric\ndescription: mine\n---\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	shared := filepath.Join(filepath.Dir(f.configPath), "shared-token")
	if err := os.WriteFile(shared, []byte(agentTestWriteToken), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(f.configPath, []byte(fmt.Sprintf(`{"baseUrl":%q,"tokenFile":"shared-token"}`, f.server.URL+"/api/v1")), 0o644); err != nil {
		t.Fatal(err)
	}

	code, stdout, stderr := f.run([]string{"--json", "agent", "uninstall", "--purge"}, "")
	if code != exitOK {
		t.Fatalf("uninstall exit = %d, stderr:\n%s", code, stderr)
	}
	var report agentUninstallReport
	if err := json.Unmarshal([]byte(stdout), &report); err != nil {
		t.Fatalf("uninstall report: %v\n%s", err, stdout)
	}
	if data, _ := os.ReadFile(f.path(".claude", "skills", agentSkillName, "SKILL.md")); !strings.Contains(string(data), "description: mine") {
		t.Fatalf("foreign client skill was removed")
	}
	if _, err := os.Stat(shared); err != nil {
		t.Fatalf("a token file DocFabric did not write must survive --purge: %v", err)
	}
	if len(report.Skipped) < 2 {
		t.Fatalf("expected the foreign skill and token file to be reported as kept: %+v", report)
	}
}

func TestAgentUninstallWithoutManifestSweepsDefaults(t *testing.T) {
	f := newAgentFixture(t)
	f.installClients(".claude", ".cursor")
	if code, _, stderr := f.run(f.installArgs("--token-stdin", "--no-register", "--no-verify"), agentTestWriteToken+"\n"); code != exitOK {
		t.Fatalf("install exit = %d, stderr:\n%s", code, stderr)
	}
	if err := os.Remove(filepath.Join(filepath.Dir(f.configPath), agentManifestName)); err != nil {
		t.Fatal(err)
	}
	code, _, stderr := f.run([]string{"agent", "uninstall"}, "")
	if code != exitOK {
		t.Fatalf("uninstall exit = %d, stderr:\n%s", code, stderr)
	}
	for _, gone := range []string{f.path(".agents", "skills", agentSkillName), f.path(".claude", "skills", agentSkillName), f.path(".cursor", "skills", agentSkillName)} {
		if _, err := os.Lstat(gone); !os.IsNotExist(err) {
			t.Fatalf("%s should be swept (err = %v)", gone, err)
		}
	}
	// Without --purge the token stays for a later reinstall.
	if _, err := os.Stat(f.tokenPath()); err != nil {
		t.Fatalf("token must survive uninstall without --purge: %v", err)
	}
}

// `doctor` re-reads the manifest and proves the install is still whole.
func TestAgentDoctorReportsInstallState(t *testing.T) {
	f := newAgentFixture(t)
	f.installClients(".claude")
	f.available["claude"] = true
	if code, stdout, _ := f.run([]string{"--json", "agent", "doctor"}, ""); code != exitRuntime {
		t.Fatalf("doctor before install exit = %d, want 1", code)
	} else {
		var report agentDoctorReport
		if err := json.Unmarshal([]byte(stdout), &report); err != nil || report.Installed || !strings.Contains(report.Problems[0], "not installed") {
			t.Fatalf("doctor report = %v\n%s", err, stdout)
		}
	}
	if code, _, stderr := f.run(f.installArgs("--token-stdin"), agentTestWriteToken+"\n"); code != exitOK {
		t.Fatalf("install exit = %d, stderr:\n%s", code, stderr)
	}

	code, stdout, stderr := f.run([]string{"--json", "agent", "doctor"}, "")
	if code != exitOK {
		t.Fatalf("doctor exit = %d, stderr:\n%s", code, stderr)
	}
	f.assertNoToken(stdout, stderr)
	var report agentDoctorReport
	if err := json.Unmarshal([]byte(stdout), &report); err != nil {
		t.Fatalf("doctor report: %v\n%s", err, stdout)
	}
	if !report.OK || !report.Installed || len(report.SkillProblems) != 0 || len(report.Problems) != 0 || len(report.Links) != 1 || !report.Links[0].OK {
		t.Fatalf("doctor report = %+v", report)
	}
	if report.Verify == nil || !report.Verify.OK || report.Verify.Scope != "read_write" {
		t.Fatalf("doctor verify = %+v", report.Verify)
	}

	skillFile := f.path(".agents", "skills", agentSkillName, "SKILL.md")
	if err := os.WriteFile(skillFile, []byte("# tampered\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	code, stdout, stderr = f.run([]string{"agent", "doctor"}, "")
	if code != exitRuntime || !strings.Contains(stderr, "differs from the skill bundled in this CLI") {
		t.Fatalf("tampered skill: exit = %d, stderr:\n%s", code, stderr)
	}
	f.assertNoToken(stdout, stderr)

	// A token the deployment no longer accepts maps to the auth exit code.
	f.scopes = map[string]string{}
	code, _, _ = f.run([]string{"--json", "agent", "doctor"}, "")
	if code != exitAuth {
		t.Fatalf("rejected token: exit = %d, want 4", code)
	}
}
