package observability

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"strings"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promhttp"
)

const (
	prometheusContentType = "text/plain; version=0.0.4; charset=utf-8"
)

// Handler serves GET/HEAD /metrics on the independent internal listener only.
// All other paths answer 404 and all other methods answer 405. Optional Bearer
// authentication compares SHA-256 digests with subtle.ConstantTimeCompare so
// token length and content never leak through timing.
func Handler(cfg Config, gatherer prometheus.Gatherer) http.Handler {
	if gatherer == nil {
		gatherer = prometheus.DefaultGatherer
	}
	metrics := promhttp.HandlerFor(gatherer, promhttp.HandlerOpts{
		ErrorHandling:      promhttp.HTTPErrorOnError,
		DisableCompression: true,
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if r.URL.Path != "/metrics" {
			http.NotFound(w, r)
			return
		}
		method := r.Method
		if method != http.MethodGet && method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		if cfg.Token != "" && !authorizeBearer(r.Header.Get("Authorization"), cfg.Token) {
			w.Header().Set("WWW-Authenticate", "Bearer")
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", prometheusContentType)
		if method == http.MethodHead {
			metrics.ServeHTTP(&headResponseWriter{ResponseWriter: w}, r)
			return
		}
		metrics.ServeHTTP(w, r)
	})
}

func authorizeBearer(header, token string) bool {
	scheme, supplied, ok := strings.Cut(strings.TrimSpace(header), " ")
	supplied = strings.TrimSpace(supplied)
	expectedSum := sha256.Sum256([]byte(token))
	suppliedSum := sha256.Sum256([]byte(supplied))
	match := subtle.ConstantTimeCompare(expectedSum[:], suppliedSum[:]) == 1
	return ok && strings.EqualFold(scheme, "Bearer") && supplied != "" && match
}

type headResponseWriter struct {
	http.ResponseWriter
	wroteHeader bool
}

func (h *headResponseWriter) WriteHeader(status int) {
	if h.wroteHeader {
		return
	}
	h.wroteHeader = true
	h.ResponseWriter.WriteHeader(status)
}

func (h *headResponseWriter) Write(p []byte) (int, error) {
	if !h.wroteHeader {
		h.WriteHeader(http.StatusOK)
	}
	return len(p), nil
}

// MetricsServer is an already-bound independent metrics listener. It never
// shares a mux or port with the application's public/administrative server.
type MetricsServer struct {
	httpSrv  *http.Server
	listener net.Listener
}

// StartMetricsServer binds cfg.Addr and serves the metrics handler. A disabled
// config returns (nil, nil). A listen failure is returned to the caller so a
// misconfigured deployment fails startup loudly instead of silently losing
// observability.
func StartMetricsServer(cfg Config, gatherer prometheus.Gatherer, logger *slog.Logger) (*MetricsServer, error) {
	if !cfg.Enabled() {
		return nil, nil
	}
	listener, err := net.Listen("tcp", cfg.Addr)
	if err != nil {
		return nil, err
	}
	srv := &http.Server{
		Handler:           Handler(cfg, gatherer),
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
	server := &MetricsServer{httpSrv: srv, listener: listener}
	go func() {
		err := srv.Serve(listener)
		if err != nil && !errors.Is(err, http.ErrServerClosed) && logger != nil {
			logger.Error("metrics server stopped unexpectedly", "error", err.Error())
		}
	}()
	if logger != nil {
		logger.Info("metrics server listening", "addr", listener.Addr().String())
	}
	return server, nil
}

// Addr returns the bound address (useful when cfg.Addr uses port 0).
func (m *MetricsServer) Addr() string {
	if m == nil || m.listener == nil {
		return ""
	}
	return m.listener.Addr().String()
}

// Shutdown drains and closes the metrics listener.
func (m *MetricsServer) Shutdown(ctx context.Context) error {
	if m == nil || m.httpSrv == nil {
		return nil
	}
	return m.httpSrv.Shutdown(ctx)
}
