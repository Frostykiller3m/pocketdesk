# No-trace checklist (lab and shared computers)

Pocketdesk's promise on a shared computer: after you sign out, **nothing of yours is left
on it**. That covers no files, secrets, cookies, cached pages, storage or credentials. This is how
to use it and how to check.

## Using a lab computer

1. Open a **Guest** (Chrome/Edge) or **InPrivate / private** window if you can. Then the browser
   doesn't keep history either.
2. Go to `https://<your host>/login/qr`, scan the code with Pocketdesk on your phone and tap
   **Approve**. The computer gets a Lab-mode session. Its cookie dies when the browser closes,
   pages are never cached, and there's no service worker, offline data, notifications or install
   prompt.
3. Work. Workspaces started here run in Lab mode: no file downloads or uploads, and in desktop
   workspaces no clipboard in either direction.
4. Press **Sign out and wipe this browser**. This:
   - revokes this session (your phone stays signed in);
   - stops your Lab-mode workspaces (your files stay in your encrypted home);
   - sends `Clear-Site-Data` (cookies, storage, cache);
   - clears the clipboard, Cache Storage, IndexedDB, local and session storage, and service
     workers;
   - lands on a page with no scripts that is never cached.
5. Close the browser window.

## Checking (the audit)

Windows (PowerShell, browsers closed):

```powershell
powershell -ExecutionPolicy Bypass -File evals\no-trace\no-trace.ps1 -PocketdeskHost pd.example.com `
  -Canaries "you@example.com","your-project-name"
```

Linux / macOS:

```bash
NT_CANARIES="you@example.com,your-project-name" evals/no-trace/no-trace.sh pd.example.com
```

It searches every Chrome, Edge, Brave and Firefox profile file for the Pocketdesk host and for
your **canaries** (strings only you had).

| Finding                                                         | Meaning                                    | Result |
| --------------------------------------------------------------- | ------------------------------------------ | ------ |
| A canary anywhere                                               | your data is on the computer               | FAIL   |
| Host in cookies, storage, HTTP cache, IndexedDB, service worker | site data left                             | FAIL   |
| Host in history, sessions, favicons, preferences, quota/metrics | the browser recorded the visit (URLs only) | warn   |
| Host in Chrome's _Code Cache_ for `/_next/static/*` only        | compiled public app code, no user data     | warn   |
| Recent files in Downloads, non-empty clipboard                  | check by hand                              | warn   |

Pass = **0 FAIL**. The warnings are things a website can't remove; a Guest/InPrivate window
avoids them.

### By hand (things a script can't see)

- [ ] **Win+V**: clear Windows clipboard history (and turn off cloud clipboard sync on lab PCs).
- [ ] **Downloads**: nothing of yours (Lab mode blocks code-server downloads; check the browser's
      own downloads list too).
- [ ] **Windows Credential Manager / browser password manager**: no saved Pocketdesk password.
      Pocketdesk has no passwords to save, but check.
- [ ] **Task bar / Start**: no installed Pocketdesk app (Lab mode suppresses the install prompt).

## What's automated

`test/e2e-no-trace.mjs` runs the whole flow in a real Chromium profile on disk. It signs in with
QR (Lab mode), saves a secret, visits pages, signs out and closes the browser. Then it runs
`no-trace.sh` with the user's email, the secret's name and its value as canaries. Result at the
time of writing: **0 leftovers, 0 canary hits**. The warnings are history/metadata and Chrome's
compiled copy of the public app bundle.

Found and fixed while building it:

- The HTTP cache kept the web manifest after sign-out. It's now `no-store`.
- The sign-out page loaded (and cached) app scripts. It's now a static `/bye` page with no
  scripts that is never cached.
- App scripts were cached for a year on Lab sessions. Lab browsers now get them as `no-store`,
  marked as Lab from the QR page onward.
- Chrome's V8 code cache can't be cleared or prevented by a site. That's why it's a documented
  warning.
