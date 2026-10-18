package server

import (
	"log/slog"
	"os"
)

// NewLogger returns the process logger: JSON on stdout so startup, request
// lifecycle and shutdown events are greppable and machine-readable.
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
