import React, { useState, useEffect } from "react";
import { Cloud, ShieldCheck } from "lucide-react";
import { api, useData } from "./api.js";
export const labels: Record<string, string> = {
  local: "Local",
  gdrive: "Google Drive",
  onedrive: "OneDrive",
  s3: "S3",
  webdav: "WebDAV",
};
export function CloudForm() {
  const redirect = useData<{ url: string }>("/api/cloud/redirect");
  const [type, change] = useState("gdrive");
  const [writable, allow] = useState(false);
  const [ticket, remember] = useState("");
  const [status, update] = useState("");
  const [result, show] = useState("");
  const [busy, setBusy] = useState(false);
  const drive = type === "gdrive" || type === "onedrive";
  useEffect(() => {
    if (!ticket || status !== "waiting") return;
    const timer = setInterval(async () => {
      try {
        const data = await api<{ status: string }>(
          "/api/cloud/status",
          "POST",
          { ticket },
        );
        update(data.status);
        if (data.status === "failed")
          show("Sign-in failed or expired. Try again.");
      } catch {
        update("failed");
        show("Connection lost. Please sign in again.");
      }
    }, 1200);
    return () => clearInterval(timer);
  }, [ticket, status]);
  function reset() {
    remember("");
    update("");
    show("");
  }
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const command = (e.nativeEvent as SubmitEvent).submitter?.getAttribute(
      "value",
    );
    const data = {
      ...Object.fromEntries(new FormData(e.currentTarget)),
      type,
      writable,
      ticket,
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
        remember(response.ticket);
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
          onChange={name.startsWith("client") ? reset : () => show("")}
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
          aria-label="Storage service"
          value={type}
          onChange={(e) => {
            reset();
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
        <fieldset disabled={busy} key={type}>
          {field("name", "Library name", "My course library", false, true)}
          {field(
            "root",
            type === "gdrive"
              ? "Parent folder ID"
              : type === "s3"
                ? "Key prefix"
                : "Folder path",
            type === "gdrive" ? "root" : "Optional, relative to storage root",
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
          {drive ? (
            <>
              <p>Register this redirect URI in your OAuth app.</p>
              <code>{redirect.data?.url ?? "Loading…"}</code>
              {field("clientId", "OAuth client ID", "", false, true)}
              {field(
                "clientSecret",
                "Client secret",
                "Optional for public clients",
                true,
              )}
              <small>
                {type === "gdrive"
                  ? writable
                    ? "Drive file access covers files created or opened by this app."
                    : "Read-only Drive access"
                  : writable
                    ? "Files.ReadWrite"
                    : "Files.Read"}
              </small>
              <button value="oauth">
                <ShieldCheck />
                {status === "connected"
                  ? "Reconnect"
                  : "Sign in with " + labels[type]}
              </button>
              {status === "waiting" && <p>Finish signing in in the new tab.</p>}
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
        </fieldset>
        <p role="status">{busy ? "Connecting…" : result}</p>
      </form>
    </details>
  );
}
