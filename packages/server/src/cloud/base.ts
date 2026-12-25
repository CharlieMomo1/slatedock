import { Readable } from "node:stream";
import type { DatabaseSync } from "node:sqlite";
import { transaction } from "../db.js";
import mime from "mime-types";
import { manifestSchema, type StorageProvider } from "@slatedock/shared";

export type Range = { start: number; end: number };
export type Config = {
  type: "gdrive" | "onedrive" | "s3" | "webdav";
  name: string;
  writable: boolean;
  root: string;
  endpoint?: string;
  region?: string;
  bucket?: string;
  accessKey?: string;
  secretKey?: string;
  username?: string;
  password?: string;
  clientId?: string;
  defaultGoogleClient?: boolean;
  appFolder?: boolean;
  clientSecret?: string;
  refreshToken?: string;
};
export function parts(path: string) {
  const segments = path.split("/");
  if (
    segments.some(
      (p) => !p || p === "." || p === ".." || /[\\\x00-\x1f]/.test(p),
    )
  )
    throw Error("Invalid cloud path");
  return segments;
}
export function pathOf(root: string, file: string) {
  if (parts(root).length !== 1) throw Error("Invalid course");
  return [root, ...parts(file)].join("/");
}
export const mimeFor = (path: string) =>
  mime.lookup(path) || "application/octet-stream";
export const headersFor = (r?: Range): Record<string, string> =>
  r ? { Range: "bytes=" + r.start + "-" + r.end } : {};
export function validateRange(
  status: number,
  header: string | null | undefined,
  range?: Range,
) {
  if (range) {
    const prefix = "bytes " + range.start + "-" + range.end + "/";
    if (
      status !== 206 ||
      !header?.startsWith(prefix) ||
      !(Number(header.slice(prefix.length)) > range.end)
    )
      throw Error("Invalid upstream range");
  } else if (status !== 200) throw Error("Invalid upstream response");
}
export async function responseStream(response: Response, range?: Range) {
  try {
    validateRange(
      response.status,
      response.headers.get("content-range"),
      range,
    );
  } catch (e) {
    await response.body?.cancel();
    throw e;
  }
  if (!response.body) throw Error("Empty response");
  return Readable.fromWeb(
    response.body as import("node:stream/web").ReadableStream<Uint8Array>,
  );
}
export async function checked(
  request: typeof fetch,
  url: string,
  init: RequestInit = {},
) {
  const res = await request(url, { redirect: "error", ...init });
  if (!res.ok) {
    await res.body?.cancel();
    throw Error("Cloud request failed: " + res.status);
  }
  return res;
}
export async function bounded(stream: NodeJS.ReadableStream, limit: number) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const bytes = Buffer.from(chunk);
    if ((size += bytes.length) > limit) throw Error("Metadata too large");
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}
export abstract class CloudProvider implements StorageProvider {
  constructor(
    readonly id: string,
    readonly config: Config,
    protected request = fetch,
  ) {}
  get type() {
    return this.config.type;
  }
  abstract folders(): Promise<string[]>;
  // Only roll back a folder reserved by this job. Never adopt an existing directory.
  async beginCourse(root: string) {
    pathOf(root, "course.json");
    if (!this.config.writable) throw Error("Read only");
    return this.reserve(root);
  }
  protected abstract reserve(root: string): Promise<() => Promise<void>>;
  protected abstract removeFolder(root: string): Promise<void>;
  async deleteCourse(root: string) {
    pathOf(root, "course.json");
    if (!this.config.writable) throw Error("Read only");
    await this.removeFolder(root);
  }
  abstract size(path: string): Promise<number>;
  abstract download(path: string, range?: Range): Promise<Readable>;
  abstract upload(
    path: string,
    stream: NodeJS.ReadableStream,
    size: number,
  ): Promise<void>;
  async listCourses(reader: StorageProvider = this, refresh?: () => void) {
    const courses = [];
    const folders = await this.folders();
    refresh?.();
    for (const rootPath of folders) {
      try {
        const data = await reader.readFile(rootPath, "course.json");
        const { course } = manifestSchema.parse(
          JSON.parse(data.toString("utf8").replace(/^\uFEFF/, "")),
        );
        courses.push({ slug: course.slug, rootPath });
      } catch {
        /* Other directories and unfinished uploads are not courses. */
      }
    }
    return courses;
  }
  async statFile(root: string, file: string) {
    const size = await this.size(pathOf(root, file));
    if (!Number.isSafeInteger(size) || size < 0)
      throw Error("Invalid cloud size");
    return { size, contentType: mimeFor(file) };
  }
  streamFile(root: string, file: string, range?: Range) {
    return this.download(pathOf(root, file), range);
  }
  async readFile(root: string, file: string) {
    return bounded(await this.streamFile(root, file), 16 * 1024 * 1024);
  }
  async writeFile(
    root: string,
    file: string,
    stream: NodeJS.ReadableStream,
    size?: number,
  ) {
    if (!this.config.writable || size === undefined) throw Error("Read only");
    await this.upload(pathOf(root, file), stream, size);
  }
}

