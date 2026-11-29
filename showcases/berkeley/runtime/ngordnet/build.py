#!/usr/bin/env python3
"""Build the standalone ES module from the portfolio's hash-pinned Java sources."""

import hashlib
import json
from pathlib import Path
import shutil
import subprocess

ROOT = Path(__file__).resolve().parent
ASSETS = ROOT.parents[1] / "public/projects/course-assets"
SOURCES = {
    "proj2a/src/ngrams/NGramMap.java": "eab60947c99e3faf57672ba0d9a3adbff85fcdcd4240beb30295754b666eb372",
    "proj2a/src/ngrams/TimeSeries.java": "8cfd5c5057592d9c149f3d10a646a46efb6ab30fe93bf983924e1728b780ef4f",
    "proj2a/src/main/HistoryTextHandler.java": "85277a108f2aebd483494936593dab978a7d0ecf703eb10b8c0339d3a63b1afd",
    "proj2b/src/main/Graph.java": "a4ff5dd041744edc2fd746405d8e8727df9288e4e65e12c465d956bdf980ba8f",
    "proj2b/src/main/WordNetReader.java": "0f0a10ac25425b76dc3d3d9a9cc3c48bc42919888434cc0c4bb5b405e41a0f85",
}

# The original reader only exposes the final transitive set of words. Give the browser
# two read-only views of the same index and graph so it can show individual senses and edges.
ACCESSORS = """
    Set<Integer> browserSenseIds(String term) {
        return wordToId.getOrDefault(term, Collections.emptySet());
    }

    Set<Integer> browserNeighbors(int parent) {
        return g.getNeighbors(parent);
    }
"""


def main():
    snapshots = json.loads((ASSETS / "source/cs61b.json").read_bytes())
    target = ROOT / "target"
    if target.exists():
        shutil.rmtree(target)
    sources = target / "sources"
    shutil.copytree(ROOT / "src/main/java", sources)
    for path, expected in SOURCES.items():
        source = snapshots[path]
        if hashlib.sha256(source.encode()).hexdigest() != expected:
            raise ValueError(f"Unexpected snapshot for {path}")
        if path.endswith("/WordNetReader.java"):
            source = source[:source.rindex("}")] + ACCESSORS + "}\n"
        destination = sources / path.split("/src/", 1)[1]
        destination.parent.mkdir(exist_ok=True, parents=True)
        destination.write_text(source, encoding="utf-8")
    subprocess.run(["mvn", "--batch-mode", "--no-transfer-progress", "process-classes"], cwd=ROOT, check=True)
    generated = target / "javascript/course-runtime.js"
    banner = b"/*! NGordnet: compiled from pinned Java bytecode with TeaVM 0.12.3. See NOTICE.txt. */\n"
    generated.write_bytes(banner + generated.read_bytes())
    generated.replace(ASSETS / "ngordnet/course-runtime.js")


if __name__ == "__main__":
    main()
