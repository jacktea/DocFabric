// DocFabric built-in Typst PDF templates (ADR-061 D4):
//   - technical_handbook (default): clean sans-serif technical manual
//   - executive_report: editorial serif headings + formal report cover
//   - compact_print: dense, ink-saving layout for printing & reference appendices
// Consumed programmatically by pkg/transfer/typst/generator.go.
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

#let df-theme = state("df-theme", (
  template: "technical_handbook",
  accent: rgb("#1D4ED8"),
))

#let df-callout-palette = (
  info: (
    labels: (zh: "说明", en: "Note", ja: "注記", ko: "참고", fr: "Note", de: "Hinweis", es: "Nota"),
    accent: rgb("#2563EB"),
    fill: rgb("#EFF6FF"),
  ),
  tip: (
    labels: (zh: "提示", en: "Tip", ja: "ヒント", ko: "팁", fr: "Astuce", de: "Tipp", es: "Consejo"),
    accent: rgb("#059669"),
    fill: rgb("#ECFDF5"),
  ),
  warning: (
    labels: (zh: "警告", en: "Warning", ja: "警告", ko: "경고", fr: "Avertissement", de: "Warnung", es: "Advertencia"),
    accent: rgb("#D97706"),
    fill: rgb("#FFFBEB"),
  ),
  danger: (
    labels: (zh: "重要", en: "Important", ja: "重要", ko: "중요", fr: "Important", de: "Wichtig", es: "Importante"),
    accent: rgb("#DC2626"),
    fill: rgb("#FEF2F2"),
  ),
)

#let df-quote(body) = {
  context {
    let th = df-theme.get()
    let is-compact = th.template == "compact_print"
    let bar-color = if th.template == "executive_report" { th.accent.lighten(35%) } else { rgb("#94A3B8") }
    block(
      width: 100%,
      breakable: true,
      inset: if is-compact { (left: 8pt, right: 4pt, top: 2pt, bottom: 2pt) } else { (left: 10pt, right: 6pt, top: 4pt, bottom: 4pt) },
      stroke: (left: 2.5pt + bar-color),
      text(fill: rgb("#334155"), body),
    )
  }
}

#let df-callout(kind, body, title: none) = {
  let pal = df-callout-palette.at(kind, default: df-callout-palette.info)
  context {
    let th = df-theme.get()
    let is-compact = th.template == "compact_print"
    let lbl = if title != none { title } else { pal.labels.at(text.lang, default: pal.labels.en) }
    block(
      width: 100%,
      breakable: true,
      fill: if is-compact { white } else { pal.fill },
      stroke: if is-compact {
        (left: 3pt + rgb("#334155"), rest: 0.6pt + rgb("#94A3B8"))
      } else {
        (left: 3pt + pal.accent, rest: 0.5pt + rgb("#E2E8F0"))
      },
      radius: if is-compact { 2pt } else { 4pt },
      inset: if is-compact { (x: 8pt, y: 6pt) } else { (x: 10pt, y: 8pt) },
      [
        #text(weight: "bold", size: if is-compact { 9pt } else { 9.5pt }, fill: if is-compact { rgb("#0F172A") } else { pal.accent })[#lbl]
        #v(if is-compact { 2pt } else { 3pt })
        #body
      ],
    )
  }
}

#let df-codeblock(lang, code, title: "") = {
  context {
    let th = df-theme.get()
    let is-compact = th.template == "compact_print"
    let mono = ("JetBrains Mono", "DejaVu Sans Mono", "Noto Sans Mono CJK SC", "Noto Sans CJK SC")
    block(
      width: 100%,
      breakable: true,
      fill: if is-compact { rgb("#FAFAFA") } else { rgb("#F8FAFC") },
      stroke: 0.6pt + if is-compact { rgb("#94A3B8") } else { rgb("#CBD5E1") },
      radius: if is-compact { 2pt } else { 4pt },
      inset: if is-compact { (x: 8pt, y: 6pt) } else { (x: 10pt, y: 8pt) },
      [
        #if title != "" or lang != "" [
          #grid(
            columns: (1fr, auto),
            column-gutter: 8pt,
            align: (left + horizon, right + horizon),
            if title != "" {
              text(size: 8pt, weight: "semibold", fill: rgb("#334155"))[#title]
            } else [],
            if lang != "" {
              text(size: 7.5pt, weight: "semibold", fill: rgb("#64748B"), font: mono)[#lang]
            } else [],
          )
          #v(3pt)
          #line(length: 100%, stroke: 0.4pt + rgb("#E2E8F0"))
          #v(3pt)
        ]
        #set text(font: mono, size: if is-compact { 8pt } else { 8.5pt }, fill: rgb("#0F172A"))
        #set par(leading: if is-compact { 0.48em } else { 0.55em })
        #raw(code, block: true, lang: if lang == "" { none } else { lang })
      ],
    )
  }
}

