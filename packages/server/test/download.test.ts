import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildApp } from "../src/app.js";
import { LocalProvider } from "../src/local.js";
import { WebDAVProvider } from "../src/cloud/objects.js";
import { openDatabase } from "../src/db.js";
import { auth, Coursera, slugFrom } from "../src/download/coursera.js";
import { Control, transfer } from "../src/download/transfer.js";
import { manifestSchema } from "@slatedock/shared";

const site = "https://www.coursera.org/learn/test";
const cdn = "https://d3c33hcgiwev3.cloudfront.net/";
const secret = "private-test-session";
test("strict Coursera URL and Netscape domain selection", () => {
  assert.equal(slugFrom(site + "/lecture/x"), "test");
  assert.throws(() => slugFrom("https://www.coursera.org.fake/learn/abc"));
  assert.throws(() => auth({ cauth: "x; cookie=y" }));
  assert.equal(
    auth({
      cookiesTxt:
        "evil.org\tTRUE\t/\tTRUE\t0\tCAUTH\tno\n#HttpOnly_.coursera.org\tTRUE\t/\tTRUE\t0\tCAUTH\tok",
    }),
    "CAUTH=ok",
  );
});
test("segmented ranges, 403 refresh, partial retry and atomic size verification", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "segments-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "lecture.mp4");
  const bytes = Buffer.alloc(5 * 1024 * 1024);
  for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
  let refreshed = 0,
    progress = 0;
  const ranges: string[] = [];
  const request: typeof fetch = async (url, init) => {
    assert.equal(new Headers(init?.headers).has("cookie"), false);
    if (init?.method === "HEAD")
      return new Response(null, {
        headers: {
          "content-length": String(bytes.length),
          "accept-ranges": "bytes",
        },
      });
    if (String(url).endsWith("old")) return new Response(null, { status: 403 });
    const range = new Headers(init?.headers).get("range")!;
    ranges.push(range);
    const [, start, end] = /bytes=(\d+)-(\d+)/.exec(range)!;
    const chunk = bytes.subarray(+start, +start === 0 ? 100 : +end + 1);
    return new Response(chunk, {
      status: 206,
      headers: {
        "content-range": "bytes " + start + "-" + end + "/" + bytes.length,
      },
    });
  };
  const total = await transfer(
    {
      url: cdn + "old",
      refresh: async () => {
        refreshed++;
        return cdn + "new";
      },
    },
    file,
    new Control(),
    4,
    (n) => (progress += n),
    request,
  );
  assert.equal(total, bytes.length);
  assert.equal(progress, total);
  assert.equal(refreshed, 1);
  assert.ok(ranges.some((r) => r.startsWith("bytes=100-")));
  assert.equal(ranges.length, 5);
  assert.deepEqual(await readFile(file), bytes);
  assert.deepEqual(await readdir(root), ["lecture.mp4"]);
});
const payload = {
  courseUrl: site,
  cauth: secret,
  destinationSourceId: "local",
  resolution: "540p",
};
const json = (value: unknown) => Response.json(value);
const items = ["lecture", "supplement", "quiz", "lecture", "gradedLti"].map(
  (typeName, i) => ({
    id: "item" + i,
    name: "Item " + i,
    contentSummary: { typeName },
    isLocked: i === 3,
  }),
);
function mock(
  requests: string[],
  expectedCookie = "CAUTH=" + secret,
): typeof fetch {
  return async (url, init) => {
    const target = new URL(String(url));
    requests.push(target.pathname);
    const cookie = new Headers(init?.headers).get("cookie");
    if (
      target.origin !== "https://www.coursera.org" ||
      target.pathname === "/english"
    ) {
      assert.equal(cookie, null);
      const data =
        target.pathname === "/english"
          ? "1\n00:00:01,000 --> 00:00:02,000\nOffline"
          : "sample";
      return new Response(init?.method === "HEAD" ? null : data, {
        headers: { "content-length": String(data.length) },
      });
    }
    assert.equal(cookie, expectedCookie);
    assert.equal(init?.redirect, "manual");
    const path = target.pathname;
    if (path === "/api/onDemandCourses.v1")
      return json({
        elements: [
          { id: "course", name: "Test", slug: target.searchParams.get("slug") },
        ],
      });
    if (path.includes("CourseMaterials"))
      return json({
        elements: [{ id: "materials", moduleIds: ["m"] }],
        linked: {
          "onDemandCourseMaterialModules.v1": [
            { id: "m", lessonIds: ["l", "l2"] },
          ],
          "onDemandCourseMaterialLessons.v1": [
            {
              id: "l2",
              itemIds: [],
              elementIds: ["supplement~item1", "lecture~item3", "custom~item4"],
            },
            {
              id: "l",
              itemIds: ["item0", "item2"],
              elementIds: ["item~item1"],
            },
          ],
          "onDemandCourseMaterialItems.v2": items,
        },
      });
    if (path.includes("References"))
      return json({ elements: [{ name: "Reading" }] });
    if (path.includes("LectureVideos"))
      return json({
        linked: {
          "onDemandVideos.v1": [
            {
              sources: {
                byResolution: {
                  "540p": { mp4VideoUrl: cdn + "540" },
                  "1080p": { mp4VideoUrl: cdn + "1080" },
                },
              },
              subtitles: { en: "/english", es: cdn + "spanish" },
            },
          ],
        },
      });
    if (path.includes("LectureAssets"))
      return json({
        linked: {
          "openCourseAssets.v1": [
            { id: "a", typeName: "asset", definition: { assetId: "file" } },
            { id: "b", typeName: "asset", definition: { assetId: "missing" } },
            {
              id: "c",
              typeName: "url",
              definition: { url: cdn + "direct", name: "Handout.txt" },
            },
          ],
        },
      });
    if (path.includes("assets.v1"))
      return json({
        elements: [
          {
            id: "file",
            url: { url: cdn + "guide" },
            name: "Guide",
            fileExtension: "pdf",
          },
        ],
      });
    if (path.includes("Supplements"))
      return json({
        linked: {
          "openCourseAssets.v1": [
            { typeName: "url", definition: { url: cdn + "other" } },
            {
              typeName: "cml",
              definition: { value: "<text>Algebra <math>x</math></text>" },
            },
          ],
        },
      });
    throw Error("Unexpected route");
  };
}
test("cs-598-fdc crawl uses the seven exact REST URLs and linked lesson order", async () => {
  const urls: string[] = [];
  const serve = mock([]);
  const crawler = new Coursera(
    auth({ cauth: secret }),
    new Control(),
    async (url, init) => {
      urls.push(String(url));
      return serve(url, init);
    },
  );
  const { manifest, files } = await crawler.crawl(
    {
      slug: "cs-598-fdc",
      resolution: 720,
      subtitleLangs: ["en"],
      segments: 4,
      concurrency: 2,
      destinationSourceId: "local",
    },
    () => {},
  );
  assert.deepEqual(urls, [
    "https://www.coursera.org/api/onDemandCourses.v1?q=slug&slug=cs-598-fdc&includes=instructorIds%2CpartnerIds%2C_links&fields=brandingImage%2CcertificatePurchaseEnabledAt%2Cpartners.v1(squareLogo%2CrectangularLogo)%2Cinstructors.v1(fullName)%2CoverridePartnerLogos%2CsessionsEnabledAt%2CdomainTypes%2CpremiumExperienceVariant%2CisRestrictedMembership",
    "https://www.coursera.org/api/onDemandCourseMaterials.v2/?q=slug&slug=cs-598-fdc&includes=modules%2Clessons%2CpassableItemGroups%2CpassableItemGroupChoices%2CpassableLessonElements%2Citems%2Ctracks%2CgradePolicy&fields=moduleIds%2ConDemandCourseMaterialModules.v1(name%2Cslug%2Cdescription%2CtimeCommitment%2ClessonIds%2Coptional%2ClearningObjectives)%2ConDemandCourseMaterialLessons.v1(name%2Cslug%2CtimeCommitment%2CelementIds%2Coptional%2CtrackId)%2ConDemandCourseMaterialPassableItemGroups.v1(requiredPassedCount%2CpassableItemGroupChoiceIds%2CtrackId)%2ConDemandCourseMaterialPassableItemGroupChoices.v1(name%2Cdescription%2CitemIds)%2ConDemandCourseMaterialPassableLessonElements.v1(gradingWeight%2CisRequiredForPassing)%2ConDemandCourseMaterialItems.v2(name%2Cslug%2CtimeCommitment%2CcontentSummary%2CisLocked%2ClockableByItem%2CitemLockedReasonCode%2CtrackId%2ClockedStatus%2CitemLockSummary)%2ConDemandCourseMaterialTracks.v1(passablesCount)&showLockedItems=true",
    "https://www.coursera.org/api/onDemandReferences.v1/?courseId=course&q=courseListed&fields=name%2CshortId%2Cslug%2Ccontent&includes=assets",
    "https://www.coursera.org/api/onDemandLectureVideos.v1/course~item0?includes=video&fields=onDemandVideos.v1(sources%2Csubtitles%2CsubtitlesVtt%2CsubtitlesTxt)",
    "https://www.coursera.org/api/onDemandLectureAssets.v1/course~item0/?includes=openCourseAssets",
    "https://www.coursera.org/api/assets.v1?ids=file,missing&fields=audioSourceUrls%2C+videoSourceUrls%2C+videoThumbnailUrls%2C+fileExtension%2C+tags",
    "https://www.coursera.org/api/onDemandSupplements.v1/course~item1?includes=asset&fields=openCourseAssets.v1(typeName)%2CopenCourseAssets.v1(definition)",
  ]);
  assert.equal(manifest.course.id, "course");
  assert.equal(manifest.course.name, "Test");
  assert.equal(manifest.course.slug, "cs-598-fdc");
  assert.deepEqual(
    files.flatMap((f) => (f.remote ? [f.remote.url] : [])),
    [
      cdn + "1080",
      "https://www.coursera.org/english",
      cdn + "guide",
      cdn + "direct",
    ],
  );
  assert.equal(
    await files[1].remote!.refresh(),
    "https://www.coursera.org/english",
  );
  assert.match(files.at(-1)!.data!, /<p>Algebra/);
  assert.deepEqual(
    manifest.modules[0].lessons[0].items[0].files.attachments.map(
      (a) => a.name,
    ),
    ["Guide.pdf", "Handout.txt"],
  );
  assert.deepEqual(
    manifest.modules[0].lessons.map((l) => l.items.map((i) => i.id)),
    [["item0"], ["item1"]],
  );
  assert.equal(
    manifest.notDownloadedItems.find((i) => i.name === "Item 3")?.reason,
    "LOCKED_FULLY",
  );
});

