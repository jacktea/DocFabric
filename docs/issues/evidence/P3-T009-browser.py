import subprocess,pathlib
root=pathlib.Path.cwd();baseline='952a376557b49853c7f252f9a7812da26fb410a2'
try:
 result=subprocess.run(['node','scripts/admin-sites-core.mjs']); code=result.returncode
finally:
 files=subprocess.check_output(['git','diff','--name-only',baseline,'--','docs/issues/evidence/screenshots'],text=True).splitlines()
 for f in files:
  if '/P3-T009-' in f:continue
  data=subprocess.run(['git','show',baseline+':'+f],stdout=subprocess.PIPE,stderr=subprocess.PIPE)
  if data.returncode==0:pathlib.Path(f).write_bytes(data.stdout)
raise SystemExit(code)