#let df-codebox(title, code) = {
  context {
    let th = df-theme.get()
    let is-compact = th.template == "compact_print"
    let mono = ("JetBrains Mono", "DejaVu Sans Mono", "Noto Sans Mono CJK SC", "Noto Sans CJK SC")
    block(
      width: 100%,
      breakable: true,
      fill: if is-compact { white } else { rgb("#FFFBEB") },
      stroke: 0.6pt + if is-compact { rgb("#94A3B8") } else { rgb("#FCD34D") },
      radius: if is-compact { 2pt } else { 4pt },
      inset: if is-compact { (x: 8pt, y: 6pt) } else { (x: 10pt, y: 8pt) },
      [
        #text(size: 8pt, weight: "semibold", fill: if is-compact { rgb("#334155") } else { rgb("#92400E") })[#title]
        #v(3pt)
        #set text(font: mono, size: if is-compact { 8pt } else { 8.5pt }, fill: rgb("#0F172A"))
        #raw(code, block: true)
      ],
    )
  }
}

#let df-card(title, body) = {
  context {
    let th = df-theme.get()
    let is-compact = th.template == "compact_print"
    let left-bar = if th.template == "executive_report" { th.accent } else { rgb("#64748B") }
    block(
      width: 100%,
      breakable: true,
      fill: if is-compact { white } else { rgb("#F8FAFC") },
      stroke: (left: 2.5pt + left-bar, rest: 0.6pt + if is-compact { rgb("#94A3B8") } else { rgb("#CBD5E1") }),
      radius: if is-compact { 2pt } else { 4pt },
      inset: if is-compact { (x: 8pt, y: 6pt) } else { (x: 10pt, y: 8pt) },
      [
        #if title != "" [
          #text(size: if is-compact { 8.5pt } else { 9pt }, weight: "semibold", fill: rgb("#334155"))[#title]
          #v(3pt)
        ]
        #body
      ],
    )
  }
}

