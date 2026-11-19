package core

import (
	"encoding/binary"
	"encoding/json"
	"fmt"
	"os"
	"regexp"
	"strings"
	"sync"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/kdoc"
	"gopkg.in/yaml.v3"
)

func TestEntityIDOrder(t *testing.T) {
	const now = int64(1_795_000_000_000)
	g := entityIDGenerator{millis: now, suffix: ^uint32(0) - 2}
	var previous string
	for i, tc := range []struct{ wall, logical int64 }{
		{now, now}, {now - 2, now}, {now, now + 1}, {now + 1, now + 1}, {now + 10, now + 10},
	} {
		id := g.next("d", tc.wall)
		if id <= previous {
			t.Fatalf("ID %d = %q did not sort after %q", i, id, previous)
		}
		payload, err := crockfordBase32.DecodeString(strings.TrimPrefix(id, "d_"))
		if err != nil {
			t.Fatal(err)
		}
		var timestamp [8]byte
		copy(timestamp[2:], payload[:6])
		if millis := binary.BigEndian.Uint64(timestamp[:]); millis != uint64(tc.logical) {
			t.Fatalf("ID %d timestamp = %d, want %d", i, millis, tc.logical)
		}
		previous = id
	}
}

func TestEntityIDsConcurrentInSameMillisecond(t *testing.T) {
	const count = 10_000
	const now = int64(1_795_000_000_000)
	// Freeze time and start from a known suffix so all calls exercise the same
	// timestamp regardless of scheduling or the initial random seed.
	g := entityIDGenerator{millis: now, suffix: 200}
	start := make(chan struct{})
	ids := make([]string, count)
	var wg sync.WaitGroup
	for i := range ids {
		wg.Go(func() {
			<-start
			ids[i] = g.next("d", now)
		})
	}
	close(start)
	wg.Wait()

	seen := make(map[string]struct{}, count)
	for _, id := range ids {
		if _, duplicate := seen[id]; duplicate {
			t.Fatalf("duplicate ID %q", id)
		}
		seen[id] = struct{}{}
	}
	if g.millis != now || g.suffix != 200+count {
		t.Fatalf("generator state after burst: millis=%d suffix=%d", g.millis, g.suffix)
	}
}

func TestEntityIDContracts(t *testing.T) {
	migration, err := os.ReadFile("../../migrations/0001_core.sql")
	if err != nil {
		t.Fatal(err)
	}
	domain := regexp.MustCompile(`CREATE DOMAIN core_id AS text CHECK \(VALUE ~ '([^']+)'\);`).FindSubmatch(migration)
	if domain == nil {
		t.Fatal("missing core_id domain pattern")
	}
	dbPattern := regexp.MustCompile(string(domain[1]))
	api, err := os.ReadFile("../../../api/openapi.yaml")
	if err != nil {
		t.Fatal(err)
	}
	var spec struct {
		Components struct {
			Schemas map[string]struct {
				Pattern   string `yaml:"pattern"`
				MinLength int    `yaml:"minLength"`
				MaxLength int    `yaml:"maxLength"`
			} `yaml:"schemas"`
		} `yaml:"components"`
	}
	if err := yaml.Unmarshal(api, &spec); err != nil {
		t.Fatal(err)
	}
	contract := spec.Components.Schemas["Id"]
	if contract.Pattern == "" || contract.MinLength == 0 || contract.MaxLength == 0 {
		t.Fatal("missing OpenAPI Id constraints")
	}
	apiPattern := regexp.MustCompile(contract.Pattern)
	shape := regexp.MustCompile(`^[a-z]{1,5}_[0-9a-hjkmnp-tv-z]{16}$`)
	assertContract := func(id string) {
		t.Helper()
		if !dbPattern.MatchString(id) || !apiPattern.MatchString(id) || !idPattern.MatchString(id) || len(id) < contract.MinLength || len(id) > contract.MaxLength {
			t.Fatalf("ID %q is incompatible with core_id or OpenAPI Id", id)
		}
	}
	prefixes := strings.Fields("p s c d a af ac sn faq fct api pv site pub bld act rb deact prv sac tm usr idp tok sess ed rt ept")
	for _, prefix := range prefixes {
		id := newEntityID(prefix)
		if !shape.MatchString(id) || !strings.HasPrefix(id, prefix+"_") {
			t.Fatalf("unexpected entity ID %q for prefix %q", id, prefix)
		}
		assertContract(id)
		assertContract(prefix + "_A-b_" + strings.Repeat("X", 39))
	}
	assertContract(newTraceID())
}

func TestKDocIDFormatsInFormalSchemas(t *testing.T) {
	for _, tc := range []struct {
		version   int
		validator *kdoc.Validator
		mark      string
		attrs     string
	}{
		{1, kdoc.NewFormal(), "documentLink", `"occurrenceId":"link_01234567abcd","documentId":"d_0123456789abcdef"`},
		{2, kdoc.NewFormalV2(), "crossSiteDocumentLink", `"occurrenceId":"xlink_01234567abcd","documentId":"d_0123456789abcdef","siteId":"site_0123456789abcdef"`},
	} {
		body := fmt.Sprintf(`{"schema":"kdoc","type":"document","version":%d,"content":[
			{"type":"paragraph","id":"b-f7a763ed-8017-46cf-a6e6-e5598cf3f2aa","content":[{"type":"text","text":"Legacy block"}]},
			{"type":"paragraph","id":"b_01234567abcd","content":[{"type":"text","text":"Link","marks":[{"type":%q,"attrs":{%s}}]}]}
		]}`, tc.version, tc.mark, tc.attrs)
		var document any
		if err := json.Unmarshal([]byte(body), &document); err != nil {
			t.Fatal(err)
		}
		if result, issues := tc.validator.Validate(document); result != kdoc.VerdictValid {
			t.Fatalf("KDoc V%d rejected mixed IDs: %v", tc.version, issues)
		}
	}
}
