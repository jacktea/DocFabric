package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"errors"
	"flag"
	"fmt"
	"image"
	"image/gif"
	_ "image/jpeg"
	"image/png"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	maxLocalAssetBytes       = 8 << 20
	maxRawTranscodeFileBytes = 64 << 20
	maxAltTextBytes          = 2000
	adminMediaMaxSide        = 8192
	adminMediaMaxPixels      = 16_000_000
	avifTranscodeTimeout     = 30 * time.Second
	// maxConverterOutputBytes bounds the combined stdout/stderr diagnostics of
	// one external converter invocation. Converters can log arbitrarily much;
	// only the tail is useful for a failure message.
	maxConverterOutputBytes = 256 << 10
)

var (
	assetIDPattern        = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`)
	assetKeyPattern       = regexp.MustCompile(`^[A-Za-z0-9_-]{16,128}$`)
	dangerousSchemePrefix = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9+.-]+:`)
)

func validateLocalAssetPath(filePath string) (string, error) {
	trimmed := strings.TrimSpace(filePath)
	if trimmed == "" || !utf8.ValidString(trimmed) || strings.ContainsRune(trimmed, 0) {
		return "", &localAssetError{
			code:     "VALIDATION_FAILED",
			message:  "filePath must not be empty",
			exitCode: exitUsage,
			details:  map[string]any{"errors": []map[string]string{{"pointer": "/filePath", "code": "invalid"}}},
		}
	}
	for _, r := range trimmed {
		if r < 0x20 || r == 0x7f {
			return "", &localAssetError{
				code:     "VALIDATION_FAILED",
				message:  "filePath must not contain control characters",
				exitCode: exitUsage,
				details:  map[string]any{"errors": []map[string]string{{"pointer": "/filePath", "code": "invalid"}}},
			}
		}
	}
	base := filepath.Base(trimmed)
	if strings.HasPrefix(trimmed, "-") || strings.HasPrefix(base, "-") {
		return "", &localAssetError{
			code:     "VALIDATION_FAILED",
			message:  "filePath must not start with '-'",
			exitCode: exitUsage,
			details:  map[string]any{"errors": []map[string]string{{"pointer": "/filePath", "code": "invalid"}}},
		}
	}
	if dangerousSchemePrefix.MatchString(trimmed) || dangerousSchemePrefix.MatchString(base) {
		return "", &localAssetError{
			code:     "VALIDATION_FAILED",
			message:  "filePath must be a local filesystem path, not a URI/protocol specification",
			exitCode: exitUsage,
			details:  map[string]any{"errors": []map[string]string{{"pointer": "/filePath", "code": "invalid"}}},
		}
	}
	absPath, err := filepath.Abs(trimmed)
	if err != nil {
		return "", &localAssetError{
			code:     "VALIDATION_FAILED",
			message:  fmt.Sprintf("resolve filePath %s: %v", trimmed, err),
			exitCode: exitUsage,
			details:  map[string]any{"errors": []map[string]string{{"pointer": "/filePath", "code": "invalid"}}},
		}
	}
	cleanAbs := filepath.Clean(absPath)
	if strings.HasPrefix(cleanAbs, "-") || strings.HasPrefix(filepath.Base(cleanAbs), "-") {
		return "", &localAssetError{
			code:     "VALIDATION_FAILED",
			message:  "resolved filePath must not start with '-'",
			exitCode: exitUsage,
			details:  map[string]any{"errors": []map[string]string{{"pointer": "/filePath", "code": "invalid"}}},
		}
	}
	return cleanAbs, nil
}

type localAssetError struct {
	code      string
	message   string
	retryable bool
	details   map[string]any
	exitCode  int
}

func (e *localAssetError) Error() string {
	return e.message
}

type preparedAsset struct {
	name      string
	mediaType string
	data      []byte
	byteSize  int64
	sha256    string
}

type assetUploadResult struct {
	AssetID   string `json:"assetId"`
	ProjectID string `json:"projectId"`
	Version   int    `json:"version"`
	Name      string `json:"name"`
	MediaType string `json:"mediaType"`
	ByteSize  int64  `json:"byteSize"`
	Sha256    string `json:"sha256"`
	ETag      string `json:"etag"`
	Reused    bool   `json:"reused"`
}

type assetUploadOptions struct {
	ProjectID         string
	Name              string
	DefaultAltText    string
	HasDefaultAltText bool
	FolderID          string
	IdempotencyKey    string
}

type avifConverter struct {
	name string
	path string
	args func(inputPath, outputPath string) []string
}

type avifTranscoder interface {
	TranscodeToPNG(ctx context.Context, inputPath string, data []byte) ([]byte, error)
}

type hostAVIFTranscoder struct {
	findConverters func() []avifConverter
	runCommand     func(ctx context.Context, bin string, args []string) ([]byte, error)
}

var defaultAVIFTranscoderFactory = newDefaultAVIFTranscoder

func newDefaultAVIFTranscoder() avifTranscoder {
	return &hostAVIFTranscoder{
		findConverters: defaultAVIFConverters,
		runCommand:     runConverterCommand,
	}
}

