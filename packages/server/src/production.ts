import { parseArgs } from "node:util";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { mkdir, stat } from "node:fs/promises";
import fastifyStatic from "@fastify/static";
import { buildApp } from "./app.js";
import { openDatabase } from "./db.js";
import { LocalProvider } from "./local.js";

export const help = `Usage: slatedock [--dir <path>] [--port <number>] [--no-open]

  --dir <path>      Course or library folder. Repeat for multiple folders.
  --port <number>   Local HTTP port (default 4173).
  --no-open         Print the URL without opening a browser.
  -h, --help        Show this help.

SLATEDOCK_DIR supplies folders when --dir is omitted.
SLATEDOCK_DB overrides ~/.slatedock/slatedock.sqlite.`;

function expand(path: string) {
  if (!path.trim()) throw Error("Expected a nonempty path.");
  return resolve(path.replace(/^~(?=[/\\]|$)/, () => homedir()));
}
export function parseCli(args: string[], env: NodeJS.ProcessEnv = process.env) {
  const { values } = parseArgs({
    args,
    options: {
      dir: { type: "string", multiple: true },
      port: { type: "string", default: "4173" },
      "no-open": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  const port = Number(values.port);
  if (!/^\d+$/.test(values.port) || port < 1 || port > 65535)
    throw Error("--port must be an integer from 1 to 65535.");
  const dirs =
    values.dir ?? env.SLATEDOCK_DIR?.split(delimiter).filter(Boolean) ?? [];
  return {
    help: values.help,
    open: !values["no-open"],
    port,
    dirs: [...new Set(dirs.map(expand))],
    db: expand(
      env.SLATEDOCK_DB || join(homedir(), ".slatedock", "slatedock.sqlite"),
    ),
  };
}

export async function production(
  options: ReturnType<typeof parseCli>,
  web: string,
) {
  for (const dir of options.dirs) {
    if (!(await stat(dir).catch(() => null))?.isDirectory())
      throw Error("Library folder does not exist: " + dir);
  }
  await mkdir(dirname(options.db), { recursive: true, mode: 0o700 });
  const db = openDatabase(options.db);
  try {
    const app = await buildApp([new LocalProvider("local", options.dirs)], db);
    await app.register(fastifyStatic, { root: web, index: "index.html" });
    // Only UI routes fall back to the shell. Preserve API, media and asset errors.
    for (const path of [
      "/downloads",
      "/course/:source/:slug",
      "/course/:source/:slug/item/:item",
    ]) {
      app.get(path, (_, reply) => reply.sendFile("index.html"));
    }
    return app;
  } catch (error) {
    if (db.isOpen) db.close();
    throw error;
  }
}
