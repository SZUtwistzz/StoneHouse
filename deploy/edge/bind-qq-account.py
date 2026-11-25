#!/usr/bin/env python3
"""Pin the existing private receiver to its verified secondary QQ. Run in the Guangzhou deployment."""
import hmac
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

DEFAULT_DIR = Path('/opt/stonehouse-edge')
FIELD = 'STONEHOUSE_QQ_ACCOUNT_ID'
# All credentials stay in the existing edge container. Capture the numeric response privately.
PROBE = """
const socket = new WebSocket('ws://127.0.0.1:3001?access_token=' + encodeURIComponent(process.env.NAPCAT_WS_TOKEN));
const stop = code => { socket.close(); process.exit(code); };
const timer = setTimeout(() => stop(1), 8000);
socket.onopen = () => socket.send(JSON.stringify({action:'get_status',params:{},echo:'state'}));
socket.onmessage = e => {
  const r = JSON.parse(e.data);
  if (r.echo === 'state') {
    if (r.status !== 'ok' || r.data?.online !== true) return stop(1);
    socket.send(JSON.stringify({action:'get_login_info',params:{},echo:'identity'}));
  }
  if (r.echo === 'identity') {
    if (r.status !== 'ok') return stop(1);
    clearTimeout(timer);
    process.stdout.write(String(r.data?.user_id), () => stop(0));
  }
};
socket.onerror = () => stop(1);
"""


def env_field(lines, name):
    values = [line.partition('=')[2] for line in lines if line.startswith(name + '=')]
    if len(values) > 1:
        raise ValueError()
    return values[0] if values else None


def verify_and_pin(directory, probe, require_existing=False):
    env = directory / '.env'
    original = env.read_bytes()
    lines = original.decode().splitlines()
    token = env_field(lines, 'NAPCAT_WS_TOKEN')
    if not token or env.is_symlink() or env.stat().st_mode & 0o077:
        raise ValueError()
    matches = []
    for path in (directory / 'napcat/config').glob('onebot11*.json'):
        conf = json.loads(path.read_text())
        for endpoint in conf.get('network', {}).get('websocketServers', []):
            if endpoint.get('enable') is True and str(endpoint.get('port')) == '3001':
                match = re.fullmatch(r'onebot11_([1-9][0-9]{4,11})\.json', path.name)
                if not match or endpoint.get('name') != 'Stone House QQ' or not hmac.compare_digest(endpoint.get('token', ''), token):
                    raise ValueError()
                matches.append(match[1])
    if len(matches) != 1 or probe(directory) != matches[0]:
        raise ValueError()
    account = matches[0]
    existing = env_field(lines, FIELD)
    if existing is not None:
        if existing != account:
            raise ValueError()
        return
    if require_existing:
        raise ValueError()
    # Preserve other settings byte-for-byte and the original ownership. Atomic, private update.
    with tempfile.NamedTemporaryFile(dir=directory, delete=False) as out:
        tmp = Path(out.name)
        try:
            meta = env.stat()
            os.fchown(out.fileno(), meta.st_uid, meta.st_gid)
            out.write(original + (b'' if original.endswith(b'\n') else b'\n') + f'{FIELD}={account}\n'.encode())
            out.flush()
            os.fsync(out.fileno())
            if env.read_bytes() != original:
                raise ValueError()
            os.replace(tmp, env)
        finally:
            tmp.unlink(missing_ok=True)


def probe(directory):
    process = subprocess.run(['docker', 'compose', 'exec', '-T', 'edge', 'node', '--input-type=module', '-e', PROBE],
                             cwd=directory, capture_output=True, timeout=12, check=True)
    return process.stdout.decode().strip()


if __name__ == '__main__':
    try:
        verify_and_pin(DEFAULT_DIR, probe)
    except Exception:
        sys.exit('QQ 账号绑定未通过。请私下核对已授权的小号、唯一启用的 3001 配置、运行中的节点和 .env 权限。')
    print('已核对授权小号绑定。')
