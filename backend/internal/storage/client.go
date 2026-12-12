package storage

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"
)

// ErrNotFound reports an absent bucket or object (HTTP 404 from the store).
var ErrNotFound = errors.New("object storage: not found")

// Error is a non-2xx answer from the object store. Message carries the
// store's safe diagnostic code only; request bodies and credentials never
// enter it.
type Error struct {
	Op     string
	Status int
	Code   string
}

func (e *Error) Error() string {
	if e.Code != "" {
		return fmt.Sprintf("object storage %s: HTTP %d %s", e.Op, e.Status, e.Code)
	}
	return fmt.Sprintf("object storage %s: HTTP %d", e.Op, e.Status)
}

// ErrBodyTooLarge reports that a bounded read crossed its caller-supplied
// limit. Streaming callers use it to abort before an object is fully buffered.
var ErrBodyTooLarge = errors.New("object storage: body exceeds read limit")

// Client talks to one bucket of one S3-compatible endpoint.
type Client struct {
	cfg      Config
	http     *http.Client
	transfer *http.Client
	now      func() time.Time
}

// New validates nothing against the network; EnsureBucket/HeadBucket do.
// Metadata calls keep the configured whole-request Timeout, while bulk
// transfers use a separate, far longer bound and the same pooled Transport so
// a 128 MiB artifact is never killed by a 30s whole-request timeout.
func New(cfg Config) *Client {
	transferTimeout := cfg.TransferTimeout
	if transferTimeout <= 0 {
		transferTimeout = DefaultTransferTimeout
	}
	perHost := cfg.MaxIdleConnsPerHost
	if perHost <= 0 {
		perHost = DefaultMaxIdleConnsPerHost
	}
	transport := &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		DialContext:           (&net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          DefaultMaxIdleConns,
		MaxIdleConnsPerHost:   perHost,
		IdleConnTimeout:       DefaultIdleConnTimeout,
		TLSHandshakeTimeout:   DefaultTLSHandshakeTimeout,
		ExpectContinueTimeout: 1 * time.Second,
		ResponseHeaderTimeout: cfg.Timeout,
	}
	return &Client{
		cfg:      cfg,
		http:     &http.Client{Timeout: cfg.Timeout, Transport: transport},
		transfer: &http.Client{Timeout: transferTimeout, Transport: transport},
		now:      time.Now,
	}
}

// Bucket names the configured bucket for diagnostics.
func (c *Client) Bucket() string { return c.cfg.Bucket }

// Endpoint names the configured service root for diagnostics.
func (c *Client) Endpoint() string { return c.cfg.Endpoint }

// Key returns the full object key for a relative Core key under the
// configured prefix. Callers persist exactly this value.
func (c *Client) Key(relative string) string { return c.cfg.Prefix + relative }

// Put writes the complete object. The payload digest is both the SigV4
// content hash and the integrity check the store performs on receipt. Large
// artifacts should use PutStream instead, which never buffers the payload.
func (c *Client) Put(ctx context.Context, key string, body []byte, mediaType string) error {
	sum := sha256.Sum256(body)
	return c.PutStream(ctx, key, bytes.NewReader(body), int64(len(body)), hex.EncodeToString(sum[:]), mediaType)
}

// PutStream writes an object from a reader with a known length and precomputed
// SHA-256 digest (hex). The digest is signed as the SigV4 payload hash, so the
// store verifies exactly the bytes the caller hashed; the body itself is
// streamed and never duplicated in memory.
func (c *Client) PutStream(ctx context.Context, key string, body io.Reader, size int64, sha256Hex, mediaType string) error {
	if body == nil {
		return errors.New("object storage put: body is required")
	}
	if size < 0 {
		return errors.New("object storage put: size must be known and non-negative")
	}
	if len(sha256Hex) != 64 || !isHexDigest(sha256Hex) {
		return errors.New("object storage put: sha256 digest must be 64 lowercase hex characters")
	}
	response, err := c.doWithClient(ctx, c.transfer, "PUT", c.objectPath(key), body, size, sha256Hex, map[string]string{"Content-Type": mediaType})
	if err != nil {
		return err
	}
	defer drain(response)
	return c.status("put", response, 200)
}