test("zero files fail through SSE with raw counts and no published archive", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "empty-crawl-"));
  const serve = mock([]);
  const app = await buildApp(
    [new LocalProvider("local", [root])],
    openDatabase(":memory:"),
    async (url, init) => {
      if (!String(url).includes("CourseMaterials")) return serve(url, init);
      assert.equal(new Headers(init?.headers).get("cookie"), "CAUTH=" + secret);
      return json({
        linked: {
          "onDemandCourseMaterialModules.v1": [{ id: "m", lessonIds: ["l"] }],
          "onDemandCourseMaterialLessons.v1": [
            { id: "l", elementIds: ["item~item3", "item~item2"] },
            { id: "unlinked" },
          ],
          "onDemandCourseMaterialItems.v2": [items[3], items[2], items[0]],
        },
      });
    },
  );
  t.after(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true });
  });
  const start = await app.inject({
    method: "POST",
    url: "/api/downloads",
    payload,
  });
  const events = await app.inject(
    "/api/downloads/" + start.json().jobId + "/events",
  );
  assert.match(events.body, /"status":"failed"/);
  assert.doesNotMatch(events.body, /"status":"completed"/);
  assert.match(
    events.body,
    /No downloadable files found.*modules=1, lessons=2, items=3, locked items=1, auth cookie sent=yes/,
  );
  assert.ok(!events.body.includes(secret));
  assert.deepEqual(await readdir(root), []);
  assert.deepEqual((await app.inject("/api/courses")).json(), []);
});

