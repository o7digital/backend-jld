import { createHash } from "node:crypto";
import { cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";

if (!process.argv[2]) throw new Error("Usage: npm run sync:website -- /path/to/jeanlouisdavid");
const site = resolve(process.argv[2]);
const git = (...args) => execFileSync("git", ["-C", site, ...args], { encoding: "utf8" }).trim();
if (!/^https:\/\/github\.com\/o7digital\/jeanlouisdavid(?:\.git)?$/.test(git("remote", "get-url", "origin")))
  throw new Error("Use the Jean Louis David website repository.");
if (git("status", "--porcelain", "--untracked-files=no"))
  throw new Error("Commit website template changes before syncing their provenance.");
const commit = git("rev-parse", "HEAD");
execFileSync("npm", ["run", "build"], { cwd: site, stdio: "inherit" });
await mkdir("cms/site-snapshot", { recursive: true });
await cp(resolve(site, "cms/.snapshot/pages.json"), "cms/site-snapshot/pages.json");
await rm("cms/studio/assets", { recursive: true, force: true });
await mkdir("cms/studio/assets", { recursive: true });
await cp(resolve(site, "dist/_astro"), "cms/studio/assets/_astro", {
  recursive: true, filter: (path) => !path.endsWith(".js"),
});
await cp(resolve(site, "public/marketing-site.css"), "cms/studio/assets/marketing-site.css");
const files = {};
async function record(path) {
  files[path] = createHash("sha256").update(await readFile(path)).digest("hex");
}
async function visit(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) await visit(path);
    else await record(path);
  }
}
await record("cms/site-snapshot/pages.json");
await visit("cms/studio/assets");
const pages = JSON.parse(await readFile("cms/site-snapshot/pages.json", "utf8"));
await writeFile("cms/site-snapshot/manifest.json", JSON.stringify({
  repository: "https://github.com/o7digital/jeanlouisdavid", commit,
  pageCount: pages.length, files,
}, null, 2) + "\n");
console.log(`Synced ${pages.length} public page templates from ${commit}. No private CMS records copied.`);