#let df-step(num, body) = {
  context {
    let th = df-theme.get()
    let is-compact = th.template == "compact_print"
    let badge = if is-compact {
      box(
        width: 16pt,
        height: 16pt,
        radius: 8pt,
        fill: white,
        stroke: 1.2pt + th.accent,
        align(center + horizon, text(size: 8pt, weight: "bold", fill: th.accent)[#str(num)]),
      )
    } else {
      box(
        width: 18pt,
        height: 18pt,
        radius: 9pt,
        fill: th.accent,
        align(center + horizon, text(size: 8.5pt, weight: "bold", fill: white)[#str(num)]),
      )
    }
    block(
      width: 100%,
      breakable: true,
      inset: if is-compact { (top: 1pt, bottom: 3pt) } else { (top: 2pt, bottom: 4pt) },
      grid(
        columns: (if is-compact { 20pt } else { 22pt }, 1fr),
        column-gutter: 8pt,
        align: (center + top, left + top),
        badge,
        block(
          width: 100%,
          inset: (left: 8pt, top: 1pt, bottom: 2pt),
          stroke: (left: 1pt + rgb("#CBD5E1")),
          body,
        ),
      ),
    )
  }
}

#let df-tab(label, body) = {
  context {
    let th = df-theme.get()
    let is-compact = th.template == "compact_print"
    block(
      width: 100%,
      breakable: true,
      stroke: 0.6pt + if is-compact { rgb("#94A3B8") } else { rgb("#CBD5E1") },
      radius: if is-compact { 2pt } else { 4pt },
      [
        #block(
          width: 100%,
          fill: if is-compact { rgb("#F8FAFC") } else { rgb("#F1F5F9") },
          inset: if is-compact { (x: 8pt, y: 4pt) } else { (x: 10pt, y: 5pt) },
          radius: (top: if is-compact { 2pt } else { 4pt }),
          stroke: (bottom: 0.6pt + if is-compact { rgb("#94A3B8") } else { rgb("#CBD5E1") }),
          text(size: if is-compact { 8.5pt } else { 9pt }, weight: "semibold", fill: rgb("#0F172A"))[#label],
        )
        #block(
          width: 100%,
          inset: if is-compact { (x: 8pt, y: 6pt) } else { (x: 10pt, y: 8pt) },
          body,
        )
      ],
    )
  }
}

#let df-details(summary, body) = {
  context {
    let th = df-theme.get()
    let is-compact = th.template == "compact_print"
    block(
      width: 100%,
      breakable: true,
      fill: if is-compact { white } else { rgb("#F8FAFC") },
      stroke: 0.6pt + if is-compact { rgb("#94A3B8") } else { rgb("#CBD5E1") },
      radius: if is-compact { 2pt } else { 4pt },
      inset: if is-compact { (x: 8pt, y: 5pt) } else { (x: 10pt, y: 7pt) },
      [
        #text(weight: "semibold", size: if is-compact { 9pt } else { 9.5pt }, fill: rgb("#1E293B"))[▸ #summary]
        #v(if is-compact { 2pt } else { 4pt })
        #pad(left: 8pt, body)
      ],
    )
  }
}

#let df-cover-image-frame(img-path, max-height) = {
  layout(avail => {
    let safe-w = calc.max(24pt, avail.width)
    let at-w = measure(image(img-path, width: safe-w))
    let img = if at-w.height > max-height {
      image(img-path, height: max-height, fit: "contain")
    } else {
      image(img-path, width: safe-w)
    }
    align(left, img)
  })
}

#let df-sized-table(target-width, tbl) = layout(avail => {
  if target-width < avail.width {
    block(width: target-width, breakable: true, tbl)
  } else {
    tbl
  }
})

#let df-math-block(alignment, body) = {
  block(width: 100%, above: 0.75em, below: 0.85em, {
    show math.equation: set align(alignment)
    align(alignment, body)
  })
}

#let df-figure(alignment, body, caption) = {
  block(width: 100%, above: 0.85em, below: 0.95em, align(alignment, layout(avail => {
    let safe-w = calc.max(24pt, calc.min(460pt, avail.width))
    let sz = measure(body)
    let box-w = calc.min(safe-w, calc.max(sz.width, 80pt))
    let media-align = if sz.width < 80pt { center } else { alignment }
    box(width: box-w, stack(
      dir: ttb,
      spacing: 5pt,
      align(media-align, block(breakable: false, body)),
      if caption != none and caption != "" {
        align(center, {
          set par(justify: false, leading: 0.55em)
          text(size: 8.8pt, fill: rgb("#475569"))[#caption]
        })
      },
    ))
  })))
}

#let df-nested-media(alignment, img-path, req-w: none, req-h: none, caption: none, keep-together: false) = {
  block(width: 100%, above: 0.85em, below: 1.0em, breakable: not keep-together, align(alignment, layout(avail => {
    let max-w = calc.max(24pt, calc.min(440pt, avail.width))
    let img-node = if req-w != none {
      let target-w = calc.min(req-w, max-w)
      if req-h != none {
        let target-h = if req-w > 0pt { req-h * (target-w / req-w) } else { req-h }
        image(img-path, width: target-w, height: target-h, fit: "contain")
      } else {
        image(img-path, width: target-w, fit: "contain")
      }
    } else {
      let nat = measure(image(img-path))
      let target-w = calc.min(nat.width, max-w)
      if req-h != none {
        let target-h = if nat.width > 0pt { req-h * (target-w / nat.width) } else { req-h }
        image(img-path, width: target-w, height: target-h, fit: "contain")
      } else {
        image(img-path, width: target-w, fit: "contain")
      }
    }
    let img-sz = measure(img-node)
    let box-w = calc.min(max-w, calc.max(img-sz.width, 60pt))
    let media-align = if img-sz.width < 60pt { center } else { alignment }
    box(width: box-w, stack(
      dir: ttb,
      spacing: 4pt,
      align(media-align, img-node),
      if caption != none and caption != "" {
        align(center, {
          set par(justify: false, leading: 0.55em)
          text(size: 8.5pt, fill: rgb("#475569"))[#caption]
        })
      },
    ))
  })))
}

