package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"
)

const maxResponseBytes = 32 << 20 // 32 MiB, mirroring the largest Core payloads.

// APIError is a non-2xx Core response. Message is already sanitized for logs.
type APIError struct {
	Status      int
	Code        string
	Title       string
	Message     string
	TraceID     string
	Details     map[string]any
	FieldErrors []FieldError
	RetryAfter  time.Duration
}

type FieldError struct {
	Path    string `json:"path"`
	Message string `json:"message"`
}

func (e *APIError) Error() string {
	message := e.Message
	if message == "" {
		message = e.Title
	}
	if message == "" {
		message = http.StatusText(e.Status)
	}
	if e.Code != "" {
		return fmt.Sprintf("%s: %s", e.Code, message)
	}
	return message
}

// Client is a thin authenticated JSON client for the Core /api/v1 surface.
type Client struct {
	BaseURL   string
	Token     string
	UserAgent string
	HTTP      *http.Client
}

func NewClient(baseURL, token, version string) *Client {
	return &Client{
		BaseURL:   strings.TrimRight(baseURL, "/"),
		Token:     token,
		UserAgent: "docfabric-cli/" + version,
		HTTP:      &http.Client{Timeout: 60 * time.Second},
	}
}

func (c *Client) DoJSON(ctx context.Context, method, path string, body any, headers map[string]string) (*http.Response, []byte, error) {
	var payload io.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			return nil, nil, fmt.Errorf("encode request: %w", err)
		}
		payload = bytes.NewReader(encoded)
	}
	return c.do(ctx, method, path, payload, "application/json", headers)
}

func (c *Client) DoMultipart(ctx context.Context, path string, payload []byte, contentType string, headers map[string]string) (*http.Response, []byte, error) {
	return c.do(ctx, http.MethodPost, path, bytes.NewReader(payload), contentType, headers)
}

// DoMultipartStream sends a streaming multipart upload (e.g. large ZIP archives)
// using an HTTP client with no request deadline so multi-GiB uploads never fail
// on the default 60s JSON timeout.
func (c *Client) DoMultipartStream(ctx context.Context, path string, payload io.Reader, contentType string, headers map[string]string) (*http.Response, []byte, error) {
	var transport http.RoundTripper
	if c.HTTP != nil {
		transport = c.HTTP.Transport
	}
	streamClient := &http.Client{
		Transport: transport,
		Timeout:   0,
	}
	return c.doWithClient(ctx, streamClient, http.MethodPost, path, payload, contentType, headers)
}

func (c *Client) do(ctx context.Context, method, path string, payload io.Reader, contentType string, headers map[string]string) (*http.Response, []byte, error) {
	return c.doWithClient(ctx, c.HTTP, method, path, payload, contentType, headers)
}

