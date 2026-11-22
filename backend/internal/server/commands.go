// Container-facing helper commands (P3-T029 / ADR-054).
//
// The published server image is distroless and therefore has no shell, curl
// or wget. Two subcommands keep the image self-sufficient without adding any
// management surface to the HTTP API:
//
//	docfabric-server gen-secret            # print a fresh renderer secret
//	docfabric-server healthcheck [URL]     # compose health probe for /readyz
//
// Neither command reads the server configuration, opens a database
// connection or logs the generated value: gen-secret only writes the secret to
// stdout and healthcheck only writes failures to stderr.
package server

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"
)

// RendererSecretBytes is the entropy behind gen-secret: 32 random bytes become
// 64 hex characters, comfortably inside the 16..256 bound enforced by
// DOCFABRIC_RENDERER_SECRET on both the Core and the renderer.
const RendererSecretBytes = 32

// DefaultHealthcheckURL probes the container's own readiness endpoint. The
// default listen address is 127.0.0.1:8080 outside containers; the compose
// service always passes its explicit URL.
const DefaultHealthcheckURL = "http://127.0.0.1:8080/readyz"

const healthcheckTimeout = 3 * time.Second

// GenerateRendererSecret returns RendererSecretBytes of hex-encoded entropy.
func GenerateRendererSecret() (string, error) {
	buf := make([]byte, RendererSecretBytes)
	if _, err := io.ReadFull(rand.Reader, buf); err != nil {
		return "", fmt.Errorf("read random bytes: %w", err)
	}
	return hex.EncodeToString(buf), nil
}

// GenSecretCommand prints one generated secret to stdout and returns the
// process exit code. The value is never written to logs or disk.
func GenSecretCommand() int {
	secret, err := GenerateRendererSecret()
	if err != nil {
		fmt.Fprintf(os.Stderr, "gen-secret: %v\n", err)
		return 1
	}
	fmt.Println(secret)
	return 0
}

// HealthcheckCommand GETs the readiness probe URL and returns 0 for any 2xx
// response. Readiness semantics stay with /readyz; this command only adapts
// them to an exec probe inside a shell-less image.
func HealthcheckCommand(args []string) int {
	target := DefaultHealthcheckURL
	if len(args) > 0 && strings.TrimSpace(args[0]) != "" {
		target = strings.TrimSpace(args[0])
	}
	client := &http.Client{Timeout: healthcheckTimeout}
	if err := probeReadiness(client, target); err != nil {
		fmt.Fprintf(os.Stderr, "healthcheck: %v\n", err)
		return 1
	}
	return 0
}

// probeReadiness performs the actual GET so the command stays testable
// without swapping os.Stderr.
func probeReadiness(client *http.Client, target string) error {
	response, err := client.Get(target)
	if err != nil {
		return fmt.Errorf("%s: %w", target, err)
	}
	defer response.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 4096))
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return fmt.Errorf("%s returned HTTP %d", target, response.StatusCode)
	}
	return nil
}
