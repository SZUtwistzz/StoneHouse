#!/usr/bin/env python3
"""Read-only Shadowrocket → probe-only mihomo & proxy-probe.json sync tool (macOS, stdlib only).

Reads macOS Shadowrocket's local NSKeyedArchiver database (`ServerManager`) strictly
read-only, extracts only the nodes/chains explicitly selected in a local sync spec,
and writes `0600`-protected `probe-mihomo.yaml` (bound to the physical NIC such as `en0`
to avoid double-tunneling through Shadowrocket's TUN) and `proxy-probe.json`.

Security invariants:
- Never modifies Shadowrocket's files, preferences, rules, or active node.
- Never prints IP addresses, hostnames, ports, passwords, UUIDs, public keys,
  short IDs, or subscription links to stdout/stderr.
- Refuses non-loopback mihomo controllers and refuses IP-shaped text in proxy-probe.json.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import plistlib
import re
import secrets
import subprocess
import sys
import tempfile
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

DEFAULT_SHADOWROCKET_DB = Path.home() / "Library/Group Containers/group.com.liguangming.Shadowrocket/ServerManager"
DEFAULT_CONFIG_DIR = Path.home() / ".config/stonehouse"

IPV4_RE = re.compile(r"(?:^|[^\d])(?:\d{1,3}\.){3}\d{1,3}(?:$|[^\d])")
IPV6_RE = re.compile(
    r"(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}:)+:(?:[0-9a-f]{1,4})?|::[0-9a-f]{1,4}",
    re.IGNORECASE,
)
KEY_RE = re.compile(r"^[A-Za-z0-9_.:-]{1,64}$")
REGION_RE = re.compile(r"^[A-Z]{2}(?:-[A-Z]{3})?$")
LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1"}

DEFAULT_DNS = {
    "enable": True,
    "enhanced-mode": "normal",
    "nameserver": ["223.5.5.5", "119.29.29.29"],
    "default-nameserver": ["223.5.5.5", "119.29.29.29"],
}

REGION_HINTS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"香港|hong ?kong|\bhk\b|🇭🇰", re.I), "HK"),
    (re.compile(r"台湾|台北|taiwan|\btw\b|🇹🇼", re.I), "TW"),
    (re.compile(r"东京|tokyo", re.I), "JP-TYO"),
    (re.compile(r"大阪|osaka", re.I), "JP-OSA"),
    (re.compile(r"日本|japan|\bjp\b|🇯🇵", re.I), "JP"),
    (re.compile(r"新加坡|狮城|singapore|\bsg\b|🇸🇬", re.I), "SG"),
    (re.compile(r"韩国|首尔|korea|\bkr\b|🇰🇷", re.I), "KR"),
    (re.compile(r"洛杉矶|los ?angeles|\blax\b", re.I), "US-LAX"),
    (re.compile(r"圣何塞|san ?jose|\bsjc\b", re.I), "US-SJC"),
    (re.compile(r"西雅图|seattle|\bsea\b", re.I), "US-SEA"),
    (re.compile(r"纽约|new ?york|\bnyc\b", re.I), "US-NYC"),
    (re.compile(r"美国|united ?states|\bus\b|🇺🇸", re.I), "US"),
    (re.compile(r"英国|london|\buk\b|\bgb\b|🇬🇧", re.I), "GB"),
    (re.compile(r"德国|frankfurt|germany|\bde\b|🇩🇪", re.I), "DE"),
]

FLAG_TO_REGION = {
    "HK": "HK",
    "TW": "TW",
    "JP": "JP",
    "SG": "SG",
    "KR": "KR",
    "US": "US",
    "GB": "GB",
    "UK": "GB",
    "DE": "DE",
    "CN": "CN",
}


def has_address(text: str) -> bool:
    return bool(IPV4_RE.search(text) or IPV6_RE.search(text))


def sanitize_title(text: str) -> str:
    """Remove IPv4/IPv6 fragments from display titles so nothing address-shaped is printed or exported."""
    cleaned = IPV4_RE.sub(" [redacted] ", text or "")
    cleaned = IPV6_RE.sub(" [redacted] ", cleaned)
    return re.sub(r"\s+", " ", cleaned).strip()


def guess_region(title: str, flag: str = "") -> str | None:
    for pattern, code in REGION_HINTS:
        if pattern.search(title or ""):
            return code
    f = (flag or "").strip().upper()
    if f in FLAG_TO_REGION:
        return FLAG_TO_REGION[f]
    return None


def short_id_hash(raw_uuid: str, title: str, srv_type: str) -> str:
    """Stable, non-reversible 10-char selector hash for --list and deterministic matching."""
    material = f"{raw_uuid}|{srv_type}|{title}".encode("utf-8")
    return hashlib.sha256(material).hexdigest()[:10]


def _deref(objs: list[Any], value: Any) -> Any:
    if isinstance(value, plistlib.UID):
        value = objs[value.data]
    if isinstance(value, dict):
        if "NS.string" in value:
            return value["NS.string"]
        if "NS.data" in value:
            return value["NS.data"]
        if "NS.objects" in value and "$class" in value:
            return [_deref(objs, item) for item in value["NS.objects"]]
    return value


def _str_field(objs: list[Any], obj: dict[str, Any], key: str) -> str:
    val = _deref(objs, obj.get(key))
    if val is None or isinstance(val, (bytes, dict, list)):
        return ""
    return str(val).strip()


def _int_field(objs: list[Any], obj: dict[str, Any], key: str, default: int = 0) -> int:
    val = _deref(objs, obj.get(key))
    if val is None or val == "":
        return default
    try:
        return int(val)
    except (TypeError, ValueError):
        return default


def _bool_field(objs: list[Any], obj: dict[str, Any], key: str) -> bool:
    val = _deref(objs, obj.get(key))
    if isinstance(val, bool):
        return val
    if isinstance(val, (int, float)):
        return val != 0
    if isinstance(val, str):
        return val.strip().lower() in {"1", "true", "yes"}
    return False


def load_shadowrocket_servers(db_path: Path | str = DEFAULT_SHADOWROCKET_DB) -> list[dict[str, Any]]:
    """Decode Shadowrocket's NSKeyedArchiver ServerManager binary plist into server records."""
    path = Path(db_path).expanduser()
    if not path.is_file():
        raise FileNotFoundError(f"Shadowrocket ServerManager not found at {path}")
    with path.open("rb") as fh:
        plist = plistlib.loads(fh.read())

    objs = plist.get("$objects")
    top = plist.get("$top", {})
    if not isinstance(objs, list) or "root" not in top:
        raise ValueError("Unsupported Shadowrocket ServerManager format (expected NSKeyedArchiver)")

    root = _deref(objs, top["root"])
    if not isinstance(root, list):
        raise ValueError("Shadowrocket ServerManager root is not a server list")

    servers: list[dict[str, Any]] = []
    for raw in root:
        if not isinstance(raw, dict):
            continue
        srv_type = _str_field(objs, raw, "type")
        if not srv_type or srv_type == "Subscribe":
            continue
        title = _str_field(objs, raw, "title")
        raw_uuid = _str_field(objs, raw, "uuid")
        rec = {
            "idHash": short_id_hash(raw_uuid, title, srv_type),
            "uuid": raw_uuid,
            "title": title,
            "safeTitle": sanitize_title(title),
            "type": srv_type,
            "host": _str_field(objs, raw, "host"),
            "port": _int_field(objs, raw, "port", 0),
            "user": _str_field(objs, raw, "user"),
            "password": _str_field(objs, raw, "password"),
            "method": _str_field(objs, raw, "method"),
            "alterId": _int_field(objs, raw, "alterId", 0),
            "tls": _bool_field(objs, raw, "tls"),
            "allowInsecure": _bool_field(objs, raw, "allowInsecure"),
            "peer": _str_field(objs, raw, "peer"),
            "publicKey": _str_field(objs, raw, "publicKey"),
            "shortId": _str_field(objs, raw, "shortId"),
            "tlsProfile": _str_field(objs, raw, "tlsProfile"),
            "xtls": _int_field(objs, raw, "xtls", 0),
            "obfs": _str_field(objs, raw, "obfs"),
            "obfsParam": _str_field(objs, raw, "obfsParam"),
            "plugin": _str_field(objs, raw, "plugin"),
            "pluginParam": _str_field(objs, raw, "pluginParam"),
            "udp": _bool_field(objs, raw, "udp"),
            "upmbps": _int_field(objs, raw, "upmbps", 0),
            "downmbps": _int_field(objs, raw, "downmbps", 0),
            "flag": _str_field(objs, raw, "flag"),
            "chainUuid": _str_field(objs, raw, "chain"),
        }
        if not rec["host"] or rec["port"] <= 0:
            continue
        servers.append(rec)

    by_uuid = {s["uuid"]: s for s in servers if s["uuid"]}
    for s in servers:
        upstream = by_uuid.get(s["chainUuid"]) if s["chainUuid"] else None
        s["chainTargetHash"] = upstream["idHash"] if upstream else None
        s["chainTargetSafeTitle"] = upstream["safeTitle"] if upstream else None
    return servers


