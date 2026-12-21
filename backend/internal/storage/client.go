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
	"strconv"
	"strings"
	"sync"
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
	cfg                Config
	http               *http.Client
	transfer           *http.Client
	stream             *http.Client
	multipartThreshold int64
	multipartPartSize  int64
	now                func() time.Time
}

// RangeGetter fetches an exact byte range from an object in storage.
type RangeGetter interface {
	GetRange(ctx context.Context, key string, offset, length int64) (io.ReadCloser, error)
}

const defaultRangeWindowSize int64 = 64 << 10

// New validates nothing against the network; EnsureBucket/HeadBucket do.
// Metadata calls keep the configured whole-request Timeout, bulk single-request
// transfers keep transfer.Timeout, and unbounded streams share the pooled
// Transport with ResponseHeaderTimeout + caller ctx bounds.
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
		cfg:                cfg,
		http:               &http.Client{Timeout: cfg.Timeout, Transport: transport},
		transfer:           &http.Client{Timeout: transferTimeout, Transport: transport},
		stream:             &http.Client{Timeout: 0, Transport: transport},
		multipartThreshold: DefaultMultipartThreshold,
		multipartPartSize:  DefaultMultipartPartSize,
		now:                time.Now,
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
// SHA-256 digest (hex). Payloads above the multipart threshold automatically use
// S3 multipart upload so multi-GiB objects stay bounded in memory and avoid the
// single-PUT 5 GiB S3 limit.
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
	threshold := c.multipartThreshold
	if threshold <= 0 {
		threshold = DefaultMultipartThreshold
	}
	if size > threshold {
		written, gotSHA, err := c.PutMultipart(ctx, key, io.LimitReader(body, size+1), mediaType)
		if err != nil {
			return err
		}
		if written != size || gotSHA != sha256Hex {
			delCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			_ = c.Delete(delCtx, key)
			cancel()
			return fmt.Errorf("object storage put-stream: uploaded payload %d/%s differs from declared %d/%s", written, gotSHA, size, sha256Hex)
		}
		return nil
	}
	return c.putSingleStream(ctx, key, body, size, sha256Hex, mediaType)
}

func (c *Client) putSingleStream(ctx context.Context, key string, body io.Reader, size int64, sha256Hex, mediaType string) error {
	response, err := c.doWithClient(ctx, c.transfer, "PUT", c.objectPath(key), body, size, sha256Hex, map[string]string{"Content-Type": mediaType})
	if err != nil {
		return err
	}
	defer drain(response)
	return c.status("put", response, 200)
}

type initiateMultipartResult struct {
	UploadID string `xml:"UploadId"`
}

type completeMultipartPart struct {
	PartNumber int    `xml:"PartNumber"`
	ETag       string `xml:"ETag"`
}

type completeMultipartRequest struct {
	XMLName xml.Name                `xml:"CompleteMultipartUpload"`
	Parts   []completeMultipartPart `xml:"Part"`
}

type s3ErrorBody struct {
	XMLName xml.Name `xml:"Error"`
	Code    string   `xml:"Code"`
	Message string   `xml:"Message"`
}

