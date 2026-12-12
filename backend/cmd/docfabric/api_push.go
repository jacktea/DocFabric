package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"unicode/utf8"
)

const maxOpenAPIBytes = 8 * 1024 * 1024

type apiDefinition struct {
	ID   string `json:"apiDefinitionId"`
	Slug string `json:"slug"`
	Name string `json:"name"`
}

type apiDefinitionList struct {
	Items      []apiDefinition `json:"items"`
	NextCursor *string         `json:"nextCursor"`
	Total      *int            `json:"total"`
}

type validationPayload struct {
	State           string       `json:"state"`
	ErrorCount      int          `json:"errorCount"`
	WarningCount    int          `json:"warningCount"`
	SuggestionCount int          `json:"suggestionCount"`
	Diagnostics     []Diagnostic `json:"diagnostics"`
}

type preflightPayload struct {
	SourceFormat   string            `json:"sourceFormat"`
	ByteSize       int64             `json:"byteSize"`
	Sha256         string            `json:"sha256"`
	APIVersion     *string           `json:"apiVersion"`
	OpenAPIVersion *string           `json:"openapiVersion"`
	Stats          map[string]any    `json:"stats"`
	Validation     validationPayload `json:"validation"`
	Blocking       int               `json:"blocking"`
	CanImport      bool              `json:"canImport"`
	NextRevision   int               `json:"nextRevision"`
	Comparison     map[string]any    `json:"comparison"`
}

type revisionPayload struct {
	APIDefinitionID string            `json:"apiDefinitionId"`
	Revision        int               `json:"revision"`
	APIVersion      string            `json:"apiVersion"`
	OpenAPIVersion  string            `json:"openapiVersion"`
	SourceFormat    string            `json:"sourceFormat"`
	Sha256          string            `json:"sha256"`
	ByteSize        int64             `json:"byteSize"`
	Validation      validationPayload `json:"validation"`
}