def _parse_obfs_param(raw: str) -> dict[str, str]:
    if not raw:
        return {}
    if raw.startswith("{"):
        try:
            parsed = json.loads(raw)
            if isinstance(parsed, dict):
                return {str(k): str(v) for k, v in parsed.items() if v is not None}
        except json.JSONDecodeError:
            pass
    out: dict[str, str] = {}
    for part in raw.split(";"):
        if "=" in part:
            k, v = part.split("=", 1)
            out[k.strip()] = v.strip()
    return out


def server_to_mihomo_proxy(
    server: dict[str, Any],
    proxy_name: str,
    dialer_proxy: str | None = None,
) -> dict[str, Any]:
    """Translate a decoded Shadowrocket server dict into a mihomo proxy entry."""
    stype = server["type"].lower()
    host = server["host"]
    port = int(server["port"])
    entry: dict[str, Any]

    if stype == "vless":
        if not server["password"]:
            raise ValueError(f"VLESS node '{proxy_name}' is missing its client UUID (Shadowrocket password field)")
        entry = {
            "name": proxy_name,
            "type": "vless",
            "server": host,
            "port": port,
            "uuid": server["password"],
            "udp": bool(server["udp"] or True),
            "tls": bool(server["tls"] or server["publicKey"]),
        }
        if server["peer"]:
            entry["servername"] = server["peer"]
        if server["allowInsecure"]:
            entry["skip-cert-verify"] = True
        if server["xtls"] == 2:
            entry["flow"] = "xtls-rprx-vision"
        if server["publicKey"]:
            reality: dict[str, str] = {"public-key": server["publicKey"]}
            if server["shortId"]:
                reality["short-id"] = server["shortId"]
            entry["reality-opts"] = reality
            entry["client-fingerprint"] = server["tlsProfile"] or "chrome"
        elif server["tlsProfile"]:
            entry["client-fingerprint"] = server["tlsProfile"]
        obfs = server["obfs"].lower()
        if obfs in {"", "none", "tcp"}:
            entry["network"] = "tcp"
        elif obfs in {"ws", "websocket"}:
            entry["network"] = "ws"
            params = _parse_obfs_param(server["obfsParam"])
            ws_opts: dict[str, Any] = {"path": params.get("path", "/")}
            if params.get("host"):
                ws_opts["headers"] = {"Host": params["host"]}
            entry["ws-opts"] = ws_opts
        elif obfs == "grpc":
            entry["network"] = "grpc"
            params = _parse_obfs_param(server["obfsParam"])
            if params.get("path") or params.get("serviceName"):
                entry["grpc-opts"] = {"grpc-service-name": params.get("serviceName") or params.get("path")}
    elif stype == "hysteria2":
        entry = {
            "name": proxy_name,
            "type": "hysteria2",
            "server": host,
            "port": port,
            "password": server["password"],
            "udp": True,
        }
        if server["peer"]:
            entry["sni"] = server["peer"]
        if server["allowInsecure"]:
            entry["skip-cert-verify"] = True
        if server["obfs"].lower() == "salamander" and server["obfsParam"]:
            entry["obfs"] = "salamander"
            entry["obfs-password"] = server["obfsParam"]
        if server["upmbps"] > 0:
            entry["up"] = f"{server['upmbps']} Mbps"
        if server["downmbps"] > 0:
            entry["down"] = f"{server['downmbps']} Mbps"
    elif stype == "socks5":
        entry = {
            "name": proxy_name,
            "type": "socks5",
            "server": host,
            "port": port,
            "udp": bool(server["udp"] or True),
        }
        if server["user"]:
            entry["username"] = server["user"]
        if server["password"]:
            entry["password"] = server["password"]
        if server["tls"]:
            entry["tls"] = True
        if server["allowInsecure"]:
            entry["skip-cert-verify"] = True
    elif stype == "ssh":
        entry = {
            "name": proxy_name,
            "type": "ssh",
            "server": host,
            "port": port,
            "username": server["user"],
        }
        if server["password"]:
            entry["password"] = server["password"]
    elif stype in {"shadowsocks", "ss"}:
        entry = {
            "name": proxy_name,
            "type": "ss",
            "server": host,
            "port": port,
            "cipher": server["method"] or "aes-256-gcm",
            "password": server["password"],
            "udp": bool(server["udp"] or True),
        }
    elif stype == "trojan":
        entry = {
            "name": proxy_name,
            "type": "trojan",
            "server": host,
            "port": port,
            "password": server["password"],
            "udp": bool(server["udp"] or True),
        }
        if server["peer"]:
            entry["sni"] = server["peer"]
        if server["allowInsecure"]:
            entry["skip-cert-verify"] = True
    elif stype == "vmess":
        entry = {
            "name": proxy_name,
            "type": "vmess",
            "server": host,
            "port": port,
            "uuid": server["password"],
            "alterId": int(server["alterId"] or 0),
            "cipher": server["method"] or "auto",
            "udp": bool(server["udp"] or True),
            "tls": bool(server["tls"]),
        }
        if server["peer"]:
            entry["servername"] = server["peer"]
        if server["allowInsecure"]:
            entry["skip-cert-verify"] = True
    elif stype in {"http", "https"}:
        entry = {
            "name": proxy_name,
            "type": "http",
            "server": host,
            "port": port,
        }
        if server["user"]:
            entry["username"] = server["user"]
        if server["password"]:
            entry["password"] = server["password"]
        if stype == "https" or server["tls"]:
            entry["tls"] = True
    else:
        raise ValueError(f"Unsupported Shadowrocket protocol '{server['type']}' for '{proxy_name}'")

    if dialer_proxy:
        entry["dialer-proxy"] = dialer_proxy
    return entry


