import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { createReadStream } from "node:fs";
import type { StorageProvider } from "@slatedock/shared";
import { CachedProvider, CloudProvider } from "../cloud/base.js";
import { createRequire } from "node:module";
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import type { FastifyInstance } from "fastify";
import { manifestSchema, type DownloadStatus } from "@slatedock/shared";
import { Coursera, auth, slugFrom, type Options } from "./coursera.js";
import { Control, DownloadError, parallel, transfer } from "./transfer.js";

function options(input: Record<string, any>): Options {
  const {
    destinationSourceId,
    segments = 4,
    concurrency = 2,
    subtitleLangs = ["en"],
  } = input;
  const resolution = Number(String(input.resolution ?? 720).replace(/p$/, ""));
  if (
    typeof destinationSourceId !== "string" ||
    ![540, 720].includes(resolution) ||
    ![1, 2, 3, 4, 5, 6].includes(segments) ||
    ![1, 2, 3].includes(concurrency) ||
    !Array.isArray(subtitleLangs) ||
    subtitleLangs.length > 30 ||
    subtitleLangs.some(
      (l) => typeof l !== "string" || !/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i.test(l),
    )
  )
    throw Error();
  return {
    slug: slugFrom(input.courseUrl),
    destinationSourceId,
    resolution,
    segments,
    concurrency,
    subtitleLangs: [...new Set<string>(subtitleLangs)],
  };
}
async function missing(path: string) {
  try {
    await lstat(path);
    return false;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return true;
    throw e;
  }
}
async function math(root: string) {
  const dist = dirname(createRequire(import.meta.url).resolve("katex"));
  const paths = [
    "katex.min.css",
    "katex.min.js",
    "contrib/auto-render.min.js",
    ...(await readdir(join(dist, "fonts"))).map((f) => "fonts/" + f),
  ];
  let bytes = 0;
  for (const p of paths) {
    const file = join(root, "resource/katex", p);
    await cp(join(dist, p), file);
    bytes += (await stat(file)).size;
  }
  return { paths: paths.map((p) => "resource/katex/" + p), bytes };
}
export async function uploadVerified(
  provider: StorageProvider,
  slug: string,
  path: string,
  stream: NodeJS.ReadableStream,
  size: number,
) {
  if (!provider.writeFile) throw new DownloadError("Destination is read-only.");
  await provider.writeFile(slug, path, stream, size);
  if ((await provider.statFile(slug, path)).size !== size)
    throw new DownloadError("Cloud upload size mismatch.");
}
export async function uploadTemp(
  provider: StorageProvider,
  slug: string,
  path: string,
  file: string,
) {
  const size = (await stat(file)).size;
  const stream = createReadStream(file);
  try {
    await uploadVerified(provider, slug, path, stream, size);
  } finally {
    stream.destroy();
  }
  await rm(file);
}
export class TransferJob {
  readonly control = new Control();
  readonly state: DownloadStatus;
  readonly subscribers = new Set<() => void>();
  protected started = 0;
  private elapsed = 0;
  protected bytes = 0;
  protected phase: DownloadStatus["status"] = "crawling";
  finished?: Promise<void>;
  constructor(slug: string, sourceId: string) {
    this.state = {
      jobId: randomUUID(),
      slug,
      sourceId,
      status: "crawling",
      current: "Loading curriculum",
      total: 0,
      completed: 0,
      mbps: 0,
      eta: null,
      skipped: [],
    };
  }
  get active() {
    return ["crawling", "downloading", "paused"].includes(this.state.status);
  }
  snapshot() {
    const s = this.state;
    const seconds =
      (this.elapsed + (this.started ? Date.now() - this.started : 0)) / 1000;
    s.mbps =
      s.status === "downloading" && seconds > 0
        ? this.bytes / 1e6 / seconds
        : 0;
    s.eta =
      s.status === "downloading" && s.completed
        ? Math.ceil((seconds * (s.total - s.completed)) / s.completed)
        : null;
    return s;
  }
  action(command: string) {
    if (!this.active) return false;
    if (command === "cancel") {
      this.control.cancel();
      this.state.status = "canceled";
      return true;
    }
    if (command === "pause" && !this.control.paused) {
      this.control.pause();
      this.state.status = "paused";
      if (this.started) this.elapsed += Date.now() - this.started;
      this.started = 0;
      return true;
    }
    if (command === "resume" && this.control.paused) {
      this.control.resume();
      this.state.status = this.phase;
      if (this.phase === "downloading") this.started = Date.now();
      return true;
    }
    return false;
  }
  protected notify() {
    for (const send of this.subscribers) send();
  }
}
export class Job extends TransferJob {
  readonly client: Coursera;
  constructor(
    readonly options: Options,
    cookie: string,
    private request: typeof fetch,
  ) {
    super(options.slug, options.destinationSourceId);
    this.client = new Coursera(cookie, this.control, request);
    this.control.cancellation.addEventListener(
      "abort",
      () => this.client.clear(),
      { once: true },
    );
  }
  async run(
    destination: string | StorageProvider,
    rescan: (id: string) => Promise<void>,
  ) {
    let stage: string | undefined;
    let rollback: (() => Promise<void>) | undefined;
    const s = this.state;
    try {
      const cloud = typeof destination === "string" ? undefined : destination;
      const raw = cloud instanceof CachedProvider ? cloud.source : cloud;
      const base = await realpath(
        typeof destination === "string" ? destination : tmpdir(),
      );
      const target = join(base, s.slug);
      if (cloud) {
        if (
          (raw instanceof CloudProvider &&
            (await raw.folders()).includes(s.slug)) ||
          (await cloud.listCourses()).some(
            (c) => c.slug === s.slug || c.rootPath === s.slug,
          )
        )
          throw new DownloadError("Course already exists in cloud storage.");
      } else if (
        !(await missing(join(base, "course.json"))) ||
        !(await missing(target))
      )
        throw new DownloadError(
          "Choose a library folder without an existing copy of this course.",
        );
      const { manifest, files } = await this.client.crawl(
        this.options,
        (name, totalFiles) => {
          s.current = name;
          if (s.total === totalFiles) return;
          s.total = totalFiles;
          this.notify();
        },
      );
      await this.control.ready();
      stage = await mkdtemp(join(base, ".slatedock-"));
      const root = stage;
      if (raw instanceof CloudProvider)
        rollback = await raw.beginCourse(s.slug);
      await this.control.ready();
      this.phase = s.status = "downloading";
      this.started = Date.now();
      s.total = files.length;
      s.skipped = manifest.notDownloadedItems.map(
        (i) => i.name + " — " + i.reason,
      );
      for (const module of manifest.modules)
        for (const lesson of module.lessons)
          for (const item of lesson.items)
            for (const attachment of item.unavailableAttachments ?? [])
              s.skipped.push(attachment.name + " — unavailable");
      const stats = manifest.stats;
      if (stats.readings) {
        const resources = await math(root);
        manifest.sharedFiles.readingResources = resources.paths;
        stats.totalFiles += resources.paths.length;
        stats.totalBytes += resources.bytes;
        if (cloud)
          for (const path of resources.paths) {
            await this.control.ready();
            s.current = "Uploading " + path;
            await uploadTemp(cloud, s.slug, path, join(root, path));
          }
      }
      const resourceCount = stats.totalFiles;
      const running = new Set<string>();
      await parallel(
        files,
        cloud ? 1 : this.options.concurrency,
        async (task) => {
          await this.control.ready();
          const file = join(root, task.path);
          running.add(task.path);
          s.current = [...running].join(" · ");
          try {
            let size: number;
            let streamed = false;
            if (task.remote)
              size = await transfer(
                task.remote,
                file,
                this.control,
                this.options.segments,
                (n) => (this.bytes += n),
                this.request,
                cloud
                  ? async (stream, length) => {
                      await uploadVerified(
                        cloud,
                        s.slug,
                        task.path,
                        stream,
                        length,
                      );
                      streamed = true;
                    }
                  : undefined,
              );
            else {
              await mkdir(dirname(file), { recursive: true });
              await writeFile(file, task.data!);
              size = Buffer.byteLength(task.data!);
            }
            if (cloud && !streamed) {
              await this.control.ready();
              s.current = "Uploading " + task.path;
              await uploadTemp(cloud, s.slug, task.path, file);
            }
            stats.totalBytes += size;
            stats.totalFiles++;
          } catch (e) {
            if (cloud || !task.unavailable || this.control.canceled) throw e;
            await rm(file + ".part", { force: true });
            task.unavailable();
            s.skipped.push(task.path + " — unavailable");
          } finally {
            running.delete(task.path);
            s.current = [...running].join(" · ");
          }
          s.completed++;
        },
      );
      await this.control.ready();
      this.client.clear();
      if (stats.totalFiles === resourceCount)
        throw new DownloadError(
          "No course files were saved. Check availability and session access.",
        );
      s.status = "saving";
      s.current = "Saving course and updating search";
      manifest.course.downloadedAt = new Date().toISOString();
      await writeFile(
        join(root, "course.json"),
        JSON.stringify(manifestSchema.parse(manifest), null, 2),
      );
      if (cloud) {
        await uploadTemp(
          cloud,
          s.slug,
          "course.json",
          join(root, "course.json"),
        );
        rollback = undefined;
      } else {
        if (!(await missing(target)))
          throw new DownloadError("Destination already exists.");
        await rename(root, target);
        stage = undefined;
      }
      try {
        await rescan(s.sourceId);
      } catch {
        s.message = "Saved. Rescan the library to refresh search.";
      }
      s.slug = manifest.course.slug;
      s.status = "completed";
    } catch (e) {
      if (!this.control.canceled) {
        s.status = "saving";
        s.message =
          e instanceof DownloadError
            ? e.message
            : "Download failed. Check your connection, session and folder permissions.";
      }
    } finally {
      this.client.clear();
      s.current = "";
      if (rollback)
        await rollback().catch(() => {
          s.message =
            (s.message ?? "") +
            " Cloud cleanup failed. Check the destination folder.";
        });
      if (stage)
        await rm(stage, { recursive: true, force: true, maxRetries: 3 }).catch(
          () => {
            s.message =
              (s.message ?? "") + " Temporary files could not be removed.";
          },
        );
      if (s.status === "saving") s.status = "failed";
    }
  }
}
export function registerDownloads(
  app: FastifyInstance,
  destination: (id: string) => string | StorageProvider | undefined,
  rescan: (id: string) => Promise<void>,
  request = fetch,
) {
  let job: TransferJob | undefined;
  function start(next: TransferJob, run: () => Promise<void>) {
    job = next;
    next.finished = run().finally(() => {
      next.finished = undefined;
    });
    return { jobId: next.state.jobId };
  }
  app.addHook("preClose", async () => {
    job?.action("cancel");
    await job?.finished;
  });
  app.get("/api/downloads", () => (job ? [job.snapshot()] : []));
  app.post<{ Body: Record<string, any> }>("/api/downloads", (req, reply) => {
    const body = req.body;
    try {
      if (job?.finished) return reply.code(409).send();
      const config = options(body);
      const path = destination(config.destinationSourceId);
      if (!path) throw Error();
      const next = new Job(config, auth(body), request);
      return reply.code(202).send(start(next, () => next.run(path, rescan)));
    } catch {
      return reply.code(400).send({
        message: "Check course URL, session, destination and options.",
      });
    } finally {
      if (body && typeof body === "object") {
        delete body.cauth;
        delete body.cookiesTxt;
      }
    }
  });
  type Params = { jobId: string; action: string };
  app.post<{ Params: Params }>(
    "/api/downloads/:jobId/:action",
    (req, reply) => {
      if (!job || req.params.jobId !== job.state.jobId)
        return reply.code(404).send();
      return job.action(req.params.action)
        ? job.snapshot()
        : reply.code(409).send();
    },
  );
  for (const route of [
    "/api/downloads/:jobId/events",
    "/api/jobs/:jobId/events",
  ]) {
    app.get<{ Params: Params }>(route, async (req, reply) => {
      const current = job;
      if (!current || req.params.jobId !== current.state.jobId)
        return reply.code(404).send();
      reply.hijack();
      const stream = reply.raw;
      stream.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-store",
        "X-Accel-Buffering": "no",
      });
      const send = () => {
        if (!stream.destroyed && !stream.writableNeedDrain)
          stream.write("data: " + JSON.stringify(current.snapshot()) + "\n\n");
      };
      current.subscribers.add(send);
      try {
        while (!stream.destroyed) {
          send();
          if (!current.active && current.state.status !== "saving") break;
          await wait(350);
        }
      } finally {
        current.subscribers.delete(send);
        stream.end();
      }
    });
  }
  return { downloading: () => !!job?.finished, start };
}
