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
	"mime"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"

	"github.com/jacktea/DocFabric/backend/internal/mcp"
)

const maxMCPLineBytes = 16 << 20
const maxMCPResponseBytes = 32 << 20

type headerList []string

func (h *headerList) String() string { return strings.Join(*h, ", ") }
func (h *headerList) Set(value string) error {
	*h = append(*h, value)
	return nil
}

// adminWriteToolNames mirrors the admin MCP registry. It is derived from the
// shared list in internal/mcp so the CLI bridge cannot keep stale tool names
// such as the retired create_faq_draft/update_faq_draft pair.
var adminWriteToolNames = func() map[string]bool {
	names := make(map[string]bool, len(mcp.AdminMCPWriteToolNames))
	for _, name := range mcp.AdminMCPWriteToolNames {
		names[name] = true
	}
	return names
}()

type mcpBridge struct {
	endpoint         string
	apiBaseURL       string
	readerEndpoint   bool
	token            string
	headers          http.Header
	client           *http.Client
	userAgent        string
	sessionID        string
	stdout           *bufio.Writer
	stderr           io.Writer
	toolsProbed      bool
	allowLocalUpload bool
	transcoder       avifTranscoder
}

func (a *App) runMCPBridge(args []string) int {
	flags := flag.NewFlagSet("mcp", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	endpoint := flags.String("endpoint", "", "remote MCP HTTP endpoint")
	apiBaseURLFlag := flags.String("api-base-url", "", "Core REST API base URL (defaults to config/env baseUrl or derived from --endpoint)")
	timeout := flags.Duration("timeout", 60*time.Second, "per-request HTTP timeout")
	var headers headerList
	flags.Var(&headers, "header", "additional HTTP header 'Name: Value' (repeatable)")

	positionals, err := parseInterspersed(flags, args)
	if err != nil {
		if errors.Is(err, flag.ErrHelp) {
			fmt.Fprint(a.Stdout, mcpUsage)
			return exitOK
		}
		return a.reportError(usageErrorf("%s", err))
	}
	if len(positionals) != 0 {
		return a.reportError(usageErrorf("unexpected arguments: %s", strings.Join(positionals, " ")))
	}
	if strings.TrimSpace(*endpoint) == "" {
		return a.reportError(usageErrorf("--endpoint is required"))
	}
	parsed, err := url.Parse(strings.TrimSpace(*endpoint))
	if err != nil || parsed.Host == "" || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return a.reportError(usageErrorf("--endpoint must be an absolute http(s) URL"))
	}
	if parsed.User != nil || parsed.Fragment != "" {
		return a.reportError(usageErrorf("--endpoint must not contain credentials or a fragment"))
	}

	resolvedAPIBaseURL := ""
	if strings.TrimSpace(*apiBaseURLFlag) != "" {
		normalized, normErr := NormalizeBaseURL(*apiBaseURLFlag)
		if normErr != nil {
			return a.reportError(usageErrorf("invalid --api-base-url: %s", normErr))
		}
		resolvedAPIBaseURL = normalized
	} else if a.Config.BaseURL != "" {
		resolvedAPIBaseURL = a.Config.BaseURL
	} else if derived, deriveErr := deriveAPIBaseURLFromEndpoint(parsed); deriveErr == nil {
		resolvedAPIBaseURL = derived
	}

	customHeaders := http.Header{}
	for _, raw := range headers {
		name, value, ok := strings.Cut(raw, ":")
		name = strings.TrimSpace(name)
		value = strings.TrimSpace(value)
		if !ok || name == "" {
			return a.reportError(usageErrorf("--header must use 'Name: Value'"))
		}
		if strings.EqualFold(name, "Authorization") {
			return a.reportError(usageErrorf("use DOCFABRIC_TOKEN or --token-file instead of an Authorization header"))
		}
		customHeaders.Add(name, value)
	}

	transcoder := a.AVIFTranscoder
	if transcoder == nil {
		transcoder = defaultAVIFTranscoderFactory()
	}

	bridge := &mcpBridge{
		endpoint:       parsed.String(),
		apiBaseURL:     resolvedAPIBaseURL,
		readerEndpoint: isReaderMCPEndpoint(parsed),
		token:          a.Config.token,
		headers:        customHeaders,
		client:         &http.Client{Timeout: *timeout},
		userAgent:      "docfabric-cli/" + version,
		stdout:         bufio.NewWriter(a.Stdout),
		stderr:         a.Stderr,
		transcoder:     transcoder,
	}
	defer bridge.stdout.Flush()

	// SIGINT/SIGTERM cancel the in-flight upstream request and end the bridge
	// with the documented runtime exit code instead of being converted into an
	// opaque read error. Stdin is read on a goroutine so a blocked Scan does not
	// swallow the signal while the process is idle.
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	type stdinLine struct {
		payload []byte
		err     error
	}
	lines := make(chan stdinLine)
	go func() {
		defer close(lines)
		scanner := bufio.NewScanner(a.Stdin)
		scanner.Buffer(make([]byte, 64*1024), maxMCPLineBytes)
		for scanner.Scan() {
			line := bytes.TrimSpace(scanner.Bytes())
			if len(line) == 0 {
				continue
			}
			item := stdinLine{payload: append([]byte(nil), line...)}
			select {
			case lines <- item:
			case <-ctx.Done():
				return
			}
		}
		if err := scanner.Err(); err != nil {
			select {
			case lines <- stdinLine{err: err}:
			case <-ctx.Done():
			}
		}
	}()

	for {
		select {
		case <-ctx.Done():
			fmt.Fprintf(a.Stderr, "mcp bridge: interrupted\n")
			return exitRuntime
		case item, ok := <-lines:
			if !ok {
				return exitOK
			}
			if item.err != nil {
				fmt.Fprintf(a.Stderr, "mcp bridge: read stdin: %s\n", item.err)
				return exitRuntime
			}
			if err := bridge.forward(ctx, item.payload); err != nil {
				fmt.Fprintf(a.Stderr, "mcp bridge: %s\n", err)
				return exitRuntime
			}
		}
	}
}

