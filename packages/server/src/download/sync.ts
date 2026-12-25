import {
  lstat,
  readdir,
  realpath,
  rename,
  rm,
  rmdir,
  mkdtemp,
} from "node:fs/promises";
import { join, dirname } from "node:path";
import { Readable } from "node:stream";
import { isDeepStrictEqual } from "node:util";
import type { CourseManifest } from "@slatedock/shared";
import { CachedProvider, CloudProvider, pathOf } from "../cloud/base.js";
import { LocalProvider, loadCourse } from "../local.js";
import { TransferJob, uploadVerified } from "./jobs.js";
import { DownloadError } from "./transfer.js";

// Snapshot the entire folder, including resources absent from the manifest.
async function inventory(root: string, slug: string) {
  const files = new Map<
    string,
    { size: number; ino: bigint; mtime: bigint; ctime: bigint }
  >();
  async function visit(dir: string, prefix: string) {
    if ((await realpath(dir)) !== dir)
      throw new DownloadError("Cannot sync linked directories.");
    for (const name of await readdir(dir)) {
      const file = prefix + name;
      pathOf(slug, file);
      const path = join(dir, name);
      const stat = await lstat(path, { bigint: true });
      if (stat.isDirectory()) await visit(path, file + "/");
      else if (stat.isFile())
        files.set(file, {
          size: Number(stat.size),
          ino: stat.ino,
          mtime: stat.mtimeNs,
          ctime: stat.ctimeNs,
        });
      else
        throw new DownloadError(
          "Remove symbolic links or special files before syncing.",
        );
    }
  }
  await visit(root, "");
  if (!files.has("course.json"))
    throw new DownloadError("Missing course.json.");
  return files;
}

export class SyncJob extends TransferJob {
  constructor(
    slug: string,
    private destination: CachedProvider,
    move: boolean,
  ) {
    super(slug, destination.id);
    this.state.operation = move ? "move" : "sync";
    this.state.current = "Checking course files";
  }
  private async *meter(stream: Readable) {
    for await (const chunk of stream) {
      await this.control.ready();
      this.bytes += chunk.length;
      yield chunk;
    }
  }
  async run(
    local: LocalProvider,
    root: string,
    manifest: CourseManifest,
    index: () => Promise<void>,
    migrate: () => void,
  ) {
    const s = this.state;
    const target = this.destination;
    const raw = target.source;
    let rollback: (() => Promise<void>) | undefined;
    let published = false;
    try {
      await local.checkRoot(root);
      const files = await inventory(root, s.slug);
      if (!isDeepStrictEqual(await loadCourse(local, root), manifest))
        throw new DownloadError("Course changed. Rescan before syncing.");
      if (
        (await raw.listCourses()).some(
          (c) => c.slug === s.slug || c.rootPath === s.slug,
        )
      )
        throw new DownloadError(
          "This course already exists in the destination.",
        );
      await this.control.ready();
      if (raw instanceof CloudProvider)
        rollback = await raw.beginCourse(s.slug);
      else if (target.deleteCourse)
        rollback = () => target.deleteCourse!(s.slug);
      await this.control.ready();
      this.started = Date.now();
      s.total = files.size;
      this.phase = s.status = "downloading";
      const unchanged = async () => {
        await local.checkRoot(root);
        if (!isDeepStrictEqual(files, await inventory(root, s.slug)))
          throw new DownloadError(
            "Local files changed during sync. Local copy kept.",
          );
      };
      for (const file of [...files.keys()]
        .filter((f) => f !== "course.json")
        .concat("course.json")) {
        await this.control.ready();
        if (file === "course.json") await unchanged();
        s.current = "Uploading " + file;
        this.notify();
        const input = await local.streamFile(root, file);
        const stream = Readable.from(this.meter(input), { objectMode: false });
        try {
          await uploadVerified(
            target,
            s.slug,
            file,
            stream,
            files.get(file)!.size,
          );
        } finally {
          stream.destroy();
          input.destroy();
        }
        s.completed++;
        this.notify();
      }
      await this.control.ready();
      s.status = "saving";
      s.current = "Checking the cloud course and updating search";
      this.notify();
      if (!isDeepStrictEqual(await loadCourse(raw, s.slug), manifest))
        throw new DownloadError("Cloud manifest verification failed.");
      published = true;
      await index();
      if (s.operation === "move") {
        await unchanged();
        // Detach atomically before changing SQLite. Restore the directory on rollback.
        const staging = await mkdtemp(join(dirname(root), ".slatedock-move-"));
        const detached = join(staging, "course");
        try {
          await rename(root, detached);
          try {
            if (!isDeepStrictEqual(files, await inventory(detached, s.slug)))
              throw new DownloadError("Local files changed. Local copy kept.");
            migrate();
          } catch (error) {
            try {
              await rename(detached, root);
            } catch {
              throw new DownloadError(
                "Move interrupted. Local files retained at " + detached,
              );
            }
            throw error;
          }
        } catch (error) {
          await rmdir(staging).catch(() => {});
          throw error;
        }
        await rm(staging, { recursive: true, maxRetries: 3 }).catch(() => {
          s.message =
            "Moved to cloud. Could not remove temporary folder " + staging;
        });
      }
      s.status = "completed";
    } catch (error) {
      if (!this.control.canceled) {
        s.status = "saving";
        s.message =
          error instanceof DownloadError
            ? error.message
            : published
              ? "Upload verified. Could not finish indexing or moving the course. Check both libraries."
              : "Sync failed. Check cloud access and local files. Local copy kept.";
      }
      if (!published && rollback)
        await rollback().catch(() => {
          s.message =
            (s.message ?? "") + " Could not clean up the incomplete upload.";
        });
      if (!this.control.canceled) s.status = "failed";
    } finally {
      s.current = "";
      this.notify();
    }
  }
}
