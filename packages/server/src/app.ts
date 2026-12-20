import { Readable } from "node:stream";
import Fastify from "fastify";
import { parseSrt, srtToVtt, type StorageProvider } from "@slatedock/shared";
import { loadCourse } from "./local.js";

export function parseRange(header: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header);
  if (!match || !size || (!match[1] && !match[2])) return null;
  const start = match[1]
    ? Number(match[1])
    : Math.max(0, size - Number(match[2]));
  const end =
    match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return start <= end ? { start, end } : null;
}
type Params = { sourceId: string; slug: string };
export async function buildApp(providers: StorageProvider[]) {
  const app = Fastify();
  const library = new Map<
    string,
    {
      provider: StorageProvider;
      root: string;
      manifest: Awaited<ReturnType<typeof loadCourse>>;
    }
  >();
  const key = ({ sourceId, slug }: Params) => JSON.stringify([sourceId, slug]);
  for (const provider of providers) {
    for (const { slug, rootPath } of await provider.listCourses()) {
      const id = key({ sourceId: provider.id, slug });
      if (library.has(id)) throw Error("Duplicate course " + id);
      library.set(id, {
        provider,
        root: rootPath,
        manifest: await loadCourse(provider, rootPath),
      });
    }
  }
  app.get("/api/courses", () =>
    Array.from(library.values(), ({ provider, manifest }) => ({
      sourceId: provider.id,
      course: manifest.course,
      stats: manifest.stats,
    })),
  );
  const base = "/api/courses/:sourceId/:slug";
  app.get<{ Params: Params }>(
    base,
    (req, reply) =>
      library.get(key(req.params))?.manifest ?? reply.code(404).send(),
  );
  app.get<{
    Params: Params & { itemId: string };
    Querystring: { lang?: string; format?: string };
  }>(base + "/subtitles/:itemId", async (req, reply) => {
    const { lang = "en", format = "vtt" } = req.query;
    if (format !== "vtt" && format !== "json") return reply.code(400).send();
    const course = library.get(key(req.params));
    const track = course?.manifest.modules
      .flatMap((m) => m.lessons)
      .flatMap((l) => l.items)
      .find((i) => i.id === req.params.itemId)
      ?.files.subtitles.find((s) => s.language === lang);
    if (!course || !track) return reply.code(404).send();
    const data = await course.provider
      .readFile(course.root, track.path)
      .catch(() => null);
    if (!data) return reply.code(404).send();
    const input = data.toString("utf8");
    return format === "json"
      ? parseSrt(input)
      : reply.type("text/vtt; charset=utf-8").send(srtToVtt(input));
  });
  app.get<{ Params: Params & { "*": string } }>(
    "/media/:sourceId/:slug/*",
    async (req, reply) => {
      const course = library.get(key(req.params));
      if (!course) return reply.code(404).send();
      const { provider, root } = course,
        file = req.params["*"];
      const info = await provider.statFile(root, file).catch(() => null);
      if (!info) return reply.code(404).send();
      const { size, contentType } = info;
      reply
        .header("Accept-Ranges", "bytes")
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Security-Policy", "sandbox");
      const range =
        req.headers.range === undefined
          ? undefined
          : parseRange(req.headers.range, size);
      if (range === null)
        return reply
          .code(416)
          .header("Content-Range", "bytes */" + size)
          .send();
      if (range)
        reply
          .code(206)
          .header("Content-Range", `bytes ${range.start}-${range.end}/${size}`);
      reply
        .type(contentType)
        .header("Content-Length", range ? range.end - range.start + 1 : size);
      if (req.method === "HEAD") return reply.send(Readable.from([]));
      return reply.send(await provider.streamFile(root, file, range));
    },
  );
  return app;
}