func isReaderMCPEndpoint(u *url.URL) bool {
	if u == nil {
		return false
	}
	trimmed := strings.TrimRight(u.Path, "/")
	return trimmed == "/_mcp" || strings.HasSuffix(trimmed, "/_mcp")
}

func deriveAPIBaseURLFromEndpoint(endpoint *url.URL) (string, error) {
	if endpoint == nil {
		return "", fmt.Errorf("endpoint is nil")
	}
	cloned := *endpoint
	cloned.RawQuery = ""
	cloned.Fragment = ""
	path := strings.TrimRight(cloned.Path, "/")
	path = strings.TrimSuffix(path, "/mcp/v1")
	cloned.Path = path
	cloned.RawPath = ""
	return NormalizeBaseURL(cloned.String())
}

type parsedRPCRequest struct {
	id            []byte
	wantsResponse bool
	validJSON     bool
	method        string
	paramsRaw     json.RawMessage
}

func parseIncomingRPC(payload []byte) parsedRPCRequest {
	var value any
	dec := json.NewDecoder(bytes.NewReader(payload))
	dec.UseNumber()
	if err := dec.Decode(&value); err != nil {
		return parsedRPCRequest{wantsResponse: true, validJSON: false}
	}
	switch typed := value.(type) {
	case []any:
		return parsedRPCRequest{wantsResponse: true, validJSON: true}
	case map[string]any:
		var out parsedRPCRequest
		out.validJSON = true
		if id, ok := typed["id"]; ok {
			out.id = mustJSON(id)
			out.wantsResponse = true
		}
		if method, ok := typed["method"].(string); ok {
			out.method = method
		}
		var rawMap map[string]json.RawMessage
		if json.Unmarshal(payload, &rawMap) == nil {
			out.paramsRaw = rawMap["params"]
		}
		return out
	default:
		return parsedRPCRequest{wantsResponse: true, validJSON: true}
	}
}

