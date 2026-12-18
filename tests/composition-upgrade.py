"""Local regression against the actual original archive/tree, not a mock.
Usage: python3 tests/composition-upgrade.py /path/to/original/lattice-main
"""
import json, shutil, tempfile, subprocess, sys
from pathlib import Path
root=Path(__file__).resolve().parents[1]
original=Path(sys.argv[1]).resolve()
with tempfile.TemporaryDirectory() as td:
    dst=Path(td)/'project';shutil.copytree(original,dst)
    paths=['lattice/axioms.json','lattice/map.json','lattice/frontier.json','src/schema/geometry.ts','tests/laws/invariants.law.test.ts']
    before={p:(dst/p).read_bytes() for p in paths}
    decisions=json.loads((dst/'lattice/decisions.json').read_text())['decisions']
    def run(*args):return subprocess.run(['node',str(root/'scripts/composition/upgrade.mjs'),str(dst),*args],capture_output=True,text=True)
    a=run();assert a.returncode==0,a.stderr;assert not (dst/'lattice/components.json').exists()
    b=run('--apply');assert b.returncode==0,b.stderr
    assert all((dst/p).read_bytes()==data for p,data in before.items())
    assert json.loads((dst/'lattice/decisions.json').read_text())['decisions'][:len(decisions)]==decisions
    c=run();assert c.returncode==0,c.stderr;assert json.loads(c.stdout)['changed']==[]
    (dst/'handoff.json').write_text('{}');assert run().returncode!=0;(dst/'handoff.json').unlink()
    (dst/'scripts/lattice.ts').write_text('modified');assert run().returncode!=0
    print('PASS: dry-run, state preservation, merge decisions, idempotence, active handoff and divergent CLI refusal')