#let docfabric-handbook(
  template: "technical_handbook",
  paper: "a4",
  include-cover: false,
  cover-title: "",
  cover-subtitle: "",
  cover-logo: none,
  cover-image: none,
  cover-footer: "",
  cover-date: "",
  accent-color: "",
  locale: "zh",
  include-toc: false,
  toc-depth: 3,
  number-sections: false,
  header-text: "",
  footer-text: "",
  body,
) = {
  let tpl = if template == "executive_report" or template == "compact_print" {
    template
  } else {
    "technical_handbook"
  }
  let default-accent = if tpl == "executive_report" {
    rgb("#0F766E")
  } else if tpl == "compact_print" {
    rgb("#334155")
  } else {
    rgb("#1D4ED8")
  }
  let accent = if accent-color != "" { rgb(accent-color) } else { default-accent }

  df-theme.update((template: tpl, accent: accent))

  // Single sans-serif CJK body font stack (思源黑体 = Noto Sans CJK SC; never mix Serif).
  // For non-CJK locales (e.g. English), place proportional Latin fonts before CJK so
  // curly quotes (' " ") and dashes render with Latin metrics instead of wide CJK glyphs.
  let is-cjk = locale == "zh" or locale == "ja" or locale == "ko"
  let body-fonts = if is-cjk {
    ("Noto Sans CJK SC", "DejaVu Sans")
  } else {
    ("DejaVu Sans", "Helvetica Neue", "Arial", "Noto Sans CJK SC", "PingFang SC")
  }
  let heading-fonts = if tpl == "executive_report" {
    if is-cjk {
      ("Noto Serif CJK SC", "Songti SC", "STSong", "Hiragino Mincho ProN", "Noto Sans CJK SC", "DejaVu Sans")
    } else {
      ("DejaVu Serif", "Georgia", "Noto Serif CJK SC", "Songti SC", "Noto Sans CJK SC", "DejaVu Sans")
    }
  } else {
    body-fonts
  }
  let mono-fonts = ("JetBrains Mono", "DejaVu Sans Mono", "Noto Sans Mono CJK SC", "Noto Sans CJK SC")

  let is-exec = tpl == "executive_report"
  let is-compact = tpl == "compact_print"

  let page-margin = if is-compact {
    (top: 16mm, bottom: 16mm, left: 15mm, right: 15mm)
  } else if is-exec {
    (top: 24mm, bottom: 24mm, left: 25mm, right: 25mm)
  } else {
    (top: 22mm, bottom: 22mm, left: 22mm, right: 22mm)
  }

  let body-size = if is-compact { 9.5pt } else { 10.5pt }
  let body-leading = if is-compact { 0.72em } else if is-exec { 0.9em } else { 0.85em }
  let body-spacing = if is-compact { 0.9em } else if is-exec { 1.25em } else { 1.2em }

  set document(title: cover-title)
  set text(font: body-fonts, size: body-size, fill: rgb("#0F172A"), lang: locale, cjk-latin-spacing: auto)
  // Technical Handbook default: 10.5pt + 0.85em leading gives ~16.62pt baseline distance (~1.58x)
  // with Noto Sans CJK SC; combined with 22mm side margins on A4 (166mm / 470.55pt width) this caps lines at <=44 Hanzi.
  set par(leading: body-leading, spacing: body-spacing, justify: true)
  // 3-layer cyclic list markers / numberings aligned with ADR-067 §D2.
  // Use vector shapes sized in em rather than CJK full-width Unicode glyphs (●/○/■)
  // so bullet markers stay compact and optically balanced across CJK & Latin fonts.
  set list(marker: (
    box(height: 0.76em, align(horizon, circle(radius: 0.17em, fill: rgb("#0F172A")))),
    box(height: 0.76em, align(horizon, circle(radius: 0.17em, stroke: 0.75pt + rgb("#0F172A")))),
    box(height: 0.76em, align(horizon, square(size: 0.29em, fill: rgb("#0F172A")))),
  ))
  set enum(
    full: true,
    numbering: (..nums) => {
      let pos = nums.pos()
      let depth = calc.rem(pos.len() - 1, 3)
      let val = pos.last()
      if depth == 1 {
        numbering("a.", val)
      } else if depth == 2 {
        numbering("i.", val)
      } else {
        numbering("1.", val)
      }
    },
  )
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
    set text(font: heading-fonts, weight: "bold", fill: rgb("#0F172A"))
    let sz = if is-compact {
      if it.level == 1 { 14.5pt } else if it.level == 2 { 12pt } else if it.level == 3 { 10.8pt } else if it.level == 4 { 10pt } else { 9.5pt }
    } else if is-exec {
      if it.level == 1 { 18.5pt } else if it.level == 2 { 14.5pt } else if it.level == 3 { 12pt } else if it.level == 4 { 11pt } else { 10.5pt }
    } else {
      if it.level == 1 { 17.5pt } else if it.level == 2 { 14pt } else if it.level == 3 { 12pt } else if it.level == 4 { 11pt } else { 10.5pt }
    }
    set text(size: sz)
    let before-v = if is-compact {
      if it.level == 1 { 1.45em } else if it.level == 2 { 1.25em } else { 1.1em }
    } else {
      if it.level == 1 { 1.9em } else if it.level == 2 { 1.65em } else if it.level == 3 { 1.45em } else { 1.35em }
    }
    let after-v = if is-compact {
      if it.level == 1 { 0.85em } else if it.level == 2 { 0.75em } else { 0.7em }
    } else {
      if it.level == 1 { if is-exec { 1.25em } else { 1.15em } } else if it.level == 2 { 1.0em } else if it.level == 3 { 0.95em } else { 0.9em }
    }
    if is-exec and it.level == 1 {
      block(
        width: 100%,
        above: before-v,
        below: after-v,
        sticky: true,
        inset: (bottom: 5pt),
        stroke: (bottom: 0.8pt + accent.lighten(45%)),
        it,
      )
    } else {
      block(
        width: 100%,
        above: before-v,
        below: after-v,
        sticky: true,
        it,
      )
    }
  }

  show outline.entry: it => {
    let is-top = it.level == 1
    let sp-above = if is-compact {
      if is-top { 0.75em } else { 0.45em }
    } else {
      if is-top { 1.05em } else { 0.6em }
    }
    let sp-below = if is-compact {
      if is-top { 0.45em } else { 0.4em }
    } else {
      if is-top { 0.65em } else { 0.55em }
    }
    block(width: 100%, above: sp-above, below: sp-below, {
      if is-top {
        set text(weight: "semibold")
        it
      } else {
        it
      }
    })
  }

  show table: set text(size: if is-compact { 8.5pt } else { 9.5pt })
  show link: set text(fill: accent)
  show raw.where(block: false): set text(font: mono-fonts, size: if is-compact { 8pt } else { 8.8pt })
  show raw.where(block: false): box.with(
    fill: if is-compact { rgb("#F8FAFC") } else { rgb("#F1F5F9") },
    inset: (x: 3pt, y: 0pt),
    outset: (y: 2pt),
    radius: 2pt,
  )

  set page(
    paper: paper,
    margin: page-margin,
  )

  if include-cover {
    let cover-margin = if is-compact {
      (top: 18mm, bottom: 18mm, left: 16mm, right: 16mm)
    } else if is-exec {
      (top: 26mm, bottom: 24mm, left: 25mm, right: 25mm)
    } else {
      (top: 28mm, bottom: 24mm, left: 22mm, right: 22mm)
    }
    let render-cover-footer = {
      if cover-footer != "" or cover-date != "" {
        line(length: 100%, stroke: if is-exec { 1pt + accent } else { 0.6pt + rgb("#CBD5E1") })
        v(8pt)
        grid(
          columns: (1fr, auto),
          align: (left, right),
          text(size: 9pt, fill: rgb("#64748B"))[#cover-footer],
          if cover-date != "" {
            text(size: 9pt, fill: rgb("#64748B"))[#cover-date]
          },
        )
      }
    }

    page(
      header: none,
      footer: none,
      margin: cover-margin,
    )[
      #if is-exec [
        // Executive Report: full-width top accent rule, optional logo, formal serif title + adaptive hero image
        #line(length: 100%, stroke: 3pt + accent)
        #if cover-image == none [
          #v(0.3fr)
        ] else [
          #v(20pt)
        ]
        #if cover-logo != none [
          #box(height: 16mm, image(cover-logo, fit: "contain"))
          #v(18pt)
        ]
        #text(font: heading-fonts, size: 27pt, weight: "bold", fill: rgb("#0F172A"))[#cover-title]
        #if cover-subtitle != "" [
          #v(10pt)
          #text(size: 13pt, fill: rgb("#475569"))[#cover-subtitle]
        ]
        #v(14pt)
        #box(width: 64pt, height: 2.5pt, fill: accent)
        #if cover-image != none [
          #v(22pt)
          #df-cover-image-frame(cover-image, 105mm)
        ]
        #v(1fr)
        #render-cover-footer
      ] else if is-compact [
        // Compact Print: ink-saving left-bar header block + adaptive hero image
        #if cover-image == none [
          #v(0.2fr)
        ]
        #block(
          width: 100%,
          inset: (left: 12pt, top: 2pt, bottom: 2pt),
          stroke: (left: 3.5pt + accent),
          [
            #if cover-logo != none [
              #box(height: 13mm, image(cover-logo, fit: "contain"))
              #v(10pt)
            ]
            #text(size: 21pt, weight: "bold", fill: rgb("#0F172A"))[#cover-title]
            #if cover-subtitle != "" [
              #v(6pt)
              #text(size: 11.5pt, fill: rgb("#475569"))[#cover-subtitle]
            ]
          ],
        )
        #if cover-image != none [
          #v(18pt)
          #df-cover-image-frame(cover-image, 75mm)
        ]
        #v(1fr)
        #render-cover-footer
      ] else [
        // Technical Handbook (default): modern left-aligned cover + adaptive hero image
        #if cover-image == none [
          #v(0.28fr)
        ]
        #box(width: 48pt, height: 4pt, fill: accent, radius: 2pt)
        #v(18pt)
        #if cover-logo != none [
          #box(height: 16mm, image(cover-logo, fit: "contain"))
          #v(16pt)
        ]
        #text(size: 25pt, weight: "bold", fill: rgb("#0F172A"))[#cover-title]
        #if cover-subtitle != "" [
          #v(8pt)
          #text(size: 13pt, fill: rgb("#475569"))[#cover-subtitle]
        ]
        #if cover-image != none [
          #v(22pt)
          #df-cover-image-frame(cover-image, 95mm)
        ]
        #v(1fr)
        #render-cover-footer
      ]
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
    margin: page-margin,
    header: context [
      #if effective-header != "" [
        #set text(size: if is-compact { 8pt } else { 8.5pt }, fill: rgb("#64748B"))
        #if is-exec [
          #grid(
            columns: (1fr, auto),
            align: (left + horizon, right + horizon),
            effective-header,
            box(baseline: -0.5pt, circle(radius: 2.3pt, fill: accent)),
          )
        ] else [
          #align(left, effective-header)
        ]
        #v(-6pt)
        #line(length: 100%, stroke: 0.4pt + rgb("#E2E8F0"))
      ]
    ],
    footer: context [
      #set text(size: if is-compact { 8pt } else { 8.5pt }, fill: rgb("#64748B"))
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
      title: text(font: heading-fonts, size: if is-compact { 13pt } else { 15pt }, weight: "bold", fill: rgb("#0F172A"))[#toc-title],
      depth: toc-depth,
      indent: auto,
    )
    pagebreak(weak: true)
  }

  body
}