test("empty linked response reports all zero counts and absent CAUTH", async () => {
  const crawler = new Coursera("", new Control(), async (url, init) => {
    assert.equal(new Headers(init?.headers).has("cookie"), false);
    return String(url).includes("onDemandCourses.v1")
      ? json({ elements: [{ id: "demo", slug: "demo", name: "Demo" }] })
      : json({});
  });
  await assert.rejects(
    crawler.crawl(
      {
        slug: "demo",
        resolution: 720,
        subtitleLangs: [],
        segments: 1,
        concurrency: 1,
        destinationSourceId: "local",
      },
      () => {},
    ),
    /modules=0, lessons=0, items=0, locked items=0, auth cookie sent=no/,
  );
});

test("failed crawl reports HTTP status and path through SSE without leaking credentials", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "crawl-error-"));
  const serve = mock([]);
  const app = await buildApp(
    [new LocalProvider("local", [root])],
    openDatabase(":memory:"),
    async (url, init) =>
      String(url).includes("CourseMaterials")
        ? new Response(secret, { status: 403 })
        : serve(url, init),
  );
  t.after(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true });
  });
  const start = await app.inject({
    method: "POST",
    url: "/api/downloads",
    payload,
  });
  const events = await app.inject(
    "/api/downloads/" + start.json().jobId + "/events",
  );
  assert.match(events.body, /"status":"failed"/);
  assert.ok(
    events.body.includes("HTTP 403 at /api/onDemandCourseMaterials.v2/"),
  );
  assert.ok(!events.body.includes(secret));
});

