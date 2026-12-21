package main

import (
	"bytes"
	"encoding/json"
	"testing"
)

func TestWorkerOpsSubcommandRouting(t *testing.T) {
	env := func(string) (string, bool) { return "", false }

	for _, tc := range []struct {
		args    []string
		command string
	}{
		{args: []string{"rebuild-search", "--json"}, command: "rebuild-search"},
		{args: []string{"object-backup", "--json"}, command: "object-backup"},
		{args: []string{"object-restore", "--json"}, command: "object-restore"},
		{args: []string{"backup-verify", "--json"}, command: "backup-verify"},
	} {
		var stdout, stderr bytes.Buffer
		code := runArgs(tc.args, env, &stdout, &stderr)
		if code != 2 {
			t.Fatalf("%v exit=%d, want 2 (stdout=%s stderr=%s)", tc.args, code, stdout.String(), stderr.String())
		}
		var payload map[string]any
		if err := json.Unmarshal(stdout.Bytes(), &payload); err != nil {
			t.Fatalf("%v stdout not valid JSON: %q (%v)", tc.args, stdout.String(), err)
		}
		if payload["command"] != tc.command || payload["ok"] != false {
			t.Fatalf("%v unexpected json payload: %+v", tc.args, payload)
		}
	}
}
