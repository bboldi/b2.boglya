"""Initialize push (VAPID) credentials in a deployment's .env on the host without printing secrets.

Usage (piped over SSH): python3 - <env file> <image> <public URL>
"""
import json
import os
from pathlib import Path
import stat
import sys
import subprocess
import tempfile

KEYS = ('VAPID_SUBJECT', 'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY')


def configure(path, image, url):
    original = path.read_text()
    present = {}
    for line in original.splitlines():
        key, separator, value = line.partition('=')
        if separator and key.strip() in KEYS:
            present[key.strip()] = value.strip().strip('\"\x27')
    if all(present.get(key) for key in KEYS):
        print('Push configuration preserved')
        return
    if any(present.get(key) for key in KEYS):
        raise RuntimeError('Incomplete VAPID configuration; existing keys were not changed')
    generated = subprocess.run([
        'docker', 'run', '--rm', '--entrypoint', 'node', image, '-e',
        "process.stdout.write(JSON.stringify(require('/app/packages/server/node_modules/web-push').generateVAPIDKeys()))",
    ], capture_output=True, text=True)
    if generated.returncode:
        raise RuntimeError('Could not generate VAPID keys')
    keys = json.loads(generated.stdout)
    values = (url, keys['publicKey'], keys['privateKey'])
    if any(not isinstance(value, str) or not value or '\n' in value or '\r' in value for value in values):
        raise RuntimeError('Invalid generated VAPID keys')
    # Replace only empty VAPID entries; preserve every unrelated setting and file ownership.
    lines = [line for line in original.splitlines() if line.partition('=')[0].strip() not in KEYS]
    updated = '\n'.join(lines) + '\n' + '\n'.join(f'{key}={value}' for key, value in zip(KEYS, values)) + '\n'
    metadata = path.stat()
    fd, name = tempfile.mkstemp(prefix='.push-', dir=path.parent)
    try:
        with os.fdopen(fd, 'w') as target:
            os.fchmod(target.fileno(), stat.S_IMODE(metadata.st_mode) & 0o600)
            os.fchown(target.fileno(), metadata.st_uid, metadata.st_gid)
            target.write(updated)
            target.flush()
            os.fsync(target.fileno())
        os.replace(name, path)
    finally:
        if os.path.exists(name):
            os.unlink(name)
    print('Push configuration initialized')


if __name__ == '__main__':
    try:
        env, image, url = sys.argv[1:4]
        configure(Path(env), image, url)
    except Exception:
        raise SystemExit('Push setup failed; inspect configuration privately') from None
