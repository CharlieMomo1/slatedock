# Slatedock — All-in-One Open-Source Offline Course Archiver & Player

Build **Slatedock**, an all-in-one, cross-platform open-source local/self-hosted web app that lets enrolled students:
1. **Download** their own Coursera courses reliably at full speed (with easy cookie auth, parallel segmented downloads, pause/resume, and optional direct upload to cloud storage).
2. **Browse & study** downloaded courses in a clean, Coursera-style UI — from local disk or streamed directly from Google Drive, OneDrive, or S3/WebDAV so massive multi-GB courses don't have to live on a laptop SSD.

> **Scope & Ethics:** Personal offline archival for courses the user is legitimately enrolled in, using their own browser session cookie. Never bypass paywalls or locked exams, never auto-start graded quizzes, and never persist user cookies to disk.

---

## 1. Recommended Tech Stack (Single Runtime, Zero Python Dependency)

- **Monorepo (`pnpm` workspaces):**
  - `packages/shared` — TypeScript types (`CourseManifest`, `StorageProvider`, API DTOs, `.srt`/`.vtt` parser).
  - `packages/server` — **Node.js (22.16+ on 22.x, or 24+) + TypeScript + Fastify + built-in `node:sqlite` with FTS5**.
    - Handles Coursera crawling, parallel segmented downloading, `course.json` generation, cloud/local `StorageProvider` proxy with HTTP `206 Partial Content` range streaming, subtitle conversion, progress/notes persistence, and full-text search.
  - `packages/web` — **React 19 + TypeScript + Vite + Tailwind CSS + `lucide-react`**.
- **Run modes:**
  - Development: `pnpm dev`
  - Production / CLI: `npx slatedock --dir ~/CourseraLibrary --port 4173` (serves built React app + API on `localhost:4173` and opens browser).
  - Optional later: Docker image (`docker compose up`) or Tauri desktop wrapper.

---

## 2. Module 1: Built-in Course Downloader (Adapter Architecture, Coursera First)

### 2.1 Authentication (User-Friendly, Ephemeral)
- Accept either:
  1. **Paste `CAUTH` cookie value** (simplest — include a 3-step illustrated modal showing DevTools → Application → Cookies → `https://www.coursera.org` → `CAUTH`), OR
  2. **Upload/drop Netscape `cookies.txt`** (compatible with standard browser cookie-export extensions).
- Keep the cookie **in memory only** for the active download job. Never write it to SQLite, logs, or course folders, and wipe it immediately when the job finishes or is canceled.

### 2.2 Native TypeScript Crawler (Coursera REST API)
Given a course URL (`https://www.coursera.org/learn/<slug>/...`), extract `<slug>` and crawl using the authenticated session cookie:
1. **Course metadata & curriculum tree:**
   - Fetch course ID/name/slug and `onDemandCourseMaterials.v2` (`onDemandCourseMaterialModules.v1`, `onDemandCourseMaterialLessons.v1`, `onDemandCourseMaterialItems.v2`).
   - Record locked (`LOCKED_FULLY`) and unsupported items (`gradedLti`, `ungradedAssignment`, `quiz`, surveys) in `notDownloadedItems` rather than failing.
   - **Safety default:** Do **not** crawl or trigger graded quizzes (avoid `Submission_StartAttempt` mutations so users never accidentally start a timed exam/quiz).
2. **Course references:**
   - `GET https://www.coursera.org/api/onDemandReferences.v1/?courseId={courseId}&q=courseListed&fields=name%2CshortId%2Cslug%2Ccontent&includes=assets`
3. **Lecture videos & subtitles:**
   - `GET https://www.coursera.org/api/onDemandLectureVideos.v1/{courseId}~{lectureId}?includes=video&fields=onDemandVideos.v1(sources%2Csubtitles%2CsubtitlesVtt%2CsubtitlesTxt)`
   - Pick highest available MP4 resolution (default `720p`, configurable `540p`/`720p`).
   - Download requested subtitle languages (default `en`, save `.srt` and/or `.vtt`).
4. **Lecture attachments:**
   - `GET https://www.coursera.org/api/onDemandLectureAssets.v1/{courseId}~{lectureId}/?includes=openCourseAssets`
5. **Supplements / Readings (CML → standalone HTML):**
   - `GET https://www.coursera.org/api/onDemandSupplements.v1/{courseId}~{supplementId}?includes=asset&fields=openCourseAssets.v1(typeName)%2CopenCourseAssets.v1(definition)`
   - Render Coursera CML markup to clean standalone HTML referencing shared local KaTeX assets (`../../../resource/katex/...`) so math formulas render offline.
6. **Asset resolution:**
   - `GET https://www.coursera.org/api/assets.v1?ids={ids}&fields=audioSourceUrls%2C+videoSourceUrls%2C+videoThumbnailUrls%2C+fileExtension%2C+tags`

