package core

import (
	"crypto/rand"
	"encoding/base32"
	"encoding/base64"
	"encoding/binary"
	"io"
	"sync"
	"time"
)

const crockfordAlphabet = "0123456789abcdefghjkmnpqrstvwxyz"

var crockfordBase32 = base32.NewEncoding(crockfordAlphabet).WithPadding(base32.NoPadding)
var entityIDs entityIDGenerator

func randomSecretToken() string { return randomSecretTokenFrom(rand.Reader) }

// Preserve the existing 32-byte base64url token format and alphanumeric lead.
func randomSecretTokenFrom(r io.Reader) string {
	for {
		var b [32]byte
		if _, err := io.ReadFull(r, b[:]); err != nil {
			panic(err)
		}
		token := base64.RawURLEncoding.EncodeToString(b[:])
		if idPattern.MatchString(token) {
			return token
		}
	}
}

type entityIDGenerator struct {
	mu     sync.Mutex
	millis int64
	suffix uint32
}

func newEntityID(prefix string) string {
	return entityIDs.next(prefix, time.Now().UnixMilli())
}

func (g *entityIDGenerator) next(prefix string, now int64) string {
	g.mu.Lock()
	// Seed the 32-bit suffix for each new millisecond. Within the same
	// millisecond (or during clock rollback), advance the previous suffix.
	// If it wraps, advance logical time before reseeding.
	if now > g.millis || g.suffix == ^uint32(0) {
		g.millis = max(now, g.millis+1)
		var seed [4]byte
		rand.Read(seed[:])
		g.suffix = binary.BigEndian.Uint32(seed[:])
	} else {
		g.suffix++
	}
	millis, suffix := uint64(g.millis), g.suffix
	g.mu.Unlock()

	var payload [10]byte
	binary.BigEndian.PutUint32(payload[:4], uint32(millis>>16))
	binary.BigEndian.PutUint16(payload[4:6], uint16(millis))
	binary.BigEndian.PutUint32(payload[6:], suffix)
	return prefix + "_" + crockfordBase32.EncodeToString(payload[:])
}

func newTraceID() string { return "t_" + shortToken(16) }

func shortToken(length int) string {
	b := make([]byte, length)
	rand.Read(b)
	for i, value := range b {
		b[i] = crockfordAlphabet[value&31]
	}
	return string(b)
}
