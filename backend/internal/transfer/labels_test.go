package transfer_test

import (
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/transfer"
)

func TestCalloutLabelAndKnownLabels(t *testing.T) {
	t.Parallel()

	cases := []struct {
		locale string
		want   map[string]string
	}{
		{"zh-CN", map[string]string{"info": "说明", "tip": "提示", "warning": "警告", "danger": "重要"}},
		{"", map[string]string{"info": "说明", "tip": "提示", "warning": "警告", "danger": "重要"}},
		{"en-US", map[string]string{"info": "Note", "tip": "Tip", "warning": "Warning", "danger": "Important"}},
		{"ja-JP", map[string]string{"info": "注記", "tip": "ヒント", "warning": "警告", "danger": "重要"}},
		{"ko-KR", map[string]string{"info": "참고", "tip": "팁", "warning": "경고", "danger": "중요"}},
		{"fr-FR", map[string]string{"info": "Note", "tip": "Astuce", "warning": "Avertissement", "danger": "Important"}},
		{"de-DE", map[string]string{"info": "Hinweis", "tip": "Tipp", "warning": "Warnung", "danger": "Wichtig"}},
		{"es-ES", map[string]string{"info": "Nota", "tip": "Consejo", "warning": "Advertencia", "danger": "Importante"}},
		{"pt-BR", map[string]string{"info": "Note", "tip": "Tip", "warning": "Warning", "danger": "Important"}},
	}

	for _, tc := range cases {
		for kind, want := range tc.want {
			if got := transfer.CalloutLabel(kind, tc.locale); got != want {
				t.Fatalf("CalloutLabel(%q, %q) = %q, want %q", kind, tc.locale, got, want)
			}
			if !transfer.IsKnownCalloutLabel(want) {
				t.Fatalf("IsKnownCalloutLabel(%q) must be true", want)
			}
		}
	}

	for _, legacy := range []string{"信息", "危险", "Info", "Danger"} {
		if !transfer.IsKnownCalloutLabel(legacy) {
			t.Fatalf("IsKnownCalloutLabel(%q) must accept legacy label", legacy)
		}
	}
	if transfer.IsKnownCalloutLabel("Custom Paragraph") {
		t.Fatalf("IsKnownCalloutLabel must reject normal body text")
	}
}
