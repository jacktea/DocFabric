package openapiimport

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

const contractDocument = `{
  "openapi": "3.1.0",
  "info": {"title": "Contracts", "version": "1.0.0"},
  "servers": [{"url": "https://api.example.invalid", "description": "Prod"}],
  "tags": [
    {"name": "users", "description": "User endpoints"},
    {"name": "ops"}
  ],
  "security": [{"OAuth2": ["users.read"]}],
  "paths": {
    "/users": {
      "parameters": [
        {"name": "limit", "in": "query", "schema": {"type": "integer"}}
      ],
      "get": {
        "operationId": "listUsers",
        "tags": ["users", "users"],
        "summary": "List users",
        "parameters": [
          {"name": "limit", "in": "query", "required": false, "schema": {"type": "integer"}},
          {"name": "X-Request-Id", "in": "header", "schema": {"type": "string"}}
        ],
        "responses": {
          "200": {
            "description": "OK",
            "content": {"application/json": {"schema": {"type": "array", "items": {"$ref": "#/components/schemas/User"}}}}
          },
          "204": {"description": "No content"}
        }
      },
      "post": {
        "operationId": "createUser",
        "tags": ["users"],
        "security": [{"OAuth2": ["users.write"]}, {"BearerJWT": []}],
        "requestBody": {
          "required": true,
          "content": {"application/json": {"schema": {"$ref": "#/components/schemas/CreateUser"}}}
        },
        "responses": {"201": {"description": "Created"}}
      }
    },
    "/internal": {
      "delete": {
        "deprecated": true,
        "security": [],
        "responses": {
          "200": {"description": "recursive", "content": {"application/json": {"schema": {"type": "array", "items": {"$ref": "#/components/schemas/Node"}}}}},
          "204": {"description": "Deleted"}
        }
      }
    }
  },
  "webhooks": {
    "newUser": {
      "post": {
        "operationId": "userWebhook",
        "tags": ["ops"],
        "responses": {"200": {"description": "OK"}}
      }
    }
  },
  "components": {
    "securitySchemes": {
      "OAuth2": {
        "type": "oauth2",
        "flows": {
          "authorizationCode": {
            "authorizationUrl": "https://auth.example.invalid/authorize",
            "tokenUrl": "https://auth.example.invalid/token",
            "scopes": {"users.read": "Read users", "users.write": "Write users"}
          }
        }
      },
      "BearerJWT": {"type": "http", "scheme": "bearer", "bearerFormat": "JWT"},
      "Legacy": {"type": "madeUp"}
    },
    "schemas": {
      "User": {
        "type": "object",
        "required": ["id", "manager"],
        "properties": {
          "id": {"type": ["string", "null"], "description": "Identifier"},
          "manager": {"$ref": "#/components/schemas/User"},
          "role": {"type": "string", "enum": ["admin", "member"], "readOnly": true},
          "tags": {"type": "array", "items": {"type": "string"}, "maxItems": 8},
          "legacy": {"nullable": true, "type": "string", "default": "none"}
        }
      },
      "CreateUser": {
        "type": "object",
        "properties": {
          "email": {"type": "string", "minLength": 3, "maxLength": 256}
        }
      },
      "Node": {
        "type": "array",
        "items": {"$ref": "#/components/schemas/Node"}
      },
      "ReachesCycle": {
        "type": "object",
        "properties": {"next": {"$ref": "#/components/schemas/Node"}}
      },
      "Broken": {
        "type": "object",
        "properties": {"missing": {"$ref": "#/components/schemas/Absent"}}
      }
    }
  }
}`

