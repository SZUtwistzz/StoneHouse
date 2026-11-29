#!/usr/bin/env python3
"""Install locally-built Stone House images and atomically select a tested release."""
import argparse
import fcntl
import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import ProxyHandler, Request, build_opener

CONFIG_FILES = ("compose.yaml", "compose.chat.yaml", "compose.changke.yaml",
                "start-workbench.sh", "check-chat-volume.sh")
BUNDLE_FILES = (*CONFIG_FILES, "agent.mjs", "schema-check.mjs", "workbench-release.py", "release.json", "images.tar.gz")
QQ_MAIN_TEMPLATE = "compose.qq-main.yaml"
PRIVATE = Path("/srv/stone-house-private")
CHAT = Path("/srv/stone-house-chat")
SERVICE = "stone-house-workbench-1"
DOMAIN = "stonehousedesk.cn"
LOCAL = "localhost:5175"
HTTP = build_opener(ProxyHandler({}))


def run(*args, capture=False, **kwargs):
    if capture:
        kwargs["stdout"] = subprocess.PIPE
    result = subprocess.run(args, check=True, text=True, **kwargs)
    return result.stdout.strip() if capture else None


def file_digest(path):
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()

def bundle_files(directory):
    template = directory / QQ_MAIN_TEMPLATE
    if template.exists() or template.is_symlink():
        return (*BUNDLE_FILES, QQ_MAIN_TEMPLATE)
    return BUNDLE_FILES


def verify_bundle(directory):
    checksum = directory / "SHA256SUMS"
    if checksum.is_symlink() or not checksum.is_file():
        raise ValueError("missing checksum manifest")
    entries = {}
    for line in checksum.read_text().splitlines():
        match = re.fullmatch(r"([a-f0-9]{64})  ([\w.-]+)", line)
        if not match or match[2] in entries:
            raise ValueError("invalid checksum manifest")
        entries[match[2]] = match[1]
    if set(entries) != set(bundle_files(directory)):
        raise ValueError("incomplete release manifest")
    for name, digest in entries.items():
        path = directory / name
        if path.is_symlink() or not path.is_file() or file_digest(path) != digest:
            raise ValueError(f"checksum mismatch: {name}")
    return file_digest(checksum)


def write_atomic(path, data, mode=0o600):
    fd, temp = tempfile.mkstemp(prefix=".next-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as handle:
            os.fchmod(handle.fileno(), mode)
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp, path)
        parent = os.open(path.parent, os.O_RDONLY)
        try:
            os.fsync(parent)
        finally:
            os.close(parent)
    finally:
        Path(temp).unlink(missing_ok=True)


def read_state(directory):
    return json.loads((directory / "state.json").read_text())


def save_state(directory, state):
    write_atomic(directory / "state.json", json.dumps(state).encode())


def switch(directory, state, candidate, boot):
    old = state["current"]
    if candidate == old:
        return
    # A restart after interruption always follows the last committed pointer.
    try:
        boot(candidate)
        save_state(directory, {"current": candidate, "previous": old})
    except BaseException:
        boot(old)
        raise


def inspect_image(ref):
    return json.loads(run("docker", "image", "inspect", ref, capture=True))[0]


def known_image(value):
    if not isinstance(value, str) or not re.fullmatch(r"sha256:[0-9a-f]{64}", value):
        raise ValueError("invalid Docker image ID")
    return value


def live_container(name=SERVICE):
    return json.loads(run("docker", "container", "inspect", name, capture=True))[0]


def active_container():
    try:
        return live_container()
    except subprocess.CalledProcessError:
        return None


