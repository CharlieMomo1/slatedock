# slatedock
All-in-one open-source offline course archiver and player with local and cloud storage streaming.

## Running the local player

Use Node 24 and pnpm 11.25.0. From the repository root in PowerShell run

```powershell
pnpm install --frozen-lockfile
$env:SLATEDOCK_DIR = 'C:\Courses'
pnpm dev
```

Open the URL printed by Vite. Select **Add folder** to register a local
library, or use the optional SLATEDOCK_DIR setting above. Open a course
to browse the syllabus, or select **Resume** to continue studying.
The local Fastify server listens on 127.0.0.1 port 4173.

Set SLATEDOCK_DIR to a course folder containing course.json or a library
whose immediate subfolders contain course.json. Separate multiple paths
with a semicolon on Windows or a colon on Unix. Use unique manifest slugs.
Use **Settings → Rescan** after changing files. Only configure trusted course folders,
since files inside them are served locally. Keep the SQLite database
outside these folders. SLATEDOCK_DB overrides the default server working
directory file slatedock.sqlite.

- GET /api/courses lists discovered courses from the local source.
- GET /api/courses/local/:slug returns the validated manifest.
- GET /media/local/:slug/* accepts one byte range per request.
- GET /api/courses/local/:slug/subtitles/:itemId?lang=en&format=json
  returns SRT cues with start and end in seconds and text. Use format=vtt
  for a WebVTT track.

## Study controls

Press Ctrl+K or Cmd+K to search course and item titles, readings, and
transcripts. A transcript result opens the video at the matching cue.
Use Space to play or pause, J and L to skip ten seconds, C for captions,
and F for fullscreen. Playback progress saves periodically and on pause.
Reaching 90% marks a video complete. Use the completion button to undo.
Readings use the bundled KaTeX renderer in an isolated frame.

Notes accept Markdown. Select a saved timestamp to jump back to it.
Removing a registered folder deletes its progress and notes from SQLite
and leaves the archived files intact.

- GET /api/sources lists folders. POST with JSON `{"root":"..."}` adds
  a folder. DELETE /api/sources/:id removes a registered folder.
- POST /api/library/rescan refreshes course discovery and the search index.
- GET /api/search?q=term accepts an optional course slug in `course`.
- PUT /api/progress/:sourceId/:slug/:itemId saves `completed`,
  `positionSeconds`, and `durationSeconds`.
- GET or POST /api/notes/:sourceId/:slug/:itemId lists notes or adds
  one with `positionSeconds` and `markdown`. DELETE with `?id=...`
  removes one note.

Run `pnpm typecheck`, `pnpm test`, and `pnpm --filter @slatedock/web exec vite build` from the root.

## Downloading an enrolled course

Start with `pnpm dev` and open **Download course** in the library. Register
an existing library folder under **Manage folders** if needed. For a source
configured with multiple SLATEDOCK_DIR paths, the first path is the download
destination. Choose a parent library, since the downloader creates a new
subfolder named after the course slug and refuses existing destinations.

Use your own Coursera session for courses you are authorized to archive.
Paste CAUTH locally or select a Netscape cookies.txt export. Keep the export
private and remove it when you no longer need it. The service sends CAUTH
only to the Coursera API. It keeps the session in memory during the job,
including pauses, and clears it on completion, cancellation or failure.
Locked items, quizzes and unsupported activities appear in the skip summary.

Choose 540p or 720p and enter subtitle language codes separated by commas.
Defaults are English, two concurrent files, and four segments per large
range-capable file. You can revisit /downloads while the server is running.
Pause preserves completed files and range offsets. Non-range transfers
restart the interrupted file. Stopping the server ends the session.
Cancellation removes the temporary job directory. A successful job saves
course.json and refreshes the library and search index automatically.

The server accepts one active course at a time. POST /api/downloads accepts
courseUrl, destinationSourceId, either cauth or cookiesTxt, and optional
resolution, subtitleLangs, concurrency and segments. GET /api/downloads
returns the latest job. GET /api/downloads/:jobId/events streams progress
over SSE. POST to /api/downloads/:jobId/pause, /resume or /cancel with
the corresponding job ID to control the transfer.
