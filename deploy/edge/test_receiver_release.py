import contextlib
import importlib.util
import io
import json
import stat
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch, Mock

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('release', HERE / 'receiver-release.py')
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


class Runtime:
    def __init__(self, current):
        self.current = current
        self.pinned = 0
        self.restarts = []
        self.fail = set()
        self.image = 'sha256:' + '0'*64
        self.expected_image = None
        self.status = 'running'
        self.authorized = True
        self.bound = True

    def digest(self):
        return self.current

    def inspect(self):
        if self.expected_image is not None and self.expected_image != self.image:
            raise release.Refused('different image')
        return self.status, self.image

    def verify_v1(self):
        if not self.authorized:
            raise release.Refused('原授权账号不符')

    def verify_bound(self):
        if not self.bound:
            raise release.Refused('未确认绑定')

    def pin(self):
        self.pinned += 1

    def restart(self, expected):
        self.restarts.append(expected)
        self.current = expected
        self.status = 'running'
        if expected in self.fail:
            raise RuntimeError()


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.old = b'SYNTHETIC ORIGINAL'
        self.v1 = release.sha(self.old)
        self.v2 = release.sha((HERE / 'agent.mjs').read_bytes())
        self.active = self.base / 'agent.mjs'
        self.active.write_bytes(self.old)
        (self.base / 'compose.yaml').write_bytes((HERE / 'compose.yaml').read_bytes())
        (self.base / '.env').write_text('do-not-copy-this-marker')
        self.runtime = Runtime(self.v1)
        self.state = self.base / '.receiver-releases'
        m = patch.object(release, 'V1', self.v1)
        m.start()
        self.addCleanup(m.stop)

    def select(self, action, digest=None):
        with contextlib.redirect_stdout(io.StringIO()):
            release.execute(self.base, action, self.runtime, HERE / 'agent.mjs', digest)

    def test_staging_and_explicit_paired_selection(self):
        self.select('1')
        self.assertFalse(self.state.exists())
        with self.assertRaises(release.Refused):
            self.select('2')
        self.select('prepare')
        self.select('prepare')
        self.assertEqual(self.runtime.pinned, 2)
        self.assertEqual(self.runtime.restarts, [])
        self.assertEqual(self.active.read_bytes(), self.old)
        self.select('2')
        self.select('2')
        self.assertEqual(stat.S_IMODE(self.active.stat().st_mode), 0o644)
        self.select('1')
        self.select('1')
        self.assertEqual(self.runtime.restarts, [self.v2,self.v1])
        self.assertEqual(self.active.read_bytes(), self.old)
        for path in self.state.iterdir():
            self.assertNotIn(b'do-not-copy-this-marker', path.read_bytes())

    def test_optional_main_template_is_staged_by_digest_without_changing_either_project(self):
        candidate = self.base / 'incoming'
        candidate.mkdir()
        (candidate / 'agent.mjs').write_bytes((HERE / 'agent.mjs').read_bytes())
        self.select('prepare')  # existing code-only archives
        self.assertEqual(list(self.state.glob('*.qq-main.yaml')), [])
        overlay = candidate / 'compose.qq-main.yaml'
        for data in [b'first overlay', b'second overlay', b'first overlay']:
            overlay.write_bytes(data)
            with contextlib.redirect_stdout(io.StringIO()):
                release.execute(self.base, 'prepare', self.runtime, candidate / 'agent.mjs', main_template=overlay)
            self.assertEqual((self.state / f'{self.v2}.{release.sha(data)}.qq-main.yaml').read_bytes(), data)
        self.assertEqual(len(list(self.state.glob('*.qq-main.yaml'))), 2)
        self.assertEqual(self.active.read_bytes(), self.old)
        self.assertFalse((self.base / 'compose.qq-main.yaml').exists())
        self.assertEqual(self.runtime.restarts, [])

    def test_unknown_baseline_and_running_mismatch_are_refused(self):
        self.active.write_bytes(b"const VERSION = 'edge-0.1.0';")
        with self.assertRaises(release.Refused):
            self.select('prepare')
        self.assertEqual(self.runtime.pinned, 0)
        self.active.write_bytes(self.old)
        self.runtime.current = self.v2
        with self.assertRaises(release.Refused):
            self.select('prepare')
        self.assertEqual(self.runtime.pinned, 0)

    def test_failed_switch_recreates_and_verifies_original(self):
        self.select('prepare')
        self.runtime.fail.add(self.v2)
        with self.assertRaisesRegex(release.Refused, '已恢复并核对'):
            self.select('2')
        self.assertEqual(self.runtime.restarts, [self.v2,self.v1])
        self.assertEqual(self.active.read_bytes(), self.old)
        self.assertFalse((self.state / 'pending.json').exists())

    def test_interrupted_switch_recoverable_without_guessing(self):
        self.select('prepare')
        self.runtime.fail.update([self.v1,self.v2])
        with self.assertRaisesRegex(release.Refused, '回执待核对'):
            self.select('2')
        self.assertTrue((self.state / 'pending.json').exists())
        with self.assertRaises(release.Refused):
            self.select('prepare')
        self.runtime.fail.clear()
        self.select('1')
        self.assertFalse((self.state / 'pending.json').exists())
        self.assertEqual(self.runtime.current, self.v1)

    def test_exact_digest_select_after_two_parallel_preparations(self):
        files = [HERE / 'agent.mjs', self.base / 'alternate.mjs']
        files[1].write_bytes(files[0].read_bytes()+b'\n// build B\n')
        def prepare(file):
            release.execute(self.base, 'prepare', self.runtime, file)
        with contextlib.redirect_stdout(io.StringIO()), ThreadPoolExecutor(2) as pool:
            list(pool.map(prepare, files))
        # Deliberately make B latest; selection of A must not follow the mutable pointer.
        with contextlib.redirect_stdout(io.StringIO()):
            prepare(files[1])
        self.select('2', self.v2)
        self.assertEqual(self.active.read_bytes(), files[0].read_bytes())
        with self.assertRaises(release.Refused):
            self.select('2', '9'*64)
        self.assertEqual(self.runtime.restarts, [self.v2])

    def test_online_without_recovery_never_verifies_new_or_reused_v2(self):
        events = [json.dumps({'msg':'stone house edge starting','version':'edge-0.2.0'}),
                  json.dumps({'msg':'state reported','state':'online'})]
        self.assertFalse(release.startup_ready(events, self.v2))
        events.append(json.dumps({'msg':'qq recovery verified'}))
        self.assertTrue(release.startup_ready(events, self.v2))
        self.assertFalse(release.startup_ready(events + events[:2], self.v2))
        self.select('prepare')
        self.select('2', self.v2)
        self.runtime.bound = False
        with self.assertRaisesRegex(release.Refused, '未确认绑定'):
            self.select('2', self.v2)
        self.assertEqual(self.runtime.restarts, [self.v2])

    def test_wrong_local_qq_prevents_v1_activation_and_noop(self):
        self.runtime.authorized = False
        with self.assertRaises(release.Refused):
            self.select('1')
        self.runtime.authorized = True
        self.select('prepare')
        self.select('2', self.v2)
        self.runtime.authorized = False
        with self.assertRaises(release.Refused):
            self.select('1')
        self.assertEqual(self.active.read_bytes(), (HERE / 'agent.mjs').read_bytes())
        self.assertEqual(self.runtime.restarts, [self.v2])

    def test_stopped_archived_receiver_recovers_only_with_known_image_and_owner(self):
        self.select('prepare')
        self.select('2', self.v2)
        self.runtime.status = 'exited'
        original = self.runtime.image
        self.runtime.image = 'sha256:' + '1'*64
        with self.assertRaises(release.Refused):
            self.select('1')
        self.runtime.image = original
        self.runtime.authorized = False
        with self.assertRaises(release.Refused):
            self.select('1')
        self.assertEqual(self.runtime.restarts, [self.v2])
        self.runtime.authorized = True
        self.select('1')
        self.assertEqual(self.runtime.restarts, [self.v2,self.v1])
        self.assertEqual(self.active.read_bytes(), self.old)

    def test_prepare_known_stopped_receiver_with_live_owner_verification(self):
        self.select('prepare')
        self.runtime.status = 'exited'
        self.runtime.authorized = False
        with self.assertRaises(release.Refused):
            self.select('prepare')
        self.runtime.authorized = True
        self.select('prepare')
        self.assertEqual(self.runtime.restarts, [])

    def test_group_filter_blocks_legacy_selection_and_rollback(self):
        self.select('prepare')
        (self.base / '.env').write_text('STONEHOUSE_QQ_FULL_GROUP_IDS=12345\n')
        with self.assertRaisesRegex(release.Refused, '指定群范围'):
            self.select('1')
        self.runtime.stop = Mock()
        self.runtime.fail.add(self.v2)
        with self.assertRaises(release.Refused):
            self.select('2', self.v2)
        self.runtime.stop.assert_called_once()
        self.assertNotIn(self.v1, self.runtime.restarts)

    def test_stopped_probe_uses_only_local_token_no_mounts_and_rejects_bind_drift(self):
        runtime = release.Runtime(self.base)
        runtime.expected_image = self.runtime.image
        mounts = [{'Type':'bind','RW':False,'Source':str(self.active),'Destination':'/app/agent.mjs'}]
        env = self.base / '.env'
        env.write_text('STONEHOUSE_QQ_ACCOUNT_ID=12345\nNAPCAT_WS_TOKEN=ob-test\nSTONEHOUSE_EDGE_TOKEN=sg-private\n')
        env.chmod(0o600)
        conf = self.base / 'napcat/config'
        conf.mkdir(parents=True)
        (conf / 'onebot11_12345.json').write_text(json.dumps({'network':{'websocketServers':[
            {'enable':True,'name':'Stone House QQ','port':3001,'token':'ob-test'}]}}))
        def command(args, timeout=20, input_data=None):
            if args[1:3] == ['compose','ps']:
                return b'f'*64
            if args[1] == 'inspect':
                return ('exited\n'+self.runtime.image+'\nnode:22-alpine\nedge\n'+json.dumps(['node','/app/agent.mjs'])+'\n'+json.dumps(mounts)).encode()
            if args[1:3] == ['image','inspect']:
                return self.runtime.image.encode()
            self.assertEqual(args[:3], ['docker','run','--rm'])
            self.assertEqual(input_data, b'ob-test')
            self.assertIn(self.runtime.image, args)
            self.assertIn('--read-only',args)
            self.assertIn('--log-driver',args)
            self.assertNotIn('-v',args)
            self.assertNotIn('--env-file',args)
            self.assertNotIn('sg-private',str(args))
            return b'12345'
        runtime.run = Mock(side_effect=command)
        runtime.verify_v1()
        for change in [{'RW':True}, {'Source':'/tmp/other.mjs'}]:
            original = dict(mounts[0]); mounts[0].update(change)
            with self.assertRaises(release.Refused):
                runtime.verify_v1()
            mounts[0] = original
        env.write_text('NAPCAT_WS_TOKEN=ob-test\n')
        with self.assertRaises(release.Refused):
            runtime.verify_v1()
        self.assertNotIn('STONEHOUSE_QQ_ACCOUNT_ID',env.read_text())

    def test_tampered_release_or_compose_never_restarted(self):
        self.select('prepare')
        (self.state / (self.v2+'.mjs')).write_bytes(b'corrupt')
        with self.assertRaises(release.Refused):
            self.select('2')
        (self.base / 'compose.yaml').write_text('changed')
        with self.assertRaises(release.Refused):
            self.select('1')
        self.assertEqual(self.runtime.restarts, [])


if __name__ == '__main__':
    unittest.main()