func TestContractNormalizesOperationsTagsSchemasAndSecurity(t *testing.T) {
	contract, err := Contract(contractDocument)
	if err != nil {
		t.Fatalf("Contract: %v", err)
	}
	report := Assess(contractDocument)
	if len(contract.Operations) != report.Stats.Operations {
		t.Fatalf("operations=%d stats=%d", len(contract.Operations), report.Stats.Operations)
	}
	if len(contract.Schemas) != report.Stats.Schemas {
		t.Fatalf("schemas=%d stats=%d", len(contract.Schemas), report.Stats.Schemas)
	}
	if len(contract.Tags) != report.Stats.Tags {
		t.Fatalf("tags=%d stats=%d", len(contract.Tags), report.Stats.Tags)
	}
	if contract.ApiVersion != "1.0.0" || contract.OpenapiVersion != "3.1.0" {
		t.Fatalf("versions=%q/%q", contract.ApiVersion, contract.OpenapiVersion)
	}
	if len(contract.Operations) != 4 {
		t.Fatalf("operations=%d, want 4 including webhook", len(contract.Operations))
	}
	webhook := findOperation(contract, "POST", "newUser")
	if webhook == nil {
		t.Fatalf("webhook operation must be retained: %#v", contract.Operations)
	}

	tags := map[string]int{}
	for _, tag := range contract.Tags {
		tags[tag.Name] = tag.OperationCount
	}
	if tags["users"] != 2 || tags["ops"] != 1 {
		t.Fatalf("tag counts=%v", tags)
	}
	for _, tag := range contract.Tags {
		if tag.Name == "未分类" {
			t.Fatalf("contract must not invent a synthetic tag: %#v", tag)
		}
	}

	user := findSchema(contract, "User")
	if !user.Cycle {
		t.Fatalf("User participates in a self cycle and must be marked")
	}
	id := findProperty(user, "id")
	if id.Type != "string" || !id.Nullable {
		t.Fatalf("3.1 null union must become type string + nullable: %#v", id)
	}
	role := findProperty(user, "role")
	if !role.ReadOnly || len(role.Enum) != 2 || role.Enum[0] != "admin" {
		t.Fatalf("role metadata=%#v", role)
	}
	manager := findProperty(user, "manager")
	managerRef, _ := manager.Ref.Get()
	if !manager.Cycle || managerRef != "User" {
		t.Fatalf("self reference must be marked as a cycle: %#v", manager)
	}
	legacyProperty := findProperty(user, "legacy")
	if legacyProperty.Type != "string" || !legacyProperty.Nullable {
		t.Fatalf("nullable keyword must become type string + nullable: %#v", legacyProperty)
	}

	reaches := findSchema(contract, "ReachesCycle")
	if reaches.Cycle {
		t.Fatalf("a schema that merely reaches a cycle must not be marked cyclic")
	}
	if !findProperty(reaches, "next").Cycle {
		t.Fatalf("a property pointing at a cyclic schema must be marked")
	}

	broken := findSchema(contract, "Broken")
	propertyRef, _ := findProperty(broken, "missing").Ref.Get()
	if propertyRef != "Absent" {
		t.Fatalf("unresolved property must retain its ref: %#v", findProperty(broken, "missing"))
	}
	if len(contract.UnresolvedReferences) != 1 || contract.UnresolvedReferences[0].Ref != "#/components/schemas/Absent" {
		t.Fatalf("unresolved=%#v", contract.UnresolvedReferences)
	}

	// A recursive array model must not recurse forever in a parameter/type ref.
	node := findSchema(contract, "Node")
	if !node.Cycle {
		t.Fatalf("Node must be marked cyclic")
	}

	listUsers := findOperation(contract, "GET", "/users")
	if listUsers == nil {
		t.Fatal("missing listUsers")
	}
	if _, err := listUsers.Security.Get(); err == nil {
		t.Fatalf("omitted operation security must stay null for root inheritance")
	}
	if len(listUsers.Parameters) != 2 {
		t.Fatalf("path and operation parameters must merge: %#v", listUsers.Parameters)
	}
	if len(listUsers.Responses) != 2 {
		t.Fatalf("responses=%#v", listUsers.Responses)
	}
	if listUsers.Responses[0].Status != "200" || listUsers.Responses[1].Status != "204" {
		t.Fatalf("responses must be numerically ordered: %#v", listUsers.Responses)
	}
	if listUsers.Responses[0].Schema.Type != "array" {
		t.Fatalf("array response must expose a type: %#v", listUsers.Responses[0].Schema)
	}
	if _, err := listUsers.Responses[0].Schema.Items.Get(); err != nil {
		t.Fatalf("array response must expose items: %#v", listUsers.Responses[0].Schema)
	}

	createUser := findOperation(contract, "POST", "/users")
	if createUser == nil || !createUser.SecurityExplicit {
		t.Fatalf("explicit security must be retained: %#v", createUser)
	}
	createSecurity, err := createUser.Security.Get()
	if err != nil {
		t.Fatalf("explicit security must not be null: %v", err)
	}
	if len(createSecurity) != 2 {
		t.Fatalf("two OR requirements expected: %#v", createSecurity)
	}
	if len(createSecurity[0]["OAuth2"]) != 1 {
		t.Fatalf("scopes must be retained: %#v", createSecurity[0])
	}

	internal := findOperation(contract, "DELETE", "/internal")
	if internal == nil {
		t.Fatal("missing internal operation")
	}
	internalSecurity, err := internal.Security.Get()
	if err != nil || len(internalSecurity) != 0 {
		t.Fatalf("explicit empty security must be an empty array, not null: %#v, %v", internalSecurity, err)
	}
	if len(internal.Responses) != 2 {
		t.Fatalf("recursive array response must terminate: %#v", internal.Responses)
	}
	if _, err := internal.Responses[0].Schema.Items.Get(); err != nil {
		t.Fatalf("recursive array response must expose items: %#v", internal.Responses[0].Schema)
	}

	oauth := findScheme(contract, "OAuth2")
	if oauth == nil || len(oauth.Flows) != 1 || len(oauth.Flows[0].Scopes) != 2 {
		t.Fatalf("oauth flow=%#v", oauth)
	}
	legacy := findScheme(contract, "Legacy")
	if legacy == nil || string(legacy.Type) != "unknown" {
		t.Fatalf("invalid scheme type must be retained as unknown, got %#v", legacy)
	}

	if len(contract.Security) != 1 {
		t.Fatalf("root security=%#v", contract.Security)
	}
	if _, ok := contract.Security[0]["OAuth2"]; !ok {
		t.Fatalf("root security must be retained")
	}
}

func TestContractEmptyDocumentDoesNotFail(t *testing.T) {
	contract, err := Contract(`openapi: 3.1.0`)
	if err != nil {
		t.Fatalf("Contract: %v", err)
	}
	if len(contract.Operations) != 0 || len(contract.Schemas) != 0 || len(contract.Tags) != 0 {
		t.Fatalf("unexpected content: %#v", contract)
	}
	if contract.Operations == nil || contract.Schemas == nil || contract.Tags == nil || contract.UnresolvedReferences == nil {
		t.Fatalf("contract arrays must be non-nil")
	}
}

func TestContractJSONRoundTripKeepsSecurityShape(t *testing.T) {
	contract, err := Contract(contractDocument)
	if err != nil {
		t.Fatalf("Contract: %v", err)
	}
	raw, err := json.Marshal(contract)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	operations := decoded["operations"].([]any)
	var anonymousOrEmpty bool
	for _, rawOperation := range operations {
		operation := rawOperation.(map[string]any)
		if operation["path"] == "/internal" {
			security := operation["security"]
			if security == nil {
				t.Fatalf("explicit empty security must not become null")
			}
			anonymousOrEmpty = true
		}
	}
	if !anonymousOrEmpty {
		t.Fatal("explicit empty security operation missing")
	}
}

func TestContractNormalizesOpenAPI30Nullable(t *testing.T) {
	contract, err := Contract(`{
  "openapi": "3.0.3",
  "info": {"title": "Legacy", "version": "1.0.0"},
  "paths": {},
  "components": {"schemas": {
    "Legacy": {
      "type": "object",
      "properties": {
        "note": {"type": "string", "nullable": true},
        "count": {"type": "integer"}
      }
    }
  }}
}`)
	if err != nil {
		t.Fatalf("Contract: %v", err)
	}
	note := findProperty(findSchema(contract, "Legacy"), "note")
	if note.Type != "string" || !note.Nullable {
		t.Fatalf("3.0 nullable must become type string + nullable: %#v", note)
	}
	count := findProperty(findSchema(contract, "Legacy"), "count")
	if count.Type != "integer" || count.Nullable {
		t.Fatalf("non-nullable 3.0 property must stay non-nullable: %#v", count)
	}
}

func findSchema(contract *coreapi.ApiDefinitionContract, name string) coreapi.ApiContractSchema {
	for _, schema := range contract.Schemas {
		if schema.Name == name {
			return schema
		}
	}
	panic("schema not found: " + name)
}

func findProperty(schema coreapi.ApiContractSchema, name string) coreapi.ApiContractSchemaProperty {
	for _, property := range schema.Properties {
		if property.Name == name {
			return property
		}
	}
	panic("property not found: " + name)
}

