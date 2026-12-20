import { fileURLToPath } from "node:url";
import { help, parseCli, production } from "./production.js";

async function main() {
  const options = parseCli(process.argv.slice(2));
  if (options.help) {
    console.log(help);
    return;
  }
  const app = await production(
    options,
    fileURLToPath(new URL("./web/", import.meta.url)),
  );
  let url: string;
  try {
    url = await app.listen({ host: "127.0.0.1", port: options.port });
  } catch (error) {
    await app.close();
    throw error;
  }
  const close = () => {
    void app.close().catch(() => {
      process.exitCode = 1;
    });
  };
  process.once("SIGINT", close);
  process.once("SIGTERM", close);
  console.log("Slatedock is running at " + url);
  if (options.open) {
    try {
      const { default: open } = await import("open");
      const child = await open(url);
      child.once("error", () =>
        console.warn("Open the URL above in your browser."),
      );
    } catch {
      console.warn("Open the URL above in your browser.");
    }
  }
}
main().catch((e: NodeJS.ErrnoException) => {
  console.error(
    "Slatedock: " +
      (e.code === "EADDRINUSE"
        ? "Port already in use. Select another with --port."
        : e.message),
  );
  process.exitCode = 1;
});
