#!/usr/bin/env python3
"""Guangzhou half of the protocol-paired QQ receiver selector. The shell driver supplies only code."""
import fcntl
import hashlib
import json
import os
import re
import runpy
import subprocess
import sys
import tempfile
import time
from pathlib import Path

BASE = Path('/opt/stonehouse-edge')
V1 = 'ce047be18507aadcbdf84350a3d977691fb3d59a526918b29d7edc9079e28781'
COMPOSE = 'f02fe3b23acc33425a5623509184ef0aec88243bb2837ad6ec716d1adce1621a'
PKG = Path(__file__).resolve().parent


class Refused(Exception):
    pass


def sha(data):
    return hashlib.sha256(data).hexdigest()


def checked(path, expected=None):
    if not path.is_file() or path.is_symlink():
        raise Refused('缺少常规部署文件。')
    data = path.read_bytes()
    if expected and sha(data) != expected:
        raise Refused('部署摘要不符。')
    return data


def write(path, data, mode=0o600):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        stage = Path(tmp.name)
        try:
            os.fchmod(tmp.fileno(), mode)
            tmp.write(data)
            tmp.flush()
            os.fsync(tmp.fileno())
            os.replace(stage, path)
            d = os.open(path.parent, os.O_RDONLY)
            try:
                os.fsync(d)
            finally:
                os.close(d)
        finally:
            stage.unlink(missing_ok=True)


class Runtime:
    def __init__(self, base):
        self.base = base
        self.expected_image = None

    def run(self, args, timeout=20, input_data=None):
        # Never emit container output, configuration, identifiers or tokens on errors.
        return subprocess.run(args, cwd=self.base, capture_output=True, timeout=timeout, input=input_data, check=True).stdout

    def digest(self):
        js = "process.stdout.write(require('crypto').createHash('sha256').update(require('fs').readFileSync('/app/agent.mjs')).digest('hex'))"
        return self.run(['docker','compose','exec','-T','edge','node','-e',js]).decode()

    def pin(self):
        bind = runpy.run_path(str(PKG / 'bind-qq-account.py'))
        try:
            bind['verify_and_pin'](self.base, bind['probe'])
        except Exception:
            raise Refused('授权小号绑定未通过，已保留运行中的接收器。') from None

    def inspect(self):
        cid = self.run(['docker', 'compose', 'ps', '--all', '-q', 'edge']).decode().strip()
        if not re.fullmatch(r'[0-9a-f]{12,64}', cid):
            raise Refused('未找到唯一的原接收器容器。')
        fmt = '{{.State.Status}}\n{{.Image}}\n{{.Config.Image}}\n{{index .Config.Labels "com.docker.compose.service"}}\n{{json .Config.Cmd}}\n{{json .Mounts}}'
        status, image, name, service, cmd, mounts = self.run(['docker', 'inspect', '-f', fmt, cid]).decode().splitlines()
        binds = json.loads(mounts)
        if (status not in ('running', 'exited') or name != 'node:22-alpine' or service != 'edge'
                or json.loads(cmd) != ['node','/app/agent.mjs'] or len(binds) != 1
                or not re.fullmatch('sha256:[0-9a-f]{64}', image)
                or (self.expected_image is not None and image != self.expected_image)):
            raise Refused('接收器容器、镜像或配置与已验收版本不一致。')
        bind = binds[0]
        if (bind.get('Type') != 'bind' or bind.get('RW') is not False or bind.get('Destination') != '/app/agent.mjs'
                or bind.get('Source') != str(self.base / 'agent.mjs')):
            raise Refused('接收器只读挂载与已验收路径不符。')
        if self.run(['docker','image','inspect','-f','{{.Id}}','node:22-alpine']).decode().strip() != image:
            raise Refused('本机镜像标签已变更，请先核对部署来源。')
        return status, image

    def verify_v1(self):
        bind = runpy.run_path(str(PKG / 'bind-qq-account.py'))
        status, image = self.inspect()
        def probe(directory):
            if status == 'running':
                return bind['probe'](directory)
            if not self.expected_image or image != self.expected_image:
                raise Refused('原接收器已停止，镜像来源未核实。')
            # Give the independent probe only the local OneBot token on stdin. Neither the
            # permanent container env nor chat storage is mounted or passed to the one-shot.
            lines = (directory / '.env').read_text().splitlines()
            token = bind['env_field'](lines, 'NAPCAT_WS_TOKEN')
            if not token:
                raise ValueError()
            js = "process.env.NAPCAT_WS_TOKEN=(await import('node:fs')).readFileSync(0,'utf8');\n" + bind['PROBE']
            return self.run(['docker','run','--rm','--pull','never','--read-only','--network','host',
                             '--cap-drop','ALL','--security-opt','no-new-privileges','--user','node',
                             '--log-driver','none','-i',image,'node','--input-type=module','-e',js],
                            input_data=token.encode()).decode().strip()
        try:
            bind['verify_and_pin'](self.base, probe, require_existing=True)
        except Exception:
            raise Refused('原版接收器仅可用于原授权 QQ 小号，现有绑定未核对通过。') from None

    def verify_bound(self):
        # A no-op selection may occur long after startup: check today's signed-in QQ against
        # the actual running receiver pin and the existing SG binding. No chats, writes or logs.
        bind = runpy.run_path(str(PKG / 'bind-qq-account.py'))
        js = """
        try {
          const login = (await import('node:fs')).readFileSync(0,'utf8');
          if (login !== process.env.STONEHOUSE_QQ_ACCOUNT_ID || !/^[1-9][0-9]{4,11}$/.test(login)) throw Error();
          const url = new URL(process.env.STONEHOUSE_URL);
          if (!['http://127.0.0.1:5175','http://localhost:5175','http://[::1]:5175'].includes(url.origin)
            || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw Error();
          const res = await fetch(new URL('/v1/bridge/qq/recovery/verify',url), {
            method:'POST', redirect:'error', signal:AbortSignal.timeout(5000),
            headers:{'authorization':'Bearer '+process.env.STONEHOUSE_EDGE_TOKEN,'content-type':'application/json'},
            body: JSON.stringify({accountId:login})
          });
          if (res.status !== 200 || (await res.json())?.verified !== true) throw Error();
          process.stdout.write('verified');
        } catch { process.exitCode = 1; }
        """
        try:
            account = bind['probe'](self.base)
            if not re.fullmatch('[1-9][0-9]{4,11}', account):
                raise ValueError()
            result = self.run(['docker','compose','exec','-T','edge','node','--input-type=module','-e',js],
                              input_data=account.encode())
            if result != b'verified':
                raise ValueError()
        except Exception:
            raise Refused('现有运行接收器未通过当前小号与新加坡已绑定恢复接口的只读核验。') from None

    def stop(self):
        self.run(['docker','compose','stop','edge'])

    def restart(self, expected):
        self.run(['docker','compose','up','-d','--no-deps','--force-recreate','--pull','never','edge'], 120)
        cid = self.run(['docker','compose','ps','-q','edge']).decode().strip()
        if not re.fullmatch(r'[0-9a-f]{12,64}', cid):
            raise Refused('接收器容器未就绪。')
        deadline = time.monotonic() + 70
        while time.monotonic() < deadline:
            # Only inspect this newly created container. fixed JSON events attest to its login + SG acknowledgement.
            try:
                since = self.run(['docker','inspect','-f','{{.State.StartedAt}}',cid]).decode().strip()
                events = self.run(['docker','logs','--since',since,cid]).splitlines()
                if startup_ready(events, expected) and self.digest() == expected:
                    if expected != V1:
                        self.verify_bound()
                    else:
                        try:
                            self.verify_v1()
                        except Refused:
                            self.run(['docker','stop',cid])
                            raise
                    return
            except (OSError, subprocess.SubprocessError):
                pass
            time.sleep(1)
        raise Refused('新容器在验收时限内未能确认账号在线和回执。')


