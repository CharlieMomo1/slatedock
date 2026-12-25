import { useEffect, useState } from "react";
import type { CourseManifest } from "@slatedock/shared";
export type Progress = {
  completed: boolean;
  positionSeconds: number;
  durationSeconds: number;
};
export type Detail = CourseManifest & {
  sourceType: string;
  progress: Record<string, Progress>;
  canDelete: boolean;
};
export type Item =
  Detail["modules"][number]["lessons"][number]["items"][number];
export type Card = Pick<Detail, "course" | "stats" | "canDelete"> & {
  sourceId: string;
  sourceType: string;
  total: number;
  completed: number;
  resume?: string;
};
export const enc = encodeURIComponent;
export const pathFor = (source: string, slug: string) =>
  "/course/" + enc(source) + "/" + enc(slug);
export const time = (n: number) =>
  Math.floor(n / 60) + ":" + String(Math.floor(n % 60)).padStart(2, "0");
export async function api<T>(
  url: string,
  method = "GET",
  data?: unknown,
): Promise<T> {
  const result = await fetch(url, {
    method,
    body: JSON.stringify(data),
    headers: data ? { "Content-Type": "application/json" } : {},
    keepalive: method === "PUT",
  });
  if (!result.ok) throw Error("Request failed (" + result.status + ")");
  return result.status === 204 ? (undefined as T) : result.json();
}
export function useData<T>(url: string) {
  const [data, set] = useState<T>();
  const [error, fail] = useState(false);
  useEffect(() => {
    let live = true;
    set(undefined);
    fail(false);
    if (url)
      api<T>(url)
        .then((d) => {
          if (live) set(d);
        })
        .catch(() => {
          if (live) fail(true);
        });
    return () => {
      live = false;
    };
  }, [url]);
  return { data, error, set };
}
export function bindKeys(handler: (e: KeyboardEvent) => void) {
  window.addEventListener("keydown", handler);
  return () => window.removeEventListener("keydown", handler);
}