// Get reads the complete object bytes. Metadata (media type, digest, size)
// is owned by PostgreSQL; callers verify the bytes against it. Large objects
// should use GetStream.
func (c *Client) Get(ctx context.Context, key string) ([]byte, error) {
	return c.get(ctx, key, nil)
}

// GetLimited bounds body reads before any integrity or decode work.
func (c *Client) GetLimited(ctx context.Context, key string, limit int) ([]byte, error) {
	return c.get(ctx, key, &limit)
}

// GetStream returns the object body as a streaming reader. When limit > 0,
// reading past the limit fails with ErrBodyTooLarge and never allocates the
// remainder of the object. The caller owns Close.
func (c *Client) GetStream(ctx context.Context, key string, limit int64) (io.ReadCloser, error) {
	response, err := c.doWithClient(ctx, c.transfer, "GET", c.objectPath(key), nil, 0, emptyHash, nil)
	if err != nil {
		return nil, err
	}
	if err := c.status("get", response, 200); err != nil {
		_ = response.Body.Close()
		return nil, err
	}
	if limit > 0 {
		return &limitReadCloser{body: response.Body, remaining: limit}, nil
	}
	return response.Body, nil
}

func (c *Client) get(ctx context.Context, key string, limit *int) ([]byte, error) {
	response, err := c.doWithClient(ctx, c.transfer, "GET", c.objectPath(key), nil, 0, emptyHash, nil)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if err := c.status("get", response, 200); err != nil {
		return nil, err
	}
	var reader io.Reader = response.Body
	if limit != nil {
		reader = &limitReadCloser{body: io.NopCloser(reader), remaining: int64(*limit)}
	}
	body, err := io.ReadAll(reader)
	if err != nil {
		if errors.Is(err, ErrBodyTooLarge) {
			return nil, err
		}
		return nil, fmt.Errorf("object storage get: read body: %w", err)
	}
	return body, nil
}

// limitReadCloser fails instead of silently truncating once the caller's
// byte budget is crossed.
type limitReadCloser struct {
	body      io.ReadCloser
	remaining int64
}

func (l *limitReadCloser) Read(p []byte) (int, error) {
	n, err := l.body.Read(p)
	l.remaining -= int64(n)
	if l.remaining < 0 {
		return 0, ErrBodyTooLarge
	}
	return n, err
}

func (l *limitReadCloser) Close() error { return l.body.Close() }

func isHexDigest(value string) bool {
	for i := 0; i < len(value); i++ {
		ch := value[i]
		if !(ch >= '0' && ch <= '9') && !(ch >= 'a' && ch <= 'f') {
			return false
		}
	}
	return true
}

// ObjectMeta carries minimal integrity metadata from a HEAD request.
type ObjectMeta struct {
	ETag          string
	ContentLength int64
}

// Stat issues a HEAD request and returns object metadata (ETag and byte length)
// without fetching the payload body.
func (c *Client) Stat(ctx context.Context, key string) (ObjectMeta, error) {
	response, err := c.do(ctx, "HEAD", c.objectPath(key), nil, emptyHash, nil)
	if err != nil {
		return ObjectMeta{}, err
	}
	defer drain(response)
	if err := c.status("stat", response, 200); err != nil {
		return ObjectMeta{}, err
	}
	return ObjectMeta{
		ETag:          strings.TrimSpace(response.Header.Get("ETag")),
		ContentLength: response.ContentLength,
	}, nil
}

// StatMeta returns the raw ETag and content length from a HEAD request.
func (c *Client) StatMeta(ctx context.Context, key string) (string, int64, error) {
	meta, err := c.Stat(ctx, key)
	return meta.ETag, meta.ContentLength, err
}

// Head reports whether the object exists.
func (c *Client) Head(ctx context.Context, key string) error {
	response, err := c.do(ctx, "HEAD", c.objectPath(key), nil, emptyHash, nil)
	if err != nil {
		return err
	}
	defer drain(response)
	return c.status("head", response, 200)
}

