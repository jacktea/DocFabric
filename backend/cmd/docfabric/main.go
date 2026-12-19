package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
)

// version is injected with -ldflags "-X main.version=<sha>".
var version = "dev"

func main() {
	os.Exit(run(os.Args[1:], os.Stdin, os.Stdout, os.Stderr))
}

// run is the testable entry point. It never panics on user input and always
// returns one of the stable exit codes documented in docs/design/cli-and-ci-spec.md.
func run(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	flags, rest, err := parseGlobalFlags(args)
	if err != nil {
		fmt.Fprintf(stderr, "error: %s\n", err)
		return exitUsage
	}
	if flags.ShowVersion {
		fmt.Fprintf(stdout, "docfabric %s\n", version)
		return exitOK
	}
	if len(rest) == 0 {
		printGlobalHelp(stdout)
		return exitOK
	}

	command, commandArgs := rest[0], rest[1:]
	if flags.ShowHelp {
		printGlobalHelp(stdout)
		return exitOK
	}

	app := &App{
		Flags:  flags,
		Stdin:  stdin,
		Stdout: stdout,
		Stderr: stderr,
		Out:    &Printer{JSON: flags.JSON, Quiet: flags.Quiet, Out: stdout, Err: stderr},
	}
	if err := app.loadConfig(); err != nil {
		return app.reportError(err)
	}

	switch command {
	case "help":
		printGlobalHelp(stdout)
		return exitOK
	case "version":
		fmt.Fprintf(stdout, "docfabric %s\n", version)
		return exitOK
	case "api":
		return app.runAPI(commandArgs)
	case "doc":
		return app.runDoc(commandArgs)
	case "space":
		return app.runSpace(commandArgs)
	case "site":
		return app.runSite(commandArgs)
	case "asset":
		return app.runAsset(commandArgs)
	case "mcp":
		return app.runMCP(commandArgs)
	case "agent":
		return app.runAgent(commandArgs, defaultAgentRunner())
	default:
		return app.reportError(usageErrorf("unknown command %q; run 'docfabric help'", command))
	}
}

// App carries resolved global state into one command invocation.
type App struct {
	Flags          GlobalFlags
	Config         Config
	Stdin          io.Reader
	Stdout         io.Writer
	Stderr         io.Writer
	Out            *Printer
	Client         *Client
	AVIFTranscoder avifTranscoder
}

func (a *App) loadConfig() error {
	cfg, path, err := LoadConfig(a.Flags.ConfigPath)
	if err != nil {
		return usageErrorf("%s", err)
	}
	a.Config = cfg
	a.Config.path = path

	baseURL := firstNonEmpty(a.Flags.BaseURL, os.Getenv("DOCFABRIC_BASE_URL"), cfg.BaseURL)
	if baseURL != "" {
		normalized, err := NormalizeBaseURL(baseURL)
		if err != nil {
			return usageErrorf("%s", err)
		}
		a.Config.BaseURL = normalized
	}

	token, err := resolveToken(a.Flags.TokenFile, cfg, path)
	if err != nil {
		return usageErrorf("%s", err)
	}
	a.Config.token = token
	return nil
}

func (a *App) requireClient() (*Client, error) {
	if a.Client != nil {
		return a.Client, nil
	}
	if a.Config.BaseURL == "" {
		return nil, usageErrorf("base URL is required: pass --base-url or set DOCFABRIC_BASE_URL")
	}
	a.Client = NewClient(a.Config.BaseURL, a.Config.token, version)
	return a.Client, nil
}

func (a *App) requireToken() error {
	if a.Config.token == "" {
		return usageErrorf("API token is required: set DOCFABRIC_TOKEN or pass --token-file")
	}
	return nil
}

func (a *App) reportError(err error) int {
	code := ExitCode(err)
	if a.Out.JSON {
		_ = a.Out.JSONResult(map[string]any{
			"ok":    false,
			"error": ErrorObject(err),
		})
	} else {
		fmt.Fprintf(a.Stderr, "error: %s\n", err.Error())
		var apiErr *APIError
		if errors.As(err, &apiErr) {
			for _, field := range apiErr.FieldErrors {
				fmt.Fprintf(a.Stderr, "  %s: %s\n", field.Path, field.Message)
			}
			if apiErr.TraceID != "" {
				fmt.Fprintf(a.Stderr, "  traceId: %s\n", apiErr.TraceID)
			}
		}
	}
	return code
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return strings.TrimSpace(value)
		}
	}
	return ""
}

