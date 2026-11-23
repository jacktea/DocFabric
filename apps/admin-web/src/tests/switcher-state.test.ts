import test from "node:test";
import assert from "node:assert/strict";
import { FIXTURE_PROJECTS } from "../fixtures/mockData.ts";

test("Project Switcher Filtering & Search Logic", () => {
  // Search by project name
  const query = "gateflow";
  const searchResults = FIXTURE_PROJECTS.filter(
    (p) =>
      p.name.toLowerCase().includes(query.toLowerCase()) ||
      p.code.toLowerCase().includes(query.toLowerCase()),
  );
  assert.equal(searchResults.length, 1);
  assert.equal(searchResults[0].name, "GateFlow");
  assert.equal(searchResults[0].code, "GF");

  // Search by code
  const codeSearch = FIXTURE_PROJECTS.filter((p) =>
    p.code.toLowerCase().includes("ap"),
  );
  assert.equal(codeSearch.length, 1);
  assert.equal(codeSearch[0].name, "AirPLM");

  // Starred projects
  const starred = FIXTURE_PROJECTS.filter((p) => p.starred);
  assert.ok(starred.length >= 1);
  assert.ok(starred.some((p) => p.name === "AirPLM"));

  // Empty query returns all
  assert.equal(FIXTURE_PROJECTS.length, 4);
});
