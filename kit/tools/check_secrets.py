#!/usr/bin/env python3
"""
check_secrets.py - stop credentials, personal details and local relay settings from reaching git.

    python kit/tools/check_secrets.py            # what is staged for the next commit (the pre-commit hook)
    python kit/tools/check_secrets.py --all      # every tracked file
    python kit/tools/check_secrets.py --install  # install it as this clone's pre-commit hook

It refuses:
- files that are only ever local: *.local.js (the LightShow relay's host), .dev.vars, .env, .wrangler/,
  private keys, .mgu packages, dist/, oap-sdk/;
- tokens and keys: Cloudflare (CLOUDFLARE_API_TOKEN / CF_API_TOKEN / api_token / account_id values),
  GitHub, AWS, Slack, Google, bearer tokens, PEM private keys;
- a real *.workers.dev host (yours names your Cloudflare subdomain): only <placeholders> and
  example.workers.dev may appear;
- email addresses, except GitHub noreply addresses and example ones;
- a vehicle identification number (17 characters starting WBA / WBS / WBX / WBY / 5UX / 5YM).

Exit 1 with the file and line of each finding; nothing is changed. A false alarm on a line can be
allowed with the marker "secrets-ok" on that line (say why next to it).
"""
import os
import re
import subprocess
import sys

ROOT = subprocess.run(['git', 'rev-parse', '--show-toplevel'], capture_output=True, text=True).stdout.strip() or '.'

LOCAL_ONLY = [
    (re.compile(r'(^|/)[^/]*\.local\.js$'), 'a local settings file (*.local.js): it stays on your PC'),
    (re.compile(r'(^|/)\.dev\.vars'), 'Wrangler secrets (.dev.vars)'),
    (re.compile(r'(^|/)\.env(\.|$)'), 'an environment file (.env)'),
    (re.compile(r'(^|/)\.wrangler/'), "Wrangler's working folder"),
    (re.compile(r'\.(pem|key|p12|pfx)$'), 'a key or certificate file'),
    (re.compile(r'\.mgu$'), 'a built app package (contains the SDK and your relay host)'),
    (re.compile(r'(^|/)(dist|oap-sdk)/'), 'build output / BMW SDK'),
]
PATTERNS = [
    (re.compile(r'(CLOUDFLARE_API_TOKEN|CF_API_TOKEN|CLOUDFLARE_API_KEY|api_token)\s*[=:]\s*["\']?[A-Za-z0-9_\-]{20,}'), 'a Cloudflare token'),
    (re.compile(r'account_id\s*[=:]\s*["\']?[0-9a-f]{32}'), 'a Cloudflare account id'),
    (re.compile(r'\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{40,}'), 'a GitHub token'),
    (re.compile(r'\bAKIA[0-9A-Z]{16}\b'), 'an AWS key'),
    (re.compile(r'\bxox[abprs]-[A-Za-z0-9-]{10,}'), 'a Slack token'),
    (re.compile(r'\bAIza[0-9A-Za-z_\-]{35}\b'), 'a Google API key'),
    (re.compile(r'-----BEGIN [A-Z ]*PRIVATE KEY-----'), 'a private key'),
    (re.compile(r'[Bb]earer\s+[A-Za-z0-9_\-.]{30,}'), 'a bearer token'),
    (re.compile(r'\b(WB[ASXY]|5UX|5YM)[A-HJ-NPR-Z0-9]{14}\b'), 'a VIN'),
]
WORKERS = re.compile(r'([A-Za-z0-9-]+\.)+workers\.dev', re.I)
WORKERS_OK = re.compile(r'(^|\.)example\.workers\.dev$', re.I)
EMAIL = re.compile(r'\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b')
EMAIL_OK = re.compile(r'(@users\.noreply\.github\.com|^noreply@|@example\.(com|org|net)$|@localhost$'
                      r'|\.(mgu|js|json|png|py|sh|html|wad|zip|tar|gz)$)', re.I)   # the last: file names like app@ver.mgu


def git(*args):
    return subprocess.run(['git'] + list(args), cwd=ROOT, capture_output=True).stdout


def files_and_text(all_files):
    if all_files:
        names = git('ls-files', '-z').decode('utf-8', 'replace').split('\0')
        read = lambda n: open(os.path.join(ROOT, n), 'rb').read() if os.path.isfile(os.path.join(ROOT, n)) else b''
    else:
        names = git('diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z').decode('utf-8', 'replace').split('\0')
        read = lambda n: git('show', ':' + n)
    for n in names:
        if n:
            yield n, read(n)


def scan(all_files=False):
    found = []
    for name, data in files_and_text(all_files):
        for rx, why in LOCAL_ONLY:
            if rx.search(name):
                found.append((name, 0, why))
        if b'\0' in data[:8000]:
            continue                       # binary
        for i, line in enumerate(data.decode('utf-8', 'replace').splitlines(), 1):
            if 'secrets-ok' in line:
                continue
            for rx, why in PATTERNS:
                if rx.search(line):
                    found.append((name, i, why))
            for m in WORKERS.finditer(line):
                host = m.group(0)
                if not WORKERS_OK.search(host) and '<' not in line[max(0, m.start() - 40):m.end()]:
                    found.append((name, i, 'a real workers.dev host: keep it in relay_host.local.js'))
            for m in EMAIL.finditer(line):
                if not EMAIL_OK.search(m.group(0)):
                    found.append((name, i, 'an email address'))
    return found


def install():
    hook = os.path.join(ROOT, '.git', 'hooks', 'pre-commit')
    body = '#!/bin/sh\n# installed by kit/tools/check_secrets.py --install\npython kit/tools/check_secrets.py || python3 kit/tools/check_secrets.py\n'
    if os.path.exists(hook) and 'check_secrets.py' not in open(hook, encoding='utf-8', errors='replace').read():
        sys.exit('a different pre-commit hook is already there: ' + hook + ' (add the line above to it yourself)')
    with open(hook, 'w', newline='\n') as f:
        f.write(body)
    os.chmod(hook, 0o755)
    print('installed ' + hook)


if __name__ == '__main__':
    if '--install' in sys.argv:
        install()
        sys.exit(0)
    hits = scan('--all' in sys.argv)
    for name, line, why in hits:
        print('%s%s: %s' % (name, ':' + str(line) if line else '', why))   # never prints the matched text itself
    if hits:
        print('\n%d finding(s): nothing was committed. Remove them (or mark a false alarm with secrets-ok).' % len(hits))
        sys.exit(1)
    print('check_secrets: nothing found')
