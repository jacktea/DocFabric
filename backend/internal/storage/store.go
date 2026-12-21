package storage

import (
	"context"
	"io"
	"time"
)

// ListedObject describes one object entry returned by ListObjectsV2.
type ListedObject struct {
	Key          string
	Size         int64
	ETag         string
	LastModified time.Time
}

// ListObjectsV2Input configures one paginated S3 ListObjectsV2 request.
type ListObjectsV2Input struct {
	Prefix            string
	ContinuationToken string
	MaxKeys           int
}

// ListObjectsV2Output holds one page of S3 ListObjectsV2 results.
type ListObjectsV2Output struct {
	Objects               []ListedObject
	IsTruncated           bool
	NextContinuationToken string
}

// ObjectDeleter is the minimal object deletion surface required by
// background garbage collectors and tombstone reclaimers. Implementations must
// treat a missing object as already deleted (returning nil unless the bucket or
// storage endpoint itself is unavailable).
type ObjectDeleter interface {
	Delete(ctx context.Context, key string) error
}

// ObjectStore is the canonical S3-compatible object storage contract across
// Core, Transfer, and Worker. Every production and test store implements the
// complete capability surface (buffered, limited, streamed, range, and HEAD
// metadata), eliminating runtime type assertions and degraded buffer fallbacks.
type ObjectStore interface {
	Key(relative string) string
	Put(ctx context.Context, key string, body []byte, mediaType string) error
	PutStream(ctx context.Context, key string, body io.Reader, size int64, sha256Hex, mediaType string) error
	Get(ctx context.Context, key string) ([]byte, error)
	GetLimited(ctx context.Context, key string, limit int) ([]byte, error)
	GetStream(ctx context.Context, key string, limit int64) (io.ReadCloser, error)
	GetRange(ctx context.Context, key string, offset, length int64) (io.ReadCloser, error)
	StatMeta(ctx context.Context, key string) (etag string, contentLength int64, err error)
	ListObjectsV2(ctx context.Context, input ListObjectsV2Input) (ListObjectsV2Output, error)
	Delete(ctx context.Context, key string) error
}

var (
	_ ObjectStore   = (*Client)(nil)
	_ ObjectDeleter = (*Client)(nil)
	_ RangeGetter   = (ObjectStore)(nil)
)
