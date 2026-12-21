package core

import (
	"bytes"
	"encoding/csv"
	"strings"
	"testing"
	"time"
)

func TestAuditCSVFormulaInjectionEscaping(t *testing.T) {
	fields := []string{
		"=SUM(A1:A2)",
		"+cmd|' /C calc'!A0",
		"-2+3",
		"@SUM(A1)",
		"\tleading-tab",
		"\rleading-cr",
		"plain text",
		"",
	}
	for _, field := range fields {
		got := csvFormulaSafe(field)
		if field == "plain text" || field == "" {
			if got != field {
				t.Fatalf("csvFormulaSafe(%q) = %q, want unchanged", field, got)
			}
			continue
		}
		if got != "'"+field {
			t.Fatalf("csvFormulaSafe(%q) = %q, want apostrophe prefix", field, got)
		}
	}

	actorDisplay := "=HYPERLINK(\"https://evil.example\")"
	record := auditLogRecord{
		id: "evt_1", scope: "project", organizationID: "org_1",
		projectID: auditStringPtr("prj_1"), actorID: "usr_1", actorDisplay: &actorDisplay,
		operation: "=cmd", targetKind: auditStringPtr("@document"), targetID: auditStringPtr("doc_1"),
		mutationID: "mut_1", occurredAt: time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC),
		change: auditStringPtr("updated"), versions: map[string]any{"metadataVersion": "+v1"}, hasVersions: true,
	}
	data, err := renderAuditLogCSV([]auditLogRecord{record})
	if err != nil {
		t.Fatalf("renderAuditLogCSV: %v", err)
	}
	parsed, err := csv.NewReader(bytes.NewReader(data)).ReadAll()
	if err != nil {
		t.Fatalf("parse CSV: %v", err)
	}
	if len(parsed) != 2 || len(parsed[0]) != 13 || len(parsed[1]) != 13 {
		t.Fatalf("unexpected CSV shape: %q", data)
	}
	if parsed[1][5] != "'"+actorDisplay {
		t.Fatalf("actorDisplayName = %q, want formula-escaped", parsed[1][5])
	}
	if parsed[1][6] != "'=cmd" || parsed[1][7] != "'@document" {
		t.Fatalf("operation/targetKind not formula-escaped: %q %q", parsed[1][6], parsed[1][7])
	}
	if parsed[1][12] != `{"metadataVersion":"+v1"}` {
		t.Fatalf("versions cell = %q, want JSON object", parsed[1][12])
	}
	if strings.Contains(string(data), "HYPERLINK(\"https://evil.example\")") {
		t.Fatalf("unescaped formula appeared in raw CSV: %q", data)
	}
}

func auditStringPtr(value string) *string { return &value }
