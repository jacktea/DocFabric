package main

import (
	"regexp"
	"slices"
	"sort"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/jacktea/DocFabric/backend/internal/mcp"
)

// P3-T078: the Agent Skill bundled into the binary is the product surface an
// agent reads before it calls anything. These tests keep the skill's standard
// fields valid per the Agent Skills specification and keep its tool cheat sheet
// identical to the server registry, so adding or retiring an MCP tool without
// updating the skill fails the build instead of shipping stale guidance.

var wantSkillFiles = []string{
	"SKILL.md",
	"agents/openai.yaml",
	"references/admin-tools.md",
	"references/cli.md",
	"references/errors.md",
}

// expectedAgentSkillTools is the tool set the skill must document: every admin
// MCP tool plus the one the stdio bridge injects locally.
func expectedAgentSkillTools() []string {
	want := append([]string{}, mcp.AdminMCPReadToolNames...)
	want = append(want, mcp.AdminMCPWriteToolNames...)
	want = append(want, "upload_local_asset")
	sort.Strings(want)
	return want
}

func readSkillOrFatal(t *testing.T, name string) string {
	t.Helper()
	data, err := readAgentSkillFile(name)
	if err != nil {
		t.Fatalf("read %s: %v", name, err)
	}
	return string(data)
}

func TestAgentSkillLayout(t *testing.T) {
	files, err := agentSkillFileList()
	if err != nil {
		t.Fatalf("list skill files: %v", err)
	}
	if !slices.Equal(files, wantSkillFiles) {
		t.Fatalf("embedded skill files = %v, want exactly %v", files, wantSkillFiles)
	}
	skill := readSkillOrFatal(t, "SKILL.md")
	if lines := strings.Count(skill, "\n") + 1; lines > 500 {
		t.Fatalf("SKILL.md has %d lines; the specification recommends at most 500", lines)
	}
	for _, name := range wantSkillFiles {
		if !utf8.ValidString(readSkillOrFatal(t, name)) {
			t.Fatalf("%s is not valid UTF-8", name)
		}
	}
}

func TestAgentSkillFrontmatter(t *testing.T) {
	skill := readSkillOrFatal(t, "SKILL.md")
	front, ok := parseSkillFrontmatter([]byte(skill))
	if !ok {
		t.Fatal("SKILL.md must start with YAML frontmatter carrying name and description")
	}
	if front.Name != agentSkillName {
		t.Fatalf("frontmatter name = %q, want %q (must match the directory name)", front.Name, agentSkillName)
	}
	if !skillNamePattern.MatchString(front.Name) {
		t.Fatalf("frontmatter name %q violates the Agent Skills naming rules", front.Name)
	}
	if n := utf8.RuneCountInString(front.Description); n == 0 || n > 1024 {
		t.Fatalf("description length = %d runes, want 1..1024", n)
	}
	if n := utf8.RuneCountInString(front.Compatibility); n > 500 {
		t.Fatalf("compatibility length = %d runes, want at most 500", n)
	}
	if !front.DisableModelInvocation {
		t.Fatal("frontmatter must carry `disable-model-invocation: true`: the skill is loaded only on an explicit /docfabric, never on the model's own initiative")
	}
	if front.Author != agentSkillAuthor {
		t.Fatalf("metadata.author = %q, want %q (overwrite protection relies on it)", front.Author, agentSkillAuthor)
	}
}

// TestAgentSkillCodexPolicy pins the Codex invocation policy: the skill is
// loaded only on an explicit $docfabric, never because a prompt looked
// relevant. Codex reads this file; the Agent Skills spec does not define it.
func TestAgentSkillCodexPolicy(t *testing.T) {
	raw := readSkillOrFatal(t, "agents/openai.yaml")
	section, value := "", ""
	for _, line := range strings.Split(strings.ReplaceAll(string(raw), "\r\n", "\n"), "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") {
			continue
		}
		key, val, ok := strings.Cut(trimmed, ":")
		if !ok {
			continue
		}
		if line[0] == ' ' || line[0] == '\t' {
			if section == "policy" && strings.TrimSpace(key) == "allow_implicit_invocation" {
				value = strings.TrimSpace(val)
			}
			continue
		}
		section = strings.TrimSpace(key)
	}
	if value != "false" {
		t.Fatalf("agents/openai.yaml policy.allow_implicit_invocation = %q, want \"false\" (Codex must not invoke the skill implicitly)", value)
	}
}

