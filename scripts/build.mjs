import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { editDocument, pageId } from "../cms/content.mjs";

const snapshot = JSON.parse(await readFile("cms/site-snapshot/manifest.json", "utf8"));
assert.equal(snapshot.repository, "https://github.com/o7digital/jeanlouisdavid");
assert.match(snapshot.commit, /^[a-f0-9]{40}$/);
for (const [path, hash] of Object.entries(snapshot.files)) {
  assert.match(path, /^cms\/(site-snapshot\/pages\.json|studio\/assets\/[a-zA-Z0-9_./-]+)$/);
  assert(!path.split("/").includes(".."));
  assert.equal(createHash("sha256").update(await readFile(path)).digest("hex"), hash, path);
}
const pages = JSON.parse(await readFile("cms/site-snapshot/pages.json", "utf8"));
assert.equal(pages.length, snapshot.pageCount);
assert.equal(new Set(pages.map((p) => p.id)).size, pages.length);
for (const page of pages) {
  assert.equal(page.id, pageId(page.path));
  assert.deepEqual(page.entries, editDocument(page.html).entries, page.path);
}
for (const locale of ["es", "en", "fr"])
  assert.equal(pages.filter((page) => page.locale === locale).length, 12);
await mkdir("vercel-public", { recursive: true });
await writeFile("vercel-public/robots.txt", "User-agent: *\nDisallow: /\n");
console.log(`Studio ready: ${pages.length} page templates, website ${snapshot.commit.slice(0, 7)}. CMS data stays in Directus.`);