func findOperation(contract *coreapi.ApiDefinitionContract, method, path string) *coreapi.ApiContractOperation {
	for index := range contract.Operations {
		operation := &contract.Operations[index]
		if operation.Method == method && operation.Path == path {
			return operation
		}
	}
	return nil
}

func findScheme(contract *coreapi.ApiDefinitionContract, name string) *coreapi.ApiContractSecurityScheme {
	for index := range contract.SecuritySchemes {
		if contract.SecuritySchemes[index].Name == name {
			return &contract.SecuritySchemes[index]
		}
	}
	return nil
}

func TestContractPreservesTopLevelEnumsConstraintsArraysAndMaps(t *testing.T) {
	doc := `{
  "openapi": "3.1.0",
  "info": {"title": "Fidelity", "version": "1.0.0"},
  "paths": {},
  "components": {"schemas": {
    "AiJobStatus": {
      "type": "string",
      "description": "Lifecycle state of an AI job.",
      "enum": ["queued", "running", "succeeded", "failed", "cancelled"],
      "example": "running"
    },
    "Id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 128,
      "pattern": "^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$"
    },
    "IdList": {
      "type": "array",
      "minItems": 1,
      "maxItems": 50,
      "uniqueItems": true,
      "items": {"$ref": "#/components/schemas/Id"}
    },
    "StringMap": {
      "type": "object",
      "additionalProperties": {"type": "string", "maxLength": 120}
    },
    "FreeForm": {
      "type": "object",
      "additionalProperties": true
    }
  }}
}`
	contract, err := Contract(doc)
	if err != nil {
		t.Fatalf("Contract: %v", err)
	}

	status := findSchema(contract, "AiJobStatus")
	if status.Type != "string" {
		t.Fatalf("AiJobStatus.Type=%q, want string", status.Type)
	}
	if status.Enum == nil || !reflect.DeepEqual(*status.Enum, []string{"queued", "running", "succeeded", "failed", "cancelled"}) {
		t.Fatalf("AiJobStatus.Enum=%#v", status.Enum)
	}
	if desc, _ := status.Description.Get(); desc != "Lifecycle state of an AI job." {
		t.Fatalf("AiJobStatus.Description=%q", desc)
	}
	if status.Example == nil || *status.Example != "running" {
		t.Fatalf("AiJobStatus.Example=%#v", status.Example)
	}

	id := findSchema(contract, "Id")
	if id.Constraints == nil {
		t.Fatal("Id.Constraints must not be nil")
	}
	if v, err := id.Constraints.MinLength.Get(); err != nil || v != 1 {
		t.Fatalf("Id.MinLength=%v, %v", v, err)
	}
	if v, err := id.Constraints.MaxLength.Get(); err != nil || v != 128 {
		t.Fatalf("Id.MaxLength=%v, %v", v, err)
	}
	if v, err := id.Constraints.Pattern.Get(); err != nil || v == "" {
		t.Fatalf("Id.Pattern=%v, %v", v, err)
	}

	idList := findSchema(contract, "IdList")
	if idList.Type != "array" {
		t.Fatalf("IdList.Type=%q", idList.Type)
	}
	listItems, err := idList.Items.Get()
	if err != nil {
		t.Fatalf("IdList.Items must be present: %v", err)
	}
	if itemRef, _ := listItems.Ref.Get(); itemRef != "Id" || listItems.Type != "string" {
		t.Fatalf("IdList.Items=%#v", listItems)
	}
	if idList.Constraints == nil {
		t.Fatal("IdList.Constraints must not be nil")
	}
	if v, err := idList.Constraints.MaxItems.Get(); err != nil || v != 50 {
		t.Fatalf("IdList.MaxItems=%v, %v", v, err)
	}
	if v, err := idList.Constraints.UniqueItems.Get(); err != nil || !v {
		t.Fatalf("IdList.UniqueItems=%v, %v", v, err)
	}

	strMap := findSchema(contract, "StringMap")
	ap, err := strMap.AdditionalProperties.Get()
	if err != nil || ap.Type != "string" || ap.Constraints == nil {
		t.Fatalf("StringMap.AdditionalProperties=%#v, %v", ap, err)
	}
	if v, err := ap.Constraints.MaxLength.Get(); err != nil || v != 120 {
		t.Fatalf("StringMap.AdditionalProperties.MaxLength=%v, %v", v, err)
	}

	freeForm := findSchema(contract, "FreeForm")
	freeAP, err := freeForm.AdditionalProperties.Get()
	if err != nil || freeAP.Type != "any" {
		t.Fatalf("FreeForm.AdditionalProperties=%#v, %v", freeAP, err)
	}
}

