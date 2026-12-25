import React, { useState, useEffect, useRef } from "react";
import { Cloud, ShieldCheck, CloudUpload } from "lucide-react";
import { api, useData } from "./api.js";
export const labels: Record<string, string> = {
  local: "Local",
  gdrive: "Google Drive",
  onedrive: "OneDrive",
  s3: "S3",
  webdav: "WebDAV",
};
export function SyncCourse({
  id,
  name,
  settings,
}: {
  id: string;
  name: string;
  settings: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [move, setMove] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const sources = useData<
    { id: string; type: string; writable: boolean; name?: string }[]
  >(open ? "/api/sources" : "");
  const targets = sources.data?.filter((s) => s.type !== "local" && s.writable);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const destinationSourceId = new FormData(e.currentTarget).get(
      "destination",
    );
    setBusy(true);
    try {
      await api("/api/courses/" + id + "/sync-cloud", "POST", {
        destinationSourceId,
        deleteLocalAfterVerify: move,
      });
      location.assign("/downloads");
    } catch {
      setError(
        "Could not start sync. Check for an existing cloud copy or another active transfer.",
      );
      setBusy(false);
    }
  }
  return (
    <>
      <button
        className="syncAction"
        onClick={() => {
          setOpen(true);
          setError("");
          setMove(false);
          ref.current?.showModal();
        }}
      >
        <CloudUpload />
        Sync to cloud
      </button>
      <dialog
        aria-label="Sync to cloud"
        className="syncDialog"
        ref={ref}
        onClose={() => setOpen(false)}
        onCancel={(e) => {
          if (busy) e.preventDefault();
        }}
      >
        <small className="label">SYNC TO CLOUD</small>
        <h2>{name}</h2>
        <form onSubmit={submit}>
          {sources.error ? (
            <p role="alert">Unable to load cloud libraries.</p>
          ) : !targets ? (
            <p>Loading libraries…</p>
          ) : !targets.length ? (
            <p>Connect a writable cloud library to upload this course.</p>
          ) : (
            <>
              <label>
                Cloud library
                <select name="destination" required disabled={busy}>
                  {targets.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name ?? s.id} · {labels[s.type]}
                    </option>
                  ))}
                </select>
              </label>
              <p>
                All files in this course folder will be uploaded and checked
                against their local sizes.
              </p>
              <label className="moveOption">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={move}
                  onChange={(e) => setMove(e.target.checked)}
                />
                Remove local copy after verified upload
              </label>
              <p>
                {move
                  ? "Your notes and progress will move to the cloud course in this library. The local folder will be deleted."
                  : "Your files, notes and progress will stay on this device."}
              </p>
            </>
          )}
          {error && <p role="alert">{error}</p>}
          <div className="row">
            <button
              type="button"
              disabled={busy}
              onClick={() => ref.current?.close()}
            >
              Cancel
            </button>
            {targets?.length ? (
              <button className="primary" disabled={busy}>
                {busy ? "Starting…" : move ? "Move to cloud" : "Start sync"}
              </button>
            ) : (
              <button
                type="button"
                className="primary"
                onClick={() => {
                  ref.current?.close();
                  settings();
                }}
              >
                Storage settings
              </button>
            )}
          </div>
        </form>
      </dialog>
    </>
  );
}
function GoogleDriveGuide() {
  return (
    <>
      <p>
        Want zero OAuth setup? Install{" "}
        <a
          href="https://www.google.com/drive/download/"
          target="_blank"
          rel="noreferrer"
        >
          Google Drive for Desktop
        </a>{" "}
        and add your synced Drive folder under Local folders instead.
      </p>
      <details className="driveGuide">
        <summary>
          How to get a free Google Drive Client ID &amp; Secret — 2 min
        </summary>
        <ol>
          <li>
            Open{" "}
            <a
              href="https://console.cloud.google.com"
              target="_blank"
              rel="noreferrer"
            >
              Google Cloud Console
            </a>
            . Choose <b>New project</b>, name it Slatedock and select it. No
            billing is needed for this setup.
          </li>
          <li>
            Go to <b>APIs &amp; Services → Library → </b>
            <a
              href="https://console.cloud.google.com/apis/library/drive.googleapis.com"
              target="_blank"
              rel="noreferrer"
            >
              Google Drive API
            </a>{" "}
            and click <b>Enable</b>.
          </li>
          <li>
            Open{" "}
            <a
              href="https://console.cloud.google.com/auth/overview"
              target="_blank"
              rel="noreferrer"
            >
              Google Auth Platform → Overview
            </a>
            . Choose <b>Get started</b>, enter your app name and email, and
            select <b>External</b>. Add your Google account under{" "}
            <b>Audience → Test users</b>. In <b>Data Access</b>, add and save
            the scope <code>https://www.googleapis.com/auth/drive.file</code>
          </li>
          <li>
            Go to{" "}
            <a
              href="https://console.cloud.google.com/auth/clients"
              target="_blank"
              rel="noreferrer"
            >
              Clients
            </a>{" "}
            → <b>Create client → Desktop app</b>. Click <b>Create</b>. Copy the
            Client ID and Client Secret into the fields below, or download the
            JSON and copy both values from it. Keep them private.
          </li>
        </ol>
      </details>
    </>
  );
}
export function CloudForm() {
  const redirect = useData<{ url: string; defaults: Record<string, boolean> }>(
    "/api/cloud/redirect",
  );
  const [type, change] = useState("gdrive");
  const [writable, allow] = useState(true);
  const [connection, remember] = useState<{
    ticket: string;
    type: string;
    name: string;
    root: string;
    writable: boolean;
  }>();
  const [status, update] = useState("");
  const [result, show] = useState("");
  const [busy, setBusy] = useState(false);
  const drive = type === "gdrive" || type === "onedrive";
  const configured = redirect.data?.defaults[type];
  const [hasId, setHasId] = useState(false);
  const [hasSecret, setHasSecret] = useState(false);
  const google = type === "gdrive";
  const needsCustom = !configured || !writable || hasId || hasSecret;
  const ready = !needsCustom || (hasId && (!google || hasSecret));
  useEffect(() => {
    if (!connection || status !== "waiting") return;
    let live = true;
    let timer: number;
    async function poll() {
      try {
        const data = await api<{ status: string }>(
          "/api/cloud/status",
          "POST",
          { ticket: connection!.ticket },
        );
        if (!live) return;
        if (data.status === "waiting") {
          timer = window.setTimeout(poll, 1200);
          return;
        }
        if (data.status === "connected") {
          update("saving");
          try {
            await api("/api/sources", "POST", connection);
            location.reload();
          } catch {
            update("connected");
            show(
              "Authorized. Check folder access and the OS keyring, then retry connecting.",
            );
          }
          return;
        }
        update(data.status);
        if (data.status === "failed")
          show("Sign-in failed or expired. Try again.");
      } catch {
        if (!live) return;
        update("failed");
        show("Connection lost. Please sign in again.");
      }
    }
    timer = window.setTimeout(poll, 1200);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [connection, status]);
  function reset() {
    remember(undefined);
    update("");
    show("");
  }
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (drive && !ready) return;
    const command =
      (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") ||
      (drive ? "oauth" : "test");
    const form = new FormData(e.currentTarget);
    const data = {
      ...Object.fromEntries(form),
      name: String(form.get("name") || labels[type]),
      type,
      writable,
      ticket: connection?.ticket,
    };
    setBusy(true);
    show("");
    const popup =
      command === "oauth" ? window.open("about:blank", "_blank") : null;
    try {
      if (command === "oauth") {
        if (!popup) throw Error();
        popup.opener = null;
        const response = await api<{ ticket: string; url: string }>(
          "/api/cloud/oauth",
          "POST",
          data,
        );
        popup.location.href = response.url;
        remember({
          ticket: response.ticket,
          type,
          writable,
          name: data.name,
          root: String(form.get("root") ?? ""),
        });
        update("waiting");
      } else if (command === "save") {
        await api("/api/sources", "POST", data);
        location.reload();
      } else {
        const info = await api<{ folders: number }>(
          "/api/sources/test",
          "POST",
          data,
        );
        show("Connection successful · " + info.folders + " folders found");
      }
    } catch {
      popup?.close();
      show(
        command === "oauth"
          ? "Allow popups and check the OAuth client settings."
          : "Could not connect. Check the folder, credentials, permissions and OS keyring.",
      );
    } finally {
      setBusy(false);
    }
  }
  function field(
    name: string,
    label: string,
    placeholder = "",
    secret = false,
    required = false,
  ) {
    return (
      <label>
        {label}
        <input
          name={name}
          required={required}
          placeholder={placeholder}
          type={secret ? "password" : "text"}
          autoComplete="off"
          onChange={(e) => {
            if (name === "clientId") setHasId(!!e.target.value.trim());
            if (name === "clientSecret") setHasSecret(!!e.target.value.trim());
            if (name.startsWith("client")) reset();
            else show("");
          }}
        />
      </label>
    );
  }
  return (
    <details className="cloud">
      <summary>
        <Cloud /> Connect cloud storage
      </summary>
      <form autoComplete="off" onSubmit={submit}>
        <select
          disabled={busy || status === "saving"}
          aria-label="Storage service"
          value={type}
          onChange={(e) => {
            reset();
            setHasId(false);
            setHasSecret(false);
            allow(["gdrive", "onedrive"].includes(e.target.value));
            change(e.target.value);
          }}
        >
          {Object.entries(labels)
            .filter(([id]) => id !== "local")
            .map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
        </select>
        <fieldset
          disabled={busy || status === "waiting" || status === "saving"}
          key={type}
        >
          {!drive && (
            <>
              {field("name", "Library name", "My course library", false, true)}
              {field(
                "root",
                type === "s3" ? "Key prefix" : "Folder path",
                "Optional, relative to storage root",
              )}
              <label className="row">
                <input
                  type="checkbox"
                  checked={writable}
                  onChange={(e) => {
                    reset();
                    allow(e.target.checked);
                  }}
                />
                Enable Direct-to-Cloud uploads
              </label>
            </>
          )}
          {drive ? (
            <>
              <details open={configured === false || redirect.error}>
                <summary>Advanced options</summary>
                {google ? (
                  <GoogleDriveGuide />
                ) : (
                  <>
                    <p>Register this redirect URI in your OAuth app.</p>
                    <code>{redirect.data?.url ?? "Loading…"}</code>
                  </>
                )}
                {field(
                  "clientId",
                  "Custom OAuth Client ID",
                  configured ? "Use configured desktop client" : "Required",
                  false,
                  needsCustom,
                )}
                {field(
                  "clientSecret",
                  "Custom OAuth Client Secret",
                  google
                    ? needsCustom
                      ? "Required"
                      : "Use configured desktop client"
                    : "Optional for public clients",
                  true,
                  google && needsCustom,
                )}
                {field("name", "Library name", labels[type])}
                {field(
                  "root",
                  google
                    ? "Parent folder ID"
                    : writable
                      ? "App subfolder"
                      : "Folder path",
                  google ? "Drive root" : "Optional",
                )}
                <label>
                  Access
                  <select
                    value={writable ? "write" : "read"}
                    onChange={(e) => {
                      reset();
                      allow(e.target.value === "write");
                    }}
                  >
                    <option value="write">Direct-to-Cloud</option>
                    <option value="read">Read only (custom client)</option>
                  </select>
                </label>
              </details>
              <small>
                {type === "gdrive"
                  ? writable
                    ? "Drive file access covers files created or opened by this app."
                    : "Read-only Drive access"
                  : writable
                    ? "Access limited to this app’s OneDrive folder."
                    : "Files.Read"}
              </small>
              <button
                value="oauth"
                className="primary signIn"
                disabled={!ready}
              >
                <ShieldCheck />
                {status === "connected"
                  ? "Reconnect"
                  : "Sign in with " +
                    (type === "gdrive" ? "Google" : "Microsoft")}
              </button>
              {status === "waiting" && <p>Finish signing in in the new tab.</p>}
              {status === "saving" && <p>Connecting library…</p>}
            </>
          ) : type === "s3" ? (
            <>
              {field("endpoint", "S3 endpoint", "Leave blank for AWS")}
              {field("region", "Region", "us-east-1")}
              {field("bucket", "Bucket", "", false, true)}
              {field("accessKey", "Access key ID", "", false, true)}
              {field("secretKey", "Secret access key", "", true, true)}
            </>
          ) : (
            <>
              {field(
                "endpoint",
                "WebDAV endpoint",
                "https://example.org/dav/",
                false,
                true,
              )}
              {field("username", "Username")}
              {field("password", "Password or app password", "", true)}
            </>
          )}
          {(!drive || status === "connected") && (
            <>
              <p>
                Saved credentials use your operating system’s keyring. Testing
                checks folder listing access.
              </p>
              <div className="row">
                <button value="test" disabled={drive && status !== "connected"}>
                  Test connection
                </button>
                <button
                  className="primary"
                  value="save"
                  disabled={drive && status !== "connected"}
                >
                  Connect library
                </button>
              </div>
            </>
          )}
        </fieldset>
        {status === "waiting" && (
          <button type="button" onClick={reset}>
            Cancel sign-in
          </button>
        )}
        <p role="status">{busy ? "Connecting…" : result}</p>
      </form>
    </details>
  );
}
