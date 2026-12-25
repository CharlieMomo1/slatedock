import React, { useId, useState } from "react";
import { FolderOpen } from "lucide-react";
import { api } from "./api.js";

export function FolderPath({
  value,
  onChange,
  folders = [],
}: {
  value: string;
  onChange: (path: string) => void;
  folders?: string[];
}) {
  const id = useId();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  async function browse() {
    setPending(true);
    setFailed(false);
    try {
      const { path } = await api<{ path: string | null }>(
        "/api/system/pick-folder",
        "POST",
      );
      if (path) onChange(path);
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }
  return (
    <>
      <div className="folderPath">
        <input
          required
          aria-label="Local folder path"
          placeholder="Absolute folder path"
          value={value}
          list={folders.length ? id : undefined}
          onChange={(e) => {
            setFailed(false);
            onChange(e.target.value);
          }}
        />
        {folders.length > 0 && (
          <datalist id={id}>
            {folders.map((path) => (
              <option key={path} value={path} />
            ))}
          </datalist>
        )}
        <button type="button" onClick={browse} disabled={pending}>
          <FolderOpen />
          {pending ? "Choosing…" : "Browse…"}
        </button>
      </div>
      {failed && (
        <p role="alert">
          Could not open the folder picker. Enter the folder path manually.
        </p>
      )}
    </>
  );
}
