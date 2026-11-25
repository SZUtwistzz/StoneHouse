#!/usr/bin/env python3
"""Prepare the fixed public release, or run NapCat with filtered container logs."""

import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import secrets
import signal
import stat
import subprocess
import sys
import tempfile
import zipfile


IMAGE = "mlikiowa/napcat-docker@sha256:6c1b1a2736588060f484ea273a190309bdeca32c15d6a9c61325d3499ee091fa"
RELEASE_SHA256 = "02e5ff0f79916c1e04c81c1b4590056406fb4293f1f1300c955e71fd08b2829d"
ARCHIVE = ".stonehouse-napcat-4.18.42.zip"
LAUNCHER = ".stonehouse-napcat-start.py"
APP = Path("/app/napcat")
CONFIG = APP / "config"


class LaunchError(Exception):
    """Fixed public diagnostic suitable for the container log."""


def digest(path):
    value = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            value.update(block)
    return value.hexdigest()


def prepare(root):
    # The host installer runs a trusted copy from its own root-owned directory.
    if os.geteuid() != 0:
        raise LaunchError("installer needs the deployment account")
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    root_fd = os.open(root, flags)
    try:
        data_fd = os.open("napcat", flags, dir_fd=root_fd)
        try:
            config_fd = os.open("config", flags, dir_fd=data_fd)
        finally:
            os.close(data_fd)
        try:
            with tempfile.TemporaryDirectory(dir=root, prefix=".napcat-install-") as tmp:
                archive = Path(tmp) / "release.zip"
                with archive.open("xb") as out:
                    subprocess.run([
                        "docker", "run", "--rm", "--pull=never", "--network", "none",
                        "--user", "0:0", "--read-only", "--cap-drop", "ALL",
                        "--security-opt", "no-new-privileges:true", "--log-driver", "none",
                        "--tmpfs", "/app/napcat/config:rw,nosuid,nodev,noexec,size=1m",
                        "--tmpfs", "/app/.config/QQ:rw,nosuid,nodev,noexec,size=1m",
                        "--entrypoint", "/bin/cat", IMAGE, "/app/NapCat.Shell.zip",
                    ], stdout=out, stderr=subprocess.PIPE, check=True, timeout=120)
                if digest(archive) != RELEASE_SHA256:
                    raise LaunchError("public release checksum mismatch")
                launcher = Path(tmp) / "launcher.py"
                launcher.write_bytes(Path(__file__).read_bytes())
                for src, name in ((archive, ARCHIVE), (launcher, LAUNCHER)):
                    src.chmod(0o444)
                    os.replace(src, name, dst_dir_fd=config_fd)
        finally:
            os.close(config_fd)
    finally:
        os.close(root_fd)
    print("public NapCat release and launcher staged; SHA-256 verified", flush=True)


def create_settings(path, settings):
    # Preserve previously provisioned settings, including the owner's WebUI credential.
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    except FileExistsError:
        if not stat.S_ISREG(path.lstat().st_mode):
            raise LaunchError("expected a regular configuration file")
        return
    try:
        with os.fdopen(fd, "w") as f:
            json.dump(settings, f, ensure_ascii=False)
            f.write("\n")
    except BaseException:
        path.unlink(missing_ok=True)
        raise


def unpack():
    archive = CONFIG / ARCHIVE
    if not stat.S_ISREG(archive.lstat().st_mode) or digest(archive) != RELEASE_SHA256:
        raise LaunchError("public release checksum mismatch")
    with zipfile.ZipFile(archive) as z:
        for item in z.infolist():
            name = PurePosixPath(item.filename)
            if name.is_absolute() or not name.parts or ".." in name.parts:
                raise LaunchError("invalid release path")
            if name.parts[0] == "config":
                continue
            dest = APP.joinpath(*name.parts)
            if stat.S_ISLNK(item.external_attr >> 16):
                raise LaunchError("unexpected release symlink")
            if item.is_dir():
                dest.mkdir(parents=True, exist_ok=True)
                continue
            dest.parent.mkdir(parents=True, exist_ok=True)
            with z.open(item) as src, dest.open("wb") as out:
                for block in iter(lambda: src.read(256 * 1024), b""):
                    out.write(block)
            dest.chmod(0o700 if item.external_attr >> 16 & 0o111 else 0o600)
        core = json.loads(z.read("config/napcat.json"))
    core.update(fileLog=False, consoleLog=True, packetBackend="disable")
    create_settings(CONFIG / "napcat.json", core)
    current = json.loads((CONFIG / "napcat.json").read_text())
    if current.get("fileLog") is not False or current.get("consoleLog") is not True:
        raise LaunchError("core logging settings do not permit filtered-only logs")
    if current.get("packetBackend") != "disable":
        raise LaunchError("receive-only deployment expects optional packet backend disabled")
    web = CONFIG / "webui.json"
    if not web.exists():
        create_settings(web, {"host": "0.0.0.0", "port": 6099, "token": secrets.token_hex(32)})
    web_stat = web.lstat()
    if not stat.S_ISREG(web_stat.st_mode) or web_stat.st_size == 0 or web_stat.st_mode & 0o077:
        raise LaunchError("private WebUI settings are unavailable")


