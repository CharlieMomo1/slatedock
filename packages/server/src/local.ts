import { createReadStream } from "node:fs";
import { readFile, readdir, realpath, stat } from "node:fs/promises";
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
  private roots = new Set<string>();
  constructor(
    readonly id: string,
    readonly directories: string[],
  ) {}
  async listCourses() {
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
        this.roots.add(rootPath);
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
