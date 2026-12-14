package core

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"testing"
)

// P3-T077: the CLI download endpoints advertise exactly the builds
// scripts/cli-dist.sh produces and hash the bytes they will serve.

func writeCliDistFile(t *testing.T, dir, name string, content []byte) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, name), content, 0o755); err != nil {
		t.Fatalf("write %s: %v", name, err)
	}
}

func TestCliDistSnapshotListsOnlyBundledPlatforms(t *testing.T) {
	dir := t.TempDir()
	linux := []byte("fake-linux-amd64")
	darwin := []byte("fake-darwin-arm64")
	windows := []byte("fake-windows-amd64")
	writeCliDistFile(t, dir, "docfabric-linux-amd64", linux)
	writeCliDistFile(t, dir, "docfabric-darwin-arm64", darwin)
	writeCliDistFile(t, dir, "docfabric-windows-amd64.exe", windows)
	writeCliDistFile(t, dir, "VERSION", []byte("9.9.9\n"))
	writeCliDistFile(t, dir, "SHA256SUMS", []byte("ignored"))
	// Not produced by scripts/cli-dist.sh: never advertised.
	writeCliDistFile(t, dir, "docfabric-solaris-sparc", []byte("x"))
	writeCliDistFile(t, dir, "docfabric-windows-arm64", []byte("x"))
	writeCliDistFile(t, dir, "docfabric-linux-arm64.exe", []byte("x"))
	writeCliDistFile(t, dir, "README.txt", []byte("x"))
	if err := os.Mkdir(filepath.Join(dir, "docfabric-linux-riscv"), 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}

	api := New(nil).WithCliDist(dir)
	snapshot, err := api.cliDistSnapshot()
	if err != nil {
		t.Fatalf("cliDistSnapshot: %v", err)
	}
	if snapshot == nil || snapshot.version != "9.9.9" {
		t.Fatalf("snapshot = %+v, want version 9.9.9", snapshot)
	}
	want := []struct {
		name string
		os   string
		arch string
		data []byte
	}{
		{"docfabric-linux-amd64", "linux", "amd64", linux},
		{"docfabric-darwin-arm64", "darwin", "arm64", darwin},
		{"docfabric-windows-amd64.exe", "windows", "amd64", windows},
	}
	if len(snapshot.files) != len(want) {
		t.Fatalf("files = %d, want %d: %+v", len(snapshot.files), len(want), snapshot.files)
	}
	for i, expected := range want {
		file := snapshot.files[i]
		if string(file.FileName) != expected.name || string(file.Os) != expected.os || string(file.Arch) != expected.arch {
			t.Fatalf("file[%d] = %+v, want %s/%s/%s", i, file, expected.os, expected.arch, expected.name)
		}
		sum := sha256.Sum256(expected.data)
		if file.Sha256 != hex.EncodeToString(sum[:]) || file.Size != len(expected.data) {
			t.Fatalf("file[%d] hash/size = %s/%d, want sha256 of the bytes/%d", i, file.Sha256, file.Size, len(expected.data))
		}
	}

	// The snapshot is cached for the process: later edits do not leak into the
	// advertised manifest (a redeploy restarts the server).
	writeCliDistFile(t, dir, "docfabric-linux-amd64", []byte("replaced"))
	again, err := api.cliDistSnapshot()
	if err != nil || again != snapshot {
		t.Fatalf("second snapshot = %+v/%v, want the cached manifest", again, err)
	}
}

func TestCliDistSnapshotUnavailableDeployments(t *testing.T) {
	for name, dir := range map[string]string{
		"unset":   "",
		"missing": filepath.Join(t.TempDir(), "absent"),
		"empty":   t.TempDir(),
	} {
		api := New(nil).WithCliDist(dir)
		snapshot, err := api.cliDistSnapshot()
		if err != nil {
			t.Fatalf("%s: unexpected error: %v", name, err)
		}
		if snapshot != nil {
			t.Fatalf("%s: snapshot = %+v, want nil (available=false)", name, snapshot)
		}
	}
}

func TestCliDistSnapshotReportsBrokenBundles(t *testing.T) {
	dir := t.TempDir()
	writeCliDistFile(t, dir, "docfabric-linux-amd64", []byte("x"))
	// An unreadable build must surface as an error, not as a silently smaller
	// manifest.
	if err := os.Chmod(filepath.Join(dir, "docfabric-linux-amd64"), 0o000); err != nil {
		t.Fatalf("chmod: %v", err)
	}
	t.Cleanup(func() { _ = os.Chmod(filepath.Join(dir, "docfabric-linux-amd64"), 0o755) })
	if os.Geteuid() == 0 {
		t.Skip("root can read mode-000 files")
	}
	api := New(nil).WithCliDist(dir)
	if _, err := api.cliDistSnapshot(); err == nil {
		t.Fatalf("expected an error for an unreadable build")
	}
}
