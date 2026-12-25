import { createReadStream } from "node:fs";
import { readFile, readdir, realpath, stat, lstat, rm } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import mime from "mime-types";
import { manifestSchema, type StorageProvider } from "@slatedock/shared";

export async function loadCourse(provider: StorageProvider, root: string) {
  const data = await provider.readFile(root, "course.json");
  return manifestSchema.parse(
    JSON.parse(data.toString("utf8").replace(/^\uFEFF/, "")),
  );
}

export class LocalProvider implements StorageProvider {
  readonly type = "local";
  private roots = new Map<string, { dev: bigint; ino: bigint }>();
  constructor(
    readonly id: string,
    readonly directories: string[],
  ) {}
  async listCourses() {
    this.roots.clear();
    const courses = [];
    for (const directory of this.directories) {
      const base = await realpath(directory);
      const entries = await readdir(base, { withFileTypes: true });
      const candidates = entries.some(
        (e) => e.name === "course.json" && e.isFile(),
      )
        ? [base]
        : entries
            .filter((e) => e.isDirectory() && !e.isSymbolicLink())
            .map((e) => path.join(base, e.name));
      for (const rootPath of candidates) {
        if ((await realpath(rootPath)) !== rootPath) continue;
        this.roots.set(rootPath, await lstat(rootPath, { bigint: true }));
        try {
          const { course } = await loadCourse(this, rootPath);
          courses.push({ slug: course.slug, rootPath });
        } catch (error) {
          this.roots.delete(rootPath);
          if ((error as NodeJS.ErrnoException).code !== "ENOENT")
            console.warn("Skipping invalid course in", rootPath);
        }
      }
    }
    return courses;
  }
  async checkRoot(root: string) {
    const original = this.roots.get(root);
    if (
      !original ||
      root === path.parse(root).root ||
      root === homedir() ||
      root === process.cwd() ||
      process.cwd().startsWith(root + path.sep)
    )
      throw Error("Invalid course directory");
    const current = await lstat(root, { bigint: true });
    if (
      !current.isDirectory() ||
      current.dev !== original.dev ||
      current.ino !== original.ino ||
      (await realpath(root)) !== root
    )
      throw Error("Course directory changed");
  }
  async deleteCourse(root: string) {
    await this.checkRoot(root);
    await rm(root, { recursive: true, maxRetries: 3 });
    this.roots.delete(root);
  }
  private async resolveFile(root: string, file: string) {
    if (
      !this.roots.has(root) ||
      file
        .split(/[\\/]/)
        .some(
          (part) =>
            !part || part === "." || part === ".." || /[:\0]|[. ]$/.test(part),
        )
    )
      throw Error("Invalid path");
    const target = await realpath(path.join(root, file));
    if (!target.startsWith(root + path.sep) || !(await stat(target)).isFile())
      throw Error("Invalid file");
    return target;
  }
  async readFile(root: string, file: string) {
    return readFile(await this.resolveFile(root, file));
  }
  async statFile(root: string, file: string) {
    const target = await this.resolveFile(root, file);
    return {
      size: (await stat(target)).size,
      contentType: mime.lookup(target) || "application/octet-stream",
    };
  }
  async streamFile(
    root: string,
    file: string,
    range?: { start: number; end: number },
  ) {
    return createReadStream(await this.resolveFile(root, file), range);
  }
}