// PutMultipart uploads a stream of unknown or large size via S3 Multipart
// Upload while computing the full-object SHA-256 on the fly. Streams smaller
// than one part use a single PUT directly without multipart round trips.
func (c *Client) PutMultipart(ctx context.Context, key string, body io.Reader, mediaType string) (int64, string, error) {
	if body == nil {
		return 0, "", errors.New("object storage put-multipart: body is required")
	}
	partSize := c.multipartPartSize
	if partSize <= 0 {
		partSize = DefaultMultipartPartSize
	}
	buf := make([]byte, partSize)
	n, err := io.ReadFull(body, buf)
	if err == io.EOF {
		if putErr := c.putSingleStream(ctx, key, bytes.NewReader(nil), 0, emptyHash, mediaType); putErr != nil {
			return 0, "", putErr
		}
		return 0, emptyHash, nil
	}
	if errors.Is(err, io.ErrUnexpectedEOF) {
		chunk := buf[:n]
		sum := hexSHA256(chunk)
		if putErr := c.putSingleStream(ctx, key, bytes.NewReader(chunk), int64(n), sum, mediaType); putErr != nil {
			return 0, "", putErr
		}
		return int64(n), sum, nil
	}
	if err != nil {
		return 0, "", fmt.Errorf("object storage put-multipart: read initial part: %w", err)
	}

	uploadID, err := c.createMultipartUpload(ctx, key, mediaType)
	if err != nil {
		return 0, "", err
	}
	completed := false
	defer func() {
		if !completed {
			_ = c.abortMultipartUpload(key, uploadID)
		}
	}()

	wholeHasher := sha256.New()
	var total int64
	var parts []completeMultipartPart
	partNum := 1
	uploadChunk := func(chunk []byte) error {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		_, _ = wholeHasher.Write(chunk)
		partHash := hexSHA256(chunk)
		etag, uploadErr := c.uploadMultipartPart(ctx, key, uploadID, partNum, chunk, partHash)
		if uploadErr != nil {
			return uploadErr
		}
		parts = append(parts, completeMultipartPart{PartNumber: partNum, ETag: etag})
		total += int64(len(chunk))
		partNum++
		return nil
	}

	if err := uploadChunk(buf[:n]); err != nil {
		return 0, "", err
	}
	for {
		n, readErr := io.ReadFull(body, buf)
		if n > 0 {
			if err := uploadChunk(buf[:n]); err != nil {
				return 0, "", err
			}
		}
		if readErr == io.EOF || errors.Is(readErr, io.ErrUnexpectedEOF) {
			break
		}
		if readErr != nil {
			return 0, "", fmt.Errorf("object storage put-multipart: read part %d: %w", partNum, readErr)
		}
	}
	if err := c.completeMultipartUpload(ctx, key, uploadID, parts); err != nil {
		return 0, "", err
	}
	completed = true
	return total, hex.EncodeToString(wholeHasher.Sum(nil)), nil
}

func (c *Client) createMultipartUpload(ctx context.Context, key, mediaType string) (string, error) {
	extra := map[string]string{}
	if mediaType != "" {
		extra["Content-Type"] = mediaType
	}
	response, err := c.doWithQuery(ctx, c.http, http.MethodPost, c.objectPath(key), url.Values{"uploads": {""}}, nil, 0, emptyHash, extra)
	if err != nil {
		return "", err
	}
	defer response.Body.Close()
	if err := c.status("create-multipart-upload", response, http.StatusOK); err != nil {
		return "", err
	}
	raw, err := io.ReadAll(io.LimitReader(response.Body, 1<<20))
	if err != nil {
		return "", fmt.Errorf("object storage create-multipart-upload: read body: %w", err)
	}
	var res initiateMultipartResult
	if err := xml.Unmarshal(raw, &res); err != nil || strings.TrimSpace(res.UploadID) == "" {
		return "", errors.New("object storage create-multipart-upload: missing UploadId in response")
	}
	return strings.TrimSpace(res.UploadID), nil
}

func (c *Client) uploadMultipartPart(ctx context.Context, key, uploadID string, partNumber int, chunk []byte, partHash string) (string, error) {
	query := url.Values{
		"partNumber": {strconv.Itoa(partNumber)},
		"uploadId":   {uploadID},
	}
	response, err := c.doWithQuery(ctx, c.transfer, http.MethodPut, c.objectPath(key), query, bytes.NewReader(chunk), int64(len(chunk)), partHash, nil)
	if err != nil {
		return "", err
	}
	defer drain(response)
	if err := c.status("upload-part", response, http.StatusOK); err != nil {
		return "", err
	}
	etag := strings.TrimSpace(response.Header.Get("ETag"))
	if etag == "" {
		return "", fmt.Errorf("object storage upload-part %d: missing ETag", partNumber)
	}
	return etag, nil
}

func (c *Client) completeMultipartUpload(ctx context.Context, key, uploadID string, parts []completeMultipartPart) error {
	payload, err := xml.Marshal(completeMultipartRequest{Parts: parts})
	if err != nil {
		return fmt.Errorf("object storage complete-multipart-upload: encode xml: %w", err)
	}
	query := url.Values{"uploadId": {uploadID}}
	response, err := c.doWithQuery(ctx, c.transfer, http.MethodPost, c.objectPath(key), query, bytes.NewReader(payload), int64(len(payload)), hexSHA256(payload), map[string]string{
		"Content-Type": "application/xml",
	})
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if err := c.status("complete-multipart-upload", response, http.StatusOK); err != nil {
		return err
	}
	raw, err := io.ReadAll(io.LimitReader(response.Body, 1<<20))
	if err != nil {
		return fmt.Errorf("object storage complete-multipart-upload: read body: %w", err)
	}
	var errPayload s3ErrorBody
	if xml.Unmarshal(raw, &errPayload) == nil && errPayload.Code != "" {
		return &Error{Op: "complete-multipart-upload", Status: response.StatusCode, Code: errPayload.Code}
	}
	return nil
}