def reconcile_active(releases, inspect=active_container, boot=None):
    live = inspect()
    if not (releases / "state.json").exists():
        if live is None:
            raise ValueError("existing workbench installation required")
        return live
    current = read_state(releases)["current"]
    folder = releases / current
    expected = json.loads((folder / "release.json").read_text())["images"]["workbench"]
    configs = live["Config"]["Labels"].get("com.docker.compose.project.config_files", "").split(",") if live else []
    allowed = {str(folder / "compose.yaml")}
    if current.startswith("original-"):
        allowed.add(str(releases.parent / "compose.yaml"))
    if live and live["State"]["Running"] and live["Image"] == expected and allowed.intersection(configs):
        return live
    (boot or boot_version)(releases, current)
    live = inspect()
    if not live or not live["State"]["Running"] or live["Image"] != expected:
        raise RuntimeError("could not restore committed workbench image")
    return live


def capture_original(base, releases, live):
    name = "original-" + live["Image"][7:23]
    target = releases / name
    target.mkdir(exist_ok=True)
    for filename in CONFIG_FILES:
        if (base / filename).is_file():
            shutil.copy2(base / filename, target / filename)
    images = {"workbench": known_image(live["Image"])}
    if (PRIVATE / "keys/changke-interval-minutes").is_file():
        images["changke"] = known_image(live_container("stone-house-changke-1")["Image"])
    (target / "release.json").write_text(json.dumps({"images": images}))
    retain_images(images)
    link_site_env(base, target)
    save_state(releases, {"current": name, "previous": None})


def link_site_env(base, target):
    site = base / ".env"
    if site.is_file() and not (target / ".env").exists():
        (target / ".env").symlink_to(site)


def retain_images(images):
    for service, image in images.items():
        if service not in ("workbench", "changke"):
            raise ValueError("unknown release service")
        known_image(image)
        run("docker", "tag", image, f"stone-house-{service}:release-{image[7:]}")


def boot_version(releases, name):
    target = releases / name
    images = json.loads((target / "release.json").read_text())["images"]
    env = dict(os.environ)
    for service, image in images.items():
        known_image(image)
        tag = f"stone-house-{service}:release-{image[7:]}"
        # Original Compose files and existing operator CLIs also use :latest.
        run("docker", "tag", image, f"stone-house-{service}:latest")
        env[f"STONE_HOUSE_{service.upper()}_IMAGE"] = tag
    run("sh", str(target / "start-workbench.sh"), env=env)


def response(host, route):
    req = Request("http://127.0.0.1:5175" + route, headers={"Host": host})
    try:
        with HTTP.open(req, timeout=3) as reply:
            if route in ("/v1/health", "/v1/ops/ready/chat") and json.load(reply).get("ok") is not True:
                return 500
            return reply.status
    except HTTPError as error:
        return error.code
    except (URLError, ValueError, TimeoutError, OSError):
        return 0


def chat_ready(legacy):
    if not legacy:
        return response(LOCAL, "/v1/ops/ready/chat") == 200
    # The pre-release-manager image has no readiness route. Its live SQLite
    # connection closes the chat file if the protected attachment is rejected.
    probe = """
    for proc in /proc/[0-9]*; do
      case "$(readlink "$proc/exe")" in */node) ;; *) continue;; esac
      for fd in "$proc"/fd/*; do
        [ "$(readlink "$fd")" != /chat/chat.db ] || exit 0
      done
    done
    exit 1
    """
    return subprocess.run(["docker", "exec", SERVICE, "sh", "-c", probe], capture_output=True).returncode == 0


def declares_assistant(folder):
    services = run("docker", "compose", "-f", str(folder / "compose.yaml"), "config", "--services", capture=True)
    return "assistant" in services.splitlines()


def assistant_receipt(image, chat_mounted, since):
    try:
        worker = live_container("stone-house-assistant-1")
    except subprocess.CalledProcessError:
        return None
    state = worker["State"]
    health = state.get("Health", {})
    if (worker["Image"] != image or not state["Running"] or state.get("Restarting")
            or health.get("Status") != "healthy" or not health.get("Log")):
        return None
    mounts = {m["Destination"]: m for m in worker["Mounts"]}
    expected = {"/data": (PRIVATE / "data", True)}
    if chat_mounted:
        expected["/chat"] = (CHAT / "data", False)
    elif "/chat" in mounts:
        return None
    for target, (source, writable) in expected.items():
        mount = mounts.get(target, {})
        if mount.get("Type") != "bind" or mount.get("Source") != str(source) or mount.get("RW") is not writable:
            return None
    last = health["Log"][-1]
    stamp = last.get("Output", "").strip()
    if last.get("ExitCode") != 0 or not re.fullmatch(r"[0-9]{13}", stamp):
        return None
    stamp = int(stamp)
    now = int(time.time() * 1000)
    if stamp < since or not 0 <= now - stamp < 30000:
        return None
    return (worker["Id"], state["StartedAt"], worker["RestartCount"]), stamp


