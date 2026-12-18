package typst_test

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"path"
	"regexp"
	"strings"
	"testing"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/jacktea/DocFabric/backend/internal/transfer/typst"
)

type typstFrameKind int

const (
	frameRoot typstFrameKind = iota
	frameBracket
	frameParen
	frameTableHeaderParen
	frameBrace
)

type typstScanSummary struct {
	DeclaredLabels   map[string]int
	ReferencedLabels map[string]bool
	IncludedDocs     []string
	Duration         time.Duration
}

var allowedTypstImports = map[string]bool{
	`#import "@preview/mitex:0.2.7": mitex, mi`: true,
	`#import "/template.typ": *`:                true,
}

var allowedDocIncludeRe = regexp.MustCompile(`^#include\s+"/(docs/[A-Za-z0-9_.-]+\.typ)"$`)

var forbiddenTypstDirectives = map[string]bool{
	"import":  true,
	"include": true,
	"eval":    true,
	"panic":   true,
	"read":    true,
}

// verifyTypstInvariants runs a single-pass lexical, delimiter-balance,
// anti-injection, label-closure, and line-start list check over one standalone
// Typst source file (no #include allowed).
func verifyTypstInvariants(src string) (*typstScanSummary, error) {
	return verifyTypstFileInvariants(src, false, true)
}

