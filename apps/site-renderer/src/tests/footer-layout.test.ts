// Footer layout tests: the footer renders **only** what the Site owner
// configured, never a derived navigation block. An unconfigured Site has no
// footer at all; a configured one stays one row unless the author wrote two
// columns.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  FOOTER_INLINE_MAX_LINKS,
  FOOTER_MAX_COLUMNS,
  resolveFooterLayout,
} from "../lib/footer.ts";

const empty = { copyright: "", columns: [] };

test("an unconfigured Site renders no footer at all", () => {
  const layout = resolveFooterLayout({ footer: empty });
  assert.equal(layout.visible, false);
  assert.equal(layout.copyright, null);
  assert.deepEqual(layout.columns, []);
  assert.deepEqual(layout.inlineLinks, []);
  assert.equal(layout.linkCount, 0);
});

test("copyright only: one row, no links, no invented technical copy", () => {
  const layout = resolveFooterLayout({
    footer: { copyright: "© 2026 代码整洁架构电子书", columns: [] },
  });
  assert.equal(layout.visible, true);
  assert.equal(layout.mode, "compact");
  assert.equal(layout.copyright, "© 2026 代码整洁架构电子书");
  assert.deepEqual(layout.inlineLinks, []);
});

test("links only: still one row, and no copyright text is fabricated", () => {
  const layout = resolveFooterLayout({
    footer: {
      copyright: "",
      columns: [
        {
          title: "Legal",
          links: [
            { label: "Privacy", url: "/privacy" },
            { label: "Terms", url: "/terms" },
            { label: "Status", url: "https://status.example.com" },
          ],
        },
      ],
    },
  });
  assert.equal(layout.visible, true);
  assert.equal(layout.mode, "compact");
  assert.equal(layout.copyright, null, "the reader never writes a copyright");
  assert.deepEqual(
    layout.inlineLinks.map((link) => [link.label, link.external]),
    [
      ["Privacy", false],
      ["Terms", false],
      ["Status", true],
    ],
  );
  // One configured column is a row; its title is not shown as a heading.
  assert.deepEqual(layout.columns, []);
});

test("two configured columns keep the author's titles and order", () => {
  const layout = resolveFooterLayout({
    footer: {
      copyright: "© 2026 Acme",
      columns: [
        {
          title: "支持",
          links: [
            { label: "提交工单", url: "https://support.example.com" },
            { label: "状态页", url: "https://status.example.com" },
          ],
        },
        {
          title: "法务",
          links: [
            { label: "隐私政策", url: "/privacy" },
            { label: "服务条款", url: "/terms" },
          ],
        },
      ],
    },
  });
  assert.equal(layout.mode, "columns");
  assert.deepEqual(
    layout.columns.map((column) => column.title),
    ["支持", "法务"],
  );
  assert.deepEqual(layout.inlineLinks, []);
  assert.equal(layout.columns[0]?.links[0]?.external, true);
  // Two columns read as a real grid, not as a row.
  assert.deepEqual(
    layout.columns.map((column) => column.id),
    ["column-0", "column-1"],
  );
});

test("the article navigation is never part of the footer", () => {
  // Regression for the first iteration: the footer derived document/FAQ/API
  // links from the Publication, so every page grew a second navigation bar.
  const layout = resolveFooterLayout({
    footer: { copyright: "© 2026 Acme", columns: [] },
  });
  assert.deepEqual(layout.inlineLinks, []);
  assert.deepEqual(layout.columns, []);
  assert.equal(layout.linkCount, 0);
});

test("duplicates collapse, columns are capped and empty columns are dropped", () => {
  const layout = resolveFooterLayout({
    footer: {
      copyright: "© 2026 Acme",
      columns: [
        {
          title: "A",
          links: [
            { label: "FAQ", url: "/faq" },
            { label: "FAQ again", url: "/faq" },
          ],
        },
        { title: "B", links: [{ label: "API", url: "/api" }] },
        { title: "C", links: [{ label: "Docs", url: "/docs" }] },
      ],
    },
  });
  assert.equal(layout.columns.length, FOOTER_MAX_COLUMNS);
  const hrefs = layout.columns.flatMap((column) =>
    column.links.map((link) => link.href),
  );
  assert.equal(hrefs.filter((href) => href === "/faq").length, 1);

  const emptyTitled = resolveFooterLayout({
    footer: {
      copyright: "",
      columns: [
        { title: "  ", links: [{ label: "FAQ", url: "/faq" }] },
        { title: "No links", links: [] },
      ],
    },
  });
  // A configured link is never dropped for a missing title: without two titled
  // columns the whole footer falls back to the one-row form.
  assert.equal(emptyTitled.mode, "compact");
  assert.deepEqual(
    emptyTitled.inlineLinks.map((link) => link.href),
    ["/faq"],
  );
});

test("a long link list is clipped to the row it can actually show", () => {
  const links = Array.from({ length: 9 }, (_, index) => ({
    label: `Link ${index + 1}`,
    url: `/l${index + 1}`,
  }));
  const layout = resolveFooterLayout({
    footer: { copyright: "© 2026 Acme", columns: [{ title: "More", links }] },
  });
  assert.equal(layout.mode, "compact");
  assert.equal(layout.inlineLinks.length, FOOTER_INLINE_MAX_LINKS);
  // Nothing is invented to fill the row and nothing is silently dropped from
  // the count: the caller can see how many destinations existed.
  assert.equal(layout.linkCount, links.length);
});
