"""Publishes the built installer as a GitHub Release (tag v<version>), with the notes from PLAN.md.
Run after build.py, tests and the push:  python3 installer/release.py"""
import json, os, re, subprocess, sys, tempfile
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
P = json.load(open(os.path.join(ROOT, 'product.json'), encoding='utf-8'))
v = P['version']
plan = open(os.path.join(ROOT, 'PLAN.md'), encoding='utf-8').read()
m = re.search(r'^## Version ' + re.escape(v) + r'\n(.*?)(?=^## |\Z)', plan, re.S | re.M)
notes = (m.group(1).strip() if m else 'See PLAN.md.') + (
    '\n\n**Install or update:** download the Setup .cmd below and double-click it, then click reload on the extension '
    'if the browser asks. No admin rights needed.'
    '\n\n**Test it on your PC:** after installing, double-click the Autotest .cmd below. It writes a report to the desktop '
    '(numbers only, no page text or names) and sends nothing.')
dist = os.path.join(ROOT, 'dist')
files = [os.path.join(dist, f) for f in sorted(os.listdir(dist)) if f.endswith('.cmd')]
for need in ('Setup', 'Autotest'):   # every update comes with a test for other computers (Andrew's rule)
    if not any(need in os.path.basename(f) for f in files): sys.exit(f'No {need} .cmd in dist - run installer/build.py first.')
with tempfile.NamedTemporaryFile('w', suffix='.md', delete=False, encoding='utf-8') as t: t.write(notes)
r = subprocess.run(['gh', 'release', 'create', 'v' + v, *files, '--title', f"{P['name']} {v}", '--notes-file', t.name,
                    '--target', 'main', '--latest'], cwd=ROOT)
os.remove(t.name)
sys.exit(r.returncode)
