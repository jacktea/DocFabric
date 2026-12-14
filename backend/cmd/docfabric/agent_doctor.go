package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

// agentLinkState is doctor's view of one skill link or copy.
type agentLinkState struct {
	Client  string `json:"client"`
	Path    string `json:"path"`
	OK      bool   `json:"ok"`
	Problem string `json:"problem,omitempty"`
}

// agentDoctorReport is the single `--json` document of `agent doctor`.
type agentDoctorReport struct {
	OK            bool               `json:"ok"`
	Installed     bool               `json:"installed"`
	SkillsDir     string             `json:"skillsDir"`
	SkillProblems []string           `json:"skillProblems"`
	Links         []agentLinkState   `json:"links"`
	Registered    []string           `json:"registered"`
	Verify        *agentVerifyResult `json:"verify,omitempty"`
	Problems      []string           `json:"problems"`
}

// agentUninstallReport is the single `--json` document of `agent uninstall`.
type agentUninstallReport struct {
	OK       bool     `json:"ok"`
	Removed  []string `json:"removed"`
	Skipped  []string `json:"skipped"`
	Problems []string `json:"problems"`
}

// readAgentManifest loads the install manifest; a missing file is not an error.
func readAgentManifest(configDir string) (*agentManifest, bool, error) {
	data, err := os.ReadFile(filepath.Join(configDir, agentManifestName))
	if err != nil {
		if os.IsNotExist(err) {
			return nil, false, nil
		}
		return nil, false, fmt.Errorf("read install manifest: %w", err)
	}
	var manifest agentManifest
	if err := json.Unmarshal(data, &manifest); err != nil {
		return nil, false, fmt.Errorf("parse install manifest: %w", err)
	}
	return &manifest, true, nil
}

// compareSkillWithEmbedded reports how an installed skill directory differs
// from the copy bundled in this binary.
func compareSkillWithEmbedded(dir string) []string {
	files, err := agentSkillFileList()
	if err != nil {
		return []string{err.Error()}
	}
	var problems []string
	expected := map[string]bool{}
	for _, name := range files {
		expected[name] = true
		want, err := readAgentSkillFile(name)
		if err != nil {
			problems = append(problems, err.Error())
			continue
		}
		got, err := os.ReadFile(filepath.Join(dir, filepath.FromSlash(name)))
		switch {
		case err != nil:
			problems = append(problems, name+": missing")
		case !bytes.Equal(got, want):
			problems = append(problems, name+": differs from the skill bundled in this CLI")
		}
	}
	if info, statErr := os.Stat(dir); statErr == nil && info.IsDir() {
		_ = fs.WalkDir(os.DirFS(dir), ".", func(path string, entry fs.DirEntry, err error) error {
			if err != nil || entry.IsDir() {
				return nil
			}
			if !expected[path] {
				problems = append(problems, path+": not part of the bundled skill")
			}
			return nil
		})
	}
	return problems
}

// checkAgentLink reports whether one recorded link still points at the skill.
func checkAgentLink(link agentLink, target string) agentLinkState {
	state := agentLinkState{Client: link.Client, Path: link.Path}
	info, err := os.Lstat(link.Path)
	if err != nil {
		state.Problem = "missing"
		return state
	}
	switch {
	case info.Mode()&os.ModeSymlink != 0:
		resolved, err := filepath.EvalSymlinks(link.Path)
		if err != nil {
			state.Problem = "broken symlink"
			return state
		}
		if !samePath(resolved, target) {
			state.Problem = fmt.Sprintf("points at %s instead of %s", resolved, target)
			return state
		}
	case info.IsDir():
		if link.Mode != "copy" || !skillAtIsOwn(link.Path) {
			state.Problem = "is a directory DocFabric did not write"
			return state
		}
		if problems := compareSkillWithEmbedded(link.Path); len(problems) > 0 {
			state.Problem = "copy differs from the bundled skill: " + strings.Join(problems, "; ")
			return state
		}
	default:
		state.Problem = "is not a symlink or directory"
		return state
	}
	state.OK = true
	return state
}

