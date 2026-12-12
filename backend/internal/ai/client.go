package ai

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"time"
)

const (
	maxJSONResponseBytes  = 8 << 20 // 8 MiB
	maxProbeResponseBytes = 64 << 10
	maxSSEScannerBytes    = 1 << 20 // 1 MiB per SSE line
	maxStreamContentBytes = 8 << 20 // 8 MiB accumulated assistant content
	maxStreamEventBytes   = 1 << 20 // 1 MiB per SSE event payload
	maxErrorMessageRunes  = 500
)

// ChatMessage represents a single OpenAI-compatible chat message.
type ChatMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

// ChatRequest configures a chat/completions call.
type ChatRequest struct {
	Messages        []ChatMessage
	Temperature     *float32
	MaxOutputTokens *int
	ResponseFormat  *string
}

// TokenUsage reports prompt and completion token counts returned by an upstream model.
type TokenUsage struct {
	PromptTokens     int
	CompletionTokens int
	TotalTokens      int
}

// ChatResponse is the result of a non-streaming or completed streaming chat call.
type ChatResponse struct {
	Content      string
	Model        string
	FinishReason string
	Usage        TokenUsage
}

// ChatStreamChunk represents one incremental delta emitted by SSE chat streaming.
type ChatStreamChunk struct {
	Delta        string
	FinishReason string
}

// EmbeddingRequest requests vector embeddings for one or more text inputs.
type EmbeddingRequest struct {
	Inputs []string
}

// EmbeddingResponse returns dense float32 vectors ordered identically to Inputs.
type EmbeddingResponse struct {
	Model      string
	Embeddings [][]float32
	Usage      TokenUsage
}

// ProbeResult captures non-persisted test-connection diagnostics.
type ProbeResult struct {
	OK             bool
	Source         ProviderSource
	Model          string
	LatencyMs      int
	DiagnosticCode string
	ErrorMessage   string
	CheckedAt      time.Time
}

// UpstreamError represents a classified failure returned by an AI endpoint.
type UpstreamError struct {
	StatusCode     int
	DiagnosticCode string
	Message        string
}

func (e *UpstreamError) Error() string {
	return fmt.Sprintf("%s: %s", e.DiagnosticCode, e.Message)
}

// Client executes OpenAI-Compatible chat, embedding, and connection probe requests
// through an SSRF-hardened HTTP transport.
type Client struct {
	httpClient     *http.Client
	streamClient   *http.Client
	allowLoopback  bool
	allowPrivate   bool
	requestTimeout time.Duration
	probeTimeout   time.Duration
}

// NewClient creates an OpenAI-Compatible AI client governed by env's SSRF and timeout settings.
func NewClient(env EnvConfig) *Client {
	reqTimeout := env.RequestTimeout
	if reqTimeout <= 0 {
		reqTimeout = DefaultRequestTimeout
	}
	probeTimeout := env.ProbeTimeout
	if probeTimeout <= 0 {
		probeTimeout = DefaultProbeTimeout
	}
	return &Client{
		httpClient:     NewSSRFSafeHTTPClient(env.AllowLoopback, env.AllowPrivate, reqTimeout),
		streamClient:   NewSSRFSafeHTTPClient(env.AllowLoopback, env.AllowPrivate, 0),
		allowLoopback:  env.AllowLoopback,
		allowPrivate:   env.AllowPrivate,
		requestTimeout: reqTimeout,
		probeTimeout:   probeTimeout,
	}
}

// WithHTTPClients overrides the underlying HTTP clients (testing only).
func (c *Client) WithHTTPClients(std, stream *http.Client) *Client {
	if std != nil {
		c.httpClient = std
	}
	if stream != nil {
		c.streamClient = stream
	}
	return c
}

