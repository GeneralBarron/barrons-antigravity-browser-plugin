#!/usr/bin/env python3
"""Builds "<product name> Setup.cmd": a double-clickable installer that
embeds extension/ and server/ (with node_modules/ws) as a base64 zip payload.

Usage (from the repo root):  python3 installer/build.py
Requires: npm (to install the server's dependency into the payload)."""
import base64, json, os, re, shutil, subprocess, sys, tempfile, textwrap, zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
subprocess.run([sys.executable, os.path.join(ROOT, 'installer', 'sync.py')], check=True)  # product.json -> everywhere
P = json.load(open(os.path.join(ROOT, 'product.json'), encoding='utf-8'))
SAFE = re.sub(r'\s+', ' ', re.sub(r'[^A-Za-z0-9 ._-]', '', P['name'])).strip()
OUT = os.path.join(ROOT, 'dist', f'{SAFE} Setup.cmd')

with tempfile.TemporaryDirectory() as tmp:
    app = os.path.join(tmp, 'app')
    shutil.copytree(os.path.join(ROOT, 'extension'), os.path.join(app, 'extension'))
    shutil.copytree(os.path.join(ROOT, 'server'), os.path.join(app, 'server'),
                    ignore=shutil.ignore_patterns('node_modules', 'package-lock.json'))
    shutil.copy(os.path.join(ROOT, 'installer', 'setup-help.html'), app)
    shutil.copytree(os.path.join(ROOT, 'installer', 'agy-plugin'), os.path.join(app, 'agy-plugin'))  # Antigravity app plugin  # instructions page opened at the end of Setup
    subprocess.run([shutil.which('npm') or 'npm', 'install', '--omit=dev', '--no-audit', '--no-fund', '--silent'],
                   cwd=os.path.join(app, 'server'), check=True)
    lock = os.path.join(app, 'server', 'package-lock.json')
    if os.path.exists(lock): os.remove(lock)
    zpath = os.path.join(tmp, 'payload.zip')
    with zipfile.ZipFile(zpath, 'w', zipfile.ZIP_DEFLATED) as z:
        for base, _, files in os.walk(app):
            for f in files:
                full = os.path.join(base, f)
                z.write(full, os.path.relpath(full, tmp))
    b64 = base64.b64encode(open(zpath, 'rb').read()).decode()

stub = open(os.path.join(ROOT, 'installer', 'stub.cmd')).read().replace('{{NAME}}', re.sub(r'([&|<>^%])', r'^\1', P['name']))
ps = (open(os.path.join(ROOT, 'installer', 'installer.ps1'), encoding='utf-8').read()
      .replace('{{NAME}}', P['name'].replace("'", "''")).replace('{{VERSION}}', P['version']).replace('{{FOLDER}}', P['folder']).replace('{{AUTHOR}}', (P.get('author', '') + (f" ({P['email']})" if P.get('email') else '')).replace("'", "''")))
os.makedirs(os.path.dirname(OUT), exist_ok=True)
with open(OUT, 'w', newline='\r\n') as f:
    f.write(stub + ps.rstrip('\n') + '\n#PAY' + 'LOAD#\n' + '\n'.join(textwrap.wrap(b64, 120)) + '\n')
print('Built', OUT, f'({os.path.getsize(OUT) // 1024} KB)')
# Standalone uninstaller (also cleans up the older product names)
UN = os.path.join(ROOT, 'dist', f'Uninstall {SAFE}.cmd')
un = (open(os.path.join(ROOT, 'installer', 'uninstall.cmd'), encoding='utf-8').read()
      .replace('title Uninstall {{NAME}}', 'title Uninstall ' + re.sub(r'([&|<>^%])', r'^\1', P['name']))
      .replace("'{{NAME}}'", "'" + P['name'].replace("'", "''") + "'").replace('{{FOLDER}}', P['folder']))
with open(UN, 'w', newline='\r\n') as f: f.write(un)
print('Built', UN)
# Autotest: tests an installed copy on a computer without developer tools (installer/autotest.js), writes a report
CK = os.path.join(ROOT, 'dist', f'Autotest {SAFE}.cmd')
if os.path.exists(CK.replace('Autotest ', 'Check ')): os.remove(CK.replace('Autotest ', 'Check '))   # its former name
rd = lambda f: open(os.path.join(ROOT, 'installer', f), encoding='utf-8').read()
ck = (rd('autotest.cmd').replace('{{NAME}}', re.sub(r'([&|<>^%])', r'^\1', P['name'])).replace('{{FOLDER}}', P['folder']).rstrip('\n') + '\n'
      + rd('autotest.js').replace('{{VERSION}}', P['version']))
with open(CK, 'w', newline='\r\n', encoding='utf-8') as f: f.write(ck)
print('Built', CK)
# installer/uninstall-old-version.cmd is kept for a future rename; it is no longer built or released.