// Delete removes the object; an already absent object is not an error so
// cleanup after a failed transaction is idempotent.
func (c *Client) Delete(ctx context.Context, key string) error {
	response, err := c.do(ctx, "DELETE", c.objectPath(key), nil, emptyHash, nil)
	if err != nil {
		return err
	}
	defer drain(response)
	if response.StatusCode == 404 {
		// A missing object is idempotent only within a reachable bucket.
		// A missing/misconfigured bucket must leave reclamation retryable.
		return c.HeadBucket(ctx)
	}
	return c.status("delete", response, 200, 204)
}

// HeadBucket is the readiness probe: the configured bucket is reachable
// with the configured credentials.
func (c *Client) HeadBucket(ctx context.Context) error {
	response, err := c.do(ctx, "HEAD", "/"+c.cfg.Bucket, nil, emptyHash, nil)
	if err != nil {
		return err
	}
	defer drain(response)
	return c.status("head-bucket", response, 200)
}

// Ping satisfies the server's readiness Pinger with the bucket probe.
func (c *Client) Ping(ctx context.Context) error { return c.HeadBucket(ctx) }

// EnsureBucket creates the configured bucket when it is absent. Buckets are
// created on demand by application code per the local infrastructure
// decision; a store that already has the bucket (or a role without create
// rights but with an existing bucket) passes through the HEAD alone.
func (c *Client) EnsureBucket(ctx context.Context) error {
	err := c.HeadBucket(ctx)
	if !errors.Is(err, ErrNotFound) {
		return err
	}
	response, err := c.do(ctx, "PUT", "/"+c.cfg.Bucket, nil, emptyHash, nil)
	if err != nil {
		return err
	}
	defer drain(response)
	// 409 means a concurrent creator won; the bucket exists either way.
	if response.StatusCode == 409 {
		return nil
	}
	return c.status("create-bucket", response, 200)
}

const emptyHash = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"

func (c *Client) objectPath(key string) string { return "/" + c.cfg.Bucket + "/" + key }

func (c *Client) do(ctx context.Context, method, path string, body []byte, payloadHash string, extra map[string]string) (*http.Response, error) {
	return c.doWithClient(ctx, c.http, method, path, bytes.NewReader(body), int64(len(body)), payloadHash, extra)
}

func (c *Client) doWithClient(ctx context.Context, client *http.Client, method, path string, body io.Reader, contentLength int64, payloadHash string, extra map[string]string) (*http.Response, error) {
	request, err := http.NewRequestWithContext(ctx, method, c.cfg.Endpoint+encodePath(path), body)
	if err != nil {
		return nil, fmt.Errorf("object storage %s: %w", strings.ToLower(method), err)
	}
	request.ContentLength = contentLength
	for name, value := range extra {
		request.Header.Set(name, value)
	}
	sign(request, payloadHash, c.cfg.AccessKeyID, c.cfg.SecretAccessKey, c.cfg.Region, "s3", c.now().UTC())
	response, err := client.Do(request)
	if err != nil {
		return nil, fmt.Errorf("object storage %s %s: %w", strings.ToLower(method), c.cfg.Endpoint, err)
	}
	return response, nil
}

// status maps the answer: 404 is ErrNotFound, other non-expected codes carry
// the store's error code, read from the XML body when present.
func (c *Client) status(op string, response *http.Response, expected ...int) error {
	for _, code := range expected {
		if response.StatusCode == code {
			return nil
		}
	}
	if response.StatusCode == 404 {
		return ErrNotFound
	}
	var payload struct {
		Code string `xml:"Code"`
	}
	raw, _ := io.ReadAll(io.LimitReader(response.Body, 64<<10))
	_ = xml.Unmarshal(raw, &payload)
	return &Error{Op: op, Status: response.StatusCode, Code: payload.Code}
}

func drain(response *http.Response) {
	_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 1<<20))
	_ = response.Body.Close()
}

// encodePath applies the S3 canonical URI encoding to every segment,
// keeping the segment separators.
func encodePath(path string) string {
	segments := strings.Split(path, "/")
	for i, segment := range segments {
		segments[i] = uriEncode(segment, false)
	}
	return strings.Join(segments, "/")
}