func defaultAVIFConverters() []avifConverter {
	type candidate struct {
		name      string
		fixedPath string
		args      func(inputPath, outputPath string) []string
	}
	candidates := []candidate{
		{
			name:      "sips",
			fixedPath: "/usr/bin/sips",
			args: func(in, out string) []string {
				return []string{"-s", "format", "png", in, "--out", out}
			},
		},
		{
			name: "avifdec",
			args: func(in, out string) []string {
				return []string{"--", in, out}
			},
		},
		{
			name: "magick",
			args: func(in, out string) []string {
				return []string{"--", in, out}
			},
		},
		{
			name: "ffmpeg",
			args: func(in, out string) []string {
				return []string{"-y", "-protocol_whitelist", "file", "-i", in, "-frames:v", "1", out}
			},
		},
	}

	var found []avifConverter
	for _, c := range candidates {
		bin := ""
		if c.fixedPath != "" {
			if info, err := os.Stat(c.fixedPath); err == nil && !info.IsDir() && info.Mode()&0o111 != 0 {
				bin = c.fixedPath
			}
		}
		if bin == "" {
			if resolved, err := exec.LookPath(c.name); err == nil {
				bin = resolved
			}
		}
		if bin != "" {
			found = append(found, avifConverter{
				name: c.name,
				path: bin,
				args: c.args,
			})
		}
	}
	return found
}

// cappedBuffer keeps at most limit bytes and records truncation so converter
// diagnostics stay bounded even when a tool writes a huge log to stdout or
// stderr.
type cappedBuffer struct {
	buf       bytes.Buffer
	limit     int
	truncated bool
}

func (c *cappedBuffer) Write(p []byte) (int, error) {
	if c.limit <= 0 || c.buf.Len() >= c.limit {
		c.truncated = c.truncated || len(p) > 0
		return len(p), nil
	}
	remaining := c.limit - c.buf.Len()
	if len(p) > remaining {
		_, _ = c.buf.Write(p[:remaining])
		c.truncated = true
		return len(p), nil
	}
	_, _ = c.buf.Write(p)
	return len(p), nil
}

func (c *cappedBuffer) String() string {
	if c == nil {
		return ""
	}
	out := c.buf.String()
	if c.truncated {
		out += " (output truncated)"
	}
	return out
}

func runConverterCommand(ctx context.Context, bin string, args []string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, bin, args...)
	out := &cappedBuffer{limit: maxConverterOutputBytes}
	cmd.Stdout = out
	cmd.Stderr = out
	if err := cmd.Run(); err != nil {
		return []byte(out.String()), err
	}
	return []byte(out.String()), nil
}

func (t *hostAVIFTranscoder) TranscodeToPNG(ctx context.Context, inputPath string, data []byte) ([]byte, error) {
	safeInput, pathErr := validateLocalAssetPath(inputPath)
	if pathErr != nil {
		return nil, pathErr
	}
	find := t.findConverters
	if find == nil {
		find = defaultAVIFConverters
	}
	runCmd := t.runCommand
	if runCmd == nil {
		runCmd = runConverterCommand
	}

	converters := find()
	if len(converters) == 0 {
		return nil, &localAssetError{
			code:     "UNSUPPORTED_MEDIA_TYPE",
			message:  "cannot upload .avif: no host AVIF-to-PNG converter found (tried sips, avifdec, magick, ffmpeg); install libavif (e.g. brew install libavif or apt install libavif-bin), imagemagick, or ffmpeg",
			exitCode: exitValidation,
			details: map[string]any{
				"errors": []map[string]string{{"pointer": "/filePath", "code": "unsupported_media_type"}},
			},
		}
	}

	tmpDir, err := os.MkdirTemp("", "docfabric-avif-*")
	if err != nil {
		return nil, &localAssetError{
			code:     "INTERNAL_ERROR",
			message:  fmt.Sprintf("create temporary directory for .avif conversion: %v", err),
			exitCode: exitRuntime,
		}
	}
	defer os.RemoveAll(tmpDir)

	// Whenever raw bytes were already read, always stage into a safe controlled
	// temp filename so user-supplied paths never reach external image tools.
	inPath := safeInput
	if len(data) > 0 {
		inPath = filepath.Join(tmpDir, "input.avif")
		if writeErr := os.WriteFile(inPath, data, 0o600); writeErr != nil {
			return nil, &localAssetError{
				code:     "INTERNAL_ERROR",
				message:  fmt.Sprintf("stage .avif input for conversion: %v", writeErr),
				exitCode: exitRuntime,
			}
		}
	} else if resolved, symErr := filepath.EvalSymlinks(safeInput); symErr == nil {
		validatedResolved, valErr := validateLocalAssetPath(resolved)
		if valErr != nil {
			return nil, valErr
		}
		inPath = validatedResolved
	}

	var failures []string
	for idx, conv := range converters {
		outPath := filepath.Join(tmpDir, fmt.Sprintf("output-%d.png", idx))
		convCtx, cancel := context.WithTimeout(ctx, avifTranscodeTimeout)
		cmdOutput, runErr := runCmd(convCtx, conv.path, conv.args(inPath, outPath))
		cancel()
		if runErr != nil {
			failures = append(failures, fmt.Sprintf("%s: %v (%s)", conv.name, runErr, sanitizeBody(cmdOutput)))
			continue
		}
		pngData, readErr := readLimitedRegularFile(outPath, maxLocalAssetBytes)
		if readErr != nil {
			failures = append(failures, fmt.Sprintf("%s: %v", conv.name, readErr))
			continue
		}
		if len(pngData) == 0 {
			failures = append(failures, fmt.Sprintf("%s produced empty output", conv.name))
			continue
		}
		if sniffMediaType(pngData) != "image/png" {
			failures = append(failures, fmt.Sprintf("%s did not produce valid PNG output", conv.name))
			continue
		}
		cfg, _, decErr := image.DecodeConfig(bytes.NewReader(pngData))
		if decErr != nil || cfg.Width <= 0 || cfg.Height <= 0 {
			failures = append(failures, fmt.Sprintf("%s produced unreadable PNG output", conv.name))
			continue
		}
		return pngData, nil
	}

	return nil, &localAssetError{
		code:     "UNSUPPORTED_MEDIA_TYPE",
		message:  fmt.Sprintf("failed to transcode .avif to PNG (%s)", strings.Join(failures, "; ")),
		exitCode: exitValidation,
		details: map[string]any{
			"errors": []map[string]string{{"pointer": "/filePath", "code": "avif_transcode_failed"}},
		},
	}
}

