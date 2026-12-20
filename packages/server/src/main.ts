import { buildApp } from "./app.js";
import { openDatabase } from "./db.js";
import { LocalProvider } from "./local.js";
import { delimiter } from "node:path";
const dirs = process.env.SLATEDOCK_DIR?.split(delimiter).filter(Boolean) ?? [];
const app = await buildApp([new LocalProvider("local", dirs)]);
const db = openDatabase(process.env.SLATEDOCK_DB ?? "slatedock.sqlite");
app.addHook("onClose", async () => db.close());
console.log(await app.listen({ host: "127.0.0.1", port: 4173 }));
