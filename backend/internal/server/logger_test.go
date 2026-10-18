package server

import (
	"context"
	"log/slog"
	"testing"
)

func TestNewLoggerHonorsConfiguredLevel(t *testing.T) {
	debug := NewLogger("debug")
	if !debug.Enabled(context.Background(), slog.LevelDebug) {
		t.Error("debug logger does not accept debug records")
	}
	errorOnly := NewLogger("error")
	if errorOnly.Enabled(context.Background(), slog.LevelInfo) {
		t.Error("error logger accepts info records")
	}
	if !errorOnly.Enabled(context.Background(), slog.LevelError) {
		t.Error("error logger rejects error records")
	}
}
