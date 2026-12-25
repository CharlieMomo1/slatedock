import { test } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { uploadTemp } from "../src/download/jobs.js";
import { GoogleDriveProvider, OneDriveProvider } from "../src/cloud/drives.js";
import { S3Provider, WebDAVProvider } from "../src/cloud/objects.js";
import { bounded, type Config } from "../src/cloud/base.js";

const config: Config = {
  name: "Test",
  type: "webdav",
  root: "",
  writable: true,
  endpoint: "https://dav.example/library",
  username: "user",
  password: "private-password",
};
const entry = {
  id: "one",
  index: 1,
  slug: "demo",
  name: "Demo",
  folder: "folder",
};
const item = {
  ...entry,
  type: "video",
  courseraType: "Lecture",
  url: "",
  files: {
    video: "film.mp4",
    subtitles: [{ language: "en", path: "en.srt" }],
    readingHtml: "reading.html",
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
    totalFiles: 3,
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
const files: Record<string, string> = {
  "course.json": JSON.stringify(manifest),
  "film.mp4": "abcdef",
  "en.srt": "1\n00:00:01,000 --> 00:00:02,000\nCloudy",
  "reading.html": "<p>Geometry</p>",
  "resource/app.css": "body{}",
};
function fakeStore() {
  const secrets = new Map<string, string>();
  return {
    load: async (id: string) => secrets.get(id) ?? null,
    save: async (id: string, v: string) => {
      secrets.set(id, v);
    },
    remove: async (id: string) => {
      secrets.delete(id);
    },
  };
}
test("WebDAV settings, persistent metadata, search, rescan and validated media ranges", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "cache-"));
  const file = join(dir, "app.sqlite");
  const store = fakeStore();
  const calls: string[] = [];
  let invalid = false;
  let rejectDelete = true;
  const request: typeof fetch = async (url, init) => {
    const headers = new Headers(init?.headers);
    assert.match(headers.get("authorization")!, /^Basic /);
    if (init?.method === "DELETE") {
      assert.equal(String(url), "https://dav.example/library/Folder/");
      return new Response(null, { status: rejectDelete ? 403 : 204 });
    }
    if (init?.method === "PROPFIND")
      return new Response(
        '<d:multistatus xmlns:d="DAV:"><d:response><d:href>/library/Folder/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response></d:multistatus>',
        { status: 207 },
      );
    const name = String(url).split("/Folder/")[1];
    calls.push(name);
    const data = files[name];
    if (init?.method === "HEAD")
      return new Response(null, {
        headers: { "content-length": String(data.length) },
      });
    if (name === "film.mp4") {
      assert.equal(headers.get("range"), "bytes=1-3");
      if (!invalid)
        return new Response("bcd", {
          status: 206,
          headers: { "content-range": "bytes 1-3/6" },
        });
    }
    return new Response(data);
  };
  let app = await buildApp([], openDatabase(file), request, store);
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const post = (url: string) =>
    app.inject({ method: "POST", url, payload: config });
  assert.equal((await post("/api/sources/test")).json().folders, 1);
  const result = await post("/api/sources");
  assert.equal(result.statusCode, 200);
  const id = result.json().id;
  assert.ok(
    !(await app.inject("/api/sources")).body.includes(config.password!),
  );
  assert.deepEqual(calls.sort(), ["course.json", "en.srt", "reading.html"]);
  const base = "/media/" + id + "/demo/";
  await app.inject(base + "resource/app.css");
  await app.close();
  calls.length = 0;
  const db = openDatabase(file);
  app = await buildApp([], db, request, store);
  assert.equal((await app.inject("/api/search?q=Geometry")).json().length, 1);
  assert.equal(
    (
      await app.inject("/api/courses/" + id + "/demo/subtitles/one?format=json")
    ).json()[0].text,
    "Cloudy",
  );
  assert.equal((await app.inject(base + "resource/app.css")).body, "body{}");
  assert.equal(calls.length, 0);
  const range = () =>
    app.inject({ url: base + "film.mp4", headers: { range: "bytes=1-3" } });
  const response = await range();
  assert.equal(response.statusCode, 206);
  assert.equal(response.body, "bcd");
  invalid = true;
  assert.equal((await range()).statusCode, 502);
  await app.inject({ method: "POST", url: "/api/library/rescan" });
  assert.ok(calls.includes("en.srt"));
  const remove = () =>
    app.inject({ method: "DELETE", url: "/api/courses/" + id + "/demo" });
  assert.equal((await remove()).statusCode, 500);
  assert.equal((await app.inject("/api/courses")).json().length, 1);
  assert.ok(db.prepare("SELECT * FROM cloud_cache WHERE source=?").get(id));
  rejectDelete = false;
  assert.deepEqual((await remove()).json(), []);
  for (const table of ["cloud_cache", "cloud_roots"])
    assert.equal(
      db.prepare("SELECT * FROM " + table + " WHERE source=?").get(id),
      undefined,
    );
  assert.deepEqual((await app.inject("/api/search?q=Geometry")).json(), []);
  assert.equal(
    (await app.inject({ method: "DELETE", url: "/api/sources/" + id }))
      .statusCode,
    204,
  );
  assert.equal(await store.load(id), null);
  const readOnly = await app.inject({
    method: "POST",
    url: "/api/sources",
    payload: { ...config, writable: false },
  });
  const readonlyUrl = "/api/courses/" + readOnly.json().id + "/demo";
  assert.equal((await app.inject(readonlyUrl)).json().canDelete, false);
  assert.equal(
    (await app.inject({ method: "DELETE", url: readonlyUrl })).statusCode,
    403,
  );
  assert.equal((await app.inject("/api/courses")).json()[0].canDelete, false);
  assert.ok(!(await readFile(file)).includes(config.password!));
});
for (const type of ["gdrive", "onedrive"] as const)
  test(
    type + " refresh, folder mapping, partial reads and chunked upload",
    async () => {
      const google = type === "gdrive";
      let uploaded = false;
      let deleted = false;
      const size = 10 * 1024 * 1024 + 3;
      let blocks = 0;
      const request: typeof fetch = async (url, init) => {
        const u = new URL(String(url)),
          h = new Headers(init?.headers);
        if (u.pathname.endsWith("/token"))
          return Response.json({ access_token: "temporary" });
        if (u.host === "upload.example") {
          assert.equal(h.get("authorization"), null);
          assert.equal(init?.redirect, "manual");
          if (++blocks === 1) {
            assert.equal(h.get("content-range"), "bytes 0-10485759/" + size);
            return new Response(null, { status: google ? 308 : 202 });
          }
          assert.equal(
            h.get("content-range"),
            "bytes 10485760-10485762/" + size,
          );
          uploaded = true;
          return new Response(null, { status: 201 });
        }
        if (u.host !== "cdn.example")
          assert.equal(h.get("authorization"), "Bearer temporary");
        if (init?.method === "DELETE") {
          assert.ok(
            u.pathname.endsWith(google ? "/files/folder" : "/items/folder"),
          );
          deleted = true;
          return new Response(null, { status: 204 });
        }
        if (u.pathname.includes("createUploadSession"))
          return Response.json({ uploadUrl: "https://upload.example/file" });
        if (u.pathname.startsWith("/upload/"))
          return new Response(null, {
            headers: { location: "https://upload.example/file" },
          });
        if (u.searchParams.get("alt") === "media" || u.host === "cdn.example") {
          assert.equal(
            h.get("authorization"),
            google ? "Bearer temporary" : null,
          );
          assert.equal(h.get("range"), "bytes=1-3");
          return new Response("bcd", {
            status: 206,
            headers: { "content-range": "bytes 1-3/6" },
          });
        }
        if (u.pathname.endsWith("/items/movie"))
          return Response.json({
            "@microsoft.graph.downloadUrl": "https://cdn.example/video",
          });
        const root = google
          ? u.searchParams.get("q")?.includes("'root'")
          : u.pathname.endsWith("/root/children");
        const rows = root
          ? [{ name: "Folder", id: "folder", folder: {} }]
          : [
              { name: "film.mp4", id: "movie", size: 6 },
              ...(uploaded ? [{ name: "new", size }] : []),
            ];
        return Response.json(google ? { files: rows } : { value: rows });
      };
      const c = { ...config, type, clientId: "id", refreshToken: "token" };
      const p = google
        ? new GoogleDriveProvider("id", c, request)
        : new OneDriveProvider("id", c, request);
      assert.deepEqual(await p.folders(), ["Folder"]);
      assert.equal(
        (
          await bounded(
            await p.streamFile("Folder", "film.mp4", { start: 1, end: 3 }),
            4,
          )
        ).toString(),
        "bcd",
      );
      await p.writeFile(
        "Folder",
        "new",
        Readable.from(Buffer.alloc(size)),
        size,
      );
      assert.equal((await p.statFile("Folder", "new")).size, size);
      assert.equal(blocks, 2);
      await assert.rejects(p.statFile("Folder", "../secret"));
      await assert.rejects(p.deleteCourse("../Folder"));
      await p.deleteCourse("Folder");
      assert.ok(deleted);
    },
  );
