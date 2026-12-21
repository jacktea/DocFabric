package storage

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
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

func TestGetRangeAndRangeReaderAt(t *testing.T) {
	var zipBuf bytes.Buffer
	zw := zip.NewWriter(&zipBuf)
	for i := 0; i < 4; i++ {
		w, err := zw.CreateHeader(&zip.FileHeader{
			Name:   fmt.Sprintf("files/item-%d.bin", i),
			Method: zip.Store,
		})
		if err != nil {
			t.Fatal(err)
		}
		payload := bytes.Repeat([]byte{byte('a' + i)}, 32<<10)
		if _, err := w.Write(payload); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	archive := zipBuf.Bytes()

	var rangeCalls atomic.Int32
	var bytesServed atomic.Int64
	var sawRangeSigned atomic.Bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rng := r.Header.Get("Range")
		if rng == "" {
			http.Error(w, "missing range header", http.StatusBadRequest)
			return
		}
		if strings.Contains(r.Header.Get("Authorization"), "range") {
			sawRangeSigned.Store(true)
		}
		spec := strings.TrimPrefix(rng, "bytes=")
		parts := strings.Split(spec, "-")
		start, err1 := strconv.ParseInt(parts[0], 10, 64)
		end, err2 := strconv.ParseInt(parts[1], 10, 64)
		if err1 != nil || err2 != nil || start < 0 || end >= int64(len(archive)) || start > end {
			http.Error(w, "bad range", http.StatusRequestedRangeNotSatisfiable)
			return
		}
		slice := archive[start : end+1]
		rangeCalls.Add(1)
		bytesServed.Add(int64(len(slice)))
		w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, end, len(archive)))
		w.Header().Set("Content-Length", strconv.Itoa(len(slice)))
		w.WriteHeader(http.StatusPartialContent)
		_, _ = w.Write(slice)
	}))
	defer server.Close()

	client := New(Config{Endpoint: server.URL, Region: "us-east-1", Bucket: "b", AccessKeyID: "k", SecretAccessKey: "s", Timeout: time.Second})
	if err := func() error {
		_, err := client.GetRange(context.Background(), "archive.zip", -1, 10)
		return err
	}(); err == nil {
		t.Fatal("negative offset must fail")
	}

	rr := NewRangeReaderAt(context.Background(), client, "archive.zip", int64(len(archive)))
	zr, err := zip.NewReader(rr, int64(len(archive)))
	if err != nil {
		t.Fatalf("zip.NewReader(RangeReaderAt): %v", err)
	}
	if !sawRangeSigned.Load() {
		t.Fatal("Range header was not included in SigV4 signed headers")
	}
	if got := bytesServed.Load(); got >= int64(len(archive)) {
		t.Fatalf("reading Central Directory downloaded %d bytes of %d byte archive", got, len(archive))
	}
	if calls := rangeCalls.Load(); calls > 2 {
		t.Fatalf("expected CD reads to coalesce in window cache (got %d calls)", calls)
	}
	// Verify reading a single entry from the middle without downloading the others.
	target := zr.File[2]
	rc, err := target.Open()
	if err != nil {
		t.Fatal(err)
	}
	got, err := io.ReadAll(rc)
	_ = rc.Close()
	if err != nil {
		t.Fatal(err)
	}
	want := bytes.Repeat([]byte{'c'}, 32<<10)
	if !bytes.Equal(got, want) {
		t.Fatalf("entry payload mismatch: got %d bytes", len(got))
	}
	// HTTP 200 fallback when upstream ignores Range header.
	fullServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("0123456789abcdef"))
	}))
	defer fullServer.Close()
	fullClient := New(Config{Endpoint: fullServer.URL, Region: "us-east-1", Bucket: "b", AccessKeyID: "k", SecretAccessKey: "s", Timeout: time.Second})
	rc2, err := fullClient.GetRange(context.Background(), "obj", 4, 6)
	if err != nil {
		t.Fatal(err)
	}
	sub, err := io.ReadAll(rc2)
	_ = rc2.Close()
	if err != nil || string(sub) != "456789" {
		t.Fatalf("200 fallback slice = %q, err=%v", string(sub), err)
	}
}

