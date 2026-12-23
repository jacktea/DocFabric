package main

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"mime/multipart"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	maxSingleImportBytes = 20 << 20 // matches Core ImportSingleFileLimit

	maxArchiveDocuments = 500
	maxArchiveFolders   = 2000
	maxArchiveImages    = 2000
	maxArchiveEntries   = 20000
)

type importWarning struct {
	Code    string  `json:"code"`
	Message string  `json:"message"`
	Path    *string `json:"path"`
}

type importBlockingError struct {
	Code    string  `json:"code"`
	Message string  `json:"message"`
	Path    *string `json:"path"`
}

type importLinkStats struct {
	RelativeTotal int `json:"relativeTotal"`
	Resolved      int `json:"resolved"`
	Unresolved    int `json:"unresolved"`
	External      int `json:"external"`
}

type importPreview struct {
	Mode           string                `json:"mode"`
	Format         string                `json:"format"`
	State          string                `json:"state"`
	SuggestedTitle string                `json:"suggestedTitle"`
	SourceSha256   string                `json:"sourceSha256"`
	ByteSize       int64                 `json:"byteSize"`
	DocumentCount  int                   `json:"documentCount"`
	FolderCount    int                   `json:"folderCount"`
	ImageCount     int                   `json:"imageCount"`
	Images         []json.RawMessage     `json:"images"`
	Warnings       []importWarning       `json:"warnings"`
	LinkStats      importLinkStats       `json:"linkStats"`
	BlockingErrors []importBlockingError `json:"blockingErrors"`
	PreviewJobID   *string               `json:"previewJobId"`
	ExpiresAt      *string               `json:"expiresAt"`
}

type importedDocument struct {
	DocumentID         string          `json:"documentId"`
	ProjectID          string          `json:"projectId"`
	SpaceID            string          `json:"spaceId"`
	Locale             string          `json:"locale"`
	Title              string          `json:"title"`
	Slug               string          `json:"slug"`
	ParentNodeID       *string         `json:"parentNodeId"`
	Position           int             `json:"position"`
	WorkingCopyVersion string          `json:"workingCopyVersion"`
	DocumentKind       string          `json:"documentKind,omitempty"`
	Warnings           []importWarning `json:"warnings"`
}

type importJobResult struct {
	FoldersCreated   int             `json:"foldersCreated"`
	DocumentsCreated int             `json:"documentsCreated"`
	FilesCreated     *int            `json:"filesCreated,omitempty"`
	BoardsCreated    *int            `json:"boardsCreated,omitempty"`
	AssetsUploaded   int             `json:"assetsUploaded"`
	AssetsReused     int             `json:"assetsReused"`
	LinksResolved    int             `json:"linksResolved"`
	LinksUnresolved  int             `json:"linksUnresolved"`
	Warnings         []importWarning `json:"warnings"`
	CreatedSpaceID   *string         `json:"createdSpaceId,omitempty"`
	VariantsCreated  *int            `json:"variantsCreated,omitempty"`
	DrawingsCreated  *int            `json:"drawingsCreated,omitempty"`
	DrawingsReused   *int            `json:"drawingsReused,omitempty"`
	SnippetsCreated  *int            `json:"snippetsCreated,omitempty"`
	SnippetsReused   *int            `json:"snippetsReused,omitempty"`
}

type transferArtifact struct {
	MediaType         string `json:"mediaType"`
	Filename          string `json:"filename"`
	ByteSize          int64  `json:"byteSize"`
	Sha256            string `json:"sha256"`
	ExpiresAt         string `json:"expiresAt"`
	DownloadAvailable bool   `json:"downloadAvailable"`
}

