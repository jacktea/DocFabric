package typst

import (
	"fmt"
	"strings"
	"unicode"
)

const maxMathLatexLen = 8192
const maxMathNestingDepth = 32

// unsupportedMathCommands contains TeX primitives, macro-definition commands,
// document/text-mode commands, and TikZ/graphics macros that mitex cannot render
// in math mode or that could break Typst eval.
var unsupportedMathCommands = map[string]bool{
	"def": true, "gdef": true, "edef": true, "xdef": true, "let": true,
	"newcommand": true, "renewcommand": true, "providecommand": true,
	"DeclareMathOperator": true, "newenvironment": true, "renewenvironment": true,
	"usepackage": true, "documentclass": true, "input": true, "include": true,
	"catcode": true, "makeatletter": true, "makeatother": true,
	"write": true, "read": true, "openin": true, "openout": true,
	"loop": true, "repeat": true, "expandafter": true, "csname": true, "endcsname": true,
	"tikz": true, "includegraphics": true, "href": true, "url": true,
	"footnote": true, "cite": true, "ref": true, "eqref": true, "label": true,
	"section": true, "subsection": true, "subsubsection": true, "chapter": true, "part": true,
	"figure": true, "table": true, "tabular": true, "itemize": true, "enumerate": true,
	"quote": true, "abstract": true, "verbatim": true, "lstinline": true,
}

var unsupportedMathEnvs = map[string]bool{
	"tikzpicture": true, "pgfpicture": true, "circuitikz": true, "pspicture": true,
	"algorithm": true, "algorithmic": true, "verbatim": true, "lstlisting": true,
	"minted": true, "figure": true, "table": true, "tabular": true,
	"itemize": true, "enumerate": true, "quote": true, "abstract": true,
	"document": true,
}

// supportedMathCommands covers mitex 0.2.7 standard LaTeX math symbols,
// operators, accents, delimiters, environments, and Typst built-in math names.
var supportedMathCommands = buildSupportedMathCommands()

