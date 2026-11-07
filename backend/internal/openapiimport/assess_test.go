package openapiimport

import (
	"strings"
	"testing"
)

const valid30 = `openapi: 3.0.3
info:
  title: Pets
  description: Pet API
  version: 1.2.0
servers:
  - url: https://example.com
tags:
  - name: pets
    description: Pets
paths:
  /pets/{petId}:
    parameters:
      - name: petId
        in: path
        required: true
        schema: { type: string }
    get:
      operationId: getPet
      tags: [pets]
      summary: Get pet
      description: Returns one pet
      responses:
        "200":
          description: OK
components:
  schemas:
    Pet: { type: object }
`

func TestAssessValidYAML(t *testing.T) {
	result := Assess(valid30)
	if !result.CanImport || result.Validation.State != "valid" || result.Blocking != 0 {
		t.Fatalf("expected valid importable document, got %+v", result)
	}
	if result.SourceFormat != "yaml" || result.ApiVersion != "1.2.0" || result.OpenapiVersion != "3.0.3" {
		t.Fatalf("unexpected format/version: %+v", result)
	}
	if result.Stats == nil || result.Stats.Operations != 1 || result.Stats.Tags != 1 || result.Stats.Schemas != 1 {
		t.Fatalf("unexpected stats: %+v", result.Stats)
	}
	if result.ByteSize != len(valid30) || len(result.Sha256) != 64 {
		t.Fatalf("unexpected byte size/hash: %d %q", result.ByteSize, result.Sha256)
	}
}

func TestAssessValidJSONWebhooks31(t *testing.T) {
	raw := `{"openapi":"3.1.0","info":{"title":"Hooks","description":"x","version":"2.0.0"},"servers":[{"url":"https://e"}],"webhooks":{"petCreated":{"post":{"operationId":"petCreated","tags":["hooks"],"summary":"x","description":"y","responses":{"200":{"description":"OK"}}}}},"components":{"schemas":{"A":{"type":"object"}}}}`
	result := Assess(raw)
	if !result.CanImport || result.Validation.State != "valid" || result.SourceFormat != "json" {
		t.Fatalf("expected valid JSON 3.1 document, got %+v", result)
	}
	if result.Stats == nil || result.Stats.Operations != 1 || result.Stats.Schemas != 1 {
		t.Fatalf("unexpected stats: %+v", result.Stats)
	}
}

func TestAssessWarningsStayImportable(t *testing.T) {
	raw := `openapi: 3.0.3
info:
  title: Pets
  description: Pet API
  version: 1.0.0
servers:
  - url: https://example.com
paths:
  /pets:
    get:
      responses:
        "200":
          description: OK
`
	result := Assess(raw)
	if !result.CanImport || result.Validation.State != "warning" {
		t.Fatalf("expected warning state, got %+v", result)
	}
	if result.Validation.WarningCount < 3 || result.Validation.ErrorCount != 0 {
		t.Fatalf("expected operationId/tags/summary warnings, got %+v", result.Validation)
	}
}

func TestAssessNonBlockingErrorIsRetained(t *testing.T) {
	raw := `openapi: 3.0.3
info:
  title: Pets
  description: Pet API
  version: 1.0.0
servers:
  - url: https://example.com
paths:
  /pets:
    get:
      operationId: listPets
      tags: [pets]
      summary: List
      description: Lists
`
	result := Assess(raw)
	if !result.CanImport || result.Blocking != 0 || result.Validation.State != "invalid" {
		t.Fatalf("expected importable invalid document, got %+v", result)
	}
	diagnostic := findDiagnostic(result.Validation.Diagnostics, "/paths/~1pets/get/responses")
	if diagnostic == nil || diagnostic.Severity != "error" || diagnostic.Blocking {
		t.Fatalf("expected non-blocking responses diagnostic, got %+v", result.Validation.Diagnostics)
	}
	if diagnostic.Line != 11 {
		t.Fatalf("expected missing responses to locate the operation object, got line %d", diagnostic.Line)
	}
}

func TestAssessUnresolvedReferenceBlocksWithLine(t *testing.T) {
	raw := `openapi: 3.0.3
info:
  title: Pets
  description: Pet API
  version: 1.0.0
servers:
  - url: https://example.com
paths:
  /pets:
    get:
      operationId: listPets
      tags: [pets]
      summary: List
      description: Lists
      responses:
        "200":
          description: OK
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/MissingUser'
`
	result := Assess(raw)
	if result.CanImport || result.Blocking != 1 || result.Validation.State != "invalid" {
		t.Fatalf("expected blocking reference failure, got %+v", result)
	}
	diagnostic := findBlocking(result.Validation.Diagnostics)
	if diagnostic == nil || diagnostic.Line != 21 {
		t.Fatalf("expected blocking diagnostic at line 21, got %+v", diagnostic)
	}
	if !strings.Contains(diagnostic.Message, "MissingUser") {
		t.Fatalf("expected reference target in message, got %q", diagnostic.Message)
	}
}

