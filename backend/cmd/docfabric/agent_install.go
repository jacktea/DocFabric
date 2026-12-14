package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"time"
)

// P3-E17: `docfabric agent` turns the bundled Agent Skill into a one-command
// install. The skill is static text (agent_skill.go); this file places it
// where agent clients look, wires the stdio bridge into those clients and
// hands over to the connectivity check (agent_verify.go). Nothing here changes
// server behaviour or edits a client's configuration file: registration only
// ever calls the client's own `mcp add` / `mcp remove`.

const agentUsage = `usage: docfabric agent <install|doctor|uninstall> [flags]

docfabric agent install --base-url <url> [--token-stdin]
  Install the DocFabric Agent Skill, write the local config and token file, and
  register the MCP server (docfabric mcp stdio bridge) with the agent clients
  found on this machine.
    --token-stdin      read the API token from stdin (one line)
    --client <a,b>     only handle these clients:
                       claude-code, codex, gemini-cli, pi, zcode, cursor,
                       github-copilot, opencode, windsurf, goose
    --no-register      install skill and config only; skip MCP registration
    --skills-dir <dir> override the skill directory (default ~/.agents/skills)
    --no-verify        skip the connectivity check after installing
    The token may also come from --token-file, DOCFABRIC_TOKEN or an existing
    config tokenFile; it is never accepted as a plain argument.

docfabric agent doctor
  Re-check the deployment, token scope, tool set, skill files and links.

docfabric agent uninstall [--purge]
  Remove the skill, its links and the MCP registration; --purge also deletes
  the saved token file and the baseUrl/tokenFile config entries.
`

const (
	// agentServerName is the name every client registers the bridge under.
	agentServerName = "docfabric"
	// agentManifestName sits next to config.json and is read back by doctor
	// and uninstall. It never holds the token.
	agentManifestName  = "agent-install.json"
	agentTokenFileName = "token"
	// agentDefaultSkillsRoot is the cross-client directory Codex and others
	// read natively; other clients get a symlink into it.
	agentDefaultSkillsRoot = ".agents/skills"
	agentMCPProtocol       = "2025-06-18"
	agentRegisterTimeout   = 30 * time.Second
	agentVerifyTimeout     = 60 * time.Second
)

// agentClient is one agent client DocFabric knows how to integrate with.
// HomeDir is the directory whose presence means the client is installed;
// SkillsDir is its global skills directory, or empty when the client reads
// ~/.agents/skills natively and needs no link. Command is the client's own
// CLI, whose `mcp add` / `mcp remove` are the only things DocFabric runs.
type agentClient struct {
	Key       string
	Name      string
	HomeDir   string
	SkillsDir string
	Command   string
	Remove    func(server string) []string
	Add       func(server, exe, endpoint string) []string
}