func buildSupportedMathCommands() map[string]bool {
	words := []string{
		// Delimiters & spacing
		"left", "right", "middle", "big", "Big", "bigg", "Bigg",
		"bigl", "Bigl", "biggl", "Biggl", "bigr", "Bigr", "biggr", "Biggr",
		"bigm", "Bigm", "biggm", "Biggm",
		"lbrace", "rbrace", "lbrack", "rbrack", "lparen", "rparen",
		"langle", "rangle", "lceil", "rceil", "lfloor", "rfloor",
		"lgroup", "rgroup", "ulcorner", "urcorner", "llcorner", "lrcorner",
		"llbracket", "rrbracket", "vert", "Vert", "backslash",
		"quad", "qquad", "enspace", "hspace", "vspace",
		"thickspace", "medspace", "thinspace", "negthinspace", "negmedspace", "negthickspace",
		"nobreakspace", "newline", "phantom", "hphantom", "vphantom", "smash",
		// Environments
		"begin", "end",
		// Greek lowercase & uppercase
		"alpha", "beta", "gamma", "delta", "epsilon", "varepsilon", "zeta", "eta",
		"theta", "vartheta", "iota", "kappa", "varkappa", "lambda", "mu", "nu",
		"xi", "omicron", "pi", "varpi", "rho", "varrho", "sigma", "varsigma",
		"tau", "upsilon", "phi", "varphi", "chi", "psi", "omega", "varbeta", "digamma",
		"Alpha", "Beta", "Gamma", "Delta", "Epsilon", "Zeta", "Eta", "Theta",
		"Iota", "Kappa", "Lambda", "Mu", "Nu", "Xi", "Omicron", "Pi", "Rho",
		"Sigma", "Tau", "Upsilon", "Phi", "Chi", "Psi", "Omega",
		// Fractions, binomials, roots, limits, operators
		"frac", "dfrac", "tfrac", "cfrac", "over", "atop",
		"binom", "dbinom", "tbinom", "choose", "brace", "brack",
		"sqrt", "surd", "limits", "nolimits",
		"displaystyle", "textstyle", "scriptstyle", "scriptscriptstyle",
		"sum", "prod", "coprod", "int", "iint", "iiint", "oint", "oiint", "oiiint", "intop",
		"bigcup", "bigcap", "bigsqcup", "bigvee", "bigwedge", "bigoplus", "bigotimes", "bigodot", "biguplus", "bigcirc", "bigplus", "bigtimes", "bigdot",
		"sin", "cos", "tan", "cot", "sec", "csc", "arcsin", "arccos", "arctan",
		"sinh", "cosh", "tanh", "coth", "log", "ln", "lg", "exp",
		"lim", "limsup", "liminf", "sup", "inf", "max", "min", "arg", "det", "dim",
		"gcd", "hom", "ker", "Pr", "deg", "mod", "bmod", "pmod", "pod", "tg", "ctg",
		"operatorname", "operatornamewithlimits", "mathop", "mathbin", "mathrel", "mathopen", "mathclose", "mathpunct", "mathord", "mathinner",
		"stackrel", "overset", "underset", "substack", "subarray",
		// Accents & decorations
		"hat", "widehat", "tilde", "widetilde", "bar", "overline", "underline", "underbar",
		"vec", "dot", "ddot", "dddot", "ddddot", "acute", "grave", "breve", "check", "widecheck", "mathring",
		"overleftarrow", "overrightarrow", "overleftrightarrow", "overleftharpoon", "overrightharpoon",
		"overgroup", "undergroup", "overlinesegment",
		"cancel", "bcancel", "xcancel", "sout", "boxed",
		// Text & fonts & colors
		"text", "textbf", "textit", "textrm", "texttt", "textsf", "textmd", "textnormal", "textup", "emph",
		"mathrm", "mathbf", "mathit", "mathbb", "mathcal", "mathfrak", "mathsf", "mathtt", "mathscr", "mathnormal",
		"bm", "bold", "boldsymbol", "pmb", "Bbb", "hbox", "mbox", "fbox", "raisebox", "mathclap",
		"color", "textcolor", "colorbox",
		// Binary operators, relations, logic, set theory, arrows
		"times", "div", "cdot", "cdotp", "cdots", "ldots", "vdots", "ddots", "dots", "dotsb", "dotsc", "dotsi", "dotsm", "dotso", "mathellipsis",
		"pm", "mp", "ast", "star", "circ", "bullet", "sdot", "amalg", "wr",
		"oplus", "ominus", "otimes", "oslash", "odot", "uplus", "sqcap", "sqcup", "vee", "lor", "wedge", "land", "doublecap", "doublecup",
		"cap", "cup", "setminus", "smallsetminus", "ltimes", "rtimes", "bowtie", "Join", "intercal", "barwedge", "doublebarwedge", "veebar",
		"boxdot", "boxminus", "boxplus", "boxtimes",
		"leq", "le", "geq", "ge", "neq", "ne", "approx", "equiv", "sim", "simeq", "cong", "asymp", "propto",
		"ll", "gg", "lll", "llless", "ggg", "gggtr", "prec", "preceq", "succ", "succeq", "preccurlyeq", "succcurlyeq",
		"nleq", "ngeq", "nless", "ngtr", "ncong", "nsim", "nprec", "nsucc", "npreceq", "nsucceq",
		"lesssim", "gtrsim", "lessapprox", "gtrapprox", "lessdot", "gtrdot", "lessgtr", "gtrless", "lesseqgtr", "gtreqless",
		"subseteq", "supseteq", "subset", "supset", "subseteqq", "supseteqq", "subsetneq", "supsetneq", "subsetneqq", "supsetneqq",
		"nsubseteq", "nsupseteq", "sqsubset", "sqsubseteq", "sqsupset", "sqsupseteq",
		"in", "notin", "isin", "ni", "notni", "owns", "not",
		"forall", "exists", "exist", "nexists", "neg", "lnot", "top", "bot", "perp", "parallel", "nparallel", "shortparallel", "mid", "nmid", "models", "vdash", "vDash", "Vdash", "Vvdash", "nvdash", "nvDash", "nVdash", "nVDash", "dashv",
		"because", "therefore",
		"doteq", "doteqdot", "Doteq", "eqcirc", "circeq", "triangleq", "risingdotseq", "fallingdotseq",
		"coloneq", "coloneqq", "colonequals", "eqcolon", "eqqcolon", "Coloneq", "Coloneqq", "Eqcolon", "Eqqcolon", "vcentcolon", "ratio",
		// Arrows
		"to", "gets", "rightarrow", "leftarrow", "leftrightarrow", "Rightarrow", "Leftarrow", "Leftrightarrow",
		"longrightarrow", "longleftarrow", "longleftrightarrow", "Longrightarrow", "Longleftarrow", "Longleftrightarrow",
		"mapsto", "longmapsto", "implies", "impliedby", "iff", "leadsto",
		"uparrow", "downarrow", "updownarrow", "Uparrow", "Downarrow", "Updownarrow",
		"nearrow", "searrow", "swarrow", "nwarrow", "hookleftarrow", "hookrightarrow",
		"rightharpoonup", "rightharpoondown", "leftharpoonup", "leftharpoondown", "rightleftharpoons", "leftrightharpoons",
		"rightarrowtail", "leftarrowtail", "twoheadrightarrow", "twoheadleftarrow",
		"nleftarrow", "nrightarrow", "nleftrightarrow", "nLeftarrow", "nRightarrow", "nLeftrightarrow",
		"larr", "rarr", "harr", "uarr", "darr", "lrarr", "Larr", "Rarr", "Harr", "Uarr", "Darr", "Lrarr",
		// Symbols & constants
		"infty", "infin", "partial", "nabla", "hbar", "hslash", "ell", "imath", "jmath",
		"aleph", "alef", "beth", "gimel", "daleth", "wp", "weierp", "Re", "Im", "real", "reals", "Reals", "Complex", "natnums", "cnums",
		"emptyset", "varnothing", "empty", "angle", "measuredangle", "sphericalangle", "degree",
		"prime", "backprime", "triangle", "triangledown", "triangleleft", "triangleright", "vartriangle",
		"square", "blacksquare", "lozenge", "blacklozenge", "diamond", "Diamond", "Box",
		"star", "checkmark", "sharp", "flat", "natural", "mho", "Finv", "Game",
		"clubsuit", "diamondsuit", "heartsuit", "spadesuit", "dag", "ddag", "dagger", "ddagger",
		"bra", "ket", "braket", "set", "Bra", "Ket", "Braket", "Set",
		"N", "Z", "Q", "R", "AA", "AE", "O", "OE", "S", "P", "H", "aa", "ae", "o", "oe", "ss", "i", "j", "r", "u", "v",
		"lt", "gt", "colon", "prime", "And",
		// Matrices & alignment environments (accepted as \begin{...} / \end{...} args too)
		"matrix", "pmatrix", "bmatrix", "Bmatrix", "vmatrix", "Vmatrix", "smallmatrix",
		"cases", "rcases", "align", "aligned", "alignedat", "gather", "gathered", "split", "array", "equation",
	}
	m := make(map[string]bool, len(words))
	for _, w := range words {
		m[w] = true
	}
	return m
}

