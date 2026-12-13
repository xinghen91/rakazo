import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { runPnpm } from "./pnpm.mjs";

if (process.platform !== "darwin" || process.arch !== "arm64") {
  throw new Error("Run this build on an Apple silicon Mac.");
}

const repo = path.resolve(import.meta.dirname, "..");
const desktop = path.join(repo, "apps/desktop");
const stage = path.join(desktop, "build", "local-package");
const output = path.join(desktop, "out", "local");
const manifest = JSON.parse(readFileSync(path.join(desktop, "package.json"), "utf8"));
const desktopRequire = createRequire(path.join(desktop, "package.json"));
const koffiRequire = createRequire(desktopRequire.resolve("koffi"));
const koffiNativeDir = path.join(
  path.dirname(koffiRequire.resolve("@koromix/koffi-darwin-arm64")),
  "darwin_arm64",
);
const bundleBase = `https://github.com/elie222/rakazo/releases/download/v${manifest.version}`;

mkdirSync(stage, { recursive: true });
runPnpm(["db:generate"], { cwd: repo, stdio: "inherit" });
runPnpm(["--filter", "@rakazo/web", "build"], { cwd: repo, stdio: "inherit" });
runPnpm(["--filter", "@rakazo/desktop", "build"], {
  cwd: repo,
  stdio: "inherit",
  env: { ...process.env, RAKAZO_DESKTOP_LOCAL_BUILD: "1" },
});
execFileSync(process.execPath, ["scripts/build-server-bundle.mjs", stage, bundleBase], {
  cwd: repo,
  stdio: "inherit",
});

// The installer carries only the pinned download descriptor. The server archive is published
// beside the release and fetched when someone chooses This computer.
const descriptor = JSON.parse(readFileSync(path.join(stage, "server-bundle.json"), "utf8"));
if (descriptor.url !== `${bundleBase}/rakazo-server-darwin-arm64-${manifest.version}.tar.xz`) {
  throw new Error("The local installer requires a network server bundle URL.");
}
rmSync(path.join(stage, `rakazo-server-darwin-arm64-${manifest.version}.tar.xz`), { force: true });

const config = {
  ...manifest.build,
  appId: "dev.rakazo.desktop.local",
  productName: "Rakazo Local",
  protocols: [],
  publish: null,
  directories: { ...manifest.build.directories, output },
  extraMetadata: { ...manifest.build.extraMetadata, productName: "Rakazo Local" },
  mac: {
    ...manifest.build.mac,
    icon: "assets/icon-macos.png",
    identity: "-",
    notarize: false,
    target: ["dmg"],
    extraResources: [
      ...manifest.build.mac.extraResources.filter(({ to }) => to !== "server-bundle.json"),
      { from: koffiNativeDir, to: "koffi/darwin_arm64" },
      { from: path.join(stage, "server-bundle.json"), to: "server-bundle.json" },
    ],
  },
};

const configFile = path.join(stage, "electron-builder.json");
writeFileSync(configFile, JSON.stringify(config, null, 2));
runPnpm(
  [
    "exec",
    "electron-builder",
    "--mac",
    "dmg",
    "--arm64",
    "--publish",
    "never",
    "--config",
    configFile,
  ],
  {
    cwd: desktop,
    stdio: "inherit",
  },
);
