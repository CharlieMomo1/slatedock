import { mkdir, open, rename, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";

export class DownloadError extends Error {}
export class DownloadHttpError extends DownloadError {
  readonly retryable: boolean;
  constructor(
    url: string,
    readonly status: number,
    retry = false,
  ) {
    const hint = [401, 403].includes(status)
      ? " Check enrollment and CAUTH."
      : "";
    // Signed media URLs carry credentials in the query string.
    super(`HTTP ${status} at ${new URL(url).pathname}.${hint}`);
    this.retryable = retry || status >= 500 || status === 408 || status === 429;
  }
}
export class Control {
  private lifetime = new AbortController();
  get cancellation() {
    return this.lifetime.signal;
  }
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
    this.lifetime.abort();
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
        if (
          failures >= 4 ||
          (e instanceof DownloadError &&
            !(e instanceof DownloadHttpError && e.retryable))
        )
          throw e;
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
  direct?: (stream: Readable, size: number) => Promise<void>,
) {
  let refreshing: Promise<string> | undefined;
  async function get(signal: AbortSignal, method: string, range?: string) {
    const url = remote.url;
    const response = await request(trusted(url), {
      method,
      redirect: "manual",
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
      throw new DownloadHttpError(url, response.status, true);
    }
    if (
      !response.ok &&
      !(method === "HEAD" && [405, 501].includes(response.status))
    ) {
      await response.body?.cancel();
      throw new DownloadHttpError(url, response.status);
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
  // Bound scratch space even for a single multi-gigabyte file.
  if (direct && (!size || size > 400_000_000)) {
    if (ranged) {
      // Resume at a verified block boundary without restarting the cloud upload.
      async function* blocks() {
        for (let start = 0; start < size;) {
          const end = Math.min(size, start + 8 * 1024 * 1024) - 1;
          const data = await control.retry(async (signal) => {
            const res = await get(
              AbortSignal.any([signal, AbortSignal.timeout(120000)]),
              "GET",
              "bytes=" + start + "-" + end,
            );
            if (
              res.status !== 206 ||
              res.headers.get("content-range") !==
                "bytes " + start + "-" + end + "/" + size ||
              !res.body
            ) {
              await res.body?.cancel();
              throw new DownloadError("Invalid source range.");
            }
            const bytes = Buffer.alloc(end - start + 1);
            let pos = 0;
            for await (const chunk of res.body) {
              bytes.set(chunk, pos);
              pos += chunk.length;
            }
            if (pos !== bytes.length) throw Error("Incomplete block");
            return bytes;
          });
          await control.ready();
          progress(data.length);
          yield data;
          start = end + 1;
        }
      }
      const stream = Readable.from(blocks());
      try {
        await direct(stream, size);
      } finally {
        stream.destroy();
      }
      return size;
    }
    const response = await control.retry(() =>
      get(control.cancellation, "GET"),
    );
    const expected = size || Number(response.headers.get("content-length"));
    if (
      response.status !== 200 ||
      !response.body ||
      !Number.isSafeInteger(expected) ||
      expected <= 0
    ) {
      await response.body?.cancel();
      throw new DownloadError("Missing cloud transfer length.");
    }
    const body = response.body;
    const stream = Readable.from(
      (async function* () {
        let received = 0;
        for await (const chunk of body) {
          await control.ready();
          received += chunk.length;
          if (received > expected)
            throw new DownloadError("Invalid cloud transfer size.");
          progress(chunk.length);
          yield chunk;
        }
        if (received !== expected)
          throw new DownloadError("Incomplete cloud transfer.");
      })(),
    );
    try {
      await direct(stream, expected);
    } finally {
      stream.destroy();
    }
    return expected;
  }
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
