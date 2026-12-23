package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

type nativeMissingSnippet struct {
	OriginalID string   `json:"originalId"`
	Name       string   `json:"name"`
	Revision   int      `json:"revision"`
	Locales    []string `json:"locales"`
}

type nativeResourceSummary struct {
	AssetsReused    int `json:"assetsReused"`
	AssetsCreated   int `json:"assetsCreated"`
	DrawingsReused  int `json:"drawingsReused"`
	DrawingsCreated int `json:"drawingsCreated"`
	SnippetsReused  int `json:"snippetsReused"`
	SnippetsCreated int `json:"snippetsCreated"`
}

type nativeSlugAdjustment struct {
	Kind         string `json:"kind"`
	OriginalSlug string `json:"originalSlug"`
	ResolvedSlug string `json:"resolvedSlug"`
}

type nativeSpaceSummary struct {
	Name            string  `json:"name"`
	RequestedSlug   string  `json:"requestedSlug"`
	ResolvedSlug    string  `json:"resolvedSlug"`
	DefaultAudience string  `json:"defaultAudience"`
	DefaultLocale   *string `json:"defaultLocale"`
}

type nativePackagePreview struct {
	Mode                        string                 `json:"mode"`
	State                       string                 `json:"state"`
	Format                      string                 `json:"format"`
	Kind                        string                 `json:"kind"`
	Scope                       string                 `json:"scope"`
	ContentMode                 string                 `json:"contentMode"`
	Locales                     []string               `json:"locales"`
	SpaceSummary                *nativeSpaceSummary    `json:"spaceSummary"`
	DocumentCount               int                    `json:"documentCount"`
	FileCount                   *int                   `json:"fileCount,omitempty"`
	BoardCount                  *int                   `json:"boardCount,omitempty"`
	VariantCount                int                    `json:"variantCount"`
	FolderCount                 int                    `json:"folderCount"`
	Resources                   nativeResourceSummary  `json:"resources"`
	MissingSnippets             []nativeMissingSnippet `json:"missingSnippets"`
	RequiresReviewerForSnippets bool                   `json:"requiresReviewerForSnippets"`
	SlugAdjustments             []nativeSlugAdjustment `json:"slugAdjustments"`
	Warnings                    []importWarning        `json:"warnings"`
	BlockingErrors              []importBlockingError  `json:"blockingErrors"`
	SourceSha256                string                 `json:"sourceSha256"`
	ByteSize                    int64                  `json:"byteSize"`
	PreviewJobID                *string                `json:"previewJobId"`
	ExpiresAt                   *string                `json:"expiresAt"`
}

type documentNativePreview struct {
	DocumentID                  string            `json:"documentId"`
	DocumentKind                string            `json:"documentKind,omitempty"`
	FormatVersion               *int              `json:"formatVersion,omitempty"`
	OriginalFilename            *string           `json:"originalFilename,omitempty"`
	Locale                      string            `json:"locale"`
	Format                      string            `json:"format"`
	SuggestedTitle              string            `json:"suggestedTitle"`
	SourceSha256                string            `json:"sourceSha256"`
	ByteSize                    int64             `json:"byteSize"`
	WorkingCopyVersion          string            `json:"workingCopyVersion"`
	Warnings                    []importWarning   `json:"warnings"`
	Images                      []json.RawMessage `json:"images"`
	RequiresReviewerForSnippets bool              `json:"requiresReviewerForSnippets"`
	NativeVariants              []struct {
		Locale         string `json:"locale"`
		Title          string `json:"title"`
		ExistsInTarget bool   `json:"existsInTarget"`
	} `json:"nativeVariants"`
}

func parseLocaleFlags(values ...string) ([]string, error) {
	seen := map[string]bool{}
	out := []string{}
	for _, value := range values {
		for _, raw := range strings.Split(value, ",") {
			trimmed := strings.TrimSpace(raw)
			if trimmed == "" {
				continue
			}
			key := strings.ToLower(trimmed)
			if seen[key] {
				continue
			}
			if strings.ContainsAny(trimmed, " \t\r\n/") {
				return nil, usageErrorf("invalid locale %q", trimmed)
			}
			seen[key] = true
			out = append(out, trimmed)
		}
	}
	return out, nil
}

func nativePackageFileInfo(filePath string) (fileName, digest string, size int64, err error) {
	trimmed := strings.TrimSpace(filePath)
	if trimmed == "" {
		return "", "", 0, usageErrorf("--file is required")
	}
	info, statErr := os.Stat(trimmed)
	if statErr != nil {
		return "", "", 0, usageErrorf("read %s: %v", trimmed, statErr)
	}
	if !info.Mode().IsRegular() {
		return "", "", 0, usageErrorf("%s is not a regular file", trimmed)
	}
	if info.Size() == 0 {
		return "", "", 0, usageErrorf("%s is empty", trimmed)
	}
	if strings.ToLower(filepath.Ext(trimmed)) != ".dfpkg" {
		return "", "", 0, usageErrorf("%s is not a .dfpkg file", trimmed)
	}
	sha, hashErr := hashFileSHA256(trimmed)
	if hashErr != nil {
		return "", "", 0, usageErrorf("read %s: %v", trimmed, hashErr)
	}
	return filepath.Base(trimmed), sha, info.Size(), nil
}

