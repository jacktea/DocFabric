package typst

import (
	"bytes"
	"strings"
	"testing"
)

func TestBoundedBufferCapsDiagnostics(t *testing.T) {
	var buffer boundedBuffer
	payload := bytes.Repeat([]byte("x"), 4<<20)
	n, err := buffer.Write(payload)
	if err != nil || n != len(payload) {
		t.Fatalf("write must consume all bytes: n=%d err=%v", n, err)
	}
	if buffer.buf.Len() > maxTypstDiagnosticBytes {
		t.Fatalf("captured %d bytes over limit %d", buffer.buf.Len(), maxTypstDiagnosticBytes)
	}
	if out := buffer.String(); !strings.Contains(out, "truncated") {
		t.Fatalf("truncation marker missing")
	}
}
