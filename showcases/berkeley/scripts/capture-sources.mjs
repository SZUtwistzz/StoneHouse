import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { courses } from "../src/catalog.js";
import python from "../src/content/python.js";
import coursework from "../src/content/java-coursework.js";
import projects from "../src/content/java-projects.js";

const localRoot = process.argv[2];
const catalogs = { cs61a: python, cs61b: { ...coursework, ...projects } };
const target = new URL("../public/projects/course-assets/source/", import.meta.url);
await mkdir(target, { recursive: true });
const versions = {};
const openingSources = {};
for (const [key, assignments] of Object.entries(catalogs)) {
  const course = courses[key],
    locations = new Map();
  function include(path, revision = course.revision, repo = course.repo) {
    if (!path) return;
    if (!/^[a-f0-9]{40}$/.test(revision) || path.startsWith("/") || path.split("/").includes(".."))
      throw new Error("Invalid source location " + path);
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) throw new Error("Invalid repository");
    locations.set(revision === course.revision ? path : revision + "@" + path, { path, revision, repo });
  }
  for (const questions of Object.values(assignments))
    for (const q of questions) {
      include(q.path, q.revision, q.sourceRepo);
      if (q.run) {
        const values = Object.fromEntries(q.fields.map((f) => [f.key, String(f.value)]));
        for (const step of q.run(values).steps || [])
          if (typeof step.path === "string" || step.revision)
            include(
              typeof step.path === "string" ? step.path : q.path,
              step.revision || q.revision,
              step.sourceRepo || q.sourceRepo,
            );
      }
      for (const ref of [].concat(q.related || []))
        if (ref.path) include(ref.path, ref.revision, ref.sourceRepo);
    }
  const sources = {};
  for (const [id, { path, revision, repo }] of [...locations].sort(([a], [b]) =>
    a.localeCompare(b, "en"),
  )) {
    let raw;
    if (localRoot && revision === course.revision && repo === course.repo) {
      try {
        raw = await readFile(join(localRoot, key, path), "utf8");
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    if (raw === undefined) {
      const url =
        "https://raw.githubusercontent.com/" +
        repo +
        "/" +
        revision +
        "/" +
        path.split("/").map(encodeURIComponent).join("/");
      let response;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          response = await fetch(url, { signal: AbortSignal.timeout(20000) });
          if (response.ok || response.status === 404) break;
        } catch (error) {
          if (attempt === 2) throw error;
        }
      }
      if (!response?.ok) throw new Error("Could not load " + id + " (" + response?.status + ")");
      raw = await response.text();
    }
    sources[id] = raw;
  }
  const body = JSON.stringify(sources) + "\n";
  const opener = assignments[course.opener].find((q) => q.id === course.firstQuestion);
  const firstLine = Math.max(1, opener.start - 2);
  const snippet = sources[opener.path]
    .split(/\r?\n/)
    .slice(firstLine - 1, opener.end + 2)
    .join("\n");
  openingSources[key] = { path: opener.path, first: firstLine, end: opener.end + 2, snippet };
  versions[key] = createHash("sha256").update(body).digest("hex").slice(0, 16);
  await writeFile(new URL(key + ".json", target), body);
  console.log(key + " · " + locations.size + " pinned files");
}
await writeFile(
  new URL("../src/source-versions.js", import.meta.url),
  "export const sourceVersions = " +
    JSON.stringify(versions, null, 2) +
    ";\n" +
    "export const openingSources = " +
    JSON.stringify(openingSources, null, 2) +
    ";\n",
);
