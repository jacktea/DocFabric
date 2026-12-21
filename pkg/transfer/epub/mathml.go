package epub

import (
	"errors"
	"fmt"
	"strings"
	"unicode"
)

// ErrUnsupportedLaTeX indicates the formula contains macros or constructs outside
// DocFabric's pure-Go MathML subset and must degrade safely to a code box.
var ErrUnsupportedLaTeX = errors.New("transfer/epub: latex formula exceeds supported MathML subset")

var greekAndSymbolMap = map[string]string{
	// Lowercase Greek
	"alpha": "α", "beta": "β", "gamma": "γ", "delta": "δ", "epsilon": "ϵ",
	"varepsilon": "ε", "zeta": "ζ", "eta": "η", "theta": "θ", "vartheta": "ϑ",
	"iota": "ι", "kappa": "κ", "lambda": "λ", "mu": "μ", "nu": "ν",
	"xi": "ξ", "pi": "π", "varpi": "ϖ", "rho": "ρ", "varrho": "ϱ",
	"sigma": "σ", "varsigma": "ς", "tau": "τ", "upsilon": "υ", "phi": "ϕ",
	"varphi": "φ", "chi": "χ", "psi": "ψ", "omega": "ω",
	// Uppercase Greek
	"Gamma": "Γ", "Delta": "Δ", "Theta": "Θ", "Lambda": "Λ", "Xi": "Ξ",
	"Pi": "Π", "Sigma": "Σ", "Upsilon": "Υ", "Phi": "Φ", "Psi": "Ψ", "Omega": "Ω",
	// Operators & relations
	"times": "×", "div": "÷", "cdot": "⋅", "pm": "±", "mp": "∓",
	"ast": "∗", "star": "⋆", "circ": "∘", "bullet": "•",
	"leq": "≤", "le": "≤", "geq": "≥", "ge": "≥", "neq": "≠", "ne": "≠",
	"approx": "≈", "equiv": "≡", "sim": "∼", "simeq": "≃", "cong": "≅",
	"propto": "∝", "ll": "≪", "gg": "≫", "perp": "⊥", "parallel": "∥",
	// Set & logic
	"in": "∈", "notin": "∉", "ni": "∋",
	"subset": "⊂", "subseteq": "⊆", "supset": "⊃", "supseteq": "⊇",
	"cup": "∪", "cap": "∩", "emptyset": "∅", "varnothing": "∅",
	"forall": "∀", "exists": "∃", "nexists": "∄", "neg": "¬", "lnot": "¬",
	"land": "∧", "wedge": "∧", "lor": "∨", "vee": "∨",
	// Calculus & misc
	"infty": "∞", "partial": "∂", "nabla": "∇", "hbar": "ℏ", "ell": "ℓ",
	"aleph": "ℵ", "Re": "ℜ", "Im": "ℑ", "wp": "℘", "angle": "∠", "degree": "°",
	"prime": "′", "dots": "…", "ldots": "…", "cdots": "⋯", "vdots": "⋮", "ddots": "⋱",
	// Arrows
	"to": "→", "rightarrow": "→", "leftarrow": "←", "leftrightarrow": "↔",
	"Rightarrow": "⇒", "Leftarrow": "⇐", "Leftrightarrow": "⇔",
	"mapsto": "↦", "uparrow": "↑", "downarrow": "↓",
	// Escaped literal delimiters
	"{": "{", "}": "}", "%": "%", "&": "&", "$": "$", "#": "#", "_": "_",
	",": " ", ";": " ", " ": " ", "quad": "  ", "qquad": "    ",
}

var naryOperators = map[string]string{
	"sum":  "∑",
	"prod": "∏",
	"int":  "∫",
	"iint": "∬",
	"oint": "∮",
}

var namedFunctions = map[string]bool{
	"sin": true, "cos": true, "tan": true, "cot": true, "sec": true, "csc": true,
	"arcsin": true, "arccos": true, "arctan": true,
	"sinh": true, "cosh": true, "tanh": true,
	"log": true, "ln": true, "lg": true, "exp": true,
	"max": true, "min": true, "sup": true, "inf": true, "det": true, "gcd": true, "arg": true, "deg": true,
}

var accentChars = map[string]string{
	"hat":   "^",
	"bar":   "¯",
	"vec":   "→",
	"tilde": "~",
	"dot":   "˙",
}

