# Slatedock

[![CI](https://github.com/CharlieMomo1/slatedock/actions/workflows/ci.yml/badge.svg)](https://github.com/CharlieMomo1/slatedock/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

Slatedock is a local web app for studying courses you have permission to archive.
Open a library on disk, stream a lesson from your own cloud storage, or save an
enrolled course for offline study. Search a transcript, jump to the matching
second, and take timestamped Markdown notes alongside the video.

**Independent project.** Slatedock is not affiliated with, sponsored by, or
endorsed by Coursera, Google, Microsoft, Amazon, or any course provider.
Product names identify compatible services. All trademarks belong to their
respective owners.

[Quickstart](#quickstart) · [CLI](#cli) · [Archiving](#archive-an-enrolled-course) · [Cloud storage](#cloud-storage) · [Contributing](#contributing)

## Quickstart

Use Node.js 24 and the pnpm version pinned in `package.json`. Slatedock
uses Node's built-in SQLite and FTS5 without a separate SQLite addon.
The CLI supports Node.js 22.16 or later on 22.x and Node.js 24 or newer. Run these
commands from a terminal on the machine where you want to study.

```sh
git clone https://github.com/CharlieMomo1/slatedock.git
cd slatedock
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

Use **Add folder** or **Settings → Connect cloud storage**. To select an
existing library at launch, use `pnpm start --dir "./courses" --port 4173`.
Slatedock opens [the local library](http://127.0.0.1:4173) in your default
browser. Keep the terminal open. Press Ctrl+C to stop the server.

A library contains one folder per course. Each course has a
[`course.json` manifest](SPEC.md#24-manifest-generation-coursejson) and files
at the relative paths listed in that manifest. You can also open a single
course folder. Use **Settings → Rescan** after editing files externally.

```text
courses/
  example-course/
    course.json
    01-Introduction/
      01-Welcome/
        01-Getting-started/
          lecture.mp4
          en.srt
```

### Run the packaged CLI

The source build produces a standalone npm package in `packages/server/dist`.
To try the exact package locally before publication, run these commands
from the repository root after `pnpm build`.

```sh
npm pack ./packages/server/dist
npx --package=./slatedock-0.1.0.tgz slatedock --dir "./courses" --port 4173
```

Once an official release is published to npm, the equivalent command is
`npx slatedock --dir "./courses" --port 4173`. Verify the package source before
entering any credentials. No registry publication is required for a source build.

## CLI

```text
slatedock [--dir <path>] [--port <number>] [--no-open] [--help]
```

| Option | Behavior |
| --- | --- |
| `--dir <path>` | Add a library or course folder for this run. Repeat for multiple folders. |
| `--port <number>` | Listen on the specified loopback port, from 1 to 65535. Defaults to 4173. |
| `--no-open` | Print the URL without launching a browser. |
| `-h`, `--help` | Print usage and exit. |

If you omit `--dir`, `SLATEDOCK_DIR` can supply paths separated by a semicolon
on Windows or a colon on macOS and Linux. The first configured directory is
the local download destination for that source. Use unique course slugs
within each source.

The CLI stores study progress, notes, library configuration, cached metadata
and the search index in `~/.slatedock/slatedock.sqlite`. Set `SLATEDOCK_DB` to
choose a different database. Keep it outside your course folders and back it
up with the server stopped. The app binds to `127.0.0.1` and has no multi-user
login. Only register trusted folders and keep the server private.

## Study a course

- **Resume** continues your last unfinished activity. Videos are marked
  complete at 90%. You can change completion manually.
- **Ctrl+K** or **Cmd+K** searches titles, readings and transcripts across
  courses. Select a cue or a note timestamp to seek.
- **Space** plays or pauses, **J** and **L** skip ten seconds, **C** toggles
  captions, and **F** toggles fullscreen. Playback speeds range from 0.75× to 2×.
- The sun or moon button switches themes. The first visit follows your
  system preference. Later visits use the theme saved in this browser
  for the current address and port.

### Delete a course

On a Library card or Course Overview, choose **Delete**, then **Continue**.
**Yes, permanently delete** removes the entire course folder from the
original storage location, including any files you added there. It also
clears your notes, progress, cached files and search entries for that course.
Read-only cloud sources have no Delete action.

## Archive an enrolled course

**For personal archival only.** Only save material you are authorized to
download and retain. Check your enrollment terms and applicable content
licenses. Do not redistribute course files or use Slatedock to circumvent
access controls. Locked content and unsupported activities are reported
as skipped. The downloader does not start graded assessments.

1. Open **Download course** in Slatedock and enter the course URL, such as
   `https://www.coursera.org/learn/example-course`.
2. Sign in to your own Coursera account in Chrome or Edge. Open Developer
   Tools with F12 or the browser menu.
3. Open **Application → Storage → Cookies**, then select
   `https://www.coursera.org`. Find `CAUTH` and copy only its value.
4. Paste the value into the local Slatedock form. Alternatively, select
   or drop a Netscape-format `cookies.txt` export containing that cookie.
5. Choose a parent library, video quality and subtitle languages. Select
   **Start download**. Use **Pause**, **Resume**, or **Cancel** as needed.

Treat the cookie and any export as account credentials. Never paste them
into issues, logs or screenshots. When you upload an export, Slatedock sends
all Coursera cookies from it with Coursera API requests. It keeps the cookies
in memory for the active job, including pauses, and clears them when it ends. Remove
your own exported file when finished. If the session expires, sign in again.

One course runs at a time. Defaults are 720p, English subtitles, two
concurrent files and four segments per eligible file. You can return to
`/downloads` while the server runs. Restarting the server ends the job.
On completion, Slatedock writes the manifest and updates search. Existing
course directories are protected from replacement.

## Cloud storage

Open **Settings → Connect cloud storage** and select a provider. For Google
Drive or OneDrive, choose **Sign in with Google** or **Sign in with Microsoft**
and complete consent on the same machine running Slatedock. The library
connects automatically with Direct-to-Cloud enabled.

Google Drive uses a built-in desktop OAuth client ID. Set `SLATEDOCK_GOOGLE_CLIENT_ID`
before launch to override it. A custom ID in **Advanced options** takes
precedence over both. For OneDrive, set `SLATEDOCK_ONEDRIVE_CLIENT_ID` to
supply a default client.
If your Google desktop registration requires a secret, also set
`SLATEDOCK_GOOGLE_CLIENT_SECRET`. To route the default Google client's
code exchange and token refresh through a trusted proxy, set
`SLATEDOCK_GOOGLE_TOKEN_PROXY_URL` to its full HTTPS token endpoint
(HTTP is allowed on loopback). The proxy receives the OAuth form fields,
including any configured secret. Leave the secret unset if the proxy
supplies it. Reconnect existing Google libraries to opt into this flow.
Custom clients and Microsoft use their provider's token endpoint.

Slatedock uses PKCE with a loopback
callback. Configure your OAuth app for the redirect URI shown in **Advanced
options** (`http://127.0.0.1:4173/api/cloud/callback` at the default port).
Without a default client, this section opens for you to enter your own ID
and optional secret. You can also customize the library name, choose a
parent folder or use a read-only custom client.

| Service | Configuration |
| --- | --- |
| Google Drive | Enable the Drive API. Use the parent folder ID from the Drive URL or leave it blank for the root. Read-only mode requests `drive.readonly`. Upload mode uses `drive.file`, which limits visibility to files the app can access. Start at the root for a new upload library. |
| OneDrive | Use a Microsoft desktop app registration with delegated `offline_access` and `Files.ReadWrite.AppFolder`. New writable connections use the dedicated app folder. The optional path is relative to that folder. Read-only custom clients use `Files.Read` from the drive root. |
| S3-compatible | Enter bucket, region, optional key prefix, access key ID and secret. Leave endpoint blank for AWS or enter a path-style endpoint for compatible services. Grant listing and reading, plus object and multipart writes for uploads. |
| WebDAV | Enter the collection URL, optional credentials and relative folder. The server must support PROPFIND, HEAD and byte ranges. Uploads require MKCOL and PUT. Use HTTPS for remote endpoints. HTTP is accepted on loopback only. |

For S3 and WebDAV, select **Enable Direct-to-Cloud uploads** to allow writes.
Choose **Test connection** to check folder listing, then **Connect library**
to save and index the source. Saved
credentials use the operating system keyring, which must be available and
unlocked. Removing a source deletes its saved settings, progress and notes.
Course files remain in storage.

The local cache holds small manifests, subtitles, HTML and reading resources
up to 2 MiB per file and 8 MiB per course, in addition to indexed text.
Videos stream on demand. Local courses work offline. Cloud media needs
a connection.

For Direct-to-Cloud, Slatedock uploads one file at a time, verifies its
remote size, then removes the staged file. Files larger than 400 MB bypass
disk staging. The manifest is uploaded last. Slatedock attempts to remove
unfinished uploads after a failure or cancellation. If the provider rejects
cleanup, inspect the destination before retrying.

### Copy or move a local course

Choose **Sync to cloud** on a local course card or its overview. Pick a
writable library and select **Start sync** to keep the local course and its
study history. This is a one-time upload of every file in the course folder,
including hidden files. An existing course with the same slug blocks the upload.

Select **Remove local copy after verified upload** to move the course.
Slatedock verifies each remote file's byte size, uploads `course.json` last,
then indexes the cloud course before removing the local copy. Your notes and
progress remain in local SQLite and follow the cloud course. They are never
uploaded as part of the migration. If you launched with `--dir` pointing at
the moved course itself, use its parent directory on the next launch.

## Contributing

Issues and pull requests are welcome. For a bug report, include your OS,
Node version, source type, reproduction steps and expected behavior. Redact
private paths, cookies, keys, signed URLs and course content.

1. Fork the project and create a focused branch.
2. Install dependencies with `pnpm install --frozen-lockfile`.
3. Run `pnpm dev` for Vite and the Fastify API. Development uses port 4173
   for the API and defaults to `packages/server/slatedock.sqlite`.
4. Add tests for the behavior you change. Use synthetic courses and mocked
   cloud services. Never commit account credentials or licensed course files.
5. Run the checks below and describe the results in your pull request.

```sh
pnpm typecheck
pnpm test
pnpm build
pnpm start --no-open
```

The shared manifest and provider types live in `packages/shared`. Server
routes, storage and the downloader live in `packages/server`. The React app
lives in `packages/web`. See [SPEC.md](SPEC.md) for the project roadmap.

## License

[MIT](LICENSE) covers Slatedock's source code. Course materials retain
their own licenses and copyright.
