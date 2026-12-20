import React, { useEffect, useState, useRef } from "react";
import Markdown from "react-markdown";
import { Check, Download, Trash2, Subtitles, Maximize } from "lucide-react";
import type { Cue } from "@slatedock/shared";
import {
  api,
  bindKeys,
  enc,
  time,
  useData,
  type Item,
  type Progress,
} from "./api.js";

type Jump = (n: number) => void;
type Note = { id: number; markdown: string; positionSeconds: number };
function Notes({
  url,
  seconds,
  jump,
}: {
  url: string;
  seconds: number;
  jump: Jump;
}) {
  const { data, set, error } = useData<Note[]>(url);
  const [draft, edit] = useState("");
  const [failed, fail] = useState(false);
  const [busy, wait] = useState(false);
  async function change(id?: number) {
    wait(true);
    try {
      set(
        await api<Note[]>(
          url + (id ? "?id=" + id : ""),
          id ? "DELETE" : "POST",
          id ? undefined : { markdown: draft, positionSeconds: seconds },
        ),
      );
      if (!id) edit("");
      fail(false);
    } catch {
      fail(true);
    } finally {
      wait(false);
    }
  }
  return (
    <>
      <textarea
        value={draft}
        disabled={busy}
        onChange={(e) => edit(e.target.value)}
        placeholder="Write a note in Markdown…"
      />
      <button
        disabled={!data || busy || !draft.trim()}
        className="primary"
        onClick={() => change()}
      >
        Save at {time(seconds)}
      </button>
      {(failed || error) && <p role="alert">Could not access notes.</p>}
      {data?.map((n) => (
        <div key={n.id} className="note">
          <div className="row">
            <button onClick={() => jump(n.positionSeconds)}>
              {time(n.positionSeconds)}
            </button>
            <button
              disabled={busy}
              aria-label="Delete note"
              onClick={() => change(n.id)}
            >
              <Trash2 />
            </button>
          </div>
          <Markdown skipHtml disallowedElements={["img"]}>
            {n.markdown}
          </Markdown>
        </div>
      ))}
    </>
  );
}
function Transcript({
  url,
  seconds,
  jump,
}: {
  url: string;
  seconds: number;
  jump: Jump;
}) {
  const { data, error } = useData<Cue[]>(url);
  const [filter, search] = useState("");
  const active = data?.find((c) => seconds >= c.start && seconds < c.end);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = panel.current,
      row = box?.querySelector<HTMLElement>(".active");
    if (box && row)
      box.scrollTo({
        top: row.offsetTop - box.clientHeight / 3,
        behavior: "smooth",
      });
  }, [active, filter]);
  if (!url || error || !data?.length)
    return (
      <p>
        {url && !error && !data
          ? "Loading transcript…"
          : "No transcript available."}
      </p>
    );
  return (
    <>
      <input
        type="search"
        placeholder="Filter transcript"
        value={filter}
        onChange={(e) => search(e.target.value)}
      />
      <div className="cues" ref={panel}>
        {data
          .filter((c) => c.text.toLowerCase().includes(filter.toLowerCase()))
          .map((c, i) => (
            <button
              key={i}
              className={c === active ? "active" : ""}
              onClick={() => jump(c.start)}
            >
              <b>{time(c.start)}</b>
              {c.text}
            </button>
          ))}
      </div>
    </>
  );
}
function Reading({ url, title }: { url: string; title: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, size] = useState(520);
  useEffect(() => {
    function resize(e: MessageEvent) {
      if (
        e.source === frame.current?.contentWindow &&
        Number.isFinite(e.data?.readingHeight)
      )
        size(Math.min(100000, Math.max(320, e.data.readingHeight)));
    }
    window.addEventListener("message", resize);
    return () => window.removeEventListener("message", resize);
  }, []);
  return (
    <iframe
      ref={frame}
      sandbox="allow-scripts"
      title={title}
      height={height}
      src={url + "?reading=1"}
    />
  );
}