func (a *App) runAssetUpload(args []string) int {
	flags := flag.NewFlagSet("asset upload", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	project := flags.String("project", "", "target Project ID")
	name := flags.String("name", "", "optional Asset display/file name")
	alt := flags.String("alt", "", "optional default alt text")
	folder := flags.String("folder", "", "optional Asset folder ID")
	idempotencyKey := flags.String("idempotency-key", "", "fixed Idempotency-Key")

	positionals, err := parseInterspersed(flags, args)
	if err != nil {
		if errors.Is(err, flag.ErrHelp) {
			fmt.Fprint(a.Stdout, assetUploadUsage)
			return exitOK
		}
		return a.reportError(usageErrorf("%s", err))
	}
	if len(positionals) != 1 {
		return a.reportError(usageErrorf("usage: docfabric asset upload <file-path> --project <projectId> [flags]"))
	}

	projectID := firstNonEmpty(*project, a.Config.ProjectID)
	if projectID == "" {
		return a.reportError(usageErrorf("--project is required"))
	}
	if !assetIDPattern.MatchString(projectID) {
		return a.reportError(usageErrorf("invalid --project ID"))
	}
	if *folder != "" && !assetIDPattern.MatchString(*folder) {
		return a.reportError(usageErrorf("invalid --folder ID"))
	}
	if *idempotencyKey != "" && !assetKeyPattern.MatchString(*idempotencyKey) {
		return a.reportError(usageErrorf("--idempotency-key must be 16..128 characters of [A-Za-z0-9_-]"))
	}
	altSet := false
	flags.Visit(func(f *flag.Flag) {
		if f.Name == "alt" {
			altSet = true
		}
	})
	if altSet && (!utf8.ValidString(*alt) || strings.ContainsRune(*alt, 0) || len(*alt) > maxAltTextBytes) {
		return a.reportError(usageErrorf("--alt must be valid UTF-8 and <= %d bytes", maxAltTextBytes))
	}
	if *name != "" && (strings.TrimSpace(*name) == "" || !utf8.ValidString(*name) || strings.ContainsRune(*name, 0)) {
		return a.reportError(usageErrorf("--name must not be empty or invalid UTF-8"))
	}

	if err := a.requireToken(); err != nil {
		return a.reportError(err)
	}
	client, err := a.requireClient()
	if err != nil {
		return a.reportError(err)
	}

	transcoder := a.AVIFTranscoder
	if transcoder == nil {
		transcoder = defaultAVIFTranscoderFactory()
	}

	ctx := context.Background()
	prepared, err := prepareLocalAsset(ctx, positionals[0], *name, transcoder)
	if err != nil {
		return a.reportError(toCLIError(err))
	}

	opts := assetUploadOptions{
		ProjectID:         projectID,
		Name:              prepared.name,
		DefaultAltText:    *alt,
		HasDefaultAltText: altSet,
		FolderID:          *folder,
		IdempotencyKey:    *idempotencyKey,
	}

	// Best-effort SHA-256 deduplication via /mcp/v1 list_assets when mounted on the
	// same Core host; 404/405/501 falls back directly to Core REST upload.
	mcpEndpoint := deriveMCPEndpointFromAPIBaseURL(client.BaseURL)
	if mcpEndpoint != "" {
		found, mcpErr := lookupAssetBySHA256ViaMCP(ctx, client.HTTP, mcpEndpoint, client.Token, nil, client.UserAgent, nil, projectID, prepared.sha256, true)
		if mcpErr != nil {
			return a.reportError(toCLIError(mcpErr))
		}
		if found != nil {
			return a.reportAssetUpload(*found)
		}
	}

	created, err := createAssetViaREST(ctx, client, prepared, opts, nil)
	if err != nil {
		return a.reportError(toCLIError(err))
	}
	return a.reportAssetUpload(created)
}

func (a *App) reportAssetUpload(res assetUploadResult) int {
	if a.Out.JSON {
		_ = a.Out.JSONResult(map[string]any{
			"ok":        true,
			"command":   "asset.upload",
			"assetId":   res.AssetID,
			"projectId": res.ProjectID,
			"version":   res.Version,
			"name":      res.Name,
			"mediaType": res.MediaType,
			"byteSize":  res.ByteSize,
			"sha256":    res.Sha256,
			"etag":      res.ETag,
			"reused":    res.Reused,
		})
		return exitOK
	}
	if res.Reused {
		a.Out.Info("asset upload: reused existing asset %s (v%d, %s, %d bytes, sha256=%s)",
			res.AssetID, res.Version, res.MediaType, res.ByteSize, res.Sha256)
	} else {
		a.Out.Info("asset upload: created asset %s (v%d, %s, %d bytes, sha256=%s)",
			res.AssetID, res.Version, res.MediaType, res.ByteSize, res.Sha256)
	}
	a.Out.Info("  projectId: %s", res.ProjectID)
	a.Out.Info("  name:      %s", res.Name)
	if res.ETag != "" {
		a.Out.Info("  etag:      %s", res.ETag)
	}
	return exitOK
}

func toCLIError(err error) error {
	var localErr *localAssetError
	if !errors.As(err, &localErr) {
		return err
	}
	switch localErr.exitCode {
	case exitUsage:
		return usageErrorf("%s", localErr.message)
	case exitValidation:
		return &validationError{message: localErr.message, details: localErr.details}
	default:
		return exitWith(localErr.exitCode, errors.New(localErr.message))
	}
}

func prepareLocalAsset(ctx context.Context, filePath, overrideName string, transcoder avifTranscoder) (preparedAsset, error) {
	trimmedPath, pathErr := validateLocalAssetPath(filePath)
	if pathErr != nil {
		return preparedAsset{}, pathErr
	}

	info, err := os.Stat(trimmedPath)
	if err != nil {
		if os.IsNotExist(err) {
			return preparedAsset{}, &localAssetError{
				code:     "VALIDATION_FAILED",
				message:  fmt.Sprintf("file does not exist: %s", trimmedPath),
				exitCode: exitUsage,
				details:  map[string]any{"errors": []map[string]string{{"pointer": "/filePath", "code": "not_found"}}},
			}
		}
		return preparedAsset{}, &localAssetError{
			code:     "VALIDATION_FAILED",
			message:  fmt.Sprintf("stat %s: %v", trimmedPath, err),
			exitCode: exitUsage,
		}
	}
	if !info.Mode().IsRegular() {
		return preparedAsset{}, &localAssetError{
			code:     "VALIDATION_FAILED",
			message:  fmt.Sprintf("path is not a regular file: %s", trimmedPath),
			exitCode: exitUsage,
			details:  map[string]any{"errors": []map[string]string{{"pointer": "/filePath", "code": "not_regular_file"}}},
		}
	}
	if info.Size() == 0 {
		return preparedAsset{}, &localAssetError{
			code:     "VALIDATION_FAILED",
			message:  fmt.Sprintf("file is empty: %s", trimmedPath),
			exitCode: exitUsage,
			details:  map[string]any{"errors": []map[string]string{{"pointer": "/filePath", "code": "empty_file"}}},
		}
	}

	header, err := readFilePrefix(trimmedPath, 128)
	if err != nil {
		return preparedAsset{}, &localAssetError{
			code:     "VALIDATION_FAILED",
			message:  fmt.Sprintf("read %s: %v", trimmedPath, err),
			exitCode: exitUsage,
		}
	}

	avifByExt := strings.EqualFold(filepath.Ext(trimmedPath), ".avif")
	avifByMagic := hasAVIFMagic(header)
	isAVIF := avifByExt || avifByMagic
	isGIF := !isAVIF && sniffMediaType(header) == "image/gif"

	if !isAVIF && !isGIF && info.Size() > maxLocalAssetBytes {
		return preparedAsset{}, &localAssetError{
			code:     "VALIDATION_FAILED",
			message:  fmt.Sprintf("file exceeds 8 MiB limit (%d bytes > %d bytes)", info.Size(), maxLocalAssetBytes),
			exitCode: exitValidation,
			details:  map[string]any{"errors": []map[string]string{{"pointer": "/filePath", "code": "file_too_large"}}},
		}
	}

	maxRead := int64(maxLocalAssetBytes)
	if isAVIF || isGIF {
		maxRead = maxRawTranscodeFileBytes
	}
	raw, err := readLimitedRegularFile(trimmedPath, maxRead)
	if err != nil {
		return preparedAsset{}, err
	}

	var (
		finalBytes  []byte
		mediaType   string
		replacedExt string
	)

	if isAVIF {
		if transcoder == nil {
			transcoder = newDefaultAVIFTranscoder()
		}
		pngBytes, transcodeErr := transcoder.TranscodeToPNG(ctx, trimmedPath, raw)
		if transcodeErr != nil {
			return preparedAsset{}, transcodeErr
		}
		finalBytes = pngBytes
		mediaType = "image/png"
		replacedExt = ".png"
	} else {
		detected, convExt, normErr := validateAndNormalizeLocalMedia(raw)
		if normErr != nil {
			return preparedAsset{}, normErr
		}
		finalBytes = detected.data
		mediaType = detected.mediaType
		replacedExt = convExt
	}

	if len(finalBytes) == 0 || len(finalBytes) > maxLocalAssetBytes {
		return preparedAsset{}, &localAssetError{
			code:     "VALIDATION_FAILED",
			message:  fmt.Sprintf("asset exceeds 8 MiB limit (%d bytes > %d bytes)", len(finalBytes), maxLocalAssetBytes),
			exitCode: exitValidation,
			details:  map[string]any{"errors": []map[string]string{{"pointer": "/filePath", "code": "file_too_large"}}},
		}
	}

	name := strings.TrimSpace(overrideName)
	if name != "" {
		if !utf8.ValidString(name) || strings.ContainsRune(name, 0) {
			return preparedAsset{}, &localAssetError{
				code:     "VALIDATION_FAILED",
				message:  "name must be valid UTF-8",
				exitCode: exitValidation,
				details:  map[string]any{"errors": []map[string]string{{"pointer": "/name", "code": "invalid"}}},
			}
		}
	} else {
		name = defaultAssetName(trimmedPath, replacedExt)
	}

	sum := sha256.Sum256(finalBytes)
	return preparedAsset{
		name:      name,
		mediaType: mediaType,
		data:      finalBytes,
		byteSize:  int64(len(finalBytes)),
		sha256:    hex.EncodeToString(sum[:]),
	}, nil
}

type normalizedMedia struct {
	data      []byte
	mediaType string
}

func validateAndNormalizeLocalMedia(data []byte) (normalizedMedia, string, error) {
	if len(data) == 0 {
		return normalizedMedia{}, "", &localAssetError{
			code:     "VALIDATION_FAILED",
			message:  "file is empty",
			exitCode: exitValidation,
		}
	}
	if svgDetected(data) {
		return normalizedMedia{data: data, mediaType: "image/svg+xml"}, "", nil
	}

	sniffed := sniffMediaType(data)
	switch sniffed {
	case "image/png", "image/jpeg":
		cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
		if err != nil || cfg.Width <= 0 || cfg.Height <= 0 {
			return normalizedMedia{}, "", &localAssetError{
				code:     "VALIDATION_FAILED",
				message:  fmt.Sprintf("corrupt %s image", sniffed),
				exitCode: exitValidation,
				details:  map[string]any{"errors": []map[string]string{{"pointer": "/filePath", "code": "content_corrupt"}}},
			}
		}
		return normalizedMedia{data: data, mediaType: sniffed}, "", nil
	case "image/webp":
		return normalizedMedia{data: data, mediaType: "image/webp"}, "", nil
	case "application/pdf":
		trimmed := bytes.TrimSpace(data)
		if !bytes.HasPrefix(data, []byte("%PDF-")) || !bytes.HasSuffix(trimmed, []byte("%%EOF")) {
			return normalizedMedia{}, "", &localAssetError{
				code:     "VALIDATION_FAILED",
				message:  "corrupt PDF document",
				exitCode: exitValidation,
				details:  map[string]any{"errors": []map[string]string{{"pointer": "/filePath", "code": "content_corrupt"}}},
			}
		}
		return normalizedMedia{data: data, mediaType: "application/pdf"}, "", nil
	case "image/gif":
		cfg, err := gif.DecodeConfig(bytes.NewReader(data))
		if err != nil || cfg.Width <= 0 || cfg.Height <= 0 ||
			cfg.Width > adminMediaMaxSide || cfg.Height > adminMediaMaxSide ||
			int64(cfg.Width)*int64(cfg.Height) > adminMediaMaxPixels {
			return normalizedMedia{}, "", &localAssetError{
				code:     "VALIDATION_FAILED",
				message:  "corrupt or oversized GIF image",
				exitCode: exitValidation,
				details:  map[string]any{"errors": []map[string]string{{"pointer": "/filePath", "code": "content_corrupt"}}},
			}
		}
		decoded, err := gif.Decode(bytes.NewReader(data))
		if err != nil {
			return normalizedMedia{}, "", &localAssetError{
				code:     "VALIDATION_FAILED",
				message:  "corrupt GIF image",
				exitCode: exitValidation,
				details:  map[string]any{"errors": []map[string]string{{"pointer": "/filePath", "code": "content_corrupt"}}},
			}
		}
		var buf bytes.Buffer
		if err := png.Encode(&buf, decoded); err != nil {
			return normalizedMedia{}, "", &localAssetError{
				code:     "VALIDATION_FAILED",
				message:  fmt.Sprintf("convert GIF to PNG: %v", err),
				exitCode: exitValidation,
			}
		}
		converted := buf.Bytes()
		if len(converted) > maxLocalAssetBytes {
			return normalizedMedia{}, "", &localAssetError{
				code:     "VALIDATION_FAILED",
				message:  fmt.Sprintf("converted PNG exceeds 8 MiB limit (%d bytes)", len(converted)),
				exitCode: exitValidation,
				details:  map[string]any{"errors": []map[string]string{{"pointer": "/filePath", "code": "file_too_large"}}},
			}
		}
		return normalizedMedia{data: converted, mediaType: "image/png"}, ".png", nil
	default:
		return normalizedMedia{}, "", &localAssetError{
			code:     "UNSUPPORTED_MEDIA_TYPE",
			message:  fmt.Sprintf("unsupported media type %q; allowed: PNG, JPEG, WebP, SVG, PDF, GIF, AVIF", sniffed),
			exitCode: exitValidation,
			details:  map[string]any{"errors": []map[string]string{{"pointer": "/filePath", "code": "unsupported_media_type"}}},
		}
	}
}

func sniffMediaType(data []byte) string {
	return strings.SplitN(http.DetectContentType(data), ";", 2)[0]
}

// hasAVIFMagic detects ISO Base Media File Format ftyp boxes carrying the
// 'avif' or 'avis' major/compatible brand.
func hasAVIFMagic(data []byte) bool {
	if len(data) < 12 || string(data[4:8]) != "ftyp" {
		return false
	}
	major := string(data[8:12])
	if major == "avif" || major == "avis" {
		return true
	}
	boxLen := int(uint32(data[0])<<24 | uint32(data[1])<<16 | uint32(data[2])<<8 | uint32(data[3]))
	if boxLen <= 0 || boxLen > len(data) {
		boxLen = len(data)
	}
	for offset := 16; offset+4 <= boxLen; offset += 4 {
		brand := string(data[offset : offset+4])
		if brand == "avif" || brand == "avis" {
			return true
		}
	}
	return false
}

// svgDetected parses the complete XML stream so arbitrary HTML/XML fragments are
// rejected while valid <svg> documents pass.
func svgDetected(data []byte) bool {
	body := bytes.TrimSpace(data)
	body = bytes.TrimPrefix(body, []byte("\xef\xbb\xbf"))
	if !bytes.HasPrefix(body, []byte("<")) {
		return false
	}
	decoder := xml.NewDecoder(bytes.NewReader(body))
	seenRoot := false
	depth := 0
	for {
		token, err := decoder.Token()
		if err == io.EOF {
			return seenRoot && depth == 0
		}
		if err != nil {
			return false
		}
		switch value := token.(type) {
		case xml.StartElement:
			if depth == 0 {
				if seenRoot || value.Name.Local != "svg" {
					return false
				}
				seenRoot = true
			}
			depth++
		case xml.EndElement:
			depth--
		case xml.CharData:
			if depth == 0 && len(bytes.Trim(value, " \t\r\n")) > 0 {
				return false
			}
		case xml.Directive:
			if seenRoot {
				return false
			}
		case xml.ProcInst:
			if seenRoot && strings.EqualFold(value.Target, "xml") {
				return false
			}
		}
	}
}

func readFilePrefix(path string, maxBytes int) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	buf := make([]byte, maxBytes)
	n, err := io.ReadFull(f, buf)
	if err != nil && !errors.Is(err, io.EOF) && !errors.Is(err, io.ErrUnexpectedEOF) {
		return nil, err
	}
	return buf[:n], nil
}