// ChatCompletion executes a synchronous POST /chat/completions request.
func (c *Client) ChatCompletion(ctx context.Context, ep ResolvedEndpoint, req ChatRequest) (ChatResponse, error) {
	if _, err := ValidateEndpointURLSSRF(ep.BaseURL, c.allowLoopback, c.allowPrivate); err != nil {
		return ChatResponse{}, &UpstreamError{DiagnosticCode: "SSRF_BLOCKED", Message: "endpoint URL rejected by SSRF policy"}
	}
	payload := buildChatPayload(ep, req, false)
	bodyBytes, err := json.Marshal(payload)
	if err != nil {
		return ChatResponse{}, err
	}
	callCtx, cancel := context.WithTimeout(ctx, c.requestTimeout)
	defer cancel()

	httpReq, err := http.NewRequestWithContext(callCtx, http.MethodPost, strings.TrimRight(ep.BaseURL, "/")+"/chat/completions", bytes.NewReader(bodyBytes))
	if err != nil {
		return ChatResponse{}, err
	}
	applyOpenAIHeaders(httpReq, ep.APIKey, "application/json")

	resp, err := c.httpClient.Do(httpReq)
	if err != nil {
		return ChatResponse{}, classifyUpstreamRequestErr(err, ep.APIKey)
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxJSONResponseBytes))
	if err != nil {
		return ChatResponse{}, &UpstreamError{DiagnosticCode: "READ_FAILED", Message: "failed to read model response"}
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return ChatResponse{}, classifyHTTPStatus(resp.StatusCode, raw, ep.APIKey)
	}

	var decoded openAIChatCompletionResponse
	if err := json.Unmarshal(raw, &decoded); err != nil || len(decoded.Choices) == 0 {
		return ChatResponse{}, &UpstreamError{DiagnosticCode: "INVALID_RESPONSE", Message: "unexpected chat completion payload"}
	}
	model := decoded.Model
	if model == "" {
		model = ep.Model
	}
	return ChatResponse{
		Content:      decoded.Choices[0].Message.Content,
		Model:        model,
		FinishReason: decoded.Choices[0].FinishReason,
		Usage: TokenUsage{
			PromptTokens:     decoded.Usage.PromptTokens,
			CompletionTokens: decoded.Usage.CompletionTokens,
			TotalTokens:      decoded.Usage.TotalTokens,
		},
	}, nil
}

