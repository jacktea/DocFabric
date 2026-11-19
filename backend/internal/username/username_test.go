package username

import "testing"

func TestNormalizeAndValid(t *testing.T) {
	if got := Normalize("  Zhang.San "); got != "zhang.san" {
		t.Fatalf("Normalize = %q", got)
	}
	valid := []string{"abc", "a_b", "a.b", "a-b", "user123", "abc.def-ghi_jkl"}
	for _, value := range valid {
		if !Valid(value) {
			t.Fatalf("%q must be valid", value)
		}
	}
	invalid := []string{"", "ab", "a", "-abc", "abc-", ".abc", "abc.", "a@b", "ABC", "abcdefghijklmnopqrstuvwxyz0123456"}
	for _, value := range invalid {
		if Valid(value) {
			t.Fatalf("%q must be invalid", value)
		}
	}
	if !Valid("abcdefghijklmnopqrstuvwxyz012345") {
		t.Fatal("a 32-character username must be valid")
	}
}

func TestDeriveFromEmail(t *testing.T) {
	cases := map[string]string{
		"zhang.san@example.test":     "zhang.san",
		"Zhang.San+tag@example.test": "zhang.san-tag",
		"a@example.test":             "user",
		"..@example.test":            "user",
		"张三@example.test":            "user",
		"owner-1@example.test":       "owner-1",
	}
	for email, want := range cases {
		if got := DeriveFromEmail(email); got != want {
			t.Fatalf("DeriveFromEmail(%q) = %q, want %q", email, got, want)
		}
	}
	long := DeriveFromEmail("abcdefghijklmnopqrstuvwxyz0123456789@example.test")
	if len(long) > Max || !Valid(long) {
		t.Fatalf("long derived username %q is not valid", long)
	}
}

func TestCandidate(t *testing.T) {
	if got := Candidate("zhang.san", 1); got != "zhang.san" {
		t.Fatalf("Candidate(1) = %q", got)
	}
	if got := Candidate("zhang.san", 2); got != "zhang.san-2" {
		t.Fatalf("Candidate(2) = %q", got)
	}
	base := "abcdefghijklmnopqrstuvwxyz012345"
	got := Candidate(base, 12)
	if len(got) > Max || !Valid(got) {
		t.Fatalf("suffixed candidate %q is not valid", got)
	}
}