var textStyleMacros = map[string]string{
	"text":   "normal",
	"mathrm": "normal",
	"textrm": "normal",
	"mathbf": "bold",
	"textbf": "bold",
	"mathit": "italic",
}

// LatexToMathML converts a bounded LaTeX expression into EPUB 3 compatible
// MathML (<math xmlns="http://www.w3.org/1998/Math/MathML" ...>).
// Complex or unknown macros return ErrUnsupportedLaTeX for safe fallback.
func LatexToMathML(latex string, displayMode bool) (string, error) {
	trimmed := strings.TrimSpace(latex)
	if trimmed == "" {
		return "", ErrUnsupportedLaTeX
	}
	tokens, err := tokenizeLatex(trimmed)
	if err != nil {
		return "", err
	}
	p := &latexParser{tokens: tokens}
	nodes, err := p.parseSeq("")
	if err != nil {
		return "", err
	}
	if p.pos < len(p.tokens) {
		return "", ErrUnsupportedLaTeX
	}
	var inner strings.Builder
	for _, n := range nodes {
		inner.WriteString(n.toMathML())
	}
	displayAttr := "inline"
	if displayMode {
		displayAttr = "block"
	}
	return fmt.Sprintf(`<math xmlns="http://www.w3.org/1998/Math/MathML" display="%s"><mrow>%s</mrow></math>`, displayAttr, inner.String()), nil
}

type tokKind int

const (
	tokText tokKind = iota
	tokCmd
	tokLBrace
	tokRBrace
	tokLBrack
	tokRBrack
	tokSup
	tokSub
)

type token struct {
	kind        tokKind
	val         string
	spaceBefore bool
}

func tokenizeLatex(s string) ([]token, error) {
	var tokens []token
	runes := []rune(s)
	i := 0
	hadSpace := false
	for i < len(runes) {
		r := runes[i]
		if unicode.IsSpace(r) {
			hadSpace = true
			i++
			continue
		}
		sb := hadSpace
		hadSpace = false
		switch r {
		case '\\':
			if i+1 >= len(runes) {
				return nil, ErrUnsupportedLaTeX
			}
			next := runes[i+1]
			if next == '\\' {
				return nil, ErrUnsupportedLaTeX
			}
			if unicode.IsLetter(next) {
				j := i + 1
				for j < len(runes) && unicode.IsLetter(runes[j]) {
					j++
				}
				cmd := string(runes[i+1 : j])
				if cmd == "begin" || cmd == "end" || cmd == "newcommand" || cmd == "def" {
					return nil, ErrUnsupportedLaTeX
				}
				tokens = append(tokens, token{kind: tokCmd, val: cmd, spaceBefore: sb})
				i = j
			} else {
				tokens = append(tokens, token{kind: tokCmd, val: string(next), spaceBefore: sb})
				i += 2
			}
		case '{':
			tokens = append(tokens, token{kind: tokLBrace, val: "{", spaceBefore: sb})
			i++
		case '}':
			tokens = append(tokens, token{kind: tokRBrace, val: "}", spaceBefore: sb})
			i++
		case '[':
			tokens = append(tokens, token{kind: tokLBrack, val: "[", spaceBefore: sb})
			i++
		case ']':
			tokens = append(tokens, token{kind: tokRBrack, val: "]", spaceBefore: sb})
			i++
		case '^':
			tokens = append(tokens, token{kind: tokSup, val: "^", spaceBefore: sb})
			i++
		case '_':
			tokens = append(tokens, token{kind: tokSub, val: "_", spaceBefore: sb})
			i++
		case '&':
			return nil, ErrUnsupportedLaTeX
		default:
			tokens = append(tokens, token{kind: tokText, val: string(r), spaceBefore: sb})
			i++
		}
	}
	return tokens, nil
}

type mathNode interface {
	toMathML() string
}

type mathSeq []mathNode

func (s mathSeq) toMathML() string {
	var b strings.Builder
	for _, n := range s {
		b.WriteString(n.toMathML())
	}
	return b.String()
}

type mathLeaf struct {
	tag     string // "mi", "mn", "mo", "mtext"
	text    string
	variant string // "", "normal", "bold", "italic"
}