// ChatCompletionStream executes a streaming SSE POST /chat/completions request and invokes onDelta per chunk.
func (c *Client) ChatCompletionStream(ctx context.Context, ep ResolvedEndpoint, req ChatRequest, onDelta func(ChatStreamChunk) error) (ChatResponse, error) {
	if _, err := ValidateEndpointURLSSRF(ep.BaseURL, c.allowLoopback, c.allowPrivate); err != nil {
		return ChatResponse{}, &UpstreamError{DiagnosticCode: "SSRF_BLOCKED", Message: "endpoint URL rejected by SSRF policy"}
	}
	payload := buildChatPayload(ep, req, true)
	bodyBytes, err := json.Marshal(payload)
	if err != nil {
		return ChatResponse{}, err
	}
	callCtx, cancel := context.WithTimeout(ctx, c.requestTimeout)
	defer cancel()

	httpReq, err := http.NewRequestWithContext(callCtx, http.MethodPost, strings.TrimRight(ep.BaseURL, "/")+"/chat/completions", bytes.NewReader(bodyBytes))
	if err != nil {
		return ChatResponse{}, err
	}
	applyOpenAIHeaders(httpReq, ep.APIKey, "text/event-stream")

	resp, err := c.streamClient.Do(httpReq)
	if err != nil {
		return ChatResponse{}, classifyUpstreamRequestErr(err, ep.APIKey)
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, maxProbeResponseBytes))
		return ChatResponse{}, classifyHTTPStatus(resp.StatusCode, raw, ep.APIKey)
	}

	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 0, 64*1024), maxSSEScannerBytes)

	var out ChatResponse
	out.Model = ep.Model
	var contentBuilder strings.Builder
	var dataLines []string

	processEvent := func() (done bool, err error) {
		if len(dataLines) == 0 {
			return false, nil
		}
		joined := strings.TrimSpace(strings.Join(dataLines, "\n"))
		dataLines = dataLines[:0]
		if joined == "" {
			return false, nil
		}
		if joined == "[DONE]" {
			return true, nil
		}
		var chunk openAIChatStreamResponse
		if err := json.Unmarshal([]byte(joined), &chunk); err != nil {
			return false, &UpstreamError{DiagnosticCode: "INVALID_STREAM_PAYLOAD", Message: "malformed SSE chunk from model endpoint"}
		}
		if chunk.Model != "" {
			out.Model = chunk.Model
		}
		if chunk.Usage != nil {
			out.Usage = TokenUsage{
				PromptTokens:     chunk.Usage.PromptTokens,
				CompletionTokens: chunk.Usage.CompletionTokens,
				TotalTokens:      chunk.Usage.TotalTokens,
			}
		}
		if len(chunk.Choices) > 0 {
			delta := chunk.Choices[0].Delta.Content
			finish := chunk.Choices[0].FinishReason
			if finish != "" {
				out.FinishReason = finish
			}
			if delta != "" {
				if contentBuilder.Len()+len(delta) > maxStreamContentBytes {
					return false, &UpstreamError{DiagnosticCode: "STREAM_TOO_LARGE", Message: "streamed model response exceeds the safe size limit"}
				}
				contentBuilder.WriteString(delta)
			}
			if (delta != "" || finish != "") && onDelta != nil {
				if err := onDelta(ChatStreamChunk{Delta: delta, FinishReason: finish}); err != nil {
					return false, err
				}
			}
		}
		return false, nil
	}

	for scanner.Scan() {
		if err := callCtx.Err(); err != nil {
			return out, classifyUpstreamRequestErr(err, ep.APIKey)
		}
		line := strings.TrimRight(scanner.Text(), "\r")
		if line == "" {
			done, err := processEvent()
			if err != nil {
				return out, err
			}
			if done {
				break
			}
			continue
		}
		if strings.HasPrefix(line, ":") {
			continue
		}
		if strings.HasPrefix(line, "data:") {
			val := strings.TrimPrefix(line, "data:")
			val = strings.TrimPrefix(val, " ")
			eventBytes := len(val)
			for _, existing := range dataLines {
				eventBytes += len(existing) + 1
			}
			if eventBytes > maxStreamEventBytes {
				return out, &UpstreamError{DiagnosticCode: "STREAM_TOO_LARGE", Message: "SSE event payload exceeds the safe size limit"}
			}
			dataLines = append(dataLines, val)
		}
	}
	if err := scanner.Err(); err != nil {
		if callCtx.Err() != nil {
			return out, classifyUpstreamRequestErr(callCtx.Err(), ep.APIKey)
		}
		return out, &UpstreamError{DiagnosticCode: "STREAM_READ_FAILED", Message: "interrupted while reading SSE stream"}
	}
	if _, err := processEvent(); err != nil {
		return out, err
	}
	out.Content = contentBuilder.String()
	return out, nil
}