func readLimitedRegularFile(path string, maxBytes int64) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, &localAssetError{
			code:     "VALIDATION_FAILED",
			message:  fmt.Sprintf("open %s: %v", path, err),
			exitCode: exitUsage,
		}
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxBytes+1))
	if err != nil {
		return nil, &localAssetError{
			code:     "VALIDATION_FAILED",
			message:  fmt.Sprintf("read %s: %v", path, err),
			exitCode: exitUsage,
		}
	}
	if int64(len(data)) > maxBytes {
		return nil, &localAssetError{
			code:     "VALIDATION_FAILED",
			message:  fmt.Sprintf("file exceeds maximum allowed size (%d bytes)", maxBytes),
			exitCode: exitValidation,
			details:  map[string]any{"errors": []map[string]string{{"pointer": "/filePath", "code": "file_too_large"}}},
		}
	}
	return data, nil
}

func defaultAssetName(filePath, forcedExt string) string {
	base := filepath.Base(filePath)
	if forcedExt == "" {
		return base
	}
	ext := filepath.Ext(base)
	if strings.EqualFold(ext, ".avif") || strings.EqualFold(ext, ".gif") {
		stem := strings.TrimSuffix(base, ext)
		if stem != "" {
			return stem + forcedExt
		}
	}
	if !strings.EqualFold(ext, forcedExt) {
		return base + forcedExt
	}
	return base
}

