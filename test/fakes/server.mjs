/* eslint-disable no-console -- test helper */
// Local stand-ins for GitHub's REST API and Anthropic's Messages API, so end-to-end tests run
// without network or keys. Start: node test/fakes/server.mjs [githubPort] [anthropicPort]
//   GitHub:    one repo, me/demo-app (README, package.json, setup hints).
//   Anthropic: answers each forced tool call (propose_environment, write_recap, write_tour,
//              propose_fix) with canned, schema-valid input; logs every request to stdout.
import { createServer } from "node:http";

const SHA = "d".repeat(40);
const FILES = {
  "README.md":
    "# demo-app\nA tiny web app.\n\n## Setup\n`npm install` then `npm start` (port 3000).\n",
  "package.json": JSON.stringify(
    { name: "demo-app", scripts: { start: "node server.js" } },
    null,
    2,
  ),
  "server.js": "require('http').createServer((q,s)=>s.end('demo-app is running')).listen(3000)\n",
};

const github = createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  const json = (code, body) => {
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const base = "/repos/me/demo-app";
  if (url.pathname === base)
    return json(200, { default_branch: "main", private: false, full_name: "me/demo-app" });
  if (url.pathname === `${base}/commits/main` || url.pathname === `${base}/commits/${SHA}`)
    return json(200, { sha: SHA });
  if (url.pathname === `${base}/git/trees/${SHA}`)
    return json(200, {
      truncated: false,
      tree: Object.entries(FILES).map(([path, c]) => ({ path, type: "blob", size: c.length })),
    });
  if (url.pathname.startsWith(`${base}/contents/`)) {
    const path = decodeURIComponent(url.pathname.slice(`${base}/contents/`.length));
    if (FILES[path] === undefined) return json(404, { message: "Not Found" });
    res.writeHead(200, { "content-type": "text/plain" });
    return res.end(FILES[path]);
  }
  json(404, { message: "Not Found" });
});

const ANSWERS = {
  propose_environment: {
    template: process.env.FAKE_TEMPLATE ?? "journey",
    aptPackages: ["libpq-dev"],
    setupCommands: ["echo setup-ran > SETUP_OK"],
    ports: [3000],
    startCommand: "npm start",
    envVarsNeeded: [],
    notes: "Node app; serves on 3000.",
  },
  write_recap: {
    summary: "You set up demo-app from GitHub and opened it in the editor.",
    stillRunning: ["the demo-app server on port 3000"],
    nextSteps: ["Add a test for the server", "Commit your changes"],
  },
  write_tour: {
    lines: [
      "demo-app is a tiny Node web server.",
      "server.js is the whole app; package.json has the scripts.",
      "Run it with npm start (port 3000).",
      "There are no tests yet.",
      "Start reading server.js.",
    ],
  },
};

const anthropic = createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const body = raw ? JSON.parse(raw) : {};
    const name = body.tool_choice?.name;
    console.log(`[fake-anthropic] ${req.method} ${req.url} tool=${name}`);
    const input = ANSWERS[name];
    if (req.method !== "POST" || !req.url.startsWith("/v1/messages") || !input) {
      res.writeHead(400, { "content-type": "application/json" });
      return res.end(
        JSON.stringify({
          type: "error",
          error: { type: "invalid_request_error", message: `no fake for ${name}` },
        }),
      );
    }
    res.writeHead(200, { "content-type": "application/json", "request-id": "req_fake" });
    res.end(
      JSON.stringify({
        id: "msg_fake",
        type: "message",
        role: "assistant",
        model: body.model,
        content: [{ type: "tool_use", id: "toolu_fake", name, input }],
        stop_reason: "tool_use",
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 10 },
      }),
    );
  });
});

const [gh = 4010, an = 4011] = process.argv.slice(2).map(Number);
github.listen(gh, "127.0.0.1", () => console.log(`[fake-github] http://127.0.0.1:${gh}`));
anthropic.listen(an, "127.0.0.1", () => console.log(`[fake-anthropic] http://127.0.0.1:${an}`));
