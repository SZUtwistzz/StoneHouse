import { cp, mkdir, stat } from "node:fs/promises";

// Only the two public course routes and their shared, versioned assets belong to this build.
const from = new URL("../dist/client/projects/", import.meta.url);
const to = new URL("../../../frontend/public/projects/", import.meta.url);
for (const name of ["cs61a/index.html", "cs61b/index.html", "course-assets/source/cs61a.json", "course-assets/source/cs61b.json"]) {
  if (!(await stat(new URL(name, from))).isFile()) throw new Error("Missing output: "+name);
}
await mkdir(to, {recursive:true});
for (const dir of ["cs61a", "cs61b", "course-assets"]) await cp(new URL(dir,from), new URL(dir,to), {recursive:true});
console.log("Updated the CS61A and CS61B public pages.");
