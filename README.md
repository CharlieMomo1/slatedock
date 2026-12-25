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

[Quick Start](#quick-start) · [Tutorials](#tutorials) · [Study tools](#study-a-course) · [CLI](#cli) · [Contributing](#contributing)

## Quick Start

Install [Node.js 24](https://nodejs.org/), [pnpm](https://pnpm.io/installation) and [Git](https://git-scm.com/downloads). Use the pnpm version in [package.json](package.json) if prompted. SQLite and full-text search are built into Node.js.

1. Open a terminal and run these commands. If you already cloned the repository, start with `pnpm install` in the project folder.

   ```sh
   git clone https://github.com/CharlieMomo1/slatedock.git
   cd slatedock
   pnpm install
   pnpm dev
   ```

2. Open the **Local** URL printed by Vite, usually [http://localhost:5173](http://localhost:5173). The API runs separately on port 4173. Leave the terminal open while you study.
3. Choose **Add folder** for an existing course or **Download course** to start a new library. Press **Ctrl+C** in the terminal to stop Slatedock.

> **Where is my progress?** Development uses `packages/server/slatedock.sqlite`. The [production CLI](#cli) uses `~/.slatedock/slatedock.sqlite`. Set `SLATEDOCK_DB` to the same absolute path before starting either mode to share one library. Keep the database outside course folders.

## Tutorials

| I want to… | Start here |
| --- | --- |
| Save a course for offline study | [Download a Coursera course](#download-a-coursera-course) |
| Open courses already on my computer | [Local folders](#local-folders) |
| Stream Google Drive files without setting up OAuth | [Google Drive for Desktop](#google-drive-for-desktop) |
| Upload directly to Google Drive | [Direct Google Drive sign-in](#direct-google-drive-sign-in) |
| Connect another provider | [OneDrive](#onedrive) · [S3 or WebDAV](#s3-or-webdav) |
| Copy or move an existing course | [Sync to cloud](#sync-to-cloud) |

### Download a Coursera course

**For personal archival only.** Only save material you are authorized to
download and retain. Check your enrollment terms and applicable content
licenses. Do not redistribute course files or use Slatedock to circumvent
access controls. Locked content and unsupported activities are reported
as skipped. The downloader does not start graded assessments.

**Export `cookies.txt` in Edge or Chrome**

1. Sign in to your own account at [Coursera](https://www.coursera.org/) and open the course. Copy its address, for example `https://www.coursera.org/learn/example-course`.
2. Search the [Chrome Web Store](https://chromewebstore.google.com/) or [Edge Add-ons](https://microsoftedge.microsoft.com/addons/) for `cookies.txt`. Choose a trusted exporter that saves **Netscape cookies.txt** locally. Check the publisher and permissions before installing and limit access to Coursera. If you prefer to skip extensions, use the manual option below.
3. On the Coursera tab, open **Extensions** and select the exporter. Choose **Current site** or **Current domain**, select **Netscape** format, and save `cookies.txt`. Export only `coursera.org`. The file must include the `CAUTH` cookie.

<details>
<summary>Use CAUTH without an extension</summary>

On the signed-in Coursera tab, open **Developer tools → Application → Storage → Cookies → https://www.coursera.org**. Find `CAUTH` and copy just its value. Paste it into Slatedock’s **CAUTH cookie** field instead of choosing a file.

</details>

**Start the download**

1. In Slatedock, choose **Download course**. Paste the course URL. Drop `cookies.txt` onto the form or click the file area to select it.
2. Choose **Browse…** and pick a parent folder such as `Courses`, or choose a connected writable cloud library. Slatedock creates a subfolder for the course.
3. Choose video quality and subtitle languages, then click **Start download**. The file count grows as Slatedock finds lessons. When it finishes, choose **Open course**.

> **Protect your account.** Anyone with your session cookies may be able to use your account. Never commit the export, share it in an issue, or upload it to an online converter. Slatedock keeps Coursera cookies in memory for this job, including pauses. Delete the export when finished. If the session expires, sign in again and make a fresh export.

One course runs at a time. Defaults are 720p, English subtitles, two
concurrent files and four segments per eligible file. You can return to
`/downloads` while the server runs. Restarting the server ends the job.
On completion, Slatedock writes the manifest and updates search. Existing
course directories are protected from replacement.

### Local folders

1. Choose **Add folder** on the Library page or open **Settings → Local folders**.
2. Click **Browse…** or type a path. Pick a course folder containing `course.json` or its parent library.
3. Click **Add folder**. After changing files outside Slatedock, choose **Settings → Rescan**.

A library contains one folder per course. Each course has a
[`course.json` manifest](SPEC.md#24-manifest-generation-coursejson) and files
at the relative paths listed in that manifest.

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

### Google Drive for Desktop

This is the simplest way to stream a library already in Google Drive. No Google Cloud project or OAuth credentials are needed in Slatedock.

1. [Install Google Drive for Desktop](https://www.google.com/drive/download/) on Windows or macOS and sign in.
2. Open Drive **Preferences → Google Drive → Stream files**. [Streaming](https://support.google.com/drive/answer/13401938?hl=en) keeps files in the cloud and uses local space as you open them.
3. In Slatedock, follow [Local folders](#local-folders) and choose your course library under **My Drive** in File Explorer or Finder. Leave Drive running and stay online for files that are only in the cloud.

**Deleting a course in a synced folder can also delete it in Google Drive.** To stop showing a library without deleting its files, remove the library in Settings. Removing it clears its local notes and progress.

### Direct Google Drive sign-in

Choose this option to let Slatedock upload and stream files directly. Open **Settings → Connect cloud storage → Google Drive → Advanced options**.

#### How to get a free Google Drive Client ID & Secret — 2 min

1. **Create a project.** Open [Google Cloud Console](https://console.cloud.google.com), open the project picker and choose **New project**. Name it Slatedock, click **Create**, then select it. No billing is needed for this [standard setup](https://developers.google.com/workspace/drive/api/guides/limits).
2. **Enable Drive.** Go to **APIs & Services → Library → [Google Drive API](https://console.cloud.google.com/apis/library/drive.googleapis.com) → Enable**.
3. **Set up consent.** Open [Google Auth Platform → Overview](https://console.cloud.google.com/auth/overview) and click **Get started**. Enter an app name and support email, choose **External**, and finish the prompts. Under **Audience → Test users → Add users**, add the Google account you’ll sign in with. In **Data Access → Add or remove scopes**, select `https://www.googleapis.com/auth/drive.file` and save. See [Google’s consent guide](https://developers.google.com/workspace/guides/configure-oauth-consent).
4. **Create credentials.** Open [Clients](https://console.cloud.google.com/auth/clients) → **Create client**. Set **Application type** to **Desktop app**, then click **Create**. Copy the Client ID and Client Secret into Slatedock’s matching fields. You can also download the JSON and copy `installed.client_id` and `installed.client_secret` from it. Keep the JSON private.

Leave **Parent folder ID** blank for your first upload. Choose **Sign in with Google** and approve access with your test account. Slatedock connects the library automatically. The [drive.file scope](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) limits access to files the app creates or opens. For an existing Drive library, [Drive for Desktop](#google-drive-for-desktop) is often easier.

<details>
<summary>Optional server configuration for Google Drive</summary>

Set `SLATEDOCK_GOOGLE_CLIENT_ID` and `SLATEDOCK_GOOGLE_CLIENT_SECRET` in the server environment before launch to enable one-click sign-in. A custom credential pair in **Advanced options** takes precedence. Never commit secrets to Git.

To route the default Google client's
code exchange and token refresh through a trusted proxy, set
`SLATEDOCK_GOOGLE_TOKEN_PROXY_URL` to its full HTTPS token endpoint
(HTTP is allowed on loopback). The proxy receives the OAuth form fields,
including any configured secret. Leave the secret unset if the proxy
supplies it. Reconnect existing Google libraries to opt into this flow.
Custom clients and Microsoft use their provider's token endpoint.

</details>

### OneDrive

1. Open **Settings → Connect cloud storage → OneDrive**. If a default client is configured, skip to step 3.
2. In **Advanced options**, copy the loopback redirect URI. [Register a Microsoft desktop app](https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-register-app) that supports the common tenant endpoint. Configure the redirect URI and delegated permissions `offline_access` and `Files.ReadWrite.AppFolder`. Paste the application (client) ID into Slatedock. A public desktop client needs no secret.
3. Choose **Sign in with Microsoft** and approve access. New uploads use [OneDrive’s dedicated app folder](https://learn.microsoft.com/en-us/graph/onedrive-sharepoint-appfolder). Leave the subfolder blank to start there.

To supply a default client, set `SLATEDOCK_ONEDRIVE_CLIENT_ID` before launch. Both Microsoft and Google use PKCE with a loopback callback. Complete sign-in on the computer running Slatedock.

### S3 or WebDAV

Open **Settings → Connect cloud storage**, choose the provider and give the library a name.

| Provider | Enter | Required access |
| --- | --- | --- |
| S3-compatible | Bucket, region, access key ID and secret. Optionally add a key prefix. Leave the endpoint blank for AWS or supply a path-style endpoint. | List and read objects. For uploads, allow object and multipart writes. |
| WebDAV | Collection URL, optional relative folder, username and password or app password. Use HTTPS for remote servers. | PROPFIND, HEAD and byte ranges. Uploads also need MKCOL and PUT. |

Select **Enable Direct-to-Cloud uploads** to allow writes.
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

### Sync to cloud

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

## CLI

For a production build, stop `pnpm dev` first. Run both commands from the repository root.

```sh
pnpm build
pnpm start
```

The CLI opens [the local library](http://127.0.0.1:4173) in your browser. To select a library at launch, use `pnpm start --dir "./courses" --port 4173`. The CLI supports Node.js 22.16 or later on 22.x and Node.js 24 or newer.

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
