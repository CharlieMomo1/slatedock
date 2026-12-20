# slatedock
All-in-one open-source offline course archiver and player with local and cloud storage streaming.

## Milestone 1 development

Use Node 24 and pnpm 11.25.0. From the repository root in PowerShell run

```powershell
pnpm install --frozen-lockfile
$env:SLATEDOCK_DIR = 'C:\Courses'
pnpm dev
```

Open the URL printed by Vite. The React scaffold links to the library API.
The local Fastify server listens on 127.0.0.1 port 4173.

Set SLATEDOCK_DIR to a course folder containing course.json or a library
whose immediate subfolders contain course.json. Separate multiple paths
with a semicolon on Windows or a colon on Unix. Use unique manifest slugs.
Restart to refresh the library. Only configure trusted course folders,
since files inside them are served locally. Keep the SQLite database
outside these folders. SLATEDOCK_DB overrides the default server working
directory file slatedock.sqlite.

- GET /api/courses lists discovered courses from the local source.
- GET /api/courses/local/:slug returns the validated manifest.
- GET /media/local/:slug/* accepts one byte range per request.
- GET /api/courses/local/:slug/subtitles/:itemId?lang=en&format=json
  returns SRT cues with start and end in seconds and text. Use format=vtt
  for a WebVTT track.

Run `pnpm typecheck` and `pnpm test` from the root.
