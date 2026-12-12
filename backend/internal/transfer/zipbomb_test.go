package transfer

import (
	"archive/zip"
	"bytes"
	"errors"
	"io"
	"testing"
)

// endlessZeroReader produces a hostile stream lazily and records how many
// bytes the bounded copier actually requested.
type endlessZeroReader struct {
	produced int64
}

func (r *endlessZeroReader) Read(p []byte) (int, error) {
	for i := range p {
		p[i] = 0
	}
	r.produced += int64(len(p))
	if r.produced > 512<<20 {
		return len(p), io.EOF
	}
	return len(p), nil
}

func TestCopyZipEntryBoundedAbortsEarlyWithoutAllocatingDeclaredSize(t *testing.T) {
	// Allowance represents a ratio cap for a tiny compressed entry; the copier
	// must stop after allowance+1 bytes even though the stream could produce
	// hundreds of megabytes.
	const allowance = 1 << 20
	reader := &endlessZeroReader{}
	_, err := copyZipEntryBounded(reader, allowance)
	if !errors.Is(err, ErrZipExpansionTooLarge) {
		t.Fatalf("expected ErrZipExpansionTooLarge, got %v", err)
	}
	if reader.produced > allowance+64<<10 {
		t.Fatalf("copier read %d bytes, want ~%d", reader.produced, allowance)
	}
}

func TestReadZipEntryBoundedRejectsBombArchive(t *testing.T) {
	// A 32 MiB zero payload compresses to a few kilobytes; the ratio cap must
	// reject it long before the 300 MiB default uncompressed budget matters.
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	entry, err := zw.Create("bomb.md")
	if err != nil {
		t.Fatal(err)
	}
	zeros := make([]byte, 32<<10)
	for i := 0; i < 1024; i++ { // 32 MiB total
		if _, err = entry.Write(zeros); err != nil {
			t.Fatal(err)
		}
	}
	if err = zw.Close(); err != nil {
		t.Fatal(err)
	}
	zr, err := zip.NewReader(bytes.NewReader(buf.Bytes()), int64(buf.Len()))
	if err != nil {
		t.Fatal(err)
	}
	if len(zr.File) != 1 {
		t.Fatalf("entries=%d", len(zr.File))
	}
	_, err = ReadZipEntryBounded(zr.File[0], 300<<20, 20, ZipBombRatioThreshold)
	if !errors.Is(err, ErrZipExpansionTooLarge) {
		t.Fatalf("bomb entry not rejected by ratio: %v", err)
	}
}

func TestReadZipEntryBoundedHonoursUncompressedBudget(t *testing.T) {
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	entry, _ := zw.Create("large.txt")
	payload := bytes.Repeat([]byte("a"), 2<<20)
	if _, err := entry.Write(payload); err != nil {
		t.Fatal(err)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	zr, err := zip.NewReader(bytes.NewReader(buf.Bytes()), int64(buf.Len()))
	if err != nil {
		t.Fatal(err)
	}
	// maxBytes is the binding limit here (ratio cap is larger).
	if _, err = ReadZipEntryBounded(zr.File[0], 1<<20, 1000, ZipBombRatioThreshold); !errors.Is(err, ErrZipEntryTooLarge) {
		t.Fatalf("size budget error = %v", err)
	}
}
