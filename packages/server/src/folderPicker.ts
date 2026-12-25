import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { FastifyInstance } from "fastify";

const windowsPicker = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Application]::EnableVisualStyles()
$owner = [System.Windows.Forms.Form]::new()
try {
  $owner.StartPosition = 'CenterScreen'
  $owner.ShowInTaskbar = $false
  $owner.TopMost = $true
  $owner.Opacity = 0
  $owner.Show()
  $owner.Activate()
  $owner.BringToFront()
  try {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class SlatedockPicker {
    [ComImport, Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7")]
    private class FileOpenDialog {}

    // Keep the native IModalWindow and IFileDialog slots in order through GetResult.
    [ComImport, Guid("D57C7288-D4AD-4768-BE02-9D969532D960"),
     InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IFileOpenDialog {
        [PreserveSig] int Show(IntPtr owner);
        void SetFileTypes(uint count, IntPtr filters);
        void SetFileTypeIndex(uint index);
        void GetFileTypeIndex(out uint index);
        void Advise(IntPtr events, out uint cookie);
        void Unadvise(uint cookie);
        void SetOptions(uint options);
        void GetOptions(out uint options);
        void SetDefaultFolder(IShellItem folder);
        void SetFolder(IShellItem folder);
        void GetFolder(out IShellItem folder);
        void GetCurrentSelection(out IShellItem item);
        void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name);
        void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string name);
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
        void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
        void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
        void GetResult(out IShellItem item);
    }

    [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"),
     InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellItem {
        void BindToHandler(IntPtr context, ref Guid handler, ref Guid iid, out IntPtr result);
        void GetParent(out IShellItem parent);
        void GetDisplayName(uint format, [MarshalAs(UnmanagedType.LPWStr)] out string name);
    }

    public static string Choose(IntPtr owner) {
        const uint FOS_PICKFOLDERS = 0x20, FOS_FORCEFILESYSTEM = 0x40, FOS_PATHMUSTEXIST = 0x800;
        const uint SIGDN_FILESYSPATH = 0x80058000;
        const int Cancelled = unchecked((int)0x800704C7);
        var dialog = (IFileOpenDialog)new FileOpenDialog();
        IShellItem item = null;
        try {
            uint options;
            dialog.GetOptions(out options);
            dialog.SetOptions(options | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST);
            dialog.SetTitle("Choose a Slatedock folder");
            int hr = dialog.Show(owner);
            if (hr == Cancelled) return null;
            Marshal.ThrowExceptionForHR(hr);
            dialog.GetResult(out item);
            string path;
            item.GetDisplayName(SIGDN_FILESYSPATH, out path);
            return path;
        } finally {
            if (item != null) Marshal.ReleaseComObject(item);
            Marshal.ReleaseComObject(dialog);
        }
    }
}
'@
    $path = [SlatedockPicker]::Choose($owner.Handle)
  } catch {
    $dialog = [System.Windows.Forms.FolderBrowserDialog]::new()
    try {
      $dialog.Description = 'Choose a Slatedock folder'
      if ($dialog.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {
        $path = $dialog.SelectedPath
      }
    } finally {
      $dialog.Dispose()
    }
  }
  if ($path) { [Console]::Write($path) }
} finally {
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
        "-EncodedCommand",
        Buffer.from(windowsPicker, "utf16le").toString("base64"),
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
      return reply.code(503).send({
        message: "Folder picker unavailable. Enter the path manually.",
      });
    } finally {
      picking = false;
    }
  });
}