func (l mathLeaf) toMathML() string {
	if l.text == "" {
		return ""
	}
	if l.variant != "" {
		return fmt.Sprintf(`<%s mathvariant="%s">%s</%s>`, l.tag, l.variant, xmlEscapeText(l.text), l.tag)
	}
	return fmt.Sprintf(`<%s>%s</%s>`, l.tag, xmlEscapeText(l.text), l.tag)
}

type mathRow struct {
	children []mathNode
}

func (r mathRow) toMathML() string {
	var b strings.Builder
	b.WriteString(`<mrow>`)
	for _, c := range r.children {
		b.WriteString(c.toMathML())
	}
	b.WriteString(`</mrow>`)
	return b.String()
}

type mathFrac struct {
	num mathNode
	den mathNode
}

func (f mathFrac) toMathML() string {
	return fmt.Sprintf(`<mfrac><mrow>%s</mrow><mrow>%s</mrow></mfrac>`, f.num.toMathML(), f.den.toMathML())
}

type mathSqrt struct {
	deg  mathNode
	base mathNode
}

func (r mathSqrt) toMathML() string {
	if r.deg == nil {
		return fmt.Sprintf(`<msqrt><mrow>%s</mrow></msqrt>`, r.base.toMathML())
	}
	return fmt.Sprintf(`<mroot><mrow>%s</mrow><mrow>%s</mrow></mroot>`, r.base.toMathML(), r.deg.toMathML())
}

type mathScript struct {
	base mathNode
	sub  mathNode
	sup  mathNode
}

func (s mathScript) toMathML() string {
	switch {
	case s.sub != nil && s.sup != nil:
		return fmt.Sprintf(`<msubsup><mrow>%s</mrow><mrow>%s</mrow><mrow>%s</mrow></msubsup>`,
			s.base.toMathML(), s.sub.toMathML(), s.sup.toMathML())
	case s.sub != nil:
		return fmt.Sprintf(`<msub><mrow>%s</mrow><mrow>%s</mrow></msub>`,
			s.base.toMathML(), s.sub.toMathML())
	case s.sup != nil:
		return fmt.Sprintf(`<msup><mrow>%s</mrow><mrow>%s</mrow></msup>`,
			s.base.toMathML(), s.sup.toMathML())
	default:
		return s.base.toMathML()
	}
}

type mathNary struct {
	chr  string
	sub  mathNode
	sup  mathNode
	body mathNode
}

func (n mathNary) toMathML() string {
	op := mathLeaf{tag: "mo", text: n.chr}
	var head string
	switch {
	case n.sub != nil && n.sup != nil:
		head = fmt.Sprintf(`<munderover>%s<mrow>%s</mrow><mrow>%s</mrow></munderover>`,
			op.toMathML(), n.sub.toMathML(), n.sup.toMathML())
	case n.sub != nil:
		head = fmt.Sprintf(`<munder>%s<mrow>%s</mrow></munder>`,
			op.toMathML(), n.sub.toMathML())
	case n.sup != nil:
		head = fmt.Sprintf(`<mover>%s<mrow>%s</mrow></mover>`,
			op.toMathML(), n.sup.toMathML())
	default:
		head = op.toMathML()
	}
	if n.body != nil {
		return head + `<mrow>` + n.body.toMathML() + `</mrow>`
	}
	return head
}

type mathAccent struct {
	chr  string
	base mathNode
}

func (a mathAccent) toMathML() string {
	return fmt.Sprintf(`<mover accent="true"><mrow>%s</mrow><mo>%s</mo></mover>`, a.base.toMathML(), xmlEscapeText(a.chr))
}

type mathFenced struct {
	left  string
	right string
	body  mathNode
}

func (f mathFenced) toMathML() string {
	var b strings.Builder
	b.WriteString(`<mrow>`)
	if f.left != "" {
		fmt.Fprintf(&b, `<mo>%s</mo>`, xmlEscapeText(f.left))
	}
	b.WriteString(f.body.toMathML())
	if f.right != "" {
		fmt.Fprintf(&b, `<mo>%s</mo>`, xmlEscapeText(f.right))
	}
	b.WriteString(`</mrow>`)
	return b.String()
}

type latexParser struct {
	tokens []token
	pos    int
}

func (p *latexParser) peek() (token, bool) {
	if p.pos >= len(p.tokens) {
		return token{}, false
	}
	return p.tokens[p.pos], true
}

func (p *latexParser) next() (token, bool) {
	if p.pos >= len(p.tokens) {
		return token{}, false
	}
	t := p.tokens[p.pos]
	p.pos++
	return t, true
}