// CreateEmbeddings requests vector embeddings via POST /embeddings.
func (c *Client) CreateEmbeddings(ctx context.Context, ep ResolvedEndpoint, req EmbeddingRequest) (EmbeddingResponse, error) {
	if _, err := ValidateEndpointURLSSRF(ep.BaseURL, c.allowLoopback, c.allowPrivate); err != nil {
		return EmbeddingResponse{}, &UpstreamError{DiagnosticCode: "SSRF_BLOCKED", Message: "endpoint URL rejected by SSRF policy"}
	}
	if len(req.Inputs) == 0 {
		return EmbeddingResponse{}, errors.New("embedding inputs cannot be empty")
	}
	payload := map[string]any{
		"model": ep.Model,
		"input": req.Inputs,
	}
	bodyBytes, err := json.Marshal(payload)
	if err != nil {
		return EmbeddingResponse{}, err
	}
	callCtx, cancel := context.WithTimeout(ctx, c.requestTimeout)
	defer cancel()

	httpReq, err := http.NewRequestWithContext(callCtx, http.MethodPost, strings.TrimRight(ep.BaseURL, "/")+"/embeddings", bytes.NewReader(bodyBytes))
	if err != nil {
		return EmbeddingResponse{}, err
	}
	applyOpenAIHeaders(httpReq, ep.APIKey, "application/json")

	resp, err := c.httpClient.Do(httpReq)
	if err != nil {
		return EmbeddingResponse{}, classifyUpstreamRequestErr(err, ep.APIKey)
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxJSONResponseBytes))
	if err != nil {
		return EmbeddingResponse{}, &UpstreamError{DiagnosticCode: "READ_FAILED", Message: "failed to read embedding response"}
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return EmbeddingResponse{}, classifyHTTPStatus(resp.StatusCode, raw, ep.APIKey)
	}

	var decoded openAIEmbeddingResponse
	if err := json.Unmarshal(raw, &decoded); err != nil || len(decoded.Data) == 0 {
		return EmbeddingResponse{}, &UpstreamError{DiagnosticCode: "INVALID_RESPONSE", Message: "unexpected embedding payload"}
	}
	vectors := make([][]float32, len(decoded.Data))
	for _, item := range decoded.Data {
		if item.Index < 0 || item.Index >= len(vectors) {
			return EmbeddingResponse{}, &UpstreamError{DiagnosticCode: "INVALID_RESPONSE", Message: "embedding index out of bounds"}
		}
		vectors[item.Index] = item.Embedding
	}
	for _, v := range vectors {
		if len(v) == 0 {
			return EmbeddingResponse{}, &UpstreamError{DiagnosticCode: "INVALID_RESPONSE", Message: "empty embedding vector returned"}
		}
	}
	model := decoded.Model
	if model == "" {
		model = ep.Model
	}
	return EmbeddingResponse{
		Model:      model,
		Embeddings: vectors,
		Usage: TokenUsage{
			PromptTokens: decoded.Usage.PromptTokens,
			TotalTokens:  decoded.Usage.TotalTokens,
		},
	}, nil
}

