import test from "node:test";
import assert from "node:assert/strict";
import { passwordStrength } from "../utils/passwordStrength.ts";

test("2026-11-19: password strength is a non-blocking hint", () => {
  assert.equal(passwordStrength("short").level, "weak");
  assert.equal(passwordStrength("password").level, "weak");
  assert.equal(passwordStrength("password1").level, "medium");
  assert.equal(passwordStrength("Password-123").level, "strong");
  assert.match(passwordStrength("password1").hint, /不强制/);
});