def verify_running(image, domain, expect_chat, legacy=False, expect_assistant=False):
    deadline = time.monotonic() + 75
    since = int(time.time() * 1000)
    previous = None
    while time.monotonic() < deadline:
        receipt = None
        if response(LOCAL, "/v1/health") == 200:
            live = live_container()
            actual_chat = any(m["Destination"] == "/chat" for m in live["Mounts"])
            hosts = (LOCAL, DOMAIN) if domain else (LOCAL,)
            if (live["Image"] == image and (not expect_chat or (actual_chat and chat_ready(legacy)))
                    and all(response(h, "/v1/health") == 200 and response(h, "/v1/auth/session") == 401
                            and response(h, "/v1/mail") == 401 for h in hosts)):
                if not expect_assistant:
                    return
                receipt = assistant_receipt(image, actual_chat, since)
                if receipt and previous and receipt[0] == previous[0] and receipt[1] > previous[1]:
                    return
        previous = receipt
        time.sleep(1)
    raise RuntimeError("release did not pass workbench access, mounts or assistant heartbeat checks")


def check_compatibility(old, new, script):
    run("mountpoint", "-q", str(PRIVATE))
    size = (PRIVATE / "data/mail.db").stat().st_size
    if shutil.disk_usage(PRIVATE).free < 2 * size + 64 * 1024 * 1024:
        raise RuntimeError("mail volume needs space for a database copy, migration journal and live writes")
    # The only copy of the real main DB stays inside its original LUKS volume.
    # The chat rehearsal uses a fresh synthetic database, never the real chat file.
    with tempfile.TemporaryDirectory(prefix=".release-check-", dir=PRIVATE) as tmp:
        os.chown(tmp, 1000, 1000)
        base_args = ["docker", "run", "--rm", "--network", "none", "--read-only",
                     "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--ulimit", "core=0",
                     "--user", "1000:1000", "-v", f"{tmp}:/check:rw",
                     "-v", f"{script}:/app/release-check.mjs:ro", "--entrypoint", "node"]
        run(*base_args, "-v", f"{PRIVATE}/data:/source:ro", old, "/app/release-check.mjs", "copy")
        for image in (old, new, old):
            run(*base_args, image, "/app/release-check.mjs", "read")