// agentClients lists the supported clients in processing and reporting order.
// The skill directories follow the published per-agent mapping; the add/remove
// argument shapes were taken from each CLI's own `mcp add --help`.
func agentClients() []agentClient {
	return []agentClient{
		{Key: "claude-code", Name: "Claude Code", HomeDir: ".claude", SkillsDir: ".claude/skills", Command: "claude",
			Remove: func(server string) []string { return []string{"mcp", "remove", server} },
			Add: func(server, exe, endpoint string) []string {
				return []string{"mcp", "add", "--scope", "user", server, "--", exe, "mcp", "--endpoint", endpoint}
			}},
		{Key: "codex", Name: "Codex", HomeDir: ".codex", Command: "codex",
			Remove: func(server string) []string { return []string{"mcp", "remove", server} },
			Add: func(server, exe, endpoint string) []string {
				return []string{"mcp", "add", server, "--", exe, "mcp", "--endpoint", endpoint}
			}},
		{Key: "gemini-cli", Name: "Gemini CLI", HomeDir: ".gemini", SkillsDir: ".gemini/skills", Command: "gemini",
			Remove: func(server string) []string { return []string{"mcp", "remove", server, "--scope", "user"} },
			Add: func(server, exe, endpoint string) []string {
				return []string{"mcp", "add", "--scope", "user", server, exe, "mcp", "--endpoint", endpoint}
			}},
		{Key: "pi", Name: "pi", HomeDir: ".pi/agent", Command: "pi",
			Remove: func(server string) []string { return []string{"mcp", "remove", server} },
			Add: func(server, exe, endpoint string) []string {
				return []string{"mcp", "add", server, "--", exe, "mcp", "--endpoint", endpoint}
			}},
		{Key: "zcode", Name: "ZCode", HomeDir: ".zcode", SkillsDir: ".zcode/skills"},
		{Key: "cursor", Name: "Cursor", HomeDir: ".cursor", SkillsDir: ".cursor/skills"},
		{Key: "github-copilot", Name: "GitHub Copilot CLI", HomeDir: ".copilot", SkillsDir: ".copilot/skills"},
		{Key: "opencode", Name: "OpenCode", HomeDir: ".config/opencode", SkillsDir: ".config/opencode/skills"},
		{Key: "windsurf", Name: "Windsurf", HomeDir: ".codeium/windsurf", SkillsDir: ".codeium/windsurf/skills"},
		{Key: "goose", Name: "Goose", HomeDir: ".config/goose", SkillsDir: ".config/goose/skills"},
	}
}

func agentClientKeys() []string {
	keys := make([]string, 0)
	for _, client := range agentClients() {
		keys = append(keys, client.Key)
	}
	return keys
}

// agentLink records where a client was pointed at (or given a copy of) the
// skill.
type agentLink struct {
	Client string `json:"client"`
	Path   string `json:"path"`
	Mode   string `json:"mode"` // symlink | copy
}

// agentManifest is what doctor and uninstall read back.
type agentManifest struct {
	Version            int               `json:"version"`
	CLIVersion         string            `json:"cliVersion"`
	InstalledAt        string            `json:"installedAt"`
	BaseURL            string            `json:"baseUrl"`
	MCPEndpoint        string            `json:"mcpEndpoint"`
	SkillsDir          string            `json:"skillsDir"`
	Links              []agentLink       `json:"links"`
	Registered         []string          `json:"registered"`
	RegistrationErrors map[string]string `json:"registrationErrors,omitempty"`
	SnippetClients     []string          `json:"snippetClients"`
}

// agentInstallReport is the single `--json` document of a successful or
// partially successful install. It carries the token file path, never the token.
type agentInstallReport struct {
	OK                 bool               `json:"ok"`
	BaseURL            string             `json:"baseUrl"`
	MCPEndpoint        string             `json:"mcpEndpoint"`
	SkillsDir          string             `json:"skillsDir"`
	SkillFiles         int                `json:"skillFiles"`
	Links              []agentLink        `json:"links"`
	ConfigPath         string             `json:"configPath"`
	TokenFile          string             `json:"tokenFile,omitempty"`
	TokenSaved         bool               `json:"tokenSaved"`
	Registered         []string           `json:"registered"`
	RegistrationErrors map[string]string  `json:"registrationErrors,omitempty"`
	SnippetClients     []string           `json:"snippetClients"`
	Snippet            map[string]any     `json:"snippet,omitempty"`
	Verify             *agentVerifyResult `json:"verify,omitempty"`
	Next               string             `json:"next"`
}

// agentRunner is the seam tests use instead of spawning real clients.
type agentRunner struct {
	LookPath func(string) (string, error)
	Run      func(ctx context.Context, name string, args ...string) ([]byte, error)
}

func defaultAgentRunner() agentRunner {
	return agentRunner{
		LookPath: exec.LookPath,
		Run: func(ctx context.Context, name string, args ...string) ([]byte, error) {
			return exec.CommandContext(ctx, name, args...).CombinedOutput()
		},
	}
}

