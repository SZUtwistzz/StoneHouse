"""Install the public VAPID key and monitor token hash on the existing SG mail volume."""
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path


def main():
    root = Path('/srv/stone-house-private')
    device = subprocess.check_output(['findmnt', '-n', '-o', 'SOURCE', '-T', str(root)], text=True).strip()
    if device != '/dev/mapper/stone-house-mail' or not os.path.ismount(root):
        raise ValueError('mail volume unavailable')
    config = json.loads(sys.stdin.buffer.read(2049))
    if set(config) != {'publicKey', 'tokenHash'} or not re.fullmatch(r'[A-Za-z0-9_-]{87}', config['publicKey']) or not re.fullmatch(r'[A-Za-z0-9_-]{43}', config['tokenHash']):
        raise ValueError('invalid public configuration')
    path = root / 'data' / 'ops-push.json'
    if path.exists():
        if json.loads(path.read_bytes()) != config:
            raise ValueError('identity differs')
        return
    fd, temporary = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, 'w') as out:
            json.dump(config, out)
            os.fchmod(out.fileno(), 0o400)
            os.fchown(out.fileno(), 1000, 1000)
            out.flush()
            os.fsync(out.fileno())
        try:
            os.link(temporary, path)
        except FileExistsError:
            if json.loads(path.read_bytes()) != config:
                raise ValueError('identity differs')
        directory = os.open(path.parent, os.O_RDONLY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        os.unlink(temporary)


if __name__ == '__main__':
    try:
        main()
    except Exception:
        sys.exit('Monitor configuration not accepted. Verify the encrypted mount and the existing Guangzhou identity.')
