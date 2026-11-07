package openapiimport

import (
	"encoding/json"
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