def startup_ready(events, expected):
    version = 'edge-0.1.0' if expected == V1 else 'edge-0.2.0'
    started = online = recovered = False
    for line in events:
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if not isinstance(row, dict):
            continue
        if row.get('msg') == 'stone house edge starting':
            started = row.get('version') == version
            online = recovered = False
        elif started and row.get('msg') == 'state reported':
            online = row.get('state') == 'online'
            if not online:
                recovered = False
        elif started and row.get('msg') == 'qq recovery verified':
            recovered = True
    return started and online and (expected == V1 or recovered)


def execute(base, action, runtime, candidate=None, expected_digest=None, main_template=None):
    active = base / 'agent.mjs'
    config = checked(base / 'compose.yaml', COMPOSE)
    archive = base / '.receiver-releases'
    if action in ('1', '2') and not archive.exists():
        if action == '2':
            raise Refused('请先运行 --prepare。')
        checked(active, V1)
        if runtime.digest() != V1:
            raise Refused('运行容器不匹配已核对的 v1。')
        runtime.verify_v1()
        print('QQ 接收器版本已核对', action, V1)
        return
    archive.mkdir(mode=0o700, exist_ok=True)
    if archive.is_symlink() or archive.stat().st_mode & 0o077:
        raise Refused('接收器版本目录权限异常。')
    with (archive / 'lock').open('ab') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        def obj(digest):
            if not isinstance(digest, str) or not re.fullmatch('[0-9a-f]{64}', digest):
                raise Refused('接收器版本索引无效。')
            return archive / (digest + '.mjs')

        def saved(digest):
            return checked(obj(digest), digest)

        def keep(data):
            key = sha(data)
            if obj(key).exists():
                saved(key)
            else:
                write(obj(key), data)
            return key

        state = archive / 'prepared.json'
        pending = archive / 'pending.json'
        current = sha(checked(active))
        if state.exists():
            manifest = json.loads(checked(state))
            saved(V1)
            checked(archive / 'compose.yaml', COMPOSE)
            if current != V1:
                saved(current)
        elif current != V1:
            raise Refused('尚未保存原版，当前文件并非已核对的 v1。')
        else:
            manifest = {}

        interrupted = json.loads(checked(pending)) if pending.exists() else None
        if interrupted:
            if action == 'prepare':
                raise Refused('上次切换未结束，请先重新选择 1 或 2。')
            if current not in (interrupted['from'], interrupted['to'], interrupted.get('observed')):
                raise Refused('运行文件与待恢复记录不一致。')
        runtime.expected_image = manifest.get('image')
        status, image = runtime.inspect()
        if status == 'running':
            permitted = {current}
            if interrupted:
                permitted.update([interrupted['from'], interrupted['to'], interrupted.get('observed')])
            if runtime.digest() not in permitted:
                raise Refused('运行容器与宿主机文件不同，已保留现场。')
        elif not state.exists() or runtime.expected_image != image:
            raise Refused('已停止的容器没有经过核验的原镜像记录。')


        if action == 'prepare':
            data = checked(candidate)
            if data.count(b"const VERSION = 'edge-0.2.0';") != 1 or b"'/v1/bridge/qq/recovery'" not in data:
                raise Refused('待准备文件未声明受支持的 QQ v2 协议。')
            if status == 'running':
                runtime.pin()
            else:
                runtime.verify_v1()  # independently verify the pinned live login without starting the old receiver
            if not state.exists():
                keep(checked(active, V1))
                write(archive / 'compose.yaml', config)
            digest = keep(data)
            if main_template is not None:
                template = checked(main_template)
                key = sha(template)
                path = archive / f'{digest}.{key}.qq-main.yaml'
                if path.exists():
                    checked(path, key)
                else:
                    write(path, template)
            write(state, json.dumps({'v2': digest, 'image': image}).encode())
            print('已准备 QQ 接收器 v2', digest)
            return

        if action == '1':
            desired = V1
        elif action == '2' and state.exists():
            desired = expected_digest if expected_digest is not None else manifest['v2']
            if desired == V1:
                raise Refused('v2 暂存索引无效。')
            saved(desired)
        else:
            raise Refused('请先运行 --prepare。')
        # A rollback to a legacy receiver would silently widen this account's configured group scope.
        restricted = any(line.startswith('STONEHOUSE_QQ_FULL_GROUP_IDS=') for line in (base / '.env').read_text().splitlines())
        def supports_scope(data):
            return not restricted or b'process.env.STONEHOUSE_QQ_FULL_GROUP_IDS' in data

        if not supports_scope(saved(desired)):
            raise Refused('该版本不支持小号的指定群范围。请使用支持此配置的版本。')
        if desired == V1:
            runtime.verify_v1()
        if current == desired and status == 'running' and not interrupted:
            if desired != V1:
                runtime.verify_bound()
            print('QQ 接收器版本已核对', action, desired)
            return
        prior = interrupted['from'] if interrupted else current
        prior_data = saved(prior)
        desired_data = saved(desired)
        write(pending, json.dumps({'from': prior, 'to': desired, 'observed': current}).encode())
        try:
            write(active, desired_data, 0o644)
            runtime.restart(desired)
        except (Exception, KeyboardInterrupt):
            try:
                if not supports_scope(prior_data):
                    runtime.stop()
                    raise Refused('原接收器无法遵守当前群范围，已停止。')
                if prior == V1:
                    runtime.verify_v1()
                write(active, prior_data, 0o644)
                runtime.restart(prior)
                pending.unlink()
            except (Exception, KeyboardInterrupt):
                raise Refused('切换失败，已尝试恢复原版。回执待核对，请重试选定版本。') from None
            raise Refused('切换失败，已恢复并核对原接收器。') from None
        pending.unlink()
        print('QQ 接收器已切换并核对', action, desired)


if __name__ == '__main__':
    try:
        if len(sys.argv) not in (2,3) or sys.argv[1] not in ('prepare','1','2'):
            raise Refused('操作无效。')
        expected = sys.argv[2] if len(sys.argv) == 3 else None
        if expected is not None and (sys.argv[1] != '2' or not re.fullmatch('[0-9a-f]{64}', expected)):
            raise Refused('接收器版本摘要无效。')
        template = PKG / 'compose.qq-main.yaml'
        execute(BASE, sys.argv[1], Runtime(BASE), PKG / 'agent.mjs', expected,
                template if sys.argv[1] == 'prepare' and template.exists() else None)
    except Refused as e:
        sys.exit(str(e))
    except (OSError, ValueError, KeyError, subprocess.SubprocessError):
        sys.exit('接收器部署检查失败，请私下核对 SSH、容器和已保存版本。')
