package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

type publicationSnapshot struct {
	PublicationID string         `json:"publicationId"`
	SnapshotNo    *int           `json:"snapshotNo"`
	CreatedAt     string         `json:"createdAt"`
	Summary       map[string]any `json:"summary"`
}

type publicationList struct {
	Items      []publicationSnapshot `json:"items"`
	NextCursor *string               `json:"nextCursor"`
	Total      *int                  `json:"total"`
}

const (
	cliListPageSize = 100
	// cliMaxUnboundedPages is only a runaway guard for servers that omit
	// `total`; it is far above the previous silent 100-page ceiling and fails
	// loudly instead of returning a truncated answer.
	cliMaxUnboundedPages = 10_000
)

// walkListPages follows every continuation of a keyset-paginated list. The
// previous 100-page loop silently truncated `site build --publication latest`
// and could misread an API definition as absent. A repeated cursor, a page
// count inconsistent with the server-reported total, or an unbounded server is
// reported as an error; a complete traversal is never cut short.
func walkListPages[T any](
	ctx context.Context,
	client *Client,
	basePath string,
	fetch func(body []byte) (items []T, next *string, total *int, err error),
	visit func(items []T) (stop bool, err error),
) error {
	path := basePath
	seen := map[string]struct{}{}
	pages := 0
	totalPages := -1
	for {
		_, body, err := client.DoJSON(ctx, http.MethodGet, path, nil, nil)
		if err != nil {
			return err
		}
		items, next, total, err := fetch(body)
		if err != nil {
			return err
		}
		if total != nil {
			totalPages = (*total + cliListPageSize - 1) / cliListPageSize
		}
		stop, err := visit(items)
		if err != nil {
			return err
		}
		if stop {
			return nil
		}
		if next == nil || strings.TrimSpace(*next) == "" {
			return nil
		}
		cursor := strings.TrimSpace(*next)
		if _, duplicate := seen[cursor]; duplicate {
			return fmt.Errorf("list pagination repeated cursor %q", cursor)
		}
		seen[cursor] = struct{}{}
		pages++
		// Live writes can move `total` between pages, so allow one page of slack
		// before declaring the server's own count inconsistent with its cursors.
		if totalPages >= 0 && pages > totalPages+1 {
			return fmt.Errorf("list pagination returned more pages than its total %d implies", totalPages*cliListPageSize)
		}
		if totalPages < 0 && pages >= cliMaxUnboundedPages {
			return fmt.Errorf("list pagination exceeded %d pages without a server total", cliMaxUnboundedPages)
		}
		path = basePath + "&cursor=" + url.QueryEscape(cursor)
	}
}

type buildArtifact struct {
	Sha256    string `json:"sha256"`
	ByteSize  int64  `json:"byteSize"`
	MediaType string `json:"mediaType"`
}

type publicationBuild struct {
	BuildID       string         `json:"buildId"`
	PublicationID string         `json:"publicationId"`
	SiteID        string         `json:"siteId"`
	ProjectID     string         `json:"projectId"`
	BuildNo       *int           `json:"buildNo"`
	State         string         `json:"state"`
	Warnings      []string       `json:"warnings"`
	Error         *string        `json:"error"`
	Artifact      *buildArtifact `json:"artifact"`
	History       []struct {
		State string `json:"state"`
		At    string `json:"at"`
	} `json:"history"`
	CreatedAt string `json:"createdAt"`
	UpdatedAt string `json:"updatedAt"`
}

