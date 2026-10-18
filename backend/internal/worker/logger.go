package worker

import (
	"log/slog"
	"os"
)

// NewLogger returns the worker process logger: JSON on stdout so claim,
// processing and shutdown events are greppable and machine-readable. It is
// deliberately a copy of the server's logger, not an import: server and
// worker are separate process boundaries (ADR-002) and neither runtime
// should depend on the other's package.
func NewLogger(level string) *slog.Logger {
	var parsed slog.Level
	switch level {
	case "debug":
		parsed = slog.LevelDebug
	case "warn":
		parsed = slog.LevelWarn
	case "error":
		parsed = slog.LevelError
	default:
		parsed = slog.LevelInfo
	}
	return slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: parsed}))
}