func TestPutMultipartSuccessAndAbort(t *testing.T) {
	type uploadSession struct {
		parts map[int][]byte
	}
	var mu sync.Mutex
	uploads := map[string]*uploadSession{}
	objects := map[string][]byte{}
	var failPart2 atomic.Bool
	var abortedID atomic.Value
	var partPutCount atomic.Int32

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		key := strings.TrimPrefix(r.URL.Path, "/b/")
		switch r.Method {
		case http.MethodPost:
			if q.Has("uploads") {
				id := fmt.Sprintf("up-%d", len(uploads)+1)
				mu.Lock()
				uploads[id] = &uploadSession{parts: map[int][]byte{}}
				mu.Unlock()
				w.Header().Set("Content-Type", "application/xml")
				_, _ = fmt.Fprintf(w, `<?xml version="1.0"?><InitiateMultipartUploadResult><Bucket>b</Bucket><Key>%s</Key><UploadId>%s</UploadId></InitiateMultipartUploadResult>`, key, id)
				return
			}
			if uploadID := q.Get("uploadId"); uploadID != "" {
				body, _ := io.ReadAll(r.Body)
				var req completeMultipartRequest
				if err := xml.Unmarshal(body, &req); err != nil {
					http.Error(w, err.Error(), http.StatusBadRequest)
					return
				}
				mu.Lock()
				sess := uploads[uploadID]
				if sess == nil {
					mu.Unlock()
					http.Error(w, "NoSuchUpload", http.StatusNotFound)
					return
				}
				var assembled bytes.Buffer
				for _, part := range req.Parts {
					assembled.Write(sess.parts[part.PartNumber])
				}
				objects[key] = assembled.Bytes()
				delete(uploads, uploadID)
				mu.Unlock()
				w.Header().Set("Content-Type", "application/xml")
				_, _ = fmt.Fprintf(w, `<?xml version="1.0"?><CompleteMultipartUploadResult><Key>%s</Key><ETag>"final"</ETag></CompleteMultipartUploadResult>`, key)
				return
			}
		case http.MethodPut:
			uploadID := q.Get("uploadId")
			if uploadID == "" {
				body, _ := io.ReadAll(r.Body)
				mu.Lock()
				objects[key] = body
				mu.Unlock()
				w.Header().Set("ETag", fmt.Sprintf(`"%s"`, hexSHA256(body)))
				w.WriteHeader(http.StatusOK)
				return
			}
			partNum, _ := strconv.Atoi(q.Get("partNumber"))
			if failPart2.Load() && partNum == 2 {
				http.Error(w, `<?xml version="1.0"?><Error><Code>InternalError</Code></Error>`, http.StatusInternalServerError)
				return
			}
			body, _ := io.ReadAll(r.Body)
			if r.Header.Get("x-amz-content-sha256") != hexSHA256(body) {
				http.Error(w, "bad part digest", http.StatusBadRequest)
				return
			}
			partPutCount.Add(1)
			mu.Lock()
			sess := uploads[uploadID]
			if sess != nil {
				sess.parts[partNum] = body
			}
			mu.Unlock()
			w.Header().Set("ETag", fmt.Sprintf(`"p%d"`, partNum))
			w.WriteHeader(http.StatusOK)
			return
		case http.MethodDelete:
			if uploadID := q.Get("uploadId"); uploadID != "" {
				abortedID.Store(uploadID)
				mu.Lock()
				delete(uploads, uploadID)
				mu.Unlock()
				w.WriteHeader(http.StatusNoContent)
				return
			}
			mu.Lock()
			delete(objects, key)
			mu.Unlock()
			w.WriteHeader(http.StatusNoContent)
			return
		}
		http.Error(w, "unsupported", http.StatusMethodNotAllowed)
	}))
	defer server.Close()

	client := New(Config{Endpoint: server.URL, Region: "us-east-1", Bucket: "b", AccessKeyID: "k", SecretAccessKey: "s", Timeout: time.Second})
	client.multipartThreshold = 64
	client.multipartPartSize = 32

	payload := bytes.Repeat([]byte("multipart-chunk-"), 7) // 112 bytes -> 32+32+32+16
	size, sha, err := client.PutMultipart(context.Background(), "multi.zip", bytes.NewReader(payload), "application/zip")
	if err != nil {
		t.Fatalf("PutMultipart failed: %v", err)
	}
	if size != int64(len(payload)) || sha != hexSHA256(payload) {
		t.Fatalf("PutMultipart size/sha = %d/%s, want %d/%s", size, sha, len(payload), hexSHA256(payload))
	}
	if partPutCount.Load() != 4 {
		t.Fatalf("expected 4 uploaded parts, got %d", partPutCount.Load())
	}
	if !bytes.Equal(objects["multi.zip"], payload) {
		t.Fatal("reassembled multipart payload differs from source")
	}

	// PutStream above threshold must transparently switch to multipart.
	partPutCount.Store(0)
	if err := client.PutStream(context.Background(), "stream.zip", bytes.NewReader(payload), int64(len(payload)), hexSHA256(payload), "application/zip"); err != nil {
		t.Fatalf("PutStream multipart failed: %v", err)
	}
	if partPutCount.Load() != 4 || !bytes.Equal(objects["stream.zip"], payload) {
		t.Fatalf("PutStream above threshold did not use multipart properly (parts=%d)", partPutCount.Load())
	}

	// Below one part falls back to single PUT without creating a multipart session.
	partPutCount.Store(0)
	small := []byte("small-payload")
	sz, smallSha, err := client.PutMultipart(context.Background(), "small.bin", bytes.NewReader(small), "application/octet-stream")
	if err != nil || sz != int64(len(small)) || smallSha != hexSHA256(small) || partPutCount.Load() != 0 {
		t.Fatalf("small PutMultipart unexpected behavior: sz=%d err=%v parts=%d", sz, err, partPutCount.Load())
	}

	// Failing part upload must abort the multipart session.
	failPart2.Store(true)
	if _, _, err := client.PutMultipart(context.Background(), "aborted.zip", bytes.NewReader(payload), "application/zip"); err == nil {
		t.Fatal("expected failure when part 2 errors")
	}
	if aborted, _ := abortedID.Load().(string); aborted == "" {
		t.Fatal("failed multipart upload did not invoke AbortMultipartUpload")
	}
}