// ProbeConnection executes a minimal non-persisted capability check against ep.
func (c *Client) ProbeConnection(ctx context.Context, ep ResolvedEndpoint, cap Capability) ProbeResult {
	now := time.Now().UTC()
	out := ProbeResult{
		Source:    ep.Source,
		Model:     ep.Model,
		CheckedAt: now,
	}
	if ep.Source == SourceUnconfigured || ep.BaseURL == "" || ep.Model == "" {
		out.DiagnosticCode = "UNCONFIGURED"
		out.ErrorMessage = "no configured endpoint for this capability"
		return out
	}
	if _, err := ValidateEndpointURLSSRF(ep.BaseURL, c.allowLoopback, c.allowPrivate); err != nil {
		out.DiagnosticCode = "SSRF_BLOCKED"
		out.ErrorMessage = "endpoint URL is blocked by SSRF policy"
		return out
	}

	probeCtx, cancel := context.WithTimeout(ctx, c.probeTimeout)
	defer cancel()

	var targetPath string
	var body map[string]any
	switch cap {
	case CapabilityEmbedding:
		targetPath = "/embeddings"
		body = map[string]any{
			"model": ep.Model,
			"input": "ping",
		}
	default:
		targetPath = "/chat/completions"
		body = map[string]any{
			"model": ep.Model,
			"messages": []map[string]string{
				{"role": "user", "content": "ping"},
			},
			"max_tokens": 1,
			"stream":     false,
		}
	}
	rawPayload, err := json.Marshal(body)
	if err != nil {
		out.DiagnosticCode = "INVALID_REQUEST"
		out.ErrorMessage = "failed to encode probe payload"
		return out
	}
	httpReq, err := http.NewRequestWithContext(probeCtx, http.MethodPost, strings.TrimRight(ep.BaseURL, "/")+targetPath, bytes.NewReader(rawPayload))
	if err != nil {
		out.DiagnosticCode = "INVALID_URL"
		out.ErrorMessage = "failed to construct probe request"
		return out
	}
	applyOpenAIHeaders(httpReq, ep.APIKey, "application/json")

	started := time.Now()
	resp, err := c.httpClient.Do(httpReq)
	latency := int(time.Since(started).Milliseconds())
	if latency < 0 {
		latency = 0
	}
	if err != nil {
		uErr := classifyUpstreamRequestErr(err, ep.APIKey)
		out.LatencyMs = latency
		out.DiagnosticCode = uErr.DiagnosticCode
		out.ErrorMessage = uErr.Message
		return out
	}
	defer resp.Body.Close()
	out.LatencyMs = latency

	rawResp, err := io.ReadAll(io.LimitReader(resp.Body, maxProbeResponseBytes))
	if err != nil {
		out.DiagnosticCode = "READ_FAILED"
		out.ErrorMessage = "failed to read probe response"
		return out
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		uErr := classifyHTTPStatus(resp.StatusCode, rawResp, ep.APIKey)
		out.DiagnosticCode = uErr.DiagnosticCode
		out.ErrorMessage = uErr.Message
		return out
	}
	if cap == CapabilityEmbedding {
		var emb openAIEmbeddingResponse
		if json.Unmarshal(rawResp, &emb) != nil || len(emb.Data) == 0 || len(emb.Data[0].Embedding) == 0 {
			out.DiagnosticCode = "INVALID_RESPONSE"
			out.ErrorMessage = "endpoint returned invalid embedding payload"
			return out
		}
		if ep.Dimensions > 0 && len(emb.Data[0].Embedding) != ep.Dimensions {
			out.DiagnosticCode = "DIMENSIONS_MISMATCH"
			out.ErrorMessage = fmt.Sprintf("expected %d dimensions but model returned %d", ep.Dimensions, len(emb.Data[0].Embedding))
			return out
		}
	} else {
		// The probe pins max_tokens: 1, which reasoning models can spend
		// entirely on reasoning tokens and legitimately return zero choices.
		// A well-formed completion envelope (model or usage present) is proof
		// enough that the endpoint speaks the OpenAI chat protocol; generation
		// paths still require non-empty choices on their own budget.
		var chat openAIChatCompletionResponse
		if json.Unmarshal(rawResp, &chat) != nil ||
			(chat.Model == "" && chat.Usage.TotalTokens == 0) {
			out.DiagnosticCode = "INVALID_RESPONSE"
			out.ErrorMessage = "endpoint returned invalid chat completion payload"
			return out
		}
	}

	out.OK = true
	return out
}

func buildChatPayload(ep ResolvedEndpoint, req ChatRequest, stream bool) map[string]any {
	payload := map[string]any{
		"model":    ep.Model,
		"messages": req.Messages,
		"stream":   stream,
	}
	if stream {
		payload["stream_options"] = map[string]any{"include_usage": true}
	}
	temp := ep.Temperature
	if req.Temperature != nil {
		temp = req.Temperature
	}
	if temp != nil {
		payload["temperature"] = *temp
	}
	maxTokens := ep.MaxOutputTokens
	if req.MaxOutputTokens != nil {
		maxTokens = req.MaxOutputTokens
	}
	if maxTokens != nil {
		payload["max_tokens"] = *maxTokens
	}
	if req.ResponseFormat != nil && *req.ResponseFormat != "" {
		payload["response_format"] = map[string]string{"type": *req.ResponseFormat}
	}
	return payload
}

func applyOpenAIHeaders(req *http.Request, apiKey, accept string) {
	req.Header.Set("Content-Type", "application/json")
	if accept != "" {
		req.Header.Set("Accept", accept)
	}
	if strings.TrimSpace(apiKey) != "" {
		req.Header.Set("Authorization", "Bearer "+apiKey)
	}
}