func (a *App) runAgentDoctor(args []string, runner agentRunner) int {
	flags := flag.NewFlagSet("agent doctor", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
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
	configDir := a.agentConfigDir()
	report := &agentDoctorReport{Links: []agentLinkState{}, Registered: []string{}, Problems: []string{}, SkillProblems: []string{}}
	manifest, found, err := readAgentManifest(configDir)
	if err != nil {
		return a.reportError(err)
	}
	if !found || manifest == nil {
		report.Problems = append(report.Problems, "the DocFabric Agent Skill is not installed here; run: docfabric agent install --base-url <url>")
		a.printAgentDoctor(report)
		return exitRuntime
	}
	report.Installed = true
	report.SkillsDir = manifest.SkillsDir
	report.Links = []agentLinkState{}
	report.SkillProblems = compareSkillWithEmbedded(manifest.SkillsDir)
	if len(report.SkillProblems) > 0 {
		report.Problems = append(report.Problems, "skill differs from the bundled copy: "+strings.Join(report.SkillProblems, "; "))
	}
	for _, link := range manifest.Links {
		state := checkAgentLink(link, manifest.SkillsDir)
		if !state.OK {
			report.Problems = append(report.Problems, fmt.Sprintf("skill link for %s: %s", link.Client, state.Problem))
		}
		report.Links = append(report.Links, state)
	}
	for _, key := range manifest.Registered {
		report.Registered = append(report.Registered, key)
		client, ok := lookupAgentClient(key)
		if ok && client.Command != "" {
			if _, err := runner.LookPath(client.Command); err != nil {
				report.Problems = append(report.Problems, fmt.Sprintf("%s was registered but %s is no longer on PATH", client.Name, client.Command))
			}
		}
	}
	baseURL := a.Config.BaseURL
	if baseURL == "" {
		baseURL = manifest.BaseURL
	}
	if a.Config.token == "" {
		report.Problems = append(report.Problems, "no API token available; pass --token-stdin is not supported here, set DOCFABRIC_TOKEN or run agent install again")
	} else if baseURL != "" {
		endpoint := manifest.MCPEndpoint
		if derived, err := deriveMCPEndpoint(baseURL); err == nil {
			endpoint = derived
		}
		report.Verify = verifyAgentMCP(endpoint, a.Config.token)
		if !report.Verify.OK {
			report.Problems = append(report.Problems, "connectivity check failed: "+report.Verify.Error)
		}
	}
	report.OK = len(report.Problems) == 0
	a.printAgentDoctor(report)
	if !report.OK {
		if report.Verify != nil && !report.Verify.OK {
			return report.Verify.exitCode()
		}
		return exitRuntime
	}
	return exitOK
}

func lookupAgentClient(key string) (agentClient, bool) {
	index := slices.IndexFunc(agentClients(), func(client agentClient) bool { return client.Key == key })
	if index < 0 {
		return agentClient{}, false
	}
	return agentClients()[index], true
}

func (a *App) printAgentDoctor(report *agentDoctorReport) {
	if a.Out.JSON {
		_ = a.Out.JSONResult(report)
		return
	}
	out := a.Out.Out
	if !a.Out.Quiet {
		fmt.Fprintln(out, "DocFabric Agent Skill doctor")
		if !report.Installed {
			for _, problem := range report.Problems {
				fmt.Fprintf(out, "  not installed  %s\n", problem)
			}
			return
		}
		fmt.Fprintf(out, "  skill   %s\n", report.SkillsDir)
		for _, problem := range report.SkillProblems {
			fmt.Fprintf(out, "          %s\n", problem)
		}
		for _, link := range report.Links {
			if link.OK {
				fmt.Fprintf(out, "  link    %s -> %s (ok)\n", link.Client, link.Path)
			} else {
				fmt.Fprintf(out, "  link    %s -> %s (%s)\n", link.Client, link.Path, link.Problem)
			}
		}
		if len(report.Registered) > 0 {
			fmt.Fprintf(out, "  mcp     registered with %s\n", strings.Join(report.Registered, ", "))
		}
		if report.Verify != nil && report.Verify.OK {
			fmt.Fprintf(out, "  verify  ok: %s %s, %d tools visible (%s)\n", report.Verify.ServerName, report.Verify.ServerVersion, report.Verify.ToolCount, report.Verify.Scope)
		}
	}
	for _, problem := range report.Problems {
		a.Out.Warn("doctor: %s", problem)
	}
	if report.Verify != nil {
		for _, warning := range report.Verify.warnings() {
			a.Out.Warn("%s", warning)
		}
	}
}

func (a *App) runAgentUninstall(args []string, runner agentRunner) int {
	flags := flag.NewFlagSet("agent uninstall", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	purge := flags.Bool("purge", false, "also delete the saved token file and the baseUrl/tokenFile config entries")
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
	configDir := a.agentConfigDir()
	home := agentHomeDir()
	report := &agentUninstallReport{Removed: []string{}, Skipped: []string{}, Problems: []string{}}
	manifest, found, err := readAgentManifest(configDir)
	if err != nil {
		return a.reportError(err)
	}
	target := agentSkillsTarget(filepath.Join(home, filepath.FromSlash(agentDefaultSkillsRoot)))
	var links []agentLink
	var registered []string
	if found && manifest != nil {
		if manifest.SkillsDir != "" {
			target = manifest.SkillsDir
		}
		links = manifest.Links
		registered = append(registered, manifest.Registered...)
	} else {
		// No manifest: sweep the default locations so a half-removed install
		// can still be cleaned up.
		for _, client := range agentClients() {
			if client.SkillsDir != "" {
				links = append(links, agentLink{Client: client.Key, Path: clientSkillPath(home, client)})
			}
		}
		for _, client := range agentClients() {
			if client.Command != "" {
				if _, err := runner.LookPath(client.Command); err == nil {
					registered = append(registered, client.Key)
				}
			}
		}
	}

	for _, link := range links {
		existed := pathExists(link.Path)
		if err := removeOwnSkillAt(link.Path, target); err != nil {
			report.Skipped = append(report.Skipped, err.Error())
			continue
		}
		if existed {
			report.Removed = append(report.Removed, link.Path)
		}
	}
	if skillAtIsOwn(target) {
		if err := os.RemoveAll(target); err != nil {
			report.Problems = append(report.Problems, fmt.Sprintf("remove %s: %v", target, err))
		} else {
			report.Removed = append(report.Removed, target)
		}
	} else if pathExists(target) {
		report.Skipped = append(report.Skipped, fmt.Sprintf("%s is not the DocFabric skill; leaving it alone", target))
	}

	for _, key := range registered {
		client, ok := lookupAgentClient(key)
		if !ok || client.Command == "" {
			continue
		}
		ctx, cancel := context.WithTimeout(context.Background(), agentRegisterTimeout)
		_, err := runner.Run(ctx, client.Command, client.Remove(agentServerName)...)
		cancel()
		if err != nil {
			report.Problems = append(report.Problems, fmt.Sprintf("unregister from %s: %s mcp remove failed", client.Name, client.Command))
		} else {
			report.Removed = append(report.Removed, fmt.Sprintf("mcp registration (%s)", client.Key))
		}
	}

	manifestPath := filepath.Join(configDir, agentManifestName)
	if pathExists(manifestPath) {
		if err := os.Remove(manifestPath); err != nil {
			report.Problems = append(report.Problems, fmt.Sprintf("remove %s: %v", manifestPath, err))
		} else {
			report.Removed = append(report.Removed, manifestPath)
		}
	}

	if *purge {
		// Only the token file DocFabric wrote is deleted; a customer-supplied
		// --token-file may be shared with other tools and is left alone.
		tokenPath := filepath.Join(configDir, agentTokenFileName)
		fields, err := loadConfigFields(a.Config.path)
		if err != nil {
			report.Problems = append(report.Problems, err.Error())
		} else {
			if current, _ := fields["tokenFile"].(string); strings.TrimSpace(current) != "" && filepath.Clean(a.resolveConfigTokenFile(current)) != filepath.Clean(tokenPath) {
				report.Skipped = append(report.Skipped, fmt.Sprintf("%s is a token file DocFabric did not write; leaving it alone", current))
			} else if pathExists(tokenPath) {
				if err := os.Remove(tokenPath); err != nil {
					report.Problems = append(report.Problems, fmt.Sprintf("remove %s: %v", tokenPath, err))
				} else {
					report.Removed = append(report.Removed, tokenPath)
				}
			}
			if _, hasBase := fields["baseUrl"]; hasBase || fields["tokenFile"] != nil {
				delete(fields, "baseUrl")
				delete(fields, "tokenFile")
				if err := saveConfigFields(a.Config.path, fields); err != nil {
					report.Problems = append(report.Problems, err.Error())
				} else {
					report.Removed = append(report.Removed, fmt.Sprintf("config entries baseUrl/tokenFile in %s", a.Config.path))
				}
			}
		}
	}

	report.OK = len(report.Problems) == 0
	if a.Out.JSON {
		_ = a.Out.JSONResult(report)
		return boolExit(report.OK)
	}
	if !a.Out.Quiet {
		fmt.Fprintln(a.Out.Out, "DocFabric Agent Skill uninstalled")
		for _, removed := range report.Removed {
			fmt.Fprintf(a.Out.Out, "  removed  %s\n", removed)
		}
		for _, skipped := range report.Skipped {
			fmt.Fprintf(a.Out.Out, "  kept     %s\n", skipped)
		}
	}
	for _, problem := range report.Problems {
		a.Out.Warn("uninstall: %s", problem)
	}
	return boolExit(report.OK)
}

func pathExists(path string) bool {
	_, err := os.Lstat(path)
	return err == nil
}

func boolExit(ok bool) int {
	if ok {
		return exitOK
	}
	return exitRuntime
}