func deriveMCPEndpointFromAPIBaseURL(apiBaseURL string) string {
	parsed, err := url.Parse(strings.TrimSpace(apiBaseURL))
	if err != nil || parsed.Host == "" {
		return ""
	}
	path := strings.TrimRight(parsed.Path, "/")
	path = strings.TrimSuffix(path, "/api/v1")
	parsed.Path = path + "/mcp/v1"
	parsed.RawPath = ""
	parsed.RawQuery = ""
	parsed.Fragment = ""
	return parsed.String()
}

type mcpListAssetsItem struct {
	AssetID         string `json:"assetId"`
	ProjectID       string `json:"projectId"`
	Name            string `json:"name"`
	CurrentVersion  int    `json:"currentVersion"`
	LatestMediaType string `json:"latestMediaType"`
	LatestByteSize  int64  `json:"latestByteSize"`
	LatestSha256    string `json:"latestSha256"`
	ETag            string `json:"etag"`
}

// isMCPEndpointMissing lists the transport answers that mean "this host does
// not mount /mcp/v1", the only statuses for which deduplication silently
// falls back to the Core REST upload.
func isMCPEndpointMissing(status int) bool {
	return status == http.StatusNotFound || status == http.StatusMethodNotAllowed || status == http.StatusNotImplemented
}

