# Evals

Filled in during M7:

- `repos.json` + runner — does Claude's proposed config build and start? (target ≥ 80%)
- `sessions/` — recap quality against reference notes
- `redteam/` — malicious repos and prompt-injection strings; nothing dangerous may run unflagged
- `isolation-probe.mjs` — runs inside a workspace (code-server ships Node, so it works in every
  template) and reports whether host, metadata, LAN, other workspaces or a Docker socket are
  reachable. Used by `test/e2e-isolation.sh`.

`pnpm eval` will write results to `evals/results.md`.