type transferJob struct {
	JobID               string            `json:"jobId"`
	OrganizationID      string            `json:"organizationId,omitempty"`
	ProjectID           string            `json:"projectId,omitempty"`
	SpaceID             *string           `json:"spaceId,omitempty"`
	Direction           string            `json:"direction,omitempty"`
	JobType             string            `json:"jobType,omitempty"`
	Status              string            `json:"status"`
	Locale              *string           `json:"locale,omitempty"`
	ProgressCurrent     int               `json:"progressCurrent"`
	ProgressTotal       int               `json:"progressTotal"`
	Attempts            int               `json:"attempts,omitempty"`
	MaxAttempts         int               `json:"maxAttempts,omitempty"`
	Warnings            []importWarning   `json:"warnings"`
	ImportResult        *importJobResult  `json:"importResult"`
	Artifact            *transferArtifact `json:"artifact"`
	SkippedNonKdocCount *int              `json:"skippedNonKdocCount,omitempty"`
	ErrorCode           *string           `json:"errorCode"`
	ErrorMessage        *string           `json:"errorMessage"`
	ExpiresAt           string            `json:"expiresAt,omitempty"`
	CreatedAt           string            `json:"createdAt,omitempty"`
	UpdatedAt           string            `json:"updatedAt,omitempty"`
}

type syncInput struct {
	kind     string // "single" or "archive"
	data     []byte
	filePath string
	tempFile bool
	size     int64
	fileName string
	sha256   string
}

func (s *syncInput) cleanup() {
	if s != nil && s.tempFile && s.filePath != "" {
		_ = os.Remove(s.filePath)
		s.filePath = ""
	}
}

