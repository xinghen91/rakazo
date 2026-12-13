#!/usr/bin/env node
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const directory = path.resolve(import.meta.dirname, "..", "build", "offline-runtime");
const resources = [
  ["container-runtime.tar.xz", "container-runtime.json"],
  ["vmlinuz-arm64", "container-kernel.json"],
  ["postgres-image.oci.tar", "postgres-image.json"],
];

for (const [archiveName, descriptorName] of resources) {
  const archive = path.join(directory, archiveName);
  const descriptor = JSON.parse(fs.readFileSync(path.join(directory, descriptorName), "utf8"));
  const contents = fs.readFileSync(archive);
  const sha256 = createHash("sha256").update(contents).digest("hex");
  if (descriptor.sha256 !== sha256 || descriptor.size !== contents.length) {
    throw new Error(`${archiveName} does not match ${descriptorName}`);
  }
  process.stdout.write(`${archiveName}: ${(contents.length / 1e6).toFixed(1)} MB verified\n`);
}
