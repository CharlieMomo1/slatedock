import { test } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { createServer } from "node:http";
import { once } from "node:events";
import {
  mkdtemp,
  rm,
  writeFile,
  readFile,
  mkdir,
  readdir,
  symlink,
} from "node:fs/promises";
import type { StorageProvider } from "@slatedock/shared";
import { LocalProvider } from "../src/local.js";
import { createHash } from "node:crypto";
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
for (const scenario of [
  "copy",
  "move",
  "wrong size",
  "manifest mismatch",
  "late change",
  "changed",
  "link",
  "sql rollback",
  "cancel",
]) {
  test("local course sync: " + scenario, async (t) => {
    const base = await mkdtemp(join(tmpdir(), "slatedock-sync-"));
    const root = join(base, "local course");
    await mkdir(join(root, "resource"), { recursive: true });
    const all = { ...files, ".hidden": "hidden", "resource/empty": "" };
    for (const [file, data] of Object.entries(all))
      await writeFile(join(root, file), data);
    if (scenario === "link")
      await symlink(base, join(root, "outside"), "junction");
    const uploaded = new Map<string, Buffer>();
    const verified: string[] = [];
    const remote: StorageProvider = {
      type: "webdav",
      id: "cloud",
      async listCourses() {
        return uploaded.has("course.json")
          ? [{ rootPath: "demo", slug: "demo" }]
          : [];
      },
      async readFile(_, path) {
        return uploaded.get(path)!;
      },
      async streamFile(_, path) {
        return Readable.from(uploaded.get(path)!);
      },
      async writeFile(folder, path, stream, size) {
        assert.equal(folder, "demo");
        assert.equal(verified.length, uploaded.size);
        assert.ok(!uploaded.has("course.json"));
        const data = await bounded(stream, 100000);
        assert.equal(data.length, size);
        uploaded.set(path, data);
        if (scenario === "changed")
          await writeFile(join(root, "new.txt"), "changed");
        if (scenario === "late change" && path === "course.json")
          await writeFile(join(root, "after.txt"), "new");
      },
      async statFile(_, path) {
        verified.push(path);
        return {
          size:
            uploaded.get(path)!.length +
            ((scenario === "wrong size" && path === "film.mp4") ||
            (scenario === "manifest mismatch" && path === "course.json")
              ? 1
              : 0),
          contentType: "application/octet-stream",
        };
      },
      async deleteCourse() {
        uploaded.clear();
      },
    };
    const db = openDatabase(":memory:");
    const app = await buildApp(
      [
        new LocalProvider("local", [base]),
        remote,
        { ...remote, id: "readonly", writeFile: undefined },
      ],
      db,
    );
    t.after(async () => {
      await app.close();
      await rm(base, { recursive: true, force: true });
    });
    const start = (
      destinationSourceId = "cloud",
      deleteLocalAfterVerify: unknown = scenario !== "copy",
    ) =>
      app.inject({
        method: "POST",
        url: "/api/courses/local/demo/sync-cloud",
        payload: { destinationSourceId, deleteLocalAfterVerify },
      });
    assert.equal((await start("readonly")).statusCode, 403);
    assert.equal((await start("local")).statusCode, 403);
    assert.equal((await start("cloud", "false")).statusCode, 400);
    await app.inject({
      method: "POST",
      url: "/api/notes/local/demo/one",
      payload: { positionSeconds: 4, markdown: "keep this" },
    });
    await app.inject({
      method: "PUT",
      url: "/api/progress/local/demo/one",
      payload: { positionSeconds: 5, durationSeconds: 6, completed: true },
    });
    if (scenario === "sql rollback")
      db.exec(
        "CREATE TRIGGER reject_move BEFORE UPDATE ON notes BEGIN SELECT RAISE(ABORT,'blocked'); END;",
      );
    const result = await start();
    assert.equal(result.statusCode, 202);
    const url = "/api/downloads/" + result.json().jobId;
    if (scenario === "cancel") {
      await app.inject({ method: "POST", url: url + "/pause" });
      await app.inject({ method: "POST", url: url + "/cancel" });
    }
    const events = (await app.inject(url + "/events")).body
      .trim()
      .split("\n\n")
      .map((row) => JSON.parse(row.slice(6)));
    const last = events.at(-1);
    const success = ["copy", "move"].includes(scenario);
    assert.equal(
      last.status,
      success ? "completed" : scenario === "cancel" ? "canceled" : "failed",
      JSON.stringify(last),
    );
    const moved = scenario === "move";
    const owner = moved ? "cloud" : "local";
    assert.equal(
      (await app.inject("/api/notes/" + owner + "/demo/one")).json()[0]
        .markdown,
      "keep this",
    );
    assert.equal(
      (await app.inject("/api/courses/" + owner + "/demo")).json().progress.one
        .positionSeconds,
      5,
    );
    if (moved) {
      assert.deepEqual(await readdir(base), []);
      assert.equal(
        (await app.inject("/api/courses/local/demo")).statusCode,
        404,
      );
    } else
      assert.equal(await readFile(join(root, "film.mp4"), "utf8"), "abcdef");
    if (success) {
      assert.equal(verified.at(-1), "course.json");
      assert.equal(verified.length, Object.keys(all).length);
      for (const [file, data] of Object.entries(all))
        assert.equal(uploaded.get(file)?.toString(), data);
      assert.ok(
        events.some((e) => e.completed === 1 && e.status === "downloading"),
      );
      assert.equal(last.completed, last.total);
      assert.equal(last.sourceId, "cloud");
      assert.equal(
        (await app.inject("/api/search?q=Geometry")).json().length,
        moved ? 1 : 2,
      );
      if (!moved) {
        assert.equal((await start()).statusCode, 409);
        assert.deepEqual(
          (await app.inject("/api/notes/cloud/demo/one")).json(),
          [],
        );
      }
    } else if (scenario === "late change") {
      assert.equal(await readFile(join(root, "after.txt"), "utf8"), "new");
      assert.ok(uploaded.has("course.json"));
    } else if (scenario !== "sql rollback") {
      assert.equal(
        verified.includes("course.json"),
        scenario === "manifest mismatch",
      );
      assert.equal(uploaded.size, 0);
    }
  });
}