func TestAssessBlockingDocuments(t *testing.T) {
	cases := map[string]string{
		"swagger2":       "swagger: \"2.0\"\ninfo:\n  title: Old\n  version: 1.0.0\npaths: {}\n",
		"missingVersion": "openapi: 3.0.3\ninfo:\n  title: Pets\npaths: {}\n",
		"missingPaths":   "openapi: 3.0.3\ninfo:\n  title: Pets\n  version: 1.0.0\n",
		"remoteRef":      "openapi: 3.0.3\ninfo:\n  title: Pets\n  version: 1.0.0\npaths:\n  /pets:\n    get:\n      operationId: listPets\n      responses:\n        \"200\":\n          description: OK\n          content:\n            application/json:\n              schema:\n                $ref: 'https://example.com/schema.yaml#/Pet'\n",
		"duplicateKey":   "openapi: 3.0.3\nopenapi: 3.0.3\ninfo:\n  title: Pets\n  version: 1.0.0\npaths: {}\n",
	}
	for name, raw := range cases {
		t.Run(name, func(t *testing.T) {
			result := Assess(raw)
			if result.CanImport || result.Validation.State != "invalid" || result.Blocking == 0 {
				t.Fatalf("expected blocking failure for %s, got %+v", name, result)
			}
		})
	}
}

func TestAssessSyntaxErrorsLocateLine(t *testing.T) {
	yamlResult := Assess("openapi: 3.0.3\ninfo:\n  title: [unclosed\n")
	if yamlResult.CanImport || yamlResult.Validation.Diagnostics[0].Line < 2 {
		t.Fatalf("expected YAML syntax line, got %+v", yamlResult.Validation.Diagnostics)
	}
	jsonResult := Assess("{\n  \"openapi\": \"3.0.3\",\n  \"info\": {\n}")
	if jsonResult.CanImport || jsonResult.Validation.Diagnostics[0].Line < 3 {
		t.Fatalf("expected JSON syntax line, got %+v", jsonResult.Validation.Diagnostics)
	}
}

func TestAssessDuplicateOperationIDsAndPathParameters(t *testing.T) {
	raw := `openapi: 3.0.3
info:
  title: Pets
  description: Pet API
  version: 1.0.0
servers:
  - url: https://example.com
paths:
  /pets/{petId}:
    get:
      operationId: duplicate
      tags: [pets]
      summary: One
      description: One
      responses:
        "200":
          description: OK
  /owners/{ownerId}:
    get:
      operationId: duplicate
      tags: [pets]
      summary: Two
      description: Two
      responses:
        "200":
          description: OK
`
	result := Assess(raw)
	if !result.CanImport || result.Blocking != 0 || result.Validation.State != "invalid" {
		t.Fatalf("expected importable invalid document, got %+v", result)
	}
	if result.Validation.ErrorCount < 3 {
		t.Fatalf("expected duplicate operationId and two path-parameter errors, got %+v", result.Validation)
	}
	for _, path := range []string{"/paths/~1owners~1{ownerId}/get/parameters", "/paths/~1pets~1{petId}/get/parameters"} {
		diagnostic := findDiagnostic(result.Validation.Diagnostics, path)
		if diagnostic == nil || diagnostic.Severity != "error" || diagnostic.Blocking {
			t.Fatalf("expected non-blocking path parameter diagnostic at %s, got %+v", path, result.Validation.Diagnostics)
		}
	}
}

func TestAssessDiagnosticsAreCappedButCounted(t *testing.T) {
	var builder strings.Builder
	builder.WriteString("openapi: 3.0.3\ninfo:\n  title: Pets\n  description: x\n  version: 1.0.0\nservers:\n  - url: https://example.com\npaths:\n")
	for index := 0; index < 220; index++ {
		builder.WriteString("  /pets")
		builder.WriteString(strings.Repeat("x", 1))
		builder.WriteString(itoa(index))
		builder.WriteString(":\n    get:\n      responses:\n        \"200\":\n          description: OK\n")
	}
	result := Assess(builder.String())
	if len(result.Validation.Diagnostics) != MaxDiagnostics {
		t.Fatalf("expected %d diagnostics, got %d", MaxDiagnostics, len(result.Validation.Diagnostics))
	}
	if result.Validation.WarningCount < 660 {
		t.Fatalf("expected all warnings counted, got %+v", result.Validation)
	}
	if result.Validation.ErrorCount != 0 || !result.CanImport {
		t.Fatalf("expected importable warning document, got %+v", result.Validation)
	}
}

func TestAssessEmptyAndOversized(t *testing.T) {
	if result := Assess("   \n"); result.CanImport || result.Blocking == 0 {
		t.Fatalf("expected empty document to block, got %+v", result)
	}
	oversized := "openapi: 3.0.3\n# " + strings.Repeat("x", MaxDocumentBytes)
	if result := Assess(oversized); result.CanImport || !strings.Contains(result.Validation.Diagnostics[0].Message, "exceeds") {
		t.Fatalf("expected size failure, got %+v", result)
	}
}

func findDiagnostic(diagnostics []Diagnostic, path string) *Diagnostic {
	for index := range diagnostics {
		if diagnostics[index].Path == path {
			return &diagnostics[index]
		}
	}
	return nil
}

func findBlocking(diagnostics []Diagnostic) *Diagnostic {
	for index := range diagnostics {
		if diagnostics[index].Blocking {
			return &diagnostics[index]
		}
	}
	return nil
}

func itoa(value int) string {
	digits := "0123456789"
	if value == 0 {
		return "0"
	}
	output := ""
	for value > 0 {
		output = string(digits[value%10]) + output
		value /= 10
	}
	return output
}
