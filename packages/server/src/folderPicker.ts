import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { FastifyInstance } from "fastify";

const windowsPicker = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Application]::EnableVisualStyles()
$owner = [System.Windows.Forms.Form]::new()
$dialog = [System.Windows.Forms.FolderBrowserDialog]::new()
try {
  $owner.StartPosition = 'CenterScreen'
  $owner.ShowInTaskbar = $false
  $owner.TopMost = $true
  $owner.Opacity = 0
  $owner.Show()
  $owner.Activate()
  $owner.BringToFront()
  $dialog.Description = 'Choose a Slatedock folder'
  if ($dialog.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {
    [Console]::Write($dialog.SelectedPath)
  }
} finally {
  $dialog.Dispose()
  $owner.Dispose()
}
`;

const execute = promisify(execFile);
async function run(command: string, args: string[]) {
  const { stdout } = await execute(command, args, {
    windowsHide: true,
    encoding: "utf8",
  });
  return stdout;
}

export async function pickFolder(
  platform = process.platform,
  invoke = run,
): Promise<string | null> {
  async function select(command: string, args: string[]) {
    try {
      const output = await invoke(command, args);
      return (
        (platform === "win32" ? output : output.replace(/\r?\n$/, "")) || null
      );
    } catch (error) {
      const { code, stderr } = error as {
        code?: number | string;
        stderr?: string;
      };
      if (platform === "darwin" && stderr?.includes("(-128)")) return null;
      if (platform === "linux" && code === 1 && !stderr?.trim()) return null;
      throw error;
    }
  }
  switch (platform) {
    case "win32":
      return select("powershell.exe", [
        "-NoProfile",
        "-NonInteractive",
        "-STA",
        "-Command",
        windowsPicker,
      ]);
    case "darwin":
      return select("osascript", ["-e", "POSIX path of (choose folder)"]);
    case "linux":
      try {
        return await select("zenity", ["--file-selection", "--directory"]);
      } catch {
        return select("kdialog", ["--getexistingdirectory"]);
      }
    default:
      throw Error("Folder picker unavailable");
  }
}

export function registerFolderPicker(
  app: FastifyInstance,
  choose: () => Promise<string | null> = pickFolder,
) {
  let picking = false;
  app.post("/api/system/pick-folder", async (req, reply) => {
    const { origin, host } = req.headers;
    if (
      !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(
        req.raw.socket.remoteAddress ?? "",
      ) ||
      (origin !== undefined &&
        origin !== "http://" + host &&
        origin !== "https://" + host) ||
      req.headers["sec-fetch-site"] === "same-site"
    )
      return reply.code(403).send();
    if (picking) return reply.code(409).send();
    picking = true;
    try {
      return { path: await choose() };
    } catch {
      return reply
        .code(503)
        .send({
          message: "Folder picker unavailable. Enter the path manually.",
        });
    } finally {
      picking = false;
    }
  });
}
