#!/usr/bin/env python3
"""Copies product.json (name, author, version, description) into every place that needs it.
Change the product name or version ONLY in product.json, then run:  python3 installer/sync.py
(build.py runs this automatically). tests/ checks that nothing else hard-codes the name or version."""
import json, os, subprocess

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
P = json.load(open(os.path.join(ROOT, 'product.json'), encoding='utf-8'))

def write(rel, text):
    path = os.path.join(ROOT, rel)
    old = open(path, encoding='utf-8').read() if os.path.exists(path) else None
    if old != text:
        open(path, 'w', encoding='utf-8', newline='\n').write(text)
        print('updated', rel)

# extension manifest
mp = os.path.join(ROOT, 'extension', 'manifest.json')
m = json.load(open(mp, encoding='utf-8'))
m.update({'name': P['name'], 'version': P['version'], 'description': P['description'], 'author': f"{P['author']} ({P['email']})" if P.get('email') else P['author']})
m.setdefault('action', {})['default_title'] = 'Open ' + P['name']
write('extension/manifest.json', json.dumps(m, indent=2, ensure_ascii=False) + '\n')
# extension pages + service worker read this (loaded fresh from disk, so a stale background can be detected)
write('extension/product.js', '// Generated from product.json by installer/sync.py - do not edit\nself.PRODUCT = ' + json.dumps(P, ensure_ascii=False) + ';\n')
# helper + relay
write('server/product.json', json.dumps(P, indent=2, ensure_ascii=False) + '\n')
pk = os.path.join(ROOT, 'server', 'package.json')
pj = json.load(open(pk, encoding='utf-8')); pj['version'] = P['version']
write('server/package.json', json.dumps(pj, indent=2) + '\n')
lk = os.path.join(ROOT, 'server', 'package-lock.json')
if os.path.exists(lk):
    lj = json.load(open(lk, encoding='utf-8')); lj['version'] = P['version']
    if '' in lj.get('packages', {}): lj['packages']['']['version'] = P['version']
    write('server/package-lock.json', json.dumps(lj, indent=2) + '\n')
# Antigravity rule (the instructions every chat gets), from server/tools.js
subprocess.run(['node', os.path.join(ROOT, 'installer', 'rule.js')], check=True)
