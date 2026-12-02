#!/usr/bin/env python3
"""Copy the newest complete Boglya backup to a local directory or user@host:/directory."""
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import subprocess
import sys
import uuid


def manifest_at(directory):
    manifest = directory / 'manifest.json'
    database = directory / 'boglya.sqlite'
    if manifest.is_symlink() or database.is_symlink() or not manifest.is_file() or not database.is_file():
        raise ValueError('Backup files must be regular files')
    raw = manifest.read_bytes()
    m = json.loads(raw)
    if (not isinstance(m, dict) or type(m.get('version')) is not int or m.get('version') != 1 or m.get('complete') is not True or
            not isinstance(m.get('createdAt'), str) or not isinstance(m.get('files'), list) or len(m['files']) != 1 or
            not isinstance(m['files'][0], dict) or
            m['files'][0].get('path') != 'boglya.sqlite' or
            not re.fullmatch(r'[a-f0-9]{64}', m['files'][0].get('sha256', ''))):
        raise ValueError('Invalid or incomplete backup manifest')
    from datetime import datetime
    created_at = datetime.fromisoformat(m['createdAt'].replace('Z', '+00:00'))
    if created_at.tzinfo is None:
        raise ValueError('Backup time needs a timezone')
    with database.open('rb') as f:
        digest = hashlib.file_digest(f, 'sha256').hexdigest()
    if digest != m['files'][0]['sha256']:
        raise ValueError('Backup checksum mismatch')
    return created_at, hashlib.sha256(raw).hexdigest()


# Executed at the destination after transfer. Exact source manifest and database bytes must agree.
VERIFY = r'''
import hashlib, json, os, pathlib, shutil, sys
staged, final, expected = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2]), sys.argv[3]
def verify(root):
    mpath, dbpath = root / 'manifest.json', root / 'boglya.sqlite'
    if root.is_symlink() or mpath.is_symlink() or dbpath.is_symlink():
        raise ValueError('Symlinks are not backup files')
    raw = mpath.read_bytes()
    if hashlib.sha256(raw).hexdigest() != expected:
        raise ValueError('Destination manifest differs from source')
    m = json.loads(raw)
    with dbpath.open('rb') as f:
        if hashlib.file_digest(f, 'sha256').hexdigest() != m['files'][0]['sha256']:
            raise ValueError('Destination backup checksum mismatch')
verify(staged)
if final.exists():
    verify(final)
    shutil.rmtree(staged)
else:
    os.rename(staged, final)
print(str(final))
'''


def main():
    if len(sys.argv) != 3:
        raise ValueError('Usage: copy-backup.py BACKUP_ROOT TARGET_DIRECTORY (local or user@host:/path)')
    root, target = Path(sys.argv[1]).resolve(), sys.argv[2]
    candidates = []
    for directory in root.iterdir():
        if not directory.is_dir() or directory.is_symlink():
            continue
        try:
            created_at, checksum = manifest_at(directory)
            candidates.append((created_at, directory.name, directory, checksum))
        except (ValueError, OSError, KeyError, TypeError):
            continue
    if not candidates:
        raise ValueError('No complete checksum-verified backup found')
    _, name, source, checksum = max(candidates)
    stage_name = '.boglya-copy-' + uuid.uuid4().hex
    if ':' in target:
        host, destination = target.split(':', 1)
        if not re.fullmatch(r'[a-zA-Z0-9_][a-zA-Z0-9_.@-]*', host) or not destination.startswith('/'):
            raise ValueError('Remote target must be user@host:/absolute/path')
        staged, final = destination.rstrip('/') + '/' + stage_name, destination.rstrip('/') + '/' + name

        def remote(code, *args):
            command = 'python3 -c ' + shlex.quote(code) + ' ' + ' '.join(shlex.quote(arg) for arg in args)
            subprocess.run(['ssh', '--', host, command], check=True)

        remote('import os,sys; os.umask(0o077); os.makedirs(sys.argv[1],exist_ok=True); os.mkdir(sys.argv[2],0o700)', destination, staged)
        try:
            subprocess.run(['rsync', '-a', '--protect-args', '--chmod=D700,F600', '--', str(source / 'boglya.sqlite'), str(source / 'manifest.json'), host + ':' + staged + '/'], check=True)
            remote(VERIFY, staged, final, checksum)
        except BaseException:
            remote('import shutil,sys; shutil.rmtree(sys.argv[1],ignore_errors=True)', staged)
            raise
    else:
        destination = Path(target).resolve()
        destination.mkdir(mode=0o700, parents=True, exist_ok=True)
        staged, final = destination / stage_name, destination / name
        staged.mkdir(mode=0o700)
        try:
            for filename in ['boglya.sqlite', 'manifest.json']:
                shutil.copyfile(source / filename, staged / filename)
                (staged / filename).chmod(0o600)
            subprocess.run([sys.executable, '-c', VERIFY, str(staged), str(final), checksum], check=True)
        finally:
            if staged.exists():
                shutil.rmtree(staged)


if __name__ == '__main__':
    os.umask(0o077)
    try:
        main()
    except Exception as error:
        print('Backup copy failed: ' + str(error), file=sys.stderr)
        sys.exit(1)