def detect_physical_interface() -> str:
    """Best-effort detection of the Mac's primary non-utun network interface (defaults to en0)."""
    if sys.platform != "darwin":
        return "en0"
    try:
        out = subprocess.check_output(["route", "-n", "get", "default"], text=True, timeout=2, stderr=subprocess.DEVNULL)
        m = re.search(r"interface:\s*(\S+)", out)
        if m and not m.group(1).startswith(("utun", "lo", "ipsec", "ppp")):
            return m.group(1)
    except Exception:
        pass
    try:
        out = subprocess.check_output(["scutil", "--nwi"], text=True, timeout=2, stderr=subprocess.DEVNULL)
        for cand in re.findall(r"\b(en\d+)\b", out):
            return cand
    except Exception:
        pass
    return "en0"


def _match_server(servers: list[dict[str, Any]], selector: dict[str, Any], label: str) -> dict[str, Any]:
    id_hash = selector.get("matchIdHash")
    exact_title = selector.get("matchTitle")
    title_regex = selector.get("matchRegex")
    want_type = (selector.get("matchType") or "").strip().lower()

    matches: list[dict[str, Any]] = []
    for srv in servers:
        if want_type and srv["type"].lower() != want_type:
            continue
        if id_hash:
            if srv["idHash"].startswith(str(id_hash).strip().lower()):
                matches.append(srv)
            continue
        if exact_title:
            if srv["title"] == exact_title or srv["safeTitle"] == exact_title:
                matches.append(srv)
            continue
        if title_regex:
            if re.search(str(title_regex), srv["title"]):
                matches.append(srv)
            continue

    if not matches:
        raise ValueError(f"No Shadowrocket server matched selector for '{label}'")
    if len(matches) > 1:
        raise ValueError(
            f"Selector for '{label}' matched {len(matches)} servers; narrow it with matchIdHash or exact matchTitle"
        )
    return matches[0]