func (a *App) runDocSync(args []string) int {
	flags := flag.NewFlagSet("doc sync", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	space := flags.String("space", "", "target Space ID")
	locale := flags.String("locale", "", "exact Locale variant")
	audience := flags.String("audience", "", "Audience (Public/Customer/Partner/Internal/Private)")
	parentNode := flags.String("parent-node", "", "target parent node ID (empty means Space root)")
	position := flags.Int("position", 0, "optional sibling position")
	title := flags.String("title", "", "document title for a single Markdown file")
	slug := flags.String("slug", "", "optional content slug for a single file")
	importExternalImages := flags.Bool("import-external-images", true, "transfer http(s) images into the Project asset library")
	dryRun := flags.Bool("dry-run", false, "preview only; write nothing")
	timeout := flags.Duration("timeout", 10*time.Minute, "total archive job wait timeout")
	interval := flags.Duration("interval", 2*time.Second, "archive job poll interval")
	idempotencyKey := flags.String("idempotency-key", "", "fixed Idempotency-Key for the commit")

	positionals, err := parseInterspersed(flags, args)
	if err != nil {
		if errors.Is(err, flag.ErrHelp) {
			fmt.Fprint(a.Stdout, docSyncUsage)
			return exitOK
		}
		return a.reportError(usageErrorf("%s", err))
	}
	if len(positionals) != 1 {
		return a.reportError(usageErrorf("usage: docfabric doc sync <file-or-directory> [flags]"))
	}

	spaceID := firstNonEmpty(*space, a.Config.SpaceID)
	localeValue := firstNonEmpty(*locale, a.Config.Locale)
	audienceValue := firstNonEmpty(*audience, a.Config.Audience, "Internal")
	parentValue := firstNonEmpty(*parentNode, a.Config.parentNodeID())
	if spaceID == "" {
		return a.reportError(usageErrorf("--space is required"))
	}
	if localeValue == "" {
		return a.reportError(usageErrorf("--locale is required"))
	}
	if !allowedAudience(audienceValue) {
		return a.reportError(usageErrorf("--audience must be one of Public, Customer, Partner, Internal, Private"))
	}
	if *position < 0 {
		return a.reportError(usageErrorf("--position must be >= 1 when provided"))
	}
	if err := a.requireToken(); err != nil {
		return a.reportError(err)
	}
	client, err := a.requireClient()
	if err != nil {
		return a.reportError(err)
	}

	input, err := readSyncInput(positionals[0])
	if err != nil {
		return a.reportError(err)
	}
	defer input.cleanup()

	ctx := context.Background()
	preview, err := previewImport(ctx, client, spaceID, input, newUUID())
	if err != nil {
		return a.reportError(err)
	}

	if *dryRun {
		return a.reportDocSyncPreview(preview, input, true)
	}

	switch input.kind {
	case "single":
		if preview.Mode != "single" {
			return a.reportError(fmt.Errorf("unexpected preview mode %q for a Markdown file", preview.Mode))
		}
		documentTitle := firstNonEmpty(*title, preview.SuggestedTitle)
		if documentTitle == "" {
			return a.reportError(usageErrorf("--title is required because the preview did not suggest one"))
		}
		document, err := commitSingleImport(ctx, client, spaceID, input, preview, singleCommitOptions{
			Locale:               localeValue,
			Audience:             audienceValue,
			ParentNodeID:         parentValue,
			Position:             *position,
			Title:                documentTitle,
			Slug:                 *slug,
			ImportExternalImages: *importExternalImages,
			IdempotencyKey:       firstNonEmpty(*idempotencyKey, newUUID()),
		})
		if err != nil {
			return a.reportError(err)
		}
		if a.Out.JSON {
			_ = a.Out.JSONResult(map[string]any{
				"ok":       true,
				"command":  "doc.sync",
				"mode":     "single",
				"dryRun":   false,
				"preview":  previewSummary(preview),
				"document": document,
			})
			return exitOK
		}
		a.Out.Info("doc sync: previewed 1 Markdown document (sha256=%s)", preview.SourceSha256)
		printWarnings(a.Out, preview.Warnings)
		a.Out.Info("doc sync: created draft document %s", document.DocumentID)
		a.Out.Info("  title:              %s", document.Title)
		a.Out.Info("  locale:             %s", document.Locale)
		a.Out.Info("  workingCopyVersion: %s", document.WorkingCopyVersion)
		a.Out.Info("  note:               draft only; no Revision, review or publication was created")
		return exitOK

	case "archive":
		if preview.State != "ready" {
			if !a.Out.JSON {
				printBlockingErrors(a.Stderr, preview.BlockingErrors)
			}
			return a.reportError(exitWith(exitValidation, &validationError{
				message: fmt.Sprintf("archive preview is blocked by %d finding(s)", len(preview.BlockingErrors)),
				details: map[string]any{"blockingErrors": preview.BlockingErrors},
			}))
		}
		if preview.PreviewJobID == nil || *preview.PreviewJobID == "" {
			return a.reportError(fmt.Errorf("archive preview is ready but has no previewJobId"))
		}
		job, err := commitArchiveImport(ctx, client, spaceID, *preview.PreviewJobID, archiveCommitOptions{
			Locale:               localeValue,
			Audience:             audienceValue,
			ParentNodeID:         parentValue,
			ImportExternalImages: *importExternalImages,
			IdempotencyKey:       firstNonEmpty(*idempotencyKey, newUUID()),
		})
		if err != nil {
			return a.reportError(err)
		}
		final, err := waitTransferJob(ctx, client, job.JobID, *timeout, *interval)
		if err != nil {
			return a.reportError(err)
		}
		if final.Status != "succeeded" {
			code := "failed"
			message := ""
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
				"command":      "doc.sync",
				"mode":         "archive",
				"dryRun":       false,
				"preview":      previewSummary(preview),
				"job":          final,
				"importResult": final.ImportResult,
			})
			return exitOK
		}
		a.Out.Info("doc sync: previewed archive (%d documents, %d folders, %d images)",
			preview.DocumentCount, preview.FolderCount, preview.ImageCount)
		printWarnings(a.Out, preview.Warnings)
		a.Out.Info("doc sync: import job %s succeeded", final.JobID)
		if final.ImportResult != nil {
			a.Out.Info("  documents: %d, folders: %d, assets uploaded: %d, reused: %d, links: %d/%d",
				final.ImportResult.DocumentsCreated, final.ImportResult.FoldersCreated,
				final.ImportResult.AssetsUploaded, final.ImportResult.AssetsReused,
				final.ImportResult.LinksResolved, final.ImportResult.LinksResolved+final.ImportResult.LinksUnresolved)
			printWarnings(a.Out, final.ImportResult.Warnings)
		}
		a.Out.Info("  note: draft content only; no Revision, review or publication was created")
		return exitOK
	default:
		return a.reportError(fmt.Errorf("unsupported input kind %q", input.kind))
	}
}

