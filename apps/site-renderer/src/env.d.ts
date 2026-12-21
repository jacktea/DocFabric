/// <reference types="astro/client" />

declare namespace App {
  interface Locals {
    /** P7-T004/P3-T021 request-scoped Active Publication resolved by middleware. */
    source?: import("./lib/loader").ReaderSource;
    privateMode?: boolean;
    resolvedMode?: "public" | "restricted";
    /** P3-T021 resolved multi-site context (public or restricted). */
    multiSite?: {
      siteId: string;
      mountPrefix: string;
      accessMode: "public" | "restricted";
      publicationId: string;
      buildId: string;
      /** Site-internal request path after the mount prefix was stripped. */
      innerPath: string;
      /** Site validator variant included in public page ETag calculation. */
      variant?: import("./lib/multiSiteCache").PublicPageValidatorVariant;
    };
  }
}