test("file errors omit the signed query string", async () => {
  await assert.rejects(
    transfer(
      { url: cdn + "media/clip.mp4?token=" + secret, refresh: async () => "" },
      "unused",
      new Control(),
      1,
      () => {},
      async () => new Response(null, { status: 404 }),
    ),
    { message: "HTTP 404 at /media/clip.mp4." },
  );
});

test("transfer failure removes staging files and never publishes a course", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "failed-transfer-"));
  const serve = mock([]);
  let attempted = false;
  const app = await buildApp(
    [new LocalProvider("local", [root])],
    openDatabase(":memory:"),
    async (url, init) => {
      if (String(url) === cdn + "540") {
        attempted = true;
        return new Response(null, { status: 404 });
      }
      return serve(url, init);
    },
  );
  t.after(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true });
  });
  const start = await app.inject({
    method: "POST",
    url: "/api/downloads",
    payload,
  });
  const events = await app.inject(
    "/api/downloads/" + start.json().jobId + "/events",
  );
  assert.ok(attempted);
  assert.match(events.body, /"status":"failed"/);
  assert.deepEqual(await readdir(root), []);
  assert.deepEqual((await app.inject("/api/courses")).json(), []);
});
test("failed cloud jobs roll back only a folder they created", async (t) => {
  let conflict = true;
  const changes: string[] = [];
  const cloud = new WebDAVProvider(
    "dav",
    {
      name: "test",
      type: "webdav",
      endpoint: "https://dav.example/library",
      writable: true,
      root: "",
    },
    async (url, init) => {
      if (init?.method === "PROPFIND")
        return new Response('<d:multistatus xmlns:d="DAV:"/>', { status: 207 });
      const path = new URL(String(url)).pathname;
      changes.push(init?.method + " " + path);
      if (init?.method === "MKCOL")
        return new Response(null, { status: conflict ? 405 : 201 });
      if (init?.method === "DELETE") return new Response(null, { status: 204 });
      if (init?.method === "PUT") {
        for await (const _ of init.body as unknown as NodeJS.ReadableStream) {
        }
      }
      return new Response(null, { status: 500 });
    },
  );
  const app = await buildApp([cloud], openDatabase(":memory:"), mock([]));
  t.after(() => app.close());
  async function run() {
    const start = await app.inject({
      method: "POST",
      url: "/api/downloads",
      payload: { ...payload, destinationSourceId: "dav" },
    });
    const events = await app.inject(
      "/api/downloads/" + start.json().jobId + "/events",
    );
    assert.match(events.body, /"status":"failed"/);
  }
  await run();
  assert.deepEqual(changes, ["MKCOL /library/test/"]);
  conflict = false;
  await run();
  assert.ok(changes.some((s) => s.startsWith("PUT ")));
  assert.ok(!changes.some((s) => s.endsWith("course.json")));
  assert.equal(changes.at(-1), "DELETE /library/test/");
});
test("SSE reports each discovered file while crawling, before any transfers finish", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "crawl-sse-"));
  const serve = mock([]);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const app = await buildApp(
    [new LocalProvider("local", [root])],
    openDatabase(":memory:"),
    async (url, init) => {
      await gate;
      return serve(url, init);
    },
  );
  t.after(async () => {
    release();
    await app.close();
    await rm(root, { recursive: true, force: true });
  });
  const origin = await app.listen({ host: "127.0.0.1", port: 0 });
  const start = await app.inject({
    method: "POST",
    url: "/api/downloads",
    payload,
  });
  const stream = await fetch(
    origin + "/api/downloads/" + start.json().jobId + "/events",
    { signal: AbortSignal.timeout(10000) },
  );
  release();
  const events = (await stream.text())
    .trim()
    .split("\n\n")
    .map((line) => JSON.parse(line.slice(6)));
  const crawling = events.filter((e) => e.status === "crawling");
  assert.ok(crawling.every((e) => e.completed === 0));
  assert.deepEqual(
    [...new Set(crawling.map((e) => e.total))],
    [0, 1, 2, 3, 4, 5],
  );
  assert.equal(events.at(-1).completed, 5);
});
test("job SSE, pause and resume, archive, rescan and secret isolation", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "coursera-"));
  const calls: string[] = [];
  const app = await buildApp(
    [new LocalProvider("local", [root])],
    openDatabase(":memory:"),
    mock(calls, "CSRF=private-csrf; CAUTH=" + secret + "; lang=en"),
  );
  t.after(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true });
  });
  const started = await app.inject({
    method: "POST",
    url: "/api/downloads",
    payload: {
      ...payload,
      cauth: undefined,
      cookiesTxt: [
        ".coursera.org\tTRUE\t/\tTRUE\t0\tCSRF\tprivate-csrf",
        "#HttpOnly_.coursera.org\tTRUE\t/\tTRUE\t0\tCAUTH\t" + secret,
        "www.coursera.org\tFALSE\t/\tTRUE\t0\tlang\ten",
        "notcoursera.org\tTRUE\t/\tTRUE\t0\tbad\tbad",
        "coursera.org.fake\tTRUE\t/\tTRUE\t0\tbad\tbad",
      ].join("\r\n"),
    },
  });
  assert.equal(started.statusCode, 202);
  const base = "/api/downloads/" + started.json().jobId;
  const post = (action: string) =>
    app.inject({ method: "POST", url: base + "/" + action });
  assert.equal((await post("pause")).json().status, "paused");
  assert.equal((await post("resume")).json().status, "crawling");
  const events = await app.inject(base + "/events");
  assert.match(events.body, /"status":"completed"/);
  assert.ok(!events.body.includes("private-csrf"));
  assert.ok(!events.body.includes(secret));
  assert.ok(
    calls.includes("/540") &&
      !calls.includes("/1080") &&
      !calls.includes("/spanish"),
  );
  assert.ok(!calls.some((c) => /item[234]/.test(c)));
  const course = join(root, "test");
  const manifest = manifestSchema.parse(
    JSON.parse(await readFile(join(course, "course.json"), "utf8")),
  );
  assert.equal(manifest.stats.videos, 1);
  assert.equal(manifest.stats.attachments, 2);
  assert.equal(manifest.stats.unavailableAttachments, 1);
  assert.equal(manifest.notDownloadedItems.length, 3);
  assert.equal(manifest.course.references.length, 1);
  let bytes = 0,
    files = 0;
  for (const entry of await readdir(course, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile()) continue;
    const data = await readFile(join(entry.parentPath, entry.name));
    assert.ok(!data.includes("private-csrf"));
    assert.ok(!data.includes(secret));
    if (entry.name === "course.json") continue;
    assert.ok(!entry.name.endsWith(".part"));
    bytes += data.length;
    files++;
  }
  assert.equal(manifest.stats.totalBytes, bytes);
  assert.equal(manifest.stats.totalFiles, files);
  assert.equal(
    (await app.inject("/api/search?q=Offline")).json()[0].seconds,
    1,
  );
  assert.equal((await app.inject("/api/search?q=Algebra")).json().length, 1);
});
test("cancel paused job clears the session and leaves no archive", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cancel-"));
  const app = await buildApp(
    [new LocalProvider("local", [root])],
    openDatabase(":memory:"),
    mock([]),
  );
  t.after(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true });
  });
  const started = await app.inject({
    method: "POST",
    url: "/api/downloads",
    payload,
  });
  const base = "/api/downloads/" + started.json().jobId;
  await app.inject({ method: "POST", url: base + "/pause" });
  const canceled = await app.inject({ method: "POST", url: base + "/cancel" });
  assert.equal(canceled.json().status, "canceled");
  assert.deepEqual(await readdir(root), []);
});