func (a *App) runSiteBuild(args []string) int {
	flags := flag.NewFlagSet("site build", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	site := flags.String("site", "", "Site ID")
	publication := flags.String("publication", "", "Publication ID or 'latest'")
	retryOf := flags.String("retry-of", "", "optional build ID to retry")
	noWait := flags.Bool("no-wait", false, "return after creating the build")
	timeout := flags.Duration("timeout", 10*time.Minute, "total build wait timeout")
	interval := flags.Duration("interval", 2*time.Second, "build poll interval")
	idempotencyKey := flags.String("idempotency-key", "", "fixed Idempotency-Key")

	positionals, err := parseInterspersed(flags, args)
	if err != nil {
		if errors.Is(err, flag.ErrHelp) {
			fmt.Fprint(a.Stdout, siteBuildUsage)
			return exitOK
		}
		return a.reportError(usageErrorf("%s", err))
	}
	if len(positionals) != 0 {
		return a.reportError(usageErrorf("unexpected arguments: %s", strings.Join(positionals, " ")))
	}

	siteID := firstNonEmpty(*site, a.Config.SiteID)
	if siteID == "" {
		return a.reportError(usageErrorf("--site is required"))
	}
	publicationValue := firstNonEmpty(*publication, a.Config.PublicationID)
	if publicationValue == "" {
		return a.reportError(usageErrorf("--publication is required (or 'latest', or config publicationId)"))
	}
	if err := a.requireToken(); err != nil {
		return a.reportError(err)
	}
	client, err := a.requireClient()
	if err != nil {
		return a.reportError(err)
	}

	ctx := context.Background()
	publicationID := publicationValue
	if publicationValue == "latest" {
		resolved, err := resolveLatestPublication(ctx, client, siteID)
		if err != nil {
			return a.reportError(err)
		}
		publicationID = resolved
	}

	key := firstNonEmpty(*idempotencyKey, newUUID())
	build, err := createPublicationBuild(ctx, client, siteID, publicationID, *retryOf, key)
	if err != nil {
		return a.reportError(err)
	}
	if *noWait {
		return a.reportSiteBuild(build, true)
	}
	final, err := waitPublicationBuild(ctx, client, siteID, build.BuildID, *timeout, *interval)
	if err != nil {
		return a.reportError(err)
	}
	if final.State == "failed" {
		message := "build failed"
		if final.Error != nil && *final.Error != "" {
			message = *final.Error
		}
		return a.reportError(exitWith(exitRuntime, fmt.Errorf("publication build %s failed: %s", final.BuildID, message)))
	}
	return a.reportSiteBuild(final, false)
}

func (a *App) reportSiteBuild(build publicationBuild, noWait bool) int {
	if a.Out.JSON {
		_ = a.Out.JSONResult(map[string]any{
			"ok":                true,
			"command":           "site.build",
			"siteId":            build.SiteID,
			"publicationId":     build.PublicationID,
			"buildId":           build.BuildID,
			"buildNo":           build.BuildNo,
			"state":             build.State,
			"warnings":          build.Warnings,
			"error":             build.Error,
			"artifact":          build.Artifact,
			"noWait":            noWait,
			"activationChanged": false,
		})
		return exitOK
	}
	a.Out.Info("site build: created build %s (publication %s)", build.BuildID, build.PublicationID)
	a.Out.Info("  state: %s", build.State)
	if noWait {
		a.Out.Info("  note:  build created; not waiting (activation remains a separate action)")
		return exitOK
	}
	a.Out.Info("site build: %s %s", build.State, build.BuildID)
	if build.BuildNo != nil {
		a.Out.Info("  buildNo: %d", *build.BuildNo)
	}
	for _, warning := range build.Warnings {
		a.Out.Info("  warning: %s", warning)
	}
	if build.Artifact != nil {
		a.Out.Info("  artifact: %s (%d bytes, sha256=%s)", build.Artifact.MediaType, build.Artifact.ByteSize, build.Artifact.Sha256)
	}
	a.Out.Info("  note: candidate build only; activation remains a separate manual action")
	return exitOK
}

func resolveLatestPublication(ctx context.Context, client *Client, siteID string) (string, error) {
	basePath := fmt.Sprintf("/sites/%s/publications?limit=%d", url.PathEscape(siteID), cliListPageSize)
	var best *publicationSnapshot
	bestNo := -1
	err := walkListPages(ctx, client, basePath, func(body []byte) ([]publicationSnapshot, *string, *int, error) {
		var list publicationList
		if err := json.Unmarshal(body, &list); err != nil {
			return nil, nil, nil, fmt.Errorf("decode publication list: %w", err)
		}
		return list.Items, list.NextCursor, list.Total, nil
	}, func(items []publicationSnapshot) (bool, error) {
		for index := range items {
			item := &items[index]
			number := 0
			if item.SnapshotNo != nil {
				number = *item.SnapshotNo
			}
			if best == nil || number > bestNo {
				best = item
				bestNo = number
			}
		}
		return false, nil
	})
	if err != nil {
		return "", err
	}
	if best == nil {
		return "", usageErrorf("site %s has no Publication; create one before running site build", siteID)
	}
	return best.PublicationID, nil
}

func createPublicationBuild(ctx context.Context, client *Client, siteID, publicationID, retryOf, key string) (publicationBuild, error) {
	var retry any
	if strings.TrimSpace(retryOf) != "" {
		retry = retryOf
	}
	body := map[string]any{"retryOf": retry}
	path := fmt.Sprintf("/sites/%s/publications/%s/builds", url.PathEscape(siteID), url.PathEscape(publicationID))
	var build publicationBuild
	if _, response, err := client.DoJSON(ctx, http.MethodPost, path, body, map[string]string{"Idempotency-Key": key}); err != nil {
		return publicationBuild{}, err
	} else if err := json.Unmarshal(response, &build); err != nil {
		return publicationBuild{}, fmt.Errorf("decode publication build: %w", err)
	}
	return build, nil
}

func waitPublicationBuild(ctx context.Context, client *Client, siteID, buildID string, timeout, interval time.Duration) (publicationBuild, error) {
	if interval <= 0 {
		interval = time.Second
	}
	waitCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	path := fmt.Sprintf("/sites/%s/builds/%s", url.PathEscape(siteID), url.PathEscape(buildID))
	for {
		_, response, err := client.DoJSON(waitCtx, http.MethodGet, path, nil, nil)
		if err != nil {
			var apiErr *APIError
			retryable := false
			if errors.As(err, &apiErr) {
				retryable = apiErr.Status == http.StatusTooManyRequests || apiErr.Status >= 500
			} else if !errors.Is(err, context.DeadlineExceeded) {
				retryable = true
			}
			if !retryable {
				if errors.Is(err, context.DeadlineExceeded) {
					return publicationBuild{}, exitWith(exitTimeout, fmt.Errorf("timed out waiting for publication build %s", buildID))
				}
				return publicationBuild{}, err
			}
		} else {
			var build publicationBuild
			if err := json.Unmarshal(response, &build); err != nil {
				return publicationBuild{}, fmt.Errorf("decode publication build: %w", err)
			}
			switch build.State {
			case "succeeded", "failed":
				return build, nil
			}
		}
		select {
		case <-waitCtx.Done():
			return publicationBuild{}, exitWith(exitTimeout, fmt.Errorf("timed out waiting for publication build %s", buildID))
		case <-time.After(interval):
		}
	}
}

const siteBuildUsage = `usage: docfabric site build [flags]

flags:
  --site <id>                Site ID (or config siteId)
  --publication <id|latest>  Publication ID, or latest by snapshotNo (or config publicationId)
  --retry-of <buildId>       retry a previous build
  --no-wait                  return after creating the build
  --timeout <duration>       build wait timeout (default 10m)
  --interval <duration>      build poll interval (default 2s)
  --idempotency-key <key>    fixed Idempotency-Key
  --help                     print this help
`
