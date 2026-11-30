// DocFabric built-in technical-handbook Typst template (ADR-061 D4).
// Consumed programmatically by backend/internal/transfer/typst/generator.go.
//
// Font stack decision (P2-T114):
// - Body text uses sans-serif Hei ("Noto Sans CJK SC" = 思源黑体, Adobe Source Han Sans /
//   Google Noto Sans CJK share the exact same glyphs under two release names).
//   Rationale: technical handbooks mix CJK prose with code blocks, URLs, and Latin terms;
//   single sans-serif body stack avoids dual-family (serif/sans) mixing.
// - Worker container (deploy/docker/backend.Dockerfile) pre-installs `fonts-noto-cjk`
//   (Noto Sans/Serif CJK .ttc), `fonts-dejavu-core`, and `fonts-jetbrains-mono`.
//   Custom fonts can be added via DOCFABRIC_TYPST_FONT_DIR (`--font-path`) and the
//   font family list below without changing Go code.

#let df-callout-palette = (
  info: (zh: "信息", en: "Info", accent: rgb("#2563EB"), fill: rgb("#EFF6FF")),
  tip: (zh: "提示", en: "Tip", accent: rgb("#059669"), fill: rgb("#ECFDF5")),
  warning: (zh: "警告", en: "Warning", accent: rgb("#D97706"), fill: rgb("#FFFBEB")),
  danger: (zh: "危险", en: "Danger", accent: rgb("#DC2626"), fill: rgb("#FEF2F2")),
)

#let df-quote(body) = {
  block(
    width: 100%,
    inset: (left: 10pt, right: 6pt, top: 4pt, bottom: 4pt),
    stroke: (left: 2.5pt + rgb("#94A3B8")),
    text(fill: rgb("#334155"), body),
  )
}

#let df-callout(kind, body) = {
  let pal = df-callout-palette.at(kind, default: df-callout-palette.info)
  block(
    width: 100%,
    breakable: true,
    fill: pal.fill,
    stroke: (left: 3pt + pal.accent, rest: 0.5pt + rgb("#E2E8F0")),
    radius: 4pt,
    inset: (x: 10pt, y: 8pt),
    [
      #context {
        let lbl = if text.lang == "zh" { pal.zh } else { pal.en }
        text(weight: "bold", size: 9.5pt, fill: pal.accent)[#lbl]
      }
      #v(3pt)
      #body
    ],
  )
}

#let df-codeblock(lang, code) = {
  block(
    width: 100%,
    breakable: true,
    fill: rgb("#F8FAFC"),
    stroke: 0.6pt + rgb("#CBD5E1"),
    radius: 4pt,
    inset: (x: 10pt, y: 8pt),
    [
      #if lang != "" [
        #align(right, text(size: 7.5pt, weight: "semibold", fill: rgb("#64748B"), font: ("JetBrains Mono", "DejaVu Sans Mono", "Noto Sans Mono CJK SC", "Noto Sans CJK SC"))[#lang])
        #v(2pt)
      ]
      #set text(font: ("JetBrains Mono", "DejaVu Sans Mono", "Noto Sans Mono CJK SC", "Noto Sans CJK SC"), size: 8.5pt, fill: rgb("#0F172A"))
      #set par(leading: 0.55em)
      #raw(code, block: true, lang: if lang == "" { none } else { lang })
    ],
  )
}

#let df-codebox(title, code) = {
  block(
    width: 100%,
    breakable: true,
    fill: rgb("#FFFBEB"),
    stroke: 0.6pt + rgb("#FCD34D"),
    radius: 4pt,
    inset: (x: 10pt, y: 8pt),
    [
      #text(size: 8pt, weight: "semibold", fill: rgb("#92400E"))[#title]
      #v(3pt)
      #set text(font: ("JetBrains Mono", "DejaVu Sans Mono", "Noto Sans Mono CJK SC", "Noto Sans CJK SC"), size: 8.5pt, fill: rgb("#0F172A"))
      #raw(code, block: true)
    ],
  )
}

#let df-card(title, body) = {
  block(
    width: 100%,
    breakable: true,
    fill: rgb("#F8FAFC"),
    stroke: (left: 2.5pt + rgb("#64748B"), rest: 0.6pt + rgb("#CBD5E1")),
    radius: 4pt,
    inset: (x: 10pt, y: 8pt),
    [
      #if title != "" [
        #text(size: 9pt, weight: "semibold", fill: rgb("#334155"))[#title]
        #v(3pt)
      ]
      #body
    ],
  )
}

#let df-step(num, body) = {
  block(
    width: 100%,
    breakable: true,
    inset: (top: 2pt, bottom: 4pt),
    grid(
      columns: (22pt, 1fr),
      column-gutter: 8pt,
      align: (center + top, left + top),
      box(
        width: 18pt,
        height: 18pt,
        radius: 9pt,
        fill: rgb("#1D4ED8"),
        align(center + horizon, text(size: 8.5pt, weight: "bold", fill: white)[#str(num)]),
      ),
      block(
        width: 100%,
        inset: (left: 8pt, top: 1pt, bottom: 2pt),
        stroke: (left: 1pt + rgb("#CBD5E1")),
        body,
      ),
    ),
  )
}

#let df-tab(label, body) = {
  block(
    width: 100%,
    breakable: true,
    stroke: 0.6pt + rgb("#CBD5E1"),
    radius: 4pt,
    [
      #block(
        width: 100%,
        fill: rgb("#F1F5F9"),
        inset: (x: 10pt, y: 5pt),
        radius: (top: 4pt),
        stroke: (bottom: 0.6pt + rgb("#CBD5E1")),
        text(size: 9pt, weight: "semibold", fill: rgb("#0F172A"))[#label],
      )
      #block(
        width: 100%,
        inset: (x: 10pt, y: 8pt),
        body,
      )
    ],
  )
}