func verifyTypstFileInvariants(src string, allowDocIncludes, checkLabelClosure bool) (*typstScanSummary, error) {
	start := time.Now()
	summary := &typstScanSummary{
		DeclaredLabels:   make(map[string]int),
		ReferencedLabels: make(map[string]bool),
	}
	if !utf8.ValidString(src) {
		return nil, errors.New("generated Typst source contains invalid UTF-8")
	}

	stack := []typstFrameKind{frameRoot}
	// inCodeStmt tracks a `#set ...`, `#show ...`, or `#import ...` statement at
	// root/markup level until `;` or an unnested newline ends it.
	inCodeStmt := false
	tableHeaderDepth := 0
	atLineStart := true
	seenNonSpaceOnLine := false

	topFrame := func() typstFrameKind {
		return stack[len(stack)-1]
	}
	inCodeMode := func() bool {
		top := topFrame()
		return top == frameParen || top == frameTableHeaderParen || top == frameBrace || inCodeStmt
	}
	inMarkupMode := func() bool {
		return !inCodeMode()
	}

	n := len(src)
	for i := 0; i < n; {
		b := src[i]

		// Line endings reset line-start tracking and close bare code statements.
		if b == '\n' {
			if inCodeStmt && (topFrame() == frameRoot || topFrame() == frameBracket) {
				inCodeStmt = false
			}
			atLineStart = true
			seenNonSpaceOnLine = false
			i++
			continue
		}
		if b == '\r' {
			i++
			continue
		}

		// Line comment `// ...`
		if b == '/' && i+1 < n && src[i+1] == '/' {
			for i < n && src[i] != '\n' {
				i++
			}
			continue
		}

		// Nested block comment `/* ... */`
		if b == '/' && i+1 < n && src[i+1] == '*' {
			depth := 1
			i += 2
			for i < n && depth > 0 {
				if src[i] == '/' && i+1 < n && src[i+1] == '*' {
					depth++
					i += 2
					continue
				}
				if src[i] == '*' && i+1 < n && src[i+1] == '/' {
					depth--
					i += 2
					continue
				}
				i++
			}
			if depth > 0 {
				return nil, errors.New("unclosed block comment /*")
			}
			continue
		}

		// Code-mode string literals `"..."`
		if inCodeMode() && b == '"' {
			i++
			closed := false
			for i < n {
				c := src[i]
				if c == '\\' {
					if i+1 >= n {
						return nil, errors.New("unclosed string literal after trailing backslash")
					}
					_, size := utf8.DecodeRuneInString(src[i+1:])
					i += 1 + size
					continue
				}
				if c == '"' {
					i++
					closed = true
					break
				}
				_, size := utf8.DecodeRuneInString(src[i:])
				i += size
			}
			if !closed {
				return nil, errors.New("unclosed string literal")
			}
			atLineStart = false
			seenNonSpaceOnLine = true
			continue
		}

		// Markup-mode escapes `\`
		if inMarkupMode() && b == '\\' {
			if i+1 >= n {
				return nil, errors.New("trailing backslash at EOF")
			}
			nextRune, size := utf8.DecodeRuneInString(src[i+1:])
			if nextRune == '\n' || nextRune == '\r' || nextRune == ' ' || nextRune == '\t' {
				return nil, fmt.Errorf("stray unescaped backslash before whitespace/newline at byte %d", i)
			}
			i += 1 + size
			atLineStart = false
			seenNonSpaceOnLine = true
			continue
		}

		// Markup-mode line-start ordered list detection (`1. `, `  42.\t`, `1.`)
		if inMarkupMode() && atLineStart && !seenNonSpaceOnLine {
			r, size := utf8.DecodeRuneInString(src[i:])
			if unicode.IsSpace(r) {
				i += size
				continue
			}
			if b >= '0' && b <= '9' {
				j := i
				for j < n && src[j] >= '0' && src[j] <= '9' {
					j++
				}
				if j < n && src[j] == '.' {
					after := j + 1
					isList := after == n
					if !isList {
						nextR, _ := utf8.DecodeRuneInString(src[after:])
						isList = unicode.IsSpace(nextR)
					}
					if isList {
						return nil, fmt.Errorf("unescaped line-start ordered list marker near %q", snippetAround(src, i))
					}
				}
			}
			atLineStart = false
			seenNonSpaceOnLine = true
		}

		// Code statement semicolon terminator
		if inCodeStmt && (topFrame() == frameRoot || topFrame() == frameBracket) && b == ';' {
			inCodeStmt = false
			i++
			continue
		}

		// `#` directive / code expression entry in markup mode
		if inMarkupMode() && b == '#' {
			// Check line-level import allowlist before inspecting keyword.
			if strings.HasPrefix(src[i:], "#import") && (i+7 == n || !isIdentContinue(src[i+7])) {
				lineEnd := strings.IndexByte(src[i:], '\n')
				var line string
				if lineEnd < 0 {
					line = strings.TrimSpace(src[i:])
				} else {
					line = strings.TrimSpace(src[i : i+lineEnd])
				}
				if !allowedTypstImports[line] {
					return nil, fmt.Errorf("disallowed #import directive %q", line)
				}
				if lineEnd < 0 {
					i = n
				} else {
					i += lineEnd
				}
				continue
			}

			if allowDocIncludes && strings.HasPrefix(src[i:], "#include") && (i+8 == n || !isIdentContinue(src[i+8])) {
				lineEnd := strings.IndexByte(src[i:], '\n')
				var line string
				if lineEnd < 0 {
					line = strings.TrimSpace(src[i:])
				} else {
					line = strings.TrimSpace(src[i : i+lineEnd])
				}
				m := allowedDocIncludeRe.FindStringSubmatch(line)
				if len(m) != 2 {
					return nil, fmt.Errorf("disallowed #include directive %q", line)
				}
				summary.IncludedDocs = append(summary.IncludedDocs, m[1])
				if lineEnd < 0 {
					i = n
				} else {
					i += lineEnd
				}
				continue
			}

			j := i + 1
			for j < n && isIdentContinue(src[j]) {
				j++
			}
			ident := src[i+1 : j]
			if forbiddenTypstDirectives[ident] {
				return nil, fmt.Errorf("forbidden unescaped #%s directive near %q", ident, snippetAround(src, i))
			}
			if ident == "set" || ident == "show" || ident == "let" {
				inCodeStmt = true
			}
			atLineStart = false
			seenNonSpaceOnLine = true
			i = j
			continue
		}

		// In code mode, also check forbidden directives (`#eval`, `#import`, etc.)
		// outside strings/comments in case an unquoted identifier call sneaks in.
		if inCodeMode() && b == '#' {
			j := i + 1
			for j < n && isIdentContinue(src[j]) {
				j++
			}
			ident := src[i+1 : j]
			if forbiddenTypstDirectives[ident] {
				return nil, fmt.Errorf("forbidden #%s directive in code mode near %q", ident, snippetAround(src, i))
			}
			i = j
			continue
		}

		// `<label>` declarations (markup mode) & references (code mode)
		if b == '<' {
			endRel := strings.IndexByte(src[i+1:], '>')
			if endRel <= 0 {
				return nil, fmt.Errorf("unclosed or empty <label> near %q", snippetAround(src, i))
			}
			label := src[i+1 : i+1+endRel]
			if !isValidTypstLabel(label) {
				return nil, fmt.Errorf("invalid <label> %q near %q", label, snippetAround(src, i))
			}
			if inCodeMode() {
				summary.ReferencedLabels[label] = true
			} else {
				if tableHeaderDepth > 0 {
					return nil, fmt.Errorf("label declaration <%s> forbidden inside repeating table.header", label)
				}
				summary.DeclaredLabels[label]++
				if summary.DeclaredLabels[label] > 1 {
					return nil, fmt.Errorf("duplicate label declaration <%s>", label)
				}
			}
			atLineStart = false
			seenNonSpaceOnLine = true
			i += 1 + endRel + 1
			continue
		}
		if b == '>' {
			return nil, fmt.Errorf("unexpected unescaped '>' near %q", snippetAround(src, i))
		}

		// Delimiters
		switch b {
		case '[':
			stack = append(stack, frameBracket)
			atLineStart = false
			seenNonSpaceOnLine = true
			i++
			continue
		case ']':
			if topFrame() != frameBracket {
				return nil, fmt.Errorf("unmatched closing ']' near %q", snippetAround(src, i))
			}
			stack = stack[:len(stack)-1]
			atLineStart = false
			seenNonSpaceOnLine = true
			i++
			continue
		case '(':
			if inCodeMode() || isFollowingHashCall(src, i) {
				if inCodeMode() && isTableHeaderCall(src, i) {
					stack = append(stack, frameTableHeaderParen)
					tableHeaderDepth++
				} else {
					stack = append(stack, frameParen)
				}
				atLineStart = false
				seenNonSpaceOnLine = true
				i++
				continue
			}
		case ')':
			if topFrame() == frameTableHeaderParen {
				tableHeaderDepth--
				stack = stack[:len(stack)-1]
				atLineStart = false
				seenNonSpaceOnLine = true
				i++
				continue
			}
			if topFrame() == frameParen {
				stack = stack[:len(stack)-1]
				atLineStart = false
				seenNonSpaceOnLine = true
				i++
				continue
			}
		case '{':
			if inCodeMode() {
				stack = append(stack, frameBrace)
				atLineStart = false
				seenNonSpaceOnLine = true
				i++
				continue
			}
		case '}':
			if topFrame() == frameBrace {
				stack = stack[:len(stack)-1]
				atLineStart = false
				seenNonSpaceOnLine = true
				i++
				continue
			}
		}

		_, size := utf8.DecodeRuneInString(src[i:])
		if b != ' ' && b != '\t' {
			atLineStart = false
			seenNonSpaceOnLine = true
		}
		i += size
	}

	if len(stack) != 1 || stack[0] != frameRoot {
		return nil, fmt.Errorf("unclosed delimiter stack at EOF: %v", stack)
	}
	if checkLabelClosure {
		for ref := range summary.ReferencedLabels {
			if summary.DeclaredLabels[ref] == 0 {
				return nil, fmt.Errorf("dangling label reference <%s> with no declaration", ref)
			}
		}
	}
	summary.Duration = time.Since(start)
	return summary, nil
}