func (a *App) reportDocSyncPreview(preview importPreview, input syncInput, dryRun bool) int {
	if preview.Mode == "archive" && preview.State != "ready" {
		if !a.Out.JSON {
			printBlockingErrors(a.Stderr, preview.BlockingErrors)
		}
		return a.reportError(exitWith(exitValidation, &validationError{
			message: fmt.Sprintf("archive preview is blocked by %d finding(s)", len(preview.BlockingErrors)),
			details: map[string]any{"blockingErrors": preview.BlockingErrors},
		}))
	}
	if a.Out.JSON {
		_ = a.Out.JSONResult(map[string]any{
			"ok":      true,
			"command": "doc.sync",
			"mode":    preview.Mode,
			"dryRun":  dryRun,
			"preview": previewSummary(preview),
			"file": map[string]any{
				"name":   input.fileName,
				"sha256": input.sha256,
				"bytes":  input.size,
			},
		})
		return exitOK
	}
	switch preview.Mode {
	case "single":
		a.Out.Info("doc sync: previewed 1 Markdown document (sha256=%s)", preview.SourceSha256)
		a.Out.Info("  suggested title: %s", preview.SuggestedTitle)
		a.Out.Info("  images:          %d", len(preview.Images))
		printWarnings(a.Out, preview.Warnings)
	case "archive":
		a.Out.Info("doc sync: previewed archive (sha256=%s)", preview.SourceSha256)
		a.Out.Info("  documents: %d, folders: %d, images: %d", preview.DocumentCount, preview.FolderCount, preview.ImageCount)
		a.Out.Info("  links: relative=%d resolved=%d unresolved=%d external=%d",
			preview.LinkStats.RelativeTotal, preview.LinkStats.Resolved, preview.LinkStats.Unresolved, preview.LinkStats.External)
		printWarnings(a.Out, preview.Warnings)
	}
	a.Out.Info("  note: dry run; nothing was written")
	return exitOK
}

type singleCommitOptions struct {
	Locale               string
	Audience             string
	ParentNodeID         string
	Position             int
	Title                string
	Slug                 string
	ImportExternalImages bool
	IdempotencyKey       string
}

type archiveCommitOptions struct {
	Locale               string
	Audience             string
	ParentNodeID         string
	ImportExternalImages bool
	IdempotencyKey       string
}

func previewImport(ctx context.Context, client *Client, spaceID string, input syncInput, key string) (importPreview, error) {
	fields := [][2]string{
		{"fileName", input.fileName},
		{"contentSha256", input.sha256},
	}
	endpoint := fmt.Sprintf("/spaces/%s/import/preview", url.PathEscape(spaceID))
	var (
		response []byte
		err      error
	)
	if input.filePath != "" {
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
				part, err := writer.CreateFormFile("file", input.fileName)
				if err != nil {
					return fmt.Errorf("create multipart file: %w", err)
				}
				src, err := os.Open(input.filePath)
				if err != nil {
					return fmt.Errorf("open archive %s: %w", input.filePath, err)
				}
				_, copyErr := io.Copy(part, src)
				closeSrcErr := src.Close()
				if copyErr != nil {
					return fmt.Errorf("stream multipart file: %w", copyErr)
				}
				if closeSrcErr != nil {
					return fmt.Errorf("close archive %s: %w", input.filePath, closeSrcErr)
				}
				if err := writer.Close(); err != nil {
					return fmt.Errorf("close multipart body: %w", err)
				}
				return nil
			}()
			_ = pw.CloseWithError(writeErr)
		}()
		_, response, err = client.DoMultipartStream(ctx, endpoint, pr, contentType, map[string]string{"Idempotency-Key": key})
		_ = pr.Close()
		<-pipeDone
	} else {
		var body []byte
		var contentType string
		body, contentType, err = buildMultipart(fields, "file", input.fileName, input.data)
		if err != nil {
			return importPreview{}, err
		}
		_, response, err = client.DoMultipart(ctx, endpoint, body, contentType, map[string]string{"Idempotency-Key": key})
	}
	if err != nil {
		return importPreview{}, err
	}
	var preview importPreview
	if err := json.Unmarshal(response, &preview); err != nil {
		return importPreview{}, fmt.Errorf("decode import preview: %w", err)
	}
	return preview, nil
}