#let df-details(summary, body) = {
  block(
    width: 100%,
    breakable: true,
    fill: rgb("#F8FAFC"),
    stroke: 0.6pt + rgb("#CBD5E1"),
    radius: 4pt,
    inset: (x: 10pt, y: 7pt),
    [
      #text(weight: "semibold", size: 9.5pt, fill: rgb("#1E293B"))[▸ #summary]
      #v(4pt)
      #pad(left: 8pt, body)
    ],
  )
}

#let docfabric-handbook(
  paper: "a4",
  include-cover: false,
  cover-title: "",
  cover-subtitle: "",
  cover-logo: none,
  cover-date: "",
  locale: "zh",
  include-toc: false,
  toc-depth: 3,
  number-sections: false,
  header-text: "",
  footer-text: "",
  body,
) = {
  // Single sans-serif CJK body font stack (思源黑体 = Noto Sans CJK SC; never mix Serif).
  let body-fonts = ("Noto Sans CJK SC", "DejaVu Sans")
  let mono-fonts = ("JetBrains Mono", "DejaVu Sans Mono", "Noto Sans Mono CJK SC", "Noto Sans CJK SC")

  set document(title: cover-title)
  set text(font: body-fonts, size: 10.5pt, fill: rgb("#0F172A"), lang: locale, cjk-latin-spacing: auto)
  // 10.5pt + 0.85em leading gives ~16.62pt baseline distance (~1.58x) with Noto Sans CJK SC;
  // combined with 22mm side margins on A4 (166mm / 470.55pt width) this caps lines at <=44 Hanzi.
  set par(leading: 0.85em, spacing: 1.2em, justify: true)
  set heading(numbering: if number-sections {
    (..nums) => {
      let pos = nums.pos()
      if pos.len() <= 4 {
        pos.filter(n => n > 0).map(str).join(".")
      } else {
        none
      }
    }
  } else {
    none
  })

  show heading: it => {
    set text(font: body-fonts, weight: "bold", fill: rgb("#0F172A"))
    let sz = if it.level == 1 {
      17pt
    } else if it.level == 2 {
      13.5pt
    } else if it.level == 3 {
      11.5pt
    } else {
      10.5pt
    }
    set text(size: sz)
    v(if it.level == 1 { 1.1em } else { 0.8em }, weak: true)
    it
    v(if it.level == 1 { 0.6em } else { 0.45em }, weak: true)
  }

  show link: set text(fill: rgb("#1D4ED8"))
  show raw.where(block: false): set text(font: mono-fonts, size: 8.8pt)
  show raw.where(block: false): box.with(
    fill: rgb("#F1F5F9"),
    inset: (x: 3pt, y: 0pt),
    outset: (y: 2pt),
    radius: 2pt,
  )

  set page(
    paper: paper,
    margin: (top: 22mm, bottom: 22mm, left: 22mm, right: 22mm),
  )

  if include-cover {
    page(
      header: none,
      footer: none,
      margin: (top: 28mm, bottom: 24mm, left: 22mm, right: 22mm),
    )[
      #box(width: 48pt, height: 4pt, fill: rgb("#1D4ED8"), radius: 2pt)
      #v(18pt)
      #if cover-logo != none [
        #box(height: 22mm, image(cover-logo, fit: "contain"))
        #v(16pt)
      ]
      #text(size: 25pt, weight: "bold", fill: rgb("#0F172A"))[#cover-title]
      #if cover-subtitle != "" [
        #v(8pt)
        #text(size: 13pt, fill: rgb("#475569"))[#cover-subtitle]
      ]
      #v(1fr)
      #line(length: 100%, stroke: 0.6pt + rgb("#CBD5E1"))
      #v(8pt)
      #grid(
        columns: (1fr, auto),
        text(size: 9pt, fill: rgb("#64748B"))[DocFabric Technical Handbook],
        if cover-date != "" {
          text(size: 9pt, fill: rgb("#64748B"))[#cover-date]
        },
      )
    ]
  }

  let effective-header = if header-text != "" {
    header-text
  } else if include-cover {
    cover-title
  } else {
    ""
  }

  set page(
    paper: paper,
    margin: (top: 22mm, bottom: 22mm, left: 22mm, right: 22mm),
    header: context [
      #if effective-header != "" [
        #set text(size: 8.5pt, fill: rgb("#64748B"))
        #align(left, effective-header)
        #v(-6pt)
        #line(length: 100%, stroke: 0.4pt + rgb("#E2E8F0"))
      ]
    ],
    footer: context [
      #set text(size: 8.5pt, fill: rgb("#64748B"))
      #line(length: 100%, stroke: 0.4pt + rgb("#E2E8F0"))
      #v(-6pt)
      #grid(
        columns: (1fr, auto),
        align: (left, right),
        footer-text,
        if locale == "zh" [
          第 #counter(page).display("1") 页 \/ 共 #counter(page).final().first() 页
        ] else [
          Page #counter(page).display("1") of #counter(page).final().first()
        ],
      )
    ],
  )

  if include-toc {
    let toc-title = if locale == "zh" { "目录" } else { "Contents" }
    outline(
      title: text(size: 15pt, weight: "bold", fill: rgb("#0F172A"))[#toc-title],
      depth: toc-depth,
      indent: auto,
    )
    pagebreak(weak: true)
  }

  body
}
