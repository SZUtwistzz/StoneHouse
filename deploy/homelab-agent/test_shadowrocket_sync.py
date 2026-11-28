import importlib.util
import io
import json
import os
import plistlib
import stat
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path

MODULE_PATH = Path(__file__).with_name("shadowrocket-sync.py")
SPEC = importlib.util.spec_from_file_location("shadowrocket_sync", MODULE_PATH)
assert SPEC and SPEC.loader
mod = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(mod)


def make_archive(servers: list[dict]) -> bytes:
    """Build a synthetic NSKeyedArchiver bplist matching Shadowrocket ServerManager's layout."""
    objs: list = ["$null"]

    def intern(val):
        idx = len(objs)
        objs.append(val)
        return plistlib.UID(idx)

    cls_array = intern({"$classname": "NSMutableArray", "$classes": ["NSMutableArray", "NSArray", "NSObject"]})
    cls_server = intern({"$classname": "DLWServer", "$classes": ["DLWServer", "NSObject"]})
    cls_mstr = intern({"$classname": "NSMutableString", "$classes": ["NSMutableString", "NSString", "NSObject"]})

    srv_uids = []
    for s in servers:
        rec = {"$class": cls_server}
        for k, v in s.items():
            if k == "chain" and v:
                rec[k] = intern({"$class": cls_mstr, "NS.string": v})
            elif isinstance(v, str):
                rec[k] = intern(v)
            else:
                rec[k] = v
        srv_uids.append(intern(rec))

    root_uid = intern({"$class": cls_array, "NS.objects": srv_uids})
    plist = {
        "$version": 100000,
        "$archiver": "NSKeyedArchiver",
        "$top": {"root": root_uid},
        "$objects": objs,
    }
    return plistlib.dumps(plist, fmt=plistlib.FMT_BINARY)


SYNTHETIC_SERVERS = [
    {
        "uuid": "11111111-1111-1111-1111-111111111111",
        "title": "纽约静态住宅 198.51.100.10",
        "type": "VLESS",
        "host": "198.51.100.10",
        "port": 443,
        "password": "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        "tls": True,
        "peer": "ny-sni.example.invalid",
        "publicKey": "FAKE-REALITY-PUBKEY-001",
        "shortId": "abcd1234",
        "tlsProfile": "chrome",
        "xtls": 2,
        "obfs": "none",
        "udp": 1,
        "flag": "US",
    },
    {
        "uuid": "22222222-2222-2222-2222-222222222222",
        "title": "洛杉矶 VPS SSH",
        "type": "SSH",
        "host": "vps.example.invalid",
        "port": 2222,
        "user": "probe-user",
        "password": "FAKE-SSH-PASSWORD",
        "flag": "US",
    },
    {
        "uuid": "33333333-3333-3333-3333-333333333333",
        "title": "圣何塞 Hysteria2",
        "type": "Hysteria2",
        "host": "hy2.example.invalid",
        "port": 8443,
        "password": "FAKE-HY2-PASSWORD",
        "peer": "hy2-sni.example.invalid",
        "allowInsecure": 1,
        "obfs": "salamander",
        "obfsParam": "FAKE-SALAMANDER-KEY",
        "upmbps": 100,
        "downmbps": 500,
        "flag": "US",
    },
    {
        "uuid": "44444444-4444-4444-4444-444444444444",
        "title": "洛杉矶住宅落地",
        "type": "Socks5",
        "host": "203.0.113.55",
        "port": 10808,
        "user": "res-user",
        "password": "FAKE-SOCKS-PASSWORD",
        "chain": "22222222-2222-2222-2222-222222222222",
        "flag": "US",
    },
    {
        "uuid": "55555555-5555-5555-5555-555555555555",
        "title": "机场订阅项",
        "type": "Subscribe",
        "host": "sub.example.invalid",
        "port": 443,
        "data": "https://sub.example.invalid/secret?token=SUB-TOKEN",
    },
]


class ShadowrocketSyncTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.db = self.dir / "ServerManager"
        self.db.write_bytes(make_archive(SYNTHETIC_SERVERS))

    def tearDown(self):
        self.tmp.cleanup()

    def test_loads_servers_resolves_chain_and_hides_secrets_in_list(self):
        servers = mod.load_shadowrocket_servers(self.db)
        self.assertEqual(len(servers), 4)  # Subscribe entry skipped
        listed = mod.format_list_output(servers)
        text = json.dumps(listed, ensure_ascii=False)
        for secret in (
            "198.51.100.10",
            "203.0.113.55",
            "vps.example.invalid",
            "FAKE-REALITY-PUBKEY-001",
            "FAKE-SSH-PASSWORD",
            "FAKE-HY2-PASSWORD",
            "FAKE-SALAMANDER-KEY",
            "FAKE-SOCKS-PASSWORD",
            "SUB-TOKEN",
            "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        ):
            self.assertNotIn(secret, text)
        ny = next(r for r in listed if r["type"] == "VLESS")
        self.assertEqual(ny["regionGuess"], "US-NYC")
        socks = next(r for r in listed if r["type"] == "Socks5")
        self.assertEqual(socks["chainUpstream"]["title"], "洛杉矶 VPS SSH")

    def test_translates_protocols_and_builds_private_configs(self):
        spec = {
            "controller": "http://127.0.0.1:19090",
            "controllerSecretFile": str(self.dir / "probe-controller-secret"),
            "tokenFile": str(self.dir / "homelab-token"),
            "interfaceName": "en0",
            "proxies": [
                {"name": "ny-res-1", "matchRegex": "纽约静态住宅"},
                {"name": "vps-lax", "matchTitle": "洛杉矶 VPS SSH"},
                {"name": "air-sjc", "matchTitle": "圣何塞 Hysteria2"},
                {"name": "chain-vps-res", "matchTitle": "洛杉矶住宅落地", "dialerProxy": "vps-lax"},
            ],
            "services": [
                {"key": "ny-res", "kind": "residential", "name": "纽约静态住宅 IP", "regionLabel": "纽约"},
                {"key": "vps-lax", "kind": "vps", "name": "VPS · 洛杉矶", "regionLabel": "洛杉矶"},
                {"key": "res-lax", "kind": "residential", "name": "洛杉矶住宅落地", "regionLabel": "洛杉矶"},
            ],
            "nodes": [
                {"key": "ny-res-1", "serviceKey": "ny-res", "name": "纽约静态住宅 · 线路 1", "regionCode": "US-NYC", "pinned": True, "proxy": "ny-res-1"},
                {"key": "vps-1", "serviceKey": "vps-lax", "name": "VPS 跳板", "regionCode": "US-LAX", "pinned": True, "proxy": "vps-lax"},
                {"key": "res-exit", "serviceKey": "res-lax", "name": "住宅落地", "regionCode": "US-LAX", "pinned": True},
            ],
            "routes": [
                {"key": "route-ny", "name": "纽约静态住宅", "hops": ["ny-res-1"], "proxy": "ny-res-1", "listenPort": 17891, "degradedMs": 1000},
                {"key": "route-vps-res", "name": "VPS → 住宅", "hops": ["vps-1", "res-exit"], "proxy": "chain-vps-res", "listenPort": 17892, "degradedMs": 1500},
            ],
        }
        spec_path = self.dir / "sync.json"
        spec_path.write_text(json.dumps(spec), encoding="utf-8")
        mihomo_out = self.dir / "out" / "probe-mihomo.yaml"
        probe_out = self.dir / "out" / "proxy-probe.json"

        buf = io.StringIO()
        with redirect_stdout(buf):
            rc = mod.main([
                "--db", str(self.db),
                "--config", str(spec_path),
                "--mihomo-out", str(mihomo_out),
                "--probe-out", str(probe_out),
                "--apply",
            ])
        self.assertEqual(rc, 0)

        # CLI stdout must never leak any secret or address.
        stdout_text = buf.getvalue()
        for secret in ("198.51.100.10", "203.0.113.55", "FAKE-REALITY-PUBKEY-001", "FAKE-SSH-PASSWORD", "FAKE-SOCKS-PASSWORD"):
            self.assertNotIn(secret, stdout_text)

        # Files must be 0600 inside 0700 dir.
        self.assertEqual(stat.S_IMODE(mihomo_out.stat().st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(probe_out.stat().st_mode), 0o600)
        self.assertEqual(stat.S_IMODE((self.dir / "probe-controller-secret").stat().st_mode), 0o600)

        mihomo = json.loads(mihomo_out.read_text(encoding="utf-8"))
        self.assertEqual(mihomo["interface-name"], "en0")
        self.assertEqual(mihomo["external-controller"], "127.0.0.1:19090")
        self.assertEqual(mihomo["rules"], ["MATCH,DIRECT"])
        by_name = {p["name"]: p for p in mihomo["proxies"]}
        self.assertEqual(by_name["ny-res-1"]["flow"], "xtls-rprx-vision")
        self.assertEqual(by_name["ny-res-1"]["reality-opts"]["public-key"], "FAKE-REALITY-PUBKEY-001")
        self.assertEqual(by_name["air-sjc"]["obfs"], "salamander")
        self.assertEqual(by_name["air-sjc"]["obfs-password"], "FAKE-SALAMANDER-KEY")
        self.assertEqual(by_name["chain-vps-res"]["dialer-proxy"], "vps-lax")

        probe = json.loads(probe_out.read_text(encoding="utf-8"))
        probe_text = json.dumps(probe, ensure_ascii=False)
        self.assertNotIn("198.51.100.10", probe_text)
        self.assertNotIn("203.0.113.55", probe_text)
        self.assertEqual(probe["routes"][0]["listenPort"], 17891)

    def test_refuses_non_loopback_controller(self):
        servers = mod.load_shadowrocket_servers(self.db)
        with self.assertRaisesRegex(ValueError, "loopback"):
            mod.build_configs(
                {"controller": "http://192.168.1.2:19090", "proxies": [], "services": [], "nodes": [], "routes": []},
                servers,
                controller_secret="s",
            )


if __name__ == "__main__":
    unittest.main()
