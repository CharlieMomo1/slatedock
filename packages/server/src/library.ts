import { registerDownloads } from "./download/jobs.js";
import { SyncJob } from "./download/sync.js";
import type { FastifyInstance } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import { transaction } from "./db.js";
import { randomUUID } from "node:crypto";
import { relative, sep, isAbsolute } from "node:path";
import { load } from "cheerio";
import {
  parseSrt,
  type CourseManifest,
  type StorageProvider,
} from "@slatedock/shared";
import { LocalProvider, loadCourse } from "./local.js";
import { cloudSettings, type vault } from "./cloud/settings.js";
import { CachedProvider, CloudProvider, type Config } from "./cloud/base.js";

type Course = {
  provider: StorageProvider;
  root: string;
  manifest: CourseManifest;
};
function canDelete(provider: StorageProvider) {
  return (
    !!provider.deleteCourse &&
    (!(provider instanceof CloudProvider) || provider.config.writable)
  );
}
type Params = { sourceId: string; slug: string; itemId: string };
export const key = ({ sourceId, slug }: Omit<Params, "itemId">) =>
  JSON.stringify([sourceId, slug]);
const items = (c: Course) =>
  c.manifest.modules.flatMap((m) => m.lessons.flatMap((l) => l.items));
async function indexCourse({ provider, root, manifest }: Course) {
  const rows: Array<[string, number | null, string, string, string]> = [];
  const read = async (path: string) =>
    (await provider.readFile(root, path).catch(() => null))?.toString("utf8") ??
    "";
  rows.push(["", null, manifest.course.name, "", ""]);
  for (const item of items({ provider, root, manifest })) {
    const $ = load(
      item.files.readingHtml ? await read(item.files.readingHtml) : "",
    );
    $("script,style").remove();
    rows.push([
      item.id,
      null,
      item.name,
      $("body").prop("innerText") ?? "",
      "",
    ]);
    for (const sub of item.files.subtitles) {
      for (const cue of parseSrt(await read(sub.path)))
        rows.push([item.id, cue.start, "", "", cue.text]);
    }
  }
  return rows;
}

