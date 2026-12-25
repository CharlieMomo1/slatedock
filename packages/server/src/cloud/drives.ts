import {
  checked,
  CloudProvider,
  headersFor,
  mimeFor,
  parts,
  responseStream,
  type Config,
  type Range,
} from "./base.js";

type Entry = {
  id: string;
  name: string;
  size?: number | string;
  folder?: unknown;
  mimeType?: string;
  "@microsoft.graph.downloadUrl"?: string;
};
const google = "https://www.googleapis.com/drive/v3/files";
const graph = "https://graph.microsoft.com/v1.0/me/drive";
const folderMime = "application/vnd.google-apps.folder";
const enc = encodeURIComponent;
const json = { "Content-Type": "application/json" };
const folder = (e: Entry) => !!e.folder || e.mimeType === folderMime;
export function googleClientId() {
  // A configured proxy may supply the secret during token exchange.
  if (
    process.env.SLATEDOCK_GOOGLE_CLIENT_SECRET?.trim() ||
    process.env.SLATEDOCK_GOOGLE_TOKEN_PROXY_URL?.trim()
  )
    return process.env.SLATEDOCK_GOOGLE_CLIENT_ID?.trim();
}

// Only these deliberately limited messages may reach the callback page or logs.
export class OAuthError extends Error {}
export function providerError(
  data: { error?: unknown; error_description?: unknown },
  sensitive: unknown[],
) {
  const fields = [data.error, data.error_description].filter(
    (v): v is string => typeof v === "string" && !!v.trim(),
  );
  if (!fields.length) return;
  let message = fields.join(": ");
  for (const value of sensitive) {
    if (typeof value === "string" && value) {
      message = message
        .replaceAll(value, "[redacted]")
        .replaceAll(encodeURIComponent(value), "[redacted]");
    }
  }
  return new OAuthError(
    message
      .replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]+/g, " ")
      .trim()
      .slice(0, 1024),
  );
}