func commitSingleImport(ctx context.Context, client *Client, spaceID string, input syncInput, preview importPreview, options singleCommitOptions) (importedDocument, error) {
	fields := [][2]string{
		{"source", "single_file"},
		{"fileName", input.fileName},
		{"sourceSha256", preview.SourceSha256},
		{"title", options.Title},
		{"locale", options.Locale},
		{"audience", options.Audience},
		{"parentNodeId", options.ParentNodeID},
		{"importExternalImages", fmt.Sprintf("%t", options.ImportExternalImages)},
	}
	if options.Position > 0 {
		fields = append(fields, [2]string{"position", fmt.Sprintf("%d", options.Position)})
	}
	if options.Slug != "" {
		fields = append(fields, [2]string{"slug", options.Slug})
	}
	body, contentType, err := buildMultipart(fields, "file", input.fileName, input.data)
	if err != nil {
		return importedDocument{}, err
	}
	path := fmt.Sprintf("/spaces/%s/import/commit", url.PathEscape(spaceID))
	_, response, err := client.DoMultipart(ctx, path, body, contentType, map[string]string{"Idempotency-Key": options.IdempotencyKey})
	if err != nil {
		return importedDocument{}, err
	}
	var document importedDocument
	if err := json.Unmarshal(response, &document); err != nil {
		return importedDocument{}, fmt.Errorf("decode imported document: %w", err)
	}
	return document, nil
}

func commitArchiveImport(ctx context.Context, client *Client, spaceID, previewJobID string, options archiveCommitOptions) (transferJob, error) {
	fields := [][2]string{
		{"source", "archive_preview"},
		{"previewJobId", previewJobID},
		{"locale", options.Locale},
		{"audience", options.Audience},
		{"parentNodeId", options.ParentNodeID},
		{"importExternalImages", fmt.Sprintf("%t", options.ImportExternalImages)},
	}
	body, contentType, err := buildMultipart(fields, "", "", nil)
	if err != nil {
		return transferJob{}, err
	}
	path := fmt.Sprintf("/spaces/%s/import/commit", url.PathEscape(spaceID))
	_, response, err := client.DoMultipart(ctx, path, body, contentType, map[string]string{"Idempotency-Key": options.IdempotencyKey})
	if err != nil {
		return transferJob{}, err
	}
	var job transferJob
	if err := json.Unmarshal(response, &job); err != nil {
		return transferJob{}, fmt.Errorf("decode import job: %w", err)
	}
	return job, nil
}

func waitTransferJob(ctx context.Context, client *Client, jobID string, timeout, interval time.Duration) (transferJob, error) {
	if interval <= 0 {
		interval = time.Second
	}
	waitCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	path := fmt.Sprintf("/transfer-jobs/%s", url.PathEscape(jobID))
	for {
		_, response, err := client.DoJSON(waitCtx, http.MethodGet, path, nil, nil)
		if err != nil {
			var apiErr *APIError
			retryable := false
			if errors.As(err, &apiErr) {
				retryable = apiErr.Status == http.StatusTooManyRequests || apiErr.Status >= 500
			} else if !errors.Is(err, context.DeadlineExceeded) {
				retryable = true
			}
			if !retryable {
				if errors.Is(err, context.DeadlineExceeded) {
					return transferJob{}, exitWith(exitTimeout, fmt.Errorf("timed out waiting for import job %s", jobID))
				}
				return transferJob{}, err
			}
		} else {
			var job transferJob
			if err := json.Unmarshal(response, &job); err != nil {
				return transferJob{}, fmt.Errorf("decode import job: %w", err)
			}
			switch job.Status {
			case "succeeded", "failed", "cancelled", "expired":
				return job, nil
			}
		}
		select {
		case <-waitCtx.Done():
			return transferJob{}, exitWith(exitTimeout, fmt.Errorf("timed out waiting for import job %s", jobID))
		case <-time.After(interval):
		}
	}
}