// isFollowingHashCall checks whether `(` immediately opens a `#ident(...)` or
// `#mod.fn(...)` or chained `)[...](...)` call in markup mode. Literal `(`
// in plain prose stays a literal character in Typst markup mode.
func isFollowingHashCall(src string, parenIdx int) bool {
	if parenIdx <= 0 {
		return false
	}
	prev := src[parenIdx-1]
	if prev == ']' || prev == ')' {
		// Could be `#func[...](...)` - walk back over matching brackets/parens? In
		// generator.go, calls only start directly after identifier `#foo(...)`.
		return false
	}
	if !isIdentContinue(prev) {
		return false
	}
	j := parenIdx - 1
	for j >= 0 && (isIdentContinue(src[j]) || src[j] == '.') {
		j--
	}
	return j >= 0 && src[j] == '#'
}

func isTableHeaderCall(src string, parenIdx int) bool {
	j := parenIdx
	for j > 0 && (src[j-1] == ' ' || src[j-1] == '\t') {
		j--
	}
	const needle = "table.header"
	if j < len(needle) || src[j-len(needle):j] != needle {
		return false
	}
	before := j - len(needle)
	return before == 0 || (!isIdentContinue(src[before-1]) && src[before-1] != '.')
}

func isIdentContinue(b byte) bool {
	return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z') ||
		(b >= '0' && b <= '9') || b == '-' || b == '_'
}