export function Player({
  id,
  item,
  progress,
  save,
}: {
  id: string;
  item: Item;
  progress?: Progress;
  save: (p: Progress) => void;
}) {
  const files = item.files,
    video = useRef<HTMLVideoElement>(null);
  const [seconds, update] = useState(0);
  const [speed, rate] = useState(1);
  const [language, choose] = useState(
    files.subtitles.find((s) => s.language === "en")?.language ??
      files.subtitles[0]?.language,
  );
  const [captions, toggle] = useState(false);
  const [tab, select] = useState(files.video ? "Transcript" : "Attachments");
  const [broken, report] = useState(false);
  const last = useRef(0),
    completed = !!progress?.completed;
  const media = (file: string) =>
    "/media/" + id + "/" + file.split(/[\\/]/).map(enc).join("/");
  const track = (lang: string) =>
    "/api/courses/" + id + "/subtitles/" + enc(item.id) + "?lang=" + enc(lang);
  const manual = useRef(false);
  const current = useRef(completed);
  current.current = completed;
  function persist(done = current.current) {
    const v = video.current;
    current.current = done;
    save({
      completed: done,
      positionSeconds: v?.currentTime ?? 0,
      durationSeconds: v && Number.isFinite(v.duration) ? v.duration : 0,
    });
    last.current = Date.now();
  }
  function jump(n: number) {
    const v = video.current;
    if (v) {
      v.currentTime = Math.max(0, Math.min(v.duration || Infinity, n));
      update(v.currentTime);
    }
  }
  function fullscreen() {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void video.current?.requestFullscreen();
  }
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    const flush = () => {
      if (v.readyState) persist();
    };
    window.addEventListener("pagehide", flush);
    const unbind = bindKeys((e) => {
      if (
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        document.querySelector("dialog[open]") ||
        (e.target as HTMLElement)?.closest(
          "input,select,textarea,button,[contenteditable]",
        )
      )
        return;
      switch (e.key.toLowerCase()) {
        case " ":
          v.paused ? void v.play() : v.pause();
          break;
        case "j":
          jump(v.currentTime - 10);
          break;
        case "l":
          jump(v.currentTime + 10);
          break;
        case "c":
          toggle((x) => !x);
          break;
        case "f":
          fullscreen();
          break;
        default:
          return;
      }
      e.preventDefault();
    });
    return () => {
      unbind();
      window.removeEventListener("pagehide", flush);
    };
  }, []);
  useEffect(() => {
    const tracks = video.current?.textTracks;
    if (tracks)
      for (const t of Array.from(tracks))
        t.mode = t.language === language && captions ? "showing" : "disabled";
  }, [language, captions]);
  return (
    <>
      <div className="row title">
        <h1>{item.name}</h1>
        <button
          className={completed ? "complete" : "primary"}
          onClick={() => {
            manual.current = completed;
            persist(!completed);
          }}
        >
          <Check />
          {completed ? "Completed" : "Mark as completed"}
        </button>
      </div>
      {files.video ? (
        <>
          <video
            controls
            playsInline
            ref={video}
            src={media(files.video)}
            onError={() => report(true)}
            onLoadedMetadata={(e) => {
              const start = new URLSearchParams(location.search).get("t");
              jump(
                start !== null && Number.isFinite(+start)
                  ? +start
                  : (progress?.positionSeconds ?? 0),
              );
              e.currentTarget.playbackRate = speed;
            }}
            onPause={() => persist()}
            onSeeked={() => persist()}
            onTimeUpdate={(e) => {
              const v = e.currentTarget;
              update(v.currentTime);
              if (
                v.duration &&
                v.currentTime / v.duration >= 0.9 &&
                !manual.current &&
                !current.current
              )
                persist(true);
              else if (!v.paused && Date.now() - last.current > 5000) persist();
            }}
          >
            {files.subtitles.map((s) => (
              <track
                key={s.language}
                kind="captions"
                srcLang={s.language}
                label={s.language}
                src={track(s.language) + "&format=vtt"}
              />
            ))}
          </video>
          {broken && <p role="alert">Unable to play this video.</p>}
          <div className="tools">
            <select
              aria-label="Playback speed"
              value={speed}
              onChange={(e) => {
                rate(+e.target.value);
                video.current!.playbackRate = +e.target.value;
              }}
            >
              {[0.75, 1, 1.25, 1.5, 1.75, 2].map((n) => (
                <option key={n} value={n}>
                  {n}×
                </option>
              ))}
            </select>
            {language && (
              <>
                <button
                  title="Captions (C)"
                  aria-pressed={captions}
                  onClick={() => toggle(!captions)}
                >
                  <Subtitles />
                  CC
                </button>
                <select
                  aria-label="Transcript language"
                  value={language}
                  onChange={(e) => choose(e.target.value)}
                >
                  {files.subtitles.map((s) => (
                    <option key={s.language}>{s.language}</option>
                  ))}
                </select>
              </>
            )}
            <small>Space play · J / L ±10s · C captions · F fullscreen</small>
            <button aria-label="Fullscreen" onClick={fullscreen}>
              <Maximize />
            </button>
          </div>
        </>
      ) : files.readingHtml ? (
        <Reading title={item.name} url={media(files.readingHtml)} />
      ) : (
        <p>Media unavailable</p>
      )}
      <div className="tabs">
        {(files.video
          ? ["Transcript", "Attachments", "Notes"]
          : ["Attachments", "Notes"]
        ).map((t) => (
          <button key={t} aria-pressed={tab === t} onClick={() => select(t)}>
            {t}
          </button>
        ))}
      </div>
      <section className="panel">
        {tab === "Transcript" && (
          <Transcript
            url={language ? track(language) + "&format=json" : ""}
            seconds={seconds}
            jump={jump}
          />
        )}
        <div hidden={tab !== "Notes"}>
          <Notes
            url={"/api/notes/" + id + "/" + enc(item.id)}
            seconds={seconds}
            jump={jump}
          />
        </div>
        {tab === "Attachments" && (
          <>
            {files.video && (
              <a download className="file" href={media(files.video)}>
                <Download />
                Download video
              </a>
            )}
            {files.attachments.map((a) => (
              <div key={a.path}>
                <a download className="file" href={media(a.path)}>
                  <Download />
                  {a.name}
                </a>
                {/\.pdf$/i.test(a.path) && (
                  <details>
                    <summary>Preview PDF</summary>
                    <iframe title={a.name} height="520" src={media(a.path)} />
                  </details>
                )}
              </div>
            ))}
            {!files.attachments.length && <p>No additional attachments.</p>}
            {item.unavailableAttachments?.map((a, i) => (
              <p key={i}>
                Unavailable · {String(a.name ?? a.reason ?? "Attachment")}
              </p>
            ))}
          </>
        )}
      </section>
    </>
  );
}
