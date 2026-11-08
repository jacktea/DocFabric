/// <reference types="astro/client" />

declare namespace App {
  interface Locals {
    /** P7-T004 request-scoped Active Publication resolved by middleware. */
    source?: import("./lib/loader").ReaderSource;
    privateMode?: boolean;
  }
}