func classifyUpstreamRequestErr(err error, secret string) *UpstreamError {
	switch {
	case errors.Is(err, ErrSSRFBlocked):
		return &UpstreamError{DiagnosticCode: "SSRF_BLOCKED", Message: "outbound target blocked by SSRF policy"}
	case errors.Is(err, ErrRedirectRejected):
		return &UpstreamError{DiagnosticCode: "REDIRECT_REJECTED", Message: "outbound HTTP redirect rejected"}
	case errors.Is(err, context.Canceled):
		return &UpstreamError{DiagnosticCode: "CANCELLED", Message: "request cancelled"}
	case errors.Is(err, context.DeadlineExceeded):
		return &UpstreamError{DiagnosticCode: "TIMEOUT", Message: "upstream request timed out"}
	default:
		var netErr net.Error
		if errors.As(err, &netErr) && netErr.Timeout() {
			return &UpstreamError{DiagnosticCode: "TIMEOUT", Message: "upstream request timed out"}
		}
		return &UpstreamError{DiagnosticCode: "UNREACHABLE", Message: sanitizeMessage("upstream endpoint unreachable: "+err.Error(), secret)}
	}
}

func classifyHTTPStatus(status int, rawBody []byte, secret string) *UpstreamError {
	code := fmt.Sprintf("HTTP_%d", status)
	switch status {
	case http.StatusUnauthorized, http.StatusForbidden:
		code = "AUTH_FAILED"
	case http.StatusNotFound:
		code = "ENDPOINT_NOT_FOUND"
	case http.StatusTooManyRequests:
		code = "RATE_LIMITED"
	default:
		if status >= 500 {
			code = "UPSTREAM_ERROR"
		}
	}
	msg := extractOpenAIErrorMessage(rawBody)
	if msg == "" {
		msg = fmt.Sprintf("upstream returned HTTP %d", status)
	}
	return &UpstreamError{
		StatusCode:     status,
		DiagnosticCode: code,
		Message:        sanitizeMessage(msg, secret),
	}
}

func extractOpenAIErrorMessage(raw []byte) string {
	var envelope struct {
		Error struct {
			Message string `json:"message"`
		} `json:"error"`
		Message string `json:"message"`
	}
	if json.Unmarshal(raw, &envelope) == nil {
		if strings.TrimSpace(envelope.Error.Message) != "" {
			return strings.TrimSpace(envelope.Error.Message)
		}
		if strings.TrimSpace(envelope.Message) != "" {
			return strings.TrimSpace(envelope.Message)
		}
	}
	return ""
}

func sanitizeMessage(msg, secret string) string {
	clean := strings.TrimSpace(msg)
	if secret != "" {
		clean = strings.ReplaceAll(clean, secret, "[REDACTED]")
	}
	runes := []rune(clean)
	if len(runes) > maxErrorMessageRunes {
		clean = string(runes[:maxErrorMessageRunes])
	}
	if clean == "" {
		return "upstream AI request failed"
	}
	return clean
}

type openAIChatCompletionResponse struct {
	Model   string `json:"model"`
	Choices []struct {
		Message struct {
			Content string `json:"content"`
		} `json:"message"`
		FinishReason string `json:"finish_reason"`
	} `json:"choices"`
	Usage struct {
		PromptTokens     int `json:"prompt_tokens"`
		CompletionTokens int `json:"completion_tokens"`
		TotalTokens      int `json:"total_tokens"`
	} `json:"usage"`
}

type openAIChatStreamResponse struct {
	Model   string `json:"model"`
	Choices []struct {
		Delta struct {
			Content string `json:"content"`
		} `json:"delta"`
		FinishReason string `json:"finish_reason"`
	} `json:"choices"`
	Usage *struct {
		PromptTokens     int `json:"prompt_tokens"`
		CompletionTokens int `json:"completion_tokens"`
		TotalTokens      int `json:"total_tokens"`
	} `json:"usage"`
}

type openAIEmbeddingResponse struct {
	Model string `json:"model"`
	Data  []struct {
		Index     int       `json:"index"`
		Embedding []float32 `json:"embedding"`
	} `json:"data"`
	Usage struct {
		PromptTokens int `json:"prompt_tokens"`
		TotalTokens  int `json:"total_tokens"`
	} `json:"usage"`
}
