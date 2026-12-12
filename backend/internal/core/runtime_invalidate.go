package core

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"strings"
)

type siteInvalidationTarget struct {
	siteID      string
	internalURL string
	reason      string
}

func (s *projectSession) collectSiteInvalidationTargets(siteID, reason string) []siteInvalidationTarget {
	rows, err := s.tx.Query(s.ctx, `
		SELECT DISTINCT COALESCE(NULLIF(r.internal_url, ''), NULLIF(e.renderer_url, ''), '')
		FROM site_entrypoints e
		LEFT JOIN site_runtimes r ON r.id = e.runtime_id AND r.state = 'active'
		WHERE e.site_id = $1 AND e.state = 'active' AND e.verified = true`, siteID)
	if err != nil {
		return nil
	}
	defer rows.Close()
	var targets []siteInvalidationTarget
	for rows.Next() {
		var u string
		if err := rows.Scan(&u); err != nil {
			return targets
		}
		if u != "" {
			targets = append(targets, siteInvalidationTarget{
				siteID:      siteID,
				internalURL: u,
				reason:      reason,
			})
		}
	}
	return targets
}

// scheduleSiteInvalidation collects internal runtime endpoints serving the Site
// inside the active transaction and queues asynchronous cache invalidation
// callbacks to run strictly after the transaction commits.
func (s *projectSession) scheduleSiteInvalidation(siteID, reason string) {
	if s.api == nil || strings.TrimSpace(s.api.renderer.Secret) == "" {
		return
	}
	targets := s.collectSiteInvalidationTargets(siteID, reason)
	s.enqueueInvalidations(targets)
}

func (s *projectSession) scheduleRuntimeInvalidation(runtimeID, reason, previousInternalURL string) {
	if s.api == nil || strings.TrimSpace(s.api.renderer.Secret) == "" {
		return
	}
	rows, err := s.tx.Query(s.ctx, `
		SELECT DISTINCT e.site_id, COALESCE(NULLIF(r.internal_url, ''), NULLIF(e.renderer_url, ''), '')
		FROM site_entrypoints e
		JOIN site_runtimes r ON r.id = e.runtime_id
		WHERE e.runtime_id = $1 AND e.state = 'active' AND e.verified = true`, runtimeID)
	if err != nil {
		return
	}
	defer rows.Close()
	var targets []siteInvalidationTarget
	for rows.Next() {
		var sid, u string
		if err := rows.Scan(&sid, &u); err != nil {
			return
		}
		if u != "" {
			targets = append(targets, siteInvalidationTarget{siteID: sid, internalURL: u, reason: reason})
		}
		if previousInternalURL != "" && previousInternalURL != u {
			targets = append(targets, siteInvalidationTarget{siteID: sid, internalURL: previousInternalURL, reason: reason})
		}
	}
	s.enqueueInvalidations(targets)
}

func (s *projectSession) enqueueInvalidations(targets []siteInvalidationTarget) {
	if len(targets) == 0 {
		return
	}
	if s.invalidated == nil {
		s.invalidated = make(map[string]bool)
	}
	for _, target := range targets {
		key := target.siteID + "|" + target.internalURL + "|" + target.reason
		if s.invalidated[key] {
			continue
		}
		s.invalidated[key] = true
		t := target
		api := s.api
		s.afterCommit = append(s.afterCommit, func() {
			api.dispatchSiteInvalidationAsync(t)
		})
	}
}

// invalidationSlots bounds concurrent best-effort renderer invalidations so a
// burst of commits cannot spawn one unbounded goroutine (and HTTP connection)
// per affected Site.
var invalidationSlots = make(chan struct{}, 8)

func (a *API) dispatchSiteInvalidationAsync(target siteInvalidationTarget) {
	secret := strings.TrimSpace(a.renderer.Secret)
	if secret == "" || strings.TrimSpace(target.internalURL) == "" {
		return
	}
	if _, err := validateRuntimeURLSSRF(target.internalURL, a.renderer.AllowLoopback); err != nil {
		slog.Warn("site invalidation skipped by SSRF guard", "siteId", target.siteID, "reason", target.reason)
		return
	}
	payload, err := json.Marshal(struct {
		SiteID string `json:"siteId"`
		Reason string `json:"reason"`
	}{
		SiteID: target.siteID,
		Reason: target.reason,
	})
	if err != nil {
		return
	}
	select {
	case invalidationSlots <- struct{}{}:
	default:
		slog.Warn("site invalidation skipped: concurrent invalidation limit reached",
			"siteId", target.siteID, "reason", target.reason)
		return
	}
	go func() {
		defer func() { <-invalidationSlots }()
		ctx, cancel := context.WithTimeout(context.Background(), defaultRendererHTTPTimeout)
		defer cancel()
		endpoint := strings.TrimRight(target.internalURL, "/") + "/_internal/invalidate"
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payload))
		if err != nil {
			slog.Warn("site invalidation request build failed", "siteId", target.siteID, "reason", target.reason)
			return
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-DocFabric-Renderer-Token", secret)
		resp, err := a.rendererClient(true).Do(req)
		if err != nil {
			slog.Warn("site invalidation push failed", "siteId", target.siteID, "reason", target.reason)
			return
		}
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
		_ = resp.Body.Close()
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			slog.Warn("site invalidation push returned non-2xx", "siteId", target.siteID, "status", resp.StatusCode, "reason", target.reason)
		}
	}()
}