func streamMultipartUpload(ctx context.Context, client *Client, endpoint string, fields [][2]string, fileField, fileName, filePath string, headers map[string]string) (*http.Response, []byte, error) {
	if filePath == "" {
		body, contentType, err := buildMultipart(fields, "", "", nil)
		if err != nil {
			return nil, nil, err
		}
		return client.DoMultipart(ctx, endpoint, body, contentType, headers)
	}
	pr, pw := io.Pipe()
	writer := multipart.NewWriter(pw)
	contentType := writer.FormDataContentType()
	pipeDone := make(chan struct{})
	go func() {
		defer close(pipeDone)
		writeErr := func() error {
			for _, field := range fields {
				if err := writer.WriteField(field[0], field[1]); err != nil {
					return fmt.Errorf("write multipart field %s: %w", field[0], err)
				}
			}
			part, err := writer.CreateFormFile(fileField, fileName)
			if err != nil {
				return fmt.Errorf("create multipart file: %w", err)
			}
			src, err := os.Open(filePath)
			if err != nil {
				return fmt.Errorf("open %s: %w", filePath, err)
			}
			_, copyErr := io.Copy(part, src)
			closeErr := src.Close()
			if copyErr != nil {
				return fmt.Errorf("stream multipart file: %w", copyErr)
			}
			if closeErr != nil {
				return fmt.Errorf("close %s: %w", filePath, closeErr)
			}
			if err := writer.Close(); err != nil {
				return fmt.Errorf("close multipart body: %w", err)
			}
			return nil
		}()
		_ = pw.CloseWithError(writeErr)
	}()
	resp, data, err := client.DoMultipartStream(ctx, endpoint, pr, contentType, headers)
	_ = pr.Close()
	<-pipeDone
	return resp, data, err
}

func streamToFile(ctx context.Context, client *Client, method, endpoint string, payload []byte, contentType string, headers map[string]string, output string) (int64, http.Header, error) {
	if strings.TrimSpace(output) == "" {
		return 0, nil, usageErrorf("--output is required")
	}
	file, err := os.OpenFile(output, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return 0, nil, usageErrorf("open output %s: %v", output, err)
	}
	var body io.Reader
	if payload != nil {
		body = bytes.NewReader(payload)
	}
	_, header, written, copyErr := client.DoStreamDownload(ctx, method, endpoint, body, contentType, headers, file)
	if copyErr != nil {
		_ = file.Close()
		_ = os.Remove(output)
		return 0, nil, copyErr
	}
	if closeErr := file.Close(); closeErr != nil {
		_ = os.Remove(output)
		return 0, nil, fmt.Errorf("flush output %s: %w", output, closeErr)
	}
	return written, header, nil
}

func downloadToFile(ctx context.Context, client *Client, endpoint, output string) (int64, http.Header, error) {
	return streamToFile(ctx, client, http.MethodGet, endpoint, nil, "", nil, output)
}

func decodeExportWarnings(header http.Header) []string {
	raw := strings.TrimSpace(header.Get("X-DocFabric-Export-Warnings"))
	if raw == "" {
		return []string{}
	}
	var warnings []string
	if json.Unmarshal([]byte(raw), &warnings) != nil {
		return []string{}
	}
	return warnings
}

func (a *App) confirm(prompt string, yes bool) error {
	if yes {
		return nil
	}
	fmt.Fprintf(a.Stderr, "%s [y/N]: ", prompt)
	scanner := bufio.NewScanner(a.Stdin)
	if !scanner.Scan() {
		return usageErrorf("confirmation required; pass --yes to continue")
	}
	answer := strings.ToLower(strings.TrimSpace(scanner.Text()))
	if answer == "y" || answer == "yes" {
		return nil
	}
	return usageErrorf("aborted: confirmation declined; pass --yes to continue non-interactively")
}

func nativePreviewSummary(preview nativePackagePreview) map[string]any {
	previewID := ""
	if preview.PreviewJobID != nil {
		previewID = *preview.PreviewJobID
	}
	expiresAt := ""
	if preview.ExpiresAt != nil {
		expiresAt = *preview.ExpiresAt
	}
	spaceSummary := map[string]any(nil)
	if preview.SpaceSummary != nil {
		spaceSummary = map[string]any{
			"name":            preview.SpaceSummary.Name,
			"requestedSlug":   preview.SpaceSummary.RequestedSlug,
			"resolvedSlug":    preview.SpaceSummary.ResolvedSlug,
			"defaultAudience": preview.SpaceSummary.DefaultAudience,
			"defaultLocale":   preview.SpaceSummary.DefaultLocale,
		}
	}
	summary := map[string]any{
		"mode":                        preview.Mode,
		"format":                      preview.Format,
		"state":                       preview.State,
		"kind":                        preview.Kind,
		"scope":                       preview.Scope,
		"contentMode":                 preview.ContentMode,
		"locales":                     preview.Locales,
		"spaceSummary":                spaceSummary,
		"documentCount":               preview.DocumentCount,
		"variantCount":                preview.VariantCount,
		"folderCount":                 preview.FolderCount,
		"resources":                   preview.Resources,
		"missingSnippets":             preview.MissingSnippets,
		"requiresReviewerForSnippets": preview.RequiresReviewerForSnippets,
		"slugAdjustments":             preview.SlugAdjustments,
		"warnings":                    preview.Warnings,
		"blockingErrors":              preview.BlockingErrors,
		"sourceSha256":                preview.SourceSha256,
		"byteSize":                    preview.ByteSize,
		"previewJobId":                previewID,
		"expiresAt":                   expiresAt,
	}
	if preview.FileCount != nil {
		summary["fileCount"] = *preview.FileCount
	}
	if preview.BoardCount != nil {
		summary["boardCount"] = *preview.BoardCount
	}
	return summary
}

