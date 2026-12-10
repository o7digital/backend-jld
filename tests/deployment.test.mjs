import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { once } from "node:events";
import { createStudioServer } from "../cms/studio/server.mjs";

test("the Vercel entry point forwards Studio pages, sessions, newsletter and mind map to one server", async () => {
  const config = JSON.parse(await readFile("vercel.json", "utf8"));
  assert.deepEqual(config.rewrites.map((r) => r.source), ["/", "/:path*"]);
  assert.equal(config.rewrites[0].destination, "https://studio-dev-fda3d7e9.up.railway.app/");
  assert.equal(config.rewrites[1].destination, "https://studio-dev-fda3d7e9.up.railway.app/:path*");
  assert(!config.builds, "The former Next CRM must not be deployed");
});

test("Studio accepts only configured entry point origins and keeps API data private", async () => {
  const revision = "a".repeat(40);
  const server = createStudioServer({
    cms: "https://cms.test", origin: "https://studio-dev-fda3d7e9.up.railway.app",
    allowedOrigins: ["https://backend-jld.vercel.app"], secret: "x".repeat(48),
    secure: true, revision, pages: [], fetch: async (url) => {
      if (url.endsWith("/auth/login")) return Response.json({ data: {
        access_token: "private", refresh_token: "refresh", expires: 3600000,
      } });
      if (url.includes("/users/me")) return Response.json({ data: { first_name: "JLD" } });
      return Response.json({ data: [] });
    },
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const health = await fetch(base + "/health");
    assert.deepEqual(await health.json(), { ok: true });
    assert.equal(health.headers.get("x-studio-revision"), revision);
    for (const origin of ["https://evil.test", "https://backend-jld.vercel.app.evil.test", "null"]) {
      const response = await fetch(base + "/api/login", {
        method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ email: "owner@test", password: "test" }),
      });
      assert.equal(response.status, 403);
    }
    const login = await fetch(base + "/api/login", {
      method: "POST", headers: { Origin: "https://backend-jld.vercel.app", "Content-Type": "application/json" },
      body: JSON.stringify({ email: "owner@test", password: "test" }),
    });
    assert.equal(login.status, 200);
    assert.match(login.headers.get("set-cookie"), /HttpOnly; SameSite=Strict; Max-Age=28800; Secure/);
    for (const path of ["/api/pages", "/api/subscribers", "/api/editorial/maps"])
      assert.equal((await fetch(base + path)).status, 401, path);
    assert.equal((await fetch(base + "/")).status, 200);
    assert.equal((await fetch(base + "/clients")).status, 401);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