func (p *latexParser) parseSeq(stopCmd string) (mathSeq, error) {
	var nodes mathSeq
	for {
		tok, ok := p.peek()
		if !ok {
			if stopCmd != "" {
				return nil, ErrUnsupportedLaTeX
			}
			break
		}
		if tok.kind == tokRBrace {
			if stopCmd == "}" {
				p.next()
			}
			break
		}
		if stopCmd != "" && tok.kind == tokCmd && tok.val == stopCmd {
			p.next()
			break
		}
		if tok.kind == tokSup || tok.kind == tokSub {
			return nil, ErrUnsupportedLaTeX
		}
		n, err := p.parseAtomWithScripts()
		if err != nil {
			return nil, err
		}
		nodes = append(nodes, n)
	}
	return nodes, nil
}

func (p *latexParser) parseAtomWithScripts() (mathNode, error) {
	base, err := p.parseAtom()
	if err != nil {
		return nil, err
	}
	var sub, sup mathNode
	for {
		tok, ok := p.peek()
		if !ok {
			break
		}
		if tok.kind == tokSub {
			if sub != nil {
				return nil, ErrUnsupportedLaTeX
			}
			p.next()
			sub, err = p.parseGroupOrAtom()
			if err != nil {
				return nil, err
			}
			continue
		}
		if tok.kind == tokSup {
			if sup != nil {
				return nil, ErrUnsupportedLaTeX
			}
			p.next()
			sup, err = p.parseGroupOrAtom()
			if err != nil {
				return nil, err
			}
			continue
		}
		break
	}
	if sub != nil || sup != nil {
		if nary, ok := base.(mathNary); ok && nary.sub == nil && nary.sup == nil && nary.body == nil {
			nary.sub = sub
			nary.sup = sup
			return nary, nil
		}
		return mathScript{base: base, sub: sub, sup: sup}, nil
	}
	return base, nil
}

func (p *latexParser) parseGroupOrAtom() (mathNode, error) {
	tok, ok := p.peek()
	if !ok {
		return nil, ErrUnsupportedLaTeX
	}
	if tok.kind == tokLBrace {
		p.next()
		seq, err := p.parseSeq("}")
		if err != nil {
			return nil, err
		}
		return mathRow{children: seq}, nil
	}
	return p.parseAtom()
}

func (p *latexParser) parseBracketGroup() (mathNode, bool, error) {
	tok, ok := p.peek()
	if !ok || tok.kind != tokLBrack {
		return nil, false, nil
	}
	p.next()
	var nodes mathSeq
	for {
		t, ok := p.peek()
		if !ok {
			return nil, false, ErrUnsupportedLaTeX
		}
		if t.kind == tokRBrack {
			p.next()
			return mathRow{children: nodes}, true, nil
		}
		n, err := p.parseAtomWithScripts()
		if err != nil {
			return nil, false, err
		}
		nodes = append(nodes, n)
	}
}

func (p *latexParser) parseAtom() (mathNode, error) {
	tok, ok := p.next()
	if !ok {
		return nil, ErrUnsupportedLaTeX
	}
	switch tok.kind {
	case tokLBrace:
		seq, err := p.parseSeq("}")
		if err != nil {
			return nil, err
		}
		return mathRow{children: seq}, nil
	case tokLBrack:
		return mathLeaf{tag: "mo", text: "["}, nil
	case tokRBrack:
		return mathLeaf{tag: "mo", text: "]"}, nil
	case tokText:
		var b strings.Builder
		b.WriteString(tok.val)
		first := []rune(tok.val)[0]
		if unicode.IsDigit(first) {
			for {
				nxt, ok := p.peek()
				if !ok || nxt.kind != tokText || nxt.spaceBefore {
					break
				}
				r := []rune(nxt.val)[0]
				if !unicode.IsDigit(r) && r != '.' {
					break
				}
				p.next()
				b.WriteString(nxt.val)
			}
			return mathLeaf{tag: "mn", text: b.String()}, nil
		}
		if unicode.IsLetter(first) {
			return mathLeaf{tag: "mi", text: b.String()}, nil
		}
		return mathLeaf{tag: "mo", text: b.String()}, nil
	case tokCmd:
		return p.parseCommand(tok.val)
	default:
		return nil, ErrUnsupportedLaTeX
	}
}

