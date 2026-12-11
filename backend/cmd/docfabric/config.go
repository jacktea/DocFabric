package main

import (
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// GlobalFlags are parsed before command dispatch and may also appear after the
// command name. Boolean flags accept the --flag and --flag=false forms.
type GlobalFlags struct {
	ConfigPath  string
	BaseURL     string
	TokenFile   string
	JSON        bool
	Quiet       bool
	ShowVersion bool
	ShowHelp    bool
}

// Config is the non-secret CLI configuration file. Tokens are never stored in
// this struct; they are resolved from DOCFABRIC_TOKEN or a token file.
type Config struct {
	BaseURL       string  `json:"baseUrl"`
	TokenFile     string  `json:"tokenFile"`
	ProjectID     string  `json:"projectId"`
	SpaceID       string  `json:"spaceId"`
	SiteID        string  `json:"siteId"`
	PublicationID string  `json:"publicationId"`
	Locale        string  `json:"locale"`
	Audience      string  `json:"audience"`
	ParentNodeID  *string `json:"parentNodeId"`
	APISlug       string  `json:"apiSlug"`
	APIName       string  `json:"apiName"`

	path  string
	token string
}

func parseGlobalFlags(args []string) (GlobalFlags, []string, error) {
	var flags GlobalFlags
	var rest []string
	seenCommand := false

	for i := 0; i < len(args); i++ {
		arg := args[i]
		if arg == "--" {
			rest = append(rest, args[i+1:]...)
			break
		}
		if !seenCommand && !strings.HasPrefix(arg, "-") {
			rest = append(rest, arg)
			seenCommand = true
			continue
		}
		name, inline, hasInline := splitFlag(arg)
		switch name {
		case "--config":
			value, next, err := flagValue(name, inline, hasInline, args, i)
			if err != nil {
				return flags, nil, err
			}
			flags.ConfigPath = value
			i = next
		case "--base-url":
			value, next, err := flagValue(name, inline, hasInline, args, i)
			if err != nil {
				return flags, nil, err
			}
			flags.BaseURL = value
			i = next
		case "--token-file":
			value, next, err := flagValue(name, inline, hasInline, args, i)
			if err != nil {
				return flags, nil, err
			}
			flags.TokenFile = value
			i = next
		case "--json", "--quiet", "--version", "--help", "-h":
			if !seenCommand {
				switch name {
				case "--json":
					flags.JSON = boolValue(inline, hasInline, true)
				case "--quiet":
					flags.Quiet = boolValue(inline, hasInline, true)
				case "--version":
					flags.ShowVersion = boolValue(inline, hasInline, true)
				default:
					flags.ShowHelp = boolValue(inline, hasInline, true)
				}
				continue
			}
			// After the command, keep --help for the subcommand so it can print
			// its own usage. Other global booleans are still consumed.
			if name == "--help" || name == "-h" {
				rest = append(rest, arg)
				continue
			}
			switch name {
			case "--json":
				flags.JSON = boolValue(inline, hasInline, true)
			case "--quiet":
				flags.Quiet = boolValue(inline, hasInline, true)
			case "--version":
				flags.ShowVersion = boolValue(inline, hasInline, true)
			}
		default:
			if !seenCommand {
				return flags, nil, usageErrorf("unknown flag %q before command", name)
			}
			rest = append(rest, arg)
		}
	}
	return flags, rest, nil
}

func splitFlag(arg string) (name, value string, hasValue bool) {
	if index := strings.IndexByte(arg, '='); index >= 0 {
		return arg[:index], arg[index+1:], true
	}
	return arg, "", false
}

func flagValue(name, inline string, hasInline bool, args []string, index int) (string, int, error) {
	if hasInline {
		if inline == "" {
			return "", index, usageErrorf("flag %s requires a value", name)
		}
		return inline, index, nil
	}
	if index+1 >= len(args) {
		return "", index, usageErrorf("flag %s requires a value", name)
	}
	return args[index+1], index + 1, nil
}

func boolValue(inline string, hasInline, fallback bool) bool {
	if !hasInline {
		return fallback
	}
	parsed, err := strconv.ParseBool(inline)
	if err != nil {
		return fallback
	}
	return parsed
}

// LoadConfig reads the optional JSON config. A missing file is not an error.
func LoadConfig(explicitPath string) (Config, string, error) {
	path := explicitPath
	if path == "" {
		path = os.Getenv("DOCFABRIC_CONFIG")
	}
	if path == "" {
		path = defaultConfigPath()
	}
	absolute, err := filepath.Abs(path)
	if err == nil {
		path = absolute
	}

	data, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return Config{}, path, nil
		}
		return Config{}, path, fmt.Errorf("read config %s: %w", path, err)
	}
	var cfg Config
	decoder := json.NewDecoder(strings.NewReader(string(data)))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&cfg); err != nil {
		return Config{}, path, fmt.Errorf("parse config %s: %w", path, err)
	}
	return cfg, path, nil
}

func defaultConfigPath() string {
	if dir := strings.TrimSpace(os.Getenv("XDG_CONFIG_HOME")); dir != "" {
		return filepath.Join(dir, "docfabric", "config.json")
	}
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		return filepath.Join(home, ".config", "docfabric", "config.json")
	}
	return "docfabric.json"
}

func resolveToken(flagTokenFile string, cfg Config, configPath string) (string, error) {
	if strings.TrimSpace(flagTokenFile) != "" {
		return readTokenFile(flagTokenFile)
	}
	if token := strings.TrimSpace(os.Getenv("DOCFABRIC_TOKEN")); token != "" {
		return token, nil
	}
	if strings.TrimSpace(cfg.TokenFile) != "" {
		path := cfg.TokenFile
		if !filepath.IsAbs(path) {
			path = filepath.Join(filepath.Dir(configPath), path)
		}
		return readTokenFile(path)
	}
	return "", nil
}

func readTokenFile(path string) (string, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return "", fmt.Errorf("read token file: %w", err)
	}
	token := strings.TrimSpace(string(data))
	if token == "" {
		return "", fmt.Errorf("token file %s is empty", path)
	}
	if strings.ContainsAny(token, "\r\n") {
		return "", fmt.Errorf("token file %s contains multiple lines", path)
	}
	return token, nil
}

// NormalizeBaseURL turns a deployment URL into a Core API root ending in
// /api/v1. It rejects credentials, query strings and fragments so a token can
// never be smuggled into the base URL.
func NormalizeBaseURL(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", fmt.Errorf("base URL is empty")
	}
	parsed, err := url.Parse(raw)
	if err != nil {
		return "", fmt.Errorf("invalid base URL: %w", err)
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return "", fmt.Errorf("base URL must use http or https")
	}
	if parsed.Host == "" {
		return "", fmt.Errorf("base URL must include a host")
	}
	if parsed.User != nil {
		return "", fmt.Errorf("base URL must not contain credentials")
	}
	if parsed.RawQuery != "" || parsed.Fragment != "" {
		return "", fmt.Errorf("base URL must not contain a query or fragment")
	}
	path := strings.TrimRight(parsed.Path, "/")
	if path == "" {
		path = "/api/v1"
	} else if !strings.HasSuffix(path, "/api/v1") {
		path += "/api/v1"
	}
	parsed.Path = path
	parsed.RawPath = ""
	return parsed.String(), nil
}

func (c Config) parentNodeID() string {
	if c.ParentNodeID == nil {
		return ""
	}
	return *c.ParentNodeID
}

func (c Config) defaultAudience() string {
	if strings.TrimSpace(c.Audience) == "" {
		return "Internal"
	}
	return c.Audience
}
