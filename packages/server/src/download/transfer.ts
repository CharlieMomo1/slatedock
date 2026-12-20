import { mkdir, open, rename, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export class DownloadError extends Error {}
export class Control {
  private controller = new AbortController();
  private wake?: () => void;
  private gate?: Promise<void>;
  canceled = false;
  get paused() {
    return !!this.gate;
  }
  pause() {
    if (this.paused || this.canceled) return;
    this.gate = new Promise((resolve) => {
      this.wake = resolve;
    });
    this.controller.abort();
  }
  resume() {
    if (!this.paused) return;
    this.controller = new AbortController();
    this.gate = undefined;
    this.wake?.();
    this.wake = undefined;
  }
  cancel() {
    this.canceled = true;
    this.resume();
    this.controller.abort();
  }
  async ready() {
    while (this.gate) await this.gate;
    this.controller.signal.throwIfAborted();
    return this.controller.signal;
  }
  async retry<T>(fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    let failures = 0;
    for (;;) {
      const signal = await this.ready();
      try {
        return await fn(signal);
      } catch (e) {
        if (signal.aborted) continue;
        if (e instanceof DownloadError || failures >= 4) throw e;
        await delay(350 * 2 ** failures++, undefined, { signal }).catch(
          () => {},
        );
      }
    }
  }
}
export async function parallel<T>(
  tasks: T[],
  limit: number,
  run: (task: T) => Promise<void>,
) {
  let index = 0,
    failed = false;
  const results = await Promise.allSettled(
    Array.from({ length: Math.min(limit, tasks.length) }, async () => {
      while (!failed && index < tasks.length) {
        try {
          await run(tasks[index++]);
        } catch (e) {
          failed = true;
          throw e;
        }
      }
    }),
  );
  const failure = results.find((r) => r.status === "rejected");
  if (failure) throw failure.reason;
}
export type Remote = { url: string; refresh: () => Promise<string> };
export function trusted(value: string) {
  const u = new URL(value);
  if (
    u.protocol !== "https:" ||
    u.username ||
    u.password ||
    u.port ||
    !/(^|\.)(coursera\.org|coursera\.education|coursera-apps\.org|coursera-content\.com|cloudfront\.net|amazonaws\.com|coursera\.net)$/.test(
      u.hostname,
    )
  )
    throw new DownloadError("Unexpected file host.");
  return u.href;
}
export async function transfer(
  remote: Remote,
  file: string,
  control: Control,
  segments: number,
  progress: (bytes: number) => void,
  request = fetch,
) {
  let refreshing: Promise<string> | undefined;
  async function get(signal: AbortSignal, method: string, range?: string) {
    const url = remote.url;
    const response = await request(trusted(url), {
      method,
      redirect: "error",
      headers: {
        "accept-encoding": "identity",
        ...(range ? { Range: range } : {}),
      },
      signal,
    });
    if (response.status === 403) {
      await response.body?.cancel();
      if (url === remote.url) {
        refreshing ??= remote.refresh().finally(() => {
          refreshing = undefined;
        });
        remote.url = await refreshing;
      }
      throw Error("Refresh");
    }
    if (
      !response.ok &&
      !(method === "HEAD" && [405, 501].includes(response.status))
    ) {
      await response.body?.cancel();
      if (
        response.status >= 500 ||
        response.status === 429 ||
        response.status === 408
      )
        throw Error("Retry");
      throw new DownloadError("File unavailable (" + response.status + ").");
    }
    return response;
  }
  const head = await control.retry((signal) =>
    get(AbortSignal.any([signal, AbortSignal.timeout(30000)]), "HEAD"),
  );
  const size = head.ok ? Number(head.headers.get("content-length")) : 0;
  const ranged =
    size >= 5 * 1024 * 1024 &&
    head.headers.get("accept-ranges")?.toLowerCase() === "bytes";
  await mkdir(dirname(file), { recursive: true });
  const part = file + ".part";
  const handle = await open(part, "wx");
  let expected = size;
  try {
    const count = ranged ? segments : 1;
    const width = Math.ceil(size / count);
    await parallel(
      Array.from({ length: count }, (_, i) => i),
      count,
      async (i) => {
        let offset = i * width;
        const end = Math.min(size, (i + 1) * width) - 1;
        await control.retry(async (signal) => {
          if (!ranged && offset) {
            progress(-offset);
            offset = 0;
            await handle.truncate(0);
          }
          if (ranged && offset > end) return;
          // Long downloads are healthy as long as data keeps arriving.
          const idle = new AbortController();
          const timer = setTimeout(() => idle.abort(), 60000);
          try {
            const response = await get(
              AbortSignal.any([signal, idle.signal]),
              "GET",
              ranged ? "bytes=" + offset + "-" + end : undefined,
            );
            const length = Number(response.headers.get("content-length"));
            if (!ranged) expected = size || length;
            if (!Number.isSafeInteger(expected) || expected <= 0) {
              await response.body?.cancel();
              throw new DownloadError(
                "Server did not provide a verifiable file size.",
              );
            }
            if (
              !response.body ||
              response.status !== (ranged ? 206 : 200) ||
              (ranged &&
                response.headers.get("content-range") !==
                  "bytes " + offset + "-" + end + "/" + size)
            ) {
              await response.body?.cancel();
              throw new DownloadError("Invalid media response.");
            }
            const limit = ranged ? end + 1 : expected;
            for await (const chunk of response.body) {
              timer.refresh();
              signal.throwIfAborted();
              if (limit && offset + chunk.length > limit)
                throw new DownloadError("File exceeds advertised size.");
              let pos = 0;
              while (pos < chunk.length) {
                const { bytesWritten } = await handle.write(
                  chunk,
                  pos,
                  chunk.length - pos,
                  offset,
                );
                if (!bytesWritten) throw Error("Write failed");
                offset += bytesWritten;
                pos += bytesWritten;
                progress(bytesWritten);
              }
            }
            if (!offset || (limit && offset !== limit))
              throw Error("Incomplete file");
          } finally {
            clearTimeout(timer);
          }
        });
      },
    );
  } finally {
    await handle.close();
  }
  const actual = (await stat(part)).size;
  if (!actual || (expected && actual !== expected))
    throw new DownloadError("File length mismatch.");
  await rename(part, file);
  return actual;
}