### 2.3 Fast Parallel Segmented Downloader (Fixes CloudFront Throttling)
Coursera's CloudFront CDN (`d3c33hcgiwev3.cloudfront.net`) throttles single-stream connections to ~250 KB/s and drops large MP4s. Implement a **segmented HTTP Range downloader**:
- For files `>= 5 MB` whose server returns `Accept-Ranges: bytes`, split into parallel byte-range chunks (e.g., 4–6 concurrent connections per file, 2–3 files concurrently, configurable).
- Write to a `.part` temp file, verify final byte length equals `Content-Length`, then atomically rename.
- Exponential backoff retries on timeouts/5xx; skip already-verified files on resume.
- **Expired signed URL recovery:** If a download returns `403` after a long pause, automatically re-fetch that item's fresh signed URL from Coursera's API before retrying.
- **Real-time job UI:** Stream job status over SSE (`GET /api/jobs/:jobId/events`) showing current file, completed/total count, MB/s speed, ETA, and Pause / Resume / Cancel controls.
- **Target destination:** Support downloading to either:
  - a **Local folder**, OR
  - **Direct-to-Cloud mode** (download each file to a tiny temp cache, upload straight to connected Google Drive / OneDrive / S3, verify size, delete local temp file — uses < 500 MB local scratch space even for a 10 GB course).

### 2.4 Manifest Generation (`course.json`)
On job completion, generate `course.json` at the course root matching this exact schema (already used by existing archived courses):

```ts
export interface CourseManifest {
  course: {
    id: string;
    slug: string;
    name: string;
    url: string;
    downloadedAt: string;
    references: unknown[];
  };
  stats: {
    modules: number;
    lessons: number;
    lectures: number;
    supplements: number;
    totalFiles: number;
    totalBytes: number;
    videos: number;
    subtitles: number;
    readings: number;
    attachments: number;
    unavailableAttachments: number;
  };
  modules: Array<{
    index: number;
    id: string;
    slug: string;
    name: string;
    folder: string;
    lessons: Array<{
      index: number;
      id: string;
      slug: string;
      name: string;
      folder: string;
      items: Array<{
        index: number;
        id: string;
        slug: string;
        name: string;
        type: "video" | "reading";
        courseraType: string; // "Lecture" | "Supplement"
        url: string;
        folder: string;
        files: {
          video: string | null;
          subtitles: Array<{ language: string; path: string }>;
          readingHtml: string | null;
          attachments: Array<{ name: string; path: string; [k: string]: unknown }>;
        };
        unavailableAttachments?: Array<Record<string, unknown>>;
      }>;
    }>;
  }>;
  sharedFiles: {
    playlist?: string;
    readingResources?: string[];
  };
  notDownloadedItems: Array<{
    name: string;
    courseraType: string;
    reason: string;
    module?: string;
    lesson?: string;
  }>;
  notes?: unknown;
}
```

---

## 3. Module 2: Pluggable Storage Providers (Local + Cloud)

All reads and streaming go through one server-side interface so the UI is 100% storage-agnostic and avoids browser CORS/auth issues:

```ts
export interface StorageProvider {
  id: string;
  type: "local" | "gdrive" | "onedrive" | "s3" | "webdav";
  listCourses(): Promise<Array<{ slug: string; rootPath: string }>>;
  readFile(courseRoot: string, relativePath: string): Promise<Buffer>;
  statFile(courseRoot: string, relativePath: string): Promise<{ size: number; contentType: string }>;
  streamFile(courseRoot: string, relativePath: string, range?: { start: number; end: number }): Promise<NodeJS.ReadableStream>;
  writeFile?(courseRoot: string, relativePath: string, stream: NodeJS.ReadableStream, size?: number): Promise<void>;
}
```

- **`LocalProvider`:** Safe path-traversal-checked reads from one or more configured folders.
- **`GoogleDriveProvider`:** OAuth2 (`drive.readonly`, or `drive.file` when Direct-to-Cloud upload is enabled); proxies `files.get?alt=media` with `Range` headers.
- **`OneDriveProvider`:** Microsoft Graph OAuth (`Files.Read` / `Files.ReadWrite`); streams via `@microsoft.graph.downloadUrl` with native `Range` support.
- **`S3Provider` / `WebDAVProvider`:** Standard S3-compatible (Cloudflare R2, Backblaze B2, MinIO) and WebDAV (`rclone serve webdav`).
- **Metadata & Asset Cache:** Cache only small files (`course.json`, `.srt`, `.html`, `resource/*`) locally (a few MB per course) so navigation, search, and transcripts are instant while multi-GB `.mp4` videos stream on demand from the cloud.

---

## 4. Module 3: Coursera-Style Web UI