test("Google sign-in requires a client ID paired with a secret or a server proxy", async (t) => {
  for (const key of [
    "SLATEDOCK_GOOGLE_CLIENT_ID",
    "SLATEDOCK_GOOGLE_CLIENT_SECRET",
    "SLATEDOCK_GOOGLE_TOKEN_PROXY_URL",
  ]) {
    const previous = process.env[key];
    delete process.env[key];
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  async function check(configured: boolean) {
    const app = await buildApp([]);
    t.after(() => app.close());
    assert.equal(
      (await app.inject("/api/cloud/redirect")).json().defaults.gdrive,
      configured,
    );
    const start = (clientId = "", clientSecret = "") =>
      app.inject({
        method: "POST",
        url: "/api/cloud/oauth",
        payload: { type: "gdrive", clientId, clientSecret },
      });
    const response = await start();
    assert.equal(response.statusCode, configured ? 200 : 400);
    if (configured)
      assert.equal(
        new URL(response.json().url).searchParams.get("client_id"),
        "desktop",
      );
    assert.equal((await start("custom", " ")).statusCode, 400);
    assert.equal((await start("custom", "private")).statusCode, 200);
  }
  await check(false);
  process.env.SLATEDOCK_GOOGLE_CLIENT_SECRET = "private";
  await check(false);
  process.env.SLATEDOCK_GOOGLE_CLIENT_ID = "desktop";
  await check(true);
  delete process.env.SLATEDOCK_GOOGLE_CLIENT_SECRET;
  await check(false);
  process.env.SLATEDOCK_GOOGLE_TOKEN_PROXY_URL = "https://example.com/token";
  await check(true);
});

test("OAuth failures report provider details as plain text and safe server warnings", async (t) => {
  const warnings: string[] = [];
  t.mock.method(console, "warn", (message: string) => warnings.push(message));
  let calls = 0;
  const app = await buildApp(
    [],
    openDatabase(":memory:"),
    async (_url, init) => {
      calls++;
      if (calls === 2)
        return new Response("<html>internal-only</html>", { status: 502 });
      const body = new URLSearchParams(String(init?.body));
      return Response.json(
        {
          error: "invalid_client",
          error_description:
            "Client authentication failed.\r\n" +
            [
              body.get("client_secret"),
              body.get("code"),
              body.get("code_verifier"),
              "token-private",
            ].join(" "),
          access_token: "token-private",
          extra: "internal-only",
        },
        { status: 401 },
      );
    },
  );
  t.after(() => app.close());
  async function fail(type: string, query: Record<string, string>) {
    const auth = await app.inject({
      method: "POST",
      url: "/api/cloud/oauth",
      payload: { type, clientId: "custom", clientSecret: "client-private" },
    });
    const { ticket, url } = auth.json();
    const state = new URL(url).searchParams.get("state")!;
    const callback =
      "/api/cloud/callback?" + new URLSearchParams({ state, ...query });
    const res = await app.inject(callback);
    assert.equal(res.statusCode, 400);
    assert.match(String(res.headers["content-type"]), /^text\/plain/);
    assert.equal(res.body, warnings.at(-1));
    assert.doesNotMatch(res.body, /private|internal-only|[\r\n]/);
    const status = await app.inject({
      method: "POST",
      url: "/api/cloud/status",
      payload: { ticket },
    });
    assert.equal(status.json().status, "failed");
    assert.equal(
      (await app.inject(callback)).body,
      "Invalid or expired authorization.",
    );
    return res.body;
  }
  assert.match(
    await fail("onedrive", {
      error: "access_denied",
      error_description: "AADSTS65004: User declined consent.",
    }),
    /Microsoft.*access_denied: AADSTS65004: User declined consent/,
  );
  assert.equal(calls, 0);
  assert.match(
    await fail("gdrive", { code: "code-private" }),
    /Google.*invalid_client: Client authentication failed\. (\[redacted\] ?){4}$/,
  );
  assert.match(
    await fail("onedrive", { code: "code-private" }),
    /Microsoft.*HTTP 502/,
  );
  assert.equal(warnings.length, 3);
});

test("configured desktop clients use PKCE, scoped access and the OneDrive app folder", async (t) => {
  const proxy = "https://proxy.example/oauth/exchange";
  for (const [key, id] of Object.entries({
    SLATEDOCK_GOOGLE_CLIENT_ID: "google-client",
    SLATEDOCK_GOOGLE_CLIENT_SECRET: "desktop-private",
    SLATEDOCK_GOOGLE_TOKEN_PROXY_URL: proxy,
    SLATEDOCK_ONEDRIVE_CLIENT_ID: "ms-client",
  })) {
    const previous = process.env[key];
    process.env[key] = id;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  const store = fakeStore();
  const grants: string[] = [];
  let challenge = "";
  let appRoot = false,
    listed = false;
  const app = await buildApp(
    [],
    openDatabase(":memory:"),
    async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith("/token") || String(url) === proxy) {
        const params = new URLSearchParams(String(init?.body));
        if (params.get("client_id") === "google-client") {
          assert.equal(String(url), proxy);
          assert.equal(init?.redirect, "error");
          assert.equal(params.get("client_secret"), "desktop-private");
          grants.push(params.get("grant_type")!);
        } else {
          assert.equal(
            params.get("client_secret"),
            params.get("client_id") === "google-override"
              ? "custom-private"
              : null,
          );
          assert.equal(
            new URL(String(url)).hostname,
            params.get("client_id")?.startsWith("ms-")
              ? "login.microsoftonline.com"
              : "oauth2.googleapis.com",
          );
        }
        if (params.has("code"))
          assert.equal(
            createHash("sha256")
              .update(params.get("code_verifier")!)
              .digest("base64url"),
            challenge,
          );
        return Response.json({
          access_token: "access",
          refresh_token: "refresh",
        });
      }
      if (path.endsWith("/special/approot")) {
        appRoot = true;
        return Response.json({ id: "scoped" });
      }
      if (path.endsWith("/items/scoped/children")) {
        listed = true;
        return Response.json({ value: [] });
      }
      if (path.endsWith("/files")) return Response.json({ files: [] });
      throw Error("unexpected endpoint");
    },
    store,
  );
  t.after(() => app.close());
  const redirect = (await app.inject("/api/cloud/redirect")).json();
  assert.deepEqual(redirect.defaults, { gdrive: true, onedrive: true });
  for (const type of ["gdrive", "onedrive"]) {
    const post = (url: string, payload: object) =>
      app.inject({ method: "POST", url, payload });
    const { ticket, url } = (await post("/api/cloud/oauth", { type })).json();
    const params = new URL(url).searchParams;
    assert.ok(!url.includes("desktop-private"));
    assert.equal(
      params.get("client_id"),
      type === "gdrive" ? "google-client" : "ms-client",
    );
    assert.equal(params.get("redirect_uri"), redirect.url);
    assert.equal(
      params.get("scope"),
      type === "gdrive"
        ? "https://www.googleapis.com/auth/drive.file"
        : "offline_access Files.ReadWrite.AppFolder",
    );
    assert.equal(params.get("code_challenge_method"), "S256");
    challenge = params.get("code_challenge")!;
    assert.equal(
      (
        await app.inject(
          "/api/cloud/callback?code=test&state=" + params.get("state"),
        )
      ).statusCode,
      200,
    );
    const added = await post("/api/sources", { ticket, type, name: type });
    assert.equal(added.statusCode, 200);
    assert.ok(
      !(await store.load(added.json().id))!.includes("desktop-private"),
    );
    assert.equal(
      JSON.parse((await store.load(added.json().id))!).writable,
      true,
    );
    assert.equal(
      (await post("/api/cloud/oauth", { type, writable: false })).statusCode,
      400,
    );
    const override = type === "gdrive" ? "google-override" : "ms-override";
    const custom = (
      await post("/api/cloud/oauth", {
        type,
        clientId: override,
        clientSecret: type === "gdrive" ? "custom-private" : undefined,
      })
    ).json();
    assert.equal(new URL(custom.url).searchParams.get("client_id"), override);
    challenge = new URL(custom.url).searchParams.get("code_challenge")!;
    assert.equal(
      (
        await app.inject(
          "/api/cloud/callback?code=test&state=" +
            new URL(custom.url).searchParams.get("state"),
        )
      ).statusCode,
      200,
    );
  }
  assert.deepEqual(grants, ["authorization_code", "refresh_token"]);
  assert.ok(appRoot && listed);
});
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
    clientSecret: "test-private",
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
