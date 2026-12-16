/** Closed normalized contract types shared across admin and reader surfaces. */
export interface ApiContractConstraints {
  minLength: number | null;
  maxLength: number | null;
  minimum: number | null;
  maximum: number | null;
  pattern: string | null;
  default: string | null;
  minItems?: number | null;
  maxItems?: number | null;
  uniqueItems?: boolean | null;
  exclusiveMinimum?: number | null;
  exclusiveMaximum?: number | null;
  multipleOf?: number | null;
  const?: string | null;
}

export type ApiContractVariantKind = "oneOf" | "anyOf" | "allOf";

export interface ApiContractNamedExample {
  name: string;
  summary?: string | null;
  description?: string | null;
  value: unknown;
}

export interface ApiContractMediaType {
  contentType: string;
  schema: ApiContractTypeRef;
  example?: unknown;
  examples?: ApiContractNamedExample[];
}

export interface ApiContractHeader {
  name: string;
  required: boolean;
  deprecated: boolean;
  description: string | null;
  schema: ApiContractTypeRef;
  example?: unknown;
}

export interface ApiContractTypeRef {
  type: string;
  format: string | null;
  nullable: boolean;
  ref: string | null;
  items: ApiContractTypeRef | null;
  description?: string | null;
  enum?: string[];
  constraints?: ApiContractConstraints;
  additionalProperties?: ApiContractTypeRef | null;
  required?: string[];
  properties?: ApiContractSchemaProperty[];
  variantKind?: ApiContractVariantKind | null;
  variants?: ApiContractTypeRef[];
  example?: unknown;
}

export interface ApiContractSchemaProperty {
  name: string;
  type: string;
  format: string | null;
  nullable: boolean;
  ref: string | null;
  required: boolean;
  readOnly: boolean;
  writeOnly?: boolean;
  deprecated: boolean;
  description: string | null;
  enum: string[];
  constraints: ApiContractConstraints;
  cycle: boolean;
  items?: ApiContractTypeRef | null;
  additionalProperties?: ApiContractTypeRef | null;
  properties?: ApiContractSchemaProperty[];
  variantKind?: ApiContractVariantKind | null;
  variants?: ApiContractTypeRef[];
  example?: unknown;
}

export interface ApiContractSchema {
  name: string;
  type: string;
  format: string | null;
  nullable: boolean;
  description: string | null;
  deprecated: boolean;
  required: string[];
  properties: ApiContractSchemaProperty[];
  allOf: string[];
  oneOf: string[];
  anyOf: string[];
  cycle: boolean;
  enum?: string[];
  constraints?: ApiContractConstraints;
  items?: ApiContractTypeRef | null;
  additionalProperties?: ApiContractTypeRef | null;
  variantKind?: ApiContractVariantKind | null;
  variants?: ApiContractTypeRef[];
  example?: unknown;
}

export interface ApiContractParameter {
  name: string;
  in: "path" | "query" | "header" | "cookie";
  required: boolean;
  deprecated: boolean;
  description: string | null;
  schema: ApiContractTypeRef;
  example?: unknown;
}

export interface ApiContractRequestBody {
  required: boolean;
  description: string | null;
  contentTypes: string[];
  schema: ApiContractTypeRef;
  mediaTypes?: ApiContractMediaType[];
  example?: unknown;
}

export interface ApiContractResponse {
  status: string;
  description: string | null;
  contentTypes: string[];
  schema: ApiContractTypeRef;
  mediaTypes?: ApiContractMediaType[];
  headers?: ApiContractHeader[];
  example?: unknown;
}

/** Schemes inside one requirement are ANDed; sibling requirements are ORed. */
export interface ApiContractSecurityRequirement {
  [scheme: string]: string[];
}

export interface ApiContractOperation {
  method: string;
  path: string;
  operationId: string | null;
  summary: string | null;
  description: string | null;
  deprecated: boolean;
  tags: string[];
  parameters: ApiContractParameter[];
  requestBody: ApiContractRequestBody | null;
  responses: ApiContractResponse[];
  security: ApiContractSecurityRequirement[] | null;
  securityExplicit: boolean;
}

export interface ApiContractTag {
  name: string;
  description: string | null;
  operationCount: number;
}

export interface ApiContractSecurityScope {
  name: string;
  description: string | null;
}

export interface ApiContractSecurityFlow {
  name: "implicit" | "password" | "clientCredentials" | "authorizationCode";
  authorizationUrl: string | null;
  tokenUrl: string | null;
  refreshUrl: string | null;
  scopes: ApiContractSecurityScope[];
}

export interface ApiContractSecurityScheme {
  name: string;
  type:
    "http" | "apiKey" | "oauth2" | "openIdConnect" | "mutualTLS" | "unknown";
  description: string | null;
  deprecated: boolean;
  scheme: string | null;
  bearerFormat: string | null;
  in: "query" | "header" | "cookie" | null;
  paramName: string | null;
  flows: ApiContractSecurityFlow[];
  openIdConnectUrl: string | null;
}

export interface ApiContractServer {
  url: string;
  description: string | null;
}

export interface ApiContractUnresolvedReference {
  path: string;
  ref: string;
}

export interface ApiDefinitionContract {
  apiDefinitionId?: string;
  revision?: number;
  apiVersion: string;
  openapiVersion: string;
  tags: ApiContractTag[];
  operations: ApiContractOperation[];
  schemas: ApiContractSchema[];
  securitySchemes: ApiContractSecurityScheme[];
  security: ApiContractSecurityRequirement[];
  servers: ApiContractServer[];
  unresolvedReferences: ApiContractUnresolvedReference[];
}
