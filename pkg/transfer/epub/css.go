// Package epub implements a pure-Go EPUB 3.3 (plus EPUB 2 NCX compatibility)
// book generator over transfer.ExportBundle using the Go standard library
// archive/zip and encoding/xml, requiring zero external binaries.
package epub

const bookCSS = `/* DocFabric EPUB 3 Book Stylesheet */
:root {
  color-scheme: light dark;
}

body {
  font-family: "Noto Sans CJK SC", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  font-size: 1em;
  line-height: 1.7;
  margin: 0;
  padding: 0 0.5em;
  color: #0f172a;
  word-wrap: break-word;
}

h1, h2, h3, h4, h5, h6 {
  font-weight: 700;
  line-height: 1.3;
  margin: 1.4em 0 0.55em;
  color: #0f172a;
  page-break-after: avoid;
  break-after: avoid;
}

h1 { font-size: 1.65em; border-bottom: 1px solid #e2e8f0; padding-bottom: 0.3em; }
h2 { font-size: 1.35em; }
h3 { font-size: 1.15em; }
h4 { font-size: 1.05em; }
h5, h6 { font-size: 1em; color: #334155; }

p {
  margin: 0.7em 0;
}

a {
  color: #1d4ed8;
  text-decoration: underline;
}

hr.df-divider {
  border: 0;
  border-top: 1px solid #cbd5e1;
  margin: 1.4em 0;
}

blockquote.df-quote {
  margin: 1em 0;
  padding: 0.5em 1em;
  border-left: 3px solid #94a3b8;
  background-color: #f8fafc;
  color: #334155;
}

blockquote.df-quote > p:first-child { margin-top: 0; }
blockquote.df-quote > p:last-child { margin-bottom: 0; }

code, pre {
  font-family: "JetBrains Mono", "SFMono-Regular", Menlo, Consolas, "Noto Sans Mono CJK SC", monospace;
}

code.df-inline-code {
  font-size: 0.9em;
  padding: 0.1em 0.35em;
  border-radius: 3px;
  background-color: #f1f5f9;
  color: #0f172a;
}

div.df-codeblock {
  margin: 1em 0;
  border: 1px solid #cbd5e1;
  border-radius: 6px;
  background-color: #f8fafc;
  overflow: hidden;
  page-break-inside: avoid;
  break-inside: avoid;
}

div.df-codeblock-header {
  font-size: 0.75em;
  font-weight: 600;
  padding: 0.3em 0.8em;
  border-bottom: 1px solid #e2e8f0;
  background-color: #f1f5f9;
  color: #475569;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

div.df-codeblock pre {
  margin: 0;
  padding: 0.75em 0.9em;
  font-size: 0.85em;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
  overflow-x: auto;
}

ul, ol {
  margin: 0.7em 0;
  padding-left: 1.6em;
}

ul:not(.df-task-list) { list-style-type: disc; }
ul:not(.df-task-list) ul:not(.df-task-list) { list-style-type: circle; }
ul:not(.df-task-list) ul:not(.df-task-list) ul:not(.df-task-list) { list-style-type: square; }
ul:not(.df-task-list) ul:not(.df-task-list) ul:not(.df-task-list) ul:not(.df-task-list) { list-style-type: disc; }
ul:not(.df-task-list) ul:not(.df-task-list) ul:not(.df-task-list) ul:not(.df-task-list) ul:not(.df-task-list) { list-style-type: circle; }
ul:not(.df-task-list) ul:not(.df-task-list) ul:not(.df-task-list) ul:not(.df-task-list) ul:not(.df-task-list) ul:not(.df-task-list) { list-style-type: square; }

ol { list-style-type: decimal; }
ol ol { list-style-type: lower-alpha; }
ol ol ol { list-style-type: lower-roman; }
ol ol ol ol { list-style-type: decimal; }
ol ol ol ol ol { list-style-type: lower-alpha; }
ol ol ol ol ol ol { list-style-type: lower-roman; }

span.df-heading-number {
  color: #64748b;
  font-weight: 600;
  margin-right: 0.35em;
}

div.df-columns {
  display: grid;
  gap: 24px;
  margin: 1em 0;
  align-items: start;
}

div.df-column {
  min-width: 0;
}

@media (max-width: 720px) {
  div.df-columns {
    grid-template-columns: 1fr !important;
  }
}

li {
  margin: 0.25em 0;
}

ul.df-task-list {
  list-style: none;
  padding-left: 0.4em;
}

span.df-task-box {
  display: inline-block;
  margin-right: 0.4em;
  font-weight: 600;
}

figure.df-figure {
  margin: 1.1em 0;
  text-align: center;
  page-break-inside: avoid;
  break-inside: avoid;
}

figure.df-figure.df-align-left { text-align: left; }
figure.df-figure.df-align-right { text-align: right; }

figure.df-figure img {
  max-width: 100%;
  height: auto;
}

figure.df-figure figcaption {
  margin-top: 0.4em;
  font-size: 0.85em;
  color: #475569;
}

table.df-table {
  width: 100%;
  border-collapse: collapse;
  margin: 1.1em 0;
  font-size: 0.92em;
}

table.df-table th,
table.df-table td {
  border: 1px solid #cbd5e1;
  padding: 0.45em 0.65em;
  vertical-align: top;
  text-align: left;
}

table.df-table th {
  background-color: #f1f5f9;
  font-weight: 700;
}

table.df-table th > p:first-child,
table.df-table td > p:first-child,
table.df-table th > *:first-child,
table.df-table td > *:first-child { margin-top: 0; }
table.df-table th > p:last-child,
table.df-table td > p:last-child,
table.df-table th > *:last-child,
table.df-table td > *:last-child { margin-bottom: 0; }

/* Nested containers inside tables & tables inside containers */
.df-details table,
.df-tabs table,
.df-callout table,
.df-steps table,
blockquote.df-quote table {
  width: 100%;
  max-width: 100%;
  margin: 0.65em 0;
  font-size: 0.88em;
  box-sizing: border-box;
}

td .df-callout,
th .df-callout,
td .df-details,
th .df-details,
td .df-tabs,
th .df-tabs,
td .df-steps,
th .df-steps,
td .df-card,
th .df-card,
td blockquote.df-quote,
th blockquote.df-quote {
  margin: 0.45em 0;
  padding: 0.45em 0.7em;
  max-width: 100%;
  box-sizing: border-box;
}

td .df-codeblock,
th .df-codeblock {
  margin: 0.45em 0;
  max-width: 100%;
  box-sizing: border-box;
}

td pre,
th pre {
  margin: 0;
  padding: 0.5em 0.65em;
  font-size: 0.82em;
  white-space: pre-wrap;
  word-break: break-word;
  max-width: 100%;
  overflow-x: auto;
}

td img,
th img {
  max-width: 100%;
  height: auto;
}

td figure.df-figure,
th figure.df-figure {
  margin: 0.45em 0;
  max-width: 100%;
}

td ul,
td ol,
th ul,
th ol {
  margin: 0.35em 0;
  padding-left: 1.3em;
}

p.df-cell-heading {
  margin: 0.35em 0 0.2em;
  line-height: 1.35;
  color: #0f172a;
}

p.df-cell-h1 { font-size: 1.12em; }
p.df-cell-h2 { font-size: 1.05em; }
p.df-cell-h3,
p.df-cell-h4,
p.df-cell-h5,
p.df-cell-h6 { font-size: 0.98em; }

div.df-callout {
  margin: 1em 0;
  padding: 0.7em 1em;
  border-radius: 6px;
  border: 1px solid #cbd5e1;
  border-left-width: 4px;
  background-color: #f8fafc;
}

div.df-callout-title {
  font-weight: 700;
  font-size: 0.92em;
  margin-bottom: 0.35em;
}

div.df-callout-info { border-left-color: #3b82f6; background-color: #eff6ff; }
div.df-callout-tip { border-left-color: #10b981; background-color: #ecfdf5; }
div.df-callout-warning { border-left-color: #f59e0b; background-color: #fffbeb; }
div.df-callout-danger { border-left-color: #ef4444; background-color: #fef2f2; }

div.df-steps {
  margin: 1em 0;
}

div.df-step {
  margin: 0.7em 0;
  padding-left: 0.9em;
  border-left: 2px solid #cbd5e1;
}

div.df-step-badge {
  font-size: 0.85em;
  font-weight: 700;
  color: #1d4ed8;
  margin-bottom: 0.25em;
}

div.df-tab {
  margin: 0.9em 0;
  border: 1px solid #e2e8f0;
  border-radius: 6px;
  padding: 0.65em 0.9em;
}

div.df-tab-label {
  font-size: 0.88em;
  font-weight: 700;
  color: #334155;
  margin-bottom: 0.4em;
  border-bottom: 1px solid #e2e8f0;
  padding-bottom: 0.25em;
}

div.df-details {
  margin: 0.9em 0;
  border: 1px solid #e2e8f0;
  border-radius: 6px;
  padding: 0.65em 0.9em;
  background-color: #f8fafc;
}

div.df-details-summary {
  font-weight: 700;
  margin-bottom: 0.35em;
}

div.df-card {
  margin: 0.9em 0;
  padding: 0.65em 0.9em;
  border: 1px solid #cbd5e1;
  border-radius: 6px;
  background-color: #f8fafc;
  font-size: 0.92em;
}

div.df-card-title {
  font-weight: 700;
  font-size: 0.88em;
  color: #334155;
  margin-bottom: 0.25em;
}

div.df-math-block {
  margin: 1em 0;
  text-align: center;
  overflow-x: auto;
}

div.df-math-left { text-align: left; }
div.df-math-right { text-align: right; }
div.df-math-left math[display="block"] { margin-left: 0; margin-right: auto; }
div.df-math-right math[display="block"] { margin-left: auto; margin-right: 0; }

span.df-mention {
  font-weight: 600;
  color: #1d4ed8;
}

/* Cover & Navigation pages */
section.df-cover {
  margin: 1.5em 0;
  padding: 1.8em 1.2em;
  border-left: 4px solid #1d4ed8;
}

div.df-cover-logo-wrap {
  margin-bottom: 1em;
}

img.df-cover-logo {
  max-height: 2.8em;
  max-width: 12em;
  width: auto;
  height: auto;
}

p.df-cover-kicker {
  font-size: 0.85em;
  font-weight: 600;
  color: #475569;
  margin-bottom: 0.5em;
}

h1.df-cover-title {
  font-size: 2em;
  border-bottom: none;
  margin: 0.2em 0 0.4em;
}

div.df-cover-image-wrap {
  margin: 1.2em 0;
}

img.df-cover-image {
  display: block;
  max-width: 100%;
  max-height: 24em;
  width: auto;
  height: auto;
  border-radius: 6px;
}

p.df-cover-subtitle {
  font-size: 1.05em;
  color: #475569;
  margin: 0.3em 0 1.2em;
}

p.df-cover-meta {
  font-size: 0.85em;
  color: #64748b;
  margin: 0.2em 0;
}

p.df-cover-footer {
  font-size: 0.85em;
  color: #64748b;
  margin-top: 1.2em;
  padding-top: 0.6em;
  border-top: 1px solid #e2e8f0;
}

nav#toc ol {
  list-style: none;
  padding-left: 1.2em;
}

nav#toc > ol {
  padding-left: 0;
}

nav#toc li {
  margin: 0.35em 0;
}

ul.df-section-links {
  margin: 1em 0;
  padding-left: 1.4em;
}

@media (prefers-color-scheme: dark) {
  body, h1, h2, h3, h4, p.df-cell-heading { color: #e2e8f0; }
  h5, h6 { color: #cbd5e1; }
  h1 { border-bottom-color: #334155; }
  a, div.df-step-badge, span.df-mention { color: #93c5fd; }
  blockquote.df-quote,
  div.df-codeblock,
  div.df-details,
  div.df-card,
  div.df-callout {
    background-color: #1e293b;
    border-color: #334155;
    color: #e2e8f0;
  }
  div.df-codeblock-header,
  table.df-table th {
    background-color: #0f172a;
    border-color: #334155;
    color: #cbd5e1;
  }
  code.df-inline-code {
    background-color: #1e293b;
    color: #e2e8f0;
  }
  table.df-table th,
  table.df-table td,
  div.df-tab,
  div.df-tab-label,
  div.df-step,
  hr.df-divider {
    border-color: #334155;
  }
  div.df-callout-info { background-color: #172554; }
  div.df-callout-tip { background-color: #064e3b; }
  div.df-callout-warning { background-color: #451a03; }
  div.df-callout-danger { background-color: #450a0a; }
  p.df-cover-kicker,
  p.df-cover-subtitle,
  p.df-cover-meta,
  figure.df-figure figcaption,
  div.df-card-title,
  div.df-tab-label,
  span.df-heading-number {
    color: #94a3b8;
  }
}
`