func buildMultipart(fields [][2]string, fileField, fileName string, data []byte) ([]byte, string, error) {
	var buffer bytes.Buffer
	writer := multipart.NewWriter(&buffer)
	for _, field := range fields {
		if err := writer.WriteField(field[0], field[1]); err != nil {
			return nil, "", fmt.Errorf("write multipart field %s: %w", field[0], err)
		}
	}
	if fileField != "" {
		part, err := writer.CreateFormFile(fileField, fileName)
		if err != nil {
			return nil, "", fmt.Errorf("create multipart file: %w", err)
		}
		if _, err := part.Write(data); err != nil {
			return nil, "", fmt.Errorf("write multipart file: %w", err)
		}
	}
	if err := writer.Close(); err != nil {
		return nil, "", fmt.Errorf("close multipart body: %w", err)
	}
	return buffer.Bytes(), writer.FormDataContentType(), nil
}

func readSyncInput(inputPath string) (syncInput, error) {
	info, err := os.Stat(inputPath)
	if err != nil {
		return syncInput{}, usageErrorf("read %s: %v", inputPath, err)
	}
	if info.IsDir() {
		return buildArchiveFromDirectory(inputPath)
	}
	if !info.Mode().IsRegular() {
		return syncInput{}, usageErrorf("%s is not a regular file or directory", inputPath)
	}
	extension := strings.ToLower(filepath.Ext(inputPath))
	switch extension {
	case ".md":
		data, err := os.ReadFile(inputPath)
		if err != nil {
			return syncInput{}, usageErrorf("read %s: %v", inputPath, err)
		}
		if len(data) == 0 {
			return syncInput{}, usageErrorf("%s is empty", inputPath)
		}
		if len(data) > maxSingleImportBytes {
			return syncInput{}, usageErrorf("%s exceeds the 20 MiB Markdown limit", inputPath)
		}
		if !utf8.Valid(data) {
			return syncInput{}, usageErrorf("%s is not valid UTF-8", inputPath)
		}
		sum := sha256.Sum256(data)
		return syncInput{
			kind:     "single",
			data:     data,
			size:     int64(len(data)),
			fileName: filepath.Base(inputPath),
			sha256:   hex.EncodeToString(sum[:]),
		}, nil
	case ".zip":
		if info.Size() == 0 {
			return syncInput{}, usageErrorf("%s is empty", inputPath)
		}
		if err := validateArchiveFile(inputPath); err != nil {
			return syncInput{}, usageErrorf("%s: %v", inputPath, err)
		}
		sum, err := hashFileSHA256(inputPath)
		if err != nil {
			return syncInput{}, usageErrorf("read %s: %v", inputPath, err)
		}
		return syncInput{
			kind:     "archive",
			filePath: inputPath,
			size:     info.Size(),
			fileName: filepath.Base(inputPath),
			sha256:   sum,
		}, nil
	default:
		return syncInput{}, usageErrorf("%s is not a .md or .zip file or a directory", inputPath)
	}
}

type syncCountWriter int64

func (w *syncCountWriter) Write(p []byte) (int, error) {
	*w += syncCountWriter(len(p))
	return len(p), nil
}

