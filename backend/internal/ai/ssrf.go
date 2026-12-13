package ai

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const (
	defaultDialTimeout = 5 * time.Second
)

var (
	// ErrSSRFBlocked indicates that an outbound URL or resolved destination IP
	// violates DocFabric's SSRF protection policy.
	ErrSSRFBlocked = errors.New("outbound target blocked by SSRF policy")
	// ErrRedirectRejected indicates that an outbound HTTP client rejected a
	// redirect response rather than following it across origins or IP boundaries.
	ErrRedirectRejected = errors.New("outbound HTTP redirect rejected")
)

// NormalizeEndpointURL validates and canonicalizes an HTTP(S) endpoint URL.
// It rejects whitespace, control characters, userinfo, query strings and
// fragments, lowercases scheme and host, and strips any trailing slash.
func NormalizeEndpointURL(raw string) (string, *url.URL, error) {
	if raw == "" || !utf8.ValidString(raw) || len(raw) > 2048 {
		return "", nil, errors.New("endpoint URL length out of range")
	}
	if strings.ContainsAny(raw, "?#") {
		return "", nil, errors.New("endpoint URL cannot include query or fragment")
	}
	for _, r := range raw {
		if r <= 0x20 || r == 0x7f {
			return "", nil, errors.New("endpoint URL contains whitespace or control character")
		}
	}
	parsed, err := url.Parse(raw)
	if err != nil {
		return "", nil, err
	}
	scheme := strings.ToLower(parsed.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", nil, errors.New("endpoint URL scheme must be http or https")
	}
	if parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		return "", nil, errors.New("endpoint URL cannot include userinfo, query or fragment")
	}
	hostname := parsed.Hostname()
	if hostname == "" {
		return "", nil, errors.New("endpoint URL host is required")
	}
	if portStr := parsed.Port(); portStr != "" {
		port, err := strconv.Atoi(portStr)
		if err != nil || port < 1 || port > 65535 {
			return "", nil, errors.New("endpoint URL port out of range")
		}
	}
	parsed.Scheme = scheme
	parsed.Host = strings.ToLower(parsed.Host)
	normalized := strings.TrimRight(parsed.String(), "/")
	if len(normalized) > 2048 {
		return "", nil, errors.New("normalized endpoint URL exceeds 2048 bytes")
	}
	reParsed, err := url.Parse(normalized)
	if err != nil {
		return "", nil, err
	}
	return normalized, reParsed, nil
}

// IsForbiddenMetadataHost reports whether hostname targets link-local or cloud
// instance metadata services, which remain blocked regardless of private/loopback
// overrides.
func IsForbiddenMetadataHost(hostname string) bool {
	h := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(hostname), "."))
	return h == "" ||
		h == "metadata" ||
		h == "metadata.google.internal" ||
		strings.HasSuffix(h, ".metadata.google.internal") ||
		h == "169.254.169.254" ||
		h == "fd00:ec2::254"
}

// IsLoopbackHostname reports whether hostname names localhost or a *.localhost domain.
func IsLoopbackHostname(hostname string) bool {
	h := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(hostname), "."))
	return h == "localhost" || strings.HasSuffix(h, ".localhost")
}

