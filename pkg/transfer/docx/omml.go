package docx

import (
	"errors"
	"fmt"
	"strings"
	"unicode"
)

// ErrUnsupportedLaTeX indicates the formula contains macros or constructs outside
// DocFabric's pure-Go OMML subset and must degrade safely to a monospace box.
var ErrUnsupportedLaTeX = errors.New("transfer/docx: latex formula exceeds supported OMML subset")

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
	"hat":   "\u0302",
	"bar":   "\u0304",
	"vec":   "\u20d7",
	"tilde": "\u0303",
	"dot":   "\u0307",
}

var textStyleMacros = map[string]string{
	"text":   "p",
	"mathrm": "p",
	"textrm": "p",
	"mathbf": "b",
	"textbf": "b",
	"mathit": "i",
}

// LatexToOMML converts a bounded LaTeX math expression into an Office MathML
// (<m:oMath> or <m:oMathPara><m:oMath>...</m:oMath></m:oMathPara>) fragment.
// Complex or unknown macros return ErrUnsupportedLaTeX so callers can safely
// degrade to a monospace code box and emit a structured warning.
func LatexToOMML(latex string, displayMode bool) (string, error) {
	return LatexToOMMLAligned(latex, displayMode, "")
}

// LatexToOMMLAligned converts a bounded LaTeX math expression into Office MathML
// and emits <m:oMathParaPr><m:jc m:val="..."/></m:oMathParaPr> for explicit
// left/right display alignment so Word/WPS honor formula alignment.
func LatexToOMMLAligned(latex string, displayMode bool, align string) (string, error) {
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
		inner.WriteString(n.toOMML())
	}
	omath := `<m:oMath>` + inner.String() + `</m:oMath>`
	if displayMode {
		switch align {
		case "left", "right":
			return `<m:oMathPara><m:oMathParaPr><m:jc m:val="` + align + `"/></m:oMathParaPr>` + omath + `</m:oMathPara>`, nil
		default:
			return `<m:oMathPara>` + omath + `</m:oMathPara>`, nil
		}
	}
	return omath, nil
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
				// Multi-line alignment / matrices (\\) exceed the base OMML subset.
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

type ommlNode interface {
	toOMML() string
}

type ommlSeq []ommlNode

func (s ommlSeq) toOMML() string {
	var b strings.Builder
	for _, n := range s {
		b.WriteString(n.toOMML())
	}
	return b.String()
}

type ommlRun struct {
	text   string
	normal bool
	style  string // "", "p", "b", "i"
}

func (r ommlRun) toOMML() string {
	if r.text == "" {
		return ""
	}
	var b strings.Builder
	b.WriteString(`<m:r>`)
	if r.normal || r.style != "" {
		b.WriteString(`<m:rPr>`)
		if r.normal {
			b.WriteString(`<m:nor/>`)
		}
		if r.style != "" {
			fmt.Fprintf(&b, `<m:sty m:val="%s"/>`, r.style)
		}
		b.WriteString(`</m:rPr>`)
	}
	fmt.Fprintf(&b, `<m:t xml:space="preserve">%s</m:t></m:r>`, xmlEscapeText(r.text))
	return b.String()
}

type ommlFrac struct {
	num ommlNode
	den ommlNode
}

func (f ommlFrac) toOMML() string {
	return fmt.Sprintf(`<m:f><m:num>%s</m:num><m:den>%s</m:den></m:f>`, f.num.toOMML(), f.den.toOMML())
}

type ommlRad struct {
	deg  ommlNode
	base ommlNode
}

func (r ommlRad) toOMML() string {
	if r.deg == nil {
		return fmt.Sprintf(`<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e>%s</m:e></m:rad>`, r.base.toOMML())
	}
	return fmt.Sprintf(`<m:rad><m:deg>%s</m:deg><m:e>%s</m:e></m:rad>`, r.deg.toOMML(), r.base.toOMML())
}

type ommlScript struct {
	base ommlNode
	sub  ommlNode
	sup  ommlNode
}

func (s ommlScript) toOMML() string {
	switch {
	case s.sub != nil && s.sup != nil:
		return fmt.Sprintf(`<m:sSubSup><m:e>%s</m:e><m:sub>%s</m:sub><m:sup>%s</m:sup></m:sSubSup>`,
			s.base.toOMML(), s.sub.toOMML(), s.sup.toOMML())
	case s.sub != nil:
		return fmt.Sprintf(`<m:sSub><m:e>%s</m:e><m:sub>%s</m:sub></m:sSub>`,
			s.base.toOMML(), s.sub.toOMML())
	case s.sup != nil:
		return fmt.Sprintf(`<m:sSup><m:e>%s</m:e><m:sup>%s</m:sup></m:sSup>`,
			s.base.toOMML(), s.sup.toOMML())
	default:
		return s.base.toOMML()
	}
}