func (a *App) runAPIPush(args []string) int {
	flags := flag.NewFlagSet("api push", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	file := flags.String("file", "openapi.yaml", "OpenAPI document to import")
	project := flags.String("project", "", "Project ID")
	apiDefinitionID := flags.String("api-definition", "", "API definition ID")
	slug := flags.String("slug", "", "API definition slug")
	name := flags.String("name", "", "API definition display name when creating")
	create := flags.Bool("create", false, "create the API definition identity when the slug is absent")
	preflightOnly := flags.Bool("preflight-only", false, "validate without importing a revision")
	idempotencyKey := flags.String("idempotency-key", "", "fixed Idempotency-Key")

	if err := flags.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			fmt.Fprint(a.Stdout, apiPushUsage)
			return exitOK
		}
		return a.reportError(usageErrorf("%s", err))
	}
	if flags.NArg() > 0 {
		return a.reportError(usageErrorf("unexpected arguments: %s", strings.Join(flags.Args(), " ")))
	}

	projectID := firstNonEmpty(*project, a.Config.ProjectID)
	resolvedSlug := firstNonEmpty(*slug, a.Config.APISlug)
	displayName := firstNonEmpty(*name, a.Config.APIName, resolvedSlug)
	resolvedID := strings.TrimSpace(*apiDefinitionID)

	if resolvedID != "" && resolvedSlug != "" {
		return a.reportError(usageErrorf("pass either --api-definition or --slug, not both"))
	}
	if resolvedID != "" && *create {
		return a.reportError(usageErrorf("--create cannot be combined with --api-definition"))
	}
	if resolvedID == "" {
		if projectID == "" {
			return a.reportError(usageErrorf("--project is required when resolving by slug"))
		}
		if resolvedSlug == "" {
			return a.reportError(usageErrorf("one of --api-definition or --slug is required"))
		}
	}
	if err := a.requireToken(); err != nil {
		return a.reportError(err)
	}
	client, err := a.requireClient()
	if err != nil {
		return a.reportError(err)
	}

	data, err := os.ReadFile(*file)
	if err != nil {
		return a.reportError(usageErrorf("read %s: %v", *file, err))
	}
	if len(data) == 0 {
		return a.reportError(usageErrorf("%s is empty", *file))
	}
	if len(data) > maxOpenAPIBytes {
		return a.reportError(usageErrorf("%s exceeds the 8 MiB OpenAPI limit", *file))
	}
	if !utf8.Valid(data) {
		return a.reportError(usageErrorf("%s is not valid UTF-8", *file))
	}
	sum := sha256.Sum256(data)
	sha := hex.EncodeToString(sum[:])

	ctx := context.Background()
	createdIdentity := false
	if resolvedID == "" {
		found, err := findAPIDefinition(ctx, client, projectID, resolvedSlug)
		if err != nil {
			return a.reportError(err)
		}
		if found != nil {
			resolvedID = found.ID
		} else if *create {
			created, err := createAPIDefinition(ctx, client, projectID, resolvedSlug, displayName)
			if err != nil {
				return a.reportError(err)
			}
			resolvedID = created.ID
			createdIdentity = true
			a.Out.Info("api push: created API definition %q (%s)", displayName, resolvedID)
		} else {
			return a.reportError(usageErrorf("API definition %q not found in project %s; pass --create to create it", resolvedSlug, projectID))
		}
	}

	var preflight preflightPayload
	preflightPath := fmt.Sprintf("/api-definitions/%s/revisions/preflight", url.PathEscape(resolvedID))
	if _, body, err := client.DoJSON(ctx, http.MethodPost, preflightPath, map[string]string{"document": string(data)}, nil); err != nil {
		return a.reportError(err)
	} else if err := json.Unmarshal(body, &preflight); err != nil {
		return a.reportError(fmt.Errorf("decode preflight response: %w", err))
	}
	if !preflight.CanImport {
		diagnostics := preflight.Validation.Diagnostics
		if !a.Out.JSON {
			printDiagnostics(a.Stderr, diagnostics)
		}
		return a.reportError(exitWith(exitValidation, &validationError{
			message:     fmt.Sprintf("OpenAPI document is blocked by %d blocking finding(s)", preflight.Blocking),
			diagnostics: diagnostics,
		}))
	}
	if *preflightOnly {
		result := map[string]any{
			"ok":                 true,
			"command":            "api.push",
			"apiDefinitionId":    resolvedID,
			"createdIdentity":    createdIdentity,
			"preflightOnly":      true,
			"nextRevision":       preflight.NextRevision,
			"sourceFormat":       preflight.SourceFormat,
			"byteSize":           preflight.ByteSize,
			"sha256":             preflight.Sha256,
			"apiVersion":         preflight.APIVersion,
			"openapiVersion":     preflight.OpenAPIVersion,
			"validation":         preflight.Validation,
			"blocking":           preflight.Blocking,
			"comparison":         preflight.Comparison,
			"stats":              preflight.Stats,
			"publicationTouched": false,
		}
		if a.Out.JSON {
			if err := a.Out.JSONResult(result); err != nil {
				return a.reportError(err)
			}
		} else {
			printPreflight(a.Out, resolvedID, sha, preflight)
		}
		return exitOK
	}

	key := strings.TrimSpace(*idempotencyKey)
	if key == "" {
		key = newUUID()
	}
	importPath := fmt.Sprintf("/api-definitions/%s/revisions", url.PathEscape(resolvedID))
	var revision revisionPayload
	if _, body, err := client.DoJSON(ctx, http.MethodPost, importPath, map[string]string{"document": string(data)}, map[string]string{"Idempotency-Key": key}); err != nil {
		return a.reportError(err)
	} else if err := json.Unmarshal(body, &revision); err != nil {
		return a.reportError(fmt.Errorf("decode revision response: %w", err))
	}

	result := map[string]any{
		"ok":                 true,
		"command":            "api.push",
		"apiDefinitionId":    resolvedID,
		"createdIdentity":    createdIdentity,
		"preflightOnly":      false,
		"revision":           revision.Revision,
		"sourceFormat":       revision.SourceFormat,
		"byteSize":           revision.ByteSize,
		"sha256":             revision.Sha256,
		"apiVersion":         revision.APIVersion,
		"openapiVersion":     revision.OpenAPIVersion,
		"validation":         revision.Validation,
		"publicationTouched": false,
	}
	if a.Out.JSON {
		if err := a.Out.JSONResult(result); err != nil {
			return a.reportError(err)
		}
		return exitOK
	}
	a.Out.Info("api push: imported revision %d for API definition %s", revision.Revision, resolvedID)
	a.Out.Info("  openapi:   %s", revision.OpenAPIVersion)
	a.Out.Info("  version:   %s", revision.APIVersion)
	a.Out.Info("  sha256:    %s", revision.Sha256)
	a.Out.Info("  validation: %s (%d errors, %d warnings, %d suggestions)",
		revision.Validation.State, revision.Validation.ErrorCount, revision.Validation.WarningCount, revision.Validation.SuggestionCount)
	a.Out.Info("  bytes:     %d", revision.ByteSize)
	a.Out.Info("  note:      revision imported; no publication or activation was changed")
	return exitOK
}

