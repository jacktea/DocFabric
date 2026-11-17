"""Read-only validation of the P2-E16 planning package; not product tests."""

import hashlib
import json
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
registry = json.loads((ROOT / "docs/issues/registry.json").read_text())
baseline = json.loads(
    subprocess.check_output(
        ["git", "show", "3b1b1b9:docs/issues/registry.json"], cwd=ROOT, text=True
    )
)
ids = {f"P2-T{n:03}" for n in range(53, 68)}
issues = {row["id"]: row for row in registry["issues"]}
gates = {row["id"]: row for row in registry["gates"]}
epics = {
    row["id"]: {**row, "depends_on": row["issue_ids"]}
    for row in registry["epics"]
}
nodes = {**issues, **gates, **epics}
assert len(issues) == len(registry["issues"]), "duplicate Issue IDs"
assert registry["gates"] == baseline["gates"], "historical Gates changed"
for row in baseline["issues"]:
    assert issues[row["id"]] == row, f"historical Issue changed: {row['id']}"
assert registry["epics"][:-1] == baseline["epics"]
epic = registry["epics"][-1]
assert epic["id"] == "P2-E16" and set(epic["issue_ids"]) == ids
new_docs = []
for issue_id in sorted(ids):
    row = issues[issue_id]
    assert row["status"] == "Planned" and row["owner"] is None
    assert row["specification"] == "execution" and row["epic"] == "P2-E16"
    path = ROOT / "docs/issues" / row["path"]
    text = path.read_text()
    new_docs.append(path)
    for section in ["Goal", "Scope", "Non-goals", "Dependencies", "Inputs & Design",
                    "Deliverables", "Acceptance Criteria", "Validation", "Execution Record"]:
        assert f"## {section}" in text, (issue_id, section)
    for dep in row["depends_on"]:
        assert dep in nodes and dep in text, (issue_id, dep)
        if dep not in ids:
            assert nodes[dep]["status"] == "Done", (issue_id, dep, "not Done")

visited = set()
def visit(node, stack):
    assert node not in stack, f"dependency cycle: {stack + [node]}"
    if node in visited:
        return
    for dep in nodes[node].get("depends_on", []):
        visit(dep, stack + [node])
    visited.add(node)

for issue_id in ids:
    visit(issue_id, [])

inventory = json.loads((ROOT / "docs/design/admin-ui-migration-inventory.json").read_text())
actual = {
    str(p.relative_to(ROOT))
    for base in ["apps/admin-web/src", "packages/kdoc-editor/src/react"]
    for p in (ROOT / base).rglob("*.tsx")
}
assert {row["path"] for row in inventory["files"]} == actual
assert len(inventory["files"]) == len(actual)
for row in inventory["files"]:
    assert row["issue"] in ids and row["status"] == "Planned"
    assert row["evidence"] is None
    assert hashlib.sha256((ROOT / row["path"]).read_bytes()).hexdigest() == row["baseline_sha256"]
snapshot = json.loads((ROOT / "docs/design/admin-ui-dependency-snapshot.json").read_text())
assert len(snapshot["packages"]) == 32
for row in snapshot["packages"]:
    assert "error" not in row and row["prerelease"] is False
    assert re.fullmatch(r"\d+\.\d+\.\d+", row["version"])
    assert row["source"].startswith("https://registry.npmjs.org/")

new_docs += list((ROOT / "docs/design").glob("admin-ui-*.md"))
new_docs += [ROOT / "docs/adr/ADR-051-admin-ui-system.md",
             ROOT / "docs/issues/admin-ui-system-plan.md",
             ROOT / "docs/issues/evidence/admin-ui-system-planning.md",
             ROOT / "docs/issues/handoffs/P2-T053-next-session.md"]
link_count = 0
for path in new_docs:
    text = path.read_text()
    assert "__BASELINE__" not in text
    for target in re.findall(r"\]\(([^)]+)\)", text):
        if target.startswith(("https://", "http://", "#")):
            continue
        dest = target.split("#", 1)[0]
        assert (path.parent / dest).resolve().exists(), (path, target)
        link_count += 1
print(f"PASS: {len(ids)} execution/Planned Issues; dependencies acyclic; old records unchanged")
print(f"PASS: {len(actual)} TSX files owned and hashed; 32 stable package snapshots")
print(f"PASS: {len(new_docs)} new Markdown documents; {link_count} local links resolve")
print("This validates planning only; no migration or runtime acceptance is asserted.")