func (c *Client) abortMultipartUpload(key, uploadID string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	response, err := c.doWithQuery(ctx, c.http, http.MethodDelete, c.objectPath(key), url.Values{"uploadId": {uploadID}}, nil, 0, emptyHash, nil)
	if err != nil {
		return err
	}
	defer drain(response)
	if response.StatusCode == http.StatusNotFound {
		return nil
	}
	return c.status("abort-multipart-upload", response, http.StatusOK, http.StatusNoContent)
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
	response, err := c.doWithClient(ctx, c.stream, "GET", c.objectPath(key), nil, 0, emptyHash, nil)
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

// GetRange fetches a byte range [offset, offset+length) from the object.
func (c *Client) GetRange(ctx context.Context, key string, offset, length int64) (io.ReadCloser, error) {
	if offset < 0 || length <= 0 {
		return nil, fmt.Errorf("object storage get-range: invalid offset %d or length %d", offset, length)
	}
	rangeHeader := fmt.Sprintf("bytes=%d-%d", offset, offset+length-1)
	response, err := c.doWithQuery(ctx, c.stream, http.MethodGet, c.objectPath(key), nil, nil, 0, emptyHash, map[string]string{
		"Range": rangeHeader,
	})
	if err != nil {
		return nil, err
	}
	if err := c.status("get-range", response, http.StatusPartialContent, http.StatusOK); err != nil {
		_ = response.Body.Close()
		return nil, err
	}
	if response.StatusCode == http.StatusPartialContent {
		if response.ContentLength >= 0 && response.ContentLength != length {
			_ = response.Body.Close()
			return nil, fmt.Errorf("object storage get-range: response length %d != expected %d", response.ContentLength, length)
		}
		return &limitReadCloser{body: response.Body, remaining: length}, nil
	}
	if offset > 0 {
		if _, err := io.CopyN(io.Discard, response.Body, offset); err != nil {
			_ = response.Body.Close()
			return nil, fmt.Errorf("object storage get-range: skip offset: %w", err)
		}
	}
	return &struct {
		io.Reader
		io.Closer
	}{
		Reader: io.LimitReader(response.Body, length),
		Closer: response.Body,
	}, nil
}

// RangeReaderAt implements io.ReaderAt over an object via HTTP Range GETs with
// a small window cache tuned for ZIP Central Directory parsing.
type RangeReaderAt struct {
	ctx        context.Context
	store      RangeGetter
	key        string
	size       int64
	windowSize int64

	mu       sync.Mutex
	bufStart int64
	buf      []byte
}

// NewRangeReaderAt wraps store.GetRange in an io.ReaderAt of known byte size.
func NewRangeReaderAt(ctx context.Context, store RangeGetter, key string, size int64) *RangeReaderAt {
	if ctx == nil {
		ctx = context.Background()
	}
	return &RangeReaderAt{
		ctx:        ctx,
		store:      store,
		key:        key,
		size:       size,
		windowSize: defaultRangeWindowSize,
	}
}

// ReadAt satisfies io.ReaderAt over the remote object.
func (r *RangeReaderAt) ReadAt(p []byte, off int64) (int, error) {
	if off < 0 {
		return 0, errors.New("object storage range reader: negative offset")
	}
	if r.size <= 0 || off >= r.size {
		return 0, io.EOF
	}
	if len(p) == 0 {
		return 0, nil
	}
	if r.store == nil {
		return 0, errors.New("object storage range reader: store is nil")
	}
	want := int64(len(p))
	hitEOF := false
	if off+want > r.size {
		want = r.size - off
		hitEOF = true
	}
	dst := p[:want]

	r.mu.Lock()
	defer r.mu.Unlock()

	win := r.windowSize
	if win <= 0 {
		win = defaultRangeWindowSize
	}
	copied := 0
	for int64(copied) < want {
		curOff := off + int64(copied)
		if len(r.buf) > 0 && curOff >= r.bufStart && curOff < r.bufStart+int64(len(r.buf)) {
			cacheIdx := int(curOff - r.bufStart)
			n := copy(dst[copied:], r.buf[cacheIdx:])
			copied += n
			continue
		}
		remainingNeed := want - int64(copied)
		fetchStart := curOff
		fetchLen := remainingNeed
		if fetchLen < win {
			if curOff >= r.size-win {
				fetchStart = r.size - win
				if fetchStart < 0 {
					fetchStart = 0
				}
				fetchLen = r.size - fetchStart
			} else {
				fetchLen = win
				if fetchStart+fetchLen > r.size {
					fetchLen = r.size - fetchStart
				}
			}
		}
		rc, err := r.store.GetRange(r.ctx, r.key, fetchStart, fetchLen)
		if err != nil {
			return copied, err
		}
		data, readErr := io.ReadAll(rc)
		_ = rc.Close()
		if readErr != nil {
			return copied, readErr
		}
		if int64(len(data)) != fetchLen {
			return copied, io.ErrUnexpectedEOF
		}
		if int64(len(data)) <= win*4 {
			r.bufStart = fetchStart
			r.buf = data
		}
		if curOff < fetchStart || curOff >= fetchStart+int64(len(data)) {
			return copied, io.ErrUnexpectedEOF
		}
		n := copy(dst[copied:], data[int(curOff-fetchStart):])
		copied += n
	}
	if hitEOF {
		return copied, io.EOF
	}
	return copied, nil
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

type listBucketResultXML struct {
	XMLName               xml.Name `xml:"ListBucketResult"`
	IsTruncated           bool     `xml:"IsTruncated"`
	NextContinuationToken string   `xml:"NextContinuationToken"`
	Contents              []struct {
		Key          string `xml:"Key"`
		LastModified string `xml:"LastModified"`
		ETag         string `xml:"ETag"`
		Size         int64  `xml:"Size"`
	} `xml:"Contents"`
}

// ListObjectsV2 returns one paginated page of objects under input.Prefix via
// the S3 ListObjectsV2 REST API (?list-type=2).
func (c *Client) ListObjectsV2(ctx context.Context, input ListObjectsV2Input) (ListObjectsV2Output, error) {
	if input.MaxKeys < 0 {
		return ListObjectsV2Output{}, fmt.Errorf("object storage list-objects-v2: max-keys %d must be non-negative", input.MaxKeys)
	}
	query := url.Values{"list-type": {"2"}}
	if input.Prefix != "" {
		query.Set("prefix", input.Prefix)
	}
	if input.ContinuationToken != "" {
		query.Set("continuation-token", input.ContinuationToken)
	}
	if input.MaxKeys > 0 {
		query.Set("max-keys", strconv.Itoa(input.MaxKeys))
	}
	response, err := c.doWithQuery(ctx, c.http, http.MethodGet, "/"+c.cfg.Bucket, query, nil, 0, emptyHash, nil)
	if err != nil {
		return ListObjectsV2Output{}, err
	}
	defer response.Body.Close()
	if err := c.status("list-objects-v2", response, http.StatusOK); err != nil {
		return ListObjectsV2Output{}, err
	}
	raw, err := io.ReadAll(io.LimitReader(response.Body, 16<<20))
	if err != nil {
		return ListObjectsV2Output{}, fmt.Errorf("object storage list-objects-v2: read body: %w", err)
	}
	var parsed listBucketResultXML
	if err := xml.Unmarshal(raw, &parsed); err != nil {
		return ListObjectsV2Output{}, fmt.Errorf("object storage list-objects-v2: decode xml: %w", err)
	}
	out := ListObjectsV2Output{
		Objects:               make([]ListedObject, 0, len(parsed.Contents)),
		IsTruncated:           parsed.IsTruncated,
		NextContinuationToken: strings.TrimSpace(parsed.NextContinuationToken),
	}
	for _, item := range parsed.Contents {
		var modTime time.Time
		if ts := strings.TrimSpace(item.LastModified); ts != "" {
			if parsedTS, parseErr := time.Parse(time.RFC3339Nano, ts); parseErr == nil {
				modTime = parsedTS
			} else if parsedTS, parseErr := time.Parse(time.RFC3339, ts); parseErr == nil {
				modTime = parsedTS
			}
		}
		out.Objects = append(out.Objects, ListedObject{
			Key:          item.Key,
			Size:         item.Size,
			ETag:         strings.TrimSpace(item.ETag),
			LastModified: modTime,
		})
	}
	return out, nil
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
	return c.doWithQuery(ctx, client, method, path, nil, body, contentLength, payloadHash, extra)
}

func (c *Client) doWithQuery(ctx context.Context, client *http.Client, method, path string, query url.Values, body io.Reader, contentLength int64, payloadHash string, extra map[string]string) (*http.Response, error) {
	rawURL := c.cfg.Endpoint + encodePath(path)
	if len(query) > 0 {
		rawURL += "?" + canonicalQuery(query)
	}
	request, err := http.NewRequestWithContext(ctx, method, rawURL, body)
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