func (b *mcpBridge) forward(ctx context.Context, payload []byte) error {
	reqInfo := parseIncomingRPC(payload)
	if reqInfo.validJSON && reqInfo.wantsResponse && reqInfo.method == "tools/call" && !b.readerEndpoint {
		if handled, err := b.maybeHandleLocalToolCall(ctx, reqInfo); handled {
			return err
		}
	}

	// SSE responses are consumed event by event and written immediately; the
	// bridge never buffers the whole stream in memory.
	status, _, body, err := b.postToUpstream(ctx, payload, func(event []byte) error {
		if !reqInfo.wantsResponse {
			return nil
		}
		if reqInfo.method == "tools/list" {
			event = b.processToolsListPayload(event)
		}
		return b.writeCompactJSON(event)
	})
	if err != nil {
		return err
	}

	if status < 200 || status >= 300 {
		if !reqInfo.wantsResponse {
			fmt.Fprintf(b.stderr, "mcp bridge: HTTP %d from %s: %s\n", status, b.endpoint, sanitizeBody(body))
			return nil
		}
		return b.writeHTTPError(status, body, reqInfo.id)
	}
	if status == http.StatusAccepted || status == http.StatusNoContent {
		return nil
	}

	body = bytes.TrimSpace(body)
	if len(body) == 0 {
		return nil
	}
	if !reqInfo.wantsResponse {
		fmt.Fprintf(b.stderr, "mcp bridge: server returned a body for a notification: %s\n", sanitizeBody(body))
		return nil
	}
	if reqInfo.method == "tools/list" {
		body = b.processToolsListPayload(body)
	}
	return b.writeCompactJSON(body)
}

// postToUpstream sends one JSON-RPC payload. For text/event-stream responses
// each server event is handed to onEvent as soon as its blank-line terminator
// arrives; JSON responses are returned in body. Non-2xx bodies stay bounded and
// are returned for the caller's problem mapping.
func (b *mcpBridge) postToUpstream(ctx context.Context, payload []byte, onEvent func([]byte) error) (int, http.Header, []byte, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, b.endpoint, bytes.NewReader(payload))
	if err != nil {
		return 0, nil, nil, fmt.Errorf("build request: %w", err)
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Accept", "application/json, text/event-stream")
	request.Header.Set("User-Agent", b.userAgent)
	if b.token != "" {
		request.Header.Set("Authorization", "Bearer "+b.token)
	}
	for name, values := range b.headers {
		for _, value := range values {
			request.Header.Add(name, value)
		}
	}
	if b.sessionID != "" {
		request.Header.Set("Mcp-Session-Id", b.sessionID)
	}

	response, err := b.client.Do(request)
	if err != nil {
		if ctx.Err() != nil {
			return 0, nil, nil, ctx.Err()
		}
		return 0, nil, nil, fmt.Errorf("post %s: %w", b.endpoint, err)
	}
	defer response.Body.Close()
	if session := response.Header.Get("Mcp-Session-Id"); session != "" {
		b.sessionID = session
	}

	if response.StatusCode < 200 || response.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(response.Body, 1<<20))
		return response.StatusCode, response.Header, body, nil
	}
	if response.StatusCode == http.StatusAccepted || response.StatusCode == http.StatusNoContent {
		return response.StatusCode, response.Header, nil, nil
	}

	mediaType, _, _ := mime.ParseMediaType(response.Header.Get("Content-Type"))
	if mediaType == "text/event-stream" {
		if onEvent == nil {
			onEvent = func([]byte) error { return nil }
		}
		if err := readMCPEventStream(response.Body, onEvent); err != nil {
			return 0, nil, nil, err
		}
		return response.StatusCode, response.Header, nil, nil
	}

	body, err := io.ReadAll(io.LimitReader(response.Body, maxMCPResponseBytes+1))
	if err != nil {
		return 0, nil, nil, fmt.Errorf("read response: %w", err)
	}
	if len(body) > maxMCPResponseBytes {
		return 0, nil, nil, fmt.Errorf("response exceeds %d bytes", maxMCPResponseBytes)
	}
	return response.StatusCode, response.Header, body, nil
}

// readMCPEventStream parses an SSE response incrementally. A complete event is
// delivered on the blank separator line or at EOF. The total delivered payload
// stays under maxMCPResponseBytes and one line under maxMCPLineBytes, so a
// hostile or runaway stream fails instead of exhausting memory.
func readMCPEventStream(body io.Reader, onEvent func([]byte) error) error {
	scanner := bufio.NewScanner(body)
	scanner.Buffer(make([]byte, 64*1024), maxMCPLineBytes)
	var data bytes.Buffer
	total := 0
	flush := func() error {
		payload := bytes.TrimSpace(data.Bytes())
		data.Reset()
		if len(payload) == 0 {
			return nil
		}
		total += len(payload)
		if total > maxMCPResponseBytes {
			return fmt.Errorf("SSE response exceeds %d bytes", maxMCPResponseBytes)
		}
		return onEvent(payload)
	}
	for scanner.Scan() {
		line := scanner.Text()
		if line == "" {
			if err := flush(); err != nil {
				return err
			}
			continue
		}
		if strings.HasPrefix(line, ":") {
			continue
		}
		field, value, ok := strings.Cut(line, ":")
		if !ok {
			field, value = line, ""
		}
		if field != "data" {
			continue
		}
		value = strings.TrimPrefix(value, " ")
		if data.Len() > 0 {
			data.WriteByte('\n')
		}
		data.WriteString(value)
	}
	if err := scanner.Err(); err != nil {
		return fmt.Errorf("read SSE response: %w", err)
	}
	return flush()
}