// ValidateResolvedIP enforces destination IP restrictions to prevent SSRF to
// link-local/IMDS, multicast, unspecified, and (unless explicitly allowed)
// loopback or private address space.
func ValidateResolvedIP(addr netip.Addr, allowLoopback, allowPrivate bool) error {
	ip := addr.Unmap()
	if !ip.IsValid() || ip.IsUnspecified() || ip.IsMulticast() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsInterfaceLocalMulticast() {
		return ErrSSRFBlocked
	}
	// AWS/ECS IPv6 IMDS lives at fd00:ec2::254 even when ULA/private space is allowed.
	if ip == netip.MustParseAddr("fd00:ec2::254") {
		return ErrSSRFBlocked
	}
	if ip.IsLoopback() {
		if !allowLoopback {
			return ErrSSRFBlocked
		}
		return nil
	}
	if !allowPrivate {
		if ip.IsPrivate() {
			return ErrSSRFBlocked
		}
		if ip.Is4() {
			v4 := ip.As4()
			// Carrier-grade NAT 100.64.0.0/10, "this network" 0.0.0.0/8,
			// IETF/protocol assignment, documentation, benchmarking and
			// reserved/broadcast space are all non-public destinations.
			if v4[0] == 100 && v4[1] >= 64 && v4[1] <= 127 {
				return ErrSSRFBlocked
			}
			if v4[0] == 0 || v4[0] >= 240 {
				return ErrSSRFBlocked
			}
			if v4[0] == 192 && v4[1] == 0 && (v4[2] == 0 || v4[2] == 2) {
				return ErrSSRFBlocked
			}
			if v4[0] == 198 && (v4[1] == 18 || v4[1] == 19 || (v4[1] == 51 && v4[2] == 100)) {
				return ErrSSRFBlocked
			}
			if v4[0] == 203 && v4[1] == 0 && v4[2] == 113 {
				return ErrSSRFBlocked
			}
		}
	}
	return nil
}

// ResolveHostIPs resolves a host (IP literal or DNS name) to the addresses a
// dial would use, without applying the SSRF policy. Every returned address must
// be checked with ValidateResolvedIP before use.
func ResolveHostIPs(ctx context.Context, host string) ([]netip.Addr, error) {
	if ip, err := netip.ParseAddr(host); err == nil {
		return []netip.Addr{ip.Unmap()}, nil
	}
	resolved, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	if err != nil {
		return nil, err
	}
	addrs := make([]netip.Addr, 0, len(resolved))
	for _, ip := range resolved {
		addrs = append(addrs, ip.Unmap())
	}
	return addrs, nil
}

// DialContextSSRF returns a dial function that enforces the outbound SSRF
// policy at connection time: split the host/port, reject metadata and (unless
// allowed) loopback hostnames, resolve DNS, validate every resolved address,
// then dial a pinned IP so a second resolution cannot rebind the target. HTTP
// clients and protocol adapters (SMTP) share this implementation instead of
// forking the dial-time policy.
func DialContextSSRF(allowLoopback, allowPrivate bool, dialTimeout time.Duration) func(ctx context.Context, network, address string) (net.Conn, error) {
	if dialTimeout <= 0 {
		dialTimeout = defaultDialTimeout
	}
	dialer := &net.Dialer{Timeout: dialTimeout}
	return func(ctx context.Context, network, address string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(address)
		if err != nil {
			return nil, ErrSSRFBlocked
		}
		if IsForbiddenMetadataHost(host) {
			return nil, ErrSSRFBlocked
		}
		if IsLoopbackHostname(host) && !allowLoopback {
			return nil, ErrSSRFBlocked
		}
		targets, err := ResolveHostIPs(ctx, host)
		if err != nil {
			return nil, err
		}
		if len(targets) == 0 {
			return nil, ErrSSRFBlocked
		}
		for _, ip := range targets {
			if err := ValidateResolvedIP(ip, allowLoopback, allowPrivate); err != nil {
				return nil, ErrSSRFBlocked
			}
		}
		var lastErr error
		for _, ip := range targets {
			conn, err := dialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
			if err == nil {
				return conn, nil
			}
			lastErr = err
		}
		return nil, lastErr
	}
}

// ValidateEndpointURLSSRF validates a configured URL at write time or pre-dial
// against forbidden hosts, loopback policy, and literal private IP addresses.
// DNS names are checked again at dial time by NewSSRFSafeHTTPClient.
func ValidateEndpointURLSSRF(rawURL string, allowLoopback, allowPrivate bool) (*url.URL, error) {
	_, parsed, err := NormalizeEndpointURL(rawURL)
	if err != nil {
		return nil, err
	}
	hostname := parsed.Hostname()
	if IsForbiddenMetadataHost(hostname) {
		return nil, ErrSSRFBlocked
	}
	if IsLoopbackHostname(hostname) && !allowLoopback {
		return nil, ErrSSRFBlocked
	}
	if addr, err := netip.ParseAddr(hostname); err == nil {
		if err := ValidateResolvedIP(addr, allowLoopback, allowPrivate); err != nil {
			return nil, err
		}
	}
	return parsed, nil
}

