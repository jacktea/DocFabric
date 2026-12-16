package core

import (
	"encoding/json"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func TestWebhookSecretPrefixMasksShortSecrets(t *testing.T) {
	for _, c := range []struct{ secret, want string }{
		{"", "******"},
		{"short-secret", "******"},
		{"0123456789abcde", "******"},
		{"0123456789abcdef", "012345"},
		{"project-signing-secret-0001", "projec"},
		// The threshold counts runes, not bytes.
		{strings.Repeat("密", 15), "******"},
		{strings.Repeat("密", 16), strings.Repeat("密", 6)},
	} {
		if got := webhookSecretPrefix(c.secret); got != c.want {
			t.Fatalf("webhookSecretPrefix(%q) = %q, want %q", c.secret, got, c.want)
		}
	}
}

func TestWebhookNameTrimsAndRejectsBlankOrOversized(t *testing.T) {
	for _, c := range []struct{ raw, want string }{
		{`"  Release notifications  "`, "Release notifications"},
		{`"R"`, "R"},
		{`"` + strings.Repeat("名", 120) + `"`, strings.Repeat("名", 120)},
	} {
		got, reject := webhookName(json.RawMessage(c.raw))
		if reject != nil || got != c.want {
			t.Fatalf("webhookName(%s) = %q, %v, want %q", c.raw, got, reject, c.want)
		}
	}
	for _, raw := range []string{`""`, `"   "`, `null`, `123`, `"a\u0000b"`, `"` + strings.Repeat("名", 121) + `"`, ``} {
		if got, reject := webhookName(json.RawMessage(raw)); reject == nil {
			t.Fatalf("webhookName(%s) = %q, want a rejection", raw, got)
		}
	}
}

func TestWebhookSecretTextIsWriteOnlyAndBounded(t *testing.T) {
	member := func(raw string) bodyValue { return bodyValue{present: true, raw: json.RawMessage(raw)} }
	if value, ok, reject := webhookSecretText(member(`"s3cr3t"`), "/secret"); reject != nil || !ok || value != "s3cr3t" {
		t.Fatalf("webhookSecretText(%q) = %q, %v, %v", "s3cr3t", value, ok, reject)
	}
	// Null and omission both mean "no secret"; only a present value is stored.
	for _, absent := range []bodyValue{member(`null`), {}} {
		if _, ok, reject := webhookSecretText(absent, "/secret"); reject != nil || ok {
			t.Fatalf("an absent secret: ok = %v, %v", ok, reject)
		}
	}
	for _, raw := range []string{`""`, `123`, `true`, `[]`, `"line\nbreak"`, `"tab\there"`, `"` + strings.Repeat("s", 513) + `"`} {
		if _, _, reject := webhookSecretText(member(raw), "/secret"); reject == nil {
			t.Fatalf("webhookSecretText(%s) accepted, want a rejection", raw)
		}
	}
	// A signing secret is used byte for byte, so surrounding spaces are kept
	// rather than trimmed: trimming would silently change the key.
	if value, ok, reject := webhookSecretText(member(`" padded "`), "/secret"); reject != nil || !ok || value != " padded " {
		t.Fatalf("a padded secret = %q, %v, %v, want stored verbatim", value, ok, reject)
	}
	if value, ok, reject := webhookSecretText(member(`"`+strings.Repeat("s", 512)+`"`), "/secret"); reject != nil || !ok || len(value) != 512 {
		t.Fatalf("a 512-rune secret = %d, %v, %v, want accepted", len(value), ok, reject)
	}
}

func TestWebhookChannelIsTheClosedEnum(t *testing.T) {
	for _, channel := range webhookSubscriptionChannels[:] {
		body := map[string]json.RawMessage{"channel": json.RawMessage(`"` + channel + `"`)}
		if got, reject := webhookChannel(body); reject != nil || got != channel {
			t.Fatalf("webhookChannel(%q) = %q, %v", channel, got, reject)
		}
	}
	for _, raw := range []string{`"email"`, `"Webhook"`, `""`, `null`, `1`} {
		if _, reject := webhookChannel(map[string]json.RawMessage{"channel": json.RawMessage(raw)}); reject == nil {
			t.Fatalf("webhookChannel(%s) accepted, want a rejection", raw)
		}
	}
	if _, reject := webhookChannel(map[string]json.RawMessage{}); reject == nil {
		t.Fatal("a missing channel was accepted")
	}
}

func TestParseWebhookRecipientsAcceptsDistinctBareAddresses(t *testing.T) {
	member := func(raw string) bodyValue { return bodyValue{present: true, raw: json.RawMessage(raw)} }
	got, reject := parseWebhookRecipients(member(`["ops@example.test","qa@example.test"]`))
	if reject != nil || len(got) != 2 || got[0] != "ops@example.test" {
		t.Fatalf("parseWebhookRecipients = %q, %v", got, reject)
	}
	twenty := make([]string, 0, 21)
	for i := 0; i < 20; i++ {
		twenty = append(twenty, "user"+strconv.Itoa(i)+"@example.test")
	}
	if _, reject := parseWebhookRecipients(member(`["` + strings.Join(twenty, `","`) + `"]`)); reject != nil {
		t.Fatalf("twenty recipients rejected: %v", reject)
	}
	for _, c := range []struct{ label, raw string }{
		{"empty", `[]`},
		{"null", `null`},
		{"not an array", `"ops@example.test"`},
		{"twenty one", `["` + strings.Join(append(twenty, "extra@example.test"), `","`) + `"]`},
		{"duplicated", `["ops@example.test","ops@example.test"]`},
		{"display name", `["Operations <ops@example.test>"]`},
		{"without domain", `["ops"]`},
		{"comment", `["ops(comment)@example.test"]`},
		{"two addresses", `["a@example.test,b@example.test"]`},
		{"below the contract minimum length", `["ab"]`},
	} {
		if got, reject := parseWebhookRecipients(member(c.raw)); reject == nil {
			t.Fatalf("%s: parseWebhookRecipients(%s) = %q, want a rejection", c.label, c.raw, got)
		}
	}
	if _, reject := parseWebhookRecipients(bodyValue{}); reject == nil {
		t.Fatal("an omitted recipient list was accepted")
	}
}

func TestParseWebhookEventFiltersAcceptsOnlyTheClosedShape(t *testing.T) {
	filters, ok := parseWebhookEventFilters(json.RawMessage(`{"business":["document.expired","revision.submitted"],"raw":true}`))
	if !ok || !filters.Raw || len(filters.Business) != 2 || filters.Business[0] != "document.expired" {
		t.Fatalf("parseWebhookEventFilters = %+v, %v", filters, ok)
	}
	// A raw mirror may subscribe to no business event at all.
	if filters, ok := parseWebhookEventFilters(json.RawMessage(`{"business":[],"raw":true}`)); !ok || filters.Business == nil || len(filters.Business) != 0 || !filters.Raw {
		t.Fatalf("an empty business list = %+v, %v", filters, ok)
	}
	for _, raw := range []string{
		`{}`, ``, `null`, `[]`,
		`{"business":["revision.submitted"]}`,
		`{"business":["revision.submitted"],"raw":false,"extra":1}`,
		`{"raw":false}`,
		`{"business":null,"raw":false}`,
		`{"business":"revision.submitted","raw":false}`,
		`{"business":["unknown.kind"],"raw":false}`,
		`{"business":["subscription.test"],"raw":false}`,
		`{"business":["revision.submitted","revision.submitted"],"raw":false}`,
		`{"business":[],"raw":null}`,
		`{"business":[],"raw":"false"}`,
	} {
		if got, ok := parseWebhookEventFilters(json.RawMessage(raw)); ok {
			t.Fatalf("parseWebhookEventFilters(%s) = %+v, want a rejection", raw, got)
		}
	}
}

func TestDecodeStoredWebhookEventFiltersRejectsUnknownOrTrailingData(t *testing.T) {
	filters, err := decodeStoredWebhookEventFilters([]byte(`{"business":["site.activated"],"raw":false}`))
	if err != nil || filters.Raw || len(filters.Business) != 1 {
		t.Fatalf("decodeStoredWebhookEventFilters = %+v, %v", filters, err)
	}
	for _, stored := range []string{
		`{"business":["site.activated"]}`,
		`{"business":["site.activated"],"raw":false,"extra":1}`,
		`{"business":["site.activated"],"raw":false}{}`,
		`not json`,
	} {
		if _, err := decodeStoredWebhookEventFilters([]byte(stored)); err == nil {
			t.Fatalf("decodeStoredWebhookEventFilters(%s) accepted corrupted storage", stored)
		}
	}
}

func TestDefaultWebhookEventFiltersIsAFreshCopy(t *testing.T) {
	first := defaultWebhookEventFilters()
	first.Business[0] = "changed"
	first.Raw = true
	second := defaultWebhookEventFilters()
	if second.Raw || second.Business[0] != "revision.submitted" || len(second.Business) != 8 {
		t.Fatalf("defaultWebhookEventFilters shares state: %+v", second)
	}
	// The synthetic test kind is not a business event source and can never be
	// a filter value.
	for _, kind := range second.Business {
		if kind == notificationTestEventKind {
			t.Fatal("subscription.test must not be a filterable business kind")
		}
	}
}

func TestBodyValueClassifiesMissingNullAndTyped(t *testing.T) {
	body := map[string]json.RawMessage{"text": json.RawMessage(`"a"`), "flag": json.RawMessage(`true`), "nil": json.RawMessage(`null`)}
	if value, ok := bodyMember(body, "missing").text(); ok || value != "" {
		t.Fatalf("a missing member reads as text %q", value)
	}
	if value, ok := bodyMember(body, "nil").text(); ok || value != "" {
		t.Fatalf("a null member reads as text %q", value)
	}
	if value, ok := bodyMember(body, "text").flag(); ok || value {
		t.Fatalf("a string member reads as a flag %v", value)
	}
	if value, ok := bodyMember(body, "flag").flag(); !ok || !value {
		t.Fatalf("a true member = %v, %v", value, ok)
	}
	if !bodyMember(body, "nil").isNull() || !bodyMember(body, "nil").present {
		t.Fatal("a null member must be present and null")
	}
	if bodyMember(body, "missing").present {
		t.Fatal("a missing member must not be present")
	}
}

func TestAllowBodyKeysRejectsEveryUnknownMember(t *testing.T) {
	if reject := allowBodyKeys(map[string]json.RawMessage{"name": nil, "enabled": nil}, "name", "enabled"); reject != nil {
		t.Fatalf("known members rejected: %v", reject)
	}
	if reject := allowBodyKeys(map[string]json.RawMessage{}, "name"); reject != nil {
		t.Fatalf("no member rejected: %v", reject)
	}
	reject := allowBodyKeys(map[string]json.RawMessage{"name": nil, "channel": nil}, "name", "enabled")
	if reject == nil || reject.body.(map[string]any)["errors"].([]map[string]string)[0]["pointer"] != "" {
		t.Fatalf("an unknown member must be rejected without naming it: %v", reject)
	}
}

func TestNotificationCursorRoundTripAndRejections(t *testing.T) {
	cursor := webhookDeliveryCursor{ID: "whd_1", Scope: "project:wh_proj1", Principal: "wh_admin", Limit: 25, Filter: "abc"}
	token := encodeNotificationCursor(cursor)
	var decoded webhookDeliveryCursor
	if !decodeNotificationCursor(token, &decoded) || decoded != cursor {
		t.Fatalf("cursor round trip = %+v, want %+v", decoded, cursor)
	}
	// A cursor only continues the list, principal, scope, limit and filters
	// that produced it; every bound field is part of the comparison.
	if decoded.Filter != "abc" || decoded.Principal != "wh_admin" || decoded.Limit != 25 {
		t.Fatalf("cursor binding fields lost: %+v", decoded)
	}
	for _, token := range []string{"", "not base64!", "bm90IGpzb24", strings.Repeat("a", notificationCursorMaxBytes+1)} {
		var out webhookDeliveryCursor
		if decodeNotificationCursor(token, &out) {
			t.Fatalf("cursor %q decoded", token)
		}
	}
}

func TestNotificationPageLimitDefaultsAndRejectsOutOfRange(t *testing.T) {
	limit, reject := notificationPageLimit(url.Values{})
	if reject != nil || limit != notificationDefaultPageLimit {
		t.Fatalf("default limit = %d, %v", limit, reject)
	}
	for _, c := range []struct {
		raw  string
		want int
	}{{"1", 1}, {"100", 100}} {
		limit, reject := notificationPageLimit(url.Values{"limit": {c.raw}})
		if reject != nil || limit != c.want {
			t.Fatalf("limit %s = %d, %v, want %d", c.raw, limit, reject, c.want)
		}
	}
	for _, raw := range []string{"0", "101", "-1", "abc", ""} {
		if _, reject := notificationPageLimit(url.Values{"limit": {raw}}); reject == nil || reject.status != 400 {
			t.Fatalf("limit %q = %v, want 400", raw, reject)
		}
	}
}

func notificationRejection(t *testing.T, reject *projectResponse, pointer string) {
	t.Helper()
	if reject == nil || reject.status != 422 {
		t.Fatalf("want 422 %s, got %v", pointer, reject)
	}
	if got := reject.body.(map[string]any)["errors"].([]map[string]string)[0]["pointer"]; got != pointer {
		t.Fatalf("want pointer %q, got %q", pointer, got)
	}
}

// validateWebhookTarget and validateNotificationSmtpHost run inside a request
// transaction, so they share the write-time policy and never touch the
// network; only their pointers differ.
func TestNotificationTargetPolicyRunsWithoutDatabase(t *testing.T) {
	for _, allowLoopback := range []bool{false, true} {
		session := &projectSession{api: &API{webhook: WebhookConfig{AllowLoopback: allowLoopback}}}
		for _, target := range []string{"https://hooks.example.test/docfabric", "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc123"} {
			if reject := session.validateWebhookTarget(target); reject != nil {
				t.Fatalf("allowLoopback=%v: validateWebhookTarget(%q) = %v", allowLoopback, target, reject)
			}
		}
		for _, target := range []string{
			"http://169.254.169.254/latest/meta-data", "http://metadata.google.internal/computeMetadata/v1/",
			"http://10.0.0.1/hook", "http://100.64.0.1/hook", "http://0.0.0.0/hook",
			"https://user:pass@example.test/hook", "https://user@example.test/hook",
			"https://hooks.example.test/docfabric#x", "ftp://example.test/hook", "https:///hook", "short",
		} {
			notificationRejection(t, session.validateWebhookTarget(target), "/targetUrl")
		}
		// Loopback is the only class the deployment override relaxes.
		if reject := session.validateWebhookTarget("http://127.0.0.1:8080/hook"); (reject == nil) != allowLoopback {
			t.Fatalf("allowLoopback=%v: loopback target = %v", allowLoopback, reject)
		}
		for _, host := range []string{"smtp.example.test", "smtp-1.example.test", "mail"} {
			if reject := session.validateNotificationSmtpHost(host); reject != nil {
				t.Fatalf("allowLoopback=%v: host %q = %v", allowLoopback, host, reject)
			}
		}
		for _, host := range []string{
			"169.254.169.254", "fd00:ec2::254", "metadata.google.internal", "10.0.0.1", "192.168.0.1", "0.0.0.0", "fe80::1",
			"-leading.example", "under_score.example", "a..b", "SMTP.EXAMPLE.TEST", "exa mple.test", "",
		} {
			notificationRejection(t, session.validateNotificationSmtpHost(host), "/host")
		}
		if reject := session.validateNotificationSmtpHost("[::1]"); (reject == nil) != allowLoopback {
			t.Fatalf("allowLoopback=%v: [::1] = %v", allowLoopback, reject)
		}
	}
}

func checkWebhookFilesNoOutboundNetwork(paths []string) error {
	const guidance = "Core webhook request path must never perform outbound network I/O; enqueue via outbox_events for backend/internal/worker delivery."
	forbiddenImports := map[string]bool{
		"net":        true,
		"net/smtp":   true,
		"crypto/tls": true,
	}
	forbiddenHTTPIdents := map[string]bool{
		"Client":                true,
		"DefaultClient":         true,
		"Transport":             true,
		"DefaultTransport":      true,
		"Get":                   true,
		"Post":                  true,
		"PostForm":              true,
		"Head":                  true,
		"NewRequest":            true,
		"NewRequestWithContext": true,
	}

	fset := token.NewFileSet()
	for _, path := range paths {
		file, err := parser.ParseFile(fset, path, nil, 0)
		if err != nil {
			return fmt.Errorf("parse %s: %w", path, err)
		}
		httpAliases := map[string]bool{}
		for _, imp := range file.Imports {
			importPath := strings.Trim(imp.Path.Value, `"`)
			if forbiddenImports[importPath] {
				return fmt.Errorf("%s imports forbidden package %q; %s", path, importPath, guidance)
			}
			if importPath == "net/http" {
				alias := "http"
				if imp.Name != nil && imp.Name.Name != "" && imp.Name.Name != "_" {
					alias = imp.Name.Name
				}
				if alias == "." {
					return fmt.Errorf("%s dot-imports net/http; %s", path, guidance)
				}
				httpAliases[alias] = true
			}
		}
		var astErr error
		ast.Inspect(file, func(n ast.Node) bool {
			if astErr != nil {
				return false
			}
			sel, ok := n.(*ast.SelectorExpr)
			if !ok {
				return true
			}
			ident, ok := sel.X.(*ast.Ident)
			if !ok || !httpAliases[ident.Name] {
				return true
			}
			if forbiddenHTTPIdents[sel.Sel.Name] {
				astErr = fmt.Errorf("%s uses outbound net/http.%s; %s", path, sel.Sel.Name, guidance)
				return false
			}
			return true
		})
		if astErr != nil {
			return astErr
		}
	}
	return nil
}

func TestCoreWebhookHandlersNeverInvokeOutboundNetwork(t *testing.T) {
	allWebhookFiles, err := filepath.Glob("webhook_*.go")
	if err != nil {
		t.Fatal(err)
	}
	var prodFiles []string
	for _, path := range allWebhookFiles {
		if !strings.HasSuffix(path, "_test.go") {
			prodFiles = append(prodFiles, path)
		}
	}
	if len(prodFiles) == 0 {
		t.Fatal("expected webhook_*.go production files in core package")
	}
	if err := checkWebhookFilesNoOutboundNetwork(prodFiles); err != nil {
		t.Fatalf("unexpected outbound network usage in core webhook files: %v", err)
	}

	tmpDir := t.TempDir()
	badHTTPFile := filepath.Join(tmpDir, "bad_http.go")
	if err := os.WriteFile(badHTTPFile, []byte("package core\nimport \"net/http\"\nfunc bad() { _, _ = http.Get(\"https://example.test\") }\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := checkWebhookFilesNoOutboundNetwork([]string{badHTTPFile}); err == nil || !strings.Contains(err.Error(), "outbox_events") {
		t.Fatalf("expected error mentioning outbox_events for http.Get, got: %v", err)
	}

	badSMTPFile := filepath.Join(tmpDir, "bad_smtp.go")
	if err := os.WriteFile(badSMTPFile, []byte("package core\nimport _ \"net/smtp\"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := checkWebhookFilesNoOutboundNetwork([]string{badSMTPFile}); err == nil || !strings.Contains(err.Error(), "outbox_events") {
		t.Fatalf("expected error mentioning outbox_events for net/smtp, got: %v", err)
	}
}
