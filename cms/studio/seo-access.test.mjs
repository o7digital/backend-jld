import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createStudioServer } from "./server.mjs";
import { hashSeoPassword } from "./seo-access.mjs";

test("SEO needs a session grant; ordinary publication and discard preserve locked SEO", async () => {
  const password = "only-used-by-the-test";
  const id = "a".repeat(24);
  const origin = "https://studio.test";
  let now = 1000;
  let row = { revision: 0, published: {}, draft: {} };
  const server = createStudioServer({
    cms: "https://cms.test", origin, secret: "s".repeat(32),
    seoPasswordHash: await hashSeoPassword(password), seoUserIds: ["olivier"],
    pageWriteToken: "writer", pageEditorIds: ["olivier"], now: () => now,
    pages: [{ id, entries: [{ key: "green", kind: "text" }, { key: "@title", kind: "seo" }] }],
    fetch: async (url, options) => {
      if (url.endsWith("/auth/login")) return Response.json({ data: { access_token: JSON.parse(options.body).email, refresh_token: "refresh", expires: 3_600_000 } });
      if (url.includes("/users/me")) return Response.json({ data: { id: options.headers.Authorization.slice(7), first_name: "Editor" } });
      if (options.method === "PATCH") {
        assert.equal(options.headers.Authorization, "Bearer writer");
        row = { ...row, ...JSON.parse(options.body) };
      }
      return Response.json({ data: row });
    },
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => {
    let cookie = "";
    return {
      request: async (path, method = "GET", data, override) => {
        const response = await fetch(base + path, { method, headers: { Origin: origin, Cookie: override ?? cookie, "Content-Type": "application/json" }, ...(data ? { body: JSON.stringify(data) } : {}) });
        cookie = response.headers.get("set-cookie")?.split(";")[0] || cookie;
        return response;
      },
      cookie: () => cookie,
    };
  };
  const editor = client();
  const guest = client();
  const path = `/api/pages/${id}`;
  const save = (changes, cookie) => editor.request(path, "PATCH", { revision: row.revision, changes }, cookie);
  try {
    assert.equal((await editor.request("/api/login", "POST", { email: "olivier", password })).status, 200);
    assert.equal((await guest.request("/api/login", "POST", { email: "guest", password })).status, 200);
    assert.equal((await guest.request("/api/seo-access/unlock", "POST", { password })).status, 403);
    assert.equal((await guest.request(path, "PATCH", { revision: 0, changes: { green: "No" } })).status, 403);
    assert.equal((await save({ green: "Hola", "@title": "Rojo" })).status, 423);
    assert.deepEqual(row.draft, {});
    assert.equal((await save({ green: "Hola" })).status, 200);
    assert.equal((await editor.request("/api/seo-access/unlock", "POST", { password: "wrong" })).status, 403);
    assert.equal((await editor.request("/api/seo-access/unlock", "POST", { password })).status, 200);
    const elevated = editor.cookie();
    assert.equal((await save({ "@title": "Rojo" })).status, 200);
    assert.equal((await editor.request("/api/seo-access/lock", "POST", {})).status, 200);
    assert.equal((await save({ "@title": "Revocado" }, elevated)).status, 423);
    assert.equal((await editor.request(path + "/publish", "POST", { revision: row.revision })).status, 200);
    assert.deepEqual(row.published, { green: "Hola" });
    assert.deepEqual(row.draft, { "@title": "Rojo" });
    assert.equal((await editor.request(path + "/discard", "POST", { revision: row.revision })).status, 200);
    assert.deepEqual(row.draft, { "@title": "Rojo" });
    assert.equal((await editor.request("/api/seo-access/unlock", "POST", { password })).status, 200);
    now += 900_001;
    assert.equal((await save({ "@title": "Caducado" })).status, 423);
    assert.equal((await editor.request("/api/seo-access/unlock", "POST", { password })).status, 200);
    assert.equal((await editor.request(path + "/publish", "POST", { revision: row.revision })).status, 200);
    assert.deepEqual(row.published, { green: "Hola", "@title": "Rojo" });
    assert.deepEqual(row.draft, {});
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