func findAPIDefinition(ctx context.Context, client *Client, projectID, slug string) (*apiDefinition, error) {
	basePath := fmt.Sprintf("/projects/%s/api-definitions?lifecycle=active&limit=%d", url.PathEscape(projectID), cliListPageSize)
	var found *apiDefinition
	err := walkListPages(ctx, client, basePath, func(body []byte) ([]apiDefinition, *string, *int, error) {
		var list apiDefinitionList
		if err := json.Unmarshal(body, &list); err != nil {
			return nil, nil, nil, fmt.Errorf("decode API definition list: %w", err)
		}
		return list.Items, list.NextCursor, list.Total, nil
	}, func(items []apiDefinition) (bool, error) {
		for index := range items {
			if items[index].Slug == slug {
				found = &items[index]
				return true, nil
			}
		}
		return false, nil
	})
	if err != nil {
		// A truncated traversal must fail loudly: returning "not found" here
		// would make --create insert a duplicate identity for an existing slug.
		return nil, fmt.Errorf("resolve API definition %q: %w", slug, err)
	}
	return found, nil
}

func createAPIDefinition(ctx context.Context, client *Client, projectID, slug, name string) (*apiDefinition, error) {
	body := map[string]string{"slug": slug, "name": name}
	path := fmt.Sprintf("/projects/%s/api-definitions", url.PathEscape(projectID))
	var created apiDefinition
	if _, response, err := client.DoJSON(ctx, http.MethodPost, path, body, map[string]string{"Idempotency-Key": newUUID()}); err != nil {
		return nil, err
	} else if err := json.Unmarshal(response, &created); err != nil {
		return nil, fmt.Errorf("decode created API definition: %w", err)
	}
	return &created, nil
}

func printDiagnostics(w io.Writer, diagnostics []Diagnostic) {
	for _, diagnostic := range diagnostics {
		location := diagnostic.Path
		if diagnostic.Line > 0 {
			location = fmt.Sprintf("%s:%d:%d", diagnostic.Path, diagnostic.Line, diagnostic.Column)
		}
		fmt.Fprintf(w, "  %s: %s\n", location, diagnostic.Message)
	}
}

func printPreflight(w *Printer, apiDefinitionID, sha string, preflight preflightPayload) {
	version := ""
	if preflight.APIVersion != nil {
		version = *preflight.APIVersion
	}
	openapi := ""
	if preflight.OpenAPIVersion != nil {
		openapi = *preflight.OpenAPIVersion
	}
	w.Info("api push: preflight API definition %s", apiDefinitionID)
	w.Info("  source:    %s", preflight.SourceFormat)
	w.Info("  openapi:   %s", openapi)
	w.Info("  version:   %s", version)
	w.Info("  sha256:    %s", sha)
	w.Info("  validation: %s (%d errors, %d warnings, %d suggestions)",
		preflight.Validation.State, preflight.Validation.ErrorCount, preflight.Validation.WarningCount, preflight.Validation.SuggestionCount)
	w.Info("  bytes:     %d", preflight.ByteSize)
	w.Info("  nextRevision: %d", preflight.NextRevision)
	w.Info("  note:      read-only preflight; nothing was written")
}

const apiPushUsage = `usage: docfabric api push [flags]

flags:
  --file <path>              OpenAPI document (default openapi.yaml)
  --project <id>             Project ID (required when resolving by slug)
  --api-definition <id>      API definition ID
  --slug <slug>              API definition slug
  --name <name>              display name when creating the identity
  --create                   create the identity when the slug is absent
  --preflight-only           validate without importing a revision
  --idempotency-key <key>    fixed Idempotency-Key for the import
  --help                     print this help
`
