import { labels } from "./Cloud.js";
import { FolderPath } from "./FolderPath.js";
import React, { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  BookOpen,
  Download,
  FolderOpen,
  KeyRound,
  PanelTop,
  Pause,
  Play,
  ShieldCheck,
  Upload,
  X,
} from "lucide-react";
import type { DownloadStatus } from "@slatedock/shared";
import { api, pathFor, time, useData } from "./api.js";

const terminal = (s: DownloadStatus) =>
  ["completed", "failed", "canceled"].includes(s.status);
function Tracker({ id, reset }: { id: string; reset: () => void }) {
  const [state, set] = useState<DownloadStatus>();
  const [message, show] = useState("");
  useEffect(() => {
    const stream = new EventSource("/api/downloads/" + id + "/events");
    stream.onmessage = (e) => {
      const next: DownloadStatus = JSON.parse(e.data);
      set(next);
      show("");
      if (terminal(next)) stream.close();
    };
    stream.onerror = () => show("Connection lost. Reconnecting…");
    return () => stream.close();
  }, [id]);
  async function action(name: string) {
    try {
      await api("/api/downloads/" + id + "/" + name, "POST");
    } catch {
      show("Unable to update job. Refresh to reconnect.");
    }
  }
  if (!state) return <p>{message || "Connecting to download…"}</p>;
  const s = state;
  return (
    <section className="panel job">
      <small className="label" role="status">
        {s.operation && s.status === "downloading"
          ? "UPLOADING"
          : s.operation && s.status === "crawling"
            ? "CHECKING FILES"
            : s.status.toUpperCase()}
      </small>
      <h1>{s.slug}</h1>
      <div className="row">
        <b>
          {s.completed} / {s.total} files
        </b>
        <small>
          {s.mbps.toFixed(2)} MB/s · ETA {s.eta === null ? "—" : time(s.eta)}
        </small>
      </div>
      {s.total ? (
        <progress value={s.completed} max={s.total} />
      ) : (
        !terminal(s) && <progress />
      )}
      <p>{s.current}</p>
      <p role="status">{s.message || message}</p>
      {!terminal(s) && s.status !== "saving" && (
        <div className="row">
          {s.status === "paused" ? (
            <button className="primary" onClick={() => action("resume")}>
              <Play />
              Resume
            </button>
          ) : (
            <button onClick={() => action("pause")}>
              <Pause />
              Pause
            </button>
          )}
          <button onClick={() => action("cancel")}>
            <X />
            {s.operation ? "Cancel sync" : "Cancel download"}
          </button>
        </div>
      )}
      {s.skipped.length > 0 && (
        <details>
          <summary>{s.skipped.length} skipped or unavailable</summary>
          {s.skipped.map((item, i) => (
            <p key={i}>{item}</p>
          ))}
        </details>
      )}
      {terminal(s) && (
        <div className="row">
          <button onClick={reset}>New download</button>
          {s.status === "completed" && (
            <a className="primary" href={pathFor(s.sourceId, s.slug)}>
              <BookOpen />
              Open course
            </a>
          )}
        </div>
      )}
    </section>
  );
}
export function Downloads({ settings }: { settings: () => void }) {
  const sources = useData<
    Array<{
      id: string;
      root?: string;
      type: string;
      writable?: boolean;
      name?: string;
    }>
  >("/api/sources");
  const jobs = useData<DownloadStatus[]>("/api/downloads");
  const [job, start] = useState<string>();
  const [error, show] = useState("");
  const [pending, busy] = useState(false);
  const [file, select] = useState<File>();
  const password = useRef<HTMLInputElement>(null);
  const guide = useRef<HTMLDialogElement>(null);
  const local = sources.data?.filter((s) => s.type === "local" && s.root) ?? [];
  const clouds =
    sources.data?.filter((s) => s.type !== "local" && s.writable) ?? [];
  const [cloudId, setCloudId] = useState("");
  const [folder, setFolder] = useState<string>();
  const root = folder ?? local[0]?.root ?? "";
  function choose(f?: File) {
    if (!f) return;
    if (f.size > 700000) {
      show("Choose a smaller cookies.txt file.");
      return;
    }
    select(f);
    show("");
    if (password.current) password.current.value = "";
  }
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    busy(true);
    show("");
    try {
      const values = Object.fromEntries(form);
      let destinationSourceId =
        cloudId || local.find((s) => s.root === root)?.id;
      if (!destinationSourceId) {
        try {
          const { id } = await api<{ id: string }>("/api/sources", "POST", {
            root,
          });
          sources.set((previous) => [
            ...(previous ?? []),
            { id, root, type: "local" },
          ]);
          destinationSourceId = id;
        } catch {
          show("Could not add this folder. Check the path and permissions.");
          return;
        }
      }
      const cauth = password.current?.value;
      if (password.current) password.current.value = "";
      select(undefined);
      const result = await api<{ jobId: string }>("/api/downloads", "POST", {
        ...values,
        destinationSourceId,
        segments: Number(values.segments),
        concurrency: Number(values.concurrency),
        subtitleLangs: String(values.languages).split(/[, ]+/).filter(Boolean),
        ...(file ? { cookiesTxt: await file.text() } : { cauth }),
      });
      start(result.jobId);
    } catch {
      show(
        "Could not start. Check your course URL, session and folder, or refresh to see an existing download.",
      );
    } finally {
      busy(false);
    }
  }
  const id = job ?? jobs.data?.[0]?.jobId;
  return (
    <main className="downloads">
      <a className="file" href="/">
        <ArrowLeft />
        Library
      </a>
      {!jobs.data ? (
        <p>{jobs.error ? "Download service unavailable." : "Loading…"}</p>
      ) : id ? (
        <Tracker id={id} reset={() => start("")} />
      ) : (
        <>
          <h1>Download course</h1>
          <p>Archive a course you’re enrolled in for personal offline study.</p>
          <form className="panel" onSubmit={submit} autoComplete="off">
            <label>
              Coursera course URL
              <input
                type="url"
                required
                name="courseUrl"
                placeholder="https://www.coursera.org/learn/…"
              />
            </label>
            <div className="row">
              <label htmlFor="session">CAUTH cookie</label>
              <button type="button" onClick={() => guide.current?.showModal()}>
                Where do I find it?
              </button>
            </div>
            <input
              type="password"
              autoComplete="off"
              ref={password}
              id="session"
              disabled={!!file}
              required={!file}
              placeholder="Paste only the cookie value"
            />
            <label
              className="drop"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                choose(e.dataTransfer.files[0]);
              }}
            >
              <Upload />
              {file ? file.name : "Or drop or choose Netscape cookies.txt"}
              <input
                className="sr-only"
                type="file"
                accept=".txt"
                onChange={(e) => {
                  choose(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
            </label>
            {file && (
              <button type="button" onClick={() => select(undefined)}>
                Remove file
              </button>
            )}
            <p className="privacy">
              <ShieldCheck />
              Session used in memory for this job only. Never share your cookie.
            </p>
            {clouds.length > 0 && (
              <label>
                Download destination
                <select
                  value={cloudId}
                  onChange={(e) => setCloudId(e.target.value)}
                >
                  <option value="">Local folder</option>
                  {clouds.map((s) => (
                    <option value={s.id} key={s.id}>
                      {labels[s.type] + " · " + (s.name ?? s.id)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {!cloudId && (
              <>
                <strong>Local download folder</strong>
                <FolderPath
                  value={root}
                  onChange={setFolder}
                  folders={local.map((s) => s.root!)}
                />
                {root && !local.some((s) => s.root === root) && (
                  <p>
                    Starting the download will add this folder to your library.
                  </p>
                )}
              </>
            )}
            <button type="button" onClick={settings}>
              <FolderOpen />
              Manage storage
            </button>
            <div className="columns">
              <label>
                Video quality
                <select name="resolution">
                  <option>720p</option>
                  <option>540p</option>
                </select>
              </label>
              <label>
                Subtitle languages
                <input
                  name="languages"
                  defaultValue="en"
                  placeholder="en, fr, es"
                />
              </label>
            </div>
            <details>
              <summary>Parallel downloads</summary>
              <div className="columns">
                <label>
                  Files at once
                  <input
                    type="number"
                    min="1"
                    max="3"
                    required
                    name="concurrency"
                    defaultValue="2"
                  />
                </label>
                <label>
                  Segments per file
                  <input
                    type="number"
                    min="1"
                    max="6"
                    required
                    name="segments"
                    defaultValue="4"
                  />
                </label>
              </div>
            </details>
            {error && <p role="alert">{error}</p>}
            <button
              className="primary"
              disabled={pending || (!cloudId && !root.trim())}
            >
              <Download />
              {pending ? "Starting…" : "Start download"}
            </button>
          </form>
          <dialog ref={guide}>
            <button
              className="close"
              aria-label="Close"
              onClick={() => guide.current?.close()}
            >
              <X />
            </button>
            <h2>Find your session cookie</h2>
            <p>
              <PanelTop />
              1. Sign in to Coursera in Chrome or Edge and open DevTools (F12).
            </p>
            <p>
              <FolderOpen />
              2. Under Application, expand Cookies and select
              https://www.coursera.org.
            </p>
            <p>
              <KeyRound />
              3. Select CAUTH and copy its value into the local form. Keep it
              private.
            </p>
          </dialog>
        </>
      )}
    </main>
  );
}
