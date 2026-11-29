"""Check the pinned game and runtime, or restore their browser assets for development."""
import argparse
import base64
import hashlib
import io
import json
from pathlib import Path
import sys
import tarfile
from urllib.request import urlopen


ROOT = Path(__file__).resolve().parent
VERSION = "0.27.8"
DIST = ROOT.parents[1] / "public/projects/course-assets/ants-runtime" / ("pyodide-" + VERSION)
TARBALL = f"https://registry.npmjs.org/pyodide/-/pyodide-{VERSION}.tgz"
INTEGRITY = "XDy8yQAloO0fSaJ6F5aQad0IqcBKvU4MgGjN3LrjOPW6J4xHT5PBiBzCnApxjuerWl33BiyuPQG1uIHHAQnkkg=="
FILES = {
    "package.json": "156b925054bbb133aac09b44fae461c48c922388157396375e0cbb15b5d670ec",
    "pyodide.js": "11394774b02fa67bb4513db9433b6a8303a3926da906e4255ec85ac97b719b4b",
    "pyodide.asm.js": "8bd8175d6b97ee4ffff85c5aaf44130fad3e9322939826f2a52d27d786ef8908",
    "pyodide.asm.wasm": "92160102d09feeb8c738a07c870bde47fd4c141fd70b5376188bdd951df9ea23",
    "python_stdlib.zip": "cb5f8d7eae384fcf27c574d8b13901de1753a50f93038130c326f85b88c9012b",
    "pyodide-lock.json": "cb18729b18db7ce2482d196209c8051d8122441b817fc2f644d643b44e5e1b0f",
}
LICENSES = {
    "Pyodide-LICENSE.txt": ("pyodide/pyodide/0.27.8", "1f256ecad192880510e84ad60474eab7589218784b9a50bc7ceee34c2b91f1d5"),
    "CPython-LICENSE.txt": ("python/cpython/v3.12.7", "3b2f81fe21d181c499c59a256c8e1968455d6689d269aa85373bfb6af41da3bf"),
    "Emscripten-LICENSE.txt": ("emscripten-core/emscripten/3.1.58", "620a78084fc7ca97c0b5dea9abf891f3ffcadfdbf305276f099c9c4e12fc1d86"),
}
COURSE = {
    "ants.py": "c898461fcfbf16a3e8d4f4d0332c862af6a2ba882b3713bce7a554196962baae",
    "ants_plans.py": "5e8c598f9d29d55262fd07642839f874ec2cd30ac3b10ecffe02c0d171906a96",
    "ucb.py": "4292a6dba6dfb14fb79198074f04297f9aa1ee483d34b90c30850d6fcfa666ef",
}


def check(data, expected, name):
    if hashlib.sha256(data).hexdigest() != expected:
        raise SystemExit(f"SHA-256 mismatch: {name}")
    return data


def fetch(url):
    with urlopen(url, timeout=90) as response:
        return response.read()


def restore_vendor():
    archive = fetch(TARBALL)
    if base64.b64encode(hashlib.sha512(archive).digest()).decode() != INTEGRITY:
        raise SystemExit("The Pyodide npm archive failed its SHA-512 integrity check.")
    DIST.mkdir(parents=True, exist_ok=True)
    with tarfile.open(fileobj=io.BytesIO(archive), mode="r:gz") as tar:
        for name, digest in FILES.items():
            data = tar.extractfile("package/" + name).read()
            (DIST / name).write_bytes(check(data, digest, name))
    for name, (repo_ref, digest) in LICENSES.items():
        data = fetch(f"https://raw.githubusercontent.com/{repo_ref}/LICENSE")
        (DIST / name).write_bytes(check(data, digest, name))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fetch-runtime", action="store_true", help="restore the exact vendored files")
    parser.add_argument("--check", action="store_true", help="check the opening fixture without writing")
    args = parser.parse_args()
    if args.fetch_runtime:
        restore_vendor()
    for name, digest in FILES.items():
        check((DIST / name).read_bytes(), digest, name)
    for name, (_, digest) in LICENSES.items():
        check((DIST / name).read_bytes(), digest, name)
    for name, digest in COURSE.items():
        check((ROOT / "course" / name).read_bytes(), digest, name)
    sys.path.insert(0, str(ROOT / "course"))
    from match import Match
    fixture = ROOT / "opening.json"
    data = (json.dumps(Match("opening").state, ensure_ascii=False, separators=(",", ":")) + "\n").encode()
    if args.check:
        if fixture.read_bytes() != data:
            raise SystemExit("The opening fixture is out of date. Run prepare.py to regenerate it.")
    else:
        fixture.write_bytes(data)


if __name__ == "__main__":
    main()