// uriEncode is the RFC 3986 encoding SigV4 requires: unreserved characters
// pass through, everything else (including "+" and "*") is percent-encoded.
func uriEncode(s string, encodeSlash bool) string {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		ch := s[i]
		switch {
		case ch >= 'A' && ch <= 'Z', ch >= 'a' && ch <= 'z', ch >= '0' && ch <= '9', ch == '-', ch == '_', ch == '.', ch == '~':
			b.WriteByte(ch)
		case ch == '/' && !encodeSlash:
			b.WriteByte(ch)
		default:
			fmt.Fprintf(&b, "%%%02X", ch)
		}
	}
	return b.String()
}

// sign adds x-amz-date, x-amz-content-sha256 and the Authorization header
// following the AWS Signature Version 4 process. Every header present on the
// request is signed, so a proxy cannot alter them unnoticed.
func sign(request *http.Request, payloadHash, accessKey, secretKey, region, service string, now time.Time) {
	amzDate := now.Format("20060102T150405Z")
	request.Header.Set("x-amz-date", amzDate)
	request.Header.Set("x-amz-content-sha256", payloadHash)
	host := request.Host
	if host == "" {
		host = request.URL.Host
	}
	headers := map[string]string{"host": host}
	for name, list := range request.Header {
		headers[strings.ToLower(name)] = strings.Join(trimAll(list), ",")
	}
	scope, signedHeaders, signature := signatureFor(request.Method, canonicalURI(request.URL), request.URL.Query(), headers, payloadHash, secretKey, region, service, amzDate)
	request.Header.Set("Authorization", "AWS4-HMAC-SHA256 Credential="+accessKey+"/"+scope+", SignedHeaders="+signedHeaders+", Signature="+signature)
}

// signatureFor is the pure SigV4 computation over already-canonical inputs:
// lowercase header names with trimmed values, the encoded URI and the query.
// It returns the credential scope, the signed header list and the signature.
func signatureFor(method, uri string, query url.Values, headers map[string]string, payloadHash, secretKey, region, service, amzDate string) (scope, signedHeaders, signature string) {
	date := amzDate[:8]
	names := make([]string, 0, len(headers))
	for name := range headers {
		names = append(names, name)
	}
	sort.Strings(names)
	var canonicalHeaders strings.Builder
	for _, name := range names {
		canonicalHeaders.WriteString(name + ":" + headers[name] + "\n")
	}
	signedHeaders = strings.Join(names, ";")
	canonicalRequest := strings.Join([]string{
		method,
		uri,
		canonicalQuery(query),
		canonicalHeaders.String(),
		signedHeaders,
		payloadHash,
	}, "\n")
	scope = date + "/" + region + "/" + service + "/aws4_request"
	stringToSign := strings.Join([]string{"AWS4-HMAC-SHA256", amzDate, scope, hexSHA256([]byte(canonicalRequest))}, "\n")
	key := hmacSHA256([]byte("AWS4"+secretKey), []byte(date))
	key = hmacSHA256(key, []byte(region))
	key = hmacSHA256(key, []byte(service))
	key = hmacSHA256(key, []byte("aws4_request"))
	return scope, signedHeaders, hex.EncodeToString(hmacSHA256(key, []byte(stringToSign)))
}

func canonicalURI(u *url.URL) string {
	path := u.EscapedPath()
	if path == "" {
		return "/"
	}
	return path
}

func canonicalQuery(values url.Values) string {
	keys := make([]string, 0, len(values))
	for key := range values {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	var parts []string
	for _, key := range keys {
		list := append([]string(nil), values[key]...)
		sort.Strings(list)
		for _, value := range list {
			parts = append(parts, uriEncode(key, true)+"="+uriEncode(value, true))
		}
	}
	return strings.Join(parts, "&")
}

func trimAll(list []string) []string {
	out := make([]string, len(list))
	for i, value := range list {
		out[i] = strings.Join(strings.Fields(value), " ")
	}
	return out
}

func hexSHA256(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func hmacSHA256(key, data []byte) []byte {
	mac := hmac.New(sha256.New, key)
	mac.Write(data)
	return mac.Sum(nil)
}