test("S3 compatible signed list, HEAD, Range and upload", async (t) => {
  let put = "";
  let removed = "";
  const server = createServer(async (req, res) => {
    if (!req.headers.authorization?.startsWith("AWS4-HMAC-SHA256")) {
      res.writeHead(403).end();
      return;
    }
    if (req.url?.includes("list-type")) {
      if (
        new URL(req.url, "http://localhost").searchParams.get("prefix") ===
        "courses/Folder/"
      ) {
        res.end(
          "<ListBucketResult><Contents><Key>courses/Folder/course.json</Key></Contents></ListBucketResult>",
        );
        return;
      }
      res.end(
        "<ListBucketResult><CommonPrefixes><Prefix>courses/Folder/</Prefix></CommonPrefixes></ListBucketResult>",
      );
      return;
    }
    if (req.method === "POST" && req.url?.includes("delete")) {
      for await (const chunk of req) removed += chunk;
      res.end("<DeleteResult/>");
      return;
    }
    if (req.method === "PUT") {
      for await (const chunk of req) put += chunk;
      res.setHeader("ETag", '"etag"');
      res.end();
      return;
    }
    if (req.method === "HEAD") {
      res.writeHead(200, { "content-length": "6" }).end();
      return;
    }
    if (req.headers.range === "bytes=1-3") {
      res.writeHead(206, { "content-range": "bytes 1-3/6" }).end("bcd");
      return;
    }
    res.writeHead(400).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") throw Error();
  const s3 = new S3Provider("s", {
    ...config,
    type: "s3",
    endpoint: "http://127.0.0.1:" + addr.port,
    bucket: "library",
    root: "courses",
    accessKey: "test",
    secretKey: "test",
  });
  assert.deepEqual(await s3.folders(), ["Folder"]);
  assert.equal((await s3.statFile("Folder", "film.mp4")).size, 6);
  assert.equal(
    (
      await bounded(
        await s3.streamFile("Folder", "film.mp4", { start: 1, end: 3 }),
        4,
      )
    ).toString(),
    "bcd",
  );
  await s3.writeFile("Folder", "new", Readable.from(Buffer.from("hello")), 5);
  await s3.deleteCourse("Folder");
  assert.ok(removed.includes("<Key>courses/Folder/course.json</Key>"));
  assert.equal(put, "hello");
});
test("WebDAV creates folders and only deletes temp file after matching size", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "upload-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "file");
  await writeFile(file, "abc");
  let length = 2;
  const provider = new WebDAVProvider("id", config, async (_, init) => {
    if (init?.method === "HEAD")
      return new Response(null, {
        headers: { "content-length": String(length) },
      });
    if (init?.method === "PUT")
      assert.equal(
        (await bounded(init.body as unknown as Readable, 10)).toString(),
        "abc",
      );
    return new Response(null, { status: 201 });
  });
  await assert.rejects(
    uploadTemp(provider, "slug", "folder/file", file),
    /mismatch/,
  );
  assert.equal((await readFile(file)).toString(), "abc");
  length = 3;
  await uploadTemp(provider, "slug", "folder/file", file);
  await assert.rejects(readFile(file), { code: "ENOENT" });
});

test("OAuth callback consumes state once, stores refresh token privately and excludes read-only destinations", async (t) => {
  const store = fakeStore();
  const app = await buildApp(
    [],
    openDatabase(":memory:"),
    async (url, init) => {
      if (String(url).includes("/token")) {
        const params = new URLSearchParams(String(init?.body));
        if (params.has("code")) assert.ok(params.get("code_verifier"));
        return Response.json({
          access_token: "short",
          refresh_token: "long-lived",
        });
      }
      return Response.json({ files: [] });
    },
    store,
  );
  t.after(() => app.close());
  const input = {
    type: "gdrive",
    clientId: "test",
    name: "Drive",
    writable: false,
  };
  const auth = await app.inject({
    method: "POST",
    url: "/api/cloud/oauth",
    payload: input,
  });
  const { ticket, url } = auth.json();
  const params = new URL(url).searchParams;
  assert.match(params.get("scope")!, /drive.readonly/);
  const callback =
    "/api/cloud/callback?code=sample&state=" + params.get("state");
  assert.equal(
    (
      await app.inject({
        url: callback,
        headers: { "sec-fetch-site": "cross-site" },
      })
    ).statusCode,
    200,
  );
  assert.equal((await app.inject(callback)).statusCode, 400);
  const add = await app.inject({
    method: "POST",
    url: "/api/sources",
    payload: { ...input, ticket },
  });
  assert.equal(add.statusCode, 200);
  const id = add.json().id;
  assert.ok((await store.load(id))?.includes("long-lived"));
  assert.ok(!(await app.inject("/api/sources")).body.includes("long-lived"));
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: "/api/downloads",
        payload: {
          courseUrl: "https://www.coursera.org/learn/demo",
          destinationSourceId: id,
          cauth: "sample",
        },
      })
    ).statusCode,
    400,
  );
});
