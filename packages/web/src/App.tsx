import { CloudForm, labels, SyncCourse } from "./Cloud.js";
import { Downloads } from "./Downloads.js";
import { FolderPath } from "./FolderPath.js";
import { Download } from "lucide-react";
import React, { useEffect, useState, useRef } from "react";
import {
  BookOpen,
  Check,
  ChevronRight,
  ChevronLeft,
  FolderPlus,
  LibraryBig,
  Search,
  Settings,
  Sun,
  Moon,
  PanelLeft,
  PlayCircle,
  MonitorPlay,
  HardDrive,
  RefreshCw,
  X,
  Trash2,
} from "lucide-react";
import {
  api,
  bindKeys,
  enc,
  pathFor,
  time,
  useData,
  type Card,
  type Detail,
  type Progress,
} from "./api.js";
import { Player } from "./Player.js";

type Result = {
  sourceId: string;
  slug: string;
  itemId: string;
  seconds: number | null;
  excerpt: string;
  course: string;
  title?: string;
};
function SearchBox() {
  const [q, set] = useState("");
  const [term, search] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => search(q.trim()), 180);
    return () => clearTimeout(timer);
  }, [q]);
  const { data, error } = useData<Result[]>(
    term ? "/api/search?q=" + enc(term) : "",
  );
  return (
    <>
      <h2>Search library</h2>
      <input
        type="search"
        autoFocus
        placeholder="Courses, lessons, readings and transcripts"
        value={q}
        onChange={(e) => set(e.target.value)}
      />
      {error
        ? "Search failed"
        : data?.length === 0
          ? "No matches"
          : data?.map((r, i) => (
              <a
                className="result"
                key={i}
                href={
                  pathFor(r.sourceId, r.slug) +
                  (r.itemId ? "/item/" + enc(r.itemId) : "") +
                  (r.seconds !== null ? "?t=" + r.seconds : "")
                }
              >
                <small>
                  {r.course} {r.seconds !== null && " · " + time(r.seconds)}
                </small>
                <strong>{r.title}</strong>
                {r.excerpt}
              </a>
            ))}
    </>
  );
}
function Sources() {
  const { data } = useData<
    {
      id: string;
      root?: string;
      managed?: boolean;
      type: string;
      name?: string;
    }[]
  >("/api/sources");
  const [root, set] = useState("");
  const [status, show] = useState("");
  async function update(url: string, method: string, body?: unknown) {
    show("Scanning…");
    try {
      await api(url, method, body);
      location.reload();
    } catch {
      show(
        "Could not update the library. Check your folder path and try again.",
      );
    }
  }
  return (
    <>
      <h2>Storage settings</h2>
      <CloudForm />
      <h3>Connected libraries</h3>
      {data?.map((s) => (
        <div className="row" key={s.id}>
          {s.name
            ? labels[s.type] + " · " + s.name
            : s.root || "SLATEDOCK_DIR · managed at startup"}
          {s.name && (
            <button
              onClick={async () => {
                try {
                  await api("/api/sources/" + s.id + "/test", "POST");
                  show("Connection successful.");
                } catch {
                  show("Connection failed.");
                }
              }}
            >
              Test
            </button>
          )}
          {!s.managed && (
            <button
              aria-label="Remove folder"
              onClick={() =>
                confirm(
                  "Remove this folder and its saved notes and progress? Course files will stay on disk.",
                ) && update("/api/sources/" + s.id, "DELETE")
              }
            >
              <Trash2 />
            </button>
          )}
        </div>
      ))}
      <h3>Local folders</h3>
      <p>Add a library or a folder containing course.json.</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          update("/api/sources", "POST", { root });
        }}
      >
        <FolderPath value={root} onChange={set} />
        <div className="row">
          <button className="primary">
            <FolderPlus />
            Add folder
          </button>
          <button
            type="button"
            onClick={() => update("/api/library/rescan", "POST")}
          >
            <RefreshCw />
            Rescan
          </button>
        </div>
      </form>
      <p role="status">{status}</p>
    </>
  );
}
function Meter({ done, total }: { done: number; total: number }) {
  const percent = total ? Math.round((done / total) * 100) : 0;
  return (
    <>
      <div className="row">
        <small>
          {done} of {total} complete
        </small>
        <b>{percent}%</b>
      </div>
      <progress value={percent} max="100" />
    </>
  );
}
function DeleteCourse({
  id,
  name,
  onDeleted,
}: {
  id: string;
  name: string;
  onDeleted: (cards: Card[]) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const [step, setStep] = useState<1 | 2>(1);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function remove() {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      const cards = await api<Card[]>("/api/courses/" + id, "DELETE");
      dialog.current?.close();
      onDeleted(cards);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button
        className="deleteCourse"
        onClick={() => {
          setStep(1);
          setFailed(false);
          dialog.current?.showModal();
        }}
      >
        <Trash2 />
        Delete
      </button>
      <dialog
        className="deleteDialog"
        aria-label={"Delete " + name}
        ref={dialog}
        onCancel={(e) => {
          if (busy) e.preventDefault();
        }}
      >
        <small className="label">DELETE COURSE · {step} OF 2</small>
        {step === 1 ? (
          <>
            <h2>Delete {name}?</h2>
            <p>This will remove the course files and your notes/progress.</p>
          </>
        ) : (
          <>
            <h2>Are you absolutely sure?</h2>
            <p>This cannot be undone.</p>
            <strong>{name}</strong>
          </>
        )}
        {failed && (
          <p role="alert">
            Could not delete this course. Check storage access and wait for
            active downloads or scans to finish.
          </p>
        )}
        <div className="row">
          <button
            ref={cancel}
            disabled={busy}
            onClick={() => dialog.current?.close()}
          >
            Cancel
          </button>
          {step === 1 ? (
            <button
              key="continue"
              className="primary"
              onClick={() => {
                setStep(2);
                cancel.current?.focus();
              }}
            >
              Continue
            </button>
          ) : (
            <button
              key="delete"
              className="permanent"
              disabled={busy}
              onClick={(e) => {
                if (e.detail <= 1) void remove();
              }}
            >
              {busy ? "Deleting…" : "Yes, permanently delete"}
            </button>
          )}
        </div>
      </dialog>
    </>
  );
}
function Home({ settings }: { settings: () => void }) {
  const { data, error, set } = useData<Card[]>("/api/courses");
  return (
    <main className="home">
      <div className="row">
        <div>
          <small className="label">MY LEARNING</small>
          <h1>Library</h1>
        </div>
        <nav>
          <a className="primary" href="/downloads">
            <Download />
            Download course
          </a>
          <button onClick={settings}>
            <FolderPlus />
            Add folder
          </button>
        </nav>
      </div>
      {error ? (
        "Could not load courses"
      ) : !data ? (
        "Loading…"
      ) : !data.length ? (
        <section className="empty">
          <LibraryBig size={54} />
          <h2>Bring your courses here</h2>
          <p>Choose a local course folder to start learning offline.</p>
          <button onClick={settings}>
            Choose folder <ChevronRight />
          </button>
        </section>
      ) : (
        <div className="gridCards">
          {data.map(
            (
              {
                sourceId,
                sourceType,
                course,
                stats,
                total,
                completed,
                resume,
                canDelete,
              },
              i,
            ) => {
              const path = pathFor(sourceId, course.slug);
              return (
                <article key={path}>
                  <div className={"cover tone" + (i % 4)}>
                    <BookOpen size={68} />
                    <span>
                      <HardDrive />
                      {labels[sourceType] ?? "Local"}
                    </span>
                    {sourceType === "local" && (
                      <SyncCourse
                        id={enc(sourceId) + "/" + enc(course.slug)}
                        name={course.name}
                        settings={settings}
                      />
                    )}
                  </div>
                  <section>
                    <a href={path}>
                      <h2>{course.name}</h2>
                    </a>
                    <p>
                      {stats.modules} modules · {stats.videos} videos ·{" "}
                      {stats.readings} readings
                    </p>
                    <small>
                      {(stats.totalBytes / 1048576).toLocaleString(undefined, {
                        maximumFractionDigits: 1,
                      })}{" "}
                      MB
                    </small>
                    <Meter done={completed} total={total} />
                    <div className="row">
                      <a href={path}>Overview</a>
                      {resume && (
                        <a
                          className="primary"
                          href={path + "/item/" + enc(resume)}
                        >
                          <MonitorPlay />
                          Resume
                        </a>
                      )}
                    </div>
                    {canDelete && (
                      <DeleteCourse
                        id={enc(sourceId) + "/" + enc(course.slug)}
                        name={course.name}
                        onDeleted={set}
                      />
                    )}
                  </section>
                </article>
              );
            },
          )}
        </div>
      )}
    </main>
  );
}
function Course({
  settings,
  path,
  id,
  itemId,
}: {
  path: string;
  id: string;
  itemId?: string;
  settings: () => void;
}) {
  const { data: c, error, set } = useData<Detail>("/api/courses/" + id);
  const [hidden, hide] = useState(
    () => matchMedia("(max-width: 780px)").matches,
  );
  const [failed, fail] = useState(false);
  const pending = useRef(Promise.resolve());
  if (!c)
    return <main>{error ? "Course unavailable" : "Loading course…"}</main>;
  const modules = c.modules;
  const items = modules.flatMap((m) => m.lessons.flatMap((l) => l.items));
  const index = items.findIndex((i) => i.id === itemId),
    item = items[index];
  const done = (id: string) => !!c.progress[id]?.completed;
  const link = (id: string) => path + "/item/" + enc(id);
  function save(idItem: string, p: Progress) {
    set((old) => old && { ...old, progress: { ...old.progress, [idItem]: p } });
    pending.current = pending.current
      .then(async () => {
        await api("/api/progress/" + id + "/" + enc(idItem), "PUT", p);
        fail(false);
      })
      .catch(() => fail(true));
  }
  const tree = modules.map((m, n) => {
    const list = m.lessons.flatMap((l) => l.items);
    const count = list.filter((i) => done(i.id)).length;
    return (
      <details
        className="module"
        id={"module" + n}
        key={m.id}
        open={!item || list.includes(item)}
      >
        <summary>
          <small>
            Module {n + 1} · {count}/{list.length}
          </small>
          <h3>{m.name}</h3>
        </summary>
        {m.lessons.map((l) => (
          <details key={l.id} open>
            <summary>{l.name}</summary>
            {l.items.map((i) => (
              <div
                className={"lesson " + (item === i ? "selected" : "")}
                key={i.id}
              >
                <a href={link(i.id)}>
                  {i.type === "video" ? <PlayCircle /> : <BookOpen />}
                  {i.name}
                </a>
                <button
                  aria-label={"Complete " + i.name}
                  aria-pressed={done(i.id)}
                  className={"tick " + (done(i.id) ? "done" : "")}
                  onClick={() =>
                    save(i.id, {
                      ...(c.progress[i.id] ?? {
                        positionSeconds: 0,
                        durationSeconds: 0,
                      }),
                      completed: !done(i.id),
                    })
                  }
                >
                  {done(i.id) && <Check />}
                </button>
              </div>
            ))}
          </details>
        ))}
      </details>
    );
  });
  if (itemId && !item)
    return (
      <main>
        Item unavailable. <a href={path}>View course</a>
      </main>
    );
  return (
    <>
      {failed && <p role="alert">Progress could not be saved.</p>}
      <div className="courseBar">
        <button
          aria-label="Toggle syllabus"
          aria-expanded={!hidden}
          onClick={() => hide(!hidden)}
        >
          <PanelLeft />
        </button>
        <a href="/">Library</a>
        <ChevronRight />
        <a href={path}>{c.course.name}</a>
        {item && (
          <nav>
            {index > 0 && (
              <a href={link(items[index - 1].id)}>
                <ChevronLeft />
                Previous
              </a>
            )}
            {index + 1 < items.length && (
              <a href={link(items[index + 1].id)}>
                Next
                <ChevronRight />
              </a>
            )}
          </nav>
        )}
      </div>
      <div className="layout">
        {!hidden && (
          <aside>
            <h2>Course content</h2>
            <Meter
              done={items.filter((i) => done(i.id)).length}
              total={items.length}
            />
            {item
              ? tree
              : modules.map((m, n) => {
                  const all = m.lessons.flatMap((l) => l.items);
                  return (
                    <a
                      className="moduleLink"
                      key={m.id}
                      href={"#module" + n}
                      onClick={() =>
                        document
                          .getElementById("module" + n)
                          ?.setAttribute("open", "")
                      }
                    >
                      <span>
                        {n + 1}. {m.name}
                      </span>
                      <small>
                        {all.filter((i) => done(i.id)).length}/{all.length}
                      </small>
                    </a>
                  );
                })}
          </aside>
        )}
        <main>
          {item ? (
            <Player
              id={id}
              item={item}
              progress={c.progress[item.id]}
              save={(p) => save(item.id, p)}
            />
          ) : (
            <>
              <div className="row overviewActions">
                <small className="label">COURSE OVERVIEW</small>
                {c.sourceType === "local" && (
                  <SyncCourse
                    id={id}
                    name={c.course.name}
                    settings={settings}
                  />
                )}
                {c.canDelete && (
                  <DeleteCourse
                    id={id}
                    name={c.course.name}
                    onDeleted={() => location.replace("/")}
                  />
                )}
              </div>
              <h1>{c.course.name}</h1>
              <p>
                {modules.length} modules · {items.length} activities
              </p>
              {tree}
              {!!c.notDownloadedItems.length && (
                <details className="module">
                  <summary>
                    Not Downloaded on Coursera ({c.notDownloadedItems.length})
                  </summary>
                  {c.notDownloadedItems.map((i, n) => (
                    <p key={n}>
                      <a
                        href={
                          i.url &&
                          /^https:\/\/(www\.)?coursera\.org\//i.test(i.url)
                            ? i.url
                            : "https://www.coursera.org/learn/" +
                              enc(c.course.slug)
                        }
                      >
                        {i.name}
                      </a>{" "}
                      · {i.reason}
                    </p>
                  ))}
                </details>
              )}
            </>
          )}
        </main>
      </div>
    </>
  );
}
export function App() {
  const [dark, setDark] = useState(
    () => document.documentElement.dataset.theme === "dark",
  );
  const themeLabel = dark ? "Switch to light mode" : "Switch to dark mode";
  function toggleTheme() {
    const theme = dark ? "light" : "dark";
    document.documentElement.dataset.theme = theme;
    setDark(!dark);
    try {
      localStorage.setItem("slatedock.theme", theme);
    } catch {
      /* Storage can be disabled. */
    }
  }
  const [, route, source, slug, , item] = location.pathname.split("/");
  const [modal, open] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(
    () =>
      bindKeys((e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
          e.preventDefault();
          if (!document.querySelector("dialog[open]")) open("search");
        }
      }),
    [],
  );
  useEffect(() => {
    if (modal) {
      dialog.current?.showModal();
      dialog.current?.querySelector("input")?.focus();
    }
  }, [modal]);
  return (
    <>
      <header>
        <a className="brand" href="/">
          <LibraryBig />
          Slatedock
        </a>
        <button
          aria-label="Search library"
          className="search"
          onClick={() => open("search")}
        >
          <Search />
          <span>Search library</span>
          <kbd>⌘ / Ctrl K</kbd>
        </button>
        <div className="actions">
          <button
            title={themeLabel}
            aria-label={themeLabel}
            onClick={toggleTheme}
          >
            {dark ? <Sun /> : <Moon />}
          </button>
          <button aria-label="Settings" onClick={() => open("settings")}>
            <Settings />
          </button>
        </div>
      </header>
      {route === "downloads" ? (
        <Downloads settings={() => open("settings")} />
      ) : route === "course" && slug ? (
        <Course
          settings={() => open("settings")}
          path={"/course/" + source + "/" + slug}
          id={source + "/" + slug}
          itemId={item && decodeURIComponent(item)}
        />
      ) : (
        <Home settings={() => open("settings")} />
      )}
      <dialog ref={dialog} onClose={() => open("")}>
        <button
          className="close"
          aria-label="Close"
          onClick={() => dialog.current?.close()}
        >
          <X />
        </button>
        {modal === "search" ? <SearchBox /> : modal && <Sources />}
      </dialog>
    </>
  );
}