func TestContractPenetratesRefsUnwrapsNullUnionsAndKeepsItems(t *testing.T) {
	doc := `{
  "openapi": "3.1.0",
  "info": {"title": "AiJobs", "version": "1.0.0"},
  "paths": {},
  "components": {"schemas": {
    "Id": {"type": "string", "minLength": 1, "maxLength": 128, "pattern": "^[a-z0-9_-]+$"},
    "NullableId": {
      "anyOf": [{"$ref": "#/components/schemas/Id"}, {"type": "null"}]
    },
    "CursorToken": {"type": "string", "minLength": 8, "maxLength": 512},
    "AiJobStatus": {
      "type": "string",
      "description": "Default job status",
      "enum": ["queued", "running", "succeeded", "failed", "cancelled"]
    },
    "AiJob": {
      "type": "object",
      "required": ["jobId", "status", "errorCode"],
      "properties": {
        "jobId": {"$ref": "#/components/schemas/Id"},
        "projectId": {"$ref": "#/components/schemas/NullableId"},
        "status": {"$ref": "#/components/schemas/AiJobStatus"},
        "statusNote": {"$ref": "#/components/schemas/AiJobStatus", "description": "Explicit override", "readOnly": true},
        "errorCode": {"anyOf": [{"type": "string", "minLength": 1, "maxLength": 64}, {"type": "null"}]},
        "inputPayload": {"anyOf": [{"type": "object", "additionalProperties": true}, {"type": "null"}]},
        "mixed": {"anyOf": [{"type": "string"}, {"type": "integer"}, {"type": "null"}]}
      }
    },
    "AiJobList": {
      "type": "object",
      "required": ["items", "nextCursor"],
      "properties": {
        "items": {"type": "array", "items": {"$ref": "#/components/schemas/AiJob"}},
        "nextCursor": {"oneOf": [{"type": "null"}, {"$ref": "#/components/schemas/CursorToken"}]}
      }
    }
  }}
}`
	contract, err := Contract(doc)
	if err != nil {
		t.Fatalf("Contract: %v", err)
	}

	nullableID := findSchema(contract, "NullableId")
	if nullableID.Type != "string" || !nullableID.Nullable {
		t.Fatalf("NullableId=%#v", nullableID)
	}
	if nullableID.Constraints == nil {
		t.Fatal("NullableId must inherit Id constraints")
	}
	if !reflect.DeepEqual(nullableID.AnyOf, []string{"Id"}) {
		t.Fatalf("NullableId.AnyOf=%v", nullableID.AnyOf)
	}

	job := findSchema(contract, "AiJob")
	jobID := findProperty(job, "jobId")
	if jobID.Type != "string" {
		t.Fatalf("jobId.Type=%q", jobID.Type)
	}
	if minLen, err := jobID.Constraints.MinLength.Get(); err != nil || minLen != 1 {
		t.Fatalf("jobId.MinLength=%v, %v", minLen, err)
	}
	if pat, err := jobID.Constraints.Pattern.Get(); err != nil || pat != "^[a-z0-9_-]+$" {
		t.Fatalf("jobId.Pattern=%q, %v", pat, err)
	}

	projectID := findProperty(job, "projectId")
	if ref, _ := projectID.Ref.Get(); ref != "NullableId" || projectID.Type != "string" || !projectID.Nullable {
		t.Fatalf("projectId=%#v", projectID)
	}
	if maxLen, err := projectID.Constraints.MaxLength.Get(); err != nil || maxLen != 128 {
		t.Fatalf("projectId.MaxLength=%v, %v", maxLen, err)
	}

	status := findProperty(job, "status")
	if status.Type != "string" || !reflect.DeepEqual(status.Enum, []string{"queued", "running", "succeeded", "failed", "cancelled"}) {
		t.Fatalf("status=%#v", status)
	}
	if desc, _ := status.Description.Get(); desc != "Default job status" {
		t.Fatalf("status.Description=%q", desc)
	}

	statusNote := findProperty(job, "statusNote")
	if desc, _ := statusNote.Description.Get(); desc != "Explicit override" || !statusNote.ReadOnly {
		t.Fatalf("statusNote override failed: %#v", statusNote)
	}
	if len(statusNote.Enum) != 5 {
		t.Fatalf("statusNote.Enum=%v", statusNote.Enum)
	}

	errorCode := findProperty(job, "errorCode")
	if errorCode.Type != "string" || !errorCode.Nullable {
		t.Fatalf("errorCode=%#v", errorCode)
	}
	if maxLen, err := errorCode.Constraints.MaxLength.Get(); err != nil || maxLen != 64 {
		t.Fatalf("errorCode.MaxLength=%v, %v", maxLen, err)
	}

	inputPayload := findProperty(job, "inputPayload")
	if inputPayload.Type != "object" || !inputPayload.Nullable {
		t.Fatalf("inputPayload=%#v", inputPayload)
	}
	if ap, err := inputPayload.AdditionalProperties.Get(); err != nil || ap.Type != "any" {
		t.Fatalf("inputPayload.AdditionalProperties=%#v, %v", ap, err)
	}

	mixed := findProperty(job, "mixed")
	if mixed.Type != "union" || !mixed.Nullable {
		t.Fatalf("mixed=%#v", mixed)
	}
	if vk, err := mixed.VariantKind.Get(); err != nil || string(vk) != "anyOf" {
		t.Fatalf("mixed.VariantKind=%v, %v", vk, err)
	}
	if mixed.Variants == nil || len(*mixed.Variants) != 2 {
		t.Fatalf("mixed.Variants=%#v", mixed.Variants)
	}

	jobList := findSchema(contract, "AiJobList")
	items := findProperty(jobList, "items")
	if items.Type != "array" {
		t.Fatalf("AiJobList.items.Type=%q", items.Type)
	}
	itemRef, err := items.Items.Get()
	if err != nil {
		t.Fatalf("AiJobList.items.Items missing: %v", err)
	}
	if target, _ := itemRef.Ref.Get(); target != "AiJob" || itemRef.Type != "object" {
		t.Fatalf("AiJobList.items.Items=%#v", itemRef)
	}

	nextCursor := findProperty(jobList, "nextCursor")
	if nextCursor.Type != "string" || !nextCursor.Nullable {
		t.Fatalf("nextCursor=%#v", nextCursor)
	}
	if ref, _ := nextCursor.Ref.Get(); ref != "CursorToken" {
		t.Fatalf("nextCursor.Ref=%q", ref)
	}
	if minLen, err := nextCursor.Constraints.MinLength.Get(); err != nil || minLen != 8 {
		t.Fatalf("nextCursor.MinLength=%v, %v", minLen, err)
	}
}