func (b *mcpBridge) probeAdminWriteSupport(ctx context.Context) (int, []byte, error) {
	probePayload := mustJSON(map[string]any{
		"jsonrpc": "2.0",
		"id":      "docfabric-cli-probe-" + newUUID(),
		"method":  "tools/list",
	})
	status, _, body, err := b.postToUpstream(ctx, probePayload, func(event []byte) error {
		b.processToolsListPayload(event)
		return nil
	})
	if err != nil {
		return 0, nil, err
	}
	if status < 200 || status >= 300 {
		return status, body, nil
	}
	if len(bytes.TrimSpace(body)) > 0 {
		b.processToolsListPayload(bytes.TrimSpace(body))
	}
	return status, nil, nil
}

func (b *mcpBridge) processToolsListPayload(payload []byte) []byte {
	if b.readerEndpoint {
		b.toolsProbed = true
		b.allowLocalUpload = false
		return payload
	}

	var envelope map[string]any
	dec := json.NewDecoder(bytes.NewReader(payload))
	dec.UseNumber()
	if err := dec.Decode(&envelope); err != nil {
		return payload
	}
	if _, hasErr := envelope["error"]; hasErr {
		return payload
	}
	result, ok := envelope["result"].(map[string]any)
	if !ok {
		return payload
	}
	tools, ok := result["tools"].([]any)
	if !ok {
		return payload
	}

	b.toolsProbed = true
	if !hasAdminWriteTool(tools) {
		b.allowLocalUpload = false
		return payload
	}
	b.allowLocalUpload = true

	for _, item := range tools {
		if toolMap, ok := item.(map[string]any); ok {
			if name, _ := toolMap["name"].(string); name == "upload_local_asset" {
				return payload
			}
		}
	}

	result["tools"] = append(tools, uploadLocalAssetToolDefinition())
	encoded, err := json.Marshal(envelope)
	if err != nil {
		return payload
	}
	return encoded
}

func hasAdminWriteTool(tools []any) bool {
	for _, item := range tools {
		toolMap, ok := item.(map[string]any)
		if !ok {
			continue
		}
		name, _ := toolMap["name"].(string)
		if adminWriteToolNames[name] {
			return true
		}
		if annotations, ok := toolMap["annotations"].(map[string]any); ok {
			if readOnly, exists := annotations["readOnlyHint"].(bool); exists && !readOnly {
				return true
			}
		}
	}
	return false
}

func uploadLocalAssetToolDefinition() map[string]any {
	return map[string]any{
		"name":        "upload_local_asset",
		"description": "Upload a local image or PDF file from disk (up to 8 MiB) to a Project Asset library without putting base64 in the prompt. Automatically transcodes .avif files to PNG on the host, deduplicates by SHA-256 via list_assets, and uploads via Core REST.",
		"inputSchema": map[string]any{
			"type":                 "object",
			"additionalProperties": false,
			"required":             []string{"projectId", "filePath"},
			"properties": map[string]any{
				"projectId": map[string]any{
					"type":        "string",
					"description": "Target Project ID.",
				},
				"filePath": map[string]any{
					"type":        "string",
					"description": "Local filesystem path to the image or PDF file.",
				},
				"name": map[string]any{
					"type":        "string",
					"description": "Optional Asset file/display name (defaults to file basename, or .png when transcoding .avif).",
				},
				"defaultAltText": map[string]any{
					"type":        "string",
					"description": "Optional default alt text (<= 2000 bytes).",
				},
				"folderId": map[string]any{
					"type":        "string",
					"description": "Optional Asset folder ID in the same Project.",
				},
				"idempotencyKey": map[string]any{
					"type":        "string",
					"description": "Optional idempotency key (16..128 [A-Za-z0-9_-] characters).",
				},
			},
		},
		"annotations": map[string]any{
			"readOnlyHint":    false,
			"destructiveHint": false,
			"idempotentHint":  true,
		},
	}
}