func (a *App) runAgent(args []string, runner agentRunner) int {
	if len(args) == 0 {
		return a.reportError(usageErrorf("usage: docfabric agent <install|doctor|uninstall> [flags]"))
	}
	switch args[0] {
	case "install":
		return a.runAgentInstall(args[1:], runner)
	case "doctor":
		return a.runAgentDoctor(args[1:], runner)
	case "uninstall":
		return a.runAgentUninstall(args[1:], runner)
	case "help", "--help", "-h":
		fmt.Fprint(a.Stdout, agentUsage)
		return exitOK
	default:
		return a.reportError(usageErrorf("unknown agent command %q; expected install, doctor or uninstall", args[0]))
	}
}

func agentHomeDir() string {
	if runtime.GOOS == "windows" {
		if dir := strings.TrimSpace(os.Getenv("USERPROFILE")); dir != "" {
			return dir
		}
	} else if dir := strings.TrimSpace(os.Getenv("HOME")); dir != "" {
		return dir
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return home
}

// agentConfigDir is the directory of the CLI config file; the token file and
// the install manifest live beside it.
func (a *App) agentConfigDir() string {
	return filepath.Dir(a.Config.path)
}

// deriveMCPEndpoint mirrors the console's resolveAdminMcpEndpoint: the admin
// MCP endpoint is <origin>/mcp/v1 of the deployment the API base belongs to.
func deriveMCPEndpoint(apiBase string) (string, error) {
	parsed, err := url.Parse(apiBase)
	if err != nil {
		return "", fmt.Errorf("invalid base URL: %w", err)
	}
	path := strings.TrimSuffix(strings.TrimRight(parsed.Path, "/"), "/api/v1") + "/mcp/v1"
	parsed.Path, parsed.RawPath = path, ""
	return parsed.String(), nil
}

// selectAgentClients narrows the client table to an explicit --client list.
func selectAgentClients(keys []string) ([]agentClient, error) {
	all := agentClients()
	if len(keys) == 0 {
		return all, nil
	}
	var out []agentClient
	for _, key := range keys {
		index := slices.IndexFunc(all, func(client agentClient) bool { return client.Key == key })
		if index < 0 {
			return nil, usageErrorf("unknown client %q; known clients: %s", key, strings.Join(agentClientKeys(), ", "))
		}
		out = append(out, all[index])
	}
	return out, nil
}

func splitClientList(raw string) []string {
	var out []string
	for _, part := range strings.Split(raw, ",") {
		if part = strings.TrimSpace(part); part != "" {
			out = append(out, part)
		}
	}
	return out
}

func (client agentClient) installed(home string) bool {
	if client.HomeDir == "" {
		return false
	}
	info, err := os.Stat(filepath.Join(home, filepath.FromSlash(client.HomeDir)))
	return err == nil && info.IsDir()
}

func clientSkillPath(home string, client agentClient) string {
	return filepath.Join(home, filepath.FromSlash(client.SkillsDir), agentSkillName)
}

// agentSkillsTarget is the directory the skill itself lives in.
func agentSkillsTarget(skillsRoot string) string {
	return filepath.Join(skillsRoot, agentSkillName)
}

// writeAgentSkill installs the embedded skill into target. An existing
// directory that is not DocFabric's own skill is left untouched and reported
// as a conflict, so a customer's same-named skill is never overwritten.
func writeAgentSkill(target string) error {
	if err := refuseForeignSkill(target); err != nil {
		return err
	}
	if err := os.RemoveAll(target); err != nil {
		return fmt.Errorf("clear %s: %w", target, err)
	}
	return writeSkillFiles(target)
}

func writeSkillFiles(destination string) error {
	files, err := agentSkillFileList()
	if err != nil {
		return err
	}
	for _, name := range files {
		data, err := readAgentSkillFile(name)
		if err != nil {
			return err
		}
		path := filepath.Join(destination, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			return fmt.Errorf("create %s: %w", filepath.Dir(path), err)
		}
		if err := os.WriteFile(path, data, 0o644); err != nil {
			return fmt.Errorf("write %s: %w", path, err)
		}
	}
	return nil
}

// refuseForeignSkill rejects a non-empty target that does not hold DocFabric's
// own skill.
func refuseForeignSkill(target string) error {
	existing, err := os.ReadFile(filepath.Join(target, "SKILL.md"))
	switch {
	case err == nil:
		if !isOwnSkill(existing) {
			return exitWith(exitConflict, fmt.Errorf("%s already exists and is not the DocFabric skill; move it away or use --skills-dir", target))
		}
		return nil
	case os.IsNotExist(err):
		entries, readErr := os.ReadDir(target)
		if readErr == nil && len(entries) > 0 {
			return exitWith(exitConflict, fmt.Errorf("%s already exists and has no SKILL.md; move it away or use --skills-dir", target))
		}
		return nil
	default:
		return fmt.Errorf("read %s: %w", filepath.Join(target, "SKILL.md"), err)
	}
}

// agentSymlink is a variable so tests can exercise the copy fallback.
var agentSymlink = os.Symlink

// linkAgentSkill makes the skill visible to one client: a relative symlink
// from the client's skills directory, or a copy when symlinks are unavailable
// (Windows without developer mode). It returns the mode and the path used.
func linkAgentSkill(home string, client agentClient, target string) (mode string, link string, err error) {
	if client.SkillsDir == "" {
		return "", "", nil
	}
	skillsDir := filepath.Join(home, filepath.FromSlash(client.SkillsDir))
	link = filepath.Join(skillsDir, agentSkillName)
	if filepath.Clean(link) == filepath.Clean(target) {
		return "", "", nil // --skills-dir already points at this client's directory
	}
	if err := os.MkdirAll(skillsDir, 0o755); err != nil {
		return "", "", fmt.Errorf("create %s: %w", skillsDir, err)
	}
	if err := removeOwnSkillAt(link, target); err != nil {
		return "", "", err
	}
	relative, err := filepath.Rel(skillsDir, target)
	if err != nil {
		relative = target
	}
	if err := agentSymlink(relative, link); err == nil {
		return "symlink", link, nil
	}
	if err := writeSkillFiles(link); err != nil {
		return "", "", err
	}
	return "copy", link, nil
}

// removeOwnSkillAt deletes whatever sits at path only when it is DocFabric's
// own earlier link or copy. Anything else is reported so the caller leaves it
// alone.
func removeOwnSkillAt(path, target string) error {
	info, err := os.Lstat(path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return fmt.Errorf("inspect %s: %w", path, err)
	}
	switch {
	case info.Mode()&os.ModeSymlink != 0:
		resolved, err := filepath.EvalSymlinks(path)
		if err == nil && (samePath(resolved, target) || skillAtIsOwn(resolved)) {
			return os.Remove(path)
		}
	case info.IsDir():
		if skillAtIsOwn(path) {
			return os.RemoveAll(path)
		}
	}
	return exitWith(exitConflict, fmt.Errorf("%s exists and is not the DocFabric skill; leaving it alone", path))
}

// samePath compares two paths after resolving symlinks on both sides, so a
// home under /var (a link to /private/var on macOS) is not mistaken for a
// different directory.
func samePath(a, b string) bool {
	resolve := func(path string) string {
		if real, err := filepath.EvalSymlinks(path); err == nil {
			return filepath.Clean(real)
		}
		return filepath.Clean(path)
	}
	if resolve(a) == resolve(b) {
		return true
	}
	// EvalSymlinks fails on a path whose tail does not exist yet; fall back to
	// resolving the existing parent.
	return filepath.Clean(resolve(filepath.Dir(a))+string(filepath.Separator)+filepath.Base(a)) ==
		filepath.Clean(resolve(filepath.Dir(b))+string(filepath.Separator)+filepath.Base(b))
}

// skillAtIsOwn reports whether a directory holds DocFabric's own skill.
func skillAtIsOwn(dir string) bool {
	data, err := os.ReadFile(filepath.Join(dir, "SKILL.md"))
	return err == nil && isOwnSkill(data)
}

// agentSnippet is the mcpServers entry for clients without an `mcp add`
// command. It never contains the token: the bridge reads it from the config.
func agentSnippet(exe, endpoint string) map[string]any {
	return map[string]any{
		"mcpServers": map[string]any{
			agentServerName: map[string]any{
				"command": exe,
				"args":    []string{"mcp", "--endpoint", endpoint},
			},
		},
	}
}

// agentExecutable is the absolute path registered with clients: GUI clients
// start the bridge without the user's shell PATH.
func agentExecutable() string {
	exe, err := os.Executable()
	if err != nil {
		return "docfabric"
	}
	if absolute, err := filepath.Abs(exe); err == nil {
		return absolute
	}
	return exe
}

// readTokenFromStdin reads one line. The value never reaches argv or any
// output.
func readTokenFromStdin(stdin io.Reader) (string, error) {
	scanner := bufio.NewScanner(stdin)
	scanner.Buffer(make([]byte, 64*1024), 1<<20)
	if !scanner.Scan() {
		if err := scanner.Err(); err != nil {
			return "", fmt.Errorf("read token from stdin: %w", err)
		}
		return "", usageErrorf("no token was provided on stdin")
	}
	token := strings.TrimSpace(scanner.Text())
	if token == "" {
		return "", usageErrorf("no token was provided on stdin")
	}
	return token, nil
}

func stdinIsTerminal(stdin io.Reader) bool {
	file, ok := stdin.(interface{ Stat() (fs.FileInfo, error) })
	if !ok {
		return false
	}
	info, err := file.Stat()
	return err == nil && info.Mode()&os.ModeCharDevice != 0
}

// writeFileMode writes atomically with the requested mode, so a token never
// exists with default permissions and a reader never sees a half-written file.
func writeFileMode(path string, data []byte, mode fs.FileMode) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	temp, err := os.CreateTemp(filepath.Dir(path), "."+filepath.Base(path)+"-*")
	if err != nil {
		return err
	}
	tempPath := temp.Name()
	defer os.Remove(tempPath)
	if _, err := temp.Write(data); err != nil {
		temp.Close()
		return err
	}
	if err := temp.Chmod(mode); err != nil {
		temp.Close()
		return err
	}
	if err := temp.Close(); err != nil {
		return err
	}
	return os.Rename(tempPath, path)
}