func (p *latexParser) parseCommand(cmd string) (mathNode, error) {
	switch cmd {
	case "frac", "dfrac", "tfrac":
		num, err := p.parseGroupOrAtom()
		if err != nil {
			return nil, err
		}
		den, err := p.parseGroupOrAtom()
		if err != nil {
			return nil, err
		}
		return mathFrac{num: num, den: den}, nil
	case "sqrt":
		deg, hasDeg, err := p.parseBracketGroup()
		if err != nil {
			return nil, err
		}
		base, err := p.parseGroupOrAtom()
		if err != nil {
			return nil, err
		}
		if hasDeg {
			return mathSqrt{deg: deg, base: base}, nil
		}
		return mathSqrt{base: base}, nil
	case "left":
		delim, err := p.parseDelimiter()
		if err != nil {
			return nil, err
		}
		body, err := p.parseSeq("right")
		if err != nil {
			return nil, err
		}
		rDelim, err := p.parseDelimiter()
		if err != nil {
			return nil, err
		}
		return mathFenced{left: delim, right: rDelim, body: mathRow{children: body}}, nil
	case "right":
		return nil, ErrUnsupportedLaTeX
	}

	if chr, ok := naryOperators[cmd]; ok {
		return mathNary{chr: chr}, nil
	}
	if acc, ok := accentChars[cmd]; ok {
		base, err := p.parseGroupOrAtom()
		if err != nil {
			return nil, err
		}
		return mathAccent{chr: acc, base: base}, nil
	}
	if style, ok := textStyleMacros[cmd]; ok {
		inner, err := p.parseGroupRawText()
		if err != nil {
			return nil, err
		}
		if cmd == "text" || cmd == "textrm" {
			return mathLeaf{tag: "mtext", text: inner}, nil
		}
		return mathLeaf{tag: "mi", text: inner, variant: style}, nil
	}
	if namedFunctions[cmd] {
		return mathLeaf{tag: "mi", text: cmd, variant: "normal"}, nil
	}
	if sym, ok := greekAndSymbolMap[cmd]; ok {
		if unicode.IsLetter([]rune(sym)[0]) {
			return mathLeaf{tag: "mi", text: sym}, nil
		}
		return mathLeaf{tag: "mo", text: sym}, nil
	}
	return nil, ErrUnsupportedLaTeX
}

func (p *latexParser) parseDelimiter() (string, error) {
	tok, ok := p.next()
	if !ok {
		return "", ErrUnsupportedLaTeX
	}
	switch tok.kind {
	case tokText:
		if tok.val == "." {
			return "", nil
		}
		return tok.val, nil
	case tokLBrack:
		return "[", nil
	case tokRBrack:
		return "]", nil
	case tokCmd:
		switch tok.val {
		case "{":
			return "{", nil
		case "}":
			return "}", nil
		case "|", "Vert":
			return "‖", nil
		case "langle":
			return "⟨", nil
		case "rangle":
			return "⟩", nil
		case "lfloor":
			return "⌊", nil
		case "rfloor":
			return "⌋", nil
		case "lceil":
			return "⌈", nil
		case "rceil":
			return "⌉", nil
		default:
			if sym, ok := greekAndSymbolMap[tok.val]; ok {
				return sym, nil
			}
		}
	}
	return "", ErrUnsupportedLaTeX
}

func (p *latexParser) parseGroupRawText() (string, error) {
	tok, ok := p.peek()
	if !ok {
		return "", ErrUnsupportedLaTeX
	}
	if tok.kind != tokLBrace {
		t, _ := p.next()
		return t.val, nil
	}
	p.next()
	var b strings.Builder
	depth := 1
	for depth > 0 {
		t, ok := p.next()
		if !ok {
			return "", ErrUnsupportedLaTeX
		}
		switch t.kind {
		case tokLBrace:
			depth++
			b.WriteByte('{')
		case tokRBrace:
			depth--
			if depth > 0 {
				b.WriteByte('}')
			}
		case tokCmd:
			if sym, ok := greekAndSymbolMap[t.val]; ok {
				b.WriteString(sym)
			} else {
				return "", ErrUnsupportedLaTeX
			}
		default:
			if t.spaceBefore && b.Len() > 0 {
				b.WriteByte(' ')
			}
			b.WriteString(t.val)
		}
	}
	return b.String(), nil
}
