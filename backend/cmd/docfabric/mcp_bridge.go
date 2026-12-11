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
	"strings"
	"time"
)

const maxMCPLineBytes = 16 << 20
const maxMCPResponseBytes = 32 << 20

type headerList []string

func (h *headerList) String() string { return strings.Join(*h, ", ") }
func (h *headerList) Set(value string) error {
	*h = append(*h, value)
	return nil
}

type mcpBridge struct {
	endpoint  string
	token     string
	headers   http.Header
	client    *http.Client
	userAgent string
	sessionID string
	stdout    *bufio.Writer
	stderr    io.Writer
}

func (a *App) runMCPBridge(args []string) int {
	flags := flag.NewFlagSet("mcp", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	endpoint := flags.String("endpoint", "", "remote MCP HTTP endpoint")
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

	bridge := &mcpBridge{
		endpoint:  parsed.String(),
		token:     a.Config.token,
		headers:   customHeaders,
		client:    &http.Client{Timeout: *timeout},
		userAgent: "docfabric-cli/" + version,
		stdout:    bufio.NewWriter(a.Stdout),
		stderr:    a.Stderr,
	}
	defer bridge.stdout.Flush()

	scanner := bufio.NewScanner(a.Stdin)
	scanner.Buffer(make([]byte, 64*1024), maxMCPLineBytes)
	for scanner.Scan() {
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			continue
		}
		if err := bridge.forward(context.Background(), append([]byte(nil), line...)); err != nil {
			fmt.Fprintf(a.Stderr, "mcp bridge: %s\n", err)
			return exitRuntime
		}
	}
	if err := scanner.Err(); err != nil {
		fmt.Fprintf(a.Stderr, "mcp bridge: read stdin: %s\n", err)
		return exitRuntime
	}
	return exitOK
}

func (b *mcpBridge) forward(ctx context.Context, payload []byte) error {
	id, wantsResponse, validJSON := inspectJSONRPC(payload)
	if !validJSON {
		wantsResponse = true
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, b.endpoint, bytes.NewReader(payload))
	if err != nil {
		return fmt.Errorf("build request: %w", err)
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
			return ctx.Err()
		}
		return fmt.Errorf("post %s: %w", b.endpoint, err)
	}
	defer response.Body.Close()
	if session := response.Header.Get("Mcp-Session-Id"); session != "" {
		b.sessionID = session
	}

	if response.StatusCode < 200 || response.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(response.Body, 1<<20))
		if !wantsResponse {
			fmt.Fprintf(b.stderr, "mcp bridge: HTTP %d from %s: %s\n", response.StatusCode, b.endpoint, sanitizeBody(body))
			return nil
		}
		return b.writeHTTPError(response.StatusCode, body, id)
	}
	if response.StatusCode == http.StatusAccepted || response.StatusCode == http.StatusNoContent {
		return nil
	}

	mediaType, _, _ := mime.ParseMediaType(response.Header.Get("Content-Type"))
	if mediaType == "text/event-stream" {
		body, err := io.ReadAll(io.LimitReader(response.Body, maxMCPResponseBytes+1))
		if err != nil {
			return fmt.Errorf("read SSE response: %w", err)
		}
		if len(body) > maxMCPResponseBytes {
			return fmt.Errorf("SSE response exceeds %d bytes", maxMCPResponseBytes)
		}
		for _, event := range parseSSE(body) {
			if !wantsResponse {
				continue
			}
			if err := b.writeCompactJSON(event); err != nil {
				return err
			}
		}
		return nil
	}

	body, err := io.ReadAll(io.LimitReader(response.Body, maxMCPResponseBytes+1))
	if err != nil {
		return fmt.Errorf("read response: %w", err)
	}
	if len(body) > maxMCPResponseBytes {
		return fmt.Errorf("response exceeds %d bytes", maxMCPResponseBytes)
	}
	body = bytes.TrimSpace(body)
	if len(body) == 0 {
		return nil
	}
	if !wantsResponse {
		fmt.Fprintf(b.stderr, "mcp bridge: server returned a body for a notification: %s\n", sanitizeBody(body))
		return nil
	}
	return b.writeCompactJSON(body)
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
	var value any
	if err := jsonUnmarshalQuiet(payload, &value); err != nil {
		return nil, true, false
	}
	switch typed := value.(type) {
	case []any:
		return nil, true, true
	case map[string]any:
		if id, ok := typed["id"]; ok {
			raw := mustJSON(id)
			return raw, true, true
		}
		return nil, false, true
	default:
		return nil, true, true
	}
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
	if err := json.Unmarshal(raw, &value); err != nil {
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
