package publicationcontract

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/kdoc"
)

func TestCrossSiteContractMatrix(t *testing.T) {
	path := os.Getenv("DOCFABRIC_CROSS_SITE_CONTRACT_MATRIX")
	if path == "" {
		t.Skip("additional shared cases are exercised by scripts/cross-site-publication.test.mjs")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var matrix struct {
		Cases []struct {
			Name      string
			Candidate []byte
			Reader    []byte
			Resources map[string][]byte
			Expected  string
		}
		Bodies []struct {
			Name     string
			Body     any
			Expected []kdoc.Issue
		}
		Handoffs []struct {
			Name     string
			Record   object
			Now      int64
			Expected bool
		}
	}
	if err = json.Unmarshal(data, &matrix); err != nil {
		t.Fatal(err)
	}
	if len(matrix.Cases) == 0 || len(matrix.Bodies) == 0 || len(matrix.Handoffs) == 0 {
		t.Fatal("missing contract fixtures")
	}
	for _, example := range matrix.Cases {
		t.Run(example.Name, func(t *testing.T) {
			result := ""
			if err := ValidateCandidate(example.Candidate, example.Reader, example.Resources); err != nil {
				result = err.Error()
			}
			if result != example.Expected {
				t.Fatalf("expected %q, got %q", example.Expected, result)
			}
		})
	}
	for _, example := range matrix.Bodies {
		t.Run(example.Name, func(t *testing.T) {
			verdict, issues := ReadKDoc(example.Body)
			if verdict != kdoc.VerdictInvalid || !reflect.DeepEqual(issues, example.Expected) {
				t.Fatalf("expected %v, got %s %v", example.Expected, verdict, issues)
			}
		})
	}
	for _, example := range matrix.Handoffs {
		t.Run(example.Name, func(t *testing.T) {
			if result := ValidHandoffRecord(example.Record, example.Now); result != example.Expected {
				t.Fatalf("expected %v, got %v", example.Expected, result)
			}
		})
	}
}

func TestCrossSiteStoredVersions(t *testing.T) {
	root := filepath.Join("..", "..", "..", "packages", "publication-schema")
	read := func(parts ...string) []byte {
		t.Helper()
		data, err := os.ReadFile(filepath.Join(append([]string{root}, parts...)...))
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	manifestV1, links, err := ReadPublication(read("examples", "valid.json"))
	if err != nil || manifestV1["version"] != float64(1) || len(links) != 0 {
		t.Fatalf("V1 publication: %v", err)
	}
	legacyFAQ, err := readFAQ(read("examples", "faq-payload.json"))
	if err != nil || legacyFAQ.version != 1 || len(legacyFAQ.links) != 0 {
		t.Fatalf("V1 FAQ: %v", err)
	}
	for name, version := range map[string]string{"reader.json": publicationV1, "faq.json": faqV1} {
		stored, err := decode(read("fixtures", "cross-site-v2", name))
		if err != nil || valid(version, stored) {
			t.Fatalf("legacy reader accepted %s", name)
		}
	}
	candidate, err := decode(read("fixtures", "cross-site-v2", "candidate.json"))
	if err != nil {
		t.Fatal(err)
	}
	body := candidate["sources"].([]any)[0].(object)["body"]
	if result, _ := kdoc.NewFormal().Validate(body); result != kdoc.VerdictInvalid {
		t.Fatal("legacy KDoc accepted V2")
	}
	if result, _ := ReadKDoc(body); result != kdoc.VerdictValid {
		t.Fatal("strict V2 read rejected fixture")
	}
}
