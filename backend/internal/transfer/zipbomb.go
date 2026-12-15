package transfer

// P8-T023: shared ZIP-bomb guard. Import parsers must never allocate an
// entry's declared uncompressed size before proving it is plausible for the
// bytes actually stored in the archive.

import (
	"archive/zip"
	"bytes"
	"errors"
	"fmt"
	"io"
	"math"
)

const (
	// ZipBombRatioThreshold keeps tiny archives from tripping the ratio guard
	// merely because ZIP metadata inflates a few hundred bytes.
	ZipBombRatioThreshold int64 = 64 << 10
	// zipEntryCopyChunk bounds the read buffer used while copying an entry.
	zipEntryCopyChunk = 32 << 10
)

var (
	// ErrZipExpansionTooLarge reports an entry whose uncompressed bytes exceed
	// the configured expansion ratio.
	ErrZipExpansionTooLarge = errors.New("transfer: zip entry exceeds max expansion ratio")
	// ErrZipEntryTooLarge reports an entry that exceeds the remaining
	// uncompressed budget.
	ErrZipEntryTooLarge = errors.New("transfer: zip entry exceeds uncompressed size limit")
)

// ReadZipEntryBounded streams one ZIP entry into memory, aborting as soon as
// the effective allowance (the smaller of maxBytes and the expansion-ratio
// cap) is exceeded. A highly compressed 300 MiB entry therefore fails after
// reading only threshold+ratio*compressed bytes, not after allocating the
// declared size.
func ReadZipEntryBounded(f *zip.File, maxBytes int64, maxRatio int, ratioThreshold int64) ([]byte, error) {
	if f == nil {
		return nil, errors.New("transfer: nil zip entry")
	}
	if maxBytes < 0 {
		maxBytes = 0
	}
	if ratioThreshold <= 0 {
		ratioThreshold = ZipBombRatioThreshold
	}
	rc, err := f.Open()
	if err != nil {
		return nil, err
	}
	defer func() { _ = rc.Close() }()
	allowance := maxBytes
	ratioBound := false
	if maxRatio > 0 && f.CompressedSize64 > 0 {
		ratioCap := ratioThreshold + int64(maxRatio)*int64(f.CompressedSize64)
		if ratioCap < allowance {
			allowance = ratioCap
			ratioBound = true
		}
	}
	data, err := copyZipEntryBounded(rc, allowance)
	if err != nil {
		if errors.Is(err, ErrZipExpansionTooLarge) && !ratioBound {
			return nil, fmt.Errorf("%w: entry %q", ErrZipEntryTooLarge, f.Name)
		}
		return nil, fmt.Errorf("%w: entry %q", err, f.Name)
	}
	return data, nil
}

// CopyZipEntryBounded streams one ZIP entry into dst without holding the full
// entry in memory. When maxBytes < 0, total size is unbounded unless the
// expansion-ratio cap (maxRatio > 0 and CompressedSize64 > 0) triggers first.
func CopyZipEntryBounded(dst io.Writer, f *zip.File, maxBytes int64, maxRatio int, ratioThreshold int64) (int64, error) {
	if f == nil {
		return 0, errors.New("transfer: nil zip entry")
	}
	if dst == nil {
		dst = io.Discard
	}
	if ratioThreshold <= 0 {
		ratioThreshold = ZipBombRatioThreshold
	}
	rc, err := f.Open()
	if err != nil {
		return 0, err
	}
	defer func() { _ = rc.Close() }()

	hasAllowance := false
	var allowance int64
	if maxBytes >= 0 {
		hasAllowance = true
		allowance = maxBytes
	}
	ratioBound := false
	if maxRatio > 0 && f.CompressedSize64 > 0 {
		ratioCap := int64(math.MaxInt64)
		limitDiv := (math.MaxInt64 - ratioThreshold) / int64(maxRatio)
		if f.CompressedSize64 <= uint64(limitDiv) {
			ratioCap = ratioThreshold + int64(maxRatio)*int64(f.CompressedSize64)
		}
		if !hasAllowance || ratioCap < allowance {
			allowance = ratioCap
			hasAllowance = true
			ratioBound = true
		}
	}

	buf := make([]byte, zipEntryCopyChunk)
	if !hasAllowance {
		n, copyErr := io.CopyBuffer(dst, rc, buf)
		if copyErr != nil {
			return n, fmt.Errorf("%w: entry %q", copyErr, f.Name)
		}
		return n, nil
	}

	var written int64
	for {
		toRead := len(buf)
		rem := allowance - written
		if rem < 0 {
			rem = 0
		}
		if rem < int64(toRead) {
			toRead = int(rem) + 1
		}
		n, readErr := rc.Read(buf[:toRead])
		if n > 0 {
			if int64(n) > allowance-written {
				if ratioBound {
					return written, fmt.Errorf("%w: entry %q", ErrZipExpansionTooLarge, f.Name)
				}
				return written, fmt.Errorf("%w: entry %q", ErrZipEntryTooLarge, f.Name)
			}
			if _, werr := dst.Write(buf[:n]); werr != nil {
				return written, werr
			}
			written += int64(n)
		}
		if readErr == io.EOF {
			return written, nil
		}
		if readErr != nil {
			return written, fmt.Errorf("%w: entry %q", readErr, f.Name)
		}
	}
}

// copyZipEntryBounded is the streaming core: it never asks the reader for more
// than allowance+1 bytes, so a hostile entry cannot drive allocation past the
// configured cap.
func copyZipEntryBounded(reader io.Reader, allowance int64) ([]byte, error) {
	if allowance < 0 {
		allowance = 0
	}
	var out bytes.Buffer
	remaining := allowance + 1
	for remaining > 0 {
		chunk := int64(zipEntryCopyChunk)
		if chunk > remaining {
			chunk = remaining
		}
		buf := make([]byte, chunk)
		n, err := reader.Read(buf)
		if n > 0 {
			out.Write(buf[:n])
			remaining -= int64(n)
		}
		if err == io.EOF {
			if int64(out.Len()) > allowance {
				return nil, ErrZipEntryTooLarge
			}
			return out.Bytes(), nil
		}
		if err != nil {
			return nil, err
		}
	}
	return nil, ErrZipExpansionTooLarge
}
