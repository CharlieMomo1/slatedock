import { z } from "zod";
export type { StorageProvider } from "./storage.js";
export * from "./subtitles.js";

const str = z.string(),
  count = z.int().nonnegative();
const named = { id: str, slug: str, name: str };
const entry = { ...named, index: count, folder: str };
const item = z.object({
  ...entry,
  type: z.enum(["video", "reading"]),
  courseraType: str,
  url: str,
  files: z.object({
    video: str.nullable(),
    readingHtml: str.nullable(),
    subtitles: z.array(z.object({ language: str, path: str })),
    attachments: z.array(z.looseObject({ name: str, path: str })),
  }),
  unavailableAttachments: z.array(z.record(str, z.unknown())).optional(),
});
const lesson = z.object({ ...entry, items: z.array(item) });
export const manifestSchema = z.object({
  course: z.object({
    ...named,
    slug: z.string().regex(/^[^/\\]+$/),
    url: str,
    downloadedAt: str,
    references: z.array(z.unknown()),
  }),
  stats: z.object({
    modules: count,
    lessons: count,
    lectures: count,
    supplements: count,
    totalFiles: count,
    totalBytes: count,
    videos: count,
    subtitles: count,
    readings: count,
    attachments: count,
    unavailableAttachments: count,
  }),
  modules: z.array(z.object({ ...entry, lessons: z.array(lesson) })),
  sharedFiles: z.object({
    playlist: str.optional(),
    readingResources: z.array(str).optional(),
  }),
  notDownloadedItems: z.array(
    z.object({
      name: str,
      courseraType: str,
      reason: str,
      url: str.optional(),
      module: str.optional(),
      lesson: str.optional(),
    }),
  ),
  notes: z.unknown().optional(),
});
export type CourseManifest = z.infer<typeof manifestSchema>;
export interface DownloadStatus {
  operation?: "sync" | "move";
  jobId: string;
  slug: string;
  sourceId: string;
  status:
    | "crawling"
    | "downloading"
    | "paused"
    | "saving"
    | "completed"
    | "failed"
    | "canceled";
  current: string;
  total: number;
  completed: number;
  mbps: number;
  eta: number | null;
  skipped: string[];
  message?: string;
}
