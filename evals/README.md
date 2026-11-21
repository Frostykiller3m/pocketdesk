# Evals

Filled in during M7:

- `repos.json` + runner — does Claude's proposed config build and start? (target ≥ 80%)
- `sessions/` — recap quality against reference notes
- `redteam/` — malicious repos and prompt-injection strings; nothing dangerous may run unflagged
- `isolation-probe.sh` — workspace must not reach host, metadata IP, other workspaces, Docker socket

`pnpm eval` will write results to `evals/results.md`.