function googleTokenProxy(value: string) {
  const url = URL.parse(value);
  if (
    !url ||
    url.username ||
    url.password ||
    url.hash ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    )
  )
    throw new OAuthError(
      "Invalid SLATEDOCK_GOOGLE_TOKEN_PROXY_URL. Use HTTPS or loopback HTTP.",
    );
  return url.href;
}
export function oauth(config: Config) {
  const google = config.type === "gdrive";
  const ms = "https://login.microsoftonline.com/common/oauth2/v2.0/";
  return {
    authorize: google
      ? "https://accounts.google.com/o/oauth2/v2/auth"
      : ms + "authorize",
    token: google ? "https://oauth2.googleapis.com/token" : ms + "token",
    scope: google
      ? "https://www.googleapis.com/auth/" +
        (config.writable ? "drive.file" : "drive.readonly")
      : "offline_access " +
        (config.writable ? "Files.ReadWrite.AppFolder" : "Files.Read"),
  };
}
export async function exchange(
  c: Config,
  values: Record<string, string>,
  request = fetch,
) {
  const body = new URLSearchParams({ client_id: c.clientId!, ...values });
  const useDefault =
    c.type === "gdrive" &&
    c.defaultGoogleClient &&
    c.clientId === googleClientId();
  const secret = useDefault
    ? process.env.SLATEDOCK_GOOGLE_CLIENT_SECRET?.trim()
    : c.clientSecret;
  const proxy =
    useDefault && process.env.SLATEDOCK_GOOGLE_TOKEN_PROXY_URL?.trim();
  if (secret) body.set("client_secret", secret);
  const endpoint = proxy ? googleTokenProxy(proxy) : oauth(c).token;
  const response = await request(endpoint, {
    method: "POST",
    body,
    redirect: "error",
  });
  const data = await response.json().catch(() => null);
  const failure =
    data &&
    providerError(data, [
      secret,
      values.code,
      values.code_verifier,
      values.refresh_token,
      data.access_token,
      data.refresh_token,
      data.id_token,
    ]);
  if (failure) throw failure;
  if (!response.ok || !data?.access_token)
    throw new OAuthError(
      response.ok
        ? "Token response did not include an access token."
        : "Token exchange failed (HTTP " + response.status + ").",
    );
  if (data.refresh_token) c.refreshToken = data.refresh_token;
  return {
    value: String(data.access_token),
    until: Date.now() + Number(data.expires_in ?? 3600) * 1000 - 60000,
  };
}
async function* chunks(stream: NodeJS.ReadableStream, size: number) {
  const width = 10 * 1024 * 1024;
  let sent = 0,
    buf = Buffer.alloc(Math.min(width, size)),
    filled = 0;
  for await (const chunk of stream) {
    const bytes = Buffer.from(chunk);
    for (let offset = 0; offset < bytes.length;) {
      if (sent >= size) throw Error("Unexpected upload size");
      const n = bytes.copy(buf, filled, offset, offset + buf.length - filled);
      filled += n;
      offset += n;
      if (filled === buf.length) {
        yield { start: sent, buf };
        sent += filled;
        filled = 0;
        buf = Buffer.alloc(Math.min(width, size - sent));
      }
    }
  }
  if (sent !== size) throw Error("Incomplete upload");
}
abstract class Drive extends CloudProvider {
  private refresh?: Promise<void>;
  private token?: Awaited<ReturnType<typeof exchange>>;
  private listings = new Map<string, Entry[]>();
  constructor(
    id: string,
    config: Config,
    request = fetch,
    private save: () => Promise<void> = async () => {},
  ) {
    super(id, config, request);
  }
  protected async api(url: string, init: RequestInit = {}) {
    if (!this.token || this.token.until < Date.now()) {
      this.refresh ??= exchange(
        this.config,
        {
          grant_type: "refresh_token",
          refresh_token: this.config.refreshToken!,
        },
        this.request,
      )
        .then(async (token) => {
          this.token = token;
          await this.save();
        })
        .finally(() => {
          this.refresh = undefined;
        });
      await this.refresh;
    }
    return checked(this.request, url, {
      ...init,
      headers: {
        ...init.headers,
        Authorization: "Bearer " + this.token!.value,
      },
    });
  }
  protected abstract children(id: string): Promise<Entry[]>;
  protected abstract create(parent: string, name: string): Promise<Entry>;
  protected abstract send(
    parent: string,
    name: string,
    size: number,
  ): Promise<string>;
  private async list(parent: string) {
    if (!this.listings.has(parent))
      this.listings.set(parent, await this.children(parent));
    return this.listings.get(parent)!;
  }
  private appRoot?: string;
  private async parent(dirs: string[], create = false) {
    let id =
      this.config.type === "gdrive" ? this.config.root || "root" : "root";
    if (this.type === "onedrive" && this.config.appFolder) {
      if (!this.appRoot) {
        const folder = await (
          await this.api(graph + "/special/approot")
        ).json();
        if (typeof folder.id !== "string" || !folder.id || folder.id === "root")
          throw Error("Missing OneDrive app folder");
        this.appRoot = folder.id;
      }
      id = this.appRoot!;
    }
    if (this.config.type === "onedrive" && this.config.root)
      dirs = [...parts(this.config.root), ...dirs];
    for (const name of dirs) {
      const entries = await this.list(id);
      let dir = entries.find((e) => e.name === name && folder(e));
      if (!dir && create) {
        dir = await this.create(id, name);
        entries.push(dir);
      }
      if (!dir) throw Error("Missing directory");
      id = dir.id;
    }
    return id;
  }
  async folders() {
    this.listings.clear();
    return (await this.list(await this.parent([])))
      .filter(folder)
      .map((e) => e.name);
  }
  protected async reserve(root: string) {
    this.listings.clear();
    const parent = await this.parent([]);
    const entries = await this.list(parent);
    if (entries.some((e) => e.name === root)) throw Error("Folder exists");
    const created = await this.create(parent, root);
    entries.push(created);
    return () => this.removeById(created.id);
  }
  protected async removeFolder(root: string) {
    const matches = (await this.list(await this.parent([]))).filter(
      (e) => e.name === root && folder(e),
    );
    if (matches.length !== 1 || !matches[0].id || matches[0].id === "root")
      throw Error("Missing or ambiguous folder");
    await this.removeById(matches[0].id);
  }
  private async removeById(id: string) {
    if (!id || id === "root" || id === this.config.root || id === this.appRoot)
      throw Error("Invalid folder");
    const url =
      this.type === "gdrive"
        ? google + "/" + enc(id) + "?supportsAllDrives=true"
        : item(id);
    const response = await this.api(url, { method: "DELETE" });
    await response.body?.cancel();
    this.listings.clear();
  }
  protected async file(path: string) {
    const segments = parts(path),
      name = segments.pop();
    const entries = await this.list(await this.parent(segments));
    const file = entries.find((e) => e.name === name && !folder(e));
    if (!file) throw Error("Missing file");
    return file;
  }
  async size(path: string) {
    return Number((await this.file(path)).size);
  }
  async upload(path: string, stream: NodeJS.ReadableStream, size: number) {
    const segments = parts(path),
      name = segments.pop()!;
    const parent = await this.parent(segments, true);
    if ((await this.list(parent)).some((e) => e.name === name))
      throw Error("Already exists");
    if (size === 0) {
      const response =
        this.type === "gdrive"
          ? await this.api(google + "?supportsAllDrives=true", {
              method: "POST",
              headers: json,
              body: JSON.stringify({
                name,
                parents: [parent],
                mimeType: "application/octet-stream",
              }),
            })
          : await this.api(
              item(parent) +
                ":/" +
                enc(name) +
                ":/content?@microsoft.graph.conflictBehavior=fail",
              { method: "PUT", body: new Uint8Array(0) },
            );
      await response.body?.cancel();
      this.listings.delete(parent);
      return;
    }
    const url = new URL(await this.send(parent, name, size));
    if (url.protocol !== "https:") throw Error("Invalid upload session");
    for await (const { start, buf } of chunks(stream, size)) {
      const end = start + buf.length;
      const res = await this.request(url.href, {
        method: "PUT",
        // Drive's 308 Resume Incomplete is an acknowledgement, not a redirect.
        redirect: "manual",
        headers: {
          "Content-Length": String(buf.length),
          "Content-Range": "bytes " + start + "-" + (end - 1) + "/" + size,
        },
        body: new Uint8Array(buf),
      });
      await res.body?.cancel();
      if (
        end === size
          ? ![200, 201].includes(res.status)
          : res.status !== (this.type === "gdrive" ? 308 : 202)
      )
        throw Error("Upload rejected");
    }
    this.listings.delete(parent);
  }
}
export class GoogleDriveProvider extends Drive {
  protected async children(id: string) {
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw Error("Invalid Google folder ID");
    const params = new URLSearchParams({
      q: "'" + id + "' in parents and trashed = false",
      fields: "nextPageToken,files(id,name,mimeType,size)",
      pageSize: "1000",
      supportsAllDrives: "true",
      includeItemsFromAllDrives: "true",
    });
    const entries: Entry[] = [];
    for (;;) {
      const data = await (await this.api(google + "?" + params)).json();
      entries.push(...data.files);
      if (!data.nextPageToken) return entries;
      params.set("pageToken", data.nextPageToken);
    }
  }
  protected async create(parent: string, name: string) {
    return (
      await this.api(google + "?supportsAllDrives=true", {
        method: "POST",
        headers: json,
        body: JSON.stringify({ name, mimeType: folderMime, parents: [parent] }),
      })
    ).json();
  }
  async download(path: string, range?: Range) {
    const file = await this.file(path);
    return responseStream(
      await this.api(
        google + "/" + enc(file.id) + "?alt=media&supportsAllDrives=true",
        { headers: headersFor(range) },
      ),
      range,
    );
  }
  protected async send(parent: string, name: string, size: number) {
    const res = await this.api(
      "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true",
      {
        method: "POST",
        headers: {
          ...json,
          "X-Upload-Content-Length": String(size),
          "X-Upload-Content-Type": mimeFor(name),
        },
        body: JSON.stringify({ name, parents: [parent] }),
      },
    );
    return res.headers.get("location")!;
  }
}
function item(id: string) {
  return graph + (id === "root" ? "/root" : "/items/" + enc(id));
}
export class OneDriveProvider extends Drive {
  protected async children(id: string) {
    let next = item(id) + "/children?$select=id,name,size,folder";
    const entries: Entry[] = [];
    while (next) {
      if (new URL(next).origin !== "https://graph.microsoft.com")
        throw Error("Invalid page");
      const data = await (await this.api(next)).json();
      entries.push(...data.value);
      next = data["@odata.nextLink"];
    }
    return entries;
  }
  protected async create(parent: string, name: string) {
    return (
      await this.api(item(parent) + "/children", {
        method: "POST",
        headers: json,
        body: JSON.stringify({
          name,
          folder: {},
          "@microsoft.graph.conflictBehavior": "fail",
        }),
      })
    ).json();
  }
  async download(path: string, range?: Range) {
    const result: Entry = await (
      await this.api(
        item((await this.file(path)).id) +
          "?$select=id,@microsoft.graph.downloadUrl",
      )
    ).json();
    const url = new URL(result["@microsoft.graph.downloadUrl"]!);
    if (url.protocol !== "https:") throw Error("Invalid download URL");
    return responseStream(
      await checked(this.request, url.href, { headers: headersFor(range) }),
      range,
    );
  }
  protected async send(parent: string, name: string) {
    const res = await this.api(
      item(parent) + ":/" + enc(name) + ":/createUploadSession",
      {
        method: "POST",
        headers: json,
        body: JSON.stringify({
          item: { "@microsoft.graph.conflictBehavior": "fail", name },
        }),
      },
    );
    return (await res.json()).uploadUrl;
  }
}
