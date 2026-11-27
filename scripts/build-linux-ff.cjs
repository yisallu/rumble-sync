"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

if (process.platform !== "linux") {
  process.exit(0);
}

const root = path.join(__dirname, "..");
const source = path.join(root, "electron", "linux-ff.c");
const out = path.join(root, "electron", "linux-ff");
const required = process.env.RUMBLE_FF_REQUIRED === "1";

if (!fs.existsSync(source)) {
  console.warn("linux-ff.c is missing; skipping rumble helper build.");
  process.exit(required ? 1 : 0);
}

const compiler = process.env.CC || "gcc";
const result = spawnSync(compiler, ["-O2", "-Wall", "-o", out, source], {
  encoding: "utf8",
});

if (result.status !== 0 || !fs.existsSync(out)) {
  const detail = (result.stderr || result.stdout || result.error || "").toString().trim();
  console.warn(`Failed to compile Linux rumble helper with ${compiler}.`);
  if (detail) console.warn(detail);
  process.exit(required ? 1 : 0);
}

try {
  fs.chmodSync(out, 0o755);
} catch {
  // Non-fatal: execute bit may already be set.
}

console.log(`Built ${path.relative(root, out)}`);