test("paused range resumes at first unwritten byte after a transient server error", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "resume-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const control = new Control();
  const size = 5 * 1024 * 1024;
  const seen: string[] = [];
  let attempts = 0;
  const request: typeof fetch = async (_, init) => {
    if (init?.method === "HEAD")
      return new Response(null, {
        headers: { "content-length": String(size), "accept-ranges": "bytes" },
      });
    if (++attempts === 1) return new Response(null, { status: 503 });
    const range = new Headers(init?.headers).get("range")!;
    seen.push(range);
    const start = Number(range.slice(6).split("-")[0]);
    return new Response(Buffer.alloc(start ? size - start : 200, 55), {
      status: 206,
      headers: {
        "content-range": "bytes " + start + "-" + (size - 1) + "/" + size,
      },
    });
  };
  const file = join(root, "file");
  await transfer(
    { url: cdn + "clip", refresh: async () => "" },
    file,
    control,
    1,
    (n) => {
      if (n === 200) {
        control.pause();
        setTimeout(() => control.resume(), 25);
      }
    },
    request,
  );
  assert.deepEqual(seen, ["bytes=0-" + (size - 1), "bytes=200-" + (size - 1)]);
  assert.equal((await readFile(file)).length, size);
});

test("refuses malformed range responses before publishing a file", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "refuse-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const request: typeof fetch = async (_, init) =>
    init?.method === "HEAD"
      ? new Response(null, {
          headers: { "content-length": "6000000", "accept-ranges": "bytes" },
        })
      : new Response("wrong", {
          status: 206,
          headers: { "content-range": "bytes 0-4/5" },
        });
  await assert.rejects(
    transfer(
      { url: cdn + "clip", refresh: async () => "" },
      join(root, "test"),
      new Control(),
      2,
      () => {},
      request,
    ),
    /Invalid media response/,
  );
  assert.deepEqual(await readdir(root), ["test.part"]);
});