// DoStreamDownload performs a request and streams a successful response body
// directly into dst without buffering the whole artifact in memory. Non-2xx
// answers are parsed into *APIError exactly like JSON requests.
func (c *Client) DoStreamDownload(ctx context.Context, method, path string, payload io.Reader, contentType string, headers map[string]string, dst io.Writer) (int, http.Header, int64, error) {
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	request, err := http.NewRequestWithContext(ctx, method, c.BaseURL+path, payload)
	if err != nil {
		return 0, nil, 0, fmt.Errorf("build request: %w", err)
	}
	request.Header.Set("Accept", "application/octet-stream, application/vnd.docfabric.package+zip, application/json, application/problem+json")
	request.Header.Set("User-Agent", c.UserAgent)
	if payload != nil && contentType != "" {
		request.Header.Set("Content-Type", contentType)
	}
	if c.Token != "" {
		request.Header.Set("Authorization", "Bearer "+c.Token)
	}
	for name, value := range headers {
		request.Header.Set(name, value)
	}
	var transport http.RoundTripper
	if c.HTTP != nil {
		transport = c.HTTP.Transport
	}
	streamClient := &http.Client{Transport: transport, Timeout: 0}
	response, err := streamClient.Do(request)
	if err != nil {
		if ctx.Err() != nil {
			return 0, nil, 0, ctx.Err()
		}
		return 0, nil, 0, fmt.Errorf("request failed: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		data, readErr := io.ReadAll(io.LimitReader(response.Body, maxResponseBytes+1))
		if readErr != nil {
			return response.StatusCode, response.Header, 0, fmt.Errorf("read error response: %w", readErr)
		}
		if len(data) > maxResponseBytes {
			return response.StatusCode, response.Header, 0, fmt.Errorf("error response exceeds %d bytes", maxResponseBytes)
		}
		return response.StatusCode, response.Header, 0, parseAPIError(response, data)
	}
	written, copyErr := io.Copy(dst, response.Body)
	if copyErr != nil {
		return response.StatusCode, response.Header, written, fmt.Errorf("stream response: %w", copyErr)
	}
	return response.StatusCode, response.Header, written, nil
}

func (c *Client) doWithClient(ctx context.Context, httpClient *http.Client, method, path string, payload io.Reader, contentType string, headers map[string]string) (*http.Response, []byte, error) {
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	request, err := http.NewRequestWithContext(ctx, method, c.BaseURL+path, payload)
	if err != nil {
		return nil, nil, fmt.Errorf("build request: %w", err)
	}
	request.Header.Set("Accept", "application/json")
	request.Header.Set("User-Agent", c.UserAgent)
	if payload != nil {
		request.Header.Set("Content-Type", contentType)
	}
	if c.Token != "" {
		request.Header.Set("Authorization", "Bearer "+c.Token)
	}
	for name, value := range headers {
		request.Header.Set(name, value)
	}

	if httpClient == nil {
		httpClient = http.DefaultClient
	}
	response, err := httpClient.Do(request)
	if err != nil {
		if ctx.Err() != nil {
			return nil, nil, ctx.Err()
		}
		return nil, nil, fmt.Errorf("request failed: %w", err)
	}
	defer response.Body.Close()

	data, err := io.ReadAll(io.LimitReader(response.Body, maxResponseBytes+1))
	if err != nil {
		return response, nil, fmt.Errorf("read response: %w", err)
	}
	if len(data) > maxResponseBytes {
		return response, nil, fmt.Errorf("response exceeds %d bytes", maxResponseBytes)
	}
	if response.StatusCode >= 200 && response.StatusCode < 300 {
		return response, data, nil
	}
	return response, data, parseAPIError(response, data)
}

func parseAPIError(response *http.Response, data []byte) *APIError {
	apiErr := &APIError{Status: response.StatusCode}
	var envelope struct {
		Title      string          `json:"title"`
		Status     int             `json:"status"`
		Code       string          `json:"code"`
		Detail     string          `json:"detail"`
		Message    string          `json:"message"`
		TraceID    string          `json:"traceId"`
		Errors     []FieldError    `json:"errors"`
		Validation json.RawMessage `json:"validation"`
	}
	if err := json.Unmarshal(data, &envelope); err == nil && (envelope.Code != "" || envelope.Title != "") {
		apiErr.Code = envelope.Code
		apiErr.Title = envelope.Title
		apiErr.Message = firstNonEmpty(envelope.Detail, envelope.Message, envelope.Title)
		apiErr.TraceID = envelope.TraceID
		apiErr.FieldErrors = envelope.Errors
		if len(envelope.Validation) > 0 {
			var validation map[string]any
			if json.Unmarshal(envelope.Validation, &validation) == nil {
				apiErr.Details = map[string]any{"validation": validation}
			}
		}
	} else {
		apiErr.Message = sanitizeBody(data)
	}
	if retryAfter := response.Header.Get("Retry-After"); retryAfter != "" {
		if seconds, err := strconv.Atoi(strings.TrimSpace(retryAfter)); err == nil && seconds > 0 {
			apiErr.RetryAfter = time.Duration(seconds) * time.Second
		}
	}
	return apiErr
}

func sanitizeBody(data []byte) string {
	text := strings.TrimSpace(string(data))
	if text == "" {
		return "empty error response"
	}
	text = strings.ReplaceAll(text, "\n", " ")
	text = strings.ReplaceAll(text, "\r", " ")
	if len(text) > 240 {
		text = text[:240] + "…"
	}
	return text
}

// newUUID returns an RFC 4122 version 4 UUID for Idempotency-Key.
func newUUID() string {
	var value [16]byte
	if _, err := rand.Read(value[:]); err != nil {
		// crypto/rand failing is unrecoverable for idempotent writes.
		panic("crypto/rand unavailable: " + err.Error())
	}
	value[6] = (value[6] & 0x0f) | 0x40
	value[8] = (value[8] & 0x3f) | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", value[0:4], value[4:6], value[6:8], value[8:10], value[10:16])
}
