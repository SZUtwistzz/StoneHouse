#!/usr/bin/env python3
"""Losslessly pack the four inputs used by the course's full NGordnet configuration."""

import argparse
from collections import defaultdict
import gzip
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import zipfile

ROOT = Path(__file__).resolve().parent
ASSETS = ROOT.parents[1] / "public/projects/course-assets/ngordnet"
ZIP_SHA256 = "c267fd13a5c7161539819ab5dac7c5bb743b997c82acc3bc55a8615963fca3d7"
HISTORY_BUCKETS = 256
TERM_BUCKETS = 128
PAGE_SIZE = 256


def bucket(data, count):
    value = 0
    for byte in data:
        value = (value * 31 + byte) % count
    return value


def put_varint(output, value):
    while value >= 128:
        output.append((value & 127) | 128)
        value >>= 7
    output.append(value)


def gzip_write(path, data):
    path.parent.mkdir(exist_ok=True, parents=True)
    with path.open("wb") as raw:
        with gzip.GzipFile(filename="", fileobj=raw, mode="wb", mtime=0) as compressed:
            compressed.write(data)


def json_bytes(data):
    return json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()


def write_histories(archive, output):
    shards = [bytearray() for _ in range(HISTORY_BUCKETS)]
    seen = set()
    active_word = None
    history = {}
    observed = 0
    first = 9999
    last = 0

    def save_word(word):
        if word in seen:
            raise ValueError(f"Non-contiguous input rows for {word!r}")
        seen.add(word)
        shard = shards[bucket(word, HISTORY_BUCKETS)]
        payload = bytearray()
        prior_year = 0
        prior_count = 0
        for year, count in sorted(history.items()):
            put_varint(payload, year - prior_year)
            change = count - prior_count
            put_varint(payload, change * 2 if change >= 0 else -change * 2 - 1)
            prior_year, prior_count = year, count
        put_varint(shard, len(word))
        shard.extend(word)
        put_varint(shard, len(payload))
        shard.extend(payload)

    with archive.open("data/ngrams/top_49887_words.csv") as rows:
        for row in rows:
            word, year_field, count_field, _volumes = row.split(b"\t")
            year, count = int(year_field), int(count_field)
            if word != active_word:
                if active_word is not None:
                    save_word(active_word)
                    observed += len(history)
                history.clear()
                active_word = word
            # The Java constructor uses TreeMap.put. Preserve its last value per year.
            history[year] = count
            first, last = min(first, year), max(last, year)
    if active_word is not None:
        save_word(active_word)
        observed += len(history)
    for number, shard in enumerate(shards):
        gzip_write(output / f"history/{number}.gz", shard)
    return {"words": len(seen), "observations": observed, "firstYear": first, "lastYear": last}


def write_wordnet(archive, output):
    children = defaultdict(set)
    for row in archive.read("data/wordnet/hyponyms.txt").splitlines():
        parent, *targets = map(int, row.split(b","))
        children[parent].update(targets)
    pages_by_term = defaultdict(set)
    nodes = []
    with archive.open("data/wordnet/synsets.txt") as rows:
        for row in rows:
            raw_id, words, gloss = row.decode().rstrip().split(",", 2)
            node_id = int(raw_id)
            if node_id != len(nodes):
                raise ValueError(f"Expected the course's sequential synset IDs, got {node_id}")
            for word in words.split(" "):
                pages_by_term[word].add(node_id // PAGE_SIZE)
            nodes.append([words, gloss, sorted(children.get(node_id, ()))])

    # Route a term only to candidate pages. WordNetReader resolves its actual sense IDs.
    indexes = [{} for _ in range(TERM_BUCKETS)]
    for term, pages in sorted(pages_by_term.items()):
        indexes[bucket(term.encode(), TERM_BUCKETS)][term] = sorted(pages)
    for number, index in enumerate(indexes):
        gzip_write(output / f"terms/{number}.gz", json_bytes(index))
    for start in range(0, len(nodes), PAGE_SIZE):
        gzip_write(output / f"nodes/{start // PAGE_SIZE}.gz", json_bytes(nodes[start:start + PAGE_SIZE]))
    return {"terms": len(pages_by_term), "synsets": len(nodes), "edges": sum(map(len, children.values()))}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path, help="ngordnetData2022.zip from the Project 2B assignment")
    parser.add_argument("--output", type=Path, default=ASSETS)
    args = parser.parse_args()
    digest = hashlib.sha256()
    with args.archive.open("rb") as data:
        for chunk in iter(lambda: data.read(1024 * 1024), b""):
            digest.update(chunk)
    if digest.hexdigest() != ZIP_SHA256:
        raise ValueError("Expected the pinned course archive (see README.md)")
    args.output.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=args.output.parent) as tmp, zipfile.ZipFile(args.archive) as archive:
        staging = Path(tmp)
        totals = archive.read("data/ngrams/total_counts.csv").replace(b"\r\n", b"\n")
        (staging / "totals.csv").write_bytes(totals)
        manifest = {
            "format": 1, "archiveSha256": ZIP_SHA256,
            "historyBuckets": HISTORY_BUCKETS, "termBuckets": TERM_BUCKETS, "pageSize": PAGE_SIZE,
            **write_histories(archive, staging),
            **write_wordnet(archive, staging),
        }
        for shard in staging.rglob("*"):
            if shard.is_file():
                destination = args.output / shard.relative_to(staging)
                destination.parent.mkdir(exist_ok=True, parents=True)
                shard.replace(destination)
        index = staging / "dataset.json"
        index.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
        index.replace(args.output / "dataset.json")
    print(json.dumps(manifest))


if __name__ == "__main__":
    main()
