package ai

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"strings"
)

const secretAAD = "docfabric-oidc-v1"

// NotificationSecretAAD isolates webhook signing secrets and SMTP passwords from
// the OIDC/identity and AI provider key domain even though all of them share the
// deployment key (ADR-071/P3-T064).
const NotificationSecretAAD = "docfabric-notify-v1"

// SealSecret encrypts a plaintext provider API key or identity secret using
// AES-256-GCM with the deployment's 32-byte key.
func SealSecret(key []byte, plain string) (string, error) {
	return SealSecretWithAAD(key, plain, secretAAD)
}

// OpenSecret decrypts an AES-256-GCM envelope produced by SealSecret.
func OpenSecret(key []byte, envelope string) (string, error) {
	return OpenSecretWithAAD(key, envelope, secretAAD)
}

// SealSecretWithAAD seals a plaintext secret under an explicit AAD so distinct
// domains cannot decrypt each other's envelopes.
func SealSecretWithAAD(key []byte, plain, aad string) (string, error) {
	if len(key) != 32 {
		return "", errors.New("identity secret key is not configured")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return "", err
	}
	sealed := gcm.Seal(nil, nonce, []byte(plain), []byte(aad))
	return "v1." + base64.RawURLEncoding.EncodeToString(nonce) + "." +
		base64.RawURLEncoding.EncodeToString(sealed), nil
}

// OpenSecretWithAAD decrypts an envelope sealed under an explicit AAD.
func OpenSecretWithAAD(key []byte, envelope, aad string) (string, error) {
	if len(key) != 32 {
		return "", errors.New("identity secret key is not configured")
	}
	parts := strings.Split(envelope, ".")
	if len(parts) != 3 || parts[0] != "v1" {
		return "", errors.New("unsupported secret envelope")
	}
	nonce, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return "", err
	}
	ciphertext, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil {
		return "", err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	if len(nonce) != gcm.NonceSize() {
		return "", errors.New("invalid secret nonce")
	}
	plain, err := gcm.Open(nil, nonce, ciphertext, []byte(aad))
	if err != nil {
		return "", err
	}
	return string(plain), nil
}

// ParseSecretKey parses a 32-byte encryption key encoded as 64 hex digits or
// base64url/base64.
func ParseSecretKey(raw string) ([]byte, error) {
	if len(raw) == 64 {
		if key, err := hex.DecodeString(raw); err == nil && len(key) == 32 {
			return key, nil
		}
	}
	for _, encoding := range []*base64.Encoding{
		base64.RawURLEncoding, base64.URLEncoding, base64.StdEncoding,
	} {
		if key, err := encoding.DecodeString(raw); err == nil && len(key) == 32 {
			return key, nil
		}
	}
	return nil, fmt.Errorf("want 32 bytes encoded as base64url/base64 or 64 hex characters")
}
