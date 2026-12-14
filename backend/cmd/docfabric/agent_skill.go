package main

import (
	"embed"
	"fmt"
	"io/fs"
	"strings"
)

// embeddedSkills carries the Agent Skill source tree that ships inside the
// binary. `all:` keeps dot- and underscore-prefixed files visible so the layout
// test rejects anything outside the agreed file set instead of Go silently
// dropping it from the embed.
//
//go:embed all:skills/docfabric
var embeddedSkills embed.FS

// agentSkillName is both the skill directory name and the SKILL.md `name`, which
// the Agent Skills specification requires to match.
const agentSkillName = "docfabric"

// agentSkillAuthor marks the skill as shipped by DocFabric. It is what tells
// `agent install` that an existing ~/.agents/skills/docfabric is ours to
// overwrite rather than something the customer wrote.
const agentSkillAuthor = "docfabric"

// skillFrontmatter holds the SKILL.md fields DocFabric relies on.
type skillFrontmatter struct {
	Name          string
	Description   string
	Compatibility string
	// DisableModelInvocation is the Claude Code frontmatter extension that
	// stops the agent from loading the skill on its own; the user invokes
	// it with /docfabric instead. It is not part of the Agent Skills spec,
	// so clients that do not know the key simply ignore it.
	DisableModelInvocation bool
	Author                 string
}

// parseSkillFrontmatter reads the subset of YAML frontmatter the skill uses
// (flat `key: value` lines plus the `metadata` map). It is intentionally small:
// the CLI stays on the Go standard library.
func parseSkillFrontmatter(markdown []byte) (skillFrontmatter, bool) {
	text := strings.ReplaceAll(string(markdown), "\r\n", "\n")
	if !strings.HasPrefix(text, "---\n") {
		return skillFrontmatter{}, false
	}
	rest := text[len("---\n"):]
	end := strings.Index(rest, "\n---")
	if end < 0 {
		return skillFrontmatter{}, false
	}
	var out skillFrontmatter
	section := ""
	for _, line := range strings.Split(rest[:end], "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") {
			continue
		}
		key, value, ok := strings.Cut(trimmed, ":")
		if !ok {
			continue
		}
		key, value = strings.TrimSpace(key), unquoteSkillValue(strings.TrimSpace(value))
		if line[0] == ' ' || line[0] == '\t' {
			if section == "metadata" && key == "author" {
				out.Author = value
			}
			continue
		}
		section = key
		switch key {
		case "name":
			out.Name = value
		case "description":
			out.Description = value
		case "compatibility":
			out.Compatibility = value
		case "disable-model-invocation":
			out.DisableModelInvocation = value == "true"
		}
	}
	return out, out.Name != "" && out.Description != ""
}

func unquoteSkillValue(value string) string {
	if len(value) >= 2 && value[0] == '"' && value[len(value)-1] == '"' {
		return value[1 : len(value)-1]
	}
	return value
}

// agentSkillFS returns the embedded skill tree rooted at the skill directory.
func agentSkillFS() (fs.FS, error) {
	return fs.Sub(embeddedSkills, "skills/"+agentSkillName)
}

// agentSkillFileList returns every file path in the embedded skill, relative to
// the skill directory and in lexical order.
func agentSkillFileList() ([]string, error) {
	root, err := agentSkillFS()
	if err != nil {
		return nil, err
	}
	var files []string
	err = fs.WalkDir(root, ".", func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !entry.IsDir() {
			files = append(files, path)
		}
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("list embedded skill: %w", err)
	}
	return files, nil
}

// readAgentSkillFile reads one file from the embedded skill.
func readAgentSkillFile(name string) ([]byte, error) {
	root, err := agentSkillFS()
	if err != nil {
		return nil, err
	}
	data, err := fs.ReadFile(root, name)
	if err != nil {
		return nil, fmt.Errorf("read embedded skill %s: %w", name, err)
	}
	return data, nil
}

// isOwnSkill reports whether an existing SKILL.md belongs to DocFabric, i.e. it
// is safe for `agent install` to replace it.
func isOwnSkill(markdown []byte) bool {
	front, ok := parseSkillFrontmatter(markdown)
	return ok && front.Name == agentSkillName && front.Author == agentSkillAuthor
}
