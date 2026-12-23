package core

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestParseSingleByteRange(t *testing.T) {
	cases := []struct {
		name      string
		header    string
		total     int64
		wantStart int64
		wantEnd   int64
		wantOK    bool
		wantErr   bool
	}{
		{name: "empty header", header: "", total: 100, wantOK: false},
		{name: "full closed range", header: "bytes=0-9", total: 100, wantStart: 0, wantEnd: 9, wantOK: true},
		{name: "open ended range", header: "bytes=50-", total: 100, wantStart: 50, wantEnd: 99, wantOK: true},
		{name: "clamped end beyond size", header: "bytes=90-500", total: 100, wantStart: 90, wantEnd: 99, wantOK: true},
		{name: "suffix range", header: "bytes=-10", total: 100, wantStart: 90, wantEnd: 99, wantOK: true},
		{name: "suffix larger than total", header: "bytes=-500", total: 100, wantStart: 0, wantEnd: 99, wantOK: true},
		{name: "start equals total", header: "bytes=100-101", total: 100, wantErr: true},
		{name: "start greater than end", header: "bytes=20-10", total: 100, wantErr: true},
		{name: "zero suffix", header: "bytes=-0", total: 100, wantErr: true},
		{name: "empty total file", header: "bytes=0-0", total: 0, wantErr: true},
		{name: "multi range unsupported", header: "bytes=0-1, 4-5", total: 100, wantErr: true},
		{name: "non-bytes unit", header: "items=0-5", total: 100, wantErr: true},
		{name: "malformed syntax", header: "bytes=abc-def", total: 100, wantErr: true},
		{name: "both empty", header: "bytes=-", total: 100, wantErr: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			r, hasRange, err := parseSingleByteRange(tc.header, tc.total)
			if tc.wantErr {
				if err == nil {
					t.Fatalf("expected error for %q (total=%d), got %+v", tc.header, tc.total, r)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error for %q: %v", tc.header, err)
			}
			if hasRange != tc.wantOK {
				t.Fatalf("hasRange=%v, want %v", hasRange, tc.wantOK)
			}
			if tc.wantOK && (r.start != tc.wantStart || r.end != tc.wantEnd) {
				t.Fatalf("got %d-%d, want %d-%d", r.start, r.end, tc.wantStart, tc.wantEnd)
			}
		})
	}
}

func TestStreamByteRangeResponse(t *testing.T) {
	payload := []byte("0123456789abcdef")
	baseHeaders := map[string]string{
		"Content-Type":            "application/octet-stream",
		"Content-Disposition":     `attachment; filename="demo.bin"`,
		"X-Content-Type-Options":  "nosniff",
		"Content-Security-Policy": "sandbox",
		"Cache-Control":           "no-store",
		"ETag":                    `"abc"`,
	}

	openRange := func(_ context.Context, offset, length int64) (io.ReadCloser, error) {
		return io.NopCloser(bytes.NewReader(payload[offset : offset+length])), nil
	}

	// 206 Partial Content
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/x", nil)
	req.Header.Set("Range", "bytes=4-9")
	if err := writeByteRangeResponse(rec, req, int64(len(payload)), baseHeaders, openRange); err != nil {
		t.Fatalf("206 write failed: %v", err)
	}
	if rec.Code != http.StatusPartialContent {
		t.Fatalf("status=%d, want 206", rec.Code)
	}
	if got := rec.Header().Get("Content-Range"); got != "bytes 4-9/16" {
		t.Fatalf("Content-Range=%q", got)
	}
	if got := rec.Header().Get("Accept-Ranges"); got != "bytes" {
		t.Fatalf("Accept-Ranges=%q", got)
	}
	if got := rec.Body.String(); got != "456789" {
		t.Fatalf("body=%q, want 456789", got)
	}
	if got := rec.Header().Get("Content-Security-Policy"); got != "sandbox" {
		t.Fatalf("CSP=%q, want sandbox", got)
	}

	// 416 Range Not Satisfiable
	rec416 := httptest.NewRecorder()
	req416 := httptest.NewRequest(http.MethodGet, "/x", nil)
	req416.Header.Set("Range", "bytes=99-120")
	if err := writeByteRangeResponse(rec416, req416, int64(len(payload)), baseHeaders, openRange); err != nil {
		t.Fatalf("416 write failed: %v", err)
	}
	if rec416.Code != http.StatusRequestedRangeNotSatisfiable {
		t.Fatalf("status=%d, want 416", rec416.Code)
	}
	if got := rec416.Header().Get("Content-Range"); got != "bytes */16" {
		t.Fatalf("416 Content-Range=%q", got)
	}
	if got := rec416.Header().Get("Content-Type"); got != "application/problem+json" {
		t.Fatalf("416 Content-Type=%q", got)
	}
	if got := rec416.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("416 Cache-Control=%q", got)
	}

	// 200 Full Content
	rec200 := httptest.NewRecorder()
	req200 := httptest.NewRequest(http.MethodGet, "/x", nil)
	if err := writeByteRangeResponse(rec200, req200, int64(len(payload)), baseHeaders, openRange); err != nil {
		t.Fatalf("200 write failed: %v", err)
	}
	if rec200.Code != http.StatusOK || rec200.Body.String() != string(payload) {
		t.Fatalf("200 mismatch: status=%d body=%q", rec200.Code, rec200.Body.String())
	}
	if rec200.Header().Get("Accept-Ranges") != "bytes" {
		t.Fatalf("missing Accept-Ranges on 200")
	}
}
