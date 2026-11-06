package core

// P4-T006 search metric recording (ADR-031). The recorders sit after the
// response total is fixed on the honest 200 paths only. A metric write is
// best-effort: it is bounded, it logs no query text, and it can never turn a
// successful search into a 5xx or fabricate a result.
import (
	"context"
	"log/slog"
	"strings"
	"time"

	"github.com/jacktea/DocFabric/backend/internal/search"
)

// searchMetricWriteTimeout bounds one detail insert so a slow database cannot
// hold a search response indefinitely.
const searchMetricWriteTimeout = 5 * time.Second

// optionalMetricFilter maps an absent query parameter to the metric's empty
// sentinel. All filter enums are string-backed generated types.
func optionalMetricFilter[T ~string](value *T) string {
	if value == nil {
		return ""
	}
	return string(*value)
}

func (a *API) recordSearchMetric(ctx context.Context, metric search.SearchMetric) {
	if a.metrics == nil || strings.TrimSpace(metric.QueryText) == "" {
		return
	}
	writeCtx, cancel := context.WithTimeout(ctx, searchMetricWriteTimeout)
	defer cancel()
	if err := a.metrics.InsertSearchMetric(writeCtx, metric); err != nil {
		// No query text in the log: the term is user input, and the metric is
		// not an authorization or content record (ADR-031 §6).
		slog.Default().Warn("search metric not recorded; search response unaffected",
			"surface", metric.Surface, "error", err.Error())
	}
}