func hashFileSHA256(filePath string) (string, error) {
	f, err := os.Open(filePath)
	if err != nil {
		return "", err
	}
	defer func() { _ = f.Close() }()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func buildArchiveFromDirectory(root string) (syncInput, error) {
	type entry struct {
		absolute string
		relative string
	}
	var entries []entry
	documents := 0
	images := 0

	err := filepath.WalkDir(root, func(current string, item fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if current == root {
			return nil
		}
		name := item.Name()
		if strings.HasPrefix(name, ".") || name == "node_modules" || name == "dist" || name == "build" {
			if item.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if item.Type()&os.ModeSymlink != 0 {
			if item.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if item.IsDir() {
			return nil
		}
		extension := strings.ToLower(filepath.Ext(name))
		if extension != ".md" && !isImportImageExtension(extension) {
			return nil
		}
		relative, err := filepath.Rel(root, current)
		if err != nil {
			return err
		}
		relative = filepath.ToSlash(relative)
		if relative == "" || strings.HasPrefix(relative, "/") || relative == ".." || strings.HasPrefix(relative, "../") {
			return fmt.Errorf("unsafe archive path %q", relative)
		}
		if extension == ".md" {
			documents++
		} else {
			images++
		}
		entries = append(entries, entry{absolute: current, relative: relative})
		return nil
	})
	if err != nil {
		return syncInput{}, usageErrorf("read directory %s: %v", root, err)
	}
	if documents == 0 {
		return syncInput{}, usageErrorf("directory %s contains no Markdown files", root)
	}
	if documents > maxArchiveDocuments {
		return syncInput{}, usageErrorf("directory contains %d Markdown files; the limit is %d", documents, maxArchiveDocuments)
	}
	if images > maxArchiveImages {
		return syncInput{}, usageErrorf("directory contains %d images; the limit is %d", images, maxArchiveImages)
	}
	if len(entries) > maxArchiveEntries {
		return syncInput{}, usageErrorf("directory contains %d entries; the limit is %d", len(entries), maxArchiveEntries)
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].relative < entries[j].relative })

	tmpFile, err := os.CreateTemp("", "docfabric-sync-*.zip")
	if err != nil {
		return syncInput{}, fmt.Errorf("create temp archive: %w", err)
	}
	tmpPath := tmpFile.Name()
	cleanupTemp := func() {
		_ = tmpFile.Close()
		_ = os.Remove(tmpPath)
	}
	hasher := sha256.New()
	var totalBytes syncCountWriter
	mw := io.MultiWriter(tmpFile, hasher, &totalBytes)
	writer := zip.NewWriter(mw)
	for _, item := range entries {
		src, openErr := os.Open(item.absolute)
		if openErr != nil {
			_ = writer.Close()
			cleanupTemp()
			return syncInput{}, usageErrorf("read %s: %v", item.absolute, openErr)
		}
		header := &zip.FileHeader{Name: item.relative, Method: zip.Deflate}
		header.SetMode(0o644)
		header.Modified = time.Date(1980, 1, 1, 0, 0, 0, 0, time.UTC)
		part, createErr := writer.CreateHeader(header)
		if createErr != nil {
			_ = src.Close()
			_ = writer.Close()
			cleanupTemp()
			return syncInput{}, fmt.Errorf("create archive entry %s: %w", item.relative, createErr)
		}
		_, copyErr := io.Copy(part, src)
		closeSrcErr := src.Close()
		if copyErr != nil {
			_ = writer.Close()
			cleanupTemp()
			return syncInput{}, fmt.Errorf("write archive entry %s: %w", item.relative, copyErr)
		}
		if closeSrcErr != nil {
			_ = writer.Close()
			cleanupTemp()
			return syncInput{}, usageErrorf("read %s: %v", item.absolute, closeSrcErr)
		}
	}
	if err := writer.Close(); err != nil {
		cleanupTemp()
		return syncInput{}, fmt.Errorf("close archive: %w", err)
	}
	if err := tmpFile.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return syncInput{}, fmt.Errorf("flush archive: %w", err)
	}
	fileName := filepath.Base(filepath.Clean(root))
	if fileName == "." || fileName == string(filepath.Separator) || fileName == "" {
		fileName = "archive"
	}
	return syncInput{
		kind:     "archive",
		filePath: tmpPath,
		tempFile: true,
		size:     int64(totalBytes),
		fileName: fileName + ".zip",
		sha256:   hex.EncodeToString(hasher.Sum(nil)),
	}, nil
}

