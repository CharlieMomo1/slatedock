import { build } from "esbuild";
import { chmod, copyFile, readFile, writeFile } from "node:fs/promises";

const dist = "packages/server/dist";
const pkg = JSON.parse(await readFile("packages/server/package.json", "utf8"));
// Bundle workspace code and leave native modules and runtime assets to npm.
const { "@slatedock/shared": shared, ...dependencies } = pkg.dependencies;
await build({
  entryPoints: ["packages/server/src/cli.ts"],
  outfile: dist + "/cli.js",
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  external: Object.keys(dependencies),
  banner: { js: "#!/usr/bin/env node" },
});
await chmod(dist + "/cli.js", 0o755);
const release = {
  name: "slatedock",
  version: pkg.version,
  description:
    "A local course library, offline player and personal archive manager.",
  type: "module",
  bin: { slatedock: "cli.js" },
  files: ["cli.js", "web"],
  license: "MIT",
  repository: "github:CharlieMomo1/slatedock",
  engines: JSON.parse(await readFile("package.json", "utf8")).engines,
  dependencies,
};
await writeFile(
  dist + "/package.json",
  JSON.stringify(release, null, 2) + "\n",
);
for (const file of ["README.md", "LICENSE"])
  await copyFile(file, dist + "/" + file);