def install_bundle(base, releases, bundle, live):
    fingerprint = verify_bundle(bundle)
    old_image = known_image(live["Image"])
    metadata = json.loads((bundle / "release.json").read_text())
    images = metadata["images"]
    if not isinstance(images, dict) or set(images) not in ({"workbench"}, {"workbench", "changke"}):
        raise ValueError("invalid services in release")
    run("docker", "load", "--input", str(bundle / "images.tar.gz"))
    for image in images.values():
        actual = inspect_image(known_image(image))
        if actual["Os"] + "/" + actual["Architecture"] != metadata["platform"]:
            raise ValueError("loaded image platform mismatch")
    existing = inspect_image(old_image)
    if existing["Os"] + "/" + existing["Architecture"] != metadata["platform"]:
        raise ValueError("target platform mismatch")
    if (PRIVATE / "keys/changke-interval-minutes").is_file() and "changke" not in images:
        raise ValueError("active campus integration requires its matching image")
    in_use = any(m["Destination"] == "/chat" for m in live["Mounts"])
    if in_use or (PRIVATE / "keys/feishu-disk-uuid").is_file():
        run("sh", str(bundle / "check-chat-volume.sh"), stdout=subprocess.DEVNULL)
    retain_images(images)
    target = releases / fingerprint
    target.mkdir(exist_ok=True)
    stage_files = [*CONFIG_FILES, "agent.mjs", "release.json", "schema-check.mjs"]
    if (bundle / QQ_MAIN_TEMPLATE).is_file():
        stage_files.append(QQ_MAIN_TEMPLATE)
    for name in stage_files:
        shutil.copy2(bundle / name, target / name)
        (target / name).chmod(0o755 if name.endswith(".sh") else 0o644)
    link_site_env(base, target)
    if not (releases / "state.json").is_file():
        if not (base / "start-workbench.sh").is_file():
            raise ValueError("existing workbench installation required")
        capture_original(base, releases, live)
    # Pin both the boot entry point and its implementation before activating.
    write_atomic(releases / "manager.py", (bundle / "workbench-release.py").read_bytes(), 0o755)
    launcher = b'#!/bin/sh\nset -eu\nbase=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)\nexec python3 "$base/releases/manager.py" start "$base"\n'
    write_atomic(base / "start-workbench.sh", launcher, 0o755)
    state = read_state(releases)
    if state["current"] != fingerprint:
        check_compatibility(old_image, images["workbench"], target / "schema-check.mjs")
    return fingerprint


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("start", "apply", "rollback", "current", "receiver"))
    parser.add_argument("deploy", type=Path)
    parser.add_argument("bundle", nargs="?", type=Path)
    parser.add_argument("--expected", help="only change the specified currently active release")
    args = parser.parse_args()
    base = args.deploy.resolve(strict=True)
    releases = base / "releases"
    releases.mkdir(exist_ok=True, mode=0o700)
    with (releases / "release.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if args.action == "receiver":
            which = str(args.bundle)
            if which not in ("current", "previous"):
                parser.error("receiver requires current or previous")
            selected = read_state(releases)[which]
            if not selected:
                raise ValueError("no previous release")
            if not selected.startswith("original-"):
                import sys
                sys.stdout.buffer.write((releases / selected / "agent.mjs").read_bytes())
            return
        if (releases / "state.json").exists():
            current_name = read_state(releases)["current"]
        else:
            current_name = "original-" + known_image(live_container()["Image"])[7:23]
        if args.action == "current":
            print(current_name)
            return
        if args.expected and args.expected != current_name:
            raise ValueError("active release changed since preflight")
        if args.action == "start":
            boot_version(releases, read_state(releases)["current"])
            return
        run("mountpoint", "-q", str(PRIVATE))
        live = reconcile_active(releases)
        domain = any(v in live["Config"]["Env"] for v in ("STONE_HOUSE_DOMAIN_ACCESS=1", "STONE_HOUSE_PUBLIC=1"))
        expect_chat = (PRIVATE / "keys/feishu-disk-uuid").is_file() or any(m["Destination"] == "/chat" for m in live["Mounts"])
        if args.action == "apply":
            if args.bundle is None:
                parser.error("apply requires a bundle directory")
            selected = install_bundle(base, releases, args.bundle.resolve(strict=True), live)
        else:
            selected = read_state(releases)["previous"]
            if not selected:
                raise ValueError("no previous verified release")
            current = releases / read_state(releases)["current"]
            check_compatibility(live["Image"], json.loads((releases / selected / "release.json").read_text())["images"]["workbench"],
                                current / "schema-check.mjs" if (current / "schema-check.mjs").exists() else releases / selected / "schema-check.mjs")
        def verify_version(name):
            folder = releases / name
            image = json.loads((folder / "release.json").read_text())["images"]["workbench"]
            verify_running(image, domain, expect_chat, name.startswith("original-"), declares_assistant(folder))

        def boot_and_check(name):
            boot_version(releases, name)
            verify_version(name)
        state = read_state(releases)
        if state["current"] == selected:
            verify_version(selected)
        else:
            switch(releases, state, selected, boot_and_check)
        print("Active release:", selected)


if __name__ == "__main__":
    main()