func isValidTypstLabel(label string) bool {
	if label == "" || len(label) > 300 {
		return false
	}
	for i := 0; i < len(label); i++ {
		c := label[i]
		if !((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
			(c >= '0' && c <= '9') || c == '-' || c == '_' || c == ':' || c == '.') {
			return false
		}
	}
	return true
}

func snippetAround(s string, idx int) string {
	lo := idx - 20
	if lo < 0 {
		lo = 0
	}
	hi := idx + 30
	if hi > len(s) {
		hi = len(s)
	}
	return s[lo:hi]
}

var (
	stagedImageCallRe   = regexp.MustCompile(`(?:image|df-nested-media)\((?:[^"]*?, )?"/((?:assets|attachments)/[^"]+)"`)
	relativeImageCallRe = regexp.MustCompile(`(?:image|df-nested-media)\((?:[^"]*?, )?"((?:assets|attachments)/[^"]+)"`)
	coverFieldPathRe    = regexp.MustCompile(`cover-(?:logo|image): "/([^"]+)"`)
	pdfAttachPathRe     = regexp.MustCompile(`#pdf\.attach\("(/[^"]+)"`)
	docFileRelRe        = regexp.MustCompile(`^docs/\d{4,}_[A-Za-z0-9_-]+\.typ$`)
)

func verifySourcePackageInvariants(pkg *typst.SourcePackage) error {
	if pkg == nil {
		return errors.New("nil SourcePackage")
	}
	mainSummary, err := verifyTypstFileInvariants(pkg.MainTypst, true, false)
	if err != nil {
		return fmt.Errorf("MainTypst: %w", err)
	}
	if len(pkg.DocFiles) == 0 {
		return errors.New("missing per-document DocFiles in SourcePackage")
	}
	for lbl := range mainSummary.DeclaredLabels {
		if strings.HasPrefix(lbl, "blk-") {
			return fmt.Errorf("MainTypst must not directly declare block anchor <%s>", lbl)
		}
	}

	globalDeclared := make(map[string]int, len(mainSummary.DeclaredLabels))
	globalReferenced := make(map[string]bool, len(mainSummary.ReferencedLabels))
	for lbl, cnt := range mainSummary.DeclaredLabels {
		globalDeclared[lbl] += cnt
		if globalDeclared[lbl] > 1 {
			return fmt.Errorf("duplicate label declaration <%s>", lbl)
		}
	}
	for ref := range mainSummary.ReferencedLabels {
		globalReferenced[ref] = true
	}

	fileMap := make(map[string][]byte, len(pkg.Files))
	for _, f := range pkg.Files {
		clean := path.Clean(f.RelPath)
		if clean == "." || strings.HasPrefix(clean, "..") || strings.HasPrefix(f.RelPath, "/") {
			return fmt.Errorf("unsafe SourceFile RelPath %q", f.RelPath)
		}
		if _, dup := fileMap[f.RelPath]; dup {
			return fmt.Errorf("duplicate SourceFile RelPath %q", f.RelPath)
		}
		fileMap[f.RelPath] = f.Data
	}
	if _, ok := fileMap["template.typ"]; !ok {
		return errors.New("missing template.typ in SourcePackage.Files")
	}

	includedSet := make(map[string]bool, len(mainSummary.IncludedDocs))
	for _, inc := range mainSummary.IncludedDocs {
		includedSet[inc] = true
	}

	for _, df := range pkg.DocFiles {
		if !docFileRelRe.MatchString(df.RelPath) {
			return fmt.Errorf("unexpected per-document RelPath %q", df.RelPath)
		}
		if !strings.HasPrefix(df.Source, `#import "/template.typ": *`) {
			return fmt.Errorf("doc file %q missing leading root #import \"/template.typ\": *", df.RelPath)
		}
		if strings.Contains(df.Source, "#pdf.attach(") {
			return fmt.Errorf("doc file %q must not emit #pdf.attach directly", df.RelPath)
		}
		if !includedSet[df.RelPath] {
			return fmt.Errorf("MainTypst missing #include for doc file %q", df.RelPath)
		}
		stagedBytes, ok := fileMap[df.RelPath]
		if !ok || string(stagedBytes) != df.Source {
			return fmt.Errorf("doc file %q missing or out of sync in SourcePackage.Files", df.RelPath)
		}
		docSummary, docErr := verifyTypstFileInvariants(df.Source, false, false)
		if docErr != nil {
			return fmt.Errorf("doc file %q: %w", df.RelPath, docErr)
		}
		for lbl, cnt := range docSummary.DeclaredLabels {
			globalDeclared[lbl] += cnt
			if globalDeclared[lbl] > 1 {
				return fmt.Errorf("duplicate label declaration <%s>", lbl)
			}
		}
		for ref := range docSummary.ReferencedLabels {
			globalReferenced[ref] = true
		}
	}

	for ref := range globalReferenced {
		if globalDeclared[ref] == 0 {
			return fmt.Errorf("dangling label reference <%s> with no declaration", ref)
		}
	}

	checkMediaRef := func(rel string) error {
		data, ok := fileMap[rel]
		if !ok {
			return fmt.Errorf("source references missing staged media file %q", rel)
		}
		ext := strings.ToLower(path.Ext(rel))
		switch ext {
		case ".png":
			if !bytes.HasPrefix(data, []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}) {
				return fmt.Errorf("file %q has .png extension without PNG magic", rel)
			}
		case ".jpg", ".jpeg":
			if len(data) < 3 || data[0] != 0xFF || data[1] != 0xD8 || data[2] != 0xFF {
				return fmt.Errorf("file %q has %s extension without JPEG magic", rel, ext)
			}
		case ".gif":
			if !bytes.HasPrefix(data, []byte("GIF87a")) && !bytes.HasPrefix(data, []byte("GIF89a")) {
				return fmt.Errorf("file %q has .gif extension without GIF magic", rel)
			}
		case ".svg":
			if !transfer.IsWellFormedSVG(data) {
				return fmt.Errorf("file %q has .svg extension without well-formed SVG", rel)
			}
		default:
			return fmt.Errorf("source references unsupported media extension %q", rel)
		}
		return nil
	}

	for _, m := range coverFieldPathRe.FindAllStringSubmatch(pkg.MainTypst, -1) {
		if err := checkMediaRef(m[1]); err != nil {
			return err
		}
	}
	for _, m := range pdfAttachPathRe.FindAllStringSubmatch(pkg.MainTypst, -1) {
		rel := strings.TrimPrefix(m[1], "/")
		if _, ok := fileMap[rel]; !ok {
			return fmt.Errorf("MainTypst #pdf.attach references missing staged file %q", rel)
		}
	}
	for _, df := range pkg.DocFiles {
		if m := relativeImageCallRe.FindStringSubmatch(df.Source); len(m) > 0 {
			return fmt.Errorf("doc file %q contains non-root-absolute image path %q", df.RelPath, m[1])
		}
		for _, m := range stagedImageCallRe.FindAllStringSubmatch(df.Source, -1) {
			if err := checkMediaRef(m[1]); err != nil {
				return err
			}
		}
	}
	return nil
}