func (b *mcpBridge) maybeHandleLocalToolCall(ctx context.Context, reqInfo parsedRPCRequest) (bool, error) {
	trimmedParams := bytes.TrimSpace(reqInfo.paramsRaw)
	if len(trimmedParams) == 0 || trimmedParams[0] != '{' {
		return false, nil
	}
	var params struct {
		Name      string          `json:"name"`
		Arguments json.RawMessage `json:"arguments"`
	}
	if err := json.Unmarshal(trimmedParams, &params); err != nil {
		return false, nil
	}
	if params.Name != "upload_local_asset" {
		return false, nil
	}

	if !b.toolsProbed {
		status, errBody, err := b.probeAdminWriteSupport(ctx)
		if err != nil {
			return true, err
		}
		if status < 200 || status >= 300 {
			return true, b.writeHTTPError(status, errBody, reqInfo.id)
		}
	}

	if !b.allowLocalUpload {
		return true, b.writeToolResult(reqInfo.id, true, map[string]any{
			"code":      "TOKEN_SCOPE_READ_ONLY",
			"message":   "API token accessScope is read_only; write tools are forbidden",
			"retryable": false,
		})
	}

	rawArgs := bytes.TrimSpace(params.Arguments)
	if len(rawArgs) == 0 || string(rawArgs) == "null" {
		rawArgs = []byte("{}")
	} else if rawArgs[0] != '{' {
		return true, b.writeJSONRPCError(reqInfo.id, -32602, "Invalid params")
	}

	return true, b.executeUploadLocalAsset(ctx, reqInfo.id, rawArgs)
}

func (b *mcpBridge) executeUploadLocalAsset(ctx context.Context, idRaw []byte, rawArgs []byte) error {
	var args struct {
		ProjectID      string  `json:"projectId"`
		FilePath       string  `json:"filePath"`
		Name           *string `json:"name"`
		DefaultAltText *string `json:"defaultAltText"`
		FolderID       *string `json:"folderId"`
		IdempotencyKey *string `json:"idempotencyKey"`
	}
	dec := json.NewDecoder(bytes.NewReader(rawArgs))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&args); err != nil {
		return b.writeToolValidationError(idRaw, "", "Invalid tool arguments")
	}
	var extra any
	if dec.Decode(&extra) != io.EOF {
		return b.writeToolValidationError(idRaw, "", "Invalid tool arguments")
	}

	if !assetIDPattern.MatchString(args.ProjectID) {
		return b.writeToolValidationError(idRaw, "/projectId", "invalid projectId")
	}
	if strings.TrimSpace(args.FilePath) == "" || !utf8.ValidString(args.FilePath) || strings.ContainsRune(args.FilePath, 0) {
		return b.writeToolValidationError(idRaw, "/filePath", "filePath must not be empty")
	}
	overrideName := ""
	if args.Name != nil {
		trimmed := strings.TrimSpace(*args.Name)
		if trimmed == "" || !utf8.ValidString(trimmed) || strings.ContainsRune(trimmed, 0) {
			return b.writeToolValidationError(idRaw, "/name", "name must not be empty")
		}
		overrideName = trimmed
	}
	var altText string
	hasAlt := false
	if args.DefaultAltText != nil {
		if !utf8.ValidString(*args.DefaultAltText) || strings.ContainsRune(*args.DefaultAltText, 0) || len(*args.DefaultAltText) > maxAltTextBytes {
			return b.writeToolValidationError(idRaw, "/defaultAltText", "defaultAltText must be valid UTF-8 and <= 2000 bytes")
		}
		altText = *args.DefaultAltText
		hasAlt = true
	}
	folderID := ""
	if args.FolderID != nil {
		if !assetIDPattern.MatchString(*args.FolderID) {
			return b.writeToolValidationError(idRaw, "/folderId", "invalid folderId")
		}
		folderID = *args.FolderID
	}
	idempotencyKey := ""
	if args.IdempotencyKey != nil {
		if !assetKeyPattern.MatchString(*args.IdempotencyKey) {
			return b.writeToolValidationError(idRaw, "/idempotencyKey", "idempotencyKey must be 16..128 characters of [A-Za-z0-9_-]")
		}
		idempotencyKey = *args.IdempotencyKey
	}

	prepared, err := prepareLocalAsset(ctx, args.FilePath, overrideName, b.transcoder)
	if err != nil {
		return b.writeAssetCallError(idRaw, err)
	}

	found, err := lookupAssetBySHA256ViaMCP(ctx, b.client, b.endpoint, b.token, b.headers, b.userAgent, &b.sessionID, args.ProjectID, prepared.sha256, false)
	if err != nil {
		return b.writeAssetCallError(idRaw, err)
	}
	if found != nil {
		return b.writeToolResult(idRaw, false, *found)
	}

	if b.apiBaseURL == "" {
		return b.writeToolResult(idRaw, true, map[string]any{
			"code":      "INTERNAL_ERROR",
			"message":   "Core REST API base URL could not be resolved; pass --api-base-url or --base-url",
			"retryable": false,
		})
	}

	restClient := &Client{
		BaseURL:   b.apiBaseURL,
		Token:     b.token,
		UserAgent: b.userAgent,
		HTTP:      b.client,
	}
	created, err := createAssetViaREST(ctx, restClient, prepared, assetUploadOptions{
		ProjectID:         args.ProjectID,
		Name:              prepared.name,
		DefaultAltText:    altText,
		HasDefaultAltText: hasAlt,
		FolderID:          folderID,
		IdempotencyKey:    idempotencyKey,
	}, b.headers)
	if err != nil {
		return b.writeAssetCallError(idRaw, err)
	}
	return b.writeToolResult(idRaw, false, created)
}