func loadConfigFields(path string) (map[string]any, error) {
	fields := map[string]any{}
	data, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return fields, nil
		}
		return nil, fmt.Errorf("read config %s: %w", path, err)
	}
	if len(strings.TrimSpace(string(data))) == 0 {
		return fields, nil
	}
	if err := json.Unmarshal(data, &fields); err != nil {
		return nil, fmt.Errorf("parse config %s: %w", path, err)
	}
	return fields, nil
}

func saveConfigFields(path string, fields map[string]any) error {
	encoded, err := json.MarshalIndent(fields, "", "  ")
	if err != nil {
		return fmt.Errorf("encode config: %w", err)
	}
	if err := writeFileMode(path, append(encoded, '\n'), 0o600); err != nil {
		return fmt.Errorf("write config %s: %w", path, err)
	}
	return nil
}

// setAgentConfig rewrites config.json keeping every existing field and only
// setting baseUrl and tokenFile.
func setAgentConfig(path, apiBase, tokenFile string) error {
	fields, err := loadConfigFields(path)
	if err != nil {
		return err
	}
	fields["baseUrl"] = apiBase
	fields["tokenFile"] = tokenFile
	return saveConfigFields(path, fields)
}

func (a *App) runAgentInstall(args []string, runner agentRunner) int {
	flags := flag.NewFlagSet("agent install", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	tokenStdin := flags.Bool("token-stdin", false, "read the API token from stdin")
	clients := flags.String("client", "", "only handle these clients")
	noRegister := flags.Bool("no-register", false, "skip MCP registration")
	skillsDir := flags.String("skills-dir", "", "override the skill directory")
	noVerify := flags.Bool("no-verify", false, "skip the connectivity check")
	positionals, err := parseInterspersed(flags, args)
	if err != nil {
		if errors.Is(err, flag.ErrHelp) {
			fmt.Fprint(a.Stdout, agentUsage)
			return exitOK
		}
		return a.reportError(usageErrorf("%s", err))
	}
	if len(positionals) > 0 {
		return a.reportError(usageErrorf("unexpected arguments: %s", strings.Join(positionals, " ")))
	}
	apiBase := a.Config.BaseURL
	if apiBase == "" {
		return a.reportError(usageErrorf("base URL is required: pass --base-url or set DOCFABRIC_BASE_URL"))
	}
	explicit := splitClientList(*clients)
	selected, err := selectAgentClients(explicit)
	if err != nil {
		return a.reportError(err)
	}

	token, tokenFile, err := a.resolveAgentToken(*tokenStdin)
	if err != nil {
		return a.reportError(err)
	}
	if strings.ContainsAny(token, " \t\r\n") {
		return a.reportError(usageErrorf("API token must not contain whitespace"))
	}

	configDir := a.agentConfigDir()
	skillsRoot := filepath.Join(agentHomeDir(), filepath.FromSlash(agentDefaultSkillsRoot))
	if strings.TrimSpace(*skillsDir) != "" {
		if skillsRoot, err = filepath.Abs(*skillsDir); err != nil {
			return a.reportError(usageErrorf("invalid --skills-dir: %v", err))
		}
	}
	target := agentSkillsTarget(skillsRoot)
	if err := writeAgentSkill(target); err != nil {
		return a.reportError(err)
	}
	skillFiles, _ := agentSkillFileList()

	endpoint, err := deriveMCPEndpoint(apiBase)
	if err != nil {
		return a.reportError(err)
	}

	// The bridge is started by the agent client, which does not inherit this
	// shell's environment, so a usable token always ends up in a file.
	report := &agentInstallReport{
		BaseURL:     apiBase,
		MCPEndpoint: endpoint,
		SkillsDir:   target,
		SkillFiles:  len(skillFiles),
		Links:       []agentLink{},
		ConfigPath:  a.Config.path,
	}
	if tokenFile == "" {
		saved := filepath.Join(configDir, agentTokenFileName)
		if err := writeFileMode(saved, []byte(token+"\n"), 0o600); err != nil {
			return a.reportError(fmt.Errorf("write token file: %w", err))
		}
		tokenFile = agentTokenFileName
		report.TokenFile = saved
		report.TokenSaved = true
	} else {
		report.TokenFile = tokenFile
	}
	if err := setAgentConfig(a.Config.path, apiBase, tokenFile); err != nil {
		return a.reportError(err)
	}

	home := agentHomeDir()
	for _, client := range selected {
		if !client.installed(home) && !slices.Contains(explicit, client.Key) {
			continue
		}
		mode, link, err := linkAgentSkill(home, client, target)
		if err != nil {
			var conflict *exitError
			if errors.As(err, &conflict) && conflict.code == exitConflict {
				a.Out.Warn("skill link for %s skipped: %v", client.Name, conflict.err)
				continue
			}
			return a.reportError(err)
		}
		if mode != "" {
			report.Links = append(report.Links, agentLink{Client: client.Key, Path: link, Mode: mode})
		}
	}

	if !*noRegister {
		report.Registered, report.SnippetClients, report.RegistrationErrors = a.registerAgentClients(selected, explicit, runner, agentExecutable(), endpoint)
	} else {
		for _, client := range selected {
			if client.installed(home) || slices.Contains(explicit, client.Key) {
				report.SnippetClients = append(report.SnippetClients, client.Key)
			}
		}
	}
	if len(report.SnippetClients) > 0 {
		report.Snippet = agentSnippet(agentExecutable(), endpoint)
	}

	manifest := &agentManifest{
		Version:            1,
		CLIVersion:         version,
		InstalledAt:        time.Now().UTC().Format(time.RFC3339),
		BaseURL:            apiBase,
		MCPEndpoint:        endpoint,
		SkillsDir:          target,
		Links:              report.Links,
		Registered:         report.Registered,
		RegistrationErrors: report.RegistrationErrors,
		SnippetClients:     report.SnippetClients,
	}
	if err := writeFileMode(filepath.Join(configDir, agentManifestName), []byte(jsonString(manifest)+"\n"), 0o600); err != nil {
		return a.reportError(fmt.Errorf("write install manifest: %w", err))
	}

	if !*noVerify {
		report.Verify = verifyAgentMCP(endpoint, token)
	}
	report.OK = len(report.RegistrationErrors) == 0 && (report.Verify == nil || report.Verify.OK)
	report.Next = "Restart or open a new agent session so the skill and MCP server are picked up."
	exit := exitOK
	if len(report.RegistrationErrors) > 0 {
		exit = exitRuntime
	}
	if report.Verify != nil && !report.Verify.OK {
		report.OK = false
		exit = report.Verify.exitCode()
	}
	a.printAgentInstall(report)
	return exit
}

// resolveAgentToken decides which token the install uses and where config.json
// should point for it. An empty tokenFile means "write it to the default file".
func (a *App) resolveAgentToken(fromStdin bool) (token, tokenFile string, err error) {
	switch {
	case fromStdin:
		if stdinIsTerminal(a.Stdin) {
			fmt.Fprintln(a.Stderr, "Paste the DocFabric API token, then press Enter (kept local, never logged):")
		}
		token, err = readTokenFromStdin(a.Stdin)
		if err != nil {
			return "", "", err
		}
	case a.Flags.TokenFile != "":
		if token, err = readTokenFile(a.Flags.TokenFile); err != nil {
			return "", "", usageErrorf("%s", err)
		}
		if tokenFile, err = filepath.Abs(a.Flags.TokenFile); err != nil {
			tokenFile = a.Flags.TokenFile
		}
	default:
		// loadConfig already resolved DOCFABRIC_TOKEN or an existing config
		// tokenFile into a.Config.token. A token that came from the
		// environment has to be written to a file (tokenFile stays empty):
		// the bridge is started by the agent client without this shell's
		// environment. A token that came from a config tokenFile is already
		// in a file, so keep pointing at it.
		token = a.Config.token
		if envToken := strings.TrimSpace(os.Getenv("DOCFABRIC_TOKEN")); envToken != "" {
			token = envToken
		} else if raw := strings.TrimSpace(a.Config.TokenFile); raw != "" {
			if tokenFile, err = filepath.Abs(a.resolveConfigTokenFile(raw)); err != nil {
				tokenFile = raw
			}
		}
	}
	if strings.TrimSpace(token) == "" {
		return "", "", usageErrorf("API token is required: pass --token-stdin, --token-file, or set DOCFABRIC_TOKEN")
	}
	return token, tokenFile, nil
}

// resolveConfigTokenFile resolves a config tokenFile the same way resolveToken
// does: relative paths are relative to the config file.
func (a *App) resolveConfigTokenFile(raw string) string {
	if filepath.IsAbs(raw) {
		return raw
	}
	return filepath.Join(filepath.Dir(a.Config.path), raw)
}

// registerAgentClients registers the stdio bridge with every selected client
// whose own `mcp add` is available. Clients without such a command get a
// paste-in snippet instead; nothing is written to their config files.
func (a *App) registerAgentClients(selected []agentClient, explicit []string, runner agentRunner, exe, endpoint string) (registered, snippet []string, failed map[string]string) {
	registered, snippet, failed = []string{}, []string{}, map[string]string{}
	home := agentHomeDir()
	for _, client := range selected {
		if !client.installed(home) && !slices.Contains(explicit, client.Key) {
			continue
		}
		if client.Command == "" {
			snippet = append(snippet, client.Key)
			continue
		}
		if _, err := runner.LookPath(client.Command); err != nil {
			if slices.Contains(explicit, client.Key) {
				failed[client.Key] = fmt.Sprintf("%s not found on PATH", client.Command)
			}
			continue
		}
		// Best effort: clearing a stale entry is what makes reinstalling idempotent.
		run := func(args []string) ([]byte, error) {
			ctx, cancel := context.WithTimeout(context.Background(), agentRegisterTimeout)
			defer cancel()
			return runner.Run(ctx, client.Command, args...)
		}
		_, _ = run(client.Remove(agentServerName))
		output, err := run(client.Add(agentServerName, exe, endpoint))
		if err != nil {
			failed[client.Key] = fmt.Sprintf("%s mcp add failed: %s", client.Command, sanitizeBody(output))
			continue
		}
		registered = append(registered, client.Key)
	}
	return registered, snippet, failed
}

func jsonString(value any) string {
	encoded, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return "{}"
	}
	return string(encoded)
}