export async function registerLibrary(
  app: FastifyInstance,
  providers: StorageProvider[],
  db: DatabaseSync,
  request = fetch,
  store?: typeof vault,
) {
  const cloud = await cloudSettings(app, db, request, store);
  providers = providers.map((p) =>
    p.type === "local" || p instanceof CachedProvider
      ? p
      : new CachedProvider(p, db),
  );
  db.exec(
    "CREATE TABLE IF NOT EXISTS cloud_roots(source TEXT REFERENCES sources(id) ON DELETE CASCADE,slug TEXT,root TEXT,PRIMARY KEY(source,slug))",
  );
  const library = new Map<string, Course>();
  const stored = db
    .prepare("SELECT id,root FROM sources WHERE type='local' AND root<>''")
    .all() as { id: string; root: string }[];
  const sources = new Map(stored.map((s) => [s.id, s.root]));
  async function scan(adding?: string, initial = false) {
    const next = new Map<string, Course>();
    const insert = db.prepare("INSERT INTO search VALUES(?,?,?,?,?,?,?)");
    const active = [
      ...providers,
      ...cloud.connected.values(),
      ...Array.from(sources, ([id, path]) => new LocalProvider(id, [path])),
    ];
    for (const provider of active) {
      if (initial && provider instanceof CachedProvider) {
        const rows = db
          .prepare(
            "SELECT root,manifest FROM cloud_roots JOIN courses ON source=source_id AND cloud_roots.slug=courses.slug WHERE source=?",
          )
          .all(provider.id) as { root: string; manifest: string }[];
        for (const row of rows) {
          const manifest: CourseManifest = JSON.parse(row.manifest);
          next.set(key({ sourceId: provider.id, slug: manifest.course.slug }), {
            provider,
            root: row.root,
            manifest,
          });
        }
        if (rows.length) continue;
      }
      if (adding && adding !== provider.id) {
        for (const [id, c] of library)
          if (c.provider.id === provider.id) next.set(id, c);
        continue;
      }
      const result =
        provider instanceof CachedProvider
          ? provider.listCourses(!initial && !adding)
          : provider.listCourses();
      const discovered = await result.catch((error) => {
        // A disconnected library must not prevent opening Settings to remove it.
        if (
          provider.id === adding ||
          (!sources.has(provider.id) && provider.type === "local")
        )
          throw error;
        app.log.warn({ sourceId: provider.id }, "Folder unavailable");
        return null;
      });
      if (!discovered) {
        for (const [id, c] of library)
          if (c.provider.id === provider.id) next.set(id, c);
        continue;
      }
      if (provider instanceof CachedProvider)
        db.prepare("DELETE FROM cloud_roots WHERE source=?").run(provider.id);
      for (const { slug, rootPath: root } of discovered) {
        const id = key({ sourceId: provider.id, slug });
        if (next.has(id)) throw Error("Duplicate course " + id);
        const manifest = await loadCourse(provider, root);
        const course = { provider, root, manifest };
        const rows = await indexCourse(course);
        transaction(db, () => {
          db.prepare("INSERT OR IGNORE INTO sources VALUES(?,?,?)").run(
            provider.id,
            provider.type,
            sources.get(provider.id) ?? "",
          );
          db.prepare(
            "INSERT INTO courses VALUES(?,?,?) ON CONFLICT(source_id,slug) DO UPDATE SET manifest=excluded.manifest",
          ).run(provider.id, slug, JSON.stringify(manifest));
          if (provider instanceof CachedProvider)
            db.prepare("INSERT INTO cloud_roots VALUES(?,?,?)").run(
              provider.id,
              slug,
              root,
            );
          db.prepare("DELETE FROM search WHERE source_id=? AND slug=?").run(
            provider.id,
            slug,
          );
          for (const row of rows) insert.run(provider.id, slug, ...row);
        });
        next.set(id, course);
      }
    }
    library.clear();
    for (const [id, c] of next) library.set(id, c);
  }
  await scan(undefined, true);
  let busy = false;
  function storage(id: string) {
    return providers.find((p) => p.id === id) ?? cloud.connected.get(id);
  }
  const { downloading, start } = registerDownloads(
    app,
    (id) => {
      if (busy) return undefined;
      const p = storage(id);
      if (p?.type !== "local" && p?.writeFile) return p;
      return p instanceof LocalProvider ? p.directories[0] : sources.get(id);
    },
    scan,
    request,
  );
  app.get("/api/sources", () => [
    ...providers.map((p) => ({
      id: p.id,
      type: p.type,
      managed: true,
      writable: !!p.writeFile,
      root: p instanceof LocalProvider ? p.directories[0] : undefined,
    })),
    ...Array.from(sources, ([id, root]) => ({ id, root, type: "local" })),
    ...cloud.saved.values(),
  ]);
  app.route<{ Body: Config & { ticket?: string }; Params: { id: string } }>({
    method: "POST",
    url: "/api/sources",
    async handler(req, reply) {
      const path = req.body?.root;
      if (req.body?.type && String(req.body.type) !== "local") {
        if (busy || downloading()) return reply.code(409).send();
        const id = randomUUID();
        busy = true;
        try {
          await cloud.add(id, req.body);
          await scan(id);
          return { id };
        } catch {
          await cloud.remove(id).catch(() => {});
          db.prepare("DELETE FROM sources WHERE id=?").run(id);
          return reply.code(400).send();
        } finally {
          busy = false;
        }
      }
      if (
        typeof path !== "string" ||
        !path.trim() ||
        !req.headers["content-type"]?.startsWith("application/json")
      )
        return reply.code(400).send();
      if (busy || downloading()) return reply.code(409).send();
      busy = true;
      const id = randomUUID();
      sources.set(id, path);
      try {
        await scan(id);
        db.prepare("INSERT OR IGNORE INTO sources VALUES(?,'local',?)").run(
          id,
          path,
        );
        return { id };
      } catch {
        sources.delete(id);
        db.prepare("DELETE FROM sources WHERE id=?").run(id);
        return reply.code(400).send();
      } finally {
        busy = false;
      }
    },
  });
  app.delete<{ Params: { id: string } }>(
    "/api/sources/:id",
    async (req, reply) => {
      if (busy || downloading()) return reply.code(409).send();
      const { id } = req.params;
      if (!sources.delete(id) && !(await cloud.remove(id)))
        return reply.code(404).send();
      db.prepare("DELETE FROM sources WHERE id=?").run(id);
      for (const [k, c] of library) if (c.provider.id === id) library.delete(k);
      return reply.code(204).send();
    },
  );
  app.post("/api/library/rescan", async (_, reply) => {
    if (busy || downloading()) return reply.code(409).send();
    busy = true;
    try {
      await scan();
      return { courses: library.size };
    } finally {
      busy = false;
    }
  });
  function progress(c: Course) {
    const saved = db
      .prepare(
        "SELECT item_id,completed,position_seconds AS positionSeconds,duration_seconds AS durationSeconds FROM progress WHERE source_id=? AND slug=? ORDER BY updated_at DESC,rowid DESC",
      )
      .all(c.provider.id, c.manifest.course.slug) as Array<{
      item_id: string;
      completed: number;
      positionSeconds: number;
      durationSeconds: number;
    }>;
    const ids = new Set(items(c).map((i) => i.id));
    return Object.fromEntries(
      saved
        .filter((p) => ids.has(p.item_id))
        .map(({ item_id, completed, ...rest }) => [
          item_id,
          { ...rest, completed: !!completed },
        ]),
    );
  }
  const cards = () =>
    Array.from(library.values(), (c) => {
      const { course, stats } = c.manifest,
        p = progress(c),
        all = items(c);
      const next = all.find((i) => !p[i.id]?.completed);
      return {
        sourceId: c.provider.id,
        sourceType: c.provider.type,
        canDelete: canDelete(c.provider),
        course,
        stats,
        total: all.length,
        completed: Object.values(p).filter((v) => v.completed).length,
        resume:
          Object.keys(p).find((id) => !p[id].completed) ??
          next?.id ??
          all[0]?.id,
      };
    });
  app.get("/api/courses", cards);
  function containsDatabase(root: string) {
    const file = db.prepare("PRAGMA database_list").get()?.file;
    if (typeof file !== "string" || !file) return false;
    const path = relative(root, file);
    return !isAbsolute(path) && !path.startsWith(".." + sep);
  }
  app.post<{
    Params: Pick<Params, "sourceId" | "slug">;
    Body: { destinationSourceId: string; deleteLocalAfterVerify: boolean };
  }>("/api/courses/:sourceId/:slug/sync-cloud", async (req, reply) => {
    if (busy || downloading()) return reply.code(409).send();
    const { sourceId, slug } = req.params;
    const { destinationSourceId, deleteLocalAfterVerify } = req.body ?? {};
    if (
      typeof destinationSourceId !== "string" ||
      typeof deleteLocalAfterVerify !== "boolean" ||
      !slug ||
      slug === "." ||
      slug === ".." ||
      /[\\/\0]/.test(slug)
    )
      return reply.code(400).send();
    const source = library.get(key(req.params));
    if (!source) return reply.code(404).send();
    const { provider, root, manifest } = source;
    const destination = storage(destinationSourceId);
    if (
      !(provider instanceof LocalProvider) ||
      !(destination instanceof CachedProvider) ||
      !destination.writeFile ||
      containsDatabase(root)
    )
      return reply.code(403).send();
    const cloudKey = key({ sourceId: destinationSourceId, slug });
    if (
      library.has(cloudKey) ||
      db
        .prepare("SELECT 1 FROM courses WHERE source_id=? AND slug=?")
        .get(destinationSourceId, slug)
    )
      return reply.code(409).send();
    const job = new SyncJob(slug, destination, deleteLocalAfterVerify);
    async function index() {
      await scan(destinationSourceId);
      const copy = library.get(cloudKey);
      if (copy?.root !== slug || copy.manifest.course.id !== manifest.course.id)
        throw Error("Cloud course missing");
    }
    function migrate() {
      transaction(db, () => {
        for (const table of ["progress", "notes"])
          db.prepare(
            "UPDATE " + table + " SET source_id=? WHERE source_id=? AND slug=?",
          ).run(destinationSourceId, sourceId, slug);
        db.prepare("DELETE FROM courses WHERE source_id=? AND slug=?").run(
          sourceId,
          slug,
        );
      });
      library.delete(key(req.params));
    }
    return reply
      .code(202)
      .send(
        start(job, () => job.run(provider, root, manifest, index, migrate)),
      );
  });
  app.delete<{ Params: Pick<Params, "sourceId" | "slug"> }>(
    "/api/courses/:sourceId/:slug",
    async (req, reply) => {
      const { sourceId, slug } = req.params;
      if (
        [sourceId, slug].some(
          (s) => !s || s === "." || s === ".." || /[\\/\0]/.test(s),
        )
      )
        return reply.code(400).send();
      const course = library.get(key(req.params));
      if (!course) return reply.code(404).send();
      const { provider, root, manifest } = course;
      if (!provider.deleteCourse || !canDelete(provider))
        return reply.code(403).send();
      if (busy || downloading()) return reply.code(409).send();
      busy = true;
      try {
        // Resolve only a discovered root. A cached manifest may refer to an older folder.
        const raw =
          provider instanceof CachedProvider ? provider.source : provider;
        if (raw instanceof LocalProvider && containsDatabase(root))
          return reply.code(409).send();
        if (
          raw instanceof CloudProvider &&
          (await raw.folders()).filter((name) => name === root).length !== 1
        )
          return reply.code(409).send();
        const fresh = await loadCourse(raw, root);
        if (
          fresh.course.id !== manifest.course.id ||
          fresh.course.slug !== slug
        )
          return reply.code(409).send();
        await provider.deleteCourse(root);
        transaction(db, () => {
          // Foreign keys clear progress and notes. The courses trigger removes FTS rows.
          db.prepare("DELETE FROM courses WHERE source_id=? AND slug=?").run(
            sourceId,
            slug,
          );
          db.prepare("DELETE FROM cloud_roots WHERE source=? AND slug=?").run(
            sourceId,
            slug,
          );
          if (provider instanceof CachedProvider)
            db.prepare("DELETE FROM cloud_cache WHERE source=? AND root=?").run(
              sourceId,
              root,
            );
        });
        library.delete(key(req.params));
        return cards();
      } catch {
        return reply.code(500).send({
          message: "Course deletion failed. Check storage access and rescan.",
        });
      } finally {
        busy = false;
      }
    },
  );
  app.get<{ Params: Params }>("/api/courses/:sourceId/:slug", (req, reply) => {
    const c = library.get(key(req.params));
    return c
      ? {
          ...c.manifest,
          sourceType: c.provider.type,
          progress: progress(c),
          canDelete: canDelete(c.provider),
        }
      : reply.code(404).send();
  });
  function target(p: Params) {
    const c = library.get(key(p));
    return c && items(c).some((i) => i.id === p.itemId)
      ? [p.sourceId, p.slug, p.itemId]
      : null;
  }
  const valid = (n: number) => Number.isFinite(n) && n >= 0;
  app.put<{
    Params: Params;
    Body: {
      completed: boolean;
      positionSeconds: number;
      durationSeconds: number;
    };
  }>("/api/progress/:sourceId/:slug/:itemId", (req, reply) => {
    const args = target(req.params);
    if (!args) return reply.code(404).send();
    const b = req.body;
    if (
      typeof b?.completed !== "boolean" ||
      !valid(b.positionSeconds) ||
      !valid(b.durationSeconds)
    )
      return reply.code(400).send();
    db.prepare(
      "INSERT OR REPLACE INTO progress VALUES(?,?,?,?,?,?,strftime('%Y-%m-%d %H:%M:%f','now'))",
    ).run(...args, +b.completed, b.positionSeconds, b.durationSeconds);
    return b;
  });
  const notes = "/api/notes/:sourceId/:slug/:itemId";
  app.route<{
    Params: Params;
    Body: { markdown: string; positionSeconds: number };
    Querystring: { id: string };
  }>({
    method: ["GET", "POST", "DELETE"],
    url: notes,
    handler(req, reply) {
      const args = target(req.params);
      if (!args) return reply.code(404).send();
      if (req.method === "POST") {
        const b = req.body;
        if (
          typeof b?.markdown !== "string" ||
          !b.markdown.trim() ||
          !valid(b.positionSeconds)
        )
          return reply.code(400).send();
        db.prepare(
          "INSERT INTO notes(source_id,slug,item_id,position_seconds,markdown) VALUES(?,?,?,?,?)",
        ).run(...args, b.positionSeconds, b.markdown);
      }
      if (req.method === "DELETE") {
        if (
          !db
            .prepare(
              "DELETE FROM notes WHERE source_id=? AND slug=? AND item_id=? AND id=?",
            )
            .run(...args, req.query.id ?? "").changes
        )
          return reply.code(404).send();
      }
      return db
        .prepare(
          "SELECT id,position_seconds AS positionSeconds,markdown FROM notes WHERE source_id=? AND slug=? AND item_id=? ORDER BY position_seconds,id",
        )
        .all(...args);
    },
  });
  app.get<{ Querystring: { q?: string; course?: string } }>(
    "/api/search",
    (req) => {
      const { q, course } = req.query;
      const words =
        typeof q === "string" && q.slice(0, 256).match(/[\p{L}\p{N}]+/gu);
      if (!words) return [];
      const query = words.map((w) => '"' + w + '"*').join(" AND ");
      const rows = db
        .prepare(
          `SELECT source_id AS sourceId,slug,item_id AS itemId,position_seconds AS seconds,snippet(search,-1,'','','…',18) AS excerpt FROM search WHERE search MATCH ? AND (? IS NULL OR slug=?) ORDER BY rank`,
        )
        .iterate(query, course ?? null, course ?? null) as Iterable<
        Params & { seconds: number; excerpt: string }
      >;
      const results = [];
      for (const r of rows) {
        const c = library.get(key(r));
        if (!c) continue;
        results.push({
          ...r,
          course: c.manifest.course.name,
          title: items(c).find((i) => i.id === r.itemId)?.name,
        });
        if (results.length === 60) break;
      }
      return results;
    },
  );
  return library;
}
