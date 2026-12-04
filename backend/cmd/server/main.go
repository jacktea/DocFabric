// Command server runs the DocFabric Core HTTP server skeleton (P0-T014):
// configuration, logging, health endpoints, database connectivity and
// graceful shutdown. Core business operations report 501 until Phase 1.
//
// Exit codes: 0 after a clean shutdown; 1 for a configuration, database or
// listen failure (diagnosed on stderr/stdout); 130/143 on a forced second
// shutdown signal.
package main

import (
	"context"
	"fmt"
	"os"

	"github.com/jacktea/DocFabric/backend/internal/server"
)

func main() {
	// Container and sourceless ops helper commands (P3-T029 + sourceless ops).
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "gen-secret":
			os.Exit(server.GenSecretCommand())
		case "healthcheck":
			os.Exit(server.HealthcheckCommand(os.Args[2:]))
		case "migrate":
			os.Exit(server.MigrateCommand(os.Args[2:]))
		case "bootstrap-admin":
			os.Exit(server.BootstrapAdminCommand(os.Args[2:]))
		}
	}
	cfg, err := server.LoadConfig(os.LookupEnv)
	if err != nil {
		fmt.Fprintf(os.Stderr, "server configuration error: %v\n", err)
		os.Exit(1)
	}
	logger := server.NewLogger(cfg.LogLevel)
	if err := server.Run(context.Background(), cfg, logger); err != nil {
		logger.Error("server exited with error", "error", err)
		os.Exit(1)
	}
	os.Exit(0)
}
