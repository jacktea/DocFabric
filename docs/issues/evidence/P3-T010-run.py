import subprocess,sys,json,pathlib,fcntl,datetime,os
root=pathlib.Path('/Users/xiaogang/github/jacktea/DocFabric'); ledger=root/'docs/issues/evidence/P3-T010-commands.json'; lock=pathlib.Path('/tmp/docfabric-P3-T010-commands.lock')
def update(fn):
 with lock.open('a') as l:
  fcntl.flock(l,fcntl.LOCK_EX); d=json.loads(ledger.read_text()) if ledger.exists() else []; result=fn(d); ledger.write_text(json.dumps(d,ensure_ascii=False,indent=2)+'\n'); return result
cmd=sys.argv[1]; now=lambda:datetime.datetime.now(datetime.timezone.utc).isoformat()
def allocate(d):
 n=len(d)+1; d.append(dict(command=cmd,cwd=str(root),startedAt=now(),exitCode=None,log=f'docs/issues/evidence/logs/P3-T010/{n:03}.log')); return n
n=update(allocate); env=dict(os.environ); env['PATH']=str(pathlib.Path.home()/'.go/go1.25.5/bin')+':'+env['PATH']
with (root/f'docs/issues/evidence/logs/P3-T010/{n:03}.log').open('w') as log:
 p=subprocess.run(cmd,shell=True,cwd=root,env=env,stdout=log,stderr=subprocess.STDOUT)
def finish(d): d[n-1].update(exitCode=p.returncode,finishedAt=now())
update(finish); print(json.dumps(dict(id=n,exitCode=p.returncode,command=cmd))); sys.exit(p.returncode)
