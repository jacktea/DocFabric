package storage

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

// The AWS Signature Version 4 reference example (GET iam ListUsers,
// 2015-08-30T12:36:00Z, access key AKIDEXAMPLE). A signer that reproduces its
// published signature is correct independently of any particular store.
func TestSignatureMatchesAWSReferenceVector(t *testing.T) {
	headers := map[string]string{
		"content-type": "application/x-www-form-urlencoded; charset=utf-8",
		"host":         "iam.amazonaws.com",
		"x-amz-date":   "20150830T123600Z",
	}
	query := url.Values{"Action": {"ListUsers"}, "Version": {"2010-05-08"}}
	scope, signed, signature := signatureFor("GET", "/", query, headers, emptyHash,
		"wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY", "us-east-1", "iam", "20150830T123600Z")
	if scope != "20150830/us-east-1/iam/aws4_request" {
		t.Fatalf("scope %s", scope)
	}
	if signed != "content-type;host;x-amz-date" {
		t.Fatalf("signed headers %s", signed)
	}
	if signature != "5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7" {
		t.Fatalf("signature %s", signature)
	}
}

func TestURIEncodingFollowsRFC3986(t *testing.T) {
	if got := uriEncode("a b+c*d~e/f", false); got != "a%20b%2Bc%2Ad~e/f" {
		t.Fatalf("segment encoding %s", got)
	}
	if got := uriEncode("a/b", true); got != "a%2Fb" {
		t.Fatalf("query encoding %s", got)
	}
	if got := encodePath("/bucket/projects/p 1/assets/a/1-ff"); got != "/bucket/projects/p%201/assets/a/1-ff" {
		t.Fatalf("path encoding %s", got)
	}
	if got := canonicalQuery(url.Values{"b": {"2", "1"}, "a": {"x y"}}); got != "a=x%20y&b=1&b=2" {
		t.Fatalf("canonical query %s", got)
	}
}

func TestLoadConfigDiagnosesVariables(t *testing.T) {
	env := func(values map[string]string) func(string) (string, bool) {
		return func(name string) (string, bool) { v, ok := values[name]; return v, ok }
	}
	_, err := LoadConfig(env(map[string]string{}))
	if err == nil || !strings.Contains(err.Error(), "AWS_ENDPOINT_URL_S3") || !strings.Contains(err.Error(), "DOCFABRIC_S3_BUCKET") {
		t.Fatalf("missing variables not diagnosed: %v", err)
	}
	base := map[string]string{
		"AWS_ENDPOINT_URL_S3": "http://127.0.0.1:9000", "AWS_ACCESS_KEY_ID": "k", "AWS_SECRET_ACCESS_KEY": "s",
		"DOCFABRIC_S3_BUCKET": "docfabric", "DOCFABRIC_S3_PREFIX": "core/", "DOCFABRIC_S3_TIMEOUT": "5s",
	}
	cfg, err := LoadConfig(env(base))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Endpoint != "http://127.0.0.1:9000" || cfg.Region != DefaultRegion || cfg.Bucket != "docfabric" || cfg.Prefix != "core/" || cfg.Timeout != 5*time.Second {
		t.Fatalf("unexpected config %+v", Config{Endpoint: cfg.Endpoint, Region: cfg.Region, Bucket: cfg.Bucket, Prefix: cfg.Prefix, Timeout: cfg.Timeout})
	}
	for name, value := range map[string]string{
		"AWS_ENDPOINT_URL_S3": "127.0.0.1:9000", "DOCFABRIC_S3_BUCKET": "Bad_Bucket", "DOCFABRIC_S3_PREFIX": "/leading/",
		"DOCFABRIC_S3_TIMEOUT": "0s",
	} {
		bad := map[string]string{}
		for k, v := range base {
			bad[k] = v
		}
		bad[name] = value
		if _, err := LoadConfig(env(bad)); err == nil || !strings.Contains(err.Error(), name) {
			t.Fatalf("%s=%q not diagnosed: %v", name, value, err)
		}
	}
	fallback := map[string]string{}
	for k, v := range base {
		fallback[k] = v
	}
	delete(fallback, "AWS_ENDPOINT_URL_S3")
	fallback["AWS_ENDPOINT_URL"] = "https://s3.example.test"
	fallback["AWS_REGION"] = "eu-west-1"
	cfg, err = LoadConfig(env(fallback))
	if err != nil || cfg.Endpoint != "https://s3.example.test" || cfg.Region != "eu-west-1" {
		t.Fatalf("generic endpoint/region fallback: %+v %v", cfg.Endpoint, err)
	}
}