// ValidateWebhookTargetURL validates an outbound webhook or IM bot endpoint at
// write time and again before dialing. Unlike NormalizeEndpointURL it keeps the
// query string, because IM bot URLs carry their credential there. DNS names are
// resolved and re-validated at dial time by NewSSRFSafeHTTPClient, so no lookup
// happens in a request transaction.
func ValidateWebhookTargetURL(rawURL string, allowLoopback bool) (*url.URL, error) {
	if rawURL == "" || len(rawURL) > 2048 {
		return nil, errors.New("target URL length out of range")
	}
	for _, r := range rawURL {
		if r <= 0x20 || r == 0x7f {
			return nil, errors.New("target URL contains whitespace or control character")
		}
	}
	parsed, err := url.Parse(rawURL)
	if err != nil {
		return nil, err
	}
	scheme := strings.ToLower(parsed.Scheme)
	if scheme != "http" && scheme != "https" {
		return nil, errors.New("target URL scheme must be http or https")
	}
	if parsed.Host == "" {
		return nil, errors.New("target URL host is required")
	}
	if parsed.User != nil {
		return nil, errors.New("target URL cannot include userinfo")
	}
	if parsed.Fragment != "" {
		return nil, errors.New("target URL cannot include a fragment")
	}
	host := parsed.Hostname()
	if IsForbiddenMetadataHost(host) {
		return nil, ErrSSRFBlocked
	}
	if IsLoopbackHostname(host) && !allowLoopback {
		return nil, ErrSSRFBlocked
	}
	if ip, ipErr := netip.ParseAddr(host); ipErr == nil {
		if err := ValidateResolvedIP(ip, allowLoopback, false); err != nil {
			return nil, err
		}
	}
	return parsed, nil
}

// NewSSRFSafeHTTPClient builds an HTTP client that resolves DNS right before
// dialing, validates every resolved IP against the SSRF policy, dials the
// pinned IP directly (mitigating DNS rebinding), and refuses all HTTP redirects.
// When clientTimeout is <= 0, no whole-request Client.Timeout is applied so
// callers (such as SSE streams) control lifetime via context.Context while
// dialTimeout still bounds TCP connection establishment.
func NewSSRFSafeHTTPClient(allowLoopback, allowPrivate bool, clientTimeout time.Duration) *http.Client {
	key := fmt.Sprintf("%t/%t/%s", allowLoopback, allowPrivate, clientTimeout)
	if cached, ok := ssrfClientCache.Load(key); ok {
		return cached.(*http.Client)
	}
	dialTimeout := defaultDialTimeout
	if clientTimeout > 0 && clientTimeout < dialTimeout {
		dialTimeout = clientTimeout
	}
	// A pooled, fully timed transport is reused across calls instead of
	// building (and leaking idle connections from) a fresh Transport per
	// request.
	transport := &http.Transport{
		// Never obey HTTP_PROXY / HTTPS_PROXY: an ambient proxy would redirect
		// dialing away from DialContextSSRF or let the proxy reach internal IPs.
		Proxy:                 nil,
		DialContext:           DialContextSSRF(allowLoopback, allowPrivate, dialTimeout),
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          64,
		MaxIdleConnsPerHost:   16,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   10 * time.Second,
		ExpectContinueTimeout: 1 * time.Second,
	}
	client := &http.Client{
		Timeout:   clientTimeout,
		Transport: transport,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return ErrRedirectRejected
		},
	}
	actual, _ := ssrfClientCache.LoadOrStore(key, client)
	return actual.(*http.Client)
}

// ssrfClientCache holds one client per SSRF policy/timeout combination. The
// transports are long-lived so their idle pools survive across requests.
var ssrfClientCache sync.Map
