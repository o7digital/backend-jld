import { mkdtemp, mkdir, cp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { execFileSync } from "node:child_process";

const branch = execFileSync("git", ["branch", "--show-current"], { encoding: "utf8" }).trim();
if (branch !== "dev") {
  console.error("The live JLD Studio Railway service only deploys from dev.");
  process.exit(1);
}

execFileSync("npm", ["run", "build"], { stdio: "inherit" });
const stage = await mkdtemp(join(tmpdir(), "backend-jld-studio-"));
try {
  for (const path of ["package.json", "package-lock.json", "railway.json", "cms", "scripts/build.mjs"]) {
    await mkdir(dirname(join(stage, path)), { recursive: true });
    await cp(path, join(stage, path), { recursive: true });
  }
  execFileSync("railway", [
    "up", stage, "--path-as-root", "--project", "1b32f1b3-e8cd-45fb-acd1-33916f534df2",
    "--environment", "dev", "--service", "186efc95-20c5-47b3-a0e2-5ed4135cb9d6",
    "--detach", "--message", "JLD content Studio from backend-jld",
  ], { stdio: "inherit" });
} finally {
  await rm(stage, { recursive: true, force: true });
}
