import { buildApp } from "./app.js";
import { openDatabase } from "./db.js";
import { LocalProvider } from "./local.js";
import { delimiter } from "node:path";
const dirs = process.env.SLATEDOCK_DIR?.split(delimiter).filter(Boolean) ?? [];
const db = openDatabase(process.env.SLATEDOCK_DB ?? "slatedock.sqlite");
const app = await buildApp([new LocalProvider("local", dirs)], db);
console.log(await app.listen({ host: "127.0.0.1", port: 4173 }));
