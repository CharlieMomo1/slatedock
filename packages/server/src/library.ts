import { registerDownloads } from "./download/jobs.js";
import type { FastifyInstance } from "fastify";
import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { load } from "cheerio";
import {
  parseSrt,
  type CourseManifest,
  type StorageProvider,
} from "@slatedock/shared";
import { LocalProvider, loadCourse } from "./local.js";

type Course = {
  provider: StorageProvider;
  root: string;
  manifest: CourseManifest;
};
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
  db: Database.Database,
  request = fetch,
) {
  const library = new Map<string, Course>();
  const stored = db
    .prepare("SELECT id,root FROM sources WHERE type='local' AND root<>''")
    .all() as { id: string; root: string }[];
  const sources = new Map(stored.map((s) => [s.id, s.root]));
  async function scan(adding?: string) {
    const next = new Map<string, Course>();
    const insert = db.prepare("INSERT INTO search VALUES(?,?,?,?,?,?,?)");
    const active = [
      ...providers,
      ...Array.from(sources, ([id, path]) => new LocalProvider(id, [path])),
    ];
    for (const provider of active) {
      const discovered = await provider.listCourses().catch((error) => {
        // A disconnected library must not prevent opening Settings to remove it.
        if (provider.id === adding || !sources.has(provider.id)) throw error;
        app.log.warn({ sourceId: provider.id }, "Folder unavailable");
        return [];
      });
      for (const { slug, rootPath: root } of discovered) {
        const id = key({ sourceId: provider.id, slug });
        if (next.has(id)) throw Error("Duplicate course " + id);
        const manifest = await loadCourse(provider, root);
        const course = { provider, root, manifest };
        const rows = await indexCourse(course);
        db.transaction(() => {
          db.prepare("INSERT OR IGNORE INTO sources VALUES(?,?,?)").run(
            provider.id,
            provider.type,
            sources.get(provider.id) ?? "",
          );
          db.prepare(
            "INSERT INTO courses VALUES(?,?,?) ON CONFLICT(source_id,slug) DO UPDATE SET manifest=excluded.manifest",
          ).run(provider.id, slug, JSON.stringify(manifest));
          db.prepare("DELETE FROM search WHERE source_id=? AND slug=?").run(
            provider.id,
            slug,
          );
          for (const row of rows) insert.run(provider.id, slug, ...row);
        })();
        next.set(id, course);
      }
    }
    library.clear();
    for (const [id, c] of next) library.set(id, c);
  }
  await scan();
  let busy = false;
  const downloading = registerDownloads(
    app,
    (id) => {
      if (busy) return undefined;
      const p = providers.find((p) => p.id === id);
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
      root: p instanceof LocalProvider ? p.directories[0] : undefined,
    })),
    ...Array.from(sources, ([id, root]) => ({ id, root, type: "local" })),
  ]);
  app.route<{ Body: { root?: string }; Params: { id: string } }>({
    method: "POST",
    url: "/api/sources",
    async handler(req, reply) {
      const path = req.body?.root;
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
  app.delete<{ Params: { id: string } }>("/api/sources/:id", (req, reply) => {
    if (busy || downloading()) return reply.code(409).send();
    const { id } = req.params;
    if (!sources.delete(id)) return reply.code(404).send();
    db.prepare("DELETE FROM sources WHERE id=?").run(id);
    for (const [k, c] of library) if (c.provider.id === id) library.delete(k);
    return reply.code(204).send();
  });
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
  app.get("/api/courses", () =>
    Array.from(library.values(), (c) => {
      const { course, stats } = c.manifest,
        p = progress(c),
        all = items(c);
      const next = all.find((i) => !p[i.id]?.completed);
      return {
        sourceId: c.provider.id,
        course,
        stats,
        total: all.length,
        completed: Object.values(p).filter((v) => v.completed).length,
        resume:
          Object.keys(p).find((id) => !p[id].completed) ??
          next?.id ??
          all[0]?.id,
      };
    }),
  );
  app.get<{ Params: Params }>("/api/courses/:sourceId/:slug", (req, reply) => {
    const c = library.get(key(req.params));
    return c
      ? { ...c.manifest, progress: progress(c) }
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
