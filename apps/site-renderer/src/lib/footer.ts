// Footer layout (reader chrome).
//
// The footer shows **only what the Site owner configured** in
// 「主题与模板 → 页脚」. Nothing is derived from the Publication: a reader page
// must not grow article links, resource links or "snapshot" technical copy that
// nobody asked for.
//
//   - no `appearance.footer`           → no footer at all
//   - copyright and/or one link column → one calm row (≈48px)
//   - two titled link columns          → labelled columns (the author's own
//                                        structure and copy)
//
// Pure function over the already-validated appearance, so the reader, the admin
// preview and the tests agree on one rule.
import { isExternalAppearanceUrl } from "./site.ts";

export interface ReaderFooterLink {
  label: string;
  /** Site-internal path or absolute external URL. */
  href: string;
  external: boolean;
}

export interface ReaderFooterColumn {
  /** Stable key for DOM/tests (`column-0`, `column-1`). */
  id: string;
  title: string;
  links: ReaderFooterLink[];
}

export interface ReaderFooterLayout {
  /** False when the Site configured nothing: the page renders no <footer>. */
  visible: boolean;
  mode: "compact" | "columns";
  /** Author copyright text, exactly as configured (never invented). */
  copyright: string | null;
  /** Non-empty only in `columns` mode. */
  columns: ReaderFooterColumn[];
  /** Non-empty only in `compact` mode; deduplicated in configured order. */
  inlineLinks: ReaderFooterLink[];
  /** Distinct configured destinations, before the row is clipped. */
  linkCount: number;
}

/** At most this many columns (the appearance contract allows two). */
export const FOOTER_MAX_COLUMNS = 2;
/** Links kept in the one-row form before the row would wrap. */
export const FOOTER_INLINE_MAX_LINKS = 6;

export interface FooterLayoutInput {
  /** `appearance.footer` as resolved from the frozen Publication. */
  footer: {
    copyright: string;
    columns: Array<{
      title: string;
      links: Array<{ label: string; url: string }>;
    }>;
  };
}

const toLink = (label: string, href: string): ReaderFooterLink => ({
  label,
  href,
  external: isExternalAppearanceUrl(href),
});

/** Keep the first occurrence of every destination, in configured order. */
function dedupe(links: ReaderFooterLink[]): ReaderFooterLink[] {
  const seen = new Set<string>();
  const out: ReaderFooterLink[] = [];
  for (const link of links) {
    if (seen.has(link.href)) continue;
    seen.add(link.href);
    out.push(link);
  }
  return out;
}

/**
 * Resolve what the footer renders. The input is the already-sanitized
 * appearance (`resolveSiteAppearance`), so no URL or length check repeats here.
 *
 * A configured link is never dropped because its column lacks a title: the
 * row form takes every link, and only a *titled* pair of columns may render as
 * the labelled grid.
 */
export function resolveFooterLayout(
  input: FooterLayoutInput,
): ReaderFooterLayout {
  const copyright = input.footer.copyright.trim();
  // Destinations are unique across the whole footer; the first occurrence wins.
  const seen = new Set<string>();
  const columns: ReaderFooterColumn[] = input.footer.columns
    .slice(0, FOOTER_MAX_COLUMNS)
    .map((column, index) => {
      const links: ReaderFooterLink[] = [];
      for (const link of column.links) {
        const resolved = toLink(link.label, link.url);
        if (seen.has(resolved.href)) continue;
        seen.add(resolved.href);
        links.push(resolved);
      }
      return { id: `column-${index}`, title: column.title.trim(), links };
    })
    .filter((column) => column.links.length > 0);

  const allLinks = columns.flatMap((column) => column.links);
  const visible = copyright !== "" || allLinks.length > 0;
  // The grid needs two titled columns; anything less is a single row, and the
  // row keeps every configured link (clipped only to what fits one line).
  const grid =
    columns.length >= 2 && columns.every((column) => column.title !== "");

  return {
    visible,
    mode: grid ? "columns" : "compact",
    copyright: copyright === "" ? null : copyright,
    columns: grid ? columns : [],
    inlineLinks: grid ? [] : allLinks.slice(0, FOOTER_INLINE_MAX_LINKS),
    linkCount: allLinks.length,
  };
}