def _assert_no_addresses(obj: Any, path: str = "config") -> None:
    if isinstance(obj, str) and has_address(obj):
        raise ValueError(f"Refusing to write an address-shaped string into proxy-probe.json at {path}")
    if isinstance(obj, dict):
        for k, v in obj.items():
            _assert_no_addresses(v, f"{path}.{k}")
    elif isinstance(obj, list):
        for i, v in enumerate(obj):
            _assert_no_addresses(v, f"{path}[{i}]")


def _validate_loopback_controller(url: str) -> tuple[str, str]:
    parsed = urllib.parse.urlparse(url)
    host = parsed.hostname or ""
    if parsed.scheme not in {"http", "https"} or host not in LOOPBACK_HOSTS or not parsed.port:
        raise ValueError("mihomo controller must be a local loopback URL such as http://127.0.0.1:19090")
    return f"{host}:{parsed.port}", f"{parsed.scheme}://{host}:{parsed.port}"


def build_configs(
    sync_spec: dict[str, Any],
    servers: list[dict[str, Any]],
    *,
    controller_secret: str,
    interface_name: str | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Build (mihomo_config, probe_config) from a declarative sync spec and decoded Shadowrocket servers."""
    if not isinstance(sync_spec, dict):
        raise ValueError("Sync spec must be a JSON object")

    controller_url = sync_spec.get("controller", "http://127.0.0.1:19090")
    controller_bind, controller_origin = _validate_loopback_controller(controller_url)

    iface = interface_name or sync_spec.get("interfaceName") or "auto"
    if iface == "auto":
        iface = detect_physical_interface()

    secret_file = str(Path(sync_spec.get("controllerSecretFile", DEFAULT_CONFIG_DIR / "probe-controller-secret")).expanduser())
    by_uuid = {s["uuid"]: s for s in servers if s["uuid"]}

    mihomo_proxies: list[dict[str, Any]] = []
    proxy_names: set[str] = set()

    def add_proxy(proxy_obj: dict[str, Any]) -> None:
        name = proxy_obj["name"]
        if name in proxy_names:
            raise ValueError(f"Duplicate mihomo proxy name: {name}")
        proxy_names.add(name)
        mihomo_proxies.append(proxy_obj)

    for p_spec in sync_spec.get("proxies", []):
        pname = str(p_spec.get("name") or "").strip()
        if not pname or not KEY_RE.match(pname):
            raise ValueError(f"Invalid mihomo proxy name: {pname!r}")
        srv = _match_server(servers, p_spec, pname)
        dialer = p_spec.get("dialerProxy")
        if p_spec.get("followShadowrocketChain") and not dialer and srv["chainUuid"]:
            upstream = by_uuid.get(srv["chainUuid"])
            if not upstream:
                raise ValueError(f"Shadowrocket chain upstream not found for proxy '{pname}'")
            dialer = f"{pname}-via"
            add_proxy(server_to_mihomo_proxy(upstream, dialer))
        add_proxy(server_to_mihomo_proxy(srv, pname, dialer_proxy=dialer))

    for p in mihomo_proxies:
        dialer = p.get("dialer-proxy")
        if dialer and dialer not in proxy_names:
            raise ValueError(f"Proxy '{p['name']}' references unknown dialerProxy '{dialer}'")

    services: list[dict[str, Any]] = []
    service_keys: set[str] = set()
    for s in sync_spec.get("services", []):
        sk = str(s.get("key") or "")
        if not KEY_RE.match(sk):
            raise ValueError(f"Invalid service key: {sk!r}")
        service_keys.add(sk)
        out = {"key": sk, "kind": s["kind"], "name": sanitize_title(str(s["name"]))}
        if s.get("regionLabel"):
            out["regionLabel"] = sanitize_title(str(s["regionLabel"]))
        if s.get("provider"):
            out["provider"] = s["provider"]
        if s.get("autoNodes"):
            out["autoNodes"] = True
        if s.get("subscriptionUrlFile"):
            out["subscriptionUrlFile"] = str(Path(s["subscriptionUrlFile"]).expanduser())
        services.append(out)

    nodes: list[dict[str, Any]] = []
    node_keys: set[str] = set()
    for n in sync_spec.get("nodes", []):
        nk = str(n.get("key") or "")
        if not KEY_RE.match(nk):
            raise ValueError(f"Invalid node key: {nk!r}")
        if n.get("serviceKey") not in service_keys:
            raise ValueError(f"Node '{nk}' refers to unknown serviceKey '{n.get('serviceKey')}'")
        region = n.get("regionCode") or guess_region(str(n.get("name") or ""))
        if not region or not REGION_RE.match(region):
            raise ValueError(f"Node '{nk}' needs a valid regionCode such as HK, US-LAX, or US-NYC")
        if n.get("proxy") and n["proxy"] not in proxy_names:
            raise ValueError(f"Node '{nk}' references unknown mihomo proxy '{n['proxy']}'")
        node_keys.add(nk)
        out_node: dict[str, Any] = {
            "key": nk,
            "serviceKey": n["serviceKey"],
            "name": sanitize_title(str(n["name"])),
            "regionCode": region,
            "pinned": bool(n.get("pinned", True)),
        }
        if n.get("proxy"):
            out_node["proxy"] = n["proxy"]
        nodes.append(out_node)

    listeners: list[dict[str, Any]] = []
    routes: list[dict[str, Any]] = []
    used_ports: set[int] = set()
    base_port = int(sync_spec.get("baseListenPort", 17891))

    for idx, r in enumerate(sync_spec.get("routes", [])):
        rk = str(r.get("key") or "")
        if not KEY_RE.match(rk):
            raise ValueError(f"Invalid route key: {rk!r}")
        hops = list(r.get("hops") or [])
        if not hops or any(h not in node_keys for h in hops):
            raise ValueError(f"Route '{rk}' hops must reference configured node keys")
        rproxy = str(r.get("proxy") or "")
        if rproxy not in proxy_names:
            raise ValueError(f"Route '{rk}' references unknown mihomo proxy '{rproxy}'")
        port = int(r.get("listenPort") or (base_port + idx))
        if port in used_ports or not (1025 <= port <= 65535):
            raise ValueError(f"Route '{rk}' listenPort {port} is invalid or duplicated")
        used_ports.add(port)
        listeners.append({
            "name": f"l-{rk}",
            "type": "mixed",
            "listen": "127.0.0.1",
            "port": port,
            "proxy": rproxy,
        })
        out_route: dict[str, Any] = {
            "key": rk,
            "name": sanitize_title(str(r["name"])),
            "hops": hops,
            "proxy": rproxy,
            "listenPort": port,
            "degradedMs": max(50, int(r.get("degradedMs", 600))),
        }
        if r.get("target"):
            out_route["target"] = r["target"]
        routes.append(out_route)

    mihomo_config: dict[str, Any] = {
        "external-controller": controller_bind,
        "secret": controller_secret,
        "mode": "rule",
        "log-level": "warning",
        "ipv6": False,
        "interface-name": iface,
        "dns": sync_spec.get("dns") or DEFAULT_DNS,
        "proxies": mihomo_proxies,
        "listeners": listeners,
        "rules": ["MATCH,DIRECT"],
    }

    probe_config: dict[str, Any] = {
        "endpoint": sync_spec.get("endpoint", "http://127.0.0.1:5175/v1/ingest/homelab/proxy"),
        "hostHeader": sync_spec.get("hostHeader", "localhost:5175"),
        "tokenFile": str(Path(sync_spec.get("tokenFile", DEFAULT_CONFIG_DIR / "homelab-token")).expanduser()),
        "intervalSeconds": max(60, int(sync_spec.get("intervalSeconds", 300))),
        "deepCheckHours": max(1, int(sync_spec.get("deepCheckHours", 6))),
        "timeoutMs": max(1000, min(30000, int(sync_spec.get("timeoutMs", 10000)))),
        "mihomo": {
            "controller": controller_origin,
            "secretFile": secret_file,
            "delayUrl": sync_spec.get("delayUrl", "https://www.gstatic.com/generate_204"),
            "samples": max(1, min(10, int(sync_spec.get("samples", 5)))),
            "timeoutMs": max(1000, min(10000, int(sync_spec.get("delayTimeoutMs", 5000)))),
        },
        "unlock": list(sync_spec.get("unlock", ["claude", "chatgpt"])),
        "sources": dict(sync_spec.get("sources", {"ipinfo": True, "netcoffee": True})),
        "currentEgress": sync_spec.get("currentEgress", True) is not False,
        "services": services,
        "nodes": nodes,
        "routes": routes,
    }
    for field in ("services", "nodes", "routes"):
        _assert_no_addresses(probe_config[field], f"config.{field}")
    return mihomo_config, probe_config


def write_private_file(target: Path, content: str) -> None:
    """Atomically write a 0600 file inside a 0700 directory so secrets are never world-readable."""
    target = target.expanduser()
    target.parent.mkdir(parents=True, exist_ok=True)
    os.chmod(target.parent, 0o700)
    fd, tmp_name = tempfile.mkstemp(prefix=".stonehouse-", dir=str(target.parent))
    try:
        os.chmod(tmp_name, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(content)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_name, target)
        os.chmod(target, 0o600)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def load_or_create_secret(secret_file: Path, *, create: bool) -> str:
    path = secret_file.expanduser()
    if path.is_file():
        value = path.read_text(encoding="utf-8").strip()
        if value:
            return value
    value = secrets.token_hex(24)
    if create:
        write_private_file(path, value + "\n")
    return value


def reload_mihomo_controller(controller_origin: str, secret: str, mihomo_path: Path) -> int:
    """Ask the local loopback mihomo controller to hot-reload probe-mihomo.yaml."""
    _validate_loopback_controller(controller_origin)
    url = f"{controller_origin}/configs?force=true"
    body = json.dumps({"path": str(mihomo_path.expanduser().resolve())}).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        method="PUT",
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {secret}",
        },
    )
    with urllib.request.urlopen(req, timeout=5) as resp:
        return int(resp.status)


def format_list_output(servers: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Return a strictly sanitized summary list of Shadowrocket servers (zero IPs/hosts/credentials)."""
    rows = []
    for s in servers:
        row: dict[str, Any] = {
            "idHash": s["idHash"],
            "type": s["type"],
            "title": s["safeTitle"] or "(untitled)",
            "regionGuess": guess_region(s["safeTitle"], s["flag"]),
        }
        if s["chainTargetHash"]:
            row["chainUpstream"] = {
                "idHash": s["chainTargetHash"],
                "title": s["chainTargetSafeTitle"] or "(untitled)",
            }
        rows.append(row)
    return rows


def format_apply_summary(
    mihomo_config: dict[str, Any],
    probe_config: dict[str, Any],
    *,
    mihomo_out: Path,
    probe_out: Path,
    dry_run: bool,
) -> dict[str, Any]:
    """Return a strictly sanitized summary of generated configs (zero IPs/hosts/secrets)."""
    return {
        "dryRun": dry_run,
        "interfaceName": mihomo_config["interface-name"],
        "controller": probe_config["mihomo"]["controller"],
        "mihomoPath": str(mihomo_out),
        "probeConfigPath": str(probe_out),
        "proxies": [
            {"name": p["name"], "type": p["type"], **({"dialerProxy": p["dialer-proxy"]} if "dialer-proxy" in p else {})}
            for p in mihomo_config["proxies"]
        ],
        "listeners": [
            {"name": l["name"], "port": l["port"], "proxy": l["proxy"]}
            for l in mihomo_config["listeners"]
        ],
        "services": [s["key"] for s in probe_config["services"]],
        "nodes": [{"key": n["key"], "regionCode": n["regionCode"], "pinned": n["pinned"]} for n in probe_config["nodes"]],
        "routes": [{"key": r["key"], "hops": r["hops"], "listenPort": r["listenPort"]} for r in probe_config["routes"]],
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Read-only Shadowrocket → probe-only mihomo & proxy-probe.json sync tool (zero-leak output)."
    )
    parser.add_argument("--db", default=str(DEFAULT_SHADOWROCKET_DB), help="Path to Shadowrocket ServerManager bplist")
    parser.add_argument("--list", action="store_true", help="List Shadowrocket servers in sanitized JSON (no IPs/secrets)")
    parser.add_argument("--config", "-c", help="Path to local shadowrocket-sync.json")
    parser.add_argument("--mihomo-out", default=str(DEFAULT_CONFIG_DIR / "probe-mihomo.yaml"), help="Output path for probe-mihomo.yaml (0600)")
    parser.add_argument("--probe-out", default=str(DEFAULT_CONFIG_DIR / "proxy-probe.json"), help="Output path for proxy-probe.json (0600)")
    parser.add_argument("--interface", help="Override physical interface-name (e.g. en0); defaults to spec or auto-detect")
    parser.add_argument("--dry-run", action="store_true", help="Validate and print sanitized summary without writing files")
    parser.add_argument("--apply", action="store_true", help="Write 0600 probe-mihomo.yaml and proxy-probe.json")
    parser.add_argument("--reload", action="store_true", help="With --apply, hot-reload local loopback mihomo controller")
    args = parser.parse_args(argv)

    servers = load_shadowrocket_servers(args.db)
    if args.list:
        print(json.dumps({"count": len(servers), "servers": format_list_output(servers)}, ensure_ascii=False, indent=2))
        return 0

    if not args.config:
        parser.error("Provide --list or --config <shadowrocket-sync.json> with --dry-run / --apply")
    if not args.dry_run and not args.apply:
        parser.error("Specify either --dry-run or --apply")

    spec = json.loads(Path(args.config).expanduser().read_text(encoding="utf-8"))
    mihomo_out = Path(spec.get("mihomoOut", args.mihomo_out)).expanduser()
    probe_out = Path(spec.get("probeOut", args.probe_out)).expanduser()
    secret_file = Path(spec.get("controllerSecretFile", DEFAULT_CONFIG_DIR / "probe-controller-secret")).expanduser()

    secret = load_or_create_secret(secret_file, create=bool(args.apply and not args.dry_run))
    mihomo_cfg, probe_cfg = build_configs(spec, servers, controller_secret=secret, interface_name=args.interface)

    summary = format_apply_summary(
        mihomo_cfg, probe_cfg, mihomo_out=mihomo_out, probe_out=probe_out, dry_run=bool(args.dry_run)
    )
    if args.apply and not args.dry_run:
        write_private_file(mihomo_out, json.dumps(mihomo_cfg, ensure_ascii=False, indent=2) + "\n")
        write_private_file(probe_out, json.dumps(probe_cfg, ensure_ascii=False, indent=2) + "\n")
        if args.reload:
            summary["reloadStatus"] = reload_mihomo_controller(probe_cfg["mihomo"]["controller"], secret, mihomo_out)

    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(json.dumps({"event": "shadowrocket_sync.error", "message": sanitize_title(str(exc))}, ensure_ascii=False), file=sys.stderr)
        raise SystemExit(1)
