// Package password implements the ADR-043 local-password policy and Argon2id
// storage format shared by the Core HTTP service and trusted operator commands.
package password

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"fmt"
	"strconv"
	"strings"

	"golang.org/x/crypto/argon2"
)

const (
	argonMemory  uint32 = 64 * 1024
	argonTime    uint32 = 3
	argonThreads uint8  = 4
	argonKeyLen         = 32
	argonSaltLen        = 16
	// Min and Max are the wire-visible password length bounds.
	Min = 8
	Max = 256
)

// Validate applies the password policy: 8-256 bytes, no NUL, and not equal
// (case-insensitively) to the account email, display name or username. There
// are deliberately no composition rules; the console only shows a
// non-blocking strength hint.
func Validate(value, email, displayName, username string) bool {
	if len(value) < Min || len(value) > Max {
		return false
	}
	if strings.ContainsRune(value, 0) {
		return false
	}
	if strings.EqualFold(value, email) || strings.EqualFold(value, displayName) {
		return false
	}
	if username != "" && strings.EqualFold(value, username) {
		return false
	}
	return true
}

// Hash returns an Argon2id PHC string. Parameters are stored with the hash.
func Hash(value string) (string, error) {
	salt := make([]byte, argonSaltLen)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	key := argon2.IDKey([]byte(value), salt, argonTime, argonMemory, argonThreads, argonKeyLen)
	return fmt.Sprintf("$argon2id$v=19$m=%d,t=%d,p=%d$%s$%s",
		argonMemory, argonTime, argonThreads,
		base64.RawStdEncoding.EncodeToString(salt),
		base64.RawStdEncoding.EncodeToString(key)), nil
}

// Verify checks one password against a PHC string. Parsing or parameter errors
// are treated as a failed verification; parameters are capped so a tampered
// row cannot become an unbounded request.
func Verify(encoded, value string) bool {
	parts := strings.Split(encoded, "$")
	if len(parts) != 6 || parts[1] != "argon2id" || parts[2] != "v=19" {
		return false
	}
	var memory, iterations uint32
	var threads uint8
	for _, item := range strings.Split(parts[3], ",") {
		key, raw, ok := strings.Cut(item, "=")
		if !ok {
			return false
		}
		parsed, err := strconv.ParseUint(raw, 10, 32)
		if err != nil {
			return false
		}
		switch key {
		case "m":
			memory = uint32(parsed)
		case "t":
			iterations = uint32(parsed)
		case "p":
			threads = uint8(parsed)
		default:
			return false
		}
	}
	if memory < 8*1024 || memory > 256*1024 || iterations < 1 || iterations > 10 || threads < 1 || threads > 16 {
		return false
	}
	salt, err := base64.RawStdEncoding.DecodeString(parts[4])
	if err != nil || len(salt) < 8 || len(salt) > 64 {
		return false
	}
	expected, err := base64.RawStdEncoding.DecodeString(parts[5])
	if err != nil || len(expected) < 16 || len(expected) > 64 {
		return false
	}
	actual := argon2.IDKey([]byte(value), salt, iterations, memory, threads, uint32(len(expected)))
	return subtle.ConstantTimeCompare(actual, expected) == 1
}
