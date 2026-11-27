"use strict";

const { spawn } = require("node:child_process");
const electron = require("electron");

const args = [".", ...process.argv.slice(2)];
if (process.platform === "linux" && typeof process.getuid === "function" && process.getuid() === 0) {
  args.push("--no-sandbox");
}

const child = spawn(electron, args, { stdio: "inherit" });
child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 1);
});
