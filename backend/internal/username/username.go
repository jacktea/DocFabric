// Package username implements the account username shape shared by the Core
// service and the trusted identity-bootstrap command. A username is a short,
// lowercase, globally unique login identifier. It is deliberately separate
// from the generated users.id and from the optional email.
package username

import (
	"regexp"
	"strconv"
	"strings"
)

const (
	Min = 3
	Max = 32
)

var pattern = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{1,30}[a-z0-9]$`)

// Normalize lowercases and trims a username before comparison or storage.
func Normalize(value string) string {
	return strings.ToLower(strings.TrimSpace(value))
}

// Valid reports whether value satisfies the stored username shape. Callers
// must normalize first; the database CHECK applies the same rule.
func Valid(value string) bool {
	return len(value) >= Min && len(value) <= Max && pattern.MatchString(value)
}

// DeriveFromEmail returns a valid base username derived from the email local
// part. Callers resolve global uniqueness with Candidate.
func DeriveFromEmail(email string) string {
	local := email
	if at := strings.LastIndex(local, "@"); at >= 0 {
		local = local[:at]
	}
	local = strings.ToLower(local)
	var builder strings.Builder
	lastSeparator := false
	for _, char := range local {
		switch {
		case char >= 'a' && char <= 'z', char >= '0' && char <= '9',
			char == '.', char == '_':
			builder.WriteRune(char)
			lastSeparator = false
		case char == '-':
			builder.WriteRune(char)
			lastSeparator = false
		default:
			if !lastSeparator && builder.Len() > 0 {
				builder.WriteByte('-')
				lastSeparator = true
			}
		}
	}
	base := strings.Trim(builder.String(), ".-_")
	if len(base) < Min {
		return "user"
	}
	if len(base) > Max {
		base = strings.TrimRight(base[:Max], ".-_")
	}
	if len(base) < Min {
		return "user"
	}
	return base
}

// Candidate returns the nth collision-free variant of base: base for n <= 1
// and base-2, base-3, … afterwards.
func Candidate(base string, n int) string {
	if n <= 1 {
		return base
	}
	suffix := "-" + strconv.Itoa(n)
	keep := Max - len(suffix)
	if keep > len(base) {
		keep = len(base)
	}
	trimmed := strings.TrimRight(base[:keep], ".-_")
	if len(trimmed) < Min {
		trimmed = "user"
	}
	return trimmed + suffix
}
