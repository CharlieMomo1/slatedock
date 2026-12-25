import { randomBytes, randomUUID, createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { FastifyInstance } from "fastify";
import { CachedProvider, CloudProvider, parts, type Config } from "./base.js";
import {
  GoogleDriveProvider,
  OneDriveProvider,
  OAuthError,
  googleClientId,
  providerError,
  exchange,
  oauth,
} from "./drives.js";
import { WebDAVProvider, S3Provider } from "./objects.js";

async function entry(id: string) {
  const { AsyncEntry } = await import("@napi-rs/keyring");
  return new AsyncEntry("Slatedock", id);
}
export const vault = {
  async load(id: string) {
    return (await entry(id)).getPassword();
  },
  async save(id: string, value: string) {
    await (await entry(id)).setPassword(value);
  },
  async remove(id: string) {
    await (await entry(id)).deleteCredential();
  },
};
type Input = Config & { ticket?: string };
type Pending = {
  config: Config;
  state: string;
  verifier: string;
  status: "waiting" | "connected" | "failed";
};
export async function cloudSettings(
  app: FastifyInstance,
  db: DatabaseSync,
  request: typeof fetch,
  store = vault,
) {
  function callback() {
    const address = app.server.address();
    const port = address && typeof address !== "string" ? address.port : 4173;
    return "http://127.0.0.1:" + port + "/api/cloud/callback";
  }
  const defaults = {
    gdrive: googleClientId(),
    onedrive: process.env.SLATEDOCK_ONEDRIVE_CLIENT_ID?.trim(),
  };
  app.get("/api/cloud/redirect", () => ({
    url: callback(),
    defaults: { gdrive: !!defaults.gdrive, onedrive: !!defaults.onedrive },
  }));
  const pending = new Map<string, Pending>();
  const connected = new Map<string, CachedProvider>();
  const saved = new Map<
    string,
    { id: string; name: string; type: string; writable: boolean }
  >();
  function provider(id: string, c: Config, save = false) {
    const persist = async () => {
      if (save) await store.save(id, JSON.stringify(c));
    };
    switch (c.type) {
      case "gdrive":
        return new GoogleDriveProvider(id, c, request, persist);
      case "onedrive":
        return new OneDriveProvider(id, c, request, persist);
      case "s3":
        return new S3Provider(id, c);
      case "webdav":
        return new WebDAVProvider(id, c, request);
      default:
        throw Error();
    }
  }
  const rows = db
    .prepare(
      "SELECT id,type,root AS name FROM sources WHERE type!='local' AND root<>''",
    )
    .all() as { id: string; type: string; name: string }[];
  for (const row of rows) {
    saved.set(row.id, { ...row, writable: false });
    try {
      const config: Config = JSON.parse((await store.load(row.id))!);
      connected.set(
        row.id,
        new CachedProvider(provider(row.id, config, true), db),
      );
      saved.set(row.id, { ...row, writable: config.writable });
    } catch {
      app.log.warn("Cloud credential unavailable");
    }
  }
  function config(input: Input): Config {
    if (
      typeof input.name !== "string" ||
      !input.name.trim() ||
      input.name.length > 100
    )
      throw Error();
    const c: Config = {
      ...input,
      root: (input.root ?? "").replace(/^\/+|\/+$/g, ""),
      writable: input.writable === true,
    };
    if (c.root) parts(c.root);
    if (c.type === "gdrive" || c.type === "onedrive") {
      const slot = pending.get(input.ticket ?? "");
      if (
        slot?.status !== "connected" ||
        slot.config.type !== c.type ||
        (input.writable !== undefined && slot.config.writable !== c.writable)
      )
        throw Error();
      return { ...slot.config, root: c.root, name: c.name };
    }
    if (c.type !== "s3" && c.type !== "webdav") throw Error();
    return c;
  }
  app.post<{ Body: Input }>("/api/cloud/oauth", (req, reply) => {
    const c = req.body;
    if (c?.type !== "gdrive" && c?.type !== "onedrive")
      return reply.code(400).send();
    const custom = typeof c.clientId === "string" ? c.clientId.trim() : "";
    const clientId = custom || defaults[c.type];
    const secret =
      typeof c.clientSecret === "string" ? c.clientSecret.trim() : "";
    const writable = c.writable !== false;
    if (
      !clientId ||
      (!custom && (!writable || secret)) ||
      (c.type === "gdrive" && custom && !secret)
    )
      return reply.code(400).send();
    const config: Config = {
      type: c.type,
      clientId,
      defaultGoogleClient: c.type === "gdrive" && !custom,
      clientSecret: custom ? secret : undefined,
      appFolder: c.type === "onedrive" && writable,
      name: "",
      root: "",
      writable,
    };
    const state = randomUUID(),
      ticket = randomUUID(),
      verifier = randomBytes(48).toString("base64url");
    pending.set(ticket, {
      state,
      verifier,
      status: "waiting",
      config,
    });
    setTimeout(() => pending.delete(ticket), 600000).unref();
    const settings = oauth(config);
    const params = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: callback(),
      scope: settings.scope,
      state,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      ...(c.type === "gdrive"
        ? { access_type: "offline", prompt: "consent" }
        : {}),
    });
    return { ticket, url: settings.authorize + "?" + params };
  });
  app.get<{
    Querystring: {
      state: string;
      code?: string;
      error?: string;
      error_description?: string;
    };
  }>("/api/cloud/callback", async (req, reply) => {
    const { state, code } = req.query;
    const slot =
      state && Array.from(pending.values()).find((p) => p.state === state);
    reply
      .type("text/plain; charset=utf-8")
      .header("X-Content-Type-Options", "nosniff")
      .header("Cache-Control", "no-store")
      .header("Referrer-Policy", "no-referrer");
    if (!slot) return reply.code(400).send("Invalid or expired authorization.");
    slot.state = "";
    try {
      const failure = providerError(req.query, [
        code,
        state,
        slot.verifier,
        slot.config.clientSecret,
        slot.config.defaultGoogleClient
          ? process.env.SLATEDOCK_GOOGLE_CLIENT_SECRET
          : undefined,
      ]);
      if (failure) throw failure;
      if (typeof code !== "string" || !code)
        throw new OAuthError("Missing authorization code.");
      await exchange(
        slot.config,
        {
          code,
          code_verifier: slot.verifier,
          grant_type: "authorization_code",
          redirect_uri: callback(),
        },
        request,
      );
      if (!slot.config.refreshToken)
        throw new OAuthError(
          "No refresh token returned. Sign in again and grant offline access.",
        );
      slot.status = "connected";
      return "Authorized. Close this tab and return to Slatedock.";
    } catch (error) {
      slot.status = "failed";
      const provider = slot.config.type === "gdrive" ? "Google" : "Microsoft";
      const detail =
        error instanceof OAuthError
          ? error.message
          : "Could not contact the token endpoint. Please try again.";
      const message = provider + " authorization failed: " + detail;
      // Fastify logging is disabled by default in the desktop server.
      if (app.log.level === "silent" || !app.log.level) console.warn(message);
      else app.log.warn(message);
      return reply.code(400).send(message);
    }
  });
  app.post<{ Body: { ticket: string } }>("/api/cloud/status", (req) => ({
    status: pending.get(req.body?.ticket)?.status ?? "failed",
  }));
  app.post<{ Body: Input }>("/api/sources/test", async (req, reply) => {
    try {
      const p = provider(randomUUID(), config(req.body));
      const folders = await p.folders();
      return { folders: folders.length };
    } catch {
      return reply
        .code(400)
        .send({ message: "Check credentials, folder and permissions." });
    }
  });
  app.post<{ Params: { id: string } }>(
    "/api/sources/:id/test",
    async (req, reply) => {
      try {
        const p = connected.get(req.params.id)?.source;
        if (!(p instanceof CloudProvider)) throw Error();
        return { folders: (await p.folders()).length };
      } catch {
        return reply.code(400).send();
      }
    },
  );
  async function add(id: string, input: Input) {
    const c = config(input);
    const p = provider(id, c, true);
    await p.folders();
    await store.save(id, JSON.stringify(c));
    saved.set(id, { id, type: c.type, name: c.name, writable: c.writable });
    connected.set(id, new CachedProvider(p, db));
    db.prepare("INSERT INTO sources VALUES(?,?,?)").run(id, c.type, c.name);
    if (input.ticket) pending.delete(input.ticket);
  }
  async function remove(id: string) {
    if (!saved.has(id)) return false;
    await store.remove(id);
    connected.get(id)?.clear();
    connected.delete(id);
    saved.delete(id);
    return true;
  }
  return { saved, connected, add, remove };
}