# Only these fixed labels may reach Docker. Upstream URLs, QR artwork, user IDs,
# credentials, and unrecognized messages are discarded before the logging driver.
EVENTS = (
    ("login risk or forced logout", ("异地登录", "强制下线", "风控验证")),
    ("login QR scanned", ("二维码已被扫描",)),
    ("login QR expired", ("二维码已过期",)),
    ("login QR ready", ("请扫描下面的二维码", "二维码已保存到")),
    ("login QR mode selected", ("将使用二维码登录方式",)),
    ("Chromium namespace error", ("failed to move to new namespace",)),
    ("application SIGTRAP", ("sigtrap", "trace/breakpoint trap")),
    ("permission denied", ("permission denied", "eacces")),
    ("operation not permitted", ("operation not permitted",)),
    ("read-only filesystem", ("read-only file system", "erofs")),
    ("missing application module", ("cannot find module", "err_module_not_found")),
    ("missing shared library", ("error while loading shared libraries",)),
    ("display unavailable", ("cannot open display", "xvfb failed to start")),
    ("application segmentation fault", ("segmentation fault",)),
)


def log_event(line):
    line = line.casefold()
    for label, phrases in EVENTS:
        if any(phrase in line for phrase in phrases):
            return label
    return None


def run():
    status = dict(row.split(":", 1) for row in Path("/proc/self/status").read_text().splitlines() if ":" in row)
    if (os.geteuid(), os.getegid()) != (1000, 1000) or int(status["CapEff"], 16) != 0:
        raise LaunchError("unexpected runtime identity")
    if status["NoNewPrivs"].strip() != "1" or status["Seccomp"].strip() != "2":
        raise LaunchError("expected process confinement is unavailable")
    os.umask(0o077)
    unpack()
    runtime = Path("/tmp/napcat-runtime")
    runtime.mkdir(mode=0o700, exist_ok=True)
    env = dict(os.environ, HOME="/app", XDG_RUNTIME_DIR=str(runtime),
               XDG_CACHE_HOME="/tmp/napcat-cache", XDG_STATE_HOME="/tmp/napcat-state")
    print("public release ready; starting QQ as uid 1000", flush=True)
    child = subprocess.Popen([
        "/usr/bin/dbus-run-session", "--", "/usr/bin/xvfb-run", "-a", "-s",
        "-screen 0 1080x760x16 +extension GLX +render -nolisten tcp",
        "/opt/QQ/qq", "--no-sandbox",
    ], cwd=APP, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
       stderr=subprocess.STDOUT, start_new_session=True)

    def stop(signum, _frame):
        try:
            os.killpg(child.pid, signum)
        except ProcessLookupError:
            pass

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    with child.stdout:
        for raw in child.stdout:
            event = log_event(raw.decode("utf-8", errors="replace"))
            if event:
                print(event, flush=True)
    code = child.wait()
    print("QQ launcher exit status " + str(code), flush=True)
    return 128 - code if code < 0 else code


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--prepare", type=Path)
    options = parser.parse_args()
    try:
        if options.prepare:
            prepare(options.prepare)
        else:
            sys.exit(run())
    except (LaunchError, OSError, ValueError, RuntimeError, subprocess.SubprocessError, zipfile.BadZipFile) as err:
        message = str(err) if isinstance(err, LaunchError) else type(err).__name__
        print("NapCat initialization failed: " + message, flush=True)
        sys.exit(1)
