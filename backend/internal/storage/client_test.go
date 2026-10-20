package storage

import (
	"context"
	"errors"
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
