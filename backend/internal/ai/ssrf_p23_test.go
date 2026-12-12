package ai

import (
	"net/netip"
	"testing"
	"time"
)

func TestValidateResolvedIPRejectsReservedAndBroadcastIPv4(t *testing.T) {
	for _, raw := range []string{"255.255.255.255", "0.1.2.3", "198.18.0.1", "198.19.255.254", "203.0.113.5", "192.0.2.10", "240.0.0.1"} {
		if err := ValidateResolvedIP(netip.MustParseAddr(raw), false, false); err == nil {
			t.Fatalf("%s must be blocked", raw)
		}
	}
	// Public destinations remain allowed.
	if err := ValidateResolvedIP(netip.MustParseAddr("93.184.216.34"), false, false); err != nil {
		t.Fatalf("public address blocked: %v", err)
	}
}

func TestSSRFSafeClientIsReusedPerPolicy(t *testing.T) {
	first := NewSSRFSafeHTTPClient(false, false, 2*time.Second)
	second := NewSSRFSafeHTTPClient(false, false, 2*time.Second)
	if first != second {
		t.Fatalf("same SSRF policy/timeout must reuse one client")
	}
	loopback := NewSSRFSafeHTTPClient(true, false, 2*time.Second)
	if loopback == first {
		t.Fatalf("different loopback policy must not share a client")
	}
	if first.Transport == loopback.Transport {
		t.Fatalf("different policies must use different pooled transports")
	}
}
