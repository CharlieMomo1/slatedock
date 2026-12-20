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

## Cloud libraries

Open **Settings → Connect cloud storage**, choose a service, and give the
library a name. Point it at the parent of your course folders. Each course
must have a course.json at its top level. Use **Test connection** to check
folder listing access, then **Connect library** to index it. Use **Rescan**
to refresh externally changed files. Use distinct course slugs per source.

- **Google Drive** uses a parent folder ID from the Drive URL, or root.
  Enable the Drive API for your OAuth client. Read-only mode requests
  drive.readonly. Upload mode requests drive.file, so an upload connection
  can only see files the app has access to. Use root for a new library.
- **OneDrive** uses a path relative to the signed-in user's drive. Use a
  Microsoft OAuth client supporting the common tenant endpoint. Enable
  delegated Files.Read or Files.ReadWrite and offline_access.
- **S3** needs a bucket, region, access key ID and secret key. The optional
  prefix identifies the library. Leave the endpoint blank for AWS or set
  a path-style S3-compatible endpoint. Allow listing and object reads.
  Uploads also require object writes and multipart upload permissions.
- **WebDAV** needs a collection URL and optional credentials and folder
  path. The server must support PROPFIND, HEAD and byte ranges. Upload
  destinations also need MKCOL and PUT. Use HTTPS for remote endpoints.
  HTTP is accepted only for loopback development servers.

For Google Drive and OneDrive, register this exact local redirect URI
with your OAuth application and sign in from the same machine as Slatedock.

```text
http://127.0.0.1:4173/api/cloud/callback
```

Enter the client ID and any client secret required by your app registration.
Use **Sign in** and finish consent in the new tab. Slatedock keeps saved
cloud connection details in the server user's OS keyring. It must be
available and unlocked. Disconnecting removes the saved connection, cached
metadata, notes and progress for the source. Remote files stay in place.

The local SQLite database contains manifests, study data, indexed text
and a bounded cache of course.json, SRT/VTT, HTML and resource files
(up to 2 MiB per object and 8 MiB per course for cached file contents).
Video bytes stream on demand. A restart restores the last indexed library.

### Direct-to-Cloud

Enable uploads when connecting the source. Choose it under **Download
course → Download destination**. Only writable cloud sources appear.
Use an unused course folder. Each completed file is uploaded, checked
against the remote byte count, and removed from scratch storage. Files
over 400 MB bypass disk staging. The manifest is uploaded last. A failed
or canceled job may leave remote files without a manifest. Inspect those
files before retrying with the same course slug. Connection testing checks
listing permissions and does not create a test object.
