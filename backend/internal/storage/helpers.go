package storage

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"hash"
	"io"
	"os"
)

// PutFile streams an on-disk file into object storage with known length and
// SHA-256 digest without loading the file into heap memory. The underlying
// *os.File is wrapped with io.NopCloser so callers own the single Close call.
func PutFile(ctx context.Context, store ObjectStore, key, filePath string, size int64, sha256Hex, mediaType string) error {
	if store == nil {
		return errors.New("object storage is not configured")
	}
	file, err := os.Open(filePath)
	if err != nil {
		return err
	}
	putErr := store.PutStream(ctx, key, io.NopCloser(file), size, sha256Hex, mediaType)
	closeErr := file.Close()
	if putErr != nil {
		return putErr
	}
	return closeErr
}

// NewVerifiedReadCloser wraps rc to verify exact byte length (when wantSize >= 0)
// and SHA-256 hex digest (when wantSHA != "") while streaming, failing as soon
// as the stream exceeds wantSize or at EOF if size/digest diverge.
func NewVerifiedReadCloser(rc io.ReadCloser, wantSize int64, wantSHA, label string) io.ReadCloser {
	if label == "" {
		label = "object"
	}
	return &verifiedReadCloser{
		rc:       rc,
		hasher:   sha256.New(),
		wantSize: wantSize,
		wantSHA:  wantSHA,
		label:    label,
	}
}

type verifiedReadCloser struct {
	rc       io.ReadCloser
	hasher   hash.Hash
	read     int64
	wantSize int64
	wantSHA  string
	label    string
}

func (v *verifiedReadCloser) Read(p []byte) (int, error) {
	n, err := v.rc.Read(p)
	if n > 0 {
		v.read += int64(n)
		_, _ = v.hasher.Write(p[:n])
		if v.wantSize >= 0 && v.read > v.wantSize {
			return 0, fmt.Errorf("%s bytes exceed committed size", v.label)
		}
	}
	if err == io.EOF {
		if v.wantSize >= 0 && v.read != v.wantSize {
			return 0, fmt.Errorf("%s bytes differ from committed metadata", v.label)
		}
		if v.wantSHA != "" && hex.EncodeToString(v.hasher.Sum(nil)) != v.wantSHA {
			return 0, fmt.Errorf("%s bytes differ from committed sha256", v.label)
		}
	}
	return n, err
}

func (v *verifiedReadCloser) Close() error {
	return v.rc.Close()
}

// ListAllObjects walks every ListObjectsV2 page under prefix until completion.
func ListAllObjects(ctx context.Context, store ObjectStore, prefix string) ([]ListedObject, error) {
	if store == nil {
		return nil, errors.New("object storage is not configured")
	}
	var (
		all   []ListedObject
		token string
	)
	for {
		page, err := store.ListObjectsV2(ctx, ListObjectsV2Input{
			Prefix:            prefix,
			ContinuationToken: token,
		})
		if err != nil {
			return nil, err
		}
		all = append(all, page.Objects...)
		if !page.IsTruncated {
			return all, nil
		}
		if page.NextContinuationToken == "" || page.NextContinuationToken == token {
			return nil, errors.New("object storage list-objects-v2: truncated response missing next continuation token")
		}
		token = page.NextContinuationToken
	}
}