func TestContractExtractsInlineAllOfOneOfAndNestedObjectProperties(t *testing.T) {
	doc := `{
  "openapi": "3.1.0",
  "info": {"title": "Compositions", "version": "1.0.0"},
  "paths": {},
  "components": {"schemas": {
    "BaseEntity": {
      "type": "object",
      "required": ["id"],
      "properties": {"id": {"type": "string"}}
    },
    "ExtendedEntity": {
      "allOf": [
        {"$ref": "#/components/schemas/BaseEntity"},
        {
          "type": "object",
          "required": ["extra"],
          "properties": {
            "extra": {"type": "string", "minLength": 2}
          }
        }
      ]
    },
    "InlineEvent": {
      "oneOf": [
        {
          "type": "object",
          "required": ["kind", "text"],
          "properties": {
            "kind": {"type": "string", "const": "note"},
            "text": {"type": "string"}
          }
        },
        {
          "type": "object",
          "required": ["kind", "count"],
          "properties": {
            "kind": {"type": "string", "const": "metric"},
            "count": {"type": "integer", "minimum": 0}
          }
        }
      ]
    }
  }}
}`
	contract, err := Contract(doc)
	if err != nil {
		t.Fatalf("Contract: %v", err)
	}

	extended := findSchema(contract, "ExtendedEntity")
	if extended.Type != "object" || !reflect.DeepEqual(extended.AllOf, []string{"BaseEntity"}) {
		t.Fatalf("ExtendedEntity=%#v", extended)
	}
	if vk, err := extended.VariantKind.Get(); err != nil || string(vk) != "allOf" {
		t.Fatalf("ExtendedEntity.VariantKind=%v, %v", vk, err)
	}
	if extended.Variants == nil || len(*extended.Variants) != 2 {
		t.Fatalf("ExtendedEntity.Variants=%#v", extended.Variants)
	}
	extra := findProperty(extended, "extra")
	if !extra.Required || extra.Type != "string" {
		t.Fatalf("inline allOf property missing: %#v", extra)
	}
	if minLen, err := extra.Constraints.MinLength.Get(); err != nil || minLen != 2 {
		t.Fatalf("extra.MinLength=%v, %v", minLen, err)
	}

	event := findSchema(contract, "InlineEvent")
	if event.Type != "union" {
		t.Fatalf("InlineEvent.Type=%q", event.Type)
	}
	if vk, err := event.VariantKind.Get(); err != nil || string(vk) != "oneOf" {
		t.Fatalf("InlineEvent.VariantKind=%v, %v", vk, err)
	}
	if event.Variants == nil || len(*event.Variants) != 2 {
		t.Fatalf("InlineEvent.Variants=%#v", event.Variants)
	}
	v0 := (*event.Variants)[0]
	if v0.Properties == nil || len(*v0.Properties) != 2 {
		t.Fatalf("variant 0 inline properties lost: %#v", v0)
	}
	var kindProp *coreapi.ApiContractSchemaProperty
	for i := range *v0.Properties {
		if (*v0.Properties)[i].Name == "kind" {
			kindProp = &(*v0.Properties)[i]
			break
		}
	}
	if kindProp == nil {
		t.Fatal("variant 0 kind property missing")
	}
	if constVal, err := kindProp.Constraints.Const.Get(); err != nil || constVal != "note" {
		t.Fatalf("kind.Const=%q, %v", constVal, err)
	}
}

func TestContractExtractsParameterConstraintsExamplesMultiMediaAndResponseHeaders(t *testing.T) {
	doc := `{
  "openapi": "3.1.0",
  "info": {"title": "RichOps", "version": "1.0.0"},
  "paths": {
    "/jobs": {
      "post": {
        "operationId": "runJob",
        "parameters": [
          {"$ref": "#/components/parameters/StatusParam"},
          {
            "name": "limit",
            "in": "query",
            "schema": {"type": "integer", "minimum": 1, "maximum": 100, "default": 20},
            "example": 50
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {"$ref": "#/components/schemas/JobInput"},
              "example": {"name": "sync-docs"}
            },
            "multipart/form-data": {
              "schema": {
                "type": "object",
                "required": ["file"],
                "properties": {"file": {"type": "string", "format": "binary"}}
              },
              "examples": {
                "sample": {"$ref": "#/components/examples/FormSample"}
              }
            }
          }
        },
        "responses": {
          "200": {
            "description": "OK",
            "headers": {
              "ETag": {"$ref": "#/components/headers/ETagHeader"},
              "X-Remaining": {
                "required": false,
                "description": "Remaining quota",
                "schema": {"type": "integer", "minimum": 0},
                "example": 42
              }
            },
            "content": {
              "application/json": {
                "schema": {"$ref": "#/components/schemas/AiJobStatus"},
                "examples": {
                  "running": {"summary": "Running job", "value": "running"}
                }
              },
              "text/plain": {
                "schema": {"type": "string"},
                "example": "running"
              }
            }
          }
        }
      }
    }
  },
  "components": {
    "parameters": {
      "StatusParam": {
        "name": "status",
        "in": "query",
        "required": false,
        "schema": {"$ref": "#/components/schemas/AiJobStatus"},
        "example": "queued"
      }
    },
    "headers": {
      "ETagHeader": {
        "required": true,
        "description": "Entity tag",
        "schema": {"type": "string", "pattern": "^\"[^\"]+\"$"}
      }
    },
    "examples": {
      "FormSample": {
        "summary": "Multipart payload",
        "value": {"file": "<binary>"}
      }
    },
    "schemas": {
      "AiJobStatus": {"type": "string", "enum": ["queued", "running", "succeeded"]},
      "JobInput": {
        "type": "object",
        "required": ["name"],
        "properties": {"name": {"type": "string", "minLength": 1}}
      }
    }
  }
}`
	contract, err := Contract(doc)
	if err != nil {
		t.Fatalf("Contract: %v", err)
	}
	op := findOperation(contract, "POST", "/jobs")
	if op == nil {
		t.Fatal("missing POST /jobs")
	}
	if len(op.Parameters) != 2 {
		t.Fatalf("parameters=%#v", op.Parameters)
	}
	statusParam := op.Parameters[0]
	if statusParam.Schema.Enum == nil || len(*statusParam.Schema.Enum) != 3 {
		t.Fatalf("statusParam.Schema.Enum=%#v", statusParam.Schema.Enum)
	}
	if statusParam.Example == nil || *statusParam.Example != "queued" {
		t.Fatalf("statusParam.Example=%#v", statusParam.Example)
	}
	limitParam := op.Parameters[1]
	if limitParam.Schema.Constraints == nil {
		t.Fatal("limitParam.Schema.Constraints missing")
	}
	if defVal, err := limitParam.Schema.Constraints.Default.Get(); err != nil || defVal != "20" {
		t.Fatalf("limitParam.Default=%q, %v", defVal, err)
	}
	if limitParam.Example == nil || *limitParam.Example != int64(50) {
		t.Fatalf("limitParam.Example=%#v", limitParam.Example)
	}

	reqBody, err := op.RequestBody.Get()
	if err != nil {
		t.Fatal("missing requestBody")
	}
	if reqBody.MediaTypes == nil || len(*reqBody.MediaTypes) != 2 {
		t.Fatalf("reqBody.MediaTypes=%#v", reqBody.MediaTypes)
	}
	if reqBody.Example == nil {
		t.Fatal("reqBody.Example missing")
	}
	multipart := (*reqBody.MediaTypes)[1]
	if multipart.ContentType != "multipart/form-data" || multipart.Examples == nil || len(*multipart.Examples) != 1 {
		t.Fatalf("multipart=%#v", multipart)
	}
	if (*multipart.Examples)[0].Name != "sample" {
		t.Fatalf("multipart example name=%q", (*multipart.Examples)[0].Name)
	}

	resp := op.Responses[0]
	if resp.MediaTypes == nil || len(*resp.MediaTypes) != 2 {
		t.Fatalf("resp.MediaTypes=%#v", resp.MediaTypes)
	}
	if resp.Example == nil || *resp.Example != "running" {
		t.Fatalf("resp.Example=%#v", resp.Example)
	}
	if resp.Headers == nil || len(*resp.Headers) != 2 {
		t.Fatalf("resp.Headers=%#v", resp.Headers)
	}
	etagHdr := (*resp.Headers)[0]
	if etagHdr.Name != "ETag" || !etagHdr.Required || etagHdr.Schema.Constraints == nil {
		t.Fatalf("etagHdr=%#v", etagHdr)
	}
	remHdr := (*resp.Headers)[1]
	if remHdr.Name != "X-Remaining" || remHdr.Example == nil || *remHdr.Example != int64(42) {
		t.Fatalf("remHdr=%#v", remHdr)
	}
}