// Error mapping is client logic, exercised here against a local stub that
// only answers status codes; live store behavior is proven in the real
// RustFS integration suite, never by this stub.
func TestStatusMappingAndSignedHeaders(t *testing.T) {
	var seen http.Header
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen = r.Header.Clone()
		switch r.URL.Path {
		case "/b/missing":
			w.WriteHeader(404)
		case "/b/denied":
			w.WriteHeader(403)
			_, _ = w.Write([]byte(`<?xml version="1.0"?><Error><Code>AccessDenied</Code></Error>`))
		default:
			w.WriteHeader(200)
		}
	}))
	defer server.Close()
	client := New(Config{Endpoint: server.URL, Region: "us-east-1", Bucket: "b", AccessKeyID: "k", SecretAccessKey: "s", Timeout: time.Second})
	client.now = func() time.Time { return time.Date(2026, 10, 20, 12, 0, 0, 0, time.UTC) }
	if err := client.Head(context.Background(), "missing"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("404 must map to ErrNotFound: %v", err)
	}
	// HEAD answers carry no body, so the store's XML code is read on GET.
	_, err := client.Get(context.Background(), "denied")
	var storeErr *Error
	if !errors.As(err, &storeErr) || storeErr.Status != 403 || storeErr.Code != "AccessDenied" {
		t.Fatalf("403 with XML code not mapped: %v", err)
	}
	if err := client.Put(context.Background(), "ok", []byte("bytes"), "image/png"); err != nil {
		t.Fatal(err)
	}
	auth := seen.Get("Authorization")
	if !strings.HasPrefix(auth, "AWS4-HMAC-SHA256 Credential=k/20261020/us-east-1/s3/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=") {
		t.Fatalf("authorization shape: %s", auth)
	}
	if seen.Get("x-amz-content-sha256") != hexSHA256([]byte("bytes")) || seen.Get("x-amz-date") != "20261020T120000Z" {
		t.Fatalf("payload hash/date headers: %v", seen)
	}
	if err := client.Delete(context.Background(), "missing"); err != nil {
		t.Fatalf("deleting an absent object must be idempotent: %v", err)
	}
}

// streamingBody is a reader that reports how many bytes the client actually
// pulled, so a streaming Put can be proven not to buffer the payload.
type streamingBody struct {
	data  []byte
	reads int
}

func (s *streamingBody) Read(p []byte) (int, error) {
	s.reads++
	if len(s.data) == 0 {
		return 0, io.EOF
	}
	n := copy(p, s.data)
	s.data = s.data[n:]
	return n, nil
}

func TestPutStreamAndGetStreamRoundTrip(t *testing.T) {
	payload := []byte(strings.Repeat("segment-", 8))
	digest := hexSHA256(payload)
	var gotMethod, gotLength, gotHash string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotMethod = r.Method
		gotLength = r.Header.Get("Content-Length")
		gotHash = r.Header.Get("x-amz-content-sha256")
		if r.Method == http.MethodPut {
			body, _ := io.ReadAll(r.Body)
			if string(body) != string(payload) {
				t.Errorf("server received %d bytes, want %d", len(body), len(payload))
			}
		}
		w.WriteHeader(200)
		_, _ = w.Write(payload)
	}))
	defer server.Close()
	client := New(Config{Endpoint: server.URL, Region: "us-east-1", Bucket: "b", AccessKeyID: "k", SecretAccessKey: "s", Timeout: time.Second})
	reader := &streamingBody{data: payload}
	if err := client.PutStream(context.Background(), "artifact.zip", reader, int64(len(payload)), digest, "application/zip"); err != nil {
		t.Fatal(err)
	}
	if gotMethod != "PUT" || gotLength != "64" || gotHash != digest {
		t.Fatalf("streamed PUT method=%q length=%q hash=%q", gotMethod, gotLength, gotHash)
	}
	if reader.reads < 2 {
		t.Fatalf("streaming body was read in one slurp (%d reads)", reader.reads)
	}

	stream, err := client.GetStream(context.Background(), "artifact.zip", 0)
	if err != nil {
		t.Fatal(err)
	}
	defer stream.Close()
	body, err := io.ReadAll(stream)
	if err != nil || string(body) != string(payload) {
		t.Fatalf("stream read mismatch: %v", err)
	}
}

