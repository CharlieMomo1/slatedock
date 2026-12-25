import { test } from "node:test";
import assert from "node:assert/strict";
import { buildApp } from "../src/app.js";
import { pickFolder } from "../src/folderPicker.js";

test("native pickers use fixed commands and preserve Unicode and spaces", async () => {
  assert.equal(
    await pickFolder("win32", async (command, args) => {
      assert.equal(command, "powershell.exe");
      assert.ok(args.includes("-STA"));
      assert.equal(args.at(-2), "-EncodedCommand");
      const script = Buffer.from(args.at(-1)!, "base64").toString("utf16le");
      assert.match(script, /TopMost = \$true/);
      assert.match(script, /DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7/);
      assert.match(script, /D57C7288-D4AD-4768-BE02-9D969532D960/);
      assert.match(
        script,
        /FOS_PICKFOLDERS \| FOS_FORCEFILESYSTEM \| FOS_PATHMUSTEXIST/,
      );
      assert.match(
        script,
        /if \(hr == Cancelled\) return null;\s+Marshal.ThrowExceptionForHR/,
      );
      assert.match(script, /GetDisplayName\(SIGDN_FILESYSPATH, out path\)/);
      assert.match(
        script,
        /Choose\(\$owner.Handle\)\s+} catch \{\s+\$dialog = \[System.Windows.Forms.FolderBrowserDialog\]/,
      );
      return "D:\\Études 2026";
    }),
    "D:\\Études 2026",
  );
  assert.equal(await pickFolder("win32", async () => ""), null);
  assert.equal(
    await pickFolder("darwin", async (command, args) => {
      assert.equal(command, "osascript");
      assert.deepEqual(args, ["-e", "POSIX path of (choose folder)"]);
      return "/Users/Test/My Courses/\n";
    }),
    "/Users/Test/My Courses/",
  );
  assert.equal(
    await pickFolder("darwin", async () => {
      throw { code: 1, stderr: "User canceled. (-128)" };
    }),
    null,
  );
  await assert.rejects(
    pickFolder("darwin", async () => {
      throw { code: 1, stderr: "No UI" };
    }),
  );
});

test("Linux falls back to kdialog only when zenity is unavailable or fails", async () => {
  const calls: string[][] = [];
  const result = await pickFolder("linux", async (command, args) => {
    calls.push([command, ...args]);
    if (command === "zenity") throw { code: "ENOENT" };
    return "/home/learner/数学\n";
  });
  assert.deepEqual(calls, [
    ["zenity", "--file-selection", "--directory"],
    ["kdialog", "--getexistingdirectory"],
  ]);
  assert.equal(result, "/home/learner/数学");
  let count = 0;
  assert.equal(
    await pickFolder("linux", async () => {
      count++;
      throw { code: 1, stderr: "" };
    }),
    null,
  );
  assert.equal(count, 1);
});

test("folder selection requires loopback and same origin, handles cancel and recovers from errors", async (t) => {
  let count = 0;
  const app = await buildApp([], undefined, undefined, undefined, async () => {
    count++;
    if (count === 1) throw Error("internal failure");
    if (count === 2) return null;
    return "/Courses";
  });
  t.after(() => app.close());
  const request = {
    method: "POST",
    url: "/api/system/pick-folder",
    remoteAddress: "127.0.0.1",
  } as const;
  for (const overrides of [
    { remoteAddress: "192.0.2.5" },
    { headers: { host: "example.com" } },
    { headers: { origin: "https://example.com" } },
    { headers: { "sec-fetch-site": "cross-site" } },
    { headers: { host: "localhost:4173", origin: "http://localhost:8000" } },
  ]) {
    assert.equal(
      (await app.inject({ ...request, ...overrides })).statusCode,
      403,
    );
  }
  assert.equal(count, 0);
  const failed = await app.inject(request);
  assert.equal(failed.statusCode, 503);
  assert.ok(!failed.body.includes("internal failure"));
  assert.deepEqual(
    (await app.inject({ ...request, remoteAddress: "::1" })).json(),
    { path: null },
  );
  assert.deepEqual(
    (
      await app.inject({
        ...request,
        headers: { host: "localhost:4173", origin: "http://localhost:4173" },
      })
    ).json(),
    { path: "/Courses" },
  );
});