func lookupAssetBySHA256ViaMCP(
	ctx context.Context,
	httpClient *http.Client,
	mcpEndpoint string,
	token string,
	extraHeaders http.Header,
	userAgent string,
	sessionID *string,
	projectID string,
	sha256Hex string,
	allowMissingEndpoint bool,
) (*assetUploadResult, error) {
	if httpClient == nil {
		httpClient = &http.Client{Timeout: 60 * time.Second}
	}
	reqPayload := map[string]any{
		"jsonrpc": "2.0",
		"id":      "docfabric-cli-list-assets-" + newUUID(),
		"method":  "tools/call",
		"params": map[string]any{
			"name": "list_assets",
			"arguments": map[string]any{
				"projectId": projectID,
				"sha256":    sha256Hex,
				"limit":     1,
			},
		},
	}
	encoded, err := json.Marshal(reqPayload)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, mcpEndpoint, bytes.NewReader(encoded))
	if err != nil {
		return nil, fmt.Errorf("build list_assets request: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	if userAgent != "" {
		req.Header.Set("User-Agent", userAgent)
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	for name, values := range extraHeaders {
		for _, value := range values {
			req.Header.Add(name, value)
		}
	}
	if sessionID != nil && *sessionID != "" {
		req.Header.Set("Mcp-Session-Id", *sessionID)
	}

	resp, err := httpClient.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, fmt.Errorf("list_assets request failed: %w", err)
	}
	defer resp.Body.Close()
	if sessionID != nil {
		if sess := resp.Header.Get("Mcp-Session-Id"); sess != "" {
			*sessionID = sess
		}
	}

	body, err := io.ReadAll(io.LimitReader(resp.Body, maxMCPResponseBytes+1))
	if err != nil {
		return nil, fmt.Errorf("read list_assets response: %w", err)
	}
	if len(body) > maxMCPResponseBytes {
		return nil, fmt.Errorf("list_assets response exceeds %d bytes", maxMCPResponseBytes)
	}

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		if allowMissingEndpoint && isMCPEndpointMissing(resp.StatusCode) {
			return nil, nil
		}
		return nil, parseAPIError(resp, body)
	}

	mediaType, _, _ := mime.ParseMediaType(resp.Header.Get("Content-Type"))
	switch mediaType {
	case "application/json", "text/event-stream":
	default:
		if strings.HasSuffix(mediaType, "+json") {
			break
		}
		// A 2xx non-JSON answer means the derived URL is not an MCP endpoint at
		// all (for example a site renderer fallback page); falling back to the
		// REST upload is the only sensible policy and is reported to the caller
		// through the returned nil result.
		if allowMissingEndpoint {
			return nil, nil
		}
		return nil, fmt.Errorf("list_assets endpoint returned %q instead of an MCP JSON-RPC response", mediaType)
	}

	rpcPayload, err := extractSingleJSONRPCMessage(resp, body)
	if err != nil {
		// The endpoint did answer as JSON/SSE but not with a JSON-RPC message.
		// Silently treating that as "endpoint missing" would hide a real
		// misconfiguration, so report it clearly.
		return nil, fmt.Errorf("list_assets endpoint did not return JSON-RPC 2.0: %w", err)
	}

	var rpcResp struct {
		Error *struct {
			Code    int    `json:"code"`
			Message string `json:"message"`
			Data    any    `json:"data"`
		} `json:"error"`
		Result *struct {
			IsError bool `json:"isError"`
			Content []struct {
				Text string `json:"text"`
			} `json:"content"`
			StructuredContent json.RawMessage `json:"structuredContent"`
		} `json:"result"`
	}
	if err := json.Unmarshal(rpcPayload, &rpcResp); err != nil {
		return nil, fmt.Errorf("decode list_assets RPC response: %w", err)
	}
	if rpcResp.Error != nil {
		return nil, &localAssetError{
			code:     "MCP_ERROR",
			message:  fmt.Sprintf("list_assets failed (%d): %s", rpcResp.Error.Code, rpcResp.Error.Message),
			exitCode: exitRuntime,
		}
	}
	if rpcResp.Result == nil {
		return nil, fmt.Errorf("list_assets response missing result")
	}

	payloadRaw := bytes.TrimSpace(rpcResp.Result.StructuredContent)
	if len(payloadRaw) == 0 && len(rpcResp.Result.Content) > 0 {
		payloadRaw = bytes.TrimSpace([]byte(rpcResp.Result.Content[0].Text))
	}

	if rpcResp.Result.IsError {
		var toolErr struct {
			Code      string         `json:"code"`
			Message   string         `json:"message"`
			Retryable bool           `json:"retryable"`
			Details   map[string]any `json:"details"`
		}
		_ = json.Unmarshal(payloadRaw, &toolErr)
		code := firstNonEmpty(toolErr.Code, "MCP_TOOL_ERROR")
		msg := firstNonEmpty(toolErr.Message, "list_assets returned error")
		return nil, &localAssetError{
			code:      code,
			message:   msg,
			retryable: toolErr.Retryable,
			details:   toolErr.Details,
			exitCode:  mcpToolCodeToExitCode(code),
		}
	}

	var listBody struct {
		Items []mcpListAssetsItem `json:"items"`
	}
	if len(payloadRaw) > 0 {
		if err := json.Unmarshal(payloadRaw, &listBody); err != nil {
			return nil, fmt.Errorf("decode list_assets items: %w", err)
		}
	}
	if len(listBody.Items) == 0 {
		return nil, nil
	}
	item := listBody.Items[0]
	return &assetUploadResult{
		AssetID:   item.AssetID,
		ProjectID: item.ProjectID,
		Version:   item.CurrentVersion,
		Name:      item.Name,
		MediaType: item.LatestMediaType,
		ByteSize:  item.LatestByteSize,
		Sha256:    item.LatestSha256,
		ETag:      item.ETag,
		Reused:    true,
	}, nil
}