func TestGetStreamLimitAbortsBeforeBuffering(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(200)
		_, _ = io.WriteString(w, strings.Repeat("x", 4096))
	}))
	defer server.Close()
	client := New(Config{Endpoint: server.URL, Region: "us-east-1", Bucket: "b", AccessKeyID: "k", SecretAccessKey: "s", Timeout: time.Second})
	stream, err := client.GetStream(context.Background(), "big", 64)
	if err != nil {
		t.Fatal(err)
	}
	defer stream.Close()
	if _, err := io.ReadAll(stream); !errors.Is(err, ErrBodyTooLarge) {
		t.Fatalf("bounded stream must fail with ErrBodyTooLarge: %v", err)
	}
	if _, err := client.GetLimited(context.Background(), "big", 64); !errors.Is(err, ErrBodyTooLarge) {
		t.Fatalf("GetLimited must fail with ErrBodyTooLarge: %v", err)
	}
}

func TestNewSeparatesMetadataAndTransferTimeouts(t *testing.T) {
	client := New(Config{Endpoint: "http://127.0.0.1:9000", Region: "us-east-1", Bucket: "b", AccessKeyID: "k", SecretAccessKey: "s", Timeout: 7 * time.Second})
	if client.http.Timeout != 7*time.Second {
		t.Fatalf("metadata timeout=%s", client.http.Timeout)
	}
	if client.transfer.Timeout != DefaultTransferTimeout {
		t.Fatalf("transfer timeout=%s, want %s", client.transfer.Timeout, DefaultTransferTimeout)
	}
	transport, ok := client.transfer.Transport.(*http.Transport)
	if !ok {
		t.Fatalf("transfer transport type %T", client.transfer.Transport)
	}
	if transport.MaxIdleConnsPerHost != DefaultMaxIdleConnsPerHost || transport.MaxIdleConns != DefaultMaxIdleConns {
		t.Fatalf("pool config max=%d perHost=%d", transport.MaxIdleConns, transport.MaxIdleConnsPerHost)
	}
	if transport.TLSHandshakeTimeout <= 0 || transport.IdleConnTimeout <= 0 {
		t.Fatalf("transport timeouts missing: tls=%s idle=%s", transport.TLSHandshakeTimeout, transport.IdleConnTimeout)
	}
	if client.http.Transport != client.transfer.Transport {
		t.Fatalf("metadata and transfer clients must share one pooled transport")
	}
	if transport.Proxy == nil {
		t.Fatalf("transport must honor the environment proxy settings")
	}
}

func TestLoadConfigReadsTransferSettings(t *testing.T) {
	env := func(values map[string]string) func(string) (string, bool) {
		return func(name string) (string, bool) { v, ok := values[name]; return v, ok }
	}
	base := map[string]string{
		"AWS_ENDPOINT_URL_S3": "http://127.0.0.1:9000", "AWS_ACCESS_KEY_ID": "k", "AWS_SECRET_ACCESS_KEY": "s",
		"DOCFABRIC_S3_BUCKET": "docfabric", "DOCFABRIC_S3_TRANSFER_TIMEOUT": "4m", "DOCFABRIC_S3_MAX_IDLE_PER_HOST": "32",
	}
	cfg, err := LoadConfig(env(base))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.TransferTimeout != 4*time.Minute || cfg.MaxIdleConnsPerHost != 32 {
		t.Fatalf("transfer settings not loaded: %+v", cfg)
	}
	bad := map[string]string{}
	for k, v := range base {
		bad[k] = v
	}
	bad["DOCFABRIC_S3_MAX_IDLE_PER_HOST"] = "0"
	if _, err := LoadConfig(env(bad)); err == nil || !strings.Contains(err.Error(), "DOCFABRIC_S3_MAX_IDLE_PER_HOST") {
		t.Fatalf("invalid pool size not diagnosed: %v", err)
	}
}