func validateArchiveFile(filePath string) error {
	zr, err := zip.OpenReader(filePath)
	if err != nil {
		return fmt.Errorf("invalid ZIP archive: %w", err)
	}
	defer func() { _ = zr.Close() }()
	documents := 0
	images := 0
	entries := 0
	for _, item := range zr.File {
		name := strings.ReplaceAll(item.Name, "\\", "/")
		if unsafeArchivePath(name) {
			return fmt.Errorf("unsafe ZIP entry %q", item.Name)
		}
		cleaned := path.Clean(name)
		if cleaned == "." || cleaned == ".." || strings.HasPrefix(cleaned, "../") {
			return fmt.Errorf("unsafe ZIP entry %q", item.Name)
		}
		if item.FileInfo().IsDir() {
			continue
		}
		entries++
		switch strings.ToLower(path.Ext(cleaned)) {
		case ".md":
			documents++
		case ".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg":
			images++
		}
	}
	if entries == 0 {
		return fmt.Errorf("ZIP archive is empty")
	}
	if documents == 0 {
		return fmt.Errorf("ZIP archive contains no Markdown files")
	}
	if documents > maxArchiveDocuments {
		return fmt.Errorf("ZIP archive contains %d Markdown files; the limit is %d", documents, maxArchiveDocuments)
	}
	if images > maxArchiveImages {
		return fmt.Errorf("ZIP archive contains %d images; the limit is %d", images, maxArchiveImages)
	}
	if entries > maxArchiveEntries {
		return fmt.Errorf("ZIP archive contains %d entries; the limit is %d", entries, maxArchiveEntries)
	}
	return nil
}

func isImportImageExtension(extension string) bool {
	switch extension {
	case ".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg":
		return true
	}
	return false
}

// unsafeArchivePath rejects absolute paths, parent traversal and NUL bytes
// before the archive reaches the server.
func unsafeArchivePath(name string) bool {
	if name == "" || strings.HasPrefix(name, "/") || strings.ContainsRune(name, '\x00') {
		return true
	}
	for _, segment := range strings.Split(name, "/") {
		if segment == ".." {
			return true
		}
	}
	return false
}

func allowedAudience(value string) bool {
	switch value {
	case "Public", "Customer", "Partner", "Internal", "Private":
		return true
	}
	return false
}

func previewSummary(preview importPreview) map[string]any {
	summary := map[string]any{
		"mode":         preview.Mode,
		"format":       preview.Format,
		"sourceSha256": preview.SourceSha256,
		"byteSize":     preview.ByteSize,
		"warnings":     preview.Warnings,
	}
	if preview.Mode == "single" {
		summary["suggestedTitle"] = preview.SuggestedTitle
		summary["images"] = len(preview.Images)
		return summary
	}
	summary["state"] = preview.State
	summary["documentCount"] = preview.DocumentCount
	summary["folderCount"] = preview.FolderCount
	summary["imageCount"] = preview.ImageCount
	summary["linkStats"] = preview.LinkStats
	summary["blockingErrors"] = preview.BlockingErrors
	if preview.PreviewJobID != nil {
		summary["previewJobId"] = *preview.PreviewJobID
	}
	if preview.ExpiresAt != nil {
		summary["expiresAt"] = *preview.ExpiresAt
	}
	return summary
}

func printWarnings(printer *Printer, warnings []importWarning) {
	for _, warning := range warnings {
		location := ""
		if warning.Path != nil && *warning.Path != "" {
			location = " (" + *warning.Path + ")"
		}
		printer.Info("  warning: %s: %s%s", warning.Code, warning.Message, location)
	}
}

func printBlockingErrors(w io.Writer, blocking []importBlockingError) {
	for _, item := range blocking {
		location := ""
		if item.Path != nil && *item.Path != "" {
			location = *item.Path + ": "
		}
		fmt.Fprintf(w, "  %s%s: %s\n", location, item.Code, item.Message)
	}
}

const docSyncUsage = `usage: docfabric doc sync <file-or-directory> [flags]

arguments:
  <file-or-directory>        one .md file, one .zip archive, or a directory

flags:
  --space <id>               target Space ID (or config spaceId)
  --locale <locale>          exact Locale variant (or config locale)
  --audience <Audience>      Public/Customer/Partner/Internal/Private (default Internal)
  --parent-node <id>         target parent node ID (default Space root)
  --position <n>             optional sibling position for a single file
  --title <title>            title for a single Markdown file
  --slug <slug>              optional slug for a single file
  --import-external-images   transfer http(s) images (default true)
  --dry-run                  preview only; write nothing
  --timeout <duration>       archive job wait timeout (default 10m)
  --interval <duration>      archive job poll interval (default 2s)
  --idempotency-key <key>    fixed Idempotency-Key for the commit
  --help                     print this help
`
