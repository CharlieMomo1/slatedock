export interface StorageProvider {
  id: string;
  type: "local" | "gdrive" | "onedrive" | "s3" | "webdav";
  listCourses(): Promise<Array<{ slug: string; rootPath: string }>>;
  deleteCourse?(courseRoot: string): Promise<void>;
  readFile(courseRoot: string, relativePath: string): Promise<Buffer>;
  statFile(
    courseRoot: string,
    relativePath: string,
  ): Promise<{ size: number; contentType: string }>;
  streamFile(
    courseRoot: string,
    relativePath: string,
    range?: { start: number; end: number },
  ): Promise<NodeJS.ReadableStream>;
  writeFile?(
    courseRoot: string,
    relativePath: string,
    stream: NodeJS.ReadableStream,
    size?: number,
  ): Promise<void>;
}