var supportedMathEnvs = map[string]bool{
	"matrix": true, "pmatrix": true, "bmatrix": true, "Bmatrix": true,
	"vmatrix": true, "Vmatrix": true, "smallmatrix": true,
	"cases": true, "rcases": true,
	"align": true, "aligned": true, "alignedat": true,
	"gather": true, "gathered": true, "split": true,
	"array": true, "equation": true, "subarray": true,
}

var singleCharEscapes = map[rune]bool{
	'{': true, '}': true, '%': true, '&': true, '$': true, '#': true,
	'_': true, '\\': true, ',': true, ';': true, ':': true, '!': true,
	' ': true, '|': true, '/': true,
}

// isSupportedMitexLatex validates that a LaTeX math expression is structurally
// well-formed and stays within the safe mitex subset. Unsupported or malformed
// expressions return (false, reason) so callers degrade cleanly to a monospace
// LaTeX source box and emit ExportWarningMathDegraded without failing the PDF.
func isSupportedMitexLatex(latex string) (bool, string) {
	trimmed := strings.TrimSpace(latex)
	if trimmed == "" {
		return false, "empty math expression"
	}
	if len(trimmed) > maxMathLatexLen {
		return false, fmt.Sprintf("math expression exceeds %d bytes", maxMathLatexLen)
	}

	runes := []rune(trimmed)
	braceDepth := 0
	var envStack []string
	leftCount := 0

	for i := 0; i < len(runes); {
		r := runes[i]
		switch r {
		case '$':
			// Unescaped $ inside math breaks mitex's eval("$" + res + "$").
			return false, "unescaped dollar delimiter inside math"
		case '{':
			braceDepth++
			if braceDepth > maxMathNestingDepth {
				return false, "math nesting depth exceeds limit"
			}
			i++
		case '}':
			braceDepth--
			if braceDepth < 0 {
				return false, "unbalanced closing brace"
			}
			i++
		case '\\':
			if i+1 >= len(runes) {
				return false, "trailing backslash"
			}
			next := runes[i+1]
			if next == '\\' {
				i += 2
				continue
			}
			if !unicode.IsLetter(next) {
				if !singleCharEscapes[next] {
					return false, fmt.Sprintf("unsupported backslash escape \\%c", next)
				}
				i += 2
				continue
			}
			j := i + 1
			for j < len(runes) && unicode.IsLetter(runes[j]) {
				j++
			}
			cmd := string(runes[i+1 : j])
			if unsupportedMathCommands[cmd] {
				return false, fmt.Sprintf("unsupported macro \\%s", cmd)
			}
			if !supportedMathCommands[cmd] {
				return false, fmt.Sprintf("unknown or unsupported macro \\%s", cmd)
			}

			switch cmd {
			case "left":
				leftCount++
			case "right":
				leftCount--
				if leftCount < 0 {
					return false, "unmatched \\right delimiter"
				}
			case "begin", "end":
				envName, nextIdx, ok := readBracedIdent(runes, j)
				if !ok {
					return false, fmt.Sprintf("malformed \\%s environment", cmd)
				}
				envBase := strings.TrimSuffix(envName, "*")
				if unsupportedMathEnvs[envBase] || !supportedMathEnvs[envBase] {
					return false, fmt.Sprintf("unsupported environment %q", envName)
				}
				if cmd == "begin" {
					envStack = append(envStack, envName)
					if len(envStack) > maxMathNestingDepth {
						return false, "environment nesting depth exceeds limit"
					}
				} else {
					if len(envStack) == 0 || envStack[len(envStack)-1] != envName {
						return false, fmt.Sprintf("mismatched \\end{%s}", envName)
					}
					envStack = envStack[:len(envStack)-1]
				}
				i = nextIdx
				continue
			}
			i = j
		default:
			i++
		}
	}

	if braceDepth != 0 {
		return false, "unclosed brace in math expression"
	}
	if leftCount != 0 {
		return false, "unmatched \\left/\\right delimiter"
	}
	if len(envStack) != 0 {
		return false, fmt.Sprintf("unclosed environment %q", envStack[len(envStack)-1])
	}
	return true, ""
}

func readBracedIdent(runes []rune, start int) (string, int, bool) {
	k := start
	for k < len(runes) && unicode.IsSpace(runes[k]) {
		k++
	}
	if k >= len(runes) || runes[k] != '{' {
		return "", start, false
	}
	k++
	begin := k
	for k < len(runes) && runes[k] != '}' {
		if runes[k] == '{' || runes[k] == '\\' {
			return "", start, false
		}
		k++
	}
	if k >= len(runes) || runes[k] != '}' {
		return "", start, false
	}
	name := strings.TrimSpace(string(runes[begin:k]))
	if name == "" {
		return "", start, false
	}
	return name, k + 1, true
}