func TestContractNormalizesRepositoryOpenAPISpec(t *testing.T) {
	path := filepath.Join("..", "..", "..", "api", "openapi.yaml")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Skipf("repository openapi.yaml not readable at %s: %v", path, err)
	}
	contract, err := Contract(string(raw))
	if err != nil {
		t.Fatalf("Contract(api/openapi.yaml): %v", err)
	}
	// 330 operations as of OpenAPI 0.107.0: the v1.2-A observability/ops
	// surface adds 12 additive operations (organization/project audit query
	// and export, organization Outbox DLQ list/replay/bulk-replay/discard and
	// organization/project webhook delivery single/bulk replay) on top of the
	// 318-operation v1.2-C baseline.
	if len(contract.Operations) != 330 {
		t.Fatalf("operations=%d, want 330", len(contract.Operations))
	}
	if len(contract.UnresolvedReferences) != 1 || contract.UnresolvedReferences[0].Ref != "../packages/kdoc-schema/schema.json" {
		t.Fatalf("unexpected unresolved refs: %#v", contract.UnresolvedReferences)
	}
	if len(contract.Tags) != 18 {
		t.Fatalf("tags=%d, want 18", len(contract.Tags))
	}
	for _, tag := range contract.Tags {
		desc, err := tag.Description.Get()
		if err != nil || desc == "" {
			t.Fatalf("tag %q missing description: %#v", tag.Name, tag)
		}
		if tag.OperationCount <= 0 {
			t.Fatalf("tag %q has non-positive operationCount: %d", tag.Name, tag.OperationCount)
		}
	}

	// 1. Top-level enum models (with description & native example)
	aiJobStatus := findSchema(contract, "AiJobStatus")
	if aiJobStatus.Type != "string" || aiJobStatus.Enum == nil || len(*aiJobStatus.Enum) != 5 {
		t.Fatalf("AiJobStatus=%#v", aiJobStatus)
	}
	if desc, err := aiJobStatus.Description.Get(); err != nil || desc == "" {
		t.Fatalf("AiJobStatus.Description missing: %#v", aiJobStatus.Description)
	}
	if aiJobStatus.Example == nil || *aiJobStatus.Example != "running" {
		t.Fatalf("AiJobStatus.Example=%#v", aiJobStatus.Example)
	}

	aiJobType := findSchema(contract, "AiJobType")
	if aiJobType.Type != "string" || aiJobType.Enum == nil || len(*aiJobType.Enum) != 4 {
		t.Fatalf("AiJobType=%#v", aiJobType)
	}
	if desc, err := aiJobType.Description.Get(); err != nil || desc == "" {
		t.Fatalf("AiJobType.Description missing: %#v", aiJobType.Description)
	}

	permRole := findSchema(contract, "PermissionRole")
	if permRole.Type != "string" || permRole.Enum == nil || !reflect.DeepEqual(*permRole.Enum, []string{"administrator", "editor", "reviewer", "viewer"}) {
		t.Fatalf("PermissionRole=%#v", permRole)
	}
	if desc, err := permRole.Description.Get(); err != nil || desc == "" {
		t.Fatalf("PermissionRole.Description missing")
	}

	redirectCode := findSchema(contract, "SiteRedirectStatusCode")
	if redirectCode.Type != "integer" || redirectCode.Enum == nil || !reflect.DeepEqual(*redirectCode.Enum, []string{"301", "302", "307", "308"}) {
		t.Fatalf("SiteRedirectStatusCode=%#v", redirectCode)
	}

	// 2. Top-level scalar/array/dictionary constraints & native examples
	idSchema := findSchema(contract, "Id")
	if idSchema.Constraints == nil {
		t.Fatal("Id.Constraints missing")
	}
	if v, err := idSchema.Constraints.MinLength.Get(); err != nil || v != 1 {
		t.Fatalf("Id.MinLength=%v, %v", v, err)
	}
	if v, err := idSchema.Constraints.MaxLength.Get(); err != nil || v != 128 {
		t.Fatalf("Id.MaxLength=%v, %v", v, err)
	}
	if v, err := idSchema.Constraints.Pattern.Get(); err != nil || v == "" {
		t.Fatalf("Id.Pattern=%v, %v", v, err)
	}
	if idSchema.Example == nil || *idSchema.Example != "prj_01J9EXAMPLE" {
		t.Fatalf("Id.Example=%#v", idSchema.Example)
	}

	revSchema := findSchema(contract, "RevisionNumber")
	if revSchema.Constraints == nil {
		t.Fatal("RevisionNumber.Constraints missing")
	}
	if v, err := revSchema.Constraints.Minimum.Get(); err != nil || v != 1 {
		t.Fatalf("RevisionNumber.Minimum=%v, %v", v, err)
	}
	if v, err := revSchema.Constraints.Maximum.Get(); err != nil || v <= 0 {
		t.Fatalf("RevisionNumber.Maximum=%v, %v", v, err)
	}

	assetQuerySort := findSchema(contract, "AssetQuerySort")
	if assetQuerySort.Constraints == nil {
		t.Fatal("AssetQuerySort.Constraints missing")
	}
	if v, err := assetQuerySort.Constraints.Default.Get(); err != nil || v != "updatedAt" {
		t.Fatalf("AssetQuerySort.Default=%q, %v", v, err)
	}

	exportWarningList := findSchema(contract, "ExportWarningList")
	if exportWarningList.Type != "array" || exportWarningList.Constraints == nil {
		t.Fatalf("ExportWarningList=%#v", exportWarningList)
	}
	if v, err := exportWarningList.Constraints.MaxItems.Get(); err != nil || v != 1000 {
		t.Fatalf("ExportWarningList.MaxItems=%v, %v", v, err)
	}
	exportWarningItem, err := exportWarningList.Items.Get()
	if err != nil {
		t.Fatalf("ExportWarningList.Items missing: %v", err)
	}
	if ref, _ := exportWarningItem.Ref.Get(); ref != "ExportWarning" || exportWarningItem.Type != "object" {
		t.Fatalf("ExportWarningList.Items=%#v", exportWarningItem)
	}

	putMermaid := findSchema(contract, "PutMermaidRenderCacheRequest")
	putMermaidItems := findProperty(putMermaid, "items")
	if v, err := putMermaidItems.Constraints.MinItems.Get(); err != nil || v != 1 {
		t.Fatalf("PutMermaidRenderCacheRequest.items.MinItems=%v, %v", v, err)
	}
	if v, err := putMermaidItems.Constraints.MaxItems.Get(); err != nil || v != 20 {
		t.Fatalf("PutMermaidRenderCacheRequest.items.MaxItems=%v, %v", v, err)
	}

	rollbackPolicy := findSchema(contract, "RollbackPolicy")
	audiencesProp := findProperty(rollbackPolicy, "audiences")
	if v, err := audiencesProp.Constraints.UniqueItems.Get(); err != nil || !v {
		t.Fatalf("RollbackPolicy.audiences.UniqueItems=%v, %v", v, err)
	}

	assetImageInspection := findSchema(contract, "AssetImageInspection")
	widthProp := findProperty(assetImageInspection, "width")
	if v, err := widthProp.Constraints.ExclusiveMinimum.Get(); err != nil || v != 0 {
		t.Fatalf("AssetImageInspection.width.ExclusiveMinimum=%v, %v", v, err)
	}

	lastAdminProblem := findSchema(contract, "LastAdministratorProblem")
	codeProp := findProperty(lastAdminProblem, "code")
	if v, err := codeProp.Constraints.Const.Get(); err != nil || v != "LAST_ADMINISTRATOR" {
		t.Fatalf("LastAdministratorProblem.code.Const=%q, %v", v, err)
	}

	secReq := findSchema(contract, "ApiContractSecurityRequirement")
	secReqAP, err := secReq.AdditionalProperties.Get()
	if err != nil || secReqAP.Type != "array" {
		t.Fatalf("ApiContractSecurityRequirement.AdditionalProperties=%#v, %v", secReqAP, err)
	}
	if secReqItem, err := secReqAP.Items.Get(); err != nil || secReqItem.Type != "string" {
		t.Fatalf("ApiContractSecurityRequirement.AdditionalProperties.Items=%#v, %v", secReqItem, err)
	}

	// 3. OpenAPI 3.1 anyOf/oneOf nullability, ref penetration, array items & unions
	nullableID := findSchema(contract, "NullableId")
	if nullableID.Type != "string" || !nullableID.Nullable || nullableID.Constraints == nil {
		t.Fatalf("NullableId=%#v", nullableID)
	}

	aiJob := findSchema(contract, "AiJob")
	projectIDProp := findProperty(aiJob, "projectId")
	if ref, _ := projectIDProp.Ref.Get(); ref != "NullableId" || projectIDProp.Type != "string" || !projectIDProp.Nullable {
		t.Fatalf("AiJob.projectId=%#v", projectIDProp)
	}
	statusProp := findProperty(aiJob, "status")
	if statusProp.Type != "string" || len(statusProp.Enum) != 5 {
		t.Fatalf("AiJob.status=%#v", statusProp)
	}
	errorCodeProp := findProperty(aiJob, "errorCode")
	if errorCodeProp.Type != "string" || !errorCodeProp.Nullable {
		t.Fatalf("AiJob.errorCode=%#v", errorCodeProp)
	}
	if v, err := errorCodeProp.Constraints.MaxLength.Get(); err != nil || v != 64 {
		t.Fatalf("AiJob.errorCode.MaxLength=%v, %v", v, err)
	}
	inputPayloadProp := findProperty(aiJob, "inputPayload")
	if inputPayloadProp.Type != "object" || !inputPayloadProp.Nullable {
		t.Fatalf("AiJob.inputPayload=%#v", inputPayloadProp)
	}
	if ap, err := inputPayloadProp.AdditionalProperties.Get(); err != nil || ap.Type != "any" {
		t.Fatalf("AiJob.inputPayload.AdditionalProperties=%#v, %v", ap, err)
	}

	aiJobList := findSchema(contract, "AiJobList")
	itemsProp := findProperty(aiJobList, "items")
	itemRef, err := itemsProp.Items.Get()
	if err != nil {
		t.Fatalf("AiJobList.items.Items missing: %v", err)
	}
	if ref, _ := itemRef.Ref.Get(); ref != "AiJob" {
		t.Fatalf("AiJobList.items.Items=%#v", itemRef)
	}
	nextCursorProp := findProperty(aiJobList, "nextCursor")
	if nextCursorProp.Type != "string" || !nextCursorProp.Nullable {
		t.Fatalf("AiJobList.nextCursor=%#v", nextCursorProp)
	}
	if ref, _ := nextCursorProp.Ref.Get(); ref != "CursorToken" {
		t.Fatalf("AiJobList.nextCursor.Ref=%q", ref)
	}

	conflict := findSchema(contract, "AiJobConflictProblem")
	if conflict.Type != "union" || conflict.Variants == nil || len(*conflict.Variants) != 2 {
		t.Fatalf("AiJobConflictProblem=%#v", conflict)
	}
	if vk, err := conflict.VariantKind.Get(); err != nil || string(vk) != "oneOf" {
		t.Fatalf("AiJobConflictProblem.VariantKind=%v, %v", vk, err)
	}

	// 4. Multi Content-Type, response headers & native examples on real operations
	exportOp := findOperation(contract, "POST", "/documents/{documentId}/export")
	if exportOp == nil {
		t.Fatal("missing exportDocument operation")
	}
	var export200 *coreapi.ApiContractResponse
	for i := range exportOp.Responses {
		if exportOp.Responses[i].Status == "200" {
			export200 = &exportOp.Responses[i]
			break
		}
	}
	if export200 == nil || export200.MediaTypes == nil || len(*export200.MediaTypes) != 4 {
		t.Fatalf("exportDocument 200 mediaTypes=%#v", export200)
	}
	wantExportMedia := []string{
		"application/vnd.docfabric.package+zip",
		"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
		"application/zip",
		"text/markdown",
	}
	gotExportMedia := []string{(*export200.MediaTypes)[0].ContentType, (*export200.MediaTypes)[1].ContentType, (*export200.MediaTypes)[2].ContentType, (*export200.MediaTypes)[3].ContentType}
	if !reflect.DeepEqual(gotExportMedia, wantExportMedia) {
		t.Fatalf("exportDocument 200 mediaTypes=%v, want %v", gotExportMedia, wantExportMedia)
	}
	if export200.Headers == nil || len(*export200.Headers) != 3 {
		t.Fatalf("exportDocument 200 headers=%#v", export200.Headers)
	}
	if (*export200.Headers)[0].Name != "Cache-Control" || (*export200.Headers)[1].Name != "Content-Disposition" || (*export200.Headers)[2].Name != "X-DocFabric-Export-Warnings" {
		t.Fatalf("exportDocument 200 header names=%#v", *export200.Headers)
	}

	artifactOp := findOperation(contract, "GET", "/transfer-jobs/{jobId}/artifact")
	if artifactOp == nil {
		t.Fatal("missing getTransferJobArtifact operation")
	}
	if len(artifactOp.Responses) == 0 || artifactOp.Responses[0].Status != "200" || artifactOp.Responses[0].MediaTypes == nil || len(*artifactOp.Responses[0].MediaTypes) != 4 {
		t.Fatalf("getTransferJobArtifact 200 mediaTypes=%#v", artifactOp.Responses)
	}

	listJobsOp := findOperation(contract, "GET", "/projects/{projectId}/ai/jobs")
	if listJobsOp == nil {
		t.Fatal("missing listProjectAiJobs operation")
	}
	var statusParam *coreapi.ApiContractParameter
	for i := range listJobsOp.Parameters {
		if listJobsOp.Parameters[i].Name == "status" {
			statusParam = &listJobsOp.Parameters[i]
			break
		}
	}
	if statusParam == nil || statusParam.Example == nil || *statusParam.Example != "running" {
		t.Fatalf("listProjectAiJobs status parameter example=%#v", statusParam)
	}
	if statusParam.Schema.Enum == nil || len(*statusParam.Schema.Enum) != 5 {
		t.Fatalf("listProjectAiJobs status parameter enum=%#v", statusParam.Schema.Enum)
	}

	tryItOp := findOperation(contract, "POST", "/api-definitions/{apiDefinitionId}/revisions/{revision}/try-it")
	if tryItOp == nil {
		t.Fatal("missing executeApiDefinitionTryIt operation")
	}
	tryItReq, err := tryItOp.RequestBody.Get()
	if err != nil || tryItReq.Example == nil {
		t.Fatalf("executeApiDefinitionTryIt requestBody example missing: %#v, %v", tryItReq, err)
	}
	if tryItOp.Responses[0].Status != "200" || tryItOp.Responses[0].MediaTypes == nil || len(*tryItOp.Responses[0].MediaTypes) != 1 {
		t.Fatalf("executeApiDefinitionTryIt 200 mediaTypes=%#v", tryItOp.Responses[0])
	}
	tryItMedia := (*tryItOp.Responses[0].MediaTypes)[0]
	if tryItMedia.Examples == nil || len(*tryItMedia.Examples) != 2 {
		t.Fatalf("executeApiDefinitionTryIt 200 named examples=%#v", tryItMedia.Examples)
	}
	if (*tryItMedia.Examples)[0].Name != "ssrfBlocked" || (*tryItMedia.Examples)[1].Name != "upstreamOk" {
		t.Fatalf("executeApiDefinitionTryIt 200 named example names=%#v", *tryItMedia.Examples)
	}
	if tryItOp.Responses[0].Example == nil {
		t.Fatal("executeApiDefinitionTryIt 200 primary example missing")
	}

	if _, err := json.Marshal(contract); err != nil {
		t.Fatalf("json.Marshal(contract): %v", err)
	}
}

