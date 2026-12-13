package ai

import (
	"container/list"
	"sync"
	"time"
)

const (
	defaultWindowDuration = time.Minute
	maxBucketEntries      = 8192
	tailEvictProbeLimit   = 8
	activeEvictScanLimit  = 64
)

// RateLimitDecision describes the outcome of a sliding-window admission check.
type RateLimitDecision struct {
	Allowed    bool
	Limit      int
	Remaining  int
	RetryAfter time.Duration
	ResetAt    time.Time
}

type bucketEntry struct {
	key          string
	scope        string
	timestamps   []time.Time
	lastSeen     time.Time
	limitedUntil time.Time
}

// SlidingWindowLimiter enforces per-key requests-per-minute (RPM) quotas using
// a bounded-capacity LRU map with O(1) amortized eviction. Safe for concurrent use.
type SlidingWindowLimiter struct {
	mu          sync.Mutex
	window      time.Duration
	maxEntries  int
	now         func() time.Time
	buckets     map[string]*list.Element
	scopeCounts map[string]int
	lru         *list.List
}

// NewSlidingWindowLimiter creates a 1-minute sliding window limiter with bounded capacity.
func NewSlidingWindowLimiter() *SlidingWindowLimiter {
	return &SlidingWindowLimiter{
		window:      defaultWindowDuration,
		maxEntries:  maxBucketEntries,
		now:         func() time.Time { return time.Now().UTC() },
		buckets:     make(map[string]*list.Element),
		scopeCounts: make(map[string]int),
		lru:         list.New(),
	}
}

// WithClock overrides the clock for deterministic unit tests.
func (l *SlidingWindowLimiter) WithClock(now func() time.Time) *SlidingWindowLimiter {
	l.mu.Lock()
	defer l.mu.Unlock()
	if now != nil {
		l.now = now
	}
	return l
}

// WithMaxEntries overrides the hard capacity cap (defaults to 8192).
func (l *SlidingWindowLimiter) WithMaxEntries(maxEntries int) *SlidingWindowLimiter {
	l.mu.Lock()
	defer l.mu.Unlock()
	if maxEntries < 1 {
		maxEntries = 1
	}
	l.maxEntries = maxEntries
	for len(l.buckets) > l.maxEntries {
		l.evictBackLocked()
	}
	return l
}

// Len returns the current number of tracked buckets.
func (l *SlidingWindowLimiter) Len() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.buckets)
}

// Allow checks and consumes 1 token from key's sliding window under limitRPM.
// If limitRPM <= 0, the limiter treats it as 1 to fail closed.
func (l *SlidingWindowLimiter) Allow(key string, limitRPM int) RateLimitDecision {
	if limitRPM <= 0 {
		limitRPM = 1
	}
	l.mu.Lock()
	defer l.mu.Unlock()

	if l.maxEntries < 1 {
		l.maxEntries = maxBucketEntries
	}
	if l.buckets == nil {
		l.buckets = make(map[string]*list.Element)
	}
	if l.scopeCounts == nil {
		l.scopeCounts = make(map[string]int)
	}
	if l.lru == nil {
		l.lru = list.New()
	}

	now := l.now().UTC()
	cutoff := now.Add(-l.window)

	l.evictExpiredTailLocked(cutoff)

	var elem *list.Element
	var entry *bucketEntry
	if existing, ok := l.buckets[key]; ok {
		elem = existing
		entry = elem.Value.(*bucketEntry)
		l.lru.MoveToFront(elem)
	} else {
		scope := limiterScopeKey(key)
		for len(l.buckets) >= l.maxEntries {
			victim, shed := l.pickEvictionCandidateLocked(scope, now, cutoff)
			if shed {
				return RateLimitDecision{
					Allowed:    false,
					Limit:      limitRPM,
					Remaining:  0,
					RetryAfter: time.Second,
					ResetAt:    now.Add(l.window),
				}
			}
			if victim == nil {
				l.evictBackLocked()
			} else {
				l.removeElementLocked(victim)
			}
		}
		entry = &bucketEntry{key: key, scope: scope}
		elem = l.lru.PushFront(entry)
		l.buckets[key] = elem
		l.scopeCounts[scope]++
	}
	entry.lastSeen = now

	pruned := entry.timestamps[:0]
	for _, ts := range entry.timestamps {
		if ts.After(cutoff) {
			pruned = append(pruned, ts)
		}
	}

	if len(pruned) >= limitRPM {
		entry.timestamps = pruned
		oldest := pruned[0]
		resetAt := oldest.Add(l.window)
		entry.limitedUntil = resetAt
		retryAfter := resetAt.Sub(now)
		if retryAfter < time.Second {
			retryAfter = time.Second
		}
		return RateLimitDecision{
			Allowed:    false,
			Limit:      limitRPM,
			Remaining:  0,
			RetryAfter: retryAfter,
			ResetAt:    resetAt,
		}
	}

	pruned = append(pruned, now)
	entry.timestamps = pruned
	resetAt := pruned[0].Add(l.window)
	if len(pruned) >= limitRPM {
		entry.limitedUntil = resetAt
	} else {
		entry.limitedUntil = time.Time{}
	}
	return RateLimitDecision{
		Allowed:   true,
		Limit:     limitRPM,
		Remaining: limitRPM - len(pruned),
		ResetAt:   resetAt,
	}
}

