package worker

import "testing"

func TestHealthcheckCommandFailsWithoutConfiguration(t *testing.T) {
	empty := func(string) (string, bool) { return "", false }
	if code := HealthcheckCommand(empty); code != 1 {
		t.Fatalf("healthcheck exit code = %d, want 1 without database configuration", code)
	}
}