const perFile = 2 * 1024 * 1024;
export class CachedProvider implements StorageProvider {
  private generation = 0;
  readonly id: string;
  readonly type: StorageProvider["type"];
  readonly writeFile?: StorageProvider["writeFile"];
  readonly deleteCourse?: StorageProvider["deleteCourse"];
  constructor(
    readonly source: StorageProvider,
    private db: DatabaseSync,
  ) {
    this.type = source.type;
    this.id = source.id;
    db.exec(
      "CREATE TABLE IF NOT EXISTS cloud_cache(source TEXT,root TEXT,file TEXT,data BLOB,touched INTEGER,PRIMARY KEY(source,root,file))",
    );
    if (
      source.writeFile &&
      (!(source instanceof CloudProvider) || source.config.writable)
    ) {
      if (source.deleteCourse)
        this.deleteCourse = async (root) => {
          pathOf(root, "course.json");
          await source.deleteCourse!(root);
          this.generation++;
        };
      this.writeFile = async (root, file, stream, size) => {
        this.evict(root, file);
        await source.writeFile!(root, file, stream, size);
        this.evict(root, file);
      };
    }
  }
  private evict(root: string, file: string) {
    this.db
      .prepare("DELETE FROM cloud_cache WHERE source=? AND root=? AND file=?")
      .run(this.id, root, file);
  }
  clear() {
    this.generation++;
    this.db.prepare("DELETE FROM cloud_cache WHERE source=?").run(this.id);
  }
  listCourses(refresh = false) {
    if (this.source instanceof CloudProvider)
      return this.source.listCourses(
        this,
        refresh ? () => this.clear() : undefined,
      );
    if (refresh) this.clear();
    return this.source.listCourses();
  }
  private eligible(file: string) {
    return (
      !/\.(mp4|webm|mov|mkv|m4v)$/i.test(file) &&
      (file === "course.json" ||
        file.startsWith("resource/") ||
        /\.(html?|srt|vtt)$/i.test(file))
    );
  }
  private hit(root: string, file: string) {
    pathOf(root, file);
    if (!this.eligible(file)) return;
    const row = this.db
      .prepare(
        "UPDATE cloud_cache SET touched=? WHERE source=? AND root=? AND file=? RETURNING data",
      )
      .get(Date.now(), this.id, root, file);
    if (row?.data instanceof Uint8Array) return Buffer.from(row.data);
  }
  async readFile(root: string, file: string) {
    const cached = this.hit(root, file);
    if (cached) return cached;
    const generation = this.generation;
    const data = await this.source.readFile(root, file);
    // An in-flight read must not restore metadata after a deletion or rescan.
    if (
      generation === this.generation &&
      data.length <= perFile &&
      this.eligible(file)
    ) {
      transaction(this.db, () => {
        this.db
          .prepare("INSERT OR REPLACE INTO cloud_cache VALUES(?,?,?,?,?)")
          .run(this.id, root, file, data, Date.now());
        this.db
          .prepare(
            "DELETE FROM cloud_cache WHERE rowid IN (SELECT rowid FROM (SELECT rowid,sum(length(data)) OVER(ORDER BY touched DESC,rowid DESC) total FROM cloud_cache WHERE source=? AND root=?) WHERE total>8388608)",
          )
          .run(this.id, root);
      });
    }
    return data;
  }
  async statFile(root: string, file: string) {
    const data = this.hit(root, file);
    return data
      ? { size: data.length, contentType: mimeFor(file) }
      : this.source.statFile(root, file);
  }
  async streamFile(root: string, file: string, range?: Range) {
    if (
      this.eligible(file) &&
      (await this.statFile(root, file)).size <= perFile
    ) {
      const data = await this.readFile(root, file);
      return Readable.from(
        range ? data.subarray(range.start, range.end + 1) : data,
      );
    }
    return this.source.streamFile(root, file, range);
  }
}
