"""Static planning validation only; does not validate runtime behavior."""
from pathlib import Path
import json
import re
root = Path(__file__).resolve().parents[3]
r = json.loads((root / 'docs/issues/registry.json').read_text())
entries = r['issues'] + r['gates'] + r['epics']
by_id = {x['id']: x for x in entries}
assert len(by_id) == len(entries)
new = ['P2-T050', 'P2-T051', 'P2-T052', 'P7-T010', 'P7-T011']
for id in new:
    x = by_id[id]
    assert x['status'] == 'Planned' and x['specification'] == 'execution' and x['owner'] is None
    assert (root / 'docs/issues' / x['path']).exists()
    for dep in x['depends_on']:
        assert dep in by_id
        assert dep in new or by_id[dep]['status'] == 'Done'
    epic = next(e for e in r['epics'] if e['id'] == x['epic'])
    assert id in epic['issue_ids']
visited, active = set(), set()
def visit(id):
    assert id not in active, id
    if id in visited: return
    active.add(id)
    for dep in by_id[id].get('depends_on', []): visit(dep)
    active.remove(id)
    visited.add(id)
for id in new: visit(id)
paths = [root / 'docs/issues' / by_id[id]['path'] for id in new]
paths += [root / p for p in ['docs/design/space-organization-settings-spec.md', 'docs/adr/ADR-050-space-organization-settings.md', 'docs/issues/settings-completion-plan.md', 'docs/issues/handoffs/P2-T050-next-session.md']]
for path in paths:
    for link in re.findall(r'\]\(([^)]+)\)', path.read_text()):
        target = link.split('#')[0]
        if target and not re.match(r'\w+://', target):
            assert (path.parent / target).resolve().exists(), (path, link)
print('PASS: 5 Planned issues; dependency DAG, external Done states, epic membership, local links. No runtime validation.')
