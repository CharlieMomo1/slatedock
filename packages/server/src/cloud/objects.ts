import {
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  S3Client,
} from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { Readable } from "node:stream";
import { load } from "cheerio";
import {
  CloudProvider,
  checked,
  headersFor,
  mimeFor,
  parts,
  responseStream,
  validateRange,
  type Config,
  type Range,
} from "./base.js";

function endpoint(value: string) {
  const url = new URL(value);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" &&
        ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
    )
  )
    throw Error("Use HTTPS or loopback");
  return url.href.replace(/\/$/, "");
}
export class S3Provider extends CloudProvider {
  private client: S3Client;
  constructor(id: string, config: Config) {
    super(id, config);
    if (!config.bucket || !config.accessKey || !config.secretKey)
      throw Error("Missing S3 configuration");
    this.client = new S3Client({
      region: config.region || "us-east-1",
      endpoint: config.endpoint ? endpoint(config.endpoint) : undefined,
      forcePathStyle: !!config.endpoint,
      credentials: {
        accessKeyId: config.accessKey,
        secretAccessKey: config.secretKey,
      },
      requestChecksumCalculation: "WHEN_REQUIRED",
    });
  }
  private key(path: string) {
    return (
      (this.config.root ? parts(this.config.root).join("/") + "/" : "") + path
    );
  }
  private object(path: string) {
    return { Bucket: this.config.bucket!, Key: this.key(path) };
  }
  async folders() {
    const result: string[] = [];
    let token: string | undefined;
    do {
      const page = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.config.bucket,
          Prefix: this.key(""),
          Delimiter: "/",
          ContinuationToken: token,
        }),
      );
      for (const row of page.CommonPrefixes ?? [])
        if (row.Prefix) result.push(row.Prefix.slice(this.key("").length, -1));
      token = page.NextContinuationToken;
    } while (token);
    return result;
  }
  async size(path: string) {
    return (
      (await this.client.send(new HeadObjectCommand(this.object(path))))
        .ContentLength ?? -1
    );
  }
  async download(path: string, range?: Range) {
    const result = await this.client.send(
      new GetObjectCommand({ ...this.object(path), ...headersFor(range) }),
    );
    if (!(result.Body instanceof Readable)) throw Error("No stream");
    try {
      validateRange(
        result.$metadata.httpStatusCode!,
        result.ContentRange,
        range,
      );
    } catch (e) {
      result.Body.destroy();
      throw e;
    }
    return result.Body;
  }
  async upload(path: string, stream: NodeJS.ReadableStream, size: number) {
    await new Upload({
      client: this.client,
      queueSize: 2,
      partSize: 8 * 1024 * 1024,
      params: {
        ...this.object(path),
        Body: stream as Readable,
        ContentLength: size,
        ContentType: mimeFor(path),
      },
    }).done();
  }
}

export class WebDAVProvider extends CloudProvider {
  private base: string;
  private auth: Record<string, string>;
  constructor(id: string, config: Config, request = fetch) {
    super(id, config, request);
    this.base =
      endpoint(config.endpoint!) +
      (config.root
        ? "/" + parts(config.root).map(encodeURIComponent).join("/")
        : "") +
      "/";
    this.auth = config.username
      ? {
          Authorization:
            "Basic " +
            Buffer.from(
              config.username + ":" + (config.password ?? ""),
            ).toString("base64"),
        }
      : {};
  }
  private url(path: string) {
    return this.base + parts(path).map(encodeURIComponent).join("/");
  }
  async folders() {
    const res = await checked(this.request, this.base, {
      method: "PROPFIND",
      headers: { ...this.auth, Depth: "1", "Content-Type": "application/xml" },
      body: '<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>',
    });
    const $ = load(await res.text(), { xml: true });
    if (
      res.status !== 207 ||
      $.root()
        .children()
        .first()
        .prop("tagName")
        ?.toLowerCase()
        .split(":")
        .pop() !== "multistatus"
    )
      throw Error("Invalid WebDAV response");
    const root = decodeURIComponent(new URL(this.base).pathname);
    const names: string[] = [];
    $("*").each((_, el) => {
      if (!("name" in el) || el.name.split(":").pop() !== "response") return;
      const find = (tag: string) =>
        $(el)
          .find("*")
          .filter((_, n) => n.name.split(":").pop() === tag);
      if (!find("collection").length) return;
      const pathname = decodeURIComponent(
        new URL(find("href").first().text(), this.base).pathname,
      );
      const name = pathname.slice(root.length).replace(/\/$/, "");
      if (pathname.startsWith(root) && name && !name.includes("/"))
        names.push(name);
    });
    return names;
  }
  async size(path: string) {
    const res = await checked(this.request, this.url(path), {
      method: "HEAD",
      headers: this.auth,
    });
    return Number(res.headers.get("content-length") ?? -1);
  }
  async download(path: string, range?: Range) {
    return responseStream(
      await checked(this.request, this.url(path), {
        headers: { ...this.auth, ...headersFor(range) },
      }),
      range,
    );
  }
  private created = new Set<string>();
  async upload(path: string, stream: NodeJS.ReadableStream, size: number) {
    const dirs = parts(path).slice(0, -1);
    for (let i = 1; i <= dirs.length; i++) {
      const url = this.url(dirs.slice(0, i).join("/")) + "/";
      if (this.created.has(url)) continue;
      const res = await this.request(url, {
        method: "MKCOL",
        headers: this.auth,
        redirect: "error",
      });
      await res.body?.cancel();
      if (!res.ok && res.status !== 405) throw Error("Cannot create directory");
      this.created.add(url);
    }
    const res = await checked(this.request, this.url(path), {
      method: "PUT",
      headers: {
        ...this.auth,
        "Content-Length": String(size),
        "Content-Type": mimeFor(path),
        "If-None-Match": "*",
      },
      body: stream as unknown as BodyInit,
      duplex: "half",
    } as RequestInit);
    await res.body?.cancel();
  }
}
