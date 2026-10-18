import createClient, { type ClientOptions } from "openapi-fetch";
import type { paths } from "./schema.gen.js";

// Callers supply the service root and current authentication. No retry policy,
// authorization decision, conflict resolution or idempotency persistence here.
export const createCoreClient = (options: ClientOptions) =>
  createClient<paths>(options);
export type { paths, components, operations } from "./schema.gen.js";
