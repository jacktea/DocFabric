package core

import (
	"bytes"
	"encoding/base64"
	"strings"
	"testing"
)

// Id (OpenAPI) and core_id (migration 0001) both require an alphanumeric lead.
// base64url can lead with '-' (index 62) or '_' (index 63), so the generator
// must retry instead of returning an otherwise-valid payload. This test forces
// both invalid leads deterministically and then supplies one valid payload.
func TestRandomSecretTokenFromRejectsNonAlphanumericLead(t *testing.T) {
	for _, lead := range []byte{0xF8, 0xFC} {
		var invalid [32]byte
		for i := range invalid {
			invalid[i] = lead
		}
		reader := bytes.NewReader(append(invalid[:], make([]byte, 32)...))
		got := randomSecretTokenFrom(reader)
		if got != strings.Repeat("A", 43) {
			t.Fatalf("lead %#x: randomSecretTokenFrom = %q, want the following valid attempt", lead, got)
		}
		if !idPattern.MatchString(got) {
			t.Fatalf("lead %#x: randomSecretTokenFrom = %q does not match the Id contract", lead, got)
		}
	}
}

func TestRandomSecretTokenMatchesIdContract(t *testing.T) {
	for i := 0; i < 2000; i++ {
		token := randomSecretToken()
		decoded, err := base64.RawURLEncoding.Strict().DecodeString(token)
		if len(token) != 43 || len(decoded) != 32 || err != nil {
			t.Fatalf("randomSecretToken() length = %d, decoded length = %d, decode error = %v", len(token), len(decoded), err)
		}
		if !idPattern.MatchString(token) {
			t.Fatalf("randomSecretToken() = %q does not match the Id contract", token)
		}
	}
}