var skillNamePattern = regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+)*$`)

func TestAgentSkillReferencesResolve(t *testing.T) {
	link := regexp.MustCompile(`\]\((references/[A-Za-z0-9._-]+)\)`)
	matches := link.FindAllStringSubmatch(readSkillOrFatal(t, "SKILL.md"), -1)
	if len(matches) == 0 {
		t.Fatal("SKILL.md must link its reference files so the agent can load them on demand")
	}
	for _, match := range matches {
		if _, err := readAgentSkillFile(match[1]); err != nil {
			t.Fatalf("SKILL.md links %s which is not part of the embedded skill: %v", match[1], err)
		}
	}
}

func TestAgentSkillCheatSheetMatchesRegistry(t *testing.T) {
	row := regexp.MustCompile("(?m)^\\| `([a-z_]+)` \\|")
	var got []string
	for _, match := range row.FindAllStringSubmatch(readSkillOrFatal(t, "references/admin-tools.md"), -1) {
		got = append(got, match[1])
	}
	sort.Strings(got)
	want := expectedAgentSkillTools()
	if !slices.Equal(got, want) {
		missing, extra := diffNames(want, got), diffNames(got, want)
		t.Fatalf("cheat sheet tools differ from the registry\n  missing from skill: %v\n  not in registry: %v", missing, extra)
	}
}

func diffNames(a, b []string) []string {
	var out []string
	for _, name := range a {
		if !slices.Contains(b, name) {
			out = append(out, name)
		}
	}
	return out
}

// Tool-shaped identifiers anywhere in the skill (not only in the cheat sheet)
// must name a real tool, so a workflow step can never point at a typo.
func TestAgentSkillMentionsOnlyRegisteredTools(t *testing.T) {
	verbs := []string{"list_", "get_", "create_", "update_", "submit_", "add_", "upsert_", "search_", "import_", "upload_"}
	token := regexp.MustCompile("`([a-z]+(?:_[a-z]+)+)`")
	known := expectedAgentSkillTools()
	for _, name := range wantSkillFiles {
		for _, match := range token.FindAllStringSubmatch(readSkillOrFatal(t, name), -1) {
			candidate := match[1]
			isToolShaped := slices.ContainsFunc(verbs, func(verb string) bool { return strings.HasPrefix(candidate, verb) })
			if isToolShaped && !slices.Contains(known, candidate) {
				t.Fatalf("%s mentions %q, which is not a registered MCP tool", name, candidate)
			}
		}
	}
}

func TestAgentSkillNamesNoRetiredTools(t *testing.T) {
	for _, retired := range []string{"create_faq_draft", "update_faq_draft"} {
		for _, name := range wantSkillFiles {
			if strings.Contains(readSkillOrFatal(t, name), retired) {
				t.Fatalf("%s still mentions retired tool %q", name, retired)
			}
		}
	}
}

func TestIsOwnSkill(t *testing.T) {
	embedded := []byte(readSkillOrFatal(t, "SKILL.md"))
	cases := []struct {
		label string
		md    string
		want  bool
	}{
		{"bundled skill", string(embedded), true},
		{"same name, no author", "---\nname: docfabric\ndescription: mine\n---\n# mine\n", false},
		{"author set, other name", "---\nname: other\ndescription: x\nmetadata:\n  author: docfabric\n---\n", false},
		{"no frontmatter", "# just markdown\n", false},
		{"unterminated frontmatter", "---\nname: docfabric\ndescription: x\n", false},
	}
	for _, tc := range cases {
		if got := isOwnSkill([]byte(tc.md)); got != tc.want {
			t.Errorf("isOwnSkill(%s) = %v, want %v", tc.label, got, tc.want)
		}
	}
}

func TestParseSkillFrontmatterUnquotesAndReadsMetadata(t *testing.T) {
	md := "---\nname: demo\ndescription: \"a: quoted value\"\ncompatibility: needs cli\nmetadata:\n  author: someone\n  version: \"1\"\n---\n# body\n"
	front, ok := parseSkillFrontmatter([]byte(md))
	if !ok {
		t.Fatal("expected frontmatter to parse")
	}
	if front.Description != "a: quoted value" {
		t.Fatalf("description = %q, want the unquoted value", front.Description)
	}
	if front.Compatibility != "needs cli" || front.Author != "someone" {
		t.Fatalf("frontmatter = %+v, want compatibility and metadata.author read", front)
	}
}
