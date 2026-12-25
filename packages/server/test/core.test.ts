import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  writeFile,
  mkdir,
  rm,
  symlink,
  readdir,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { manifestSchema, parseSrt, srtToVtt } from "@slatedock/shared";
import { buildApp } from "../src/app.js";
import { LocalProvider } from "../src/local.js";
import { openDatabase, transaction } from "../src/db.js";

const srt =
  "\ufeff1\r\n00:00:01,250 --> 00:00:02,000\r\nHello\r\nworld\r\n\r\nbroken";
const entry = {
  id: "one",
  name: "Demo",
  slug: "demo",
  index: 1,
  folder: "demo",
};
const item = {
  ...entry,
  type: "video",
  courseraType: "Lecture",
  url: "",
  files: {
    video: "film.mp4",
    subtitles: [{ language: "en", path: "en.srt" }],
    readingHtml: null,
    attachments: [],
  },
};
const manifest = {
  course: { ...entry, url: "", downloadedAt: "", references: [] },
  stats: {
    modules: 1,
    lessons: 1,
    lectures: 1,
    supplements: 0,
    totalFiles: 2,
    totalBytes: 100,
    videos: 1,
    subtitles: 1,
    readings: 0,
    attachments: 0,
    unavailableAttachments: 0,
  },
  modules: [{ ...entry, lessons: [{ ...entry, items: [item] }] }],
  sharedFiles: {},
  notDownloadedItems: [],
};