test("Direct-to-Cloud publishes manifest last and indexes the verified files", async (t) => {
  const objects = new Map<string, Buffer>();
  const verified = new Set<string>();
  const cloud: import("@slatedock/shared").StorageProvider = {
    id: "remote",
    type: "s3",
    async listCourses() {
      return objects.has("course.json")
        ? [{ rootPath: "test", slug: "test" }]
        : [];
    },
    async readFile(_, path) {
      return objects.get(path)!;
    },
    async statFile(_, path) {
      verified.add(path);
      return {
        size: objects.get(path)!.length,
        contentType: "application/octet-stream",
      };
    },
    async streamFile() {
      throw Error("No playback expected");
    },
    async writeFile(root, path, stream, size) {
      assert.equal(root, "test");
      assert.equal(verified.size, objects.size);
      const chunks = [];
      for await (const chunk of stream) chunks.push(Buffer.from(chunk));
      const data = Buffer.concat(chunks);
      assert.equal(data.length, size);
      objects.set(path, data);
    },
  };
  const app = await buildApp([cloud], openDatabase(":memory:"), mock([]));
  t.after(() => app.close());
  const start = await app.inject({
    method: "POST",
    url: "/api/downloads",
    payload: { ...payload, destinationSourceId: "remote" },
  });
  assert.equal(start.statusCode, 202);
  const job = await app.inject(
    "/api/downloads/" + start.json().jobId + "/events",
  );
  assert.match(job.body, /"status":"completed"/);
  assert.equal([...objects.keys()].at(-1), "course.json");
  assert.equal(verified.size, objects.size);
  const archive = manifestSchema.parse(
    JSON.parse(objects.get("course.json")!.toString()),
  );
  assert.equal(archive.stats.totalFiles, objects.size - 1);
  assert.equal(
    (await app.inject("/api/search?q=Offline")).json()[0].sourceId,
    "remote",
  );
});

test("oversized transfers forward bounded ranges to cloud without creating local parts", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "large-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const size = 400_000_001;
  let written = 0;
  const request: typeof fetch = async (_, init) => {
    if (init?.method === "HEAD")
      return new Response(null, {
        headers: { "content-length": String(size), "accept-ranges": "bytes" },
      });
    const [, start, end] = /bytes=(\d+)-(\d+)/.exec(
      new Headers(init?.headers).get("range")!,
    )!;
    assert.ok(+end - +start < 8 * 1024 * 1024);
    return new Response(Buffer.alloc(+end - +start + 1), {
      status: 206,
      headers: { "content-range": "bytes " + start + "-" + end + "/" + size },
    });
  };
  const result = await transfer(
    { url: cdn + "large", refresh: async () => "" },
    join(dir, "large.mp4"),
    new Control(),
    4,
    () => {},
    request,
    async (stream, length) => {
      assert.equal(length, size);
      for await (const chunk of stream) written += chunk.length;
    },
  );
  assert.equal(result, size);
  assert.equal(written, size);
  assert.deepEqual(await readdir(dir), []);
});