type ommlNary struct {
	chr  string
	sub  ommlNode
	sup  ommlNode
	body ommlNode
}

func (n ommlNary) toOMML() string {
	var b strings.Builder
	b.WriteString(`<m:nary><m:naryPr>`)
	fmt.Fprintf(&b, `<m:chr m:val="%s"/><m:limLoc m:val="subSup"/>`, xmlEscapeAttr(n.chr))
	if n.sub == nil {
		b.WriteString(`<m:subHide m:val="1"/>`)
	}
	if n.sup == nil {
		b.WriteString(`<m:supHide m:val="1"/>`)
	}
	b.WriteString(`</m:naryPr>`)
	if n.sub != nil {
		fmt.Fprintf(&b, `<m:sub>%s</m:sub>`, n.sub.toOMML())
	} else {
		b.WriteString(`<m:sub/>`)
	}
	if n.sup != nil {
		fmt.Fprintf(&b, `<m:sup>%s</m:sup>`, n.sup.toOMML())
	} else {
		b.WriteString(`<m:sup/>`)
	}
	if n.body != nil {
		fmt.Fprintf(&b, `<m:e>%s</m:e>`, n.body.toOMML())
	} else {
		b.WriteString(`<m:e/>`)
	}
	b.WriteString(`</m:nary>`)
	return b.String()
}

type ommlLimLow struct {
	base ommlNode
	lim  ommlNode
}

func (l ommlLimLow) toOMML() string {
	return fmt.Sprintf(`<m:limLow><m:e>%s</m:e><m:lim>%s</m:lim></m:limLow>`, l.base.toOMML(), l.lim.toOMML())
}

type ommlDelim struct {
	beg  string
	end  string
	body ommlNode
}

func (d ommlDelim) toOMML() string {
	return fmt.Sprintf(`<m:d><m:dPr><m:begChr m:val="%s"/><m:endChr m:val="%s"/></m:dPr><m:e>%s</m:e></m:d>`,
		xmlEscapeAttr(d.beg), xmlEscapeAttr(d.end), d.body.toOMML())
}

type ommlAccent struct {
	chr  string
	base ommlNode
}

func (a ommlAccent) toOMML() string {
	return fmt.Sprintf(`<m:acc><m:accPr><m:chr m:val="%s"/></m:accPr><m:e>%s</m:e></m:acc>`,
		xmlEscapeAttr(a.chr), a.base.toOMML())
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

func (p *latexParser) parseSeq(stopAt string) (ommlSeq, error) {
	var seq ommlSeq
	for {
		tok, ok := p.peek()
		if !ok {
			if stopAt != "" {
				return nil, ErrUnsupportedLaTeX
			}
			return seq, nil
		}
		if stopAt == "}" && tok.kind == tokRBrace {
			p.next()
			return seq, nil
		}
		if stopAt == "]" && tok.kind == tokRBrack {
			p.next()
			return seq, nil
		}
		if stopAt == "right" && tok.kind == tokCmd && tok.val == "right" {
			return seq, nil
		}
		if tok.kind == tokRBrace {
			return nil, ErrUnsupportedLaTeX
		}
		node, err := p.parseItem()
		if err != nil {
			return nil, err
		}
		seq = append(seq, node)
	}
}

func (p *latexParser) parseItem() (ommlNode, error) {
	tok, ok := p.peek()
	if !ok {
		return nil, ErrUnsupportedLaTeX
	}

	if tok.kind == tokCmd {
		if naryChr, isNary := naryOperators[tok.val]; isNary {
			p.next()
			sub, sup, err := p.parseOptionalScripts()
			if err != nil {
				return nil, err
			}
			return ommlNary{chr: naryChr, sub: sub, sup: sup}, nil
		}
		if tok.val == "lim" {
			p.next()
			sub, sup, err := p.parseOptionalScripts()
			if err != nil {
				return nil, err
			}
			base := ommlNode(ommlRun{text: "lim", normal: true, style: "p"})
			if sup != nil {
				base = ommlScript{base: base, sup: sup}
			}
			if sub != nil {
				return ommlLimLow{base: base, lim: sub}, nil
			}
			return base, nil
		}
	}

	atom, err := p.parseAtom()
	if err != nil {
		return nil, err
	}
	sub, sup, err := p.parseOptionalScripts()
	if err != nil {
		return nil, err
	}
	if sub != nil || sup != nil {
		return ommlScript{base: atom, sub: sub, sup: sup}, nil
	}
	return atom, nil
}

func (p *latexParser) parseOptionalScripts() (ommlNode, ommlNode, error) {
	var sub, sup ommlNode
	for {
		tok, ok := p.peek()
		if !ok {
			break
		}
		if tok.kind == tokSub && sub == nil {
			p.next()
			arg, err := p.parseAtom()
			if err != nil {
				return nil, nil, err
			}
			sub = arg
			continue
		}
		if tok.kind == tokSup && sup == nil {
			p.next()
			arg, err := p.parseAtom()
			if err != nil {
				return nil, nil, err
			}
			sup = arg
			continue
		}
		break
	}
	return sub, sup, nil
}

func (p *latexParser) parseAtom() (ommlNode, error) {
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
		return seq, nil
	case tokLBrack:
		return ommlRun{text: "["}, nil
	case tokRBrack:
		return ommlRun{text: "]"}, nil
	case tokText:
		return ommlRun{text: tok.val}, nil
	case tokCmd:
		return p.parseCommand(tok.val)
	default:
		return nil, ErrUnsupportedLaTeX
	}
}