func (b *mcpBridge) writeToolValidationError(idRaw []byte, pointer, message string) error {
	payload := map[string]any{
		"code":      "VALIDATION_FAILED",
		"message":   message,
		"retryable": false,
	}
	if pointer != "" {
		payload["details"] = map[string]any{
			"errors": []map[string]string{{"pointer": pointer, "code": "invalid"}},
		}
	}
	return b.writeToolResult(idRaw, true, payload)
}

func (b *mcpBridge) writeAssetCallError(idRaw []byte, err error) error {
	var localErr *localAssetError
	if errors.As(err, &localErr) {
		payload := map[string]any{
			"code":      localErr.code,
			"message":   localErr.message,
			"retryable": localErr.retryable,
		}
		if len(localErr.details) > 0 {
			payload["details"] = localErr.details
		}
		return b.writeToolResult(idRaw, true, payload)
	}
	var apiErr *APIError
	if errors.As(err, &apiErr) {
		if apiErr.Status == http.StatusUnauthorized {
			raw := mustJSON(map[string]any{
				"code":    firstNonEmpty(apiErr.Code, "UNAUTHENTICATED"),
				"traceId": apiErr.TraceID,
			})
			return b.writeHTTPError(apiErr.Status, raw, idRaw)
		}
		code := firstNonEmpty(apiErr.Code, "HTTP_ERROR")
		payload := map[string]any{
			"code":      code,
			"message":   apiErr.Error(),
			"retryable": apiErr.Status == http.StatusTooManyRequests || apiErr.Status >= 500,
		}
		if len(apiErr.Details) > 0 {
			payload["details"] = apiErr.Details
		}
		return b.writeToolResult(idRaw, true, payload)
	}
	return b.writeToolResult(idRaw, true, map[string]any{
		"code":      "INTERNAL_ERROR",
		"message":   err.Error(),
		"retryable": false,
	})
}

func (b *mcpBridge) writeToolResult(id []byte, isError bool, payload any) error {
	encoded, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	result := map[string]any{
		"content": []map[string]any{{
			"type": "text",
			"text": string(encoded),
		}},
		"structuredContent": payload,
	}
	if isError {
		result["isError"] = true
	}
	envelope := map[string]any{
		"jsonrpc": "2.0",
		"id":      jsonRaw(id),
		"result":  result,
	}
	return b.writeCompactJSON(mustJSON(envelope))
}

func (b *mcpBridge) writeJSONRPCError(id []byte, code int, message string) error {
	envelope := map[string]any{
		"jsonrpc": "2.0",
		"error": map[string]any{
			"code":    code,
			"message": message,
		},
	}
	if len(id) > 0 {
		envelope["id"] = jsonRaw(id)
	} else {
		envelope["id"] = nil
	}
	return b.writeCompactJSON(mustJSON(envelope))
}