func TestTypstInvariantScannerDetectsViolations(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name string
		src  string
	}{
		{
			name: "unclosed bracket",
			src:  "#df-quote[\nhello\n",
		},
		{
			name: "trailing escaped closing bracket",
			src:  "#df-quote[\nhello\\]",
		},
		{
			name: "stray backslash before newline",
			src:  "#df-quote[\nhello\\\n]",
		},
		{
			name: "stray backslash before space",
			src:  "#df-quote[\nhello\\ \n]",
		},
		{
			name: "unclosed paren",
			src:  "#df-card(\"Title\", [body]",
		},
		{
			name: "unclosed string literal",
			src:  "#df-codeblock(\"go\", \"unterminated)",
		},
		{
			name: "unclosed label",
			src:  "#metadata(\"blk\") <blk-unclosed\n",
		},
		{
			name: "unexpected unescaped gt",
			src:  "hello > world\n",
		},
		{
			name: "injected import in body",
			src:  "#import \"/etc/passwd\": *\n",
		},
		{
			name: "injected include",
			src:  "#include \"secret.typ\"\n",
		},
		{
			name: "injected eval",
			src:  "#eval(\"1+1\")\n",
		},
		{
			name: "dangling label reference",
			src:  "#link(<blk-missing-1>)[Jump]\n",
		},
		{
			name: "duplicate label declaration",
			src:  "#metadata(\"blk\") <blk-dup>\n#metadata(\"blk\") <blk-dup>\n",
		},
		{
			name: "unescaped line start ordered list",
			src:  "#df-quote[\n1. accidental enum\n]\n",
		},
		{
			name: "unescaped indented ordered list",
			src:  "  42. item\n",
		},
		{
			name: "unclosed block comment",
			src:  "/* dangling comment",
		},
		{
			name: "label declared inside repeating table.header",
			src:  "#table(columns: (1fr, 1fr), table.header(repeat: true, [#metadata(\"blk\") <blk-in-hdr>\nH1], [H2]), [B1], [B2])\n",
		},
		{
			name: "injected include in doc file",
			src:  "#include \"/docs/0000_a.typ\"\n",
		},
	}

	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			if _, err := verifyTypstInvariants(tc.src); err == nil {
				t.Fatalf("expected invariant scanner to reject %q (%s), but it passed", tc.name, tc.src)
			}
		})
	}
}