func (p *latexParser) parseCommand(cmd string) (ommlNode, error) {
	switch cmd {
	case "frac", "dfrac", "tfrac":
		num, err := p.parseAtom()
		if err != nil {
			return nil, err
		}
		den, err := p.parseAtom()
		if err != nil {
			return nil, err
		}
		return ommlFrac{num: num, den: den}, nil

	case "sqrt":
		var deg ommlNode
		if nxt, ok := p.peek(); ok && nxt.kind == tokLBrack {
			p.next()
			seq, err := p.parseSeq("]")
			if err != nil {
				return nil, err
			}
			deg = seq
		}
		base, err := p.parseAtom()
		if err != nil {
			return nil, err
		}
		return ommlRad{deg: deg, base: base}, nil

	case "left":
		beg, err := p.parseDelimiterChar()
		if err != nil {
			return nil, err
		}
		body, err := p.parseSeq("right")
		if err != nil {
			return nil, err
		}
		rt, ok := p.next()
		if !ok || rt.kind != tokCmd || rt.val != "right" {
			return nil, ErrUnsupportedLaTeX
		}
		end, err := p.parseDelimiterChar()
		if err != nil {
			return nil, err
		}
		return ommlDelim{beg: beg, end: end, body: body}, nil

	case "right":
		return nil, ErrUnsupportedLaTeX
	}

	if sty, ok := textStyleMacros[cmd]; ok {
		txt, err := p.parseRawBraceText()
		if err != nil {
			return nil, err
		}
		return ommlRun{text: txt, normal: true, style: sty}, nil
	}

	if acc, ok := accentChars[cmd]; ok {
		base, err := p.parseAtom()
		if err != nil {
			return nil, err
		}
		return ommlAccent{chr: acc, base: base}, nil
	}

	if namedFunctions[cmd] {
		return ommlRun{text: cmd, normal: true, style: "p"}, nil
	}

	if sym, ok := greekAndSymbolMap[cmd]; ok {
		return ommlRun{text: sym}, nil
	}

	// Reject any unknown LaTeX command so callers degrade safely with a warning.
	return nil, ErrUnsupportedLaTeX
}

func (p *latexParser) parseDelimiterChar() (string, error) {
	tok, ok := p.next()
	if !ok {
		return "", ErrUnsupportedLaTeX
	}
	if tok.kind == tokText {
		if tok.val == "." {
			return "", nil
		}
		if tok.val == "(" || tok.val == ")" || tok.val == "|" {
			return tok.val, nil
		}
		return "", ErrUnsupportedLaTeX
	}
	if tok.kind == tokLBrack || tok.kind == tokRBrack {
		return tok.val, nil
	}
	if tok.kind == tokCmd {
		switch tok.val {
		case "{", "}":
			return tok.val, nil
		case "langle":
			return "⟨", nil
		case "rangle":
			return "⟩", nil
		case "lvert", "rvert":
			return "|", nil
		case "lVert", "rVert":
			return "‖", nil
		}
	}
	return "", ErrUnsupportedLaTeX
}

func (p *latexParser) parseRawBraceText() (string, error) {
	tok, ok := p.next()
	if !ok || tok.kind != tokLBrace {
		return "", ErrUnsupportedLaTeX
	}
	var b strings.Builder
	depth := 1
	for depth > 0 {
		t, ok := p.next()
		if !ok {
			return "", ErrUnsupportedLaTeX
		}
		if t.kind == tokLBrace {
			depth++
			if depth > 1 {
				b.WriteByte('{')
			}
			continue
		}
		if t.kind == tokRBrace {
			depth--
			if depth > 0 {
				b.WriteByte('}')
			}
			continue
		}
		if t.spaceBefore && b.Len() > 0 {
			b.WriteByte(' ')
		}
		switch t.kind {
		case tokText, tokLBrack, tokRBrack:
			b.WriteString(t.val)
		case tokCmd:
			if sym, ok := greekAndSymbolMap[t.val]; ok {
				b.WriteString(sym)
			} else {
				return "", ErrUnsupportedLaTeX
			}
		default:
			b.WriteString(t.val)
		}
	}
	return b.String(), nil
}