func (a *App) runDocExport(args []string) int {
	flags := flag.NewFlagSet("doc export", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	doc := flags.String("doc", "", "Document ID")
	format := flags.String("format", "native", "export format (native)")
	output := flags.String("output", "", "output .dfpkg file path")
	locale := flags.String("locale", "", "comma-separated locale filter (default all)")
	localesFlag := flags.String("locales", "", "comma-separated locale filter (alias)")
	source := flags.String("source", "working_copy", "working_copy or approved")

	positionals, err := parseInterspersed(flags, args)
	if err != nil {
		if errors.Is(err, flag.ErrHelp) {
			fmt.Fprint(a.Stdout, docExportUsage)
			return exitOK
		}
		return a.reportError(usageErrorf("%s", err))
	}
	if len(positionals) != 0 {
		return a.reportError(usageErrorf("unexpected arguments: %s", strings.Join(positionals, " ")))
	}
	docID := strings.TrimSpace(*doc)
	if docID == "" {
		return a.reportError(usageErrorf("--doc is required"))
	}
	formatValue := strings.ToLower(strings.TrimSpace(*format))
	if formatValue != "native" && formatValue != "native_package" {
		return a.reportError(usageErrorf("--format must be native"))
	}
	if strings.TrimSpace(*output) == "" {
		return a.reportError(usageErrorf("--output is required"))
	}
	sourceValue := strings.TrimSpace(*source)
	if sourceValue != "working_copy" && sourceValue != "approved" {
		return a.reportError(usageErrorf("--source must be working_copy or approved"))
	}
	locales, err := parseLocaleFlags(*locale, *localesFlag)
	if err != nil {
		return a.reportError(err)
	}
	if err := a.requireToken(); err != nil {
		return a.reportError(err)
	}
	client, err := a.requireClient()
	if err != nil {
		return a.reportError(err)
	}

	body := map[string]any{
		"format":   "native_package",
		"source":   sourceValue,
		"revision": nil,
	}
	if len(locales) > 0 {
		body["locales"] = locales
	}
	payload, err := json.Marshal(body)
	if err != nil {
		return a.reportError(fmt.Errorf("encode export request: %w", err))
	}
	ctx := context.Background()
	endpoint := fmt.Sprintf("/documents/%s/export", url.PathEscape(docID))
	written, header, err := streamToFile(ctx, client, http.MethodPost, endpoint, payload, "application/json", nil, *output)
	if err != nil {
		return a.reportError(err)
	}
	warnings := decodeExportWarnings(header)
	mediaType := strings.TrimSpace(strings.Split(header.Get("Content-Type"), ";")[0])
	if mediaType == "" {
		mediaType = "application/vnd.docfabric.package+zip"
	}
	if a.Out.JSON {
		_ = a.Out.JSONResult(map[string]any{
			"ok":         true,
			"command":    "doc.export",
			"documentId": docID,
			"format":     "native_package",
			"source":     sourceValue,
			"locales":    locales,
			"output":     *output,
			"bytes":      written,
			"mediaType":  mediaType,
			"warnings":   warnings,
		})
		return exitOK
	}
	a.Out.Info("doc export: wrote %s (%d bytes, %d warning(s))", *output, written, len(warnings))
	return exitOK
}

func (a *App) runDocImport(args []string) int {
	flags := flag.NewFlagSet("doc import", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	doc := flags.String("doc", "", "Document ID")
	file := flags.String("file", "", "source .dfpkg file")
	localesFlag := flags.String("locales", "", "comma-separated locales to overwrite/add")
	localeFlag := flags.String("locale", "", "comma-separated locales (alias)")
	ifMatch := flags.String("if-match", "", "strong If-Match ETag (default from preview)")
	snippetFallbackFlag := flags.String("snippet-fallback", "", "strict or inline_expand")
	yes := flags.Bool("yes", false, "confirm non-interactively")

	positionals, err := parseInterspersed(flags, args)
	if err != nil {
		if errors.Is(err, flag.ErrHelp) {
			fmt.Fprint(a.Stdout, docImportUsage)
			return exitOK
		}
		return a.reportError(usageErrorf("%s", err))
	}
	if len(positionals) != 0 {
		return a.reportError(usageErrorf("unexpected arguments: %s", strings.Join(positionals, " ")))
	}
	docID := strings.TrimSpace(*doc)
	if docID == "" {
		return a.reportError(usageErrorf("--doc is required"))
	}
	fileName, fileSHA, _, err := nativePackageFileInfo(*file)
	if err != nil {
		return a.reportError(err)
	}
	locales, err := parseLocaleFlags(*localeFlag, *localesFlag)
	if err != nil {
		return a.reportError(err)
	}
	fallback := strings.TrimSpace(*snippetFallbackFlag)
	fallbackSet := fallback != ""
	if fallback == "" {
		fallback = "strict"
	}
	if fallback != "strict" && fallback != "inline_expand" {
		return a.reportError(usageErrorf("--snippet-fallback must be strict or inline_expand"))
	}
	if err := a.requireToken(); err != nil {
		return a.reportError(err)
	}
	client, err := a.requireClient()
	if err != nil {
		return a.reportError(err)
	}

	previewLocale := firstNonEmpty(a.Config.Locale, "zh-CN")
	if len(locales) > 0 {
		previewLocale = locales[0]
	}
	ctx := context.Background()
	previewEndpoint := fmt.Sprintf("/documents/%s/import/preview?locale=%s",
		url.PathEscape(docID), url.QueryEscape(previewLocale))
	previewFields := [][2]string{{"fileName", fileName}}
	resp, responseBody, err := streamMultipartUpload(ctx, client, previewEndpoint, previewFields, "file", fileName, *file,
		map[string]string{"Idempotency-Key": newUUID()})
	if err != nil {
		return a.reportError(err)
	}
	var preview documentNativePreview
	if err := json.Unmarshal(responseBody, &preview); err != nil {
		return a.reportError(fmt.Errorf("decode import preview: %w", err))
	}
	previewETag := strings.TrimSpace(resp.Header.Get("ETag"))
	if previewETag == "" && preview.WorkingCopyVersion != "" {
		previewETag = strconv.Quote(preview.WorkingCopyVersion)
	}
	expectedETag := strings.TrimSpace(*ifMatch)
	if expectedETag == "" {
		expectedETag = previewETag
	}
	if expectedETag == "" {
		return a.reportError(fmt.Errorf("preview did not return an ETag; pass --if-match explicitly"))
	}
	isNonKdoc := preview.DocumentKind == "file" || preview.DocumentKind == "board"
	targetLocales := locales
	if !isNonKdoc && len(targetLocales) == 0 {
		if preview.Locale != "" {
			targetLocales = []string{preview.Locale}
		} else {
			targetLocales = []string{previewLocale}
		}
	}
	var prompt string
	if isNonKdoc {
		prompt = fmt.Sprintf("Apply native package %s (%s) to document %s as a new draft version?",
			fileName, preview.DocumentKind, docID)
	} else {
		prompt = fmt.Sprintf("Apply native package %s to document %s draft locales [%s]?",
			fileName, docID, strings.Join(targetLocales, ", "))
	}
	if err := a.confirm(prompt, *yes); err != nil {
		return a.reportError(err)
	}

	sourceSha := preview.SourceSha256
	if strings.TrimSpace(sourceSha) == "" {
		sourceSha = fileSHA
	}
	applyLocale := preview.Locale
	if strings.TrimSpace(applyLocale) == "" {
		applyLocale = previewLocale
	}
	applyFields := [][2]string{
		{"fileName", fileName},
		{"sourceSha256", sourceSha},
	}
	if fallbackSet {
		applyFields = append(applyFields, [2]string{"snippetFallbackMode", fallback})
	}
	if len(locales) > 0 {
		applyFields = append(applyFields, [2]string{"selectedLocales", strings.Join(locales, ",")})
	}
	applyEndpoint := fmt.Sprintf("/documents/%s/import/apply?locale=%s",
		url.PathEscape(docID), url.QueryEscape(applyLocale))
	_, applyBody, err := streamMultipartUpload(ctx, client, applyEndpoint, applyFields, "file", fileName, *file,
		map[string]string{
			"Idempotency-Key": newUUID(),
			"If-Match":        expectedETag,
		})
	if err != nil {
		return a.reportError(err)
	}
	var result map[string]any
	if err := json.Unmarshal(applyBody, &result); err != nil {
		return a.reportError(fmt.Errorf("decode import apply result: %w", err))
	}
	appliedLocales := targetLocales
	if isNonKdoc {
		appliedLocales = []string{}
	} else if raw, ok := result["appliedLocales"].([]any); ok && len(raw) > 0 {
		appliedLocales = make([]string, 0, len(raw))
		for _, item := range raw {
			if value, ok := item.(string); ok && value != "" {
				appliedLocales = append(appliedLocales, value)
			}
		}
	}
	docKind := preview.DocumentKind
	if v, ok := result["documentKind"].(string); ok && v != "" {
		docKind = v
	}
	if a.Out.JSON {
		previewMap := map[string]any{
			"format":                      preview.Format,
			"suggestedTitle":              preview.SuggestedTitle,
			"sourceSha256":                sourceSha,
			"byteSize":                    preview.ByteSize,
			"requiresReviewerForSnippets": preview.RequiresReviewerForSnippets,
			"warnings":                    preview.Warnings,
		}
		if preview.DocumentKind != "" {
			previewMap["documentKind"] = preview.DocumentKind
		}
		if preview.FormatVersion != nil {
			previewMap["formatVersion"] = *preview.FormatVersion
		}
		if preview.OriginalFilename != nil {
			previewMap["originalFilename"] = *preview.OriginalFilename
		}
		out := map[string]any{
			"ok":                  true,
			"command":             "doc.import",
			"documentId":          docID,
			"file":                fileName,
			"locales":             appliedLocales,
			"snippetFallbackMode": fallback,
			"preview":             previewMap,
			"result":              result,
		}
		if docKind != "" {
			out["documentKind"] = docKind
		}
		_ = a.Out.JSONResult(out)
		return exitOK
	}
	if isNonKdoc {
		verNote := ""
		if v, ok := result["fileVersion"].(float64); ok {
			verNote = fmt.Sprintf(", fileVersion: v%d", int(v))
		} else if v, ok := result["boardVersion"].(float64); ok {
			verNote = fmt.Sprintf(", boardVersion: v%d", int(v))
		}
		a.Out.Info("doc import: applied native package %s to %s document %s%s",
			fileName, docKind, docID, verNote)
		a.Out.Info("  note: draft version only; approval and live publication were not changed")
		return exitOK
	}
	a.Out.Info("doc import: applied native package %s to document %s (locales: %s)",
		fileName, docID, strings.Join(appliedLocales, ", "))
	a.Out.Info("  note: draft content only; no Revision, review or publication was created")
	return exitOK
}

func (a *App) runSpaceExport(args []string) int {
	flags := flag.NewFlagSet("space export", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	space := flags.String("space", "", "Space ID")
	format := flags.String("format", "native", "export format (native)")
	output := flags.String("output", "", "output .dfpkg file path")
	rootNode := flags.String("root-node", "", "optional subtree root node ID")
	locale := flags.String("locale", "", "comma-separated locale filter (default all)")
	localesFlag := flags.String("locales", "", "comma-separated locale filter (alias)")
	mode := flags.String("mode", "approved", "working_copy or approved")
	wait := flags.Bool("wait", false, "wait for the export job and download the artifact")
	timeout := flags.Duration("timeout", 10*time.Minute, "total job wait timeout")
	interval := flags.Duration("interval", 2*time.Second, "job poll interval")
	idempotencyKey := flags.String("idempotency-key", "", "fixed Idempotency-Key")

	positionals, err := parseInterspersed(flags, args)
	if err != nil {
		if errors.Is(err, flag.ErrHelp) {
			fmt.Fprint(a.Stdout, spaceExportUsage)
			return exitOK
		}
		return a.reportError(usageErrorf("%s", err))
	}
	if len(positionals) != 0 {
		return a.reportError(usageErrorf("unexpected arguments: %s", strings.Join(positionals, " ")))
	}
	spaceID := firstNonEmpty(*space, a.Config.SpaceID)
	if spaceID == "" {
		return a.reportError(usageErrorf("--space is required"))
	}
	formatValue := strings.ToLower(strings.TrimSpace(*format))
	if formatValue != "native" && formatValue != "native_package" {
		return a.reportError(usageErrorf("--format must be native"))
	}
	if strings.TrimSpace(*output) == "" {
		return a.reportError(usageErrorf("--output is required"))
	}
	modeValue := strings.TrimSpace(*mode)
	contentMode := ""
	switch modeValue {
	case "approved":
		contentMode = "approved"
	case "working_copy", "latest_draft":
		contentMode = "latest_draft"
	default:
		return a.reportError(usageErrorf("--mode must be working_copy or approved"))
	}
	locales, err := parseLocaleFlags(*locale, *localesFlag)
	if err != nil {
		return a.reportError(err)
	}
	if err := a.requireToken(); err != nil {
		return a.reportError(err)
	}
	client, err := a.requireClient()
	if err != nil {
		return a.reportError(err)
	}

	body := map[string]any{
		"format":      "native_package",
		"contentMode": contentMode,
		"rootNodeId":  nil,
		"pdfOptions":  nil,
	}
	if root := strings.TrimSpace(*rootNode); root != "" {
		body["rootNodeId"] = root
	}
	if len(locales) > 0 {
		body["locales"] = locales
	}
	key := firstNonEmpty(*idempotencyKey, newUUID())
	ctx := context.Background()
	endpoint := fmt.Sprintf("/spaces/%s/export-jobs", url.PathEscape(spaceID))
	_, responseBody, err := client.DoJSON(ctx, http.MethodPost, endpoint, body, map[string]string{"Idempotency-Key": key})
	if err != nil {
		return a.reportError(err)
	}
	var job transferJob
	if err := json.Unmarshal(responseBody, &job); err != nil {
		return a.reportError(fmt.Errorf("decode export job: %w", err))
	}
	if !*wait {
		if a.Out.JSON {
			_ = a.Out.JSONResult(map[string]any{
				"ok":      true,
				"command": "space.export",
				"spaceId": spaceID,
				"waited":  false,
				"job":     job,
			})
			return exitOK
		}
		a.Out.Info("space export: queued native package job %s (do not wait)", job.JobID)
		return exitOK
	}
	final, err := waitTransferJob(ctx, client, job.JobID, *timeout, *interval)
	if err != nil {
		return a.reportError(err)
	}
	if final.Status != "succeeded" {
		code, message := "", ""
		if final.ErrorCode != nil {
			code = *final.ErrorCode
		}
		if final.ErrorMessage != nil {
			message = *final.ErrorMessage
		}
		return a.reportError(exitWith(exitRuntime, fmt.Errorf("export job %s %s: %s %s", final.JobID, final.Status, code, message)))
	}
	if final.Artifact == nil {
		return a.reportError(fmt.Errorf("export job %s succeeded without an artifact", final.JobID))
	}
	artifactEndpoint := fmt.Sprintf("/transfer-jobs/%s/artifact", url.PathEscape(final.JobID))
	written, _, err := downloadToFile(ctx, client, artifactEndpoint, *output)
	if err != nil {
		return a.reportError(err)
	}
	if a.Out.JSON {
		_ = a.Out.JSONResult(map[string]any{
			"ok":      true,
			"command": "space.export",
			"spaceId": spaceID,
			"waited":  true,
			"output":  *output,
			"bytes":   written,
			"job":     final,
		})
		return exitOK
	}
	a.Out.Info("space export: downloaded %s (%d bytes, job %s)", *output, written, final.JobID)
	if final.SkippedNonKdocCount != nil && *final.SkippedNonKdocCount > 0 {
		a.Out.Info("  note: skipped %d non-KDoc document(s) (file/board)", *final.SkippedNonKdocCount)
	}
	return exitOK
}

func (a *App) runSpaceImport(args []string) int {
	flags := flag.NewFlagSet("space import", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	project := flags.String("project", "", "Project ID (required with --new-space)")
	space := flags.String("space", "", "existing target Space ID")
	file := flags.String("file", "", "source .dfpkg file")
	newSpace := flags.Bool("new-space", false, "create a new Space from the package")
	name := flags.String("name", "", "optional new Space name override")
	slug := flags.String("slug", "", "optional new Space slug override")
	parentNode := flags.String("parent-node", "", "optional parent node ID for existing Space import")
	assetFolder := flags.String("asset-folder", "", "optional Project asset folder for existing Space import")
	snippetFallbackFlag := flags.String("snippet-fallback", "", "strict or inline_expand")
	yes := flags.Bool("yes", false, "confirm non-interactively")
	wait := flags.Bool("wait", false, "wait for the async import job")
	timeout := flags.Duration("timeout", 10*time.Minute, "total job wait timeout")
	interval := flags.Duration("interval", 2*time.Second, "job poll interval")
	idempotencyKey := flags.String("idempotency-key", "", "fixed Idempotency-Key")

	positionals, err := parseInterspersed(flags, args)
	if err != nil {
		if errors.Is(err, flag.ErrHelp) {
			fmt.Fprint(a.Stdout, spaceImportUsage)
			return exitOK
		}
		return a.reportError(usageErrorf("%s", err))
	}
	if len(positionals) != 0 {
		return a.reportError(usageErrorf("unexpected arguments: %s", strings.Join(positionals, " ")))
	}
	projectID := firstNonEmpty(*project, a.Config.ProjectID)
	spaceID := strings.TrimSpace(*space)
	if !*newSpace {
		spaceID = firstNonEmpty(spaceID, a.Config.SpaceID)
	}
	if *newSpace && spaceID != "" {
		return a.reportError(usageErrorf("pass either --new-space or --space, not both"))
	}
	if !*newSpace && spaceID == "" {
		return a.reportError(usageErrorf("--new-space or --space is required"))
	}
	if *newSpace && projectID == "" {
		return a.reportError(usageErrorf("--project is required with --new-space"))
	}
	if *newSpace && strings.TrimSpace(*parentNode) != "" {
		return a.reportError(usageErrorf("--parent-node is only supported when importing into an existing --space"))
	}
	if *newSpace && strings.TrimSpace(*assetFolder) != "" {
		return a.reportError(usageErrorf("--asset-folder is only supported when importing into an existing --space"))
	}
	if !*newSpace && (strings.TrimSpace(*name) != "" || strings.TrimSpace(*slug) != "") {
		return a.reportError(usageErrorf("--name and --slug are only supported with --new-space"))
	}
	fileName, fileSHA, _, err := nativePackageFileInfo(*file)
	if err != nil {
		return a.reportError(err)
	}
	fallback := strings.TrimSpace(*snippetFallbackFlag)
	fallbackSet := fallback != ""
	if fallback == "" {
		fallback = "strict"
	}
	if fallback != "strict" && fallback != "inline_expand" {
		return a.reportError(usageErrorf("--snippet-fallback must be strict or inline_expand"))
	}
	if err := a.requireToken(); err != nil {
		return a.reportError(err)
	}
	client, err := a.requireClient()
	if err != nil {
		return a.reportError(err)
	}

	ctx := context.Background()
	previewEndpoint := ""
	if *newSpace {
		previewEndpoint = fmt.Sprintf("/projects/%s/spaces/import/preview", url.PathEscape(projectID))
	} else {
		previewEndpoint = fmt.Sprintf("/spaces/%s/import/preview", url.PathEscape(spaceID))
	}
	previewFields := [][2]string{
		{"fileName", fileName},
		{"contentSha256", fileSHA},
	}
	_, previewBody, err := streamMultipartUpload(ctx, client, previewEndpoint, previewFields, "file", fileName, *file,
		map[string]string{"Idempotency-Key": newUUID()})
	if err != nil {
		return a.reportError(err)
	}
	var preview nativePackagePreview
	if err := json.Unmarshal(previewBody, &preview); err != nil {
		return a.reportError(fmt.Errorf("decode import preview: %w", err))
	}
	blocked := preview.State == "blocked" || len(preview.BlockingErrors) > 0 ||
		preview.PreviewJobID == nil || strings.TrimSpace(*preview.PreviewJobID) == ""
	if blocked {
		if !a.Out.JSON {
			printBlockingErrors(a.Stderr, preview.BlockingErrors)
		}
		return a.reportError(exitWith(exitValidation, &validationError{
			message: fmt.Sprintf("native package preview is blocked by %d finding(s)", len(preview.BlockingErrors)),
			details: map[string]any{"blockingErrors": preview.BlockingErrors},
		}))
	}
	previewJobID := strings.TrimSpace(*preview.PreviewJobID)
	var prompt string
	targetName := strings.TrimSpace(*name)
	if targetName == "" && preview.SpaceSummary != nil {
		targetName = preview.SpaceSummary.Name
	}
	nonKdocSummary := ""
	parts := []string{}
	if preview.FileCount != nil && *preview.FileCount > 0 {
		parts = append(parts, fmt.Sprintf("%d file(s)", *preview.FileCount))
	}
	if preview.BoardCount != nil && *preview.BoardCount > 0 {
		parts = append(parts, fmt.Sprintf("%d board(s)", *preview.BoardCount))
	}
	if len(parts) > 0 {
		nonKdocSummary = " (including " + strings.Join(parts, ", ") + ")"
	}
	if *newSpace {
		if targetName == "" {
			targetName = fileName
		}
		prompt = fmt.Sprintf("Create a new Space %q in project %s and import %d document(s)%s from %s?",
			targetName, projectID, preview.DocumentCount, nonKdocSummary, fileName)
	} else {
		prompt = fmt.Sprintf("Import %d document(s)%s from %s into Space %s?",
			preview.DocumentCount, nonKdocSummary, fileName, spaceID)
	}
	if err := a.confirm(prompt, *yes); err != nil {
		return a.reportError(err)
	}
	key := firstNonEmpty(*idempotencyKey, newUUID())
	if *newSpace {
		commitBody := map[string]any{"previewJobId": previewJobID}
		if trimmed := strings.TrimSpace(*name); trimmed != "" {
			commitBody["name"] = trimmed
		}
		if trimmed := strings.TrimSpace(*slug); trimmed != "" {
			commitBody["slug"] = trimmed
		}
		if fallbackSet {
			commitBody["snippetFallbackMode"] = fallback
		}
		endpoint := fmt.Sprintf("/projects/%s/spaces/import/commit", url.PathEscape(projectID))
		_, responseBody, err := client.DoJSON(ctx, http.MethodPost, endpoint, commitBody, map[string]string{"Idempotency-Key": key})
		if err != nil {
			return a.reportError(err)
		}
		var job transferJob
		if err := json.Unmarshal(responseBody, &job); err != nil {
			return a.reportError(fmt.Errorf("decode import job: %w", err))
		}
		return a.finishSpaceImportJob(ctx, client, job, preview, "new_space", projectID, "", *wait, *timeout, *interval)
	}

	commitFields := [][2]string{
		{"source", "native_package_preview"},
		{"previewJobId", previewJobID},
	}
	if fallbackSet {
		commitFields = append(commitFields, [2]string{"snippetFallbackMode", fallback})
	}
	if trimmed := strings.TrimSpace(*parentNode); trimmed != "" {
		commitFields = append(commitFields, [2]string{"parentNodeId", trimmed})
	}
	if trimmed := strings.TrimSpace(*assetFolder); trimmed != "" {
		commitFields = append(commitFields, [2]string{"assetFolderId", trimmed})
	}
	body, contentType, err := buildMultipart(commitFields, "", "", nil)
	if err != nil {
		return a.reportError(err)
	}
	endpoint := fmt.Sprintf("/spaces/%s/import/commit", url.PathEscape(spaceID))
	commitResp, commitBody, err := client.DoMultipart(ctx, endpoint, body, contentType, map[string]string{"Idempotency-Key": key})
	if err != nil {
		return a.reportError(err)
	}
	if commitResp != nil && commitResp.StatusCode == http.StatusCreated {
		var document importedDocument
		if err := json.Unmarshal(commitBody, &document); err != nil {
			return a.reportError(fmt.Errorf("decode imported document: %w", err))
		}
		if a.Out.JSON {
			_ = a.Out.JSONResult(map[string]any{
				"ok":       true,
				"command":  "space.import",
				"mode":     "document",
				"spaceId":  spaceID,
				"waited":   false,
				"preview":  nativePreviewSummary(preview),
				"document": document,
			})
			return exitOK
		}
		kindLabel := ""
		if document.DocumentKind != "" {
			kindLabel = document.DocumentKind + " "
		}
		a.Out.Info("space import: imported native package %sdocument %s (%s)", kindLabel, document.DocumentID, document.Title)
		a.Out.Info("  note: draft only; no Revision, review or publication was created")
		return exitOK
	}
	var job transferJob
	if err := json.Unmarshal(commitBody, &job); err != nil {
		return a.reportError(fmt.Errorf("decode import job: %w", err))
	}
	return a.finishSpaceImportJob(ctx, client, job, preview, "existing_space", projectID, spaceID, *wait, *timeout, *interval)
}

func (a *App) finishSpaceImportJob(ctx context.Context, client *Client, job transferJob, preview nativePackagePreview, mode, projectID, spaceID string, wait bool, timeout, interval time.Duration) int {
	if !wait {
		if a.Out.JSON {
			_ = a.Out.JSONResult(map[string]any{
				"ok":        true,
				"command":   "space.import",
				"mode":      mode,
				"projectId": projectID,
				"spaceId":   spaceID,
				"waited":    false,
				"preview":   nativePreviewSummary(preview),
				"job":       job,
			})
			return exitOK
		}
		a.Out.Info("space import: queued native package job %s (do not wait)", job.JobID)
		return exitOK
	}
	final, err := waitTransferJob(ctx, client, job.JobID, timeout, interval)
	if err != nil {
		return a.reportError(err)
	}
	if final.Status != "succeeded" {
		code, message := "", ""
		if final.ErrorCode != nil {
			code = *final.ErrorCode
		}
		if final.ErrorMessage != nil {
			message = *final.ErrorMessage
		}
		return a.reportError(exitWith(exitRuntime, fmt.Errorf("import job %s %s: %s %s", final.JobID, final.Status, code, message)))
	}
	if a.Out.JSON {
		_ = a.Out.JSONResult(map[string]any{
			"ok":           true,
			"command":      "space.import",
			"mode":         mode,
			"projectId":    projectID,
			"spaceId":      spaceID,
			"waited":       true,
			"preview":      nativePreviewSummary(preview),
			"job":          final,
			"importResult": final.ImportResult,
		})
		return exitOK
	}
	a.Out.Info("space import: native package job %s succeeded", final.JobID)
	if final.ImportResult != nil {
		extra := ""
		extraParts := []string{}
		if final.ImportResult.FilesCreated != nil && *final.ImportResult.FilesCreated > 0 {
			extraParts = append(extraParts, fmt.Sprintf("files: %d", *final.ImportResult.FilesCreated))
		}
		if final.ImportResult.BoardsCreated != nil && *final.ImportResult.BoardsCreated > 0 {
			extraParts = append(extraParts, fmt.Sprintf("boards: %d", *final.ImportResult.BoardsCreated))
		}
		if len(extraParts) > 0 {
			extra = " (" + strings.Join(extraParts, ", ") + ")"
		}
		a.Out.Info("  documents: %d%s, folders: %d, assets uploaded: %d, reused: %d",
			final.ImportResult.DocumentsCreated, extra, final.ImportResult.FoldersCreated,
			final.ImportResult.AssetsUploaded, final.ImportResult.AssetsReused)
		if final.ImportResult.CreatedSpaceID != nil {
			a.Out.Info("  createdSpaceId: %s", *final.ImportResult.CreatedSpaceID)
		}
		printWarnings(a.Out, final.ImportResult.Warnings)
	}
	a.Out.Info("  note: draft content only; no Revision, review or publication was created")
	return exitOK
}

const docUsage = `usage: docfabric doc <sync|export|import> [flags]

commands:
  sync     import Markdown or ZIP content into Space drafts
  export   export one Document as a native .dfpkg package
  import   preview and apply a native .dfpkg overwrite to one Document

Run 'docfabric doc <command> --help' for command flags.
`

const docExportUsage = `usage: docfabric doc export --doc <id> --format native --output <file.dfpkg> [flags]

Supports online documents (kdoc, .dfpkg v1), file documents, and standalone boards (.dfpkg v2).

flags:
  --doc <id>                 Document ID
  --format native            export format (native or native_package)
  --output <file.dfpkg>      output file path
  --locale <zh-CN,en>        comma-separated locale filter (kdoc only; default all)
  --source <source>          working_copy (default) or approved
  --help                     print this help
`

const docImportUsage = `usage: docfabric doc import --doc <id> --file <file.dfpkg> [flags]

Overwrites a single Document matching the package document kind (kdoc, file, or board).
Cross-kind overwrites are rejected with exit code 3.

flags:
  --doc <id>                     Document ID
  --file <file.dfpkg>            source native package file
  --locales <zh-CN,en>           locales to overwrite/add (kdoc only; default current locale)
  --if-match <etag>              strong precondition tag (default from preview)
  --snippet-fallback <mode>      strict (default) or inline_expand (kdoc only)
  --yes                          confirm non-interactively
  --help                         print this help
`

const spaceUsage = `usage: docfabric space <export|import> [flags]

commands:
  export   export a Space or subtree as a native .dfpkg package
  import   import a native .dfpkg into an existing or new Space

Run 'docfabric space <command> --help' for command flags.
`

const spaceExportUsage = `usage: docfabric space export --space <id> --format native --output <file.dfpkg> [flags]

Exports mixed kdoc/file/board spaces losslessly (.dfpkg v1 for kdoc-only, v2 when files/boards exist).

flags:
  --space <id>               Space ID
  --format native            export format (native or native_package)
  --output <file.dfpkg>      output file path
  --root-node <id>           optional subtree root node ID
  --locale <zh-CN,en>        comma-separated locale filter (kdoc only; default all)
  --mode <mode>              approved (default) or working_copy
  --wait                     wait for completion and download the artifact
  --timeout <duration>       total wait timeout (default 10m)
  --interval <duration>      poll interval (default 2s)
  --idempotency-key <key>    fixed Idempotency-Key
  --help                     print this help
`

const spaceImportUsage = `usage: docfabric space import --project <id> --file <file.dfpkg> (--new-space | --space <id>) [flags]

flags:
  --project <id>             Project ID (required with --new-space)
  --space <id>               existing target Space ID
  --new-space                create a new Space from the package
  --file <file.dfpkg>        source native package file
  --name <name>              optional new Space name override (with --new-space)
  --slug <slug>              optional new Space slug override (with --new-space)
  --parent-node <id>         optional parent node ID (with --space)
  --asset-folder <id>        optional Project asset folder (with --space)
  --snippet-fallback <mode>  strict (default) or inline_expand
  --yes                      confirm non-interactively
  --wait                     wait for the async import job
  --timeout <duration>       total wait timeout (default 10m)
  --interval <duration>      poll interval (default 2s)
  --idempotency-key <key>    fixed Idempotency-Key
  --help                     print this help
`
