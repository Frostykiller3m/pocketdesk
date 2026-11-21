#!/usr/bin/env node
/* eslint-disable no-console -- this script reports by printing */
// Runs INSIDE a workspace. Tries to reach things a workspace must never reach and prints one JSON
// line per target: {"target":..., "reachable":true|false}. Exit code 0 always; the caller decides.
// Usage: node isolation-probe.mjs host:port [host:port ...]   (or PROBE_TARGETS=a:1,b:2)
import { existsSync } from "node:fs";
import net from "node:net";

function probe(target, timeoutMs = 1500) {
  const [host, port] = target.split(":");
  return new Promise((resolve) => {
    const sock = net.connect({ host, port: Number(port) });
    const done = (reachable) => {
      sock.destroy();
      resolve({ target, reachable });
    };
    sock.setTimeout(timeoutMs, () => done(false));
    sock.once("connect", () => done(true));
    sock.once("error", (e) => done(e.code === "ECONNREFUSED" ? "refused" : false));
  });
}

const targets = process.env.PROBE_TARGETS
  ? process.env.PROBE_TARGETS.split(",")
  : process.argv.slice(2);
for (const t of targets) console.log(JSON.stringify(await probe(t)));
console.log(
  JSON.stringify({ target: "docker.sock", reachable: existsSync("/var/run/docker.sock") }),
);
