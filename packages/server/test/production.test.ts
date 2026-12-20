import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { parseCli, production } from "../src/production.js";

test("CLI defaults, multiple folders, path expansion and invalid options", () => {
  const env = { SLATEDOCK_DIR: ["one", "two"].join(delimiter) };
  const defaults = parseCli([], env);
  assert.equal(defaults.port, 4173);
  assert.equal(defaults.open, true);
  assert.deepEqual(defaults.dirs, [resolve("one"), resolve("two")]);
  const options = parseCli(
    ["--no-open", "--dir", "~/Test Library", "--dir=more", "--port", "5555"],
    env,
  );
  assert.deepEqual(options.dirs, [
    join(homedir(), "Test Library"),
    resolve("more"),
  ]);
  assert.equal(options.port, 5555);
  assert.equal(options.open, false);
  for (const port of ["0", "-5", "65536", "4e3", "test", "3.5"])
    assert.throws(() => parseCli(["--port", port]));
  assert.throws(() => parseCli(["--dir"]));
  assert.throws(() => parseCli(["--unknown"]));
});

test("production server preserves API and media errors and serves course deep links", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "slatedock-cli-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const options = parseCli(["--dir", root], {
    SLATEDOCK_DB: join(root, "state", "test.sqlite"),
  });
  await assert.rejects(
    production({ ...options, dirs: [join(root, "missing")] }, root),
    /Library folder/,
  );
  await writeFile(join(root, "index.html"), "<title>Test app</title>");
  await writeFile(join(root, "app.js"), "// app");
  const app = await production(options, root);
  try {
    const url = await app.listen({ port: 0, host: "127.0.0.1" });
    assert.equal(
      (await app.inject("/api/cloud/redirect")).json().url,
      url + "/api/cloud/callback",
    );
    for (const path of [
      "/",
      "/downloads",
      "/course/local/demo",
      "/course/local/demo/item/test?t=10",
    ]) {
      const res = await app.inject(path);
      assert.equal(res.statusCode, 200);
      assert.equal(res.body, "<title>Test app</title>");
    }
    assert.equal((await app.inject("/app.js")).body, "// app");
    assert.deepEqual((await app.inject("/api/courses")).json(), []);
    for (const path of [
      "/api/missing",
      "/media/local/missing/movie.mp4",
      "/missing.js",
    ])
      assert.equal((await app.inject(path)).statusCode, 404);
  } finally {
    await app.close();
  }
});
