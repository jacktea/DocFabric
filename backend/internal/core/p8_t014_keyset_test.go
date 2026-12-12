package core

import (
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestP8T014KeysetCursorSecurityAndBindings(t *testing.T) {
	api := New().WithCursorSecret([]byte("0123456789abcdef0123456789abcdef"))
	sess := &projectSession{
		api:       api,
		principal: "user_a",
	}
	digest := keysetFilterDigest("document-list", "proj_1", "space_1")
	token := sess.encodeKeysetCursor("document-list", "proj_1", 7, 25, digest, "doc_025")
	if len(token) <= 44 || token[len(token)-44] != '_' || strings.ContainsRune(token, '.') {
		t.Fatalf("expected URL-safe payload_sig format matching ^[A-Za-z0-9_-]+$, got %q", token)
	}

	keys, reject := sess.decodeKeysetCursor(token, "document-list", "proj_1", 7, 25, digest, 1)
	if reject != nil || len(keys) != 1 || keys[0] != "doc_025" {
		t.Fatalf("valid cursor rejected: reject=%v keys=%v", reject, keys)
	}

	assertInvalid := func(name string, s *projectSession, raw, op, scope string, gen int64, limit int, f string, expKeys int) {
		t.Helper()
		_, rej := s.decodeKeysetCursor(raw, op, scope, gen, limit, f, expKeys)
		if rej == nil || rej.status != http.StatusBadRequest {
			t.Fatalf("%s: expected 400 INVALID_CURSOR, got %v", name, rej)
		}
	}

	// Tampering any byte of payload or signature fails HMAC check.
	sigIdx := len(token) - 43
	flip := func(b byte) string {
		if b == 'A' {
			return "B"
		}
		return "A"
	}
	tamperedSig := token[:sigIdx] + flip(token[sigIdx]) + token[sigIdx+1:]
	assertInvalid("tampered_sig", sess, tamperedSig, "document-list", "proj_1", 7, 25, digest, 1)
	assertInvalid("tampered_payload", sess, flip(token[0])+token[1:], "document-list", "proj_1", 7, 25, digest, 1)
	assertInvalid("legacy_token", sess, "legacy-space-cursor", "space-list", "proj_1", 1, 50, "", 1)
	assertInvalid("extra_suffix", sess, token+"extra", "document-list", "proj_1", 7, 25, digest, 1)
	assertInvalid("empty", sess, "", "document-list", "proj_1", 7, 25, digest, 1)

	// Binding mismatches.
	otherUser := &projectSession{api: api, principal: "user_b"}
	assertInvalid("wrong_principal", otherUser, token, "document-list", "proj_1", 7, 25, digest, 1)
	assertInvalid("wrong_op", sess, token, "space-list", "proj_1", 7, 25, digest, 1)
	assertInvalid("wrong_scope", sess, token, "document-list", "proj_2", 7, 25, digest, 1)
	assertInvalid("wrong_generation", sess, token, "document-list", "proj_1", 8, 25, digest, 1)
	assertInvalid("wrong_limit", sess, token, "document-list", "proj_1", 7, 50, digest, 1)
	assertInvalid("wrong_filter", sess, token, "document-list", "proj_1", 7, 25, keysetFilterDigest("other"), 1)
	assertInvalid("wrong_key_arity", sess, token, "document-list", "proj_1", 7, 25, digest, 2)

	// Key derivation consistency across independent New() instances without CursorSecret.
	sharedA := New()
	sharedB := New()
	sa := &projectSession{api: sharedA, principal: "u1"}
	sb := &projectSession{api: sharedB, principal: "u1"}
	sharedTok := sa.encodeKeysetCursor("project-list", "org_1", 3, 20, "f", "p_1")
	gotKeys, gotReject := sb.decodeKeysetCursor(sharedTok, "project-list", "org_1", 3, 20, "f", 1)
	if gotReject != nil || len(gotKeys) != 1 || gotKeys[0] != "p_1" {
		t.Fatalf("multi-instance default key mismatch: reject=%v keys=%v", gotReject, gotKeys)
	}

	// TTL expiry enforcement.
	api.SetCursorTTL(10 * time.Millisecond)
	expTok := sess.encodeKeysetCursor("document-list", "proj_1", 7, 25, digest, "doc_025")
	time.Sleep(25 * time.Millisecond)
	assertInvalid("expired", sess, expTok, "document-list", "proj_1", 7, 25, digest, 1)
}
