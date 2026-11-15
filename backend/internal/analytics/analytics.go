// Package analytics owns P8-T004 reader access/feedback events and the
// long-term daily aggregates described by ADR-047. It is deliberately separate
// from the search projection: analytics rows are observational telemetry, not
// authorization, editorial or publication state, and a failed write never
// changes a reader response.
package analytics

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"
)

// RetentionDays is the frozen rule-10 raw detail window. Daily aggregates
// survive this window indefinitely.
const RetentionDays = 90

const (
	// DefaultRetentionInterval is how often the Worker runs the aggregate +
	// purge transaction. A startup run happens before the first tick.
	DefaultRetentionInterval = time.Hour
	// VisitorKeyPrefix domain-separates the analytics hash from any other use
	// of sha256 in the system.
	VisitorKeyPrefix = "docfabric.reader.visitor.v1"
	// VisitorKeyLength is the stored hex length (128 bits of the hash).
	VisitorKeyLength = 32
	// MaxRouteLength is the contract bound shared with the reader endpoint.
	MaxRouteLength = 512
)

var (
	idPattern      = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`)
	routePattern   = regexp.MustCompile(`^/([A-Za-z0-9_-]+/)*[A-Za-z0-9_-]*$`)
	sessionPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{16,128}$`)
)

// PageView is one accepted reader page load. The publication is the exact
// serving head observed by Core, never a value supplied by the client.
type PageView struct {
	SiteID             string
	PublicationID      string
	Route              string
	AnonymousSessionID string
}

func validID(value string) bool { return idPattern.MatchString(value) }

// ValidRoute reports whether route is a Publication V1 route shape. The
// reader sends location.pathname, so the empty root "/" is also valid.
func ValidRoute(route string) bool {
	return len(route) <= MaxRouteLength && routePattern.MatchString(route)
}

// ValidAnonymousSession reports whether the reader supplied a bounded,
// URL-safe anonymous session value. The value is only used to derive the
// stored visitor-day key.
func ValidAnonymousSession(session string) bool {
	return sessionPattern.MatchString(session)
}

// Validate enforces the row shape before the database does.
func (p PageView) Validate() error {
	if !validID(p.SiteID) || !validID(p.PublicationID) {
		return errors.New("page view requires valid site and publication ids")
	}
	if !ValidRoute(p.Route) {
		return fmt.Errorf("page view route %q is not a reader route", p.Route)
	}
	if !ValidAnonymousSession(p.AnonymousSessionID) {
		return errors.New("page view requires a valid anonymous session")
	}
	return nil
}

// FeedbackVote is one current reader vote. Helpful=false means "not helpful".
type FeedbackVote struct {
	SiteID             string
	PublicationID      string
	Route              string
	AnonymousSessionID string
	Helpful            bool
}

// Validate enforces the row shape before the database does.
func (v FeedbackVote) Validate() error {
	if !validID(v.SiteID) || !validID(v.PublicationID) {
		return errors.New("feedback vote requires valid site and publication ids")
	}
	if !ValidRoute(v.Route) {
		return fmt.Errorf("feedback vote route %q is not a reader route", v.Route)
	}
	if !ValidAnonymousSession(v.AnonymousSessionID) {
		return errors.New("feedback vote requires a valid anonymous session")
	}
	return nil
}

// VisitorDayKey derives the only visitor value Core persists. The Site and
// UTC date are inside the hash, so the key cannot be correlated across Sites
// or days and the raw session cannot be recovered. The hash input is not
// attacker-controlled beyond the bounded session value.
func VisitorDayKey(siteID string, day time.Time, session string) string {
	sum := sha256.Sum256([]byte(strings.Join([]string{
		VisitorKeyPrefix,
		siteID,
		day.UTC().Format(time.DateOnly),
		session,
	}, "\x00")))
	return hex.EncodeToString(sum[:VisitorKeyLength/2])
}

// Tally is the deduplicated helpful/not-helpful vote pair for one route.
type Tally struct {
	Helpful int64
	Total   int64
}

// Rate applies the frozen rule-10 helpful ratio. ok=false means the ratio is
// not computed: no votes, or an impossible pair. It is never rendered as 0%.
func (t Tally) Rate() (float64, bool) {
	if t.Total <= 0 || t.Helpful < 0 || t.Helpful > t.Total {
		return 0, false
	}
	return float64(t.Helpful) / float64(t.Total), true
}