func printGlobalHelp(w io.Writer) {
	fmt.Fprint(w, `docfabric — DocFabric command line client

Usage:
  docfabric [global flags] <command> [command flags]

Commands:
  api push      import one OpenAPI document as an API definition revision
  doc sync      import Markdown or ZIP content into Space drafts
  doc export    export one Document as a native .dfpkg package
  doc import    preview and apply a native .dfpkg overwrite to one Document
  space export  export a Space/subtree as a native .dfpkg package
  space import  import a native .dfpkg into an existing or new Space
  site build    create a candidate Publication build and wait for it
  asset upload  upload one local image or PDF into a Project Asset library
  mcp           bridge a remote MCP HTTP endpoint to local stdio
  agent         install the DocFabric Agent Skill and register the MCP bridge
                (agent install | doctor | uninstall)
  version       print the CLI version
  help          print this help

Global flags:
  --config <path>       configuration file (default: XDG config path)
  --base-url <url>      Core base URL (env DOCFABRIC_BASE_URL)
  --token-file <path>   file containing a Bearer API token
  --json                emit one JSON result document on stdout
  --quiet               suppress progress output
  --version             print the version and exit
  --help                print help and exit

Environment:
  DOCFABRIC_CONFIG, DOCFABRIC_BASE_URL, DOCFABRIC_TOKEN

Exit codes:
  0 success, 1 runtime failure, 2 usage/config, 3 validation rejected,
  4 auth failure, 5 conflict/precondition, 6 async wait timeout
`)
}

func (a *App) runAPI(args []string) int {
	if len(args) == 0 {
		return a.reportError(usageErrorf("usage: docfabric api push [flags]"))
	}
	switch args[0] {
	case "push":
		return a.runAPIPush(args[1:])
	case "help", "--help", "-h":
		fmt.Fprint(a.Stdout, "usage: docfabric api push --file openapi.yaml --project <id> (--api-definition <id> | --slug <slug>) [--create] [--preflight-only]\n")
		return exitOK
	default:
		return a.reportError(usageErrorf("unknown api command %q; only 'push' is supported", args[0]))
	}
}

func (a *App) runDoc(args []string) int {
	if len(args) == 0 {
		return a.reportError(usageErrorf("usage: docfabric doc <sync|export|import> [flags]"))
	}
	switch args[0] {
	case "sync":
		return a.runDocSync(args[1:])
	case "export":
		return a.runDocExport(args[1:])
	case "import":
		return a.runDocImport(args[1:])
	case "help", "--help", "-h":
		fmt.Fprint(a.Stdout, docUsage)
		return exitOK
	default:
		return a.reportError(usageErrorf("unknown doc command %q; supported commands are sync, export and import", args[0]))
	}
}

func (a *App) runSpace(args []string) int {
	if len(args) == 0 {
		return a.reportError(usageErrorf("usage: docfabric space <export|import> [flags]"))
	}
	switch args[0] {
	case "export":
		return a.runSpaceExport(args[1:])
	case "import":
		return a.runSpaceImport(args[1:])
	case "help", "--help", "-h":
		fmt.Fprint(a.Stdout, spaceUsage)
		return exitOK
	default:
		return a.reportError(usageErrorf("unknown space command %q; supported commands are export and import", args[0]))
	}
}

func (a *App) runMCP(args []string) int {
	return a.runMCPBridge(args)
}

func (a *App) runAsset(args []string) int {
	if len(args) == 0 {
		return a.reportError(usageErrorf("usage: docfabric asset upload <file-path> [flags]"))
	}
	switch args[0] {
	case "upload":
		return a.runAssetUpload(args[1:])
	case "help", "--help", "-h":
		fmt.Fprint(a.Stdout, assetUploadUsage)
		return exitOK
	default:
		return a.reportError(usageErrorf("unknown asset command %q; only 'upload' is supported", args[0]))
	}
}

func (a *App) runSite(args []string) int {
	if len(args) == 0 {
		return a.reportError(usageErrorf("usage: docfabric site build [flags]"))
	}
	switch args[0] {
	case "build":
		return a.runSiteBuild(args[1:])
	case "help", "--help", "-h":
		fmt.Fprint(a.Stdout, siteBuildUsage)
		return exitOK
	default:
		return a.reportError(usageErrorf("unknown site command %q; only 'build' is supported", args[0]))
	}
}
