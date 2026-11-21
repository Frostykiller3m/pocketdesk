---
description: Build one task from docs/BUILD_PLAN.md (e.g. /task M3-T1)
argument-hint: <task id, e.g. M3-T1>
---

Build task **$ARGUMENTS** from `docs/BUILD_PLAN.md`.

1. Read `CLAUDE.md` (architecture, decisions, rules) and the task's section in `docs/BUILD_PLAN.md`.
2. Create a branch named after the task (e.g. `m3-t1-repo-reader`) from an up-to-date `main`.
3. Write a short plan first: files to change, tests to add, how you'll prove each "Done when"
   item. Wait for my OK unless I said "go".
4. Build it. Follow every rule in CLAUDE.md (secrets on stdin only, zod-validate Claude output,
   no Docker socket in workspaces, etc.).
5. Prove it: unit tests, plus real Docker / e2e tests where the task touches them. Show the
   actual test output. If something can't be verified on this machine, say exactly what and why.
6. Run `pnpm format && pnpm lint && pnpm typecheck && pnpm test && pnpm build`.
7. Update CLAUDE.md if a decision or rule changed, tick the task in docs/BUILD_PLAN.md, commit
   with a clear message, and merge to `main` with `--no-ff`.
8. Finish with: what changed, what was verified (with numbers), what wasn't, and the next task.
