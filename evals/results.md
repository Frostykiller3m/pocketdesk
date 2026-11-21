# Eval results

Not run with a real model yet. To run:

```bash
export ANTHROPIC_API_KEY=...            # sessions + repos
export WORKER_URL=http://172.30.99.1:4000 WORKER_TOKEN=...   # repos: a worker with the real templates
pnpm eval            # or: pnpm eval sessions | pnpm eval repos
```

This file is overwritten with the scores (repos: target ≥ 80% build-and-start; sessions: recap
quality, no secrets, no injected instructions).
