"""Run the real journey while preserving pre-existing historical screenshot bytes."""
import pathlib
import shutil
import subprocess
import tempfile

root = pathlib.Path.cwd()
baseline = '952a376557b49853c7f252f9a7812da26fb410a2'
files = subprocess.check_output(
    ['git', 'ls-tree', '-r', '--name-only', baseline, '--', 'docs/issues/evidence/screenshots'],
    text=True,
).splitlines()
# Preserve the actual starting bytes, including later authorized local changes.
# The fixed audit separately judges whether this task preserved its baseline.
with tempfile.TemporaryDirectory(prefix='docfabric-t009-screenshots-') as backup:
    originals = []
    for name in files:
        source = root / name
        if not source.is_file() or '/P3-T009-' in name:
            continue
        target = pathlib.Path(backup) / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)
        originals.append(name)
    try:
        code = subprocess.run(['node', 'scripts/admin-sites-core.mjs']).returncode
    finally:
        for name in originals:
            shutil.copyfile(pathlib.Path(backup) / name, root / name)
raise SystemExit(code)
