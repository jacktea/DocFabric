// P3-T041: the serialized quick-search index of the static build.
//
// Static output (export and offline fixture) prerenders this file next to the
// pages. The managed server runtimes never do: the route stays on-demand there
// and answers a content-free 404, so a managed Site can never serve the build
// machine's own index and restricted readers keep using the gateway.
// (Explicit .ts specifiers keep the handler importable from node --test.)
import type { APIRoute } from "astro";
import { loadReaderSource } from "../lib/loader.ts";
import { buildQuickSearchIndex } from "../lib/quickSearchServer.ts";
import { isStaticRendererMode } from "../lib/runtime.ts";

export const prerender = isStaticRendererMode();

export const GET: APIRoute = () => {
  if (!isStaticRendererMode()) {
    return new Response(null, {
      status: 404,
      headers: { "cache-control": "no-store" },
    });
  }
  const index = buildQuickSearchIndex(loadReaderSource());
  return new Response(JSON.stringify(index), {
    headers: { "content-type": "application/json; charset=utf-8" },
  });
};
