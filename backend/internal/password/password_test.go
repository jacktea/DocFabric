package password

import "testing"

func TestValidateLengthBoundary(t *testing.T) {
	email := "admin@example.test"
	display := "Admin"
	username := "admin"
	if !Validate("12345678", email, display, username) {
		t.Fatal("an eight-character password must be accepted")
	}
	if Validate("1234567", email, display, username) {
		t.Fatal("a seven-character password must be rejected")
	}
	if Validate(string(make([]byte, 257)), email, display, username) {
		t.Fatal("a 257-byte password must be rejected")
	}
}

func TestValidateRejectsAccountNames(t *testing.T) {
	cases := []struct {
		value    string
		email    string
		display  string
		username string
	}{
		{"admin@example.test", "admin@example.test", "Admin", "admin"},
		{"ADMIN@EXAMPLE.TEST", "admin@example.test", "Admin", "admin"},
		{"administrator", "admin@example.test", "Administrator", "admin"},
		{"ADMIN", "admin@example.test", "Administrator", "admin"},
	}
	for _, testCase := range cases {
		if Validate(testCase.value, testCase.email, testCase.display, testCase.username) {
			t.Fatalf("password %q must be rejected for the account identity", testCase.value)
		}
	}
}

func TestValidateHasNoCompositionRules(t *testing.T) {
	if !Validate("aaaaaaaa", "", "", "") {
		t.Fatal("an eight-character single-class password is allowed by policy")
	}
	if Validate("abc\x00defgh", "", "", "") {
		t.Fatal("a NUL byte must be rejected")
	}
}
