# Triage after the tester round

1. Collect all **Tester feedback** issues (label `feedback`).
2. For each "where did you get stuck", write one line: the screen + the confusion.
3. Group duplicates and count them. The **top 3 by count** get fixed before submitting. Ties:
   prefer anything in steps 1–3 of the tester guide (first impressions).
4. For each fix:
   - open an issue;
   - make a branch with `/task` in Claude Code, giving it the issue text;
   - add a test that would have caught it (`test/journey.mjs` covers the main path).
5. Re-run `test/e2e-journey.sh` and the browser suites, tag `v0.1.1`, submit.

Track it here:

| #   | Problem (screen: what confused them) | Testers | Fix | PR  |
| --- | ------------------------------------ | ------- | --- | --- |
| 1   |                                      |         |     |     |
| 2   |                                      |         |     |     |
| 3   |                                      |         |     |     |