func (b *mcpBridge) writeHTTPError(status int, body []byte, id []byte) error {
	code := "HTTP_ERROR"
	traceID := ""
	var problem struct {
		Code    string `json:"code"`
		TraceID string `json:"traceId"`
	}
	if jsonUnmarshalQuiet(body, &problem) == nil {
		if problem.Code != "" {
			code = problem.Code
		}
		traceID = problem.TraceID
	}
	message := fmt.Sprintf("HTTP %d %s", status, http.StatusText(status))
	if status == http.StatusUnauthorized {
		message += " (check DOCFABRIC_TOKEN or --token-file)"
	}
	data := map[string]any{"status": status, "code": code}
	if traceID != "" {
		data["traceId"] = traceID
	}
	errorObject := map[string]any{
		"jsonrpc": "2.0",
		"error": map[string]any{
			"code":    -32000,
			"message": message,
			"data":    data,
		},
	}
	if len(id) > 0 {
		errorObject["id"] = jsonRaw(id)
	} else {
		errorObject["id"] = nil
	}
	return b.writeCompactJSON(mustJSON(errorObject))
}

func (b *mcpBridge) writeCompactJSON(payload []byte) error {
	var compact bytes.Buffer
	if err := compactJSON(&compact, payload); err != nil {
		// Pass through non-JSON bodies rather than corrupting them.
		compact.Reset()
		compact.Write(bytes.TrimSpace(payload))
	}
	if compact.Len() == 0 {
		return nil
	}
	if _, err := b.stdout.Write(compact.Bytes()); err != nil {
		return fmt.Errorf("write stdout: %w", err)
	}
	if err := b.stdout.WriteByte('\n'); err != nil {
		return fmt.Errorf("write stdout: %w", err)
	}
	return b.stdout.Flush()
}

// inspectJSONRPC returns the raw id, whether a response should be written, and
// whether the payload is valid JSON. Batch arrays are treated as requests.
func inspectJSONRPC(payload []byte) ([]byte, bool, bool) {
	info := parseIncomingRPC(payload)
	return info.id, info.wantsResponse, info.validJSON
}

// parseSSE extracts JSON data payloads from an event-stream body.
func parseSSE(body []byte) [][]byte {
	var events [][]byte
	var data bytes.Buffer
	flush := func() {
		payload := bytes.TrimSpace(data.Bytes())
		if len(payload) > 0 {
			events = append(events, append([]byte(nil), payload...))
		}
		data.Reset()
	}
	scanner := bufio.NewScanner(bytes.NewReader(body))
	scanner.Buffer(make([]byte, 64*1024), maxMCPLineBytes)
	for scanner.Scan() {
		line := scanner.Text()
		if line == "" {
			flush()
			continue
		}
		if strings.HasPrefix(line, ":") {
			continue
		}
		field, value, ok := strings.Cut(line, ":")
		if !ok {
			field, value = line, ""
		}
		if field != "data" {
			continue
		}
		value = strings.TrimPrefix(value, " ")
		if data.Len() > 0 {
			data.WriteByte('\n')
		}
		data.WriteString(value)
	}
	flush()
	return events
}

const mcpUsage = `usage: docfabric mcp --endpoint <url> [flags]

flags:
  --endpoint <url>           remote MCP HTTP endpoint (absolute http/https URL)
  --api-base-url <url>       Core REST API base URL (defaults to config/env baseUrl or derived from --endpoint)
  --header 'Name: Value'     additional request header (repeatable; not Authorization)
  --timeout <duration>       per-request timeout (default 60s)
  --help                     print this help

The bridge reads newline-delimited JSON-RPC 2.0 from stdin and writes responses
to stdout. Logs and diagnostics go to stderr. Use DOCFABRIC_TOKEN or
--token-file for Bearer-protected endpoints.
`

func jsonUnmarshalQuiet(data []byte, value any) error {
	return json.Unmarshal(data, value)
}

func jsonRaw(raw []byte) any {
	var value any
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	if err := dec.Decode(&value); err != nil {
		return nil
	}
	return value
}

func mustJSON(value any) []byte {
	data, _ := json.Marshal(value)
	return data
}

func compactJSON(destination *bytes.Buffer, payload []byte) error {
	return json.Compact(destination, payload)
}