### 4.1 Pages & Layout
1. **Library Home (`/`):**
   - Course grid with progress bar, module/video/reading counts, total size, storage badge (`Local` / `Google Drive` / `OneDrive`), "Resume" CTA, and "+ Download Course" button.
   - Global search bar (`Ctrl+K` / `Cmd+K`) across all courses (item titles, readings, and `.srt` transcripts with clickable timestamp results).
   - Settings drawer: manage local folders, connect/disconnect cloud drives, rescan library, dark/light theme.
2. **Download Manager (`/downloads` or modal):**
   - Paste Coursera course URL + cookie auth + choose destination (Local folder or Connected Cloud Drive) + quality/subtitle options.
   - Live progress bar, transfer rate, per-file status, Pause/Resume/Cancel, and clear summary of any locked/skipped items.
3. **Course Overview (`/course/:sourceId/:slug`):**
   - Left sidebar of modules with completion badges; main syllabus view with lesson cards, completion toggles, and collapsible "Not Downloaded on Coursera" list (`notDownloadedItems`) with original Coursera links.
4. **Course Player (`/course/:sourceId/:slug/item/:itemId`):**
   - **Left collapsible sidebar:** Full Module → Lesson → Item tree with video/reading icons, green completion checkmarks, and active highlight.
   - **Top bar:** Course breadcrumb, Previous / Next buttons, "Mark as Completed" toggle.
   - **Video Player (`type === "video"`):**
     - HTML5 video streaming from `/media/:sourceId/:slug/*` with `0.75x–2x` speed, keyboard shortcuts (`Space`, `J`/`L` ±10s, `C` captions, `F` fullscreen), automatic resume from saved second, and auto-mark-complete at 90% watched.
     - On-the-fly `.srt` → `.vtt` caption track.
     - Tabs below/beside video:
       - **Transcript:** Parsed `.srt` cues; auto-highlights & scrolls with video; click any line to seek; inline transcript filter.
       - **Downloads / Attachments:** Lists `files.attachments` (inline PDF preview or download, `.pptx`, `.zip`) and muted notes for `unavailableAttachments`.
       - **Notes:** Timestamped Markdown notes (clicking a timestamp jumps the video).
   - **Reading Viewer (`type === "reading"`):**
     - Sandboxed `<iframe>` pointed at `/media/:sourceId/:slug/<files.readingHtml>` so relative KaTeX math and reading styles render cleanly without leaking CSS into the app shell, auto-sized to content height, with attachments below.

---

## 5. Backend REST + SSE API

- `GET /api/sources` / `POST /api/sources` / `DELETE /api/sources/:id` — manage local/cloud sources.
- `GET /api/courses` — list all discovered courses across sources + progress summary.
- `POST /api/library/rescan` — rescan sources and rebuild SQLite FTS5 search index.
- `GET /api/courses/:sourceId/:slug` — `course.json` merged with user progress.
- `GET /api/courses/:sourceId/:slug/subtitles/:itemId?lang=en&format=vtt|json` — on-the-fly WebVTT or JSON cue array.
- `PUT /api/progress/:sourceId/:slug/:itemId` — upsert `{ completed, positionSeconds, durationSeconds }`.
- `GET / POST / DELETE /api/notes/:sourceId/:slug/:itemId` — timestamped Markdown notes.
- `GET /api/search?q=...&course=...` — FTS5 search across items, readings, and transcripts.
- `POST /api/downloads` — start a Coursera download job (`courseUrl`, ephemeral `cauth` or `cookiesTxt`, `destinationSourceId`, `resolution`, `subtitleLangs`).
- `GET /api/downloads/:jobId/events` — SSE live progress stream.
- `POST /api/downloads/:jobId/pause|resume|cancel` — job lifecycle controls.
- `GET /media/:sourceId/:slug/*` — safe static/proxy streaming endpoint with HTTP `Range` (`206 Partial Content`) support.

---

## 6. Build Milestones for Codex

Implement and verify in 5 clean milestones:
1. **Scaffold + Local Player Core:** Monorepo setup, `LocalProvider`, `/media` HTTP Range streaming, `.srt` → `.vtt`/JSON converter, `course.json` loader, and SQLite schema.
2. **Coursera-Style UI + Search:** Library home, Course overview, Player (video + clickable transcript + sandboxed reading iframe + attachments + notes), progress tracking, and SQLite FTS5 `Ctrl+K` search.
3. **Built-in Coursera Downloader:** Ephemeral cookie auth UI, native TypeScript Coursera crawler, parallel segmented HTTP Range downloader with retries/resume/expired-URL refresh, SSE progress UI, and automatic `course.json` generation.
4. **Cloud Storage Providers:** Metadata cache + `GoogleDriveProvider` + `OneDriveProvider` (both streaming playback and Direct-to-Cloud download target), plus `S3Provider`/`WebDAVProvider`.
5. **Open-Source Packaging & Polish:** CLI entry point (`npx slatedock`), dark/light mode, MIT license, `README.md`, unit/integration tests for `.srt` parsing, range streaming, and manifest generation.
