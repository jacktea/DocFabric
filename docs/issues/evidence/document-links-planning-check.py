import json,re,subprocess
from pathlib import Path
r=Path.cwd(); d=json.loads((r/'docs/issues/registry.json').read_text()); old=json.loads(subprocess.check_output(['git','show','HEAD:docs/issues/registry.json']))
nodes={x['id']:x for k in ['issues','gates','epics'] for x in d[k]}
assert len(nodes)==sum(len(d[k]) for k in ['issues','gates','epics'])
for i in d['issues']: assert all(x in nodes for x in i['depends_on']),i['id']
seen=set(); active=set()
def visit(k):
 assert k not in active,k
 if k in seen:return
 active.add(k)
 for dep in nodes[k].get('depends_on',[]):visit(dep)
 active.remove(k);seen.add(k)
for k in nodes:visit(k)
new=['P2-T047','P2-T048','P2-T049','P3-T015','P3-T016']
for k in new:
 i=nodes[k]; assert i['status']=='Planned' and i['owner'] is None
 assert k in nodes[i['epic']]['issue_ids']
 print(k,i['specification'],'Planned')
for key in ['issues','epics','gates']:
 for item in old[key]: assert item==nodes[item['id']],item['id']
paths=[r/'docs/design/document-links-spec.md',r/'docs/issues/handoffs/P2-T047-next-session.md']+[r/'docs/issues'/nodes[k]['path'] for k in new]
for p in paths:
 for link in re.findall(r'\]\(([^)]+)\)',p.read_text()):
  if '://' in link or link.startswith('#'):continue
  assert (p.parent/link.split('#')[0]).resolve().exists(),(p,link)
print('PASS: IDs, dependency DAG, epic membership, Planned states, all old records unchanged, new Markdown link targets')