func extractSingleJSONRPCMessage(resp *http.Response, body []byte) ([]byte, error) {
	contentType := resp.Header.Get("Content-Type")
	if strings.Contains(strings.ToLower(contentType), "text/event-stream") {
		events := parseSSE(body)
		if len(events) == 0 {
			return nil, fmt.Errorf("empty SSE response")
		}
		return events[len(events)-1], nil
	}
	trimmed := bytes.TrimSpace(body)
	if len(trimmed) == 0 {
		return nil, fmt.Errorf("empty JSON-RPC response")
	}
	return trimmed, nil
}

func mcpToolCodeToExitCode(code string) int {
	switch code {
	case "TOKEN_SCOPE_READ_ONLY", "FORBIDDEN":
		return exitAuth
	case "ARCHIVED", "PRECONDITION_FAILED", "IDEMPOTENCY_KEY_REUSED":
		return exitConflict
	case "VALIDATION_FAILED", "UNSUPPORTED_MEDIA_TYPE":
		return exitValidation
	default:
		return exitRuntime
	}
}

func createAssetViaREST(
	ctx context.Context,
	client *Client,
	prepared preparedAsset,
	opts assetUploadOptions,
	extraHeaders http.Header,
) (assetUploadResult, error) {
	body := map[string]any{
		"name":       prepared.name,
		"mediaType":  prepared.mediaType,
		"content":    base64.StdEncoding.EncodeToString(prepared.data),
		"validation": "adminMedia",
	}
	if opts.HasDefaultAltText {
		body["defaultAltText"] = opts.DefaultAltText
	}
	if strings.TrimSpace(opts.FolderID) != "" {
		body["folderId"] = strings.TrimSpace(opts.FolderID)
	}

	key := firstNonEmpty(opts.IdempotencyKey, newUUID())
	headers := map[string]string{
		"Idempotency-Key": key,
	}
	for name, values := range extraHeaders {
		if len(values) > 0 && !strings.EqualFold(name, "Authorization") && !strings.EqualFold(name, "Idempotency-Key") {
			headers[name] = values[0]
		}
	}

	path := fmt.Sprintf("/projects/%s/assets", url.PathEscape(opts.ProjectID))
	resp, respBody, err := client.DoJSON(ctx, http.MethodPost, path, body, headers)
	if err != nil {
		return assetUploadResult{}, err
	}

	var created struct {
		AssetID        string `json:"assetId"`
		ProjectID      string `json:"projectId"`
		Name           string `json:"name"`
		CurrentVersion int    `json:"currentVersion"`
	}
	if err := json.Unmarshal(respBody, &created); err != nil {
		return assetUploadResult{}, fmt.Errorf("decode created asset: %w", err)
	}
	return assetUploadResult{
		AssetID:   created.AssetID,
		ProjectID: created.ProjectID,
		Version:   created.CurrentVersion,
		Name:      created.Name,
		MediaType: prepared.mediaType,
		ByteSize:  prepared.byteSize,
		Sha256:    prepared.sha256,
		ETag:      resp.Header.Get("ETag"),
		Reused:    false,
	}, nil
}

const assetUploadUsage = `usage: docfabric asset upload <file-path> --project <projectId> [flags]

flags:
  --project <id>           target Project ID (or config projectId)
  --name <name>            optional Asset display/file name
  --alt <text>             optional default alt text (<= 2000 bytes)
  --folder <id>            optional Asset folder ID in the same Project
  --idempotency-key <key>  fixed Idempotency-Key (16..128 [A-Za-z0-9_-])
  --help                   print this help
`