func TestContractNormalizesNumericExclusiveAndMultipleOfConstraints(t *testing.T) {
	doc := `{
  "openapi": "3.1.0",
  "info": {"title": "NumericConstraints", "version": "1.0.0"},
  "paths": {},
  "components": {"schemas": {
    "Rating": {
      "type": "number",
      "exclusiveMinimum": 0,
      "exclusiveMaximum": 10,
      "multipleOf": 0.5
    },
    "LegacyDraft04Range": {
      "type": "integer",
      "minimum": 1,
      "exclusiveMinimum": true,
      "maximum": 100,
      "exclusiveMaximum": true
    }
  }}
}`
	contract, err := Contract(doc)
	if err != nil {
		t.Fatalf("Contract: %v", err)
	}
	rating := findSchema(contract, "Rating")
	if rating.Constraints == nil {
		t.Fatal("Rating.Constraints missing")
	}
	if v, err := rating.Constraints.ExclusiveMinimum.Get(); err != nil || v != 0 {
		t.Fatalf("Rating.ExclusiveMinimum=%v, %v", v, err)
	}
	if v, err := rating.Constraints.ExclusiveMaximum.Get(); err != nil || v != 10 {
		t.Fatalf("Rating.ExclusiveMaximum=%v, %v", v, err)
	}
	if v, err := rating.Constraints.MultipleOf.Get(); err != nil || v != 0.5 {
		t.Fatalf("Rating.MultipleOf=%v, %v", v, err)
	}

	legacy := findSchema(contract, "LegacyDraft04Range")
	if legacy.Constraints == nil {
		t.Fatal("LegacyDraft04Range.Constraints missing")
	}
	if v, err := legacy.Constraints.ExclusiveMinimum.Get(); err != nil || v != 1 {
		t.Fatalf("LegacyDraft04Range.ExclusiveMinimum=%v, %v", v, err)
	}
	if v, err := legacy.Constraints.ExclusiveMaximum.Get(); err != nil || v != 100 {
		t.Fatalf("LegacyDraft04Range.ExclusiveMaximum=%v, %v", v, err)
	}
}
