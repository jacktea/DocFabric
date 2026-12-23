package core

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
)

type byteRange struct {
	start int64
	end   int64
}

var errRangeNotSatisfiable = errors.New("range not satisfiable")

// parseSingleByteRange parses one RFC 9110 bytes Range header value against a
// known total byte size. Multi-range requests, non-bytes units, empty totals,
// and out-of-bounds spans return errRangeNotSatisfiable so callers answer 416.
func parseSingleByteRange(header string, total int64) (byteRange, bool, error) {
	trimmed := strings.TrimSpace(header)
	if trimmed == "" {
		return byteRange{}, false, nil
	}
	if !strings.HasPrefix(trimmed, "bytes=") {
		return byteRange{}, true, errRangeNotSatisfiable
	}
	spec := strings.TrimSpace(strings.TrimPrefix(trimmed, "bytes="))
	if spec == "" || strings.Contains(spec, ",") {
		return byteRange{}, true, errRangeNotSatisfiable
	}
	dash := strings.IndexByte(spec, '-')
	if dash < 0 {
		return byteRange{}, true, errRangeNotSatisfiable
	}
	if total <= 0 {
		return byteRange{}, true, errRangeNotSatisfiable
	}
	startStr := strings.TrimSpace(spec[:dash])
	endStr := strings.TrimSpace(spec[dash+1:])
	if startStr == "" && endStr == "" {
		return byteRange{}, true, errRangeNotSatisfiable
	}
	if startStr == "" {
		suffix, err := strconv.ParseInt(endStr, 10, 64)
		if err != nil || suffix <= 0 {
			return byteRange{}, true, errRangeNotSatisfiable
		}
		if suffix >= total {
			return byteRange{start: 0, end: total - 1}, true, nil
		}
		return byteRange{start: total - suffix, end: total - 1}, true, nil
	}
	start, err := strconv.ParseInt(startStr, 10, 64)
	if err != nil || start < 0 || start >= total {
		return byteRange{}, true, errRangeNotSatisfiable
	}
	if endStr == "" {
		return byteRange{start: start, end: total - 1}, true, nil
	}
	end, err := strconv.ParseInt(endStr, 10, 64)
	if err != nil || end < start {
		return byteRange{}, true, errRangeNotSatisfiable
	}
	if end >= total {
		end = total - 1
	}
	return byteRange{start: start, end: end}, true, nil
}

func writeRangeNotSatisfiable(w http.ResponseWriter, total int64) error {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/problem+json")
	w.Header().Set("Content-Range", fmt.Sprintf("bytes */%d", total))
	w.WriteHeader(http.StatusRequestedRangeNotSatisfiable)
	body, err := json.Marshal(map[string]any{
		"type":    "urn:docfabric:problem:range-not-satisfiable",
		"title":   "Range not satisfiable",
		"status":  http.StatusRequestedRangeNotSatisfiable,
		"code":    "RANGE_NOT_SATISFIABLE",
		"traceId": newEntityID("tr"),
	})
	if err != nil {
		return err
	}
	_, err = w.Write(body)
	return err
}

// writeByteRangeResponse streams either the full object (200), a single byte
// range (206), or a problem+json 416 response. It never buffers the entire
// payload in memory and always sets Accept-Ranges: bytes.
func writeByteRangeResponse(
	w http.ResponseWriter,
	r *http.Request,
	total int64,
	headers map[string]string,
	openRange func(ctx context.Context, offset, length int64) (io.ReadCloser, error),
) error {
	rng, hasRange, err := parseSingleByteRange(r.Header.Get("Range"), total)
	if err != nil {
		return writeRangeNotSatisfiable(w, total)
	}
	offset := int64(0)
	length := total
	status := http.StatusOK
	if hasRange {
		offset = rng.start
		length = rng.end - rng.start + 1
		status = http.StatusPartialContent
	}
	rc, err := openRange(r.Context(), offset, length)
	if err != nil {
		return err
	}
	defer rc.Close()

	for k, v := range headers {
		w.Header().Set(k, v)
	}
	w.Header().Set("Accept-Ranges", "bytes")
	w.Header().Set("Content-Length", strconv.FormatInt(length, 10))
	if hasRange {
		w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", rng.start, rng.end, total))
	}
	w.WriteHeader(status)
	if r.Method == http.MethodHead {
		return nil
	}
	_, err = io.CopyN(w, rc, length)
	return err
}