func (l *SlidingWindowLimiter) evictExpiredTailLocked(cutoff time.Time) {
	for i := 0; i < tailEvictProbeLimit; i++ {
		back := l.lru.Back()
		if back == nil {
			return
		}
		entry := back.Value.(*bucketEntry)
		if entry.lastSeen.After(cutoff) {
			return
		}
		l.removeElementLocked(back)
	}
}

func (l *SlidingWindowLimiter) evictBackLocked() {
	back := l.lru.Back()
	if back == nil {
		return
	}
	l.removeElementLocked(back)
}

func (l *SlidingWindowLimiter) removeElementLocked(elem *list.Element) {
	if elem == nil {
		return
	}
	entry := elem.Value.(*bucketEntry)
	l.lru.Remove(elem)
	delete(l.buckets, entry.key)
	if entry.scope != "" {
		if n := l.scopeCounts[entry.scope] - 1; n > 0 {
			l.scopeCounts[entry.scope] = n
		} else {
			delete(l.scopeCounts, entry.scope)
		}
	}
}

// pickEvictionCandidateLocked protects unexpired active/rate-limited buckets
// and isolates scopes against single-scope flood eviction bypass.
func (l *SlidingWindowLimiter) pickEvictionCandidateLocked(incomingScope string, now, cutoff time.Time) (*list.Element, bool) {
	fairShare := max(1, l.maxEntries/4)
	var noisyOtherUnsat *list.Element
	var sameUnsat *list.Element
	var otherUnsat *list.Element
	var noisyOtherFallback *list.Element

	scanned := 0
	for elem := l.lru.Back(); elem != nil && scanned < activeEvictScanLimit; elem = elem.Prev() {
		scanned++
		entry := elem.Value.(*bucketEntry)
		if !entry.lastSeen.After(cutoff) {
			return elem, false
		}
		isLimited := entry.limitedUntil.After(now)
		isOtherScope := entry.scope != incomingScope
		scopeCount := l.scopeCounts[entry.scope]
		if !isLimited {
			if isOtherScope && scopeCount > fairShare && noisyOtherUnsat == nil {
				noisyOtherUnsat = elem
			} else if !isOtherScope && sameUnsat == nil {
				sameUnsat = elem
			} else if otherUnsat == nil {
				otherUnsat = elem
			}
		} else if isOtherScope && scopeCount > fairShare && noisyOtherFallback == nil {
			noisyOtherFallback = elem
		}
	}
	// If the caller's own noisy scope filled the table past fairShare with
	// saturated buckets, fail closed on new unseen keys rather than evicting
	// active victim buckets.
	if l.maxEntries >= 32 && l.scopeCounts[incomingScope] >= fairShare && sameUnsat == nil && noisyOtherUnsat == nil {
		return nil, true
	}
	switch {
	case noisyOtherUnsat != nil:
		return noisyOtherUnsat, false
	case l.scopeCounts[incomingScope] > fairShare && sameUnsat != nil:
		return sameUnsat, false
	case sameUnsat != nil:
		return sameUnsat, false
	case otherUnsat != nil:
		return otherUnsat, false
	case noisyOtherFallback != nil:
		return noisyOtherFallback, false
	default:
		if l.maxEntries >= 32 && l.scopeCounts[incomingScope] >= max(16, fairShare/2) {
			return nil, true
		}
		return l.lru.Back(), false
	}
}

func limiterScopeKey(key string) string {
	first := -1
	for i := 0; i < len(key); i++ {
		if key[i] == ':' {
			if first < 0 {
				first = i
				continue
			}
			return key[:i]
		}
	}
	if first >= 0 {
		return key[:first]
	}
	return "default"
}
