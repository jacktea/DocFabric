package server

import (
	"context"
	"encoding/json"
	"net/http"
	"time"
)

// Pinger reports connectivity of one dependency. *pgxpool.Pool satisfies it
// for the database and *storage.Client for the object store.
type Pinger interface {
	Ping(ctx context.Context) error
}

// readyProbeTimeout bounds each readiness probe independently of request
// cancellation.
const readyProbeTimeout = 2 * time.Second

type healthResponse struct {
	Status   string `json:"status"`
	Database string `json:"database,omitempty"`
	Storage  string `json:"storage,omitempty"`
	Error    string `json:"error,omitempty"`
}

// handleHealthz answers liveness: the process is serving. It never touches
// the database so a database outage does not kill a live server.
func handleHealthz(w http.ResponseWriter, _ *http.Request) {
	writeHealth(w, http.StatusOK, healthResponse{Status: "ok"})
}

// readyHandler answers readiness: the process is serving, its database
// connection works and, when an object store is configured, the Asset bucket
// is reachable. This is an operational endpoint outside the Core OpenAPI
// contract, not a business API.
func readyHandler(db Pinger, storage ...Pinger) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), readyProbeTimeout)
		defer cancel()
		body := healthResponse{Status: "ready", Database: "up"}
		if len(storage) > 0 {
			body.Storage = "up"
		}
		if err := db.Ping(ctx); err != nil {
			body.Status, body.Database, body.Error = "unavailable", "down", err.Error()
			if len(storage) > 0 {
				body.Storage = "unknown"
			}
			writeHealth(w, http.StatusServiceUnavailable, body)
			return
		}
		for _, store := range storage {
			if err := store.Ping(ctx); err != nil {
				body.Status, body.Storage, body.Error = "unavailable", "down", err.Error()
				writeHealth(w, http.StatusServiceUnavailable, body)
				return
			}
		}
		writeHealth(w, http.StatusOK, body)
	})
}

func writeHealth(w http.ResponseWriter, code int, body healthResponse) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(body)
}