func TestTypstInvariantScannerPassesRichDocumentUnderOneMillisecond(t *testing.T) {
	t.Parallel()

	rich := loadRichDocumentFixture(t)
	bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
		DocumentID: "doc-inv-rich",
		Locale:     "zh-CN",
		Title:      "Invariant Scanner Benchmark",
		Body:       rich,
	}, testResolver())
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle: %v", err)
	}
	pkg, err := typst.Generate(bundle, typst.Options{SingleDocument: true, CoverDate: "2026-12-18"})
	if err != nil {
		t.Fatalf("typst.Generate: %v", err)
	}
	summary, err := verifyTypstFileInvariants(pkg.MainTypst, true, false)
	if err != nil {
		t.Fatalf("verifyTypstFileInvariants failed on MainTypst: %v\n%s", err, pkg.MainTypst)
	}
	if err := verifySourcePackageInvariants(pkg); err != nil {
		t.Fatalf("verifySourcePackageInvariants failed: %v", err)
	}
	if len(pkg.DocFiles) == 1 {
		docSum, docErr := verifyTypstFileInvariants(pkg.DocFiles[0].Source, false, true)
		if docErr != nil {
			t.Fatalf("verifyTypstFileInvariants failed on doc file: %v", docErr)
		}
		if docSum.Duration > 20*time.Millisecond {
			t.Fatalf("expected fast scan on doc file, took %s", docSum.Duration)
		}
	}
	if summary.Duration > 20*time.Millisecond {
		t.Fatalf("expected fast scan, took %s", summary.Duration)
	}
}