func TestClientListObjectsV2PaginationAndErrors(t *testing.T) {
	type storedObj struct {
		key  string
		size int64
		etag string
		mod  string
	}
	catalog := []storedObj{
		{key: "core/projects/p1/assets/a1/1-aaa", size: 11, etag: `"e1"`, mod: "2026-12-20T10:00:00Z"},
		{key: "core/projects/p1/assets/a2/1-bbb", size: 22, etag: `"e2"`, mod: "2026-12-20T10:01:00Z"},
		{key: "core/projects/p1/drawings/d1/v1.svg", size: 33, etag: `"e3"`, mod: "2026-12-20T10:02:00Z"},
		{key: "core/projects/p2/assets/a3/1-ccc", size: 44, etag: `"e4"`, mod: "2026-12-20T10:03:00Z"},
	}
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/docfabric" {
			http.Error(w, "unexpected path", http.StatusNotFound)
			return
		}
		q := r.URL.Query()
		if q.Get("list-type") != "2" {
			http.Error(w, "missing list-type=2", http.StatusBadRequest)
			return
		}
		calls.Add(1)
		prefix := q.Get("prefix")
		if prefix == "missing-bucket/" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		var matched []storedObj
		for _, item := range catalog {
			if strings.HasPrefix(item.key, prefix) {
				matched = append(matched, item)
			}
		}
		offset := 0
		if tok := q.Get("continuation-token"); tok != "" {
			n, err := strconv.Atoi(strings.TrimPrefix(tok, "page-"))
			if err != nil || n < 0 {
				http.Error(w, "bad token", http.StatusBadRequest)
				return
			}
			offset = n
		}
		maxKeys := 2
		if raw := q.Get("max-keys"); raw != "" {
			n, err := strconv.Atoi(raw)
			if err != nil || n <= 0 {
				http.Error(w, "bad max-keys", http.StatusBadRequest)
				return
			}
			maxKeys = n
		}
		end := offset + maxKeys
		truncated := false
		nextToken := ""
		if end < len(matched) {
			truncated = true
			nextToken = fmt.Sprintf("page-%d", end)
		} else {
			end = len(matched)
		}
		if offset > len(matched) {
			offset = len(matched)
			end = len(matched)
		}
		var buf bytes.Buffer
		buf.WriteString(`<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>docfabric</Name>`)
		fmt.Fprintf(&buf, `<IsTruncated>%t</IsTruncated>`, truncated)
		if nextToken != "" {
			fmt.Fprintf(&buf, `<NextContinuationToken>%s</NextContinuationToken>`, nextToken)
		}
		for _, item := range matched[offset:end] {
			fmt.Fprintf(&buf, `<Contents><Key>%s</Key><LastModified>%s</LastModified><ETag>%s</ETag><Size>%d</Size></Contents>`,
				item.key, item.mod, item.etag, item.size)
		}
		buf.WriteString(`</ListBucketResult>`)
		w.Header().Set("Content-Type", "application/xml")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(buf.Bytes())
	}))
	defer server.Close()

	client := New(Config{
		Endpoint:        server.URL,
		Region:          "us-east-1",
		Bucket:          "docfabric",
		Prefix:          "core/",
		AccessKeyID:     "k",
		SecretAccessKey: "s",
		Timeout:         time.Second,
	})

	if _, err := client.ListObjectsV2(context.Background(), ListObjectsV2Input{MaxKeys: -1}); err == nil {
		t.Fatal("negative MaxKeys must fail")
	}

	page1, err := client.ListObjectsV2(context.Background(), ListObjectsV2Input{Prefix: client.Key("projects/p1/"), MaxKeys: 2})
	if err != nil {
		t.Fatalf("page1 failed: %v", err)
	}
	if !page1.IsTruncated || page1.NextContinuationToken != "page-2" || len(page1.Objects) != 2 {
		t.Fatalf("unexpected page1: %+v", page1)
	}
	if page1.Objects[0].Key != "core/projects/p1/assets/a1/1-aaa" || page1.Objects[0].Size != 11 || page1.Objects[0].ETag != `"e1"` {
		t.Fatalf("unexpected first listed object: %+v", page1.Objects[0])
	}

	page2, err := client.ListObjectsV2(context.Background(), ListObjectsV2Input{
		Prefix:            client.Key("projects/p1/"),
		ContinuationToken: page1.NextContinuationToken,
		MaxKeys:           2,
	})
	if err != nil {
		t.Fatalf("page2 failed: %v", err)
	}
	if page2.IsTruncated || page2.NextContinuationToken != "" || len(page2.Objects) != 1 {
		t.Fatalf("unexpected page2: %+v", page2)
	}
	if page2.Objects[0].Key != "core/projects/p1/drawings/d1/v1.svg" {
		t.Fatalf("unexpected page2 object: %+v", page2.Objects[0])
	}

	// ListAllObjects walks every page under Prefix=client.Key("").
	all, err := ListAllObjects(context.Background(), client, client.Key(""))
	if err != nil {
		t.Fatalf("ListAllObjects failed: %v", err)
	}
	if len(all) != 4 {
		t.Fatalf("ListAllObjects got %d objects, want 4", len(all))
	}
	if calls.Load() != 4 {
		t.Fatalf("expected 4 HTTP list calls across manual + ListAllObjects, got %d", calls.Load())
	}

	if _, err := client.ListObjectsV2(context.Background(), ListObjectsV2Input{Prefix: "missing-bucket/"}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound, got %v", err)
	}
}
