package server

import (
	"context"
	"encoding/json"
	"net/http"
	"time"
)

// Pinger reports database connectivity. *pgxpool.Pool satisfies it.
type Pinger interface {
	Ping(ctx context.Context) error
}

// readyProbeTimeout bounds each readiness database probe independently of
// request cancellation.
const readyProbeTimeout = 2 * time.Second

type healthResponse struct {
	Status   string `json:"status"`
	Database string `json:"database,omitempty"`
	Error    string `json:"error,omitempty"`
}

// handleHealthz answers liveness: the process is serving. It never touches
// the database so a database outage does not kill a live server.
func handleHealthz(w http.ResponseWriter, _ *http.Request) {
	writeHealth(w, http.StatusOK, healthResponse{Status: "ok"})
}

// readyHandler answers readiness: the process is serving and its database
// connection works. This is an operational endpoint outside the Core
// OpenAPI contract, not a business API.
func readyHandler(db Pinger) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), readyProbeTimeout)
		defer cancel()
		if err := db.Ping(ctx); err != nil {
			writeHealth(w, http.StatusServiceUnavailable, healthResponse{
				Status:   "unavailable",
				Database: "down",
				Error:    err.Error(),
			})
			return
		}
		writeHealth(w, http.StatusOK, healthResponse{Status: "ready", Database: "up"})
	})
}

func writeHealth(w http.ResponseWriter, code int, body healthResponse) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(body)
}