test("SRT timestamps, multiline text and malformed blocks", () => {
  assert.deepEqual(parseSrt(srt), [
    { start: 1.25, end: 2, text: "Hello\nworld" },
  ]);
  assert.equal(
    srtToVtt(srt),
    "WEBVTT\n\n00:00:01.250 --> 00:00:02.000\nHello\nworld\n\n",
  );
});
test("rejects malformed nested manifests", () => {
  assert.throws(() => manifestSchema.parse({ ...manifest, modules: [entry] }));
});
test("course deletion is scoped to the discovered folder and clears study data", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "course-delete-"));
  const root = join(base, "folder");
  await mkdir(root);
  await mkdir(join(base, "demo"));
  await writeFile(join(root, "course.json"), JSON.stringify(manifest));
  await writeFile(join(root, "en.srt"), srt);
  const db = openDatabase(":memory:");
  const app = await buildApp([new LocalProvider("local", [base])], db);
  t.after(async () => {
    await app.close();
    await rm(base, { recursive: true, force: true });
  });
  const del = (slug = "demo") =>
    app.inject({ method: "DELETE", url: "/api/courses/local/" + slug });
  assert.equal((await app.inject("/api/courses")).json()[0].canDelete, true);
  await app.inject({
    method: "POST",
    url: "/api/notes/local/demo/one",
    payload: { positionSeconds: 3, markdown: "remember" },
  });
  await app.inject({
    method: "PUT",
    url: "/api/progress/local/demo/one",
    payload: { completed: true, positionSeconds: 99, durationSeconds: 100 },
  });
  const rows = () =>
    ["courses", "progress", "notes", "search"].map(
      (table) =>
        !!db
          .prepare(
            "SELECT * FROM " +
              table +
              " WHERE source_id='local' AND slug='demo'",
          )
          .get(),
    );
  for (const slug of ["..%2Fdemo", "..%5Cdemo", "unknown"])
    assert.ok((await del(slug)).statusCode >= 400);
  await writeFile(
    join(root, "course.json"),
    JSON.stringify({
      ...manifest,
      course: { ...manifest.course, id: "changed" },
    }),
  );
  assert.equal((await del()).statusCode, 409);
  assert.deepEqual(rows(), [true, true, true, true]);
  await writeFile(join(root, "course.json"), JSON.stringify(manifest));
  assert.deepEqual((await del()).json(), []);
  assert.deepEqual(await readdir(base), ["demo"]);
  assert.deepEqual(rows(), [false, false, false, false]);
  assert.equal((await del()).statusCode, 404);
  assert.deepEqual((await app.inject("/api/search?q=Hello")).json(), []);
});
test("local library", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "slatedock-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, "folder");
  await mkdir(root);
  await writeFile(join(root, "course.json"), JSON.stringify(manifest));
  await writeFile(join(root, "film.mp4"), "abcdef");
  await writeFile(join(root, "en.srt"), srt);
  await writeFile(join(base, "secret"), "private");
  await symlink(base, join(root, "outside"), "junction");
  const provider = new LocalProvider("local", [base]);
  const app = await buildApp([provider]);
  t.after(() => app.close());
  const url = "/media/local/demo/film.mp4";
  await t.test("course and subtitles", async () => {
    const api = "/api/courses/local/demo";
    assert.equal((await app.inject(api)).json().course.name, "Demo");
    assert.deepEqual(
      (await app.inject(api + "/subtitles/one?format=json")).json(),
      parseSrt(srt),
    );
    assert.equal(
      (await app.inject(api + "/subtitles/one?format=vtt")).body,
      srtToVtt(srt),
    );
  });
  await t.test("containment", async () => {
    for (const file of [
      "../secret",
      "..\\secret",
      "outside/secret",
      "C:\\secret",
      "film.mp4:stream",
    ])
      await assert.rejects(provider.readFile(root, file));
    assert.equal(
      (await app.inject("/media/local/demo/outside/secret")).statusCode,
      404,
    );
  });
  await t.test("full body and HEAD", async () => {
    const res = await app.inject(url);
    assert.equal(res.body, "abcdef");
    assert.equal(res.headers["content-type"], "video/mp4");
    assert.equal(res.headers["accept-ranges"], "bytes");
    const head = await app.inject({ url, method: "HEAD" });
    assert.equal(head.body, "");
    assert.equal(head.headers["content-length"], "6");
  });
  for (const [range, body, bounds] of [
    ["1-3", "bcd", "1-3"],
    ["4-", "ef", "4-5"],
    ["-3", "def", "3-5"],
    ["5-99", "f", "5-5"],
  ]) {
    await t.test(range, async () => {
      const res = await app.inject({
        url,
        headers: { range: "bytes=" + range },
      });
      assert.equal(res.statusCode, 206);
      assert.equal(res.headers["content-range"], "bytes " + bounds + "/6");
      assert.equal(res.body, body);
    });
  }
  for (const range of ["6-", "3-2", "-0", "0-1,3-4", "oops"]) {
    const res = await app.inject({ url, headers: { range: "bytes=" + range } });
    assert.equal(res.statusCode, 416);
    assert.equal(res.headers["content-range"], "bytes */6");
  }
});
test("SQLite constraints, FTS5 and cascade", (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  db.exec(
    "INSERT INTO sources VALUES('s','local','dir'); INSERT INTO courses VALUES('s','demo','{}'); INSERT INTO search(source_id,slug,transcript) VALUES('s','demo','hello world')",
  );
  assert.ok(
    db.prepare("SELECT * FROM search WHERE search MATCH 'hello'").get(),
  );
  assert.throws(
    () =>
      transaction(db, () => {
        db.exec("DELETE FROM search");
        db.exec("INSERT INTO sources VALUES('s','local','duplicate')");
      }),
    /UNIQUE/,
  );
  assert.equal(db.isTransaction, false);
  assert.ok(
    db.prepare("SELECT * FROM search WHERE search MATCH 'hello'").get(),
  );
  assert.throws(() =>
    db.exec(
      "INSERT INTO progress(source_id,slug,item_id,completed) VALUES('s','demo','i',2)",
    ),
  );
  db.exec("DELETE FROM sources");
  assert.equal(db.prepare("SELECT * FROM search").get(), undefined);
});
test("study API persists progress and notes, indexes courses, readings and cue times", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "study-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const reading = {
    ...item,
    name: "Essay",
    id: "two",
    type: "reading",
    files: {
      ...item.files,
      video: null,
      subtitles: [],
      readingHtml: "page.html",
    },
  };
  const course = {
    ...manifest,
    modules: [
      {
        ...entry,
        lessons: [
          { ...entry, items: [{ ...item, name: "Introduction" }, reading] },
        ],
      },
    ],
  };
  await writeFile(join(root, "course.json"), JSON.stringify(course));
  await writeFile(join(root, "en.srt"), srt);
  await writeFile(
    join(root, "page.html"),
    "<script>bad()</script><p>Calculus $x$</p>",
  );
  const db = join(root, "../" + root.split(/[\\/]/).pop() + ".sqlite");
  const app = await buildApp([], openDatabase(db));
  const added = await app.inject({
    method: "POST",
    url: "/api/sources",
    payload: { root },
  });
  assert.equal(added.statusCode, 200);
  const id = added.json().id;
  const base = "/" + id + "/demo";
  const url = "/api/progress" + base + "/one";
  const payload = {
    completed: true,
    positionSeconds: 92,
    durationSeconds: 100,
  };
  assert.equal(
    (await app.inject({ method: "PUT", url, payload })).statusCode,
    200,
  );
  assert.equal(
    (
      await app.inject({
        method: "PUT",
        url,
        payload: { ...payload, positionSeconds: -1 },
      })
    ).statusCode,
    400,
  );
  assert.equal(
    (await app.inject({ method: "PUT", url: url + "x", payload })).statusCode,
    404,
  );
  const notes = "/api/notes" + base + "/one";
  const note = (
    await app.inject({
      method: "POST",
      url: notes,
      payload: { positionSeconds: 4, markdown: "**Hi**" },
    })
  ).json()[0];
  assert.equal(note.markdown, "**Hi**");
  await app.close();
  const again = await buildApp([], openDatabase(db));
  t.after(async () => {
    await again.close();
    await rm(db, { force: true });
  });
  assert.deepEqual(
    (await again.inject("/api/courses" + base)).json().progress.one,
    payload,
  );
  assert.equal((await again.inject("/api/courses")).json()[0].resume, "two");
  assert.equal((await again.inject(notes)).json().length, 1);
  assert.equal(
    (
      await again.inject({ method: "DELETE", url: notes + "?id=" + note.id })
    ).json().length,
    0,
  );
  for (const [q, itemId] of [
    ["Intro", "one"],
    ["Calculus", "two"],
    ["Hello", "one"],
    ["Demo", ""],
  ]) {
    const result = (await again.inject("/api/search?q=" + q)).json()[0];
    assert.equal(result.itemId, itemId);
    if (q === "Hello") assert.equal(result.seconds, 1.25);
  }
  const html = await again.inject("/media" + base + "/page.html?reading=1");
  assert.match(html.body, /^<!doctype html>/i);
  assert.match(html.body, /renderMathInElement/);
  assert.doesNotMatch(html.body, /bad\(\)/);
  assert.match(String(html.headers["content-security-policy"]), /nonce-/);
  for (const asset of [
    "katex.min.js",
    "contrib/auto-render.min.js",
    "katex.min.css",
  ])
    assert.equal((await again.inject("/api/math/" + asset)).statusCode, 200);
  await writeFile(join(root, "page.html"), "Geometry");
  await again.inject({ method: "POST", url: "/api/library/rescan" });
  assert.deepEqual((await again.inject("/api/search?q=Calculus")).json(), []);
  assert.equal((await again.inject("/api/search?q=Geometry")).json().length, 1);
  assert.equal(
    (await again.inject({ method: "DELETE", url: "/api/sources/" + id }))
      .statusCode,
    204,
  );
  assert.deepEqual((await again.inject("/api/courses")).json(), []);
});
