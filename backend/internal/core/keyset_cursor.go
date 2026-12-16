package core

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"sync/atomic"
	"time"
)

const defaultKeysetCursorTTL = 15 * time.Minute

type keysetCursor struct {
	Version              int      `json:"v"`
	Operation            string   `json:"op"`
	PrincipalID          string   `json:"p"`
	ScopeID              string   `json:"s"`
	PermissionGeneration int64    `json:"g"`
	Limit                int      `json:"l"`
	FilterDigest         string   `json:"f"`
	Keys                 []string `json:"k"`
	ExpiresAtUnixNano    int64    `json:"e"`
}

// keysetCursorSigningKey is the HMAC-SHA256 key of the stateless cursors: an
// explicit WithCursorSecret key, or a key derived from the deployment's
// identity and renderer secrets. Those are shared by every Core instance and
// required by the server configuration, so cursors issued by one instance are
// verifiable by the others and never depend on process-local state.
func keysetCursorSigningKeyFromParts(cursorSecret, identitySecret []byte, rendererSecret string) []byte {
	if len(cursorSecret) > 0 {
		return cursorSecret
	}
	h := sha256.New()
	_, _ = h.Write([]byte("docfabric-keyset-cursor-v1|"))
	if len(identitySecret) > 0 {
		_, _ = h.Write([]byte(hex.EncodeToString(identitySecret)))
	}
	_, _ = h.Write([]byte("|"))
	_, _ = h.Write([]byte(rendererSecret))
	return h.Sum(nil)
}

func keysetCursorTTLFromAtomic(ttl *atomic.Int64) time.Duration {
	if ttl != nil {
		if ns := ttl.Load(); ns > 0 {
			return time.Duration(ns)
		}
	}
	return defaultKeysetCursorTTL
}

func (a *API) keysetCursorSigningKey() []byte {
	if a == nil {
		return keysetCursorSigningKeyFromParts(nil, nil, "")
	}
	return keysetCursorSigningKeyFromParts(a.cursorSecret, a.identity.SecretKey, a.renderer.Secret)
}

func (a *API) keysetCursorTTL() time.Duration {
	if a == nil {
		return defaultKeysetCursorTTL
	}
	return keysetCursorTTLFromAtomic(&a.cursorTTL)
}

func encodeKeysetCursorWith(signingKey []byte, ttl time.Duration, principal, op, scopeID string, generation int64, limit int, filterDigest string, keys ...string) string {
	payload := keysetCursor{
		Version:              1,
		Operation:            op,
		PrincipalID:          principal,
		ScopeID:              scopeID,
		PermissionGeneration: generation,
		Limit:                limit,
		FilterDigest:         filterDigest,
		Keys:                 append([]string(nil), keys...),
		ExpiresAtUnixNano:    time.Now().UTC().Add(ttl).UnixNano(),
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		slog.Error("marshal keyset cursor", "error", err)
		return ""
	}
	enc := base64.RawURLEncoding.EncodeToString(raw)
	mac := hmac.New(sha256.New, signingKey)
	_, _ = mac.Write([]byte(enc))
	sig := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	return enc + "_" + sig
}

func decodeKeysetCursorWith(signingKey []byte, principal, rawCursor, op, scopeID string, generation int64, limit int, filterDigest string, expectedKeys int) ([]string, *DomainError) {
	if rawCursor == "" || len(rawCursor) > 2048 {
		return nil, domainProblem("INVALID_CURSOR")
	}
	split := len(rawCursor) - keysetSigEncodedLen - 1
	if split <= 0 || rawCursor[split] != '_' {
		return nil, domainProblem("INVALID_CURSOR")
	}
	enc := rawCursor[:split]
	sigPart := rawCursor[split+1:]
	gotSig, err := base64.RawURLEncoding.DecodeString(sigPart)
	if err != nil {
		return nil, domainProblem("INVALID_CURSOR")
	}
	mac := hmac.New(sha256.New, signingKey)
	_, _ = mac.Write([]byte(enc))
	if !hmac.Equal(gotSig, mac.Sum(nil)) {
		return nil, domainProblem("INVALID_CURSOR")
	}
	rawPayload, err := base64.RawURLEncoding.DecodeString(enc)
	if err != nil {
		return nil, domainProblem("INVALID_CURSOR")
	}
	var payload keysetCursor
	if err := json.Unmarshal(rawPayload, &payload); err != nil {
		return nil, domainProblem("INVALID_CURSOR")
	}
	if payload.Version != 1 ||
		payload.Operation != op ||
		payload.PrincipalID != principal ||
		payload.ScopeID != scopeID ||
		payload.PermissionGeneration != generation ||
		payload.Limit != limit ||
		payload.FilterDigest != filterDigest ||
		len(payload.Keys) != expectedKeys ||
		time.Now().UTC().UnixNano() > payload.ExpiresAtUnixNano {
		return nil, domainProblem("INVALID_CURSOR")
	}
	return payload.Keys, nil
}

// keysetFilterDigest hashes ordered canonical key=value pairs or structured
// filter tokens so mismatched filter/sort/extra parameters invalidate a cursor.
func keysetFilterDigest(parts ...string) string {
	h := sha256.New()
	for i, part := range parts {
		if i > 0 {
			_, _ = h.Write([]byte{0})
		}
		_, _ = h.Write([]byte(part))
	}
	return hex.EncodeToString(h.Sum(nil))[:24]
}

// encodeKeysetCursor signs and serializes a stateless keyset continuation
// cursor bound to operation, principal, scope, permission_generation, limit,
// filter digest, keyset tuple, and wall-clock expiration.
func (s *projectSession) encodeKeysetCursor(op, scopeID string, generation int64, limit int, filterDigest string, keys ...string) string {
	return encodeKeysetCursorWith(s.api.keysetCursorSigningKey(), s.api.keysetCursorTTL(), s.principal, op, scopeID, generation, limit, filterDigest, keys...)
}

const keysetSigEncodedLen = 43 // base64.RawURLEncoding length of 32-byte SHA-256 HMAC

// decodeKeysetCursor verifies the HMAC signature, expiration, and exact bindings
// against the current request context, returning nil keys or an INVALID_CURSOR
// problem response on any mismatch or tampering.
func (s *projectSession) decodeKeysetCursor(rawCursor, op, scopeID string, generation int64, limit int, filterDigest string, expectedKeys int) ([]string, *projectResponse) {
	keys, dErr := decodeKeysetCursorWith(s.api.keysetCursorSigningKey(), s.principal, rawCursor, op, scopeID, generation, limit, filterDigest, expectedKeys)
	if dErr != nil {
		return nil, domainErrToProjectResponse(dErr)
	}
	return keys, nil
}