func (a *App) printAgentInstall(report *agentInstallReport) {
	// Diagnostics go to stderr in every mode so --json keeps stdout to the
	// single report document; in human mode they follow the summary so the
	// terminal reads "installed, then what to fix".
	diagnostics := func() {
		for client, message := range report.RegistrationErrors {
			a.Out.Warn("MCP registration failed for %s: %s", client, message)
		}
		if report.Verify != nil {
			if !report.Verify.OK {
				fmt.Fprintf(a.Out.Err, "error: verify failed: %s\n", report.Verify.Error)
			}
			for _, warning := range report.Verify.warnings() {
				a.Out.Warn("%s", warning)
			}
		}
	}
	if a.Out.JSON {
		diagnostics()
		_ = a.Out.JSONResult(report)
		return
	}
	out := a.Out.Out
	if !a.Out.Quiet {
		fmt.Fprintln(out, "DocFabric Agent Skill installed")
		fmt.Fprintf(out, "  deployment   %s\n", report.BaseURL)
		fmt.Fprintf(out, "  skill        %s (%d files)\n", report.SkillsDir, report.SkillFiles)
		for _, link := range report.Links {
			fmt.Fprintf(out, "  skill link   %s -> %s (%s)\n", link.Client, link.Path, link.Mode)
		}
		fmt.Fprintf(out, "  config       %s\n", report.ConfigPath)
		if report.TokenSaved {
			fmt.Fprintf(out, "  token        %s (0600)\n", report.TokenFile)
		} else {
			fmt.Fprintf(out, "  token file   %s\n", report.TokenFile)
		}
		if len(report.Registered) > 0 {
			fmt.Fprintf(out, "  mcp          registered with %s\n", strings.Join(report.Registered, ", "))
		}
	}
	if report.Verify != nil && report.Verify.OK && !a.Out.Quiet {
		fmt.Fprintf(out, "  verify       ok: %s %s, %d tools visible (%s)\n", report.Verify.ServerName, report.Verify.ServerVersion, report.Verify.ToolCount, report.Verify.Scope)
	}
	if !a.Out.Quiet {
		fmt.Fprintf(out, "\nNext: %s\n", report.Next)
		if len(report.SnippetClients) > 0 {
			fmt.Fprintf(out, "\nNot registered automatically; paste this into the MCP configuration of %s:\n%s\n", strings.Join(report.SnippetClients, ", "), jsonString(report.Snippet))
		}
	}
	diagnostics()
}
