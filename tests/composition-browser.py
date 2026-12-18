"""Optional browser regression: Python + Playwright and Chromium, no network.
Run from the Lattice root: python3 tests/composition-browser.py
Set CHROMIUM to an installed Chromium binary if necessary.
"""
from pathlib import Path
import os, shutil, subprocess, tempfile, json
from playwright.sync_api import sync_playwright
root=Path(__file__).resolve().parents[1]
example=root/'examples/composable-web'
cli=root/'scripts/composition/cli.mjs'
with tempfile.TemporaryDirectory() as td:
    out=Path(td); project=out/'project'; shutil.copytree(example,project)
    def cmd(*args):
        subprocess.run(['node',str(cli),'--project',str(project),*map(str,args)],check=True,capture_output=True)
    for name in ('bars','ring'):
        cmd('compose',project/f'{name}.json',out/f'{name}.html')
    cmd('delegate',project/'delegate-ring.json',out/'task')
    cmd('pack',project/'components/renderer.ring',out/'ring.html',out/'submission.html')
    cmd('extract',out/'submission.html',out/'extracted',out/'task/task.json')
    source=project/'components/renderer.ring/index.mjs'
    assert source.read_bytes()==(out/'extracted/index.mjs').read_bytes()
    shutil.rmtree(source.parent);shutil.copytree(out/'extracted',source.parent)
    cmd('compose',project/'ring.json',out/'rebuilt.html')
    assert (out/'ring.html').read_bytes()==(out/'rebuilt.html').read_bytes()
    frames=[]
    with sync_playwright() as p:
        exe=os.environ.get('CHROMIUM') or shutil.which('chromium')
        browser=p.chromium.launch(executable_path=exe,args=['--no-sandbox'])
        for name in ('bars','rebuilt'):
            page=browser.new_page(viewport={'width':720,'height':550});errors=[]
            page.on('pageerror',lambda e:errors.append(str(e)))
            page.set_content((out/f'{name}.html').read_text())
            page.wait_for_function('window.exampleFrame?.length===64',timeout=5000)
            assert page.locator('#view line').count()==64
            first=page.evaluate('window.exampleFrame')
            page.locator('#phase').fill('0.61')
            page.wait_for_function("document.querySelector('#status').textContent.includes('0.61')",timeout=5000)
            second=page.evaluate('window.exampleFrame');assert first!=second
            frames.append((first,second));page.click('#clear')
            assert page.locator('#view svg').count()==0 and page.locator('#phase').is_disabled() and not errors
            print(name,'PASS: actual 64-element render, phase update, disposal, no page errors')
        browser.close()
    assert frames[0]==frames[1]
    print('PASS: extracted renderer rebuilt byte-identical HTML; identical signal arrays across renderers at both phases')
