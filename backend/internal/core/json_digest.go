package core

import (
	"encoding/base64"
	"encoding/json"
	"log/slog"
)

// canonicalJSONBytes re-encodes a decoded request body so object keys have the
// deterministic order used for idempotency fingerprints. Both the initial
// marshal and the re-marshal errors are returned; the previous flow silently
// hashed a nil buffer when either step failed.
func canonicalJSONBytes(value any) ([]byte, error) {
	encoded, err := json.Marshal(value)
	if err != nil {
		return nil, err
	}
	var decoded any
	if err := json.Unmarshal(encoded, &decoded); err != nil {
		return nil, err
	}
	return json.Marshal(decoded)
}

// encodeJSONCursor encodes a pagination cursor payload. Cursor structs hold
// only strings and numbers, so an encoding failure is a programming error; it
// is logged and answered with an empty token, which every decoder rejects as
// INVALID_CURSOR instead of signing a broken payload.
func encodeJSONCursor(value any) string {
	encoded, err := json.Marshal(value)
	if err != nil {
		slog.Error("marshal pagination cursor", "error", err)
		return ""
	}
	return base64.RawURLEncoding.EncodeToString(encoded)
}

// etagFromJSON derives the digest part of a strong ETag from a caller-supplied
// stable prefix and the canonical JSON representation. Generated DTOs and the
// plain structs used here contain only JSON-encodable values, so an encoding
// failure is a programming error: it is logged and marked so a broken
// representation can never collide with a healthy tag instead of silently
// hashing an empty body.
func etagFromJSON(prefix string, value any) string {
	encoded, err := json.Marshal(value)
	if err != nil {
		slog.Error("marshal representation for ETag", "error", err)
		return digest(prefix + "!unencodable")
	}
	return digest(prefix + string(encoded))
}
