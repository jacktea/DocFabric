package transfer_test

import (
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/transfer"
)

func TestComputeHeadingNumbersMatchesTSContract(t *testing.T) {
	blocks := []transfer.ResolvedBlock{
		{
			Type:  "heading",
			ID:    "h-skip",
			Attrs: map[string]any{"level": float64(1)},
		},
		{
			Type:  "heading",
			ID:    "h-1",
			Attrs: map[string]any{"level": float64(1), "numbering": true},
		},
		{
			Type:  "heading",
			ID:    "h-2",
			Attrs: map[string]any{"level": float64(2), "numbering": true},
		},
		{
			Type:  "heading",
			ID:    "h-3",
			Attrs: map[string]any{"level": float64(3), "numbering": true},
		},
		{
			Type:  "heading",
			ID:    "h-2b",
			Attrs: map[string]any{"level": float64(2), "numbering": true, "numberingStart": float64(5)},
		},
		{
			Type:  "heading",
			ID:    "h-3b",
			Attrs: map[string]any{"level": float64(3), "numbering": true},
		},
		{
			Type: "columns",
			ID:   "cols-1",
			Content: []transfer.ResolvedBlock{
				{
					Type: "column",
					Content: []transfer.ResolvedBlock{
						{
							Type:  "heading",
							ID:    "h-in-col",
							Attrs: map[string]any{"level": float64(2), "numbering": true},
						},
					},
				},
			},
		},
		{
			Type: "codeBlock",
			ID:   "code-1",
			Content: []transfer.ResolvedBlock{
				{
					Type:  "heading",
					ID:    "h-in-code",
					Attrs: map[string]any{"level": float64(1), "numbering": true},
				},
			},
		},
		{
			Type:  "heading",
			ID:    "h-1b",
			Attrs: map[string]any{"level": float64(1), "numbering": true},
		},
	}

	got := transfer.ComputeHeadingNumbers(blocks)
	want := map[string]string{
		"h-1":      "1",
		"h-2":      "1.1",
		"h-3":      "1.1.1",
		"h-2b":     "1.5",
		"h-3b":     "1.5.1",
		"h-in-col": "1.6",
		"h-1b":     "2",
	}

	if len(got) != len(want) {
		t.Fatalf("expected %d numbered headings, got %d (%+v)", len(want), len(got), got)
	}
	for id, exp := range want {
		if got[id] != exp {
			t.Errorf("heading %q: got %q, want %q", id, got[id], exp)
		}
	}
	if _, exists := got["h-skip"]; exists {
		t.Errorf("unnumbered heading h-skip must not receive number")
	}
	if _, exists := got["h-in-code"]; exists {
		t.Errorf("codeBlock descendant must not receive number")
	}
}

func TestFormatOrderedMarkerThreeLayerCycle(t *testing.T) {
	cases := []struct {
		value int
		depth int
		want  string
	}{
		{1, 0, "1."},
		{3, 0, "3."},
		{1, 1, "a."},
		{27, 1, "aa."},
		{1, 2, "i."},
		{4, 2, "iv."},
		{2, 3, "2."},
		{2, 4, "b."},
		{2, 5, "ii."},
	}
	for _, tc := range cases {
		if got := transfer.FormatOrderedMarker(tc.value, tc.depth); got != tc.want {
			t.Errorf("FormatOrderedMarker(%d, %d) = %q, want %q", tc.value, tc.depth, got, tc.want)
		}
	}
}
