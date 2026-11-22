# Run Pocketdesk on your own PC (free)

Your PC does the work and Cloudflare Tunnel carries the traffic. You don't open any ports or
need a static IP, and it works behind campus or home NAT. The only cost is a domain on Cloudflare
(the cheapest ones run a few dollars a year). Everything else is free.

```
phone / lab PC ──https──> Cloudflare edge ──tunnel──> cloudflared ──http──> Caddy ──> web
                                                                              └──> workspaces
```

## What you need

- Ubuntu 22.04 or 24.04. That can be a spare PC, a VM, or **Windows 10/11 with WSL2**.
- 4+ CPU cores, 8+ GB RAM and 50+ GB free disk for a few workspaces.
- A domain whose DNS is managed by Cloudflare (free plan).

## 1. Windows only: WSL2

In PowerShell (as administrator):

```powershell
wsl --install -d Ubuntu-24.04
```

Then, in `%UserProfile%\.wslconfig`:

```ini
[wsl2]
memory=8GB
swap=0          # no swap file: workspace memory and keys never reach disk
```

Run `wsl --shutdown` and open Ubuntu again. If **Docker Desktop** is installed, turn off its WSL
integration for this distro. Pocketdesk uses Docker Engine inside Ubuntu.

## 2. Create the tunnel

1. Go to Cloudflare dashboard → **Zero Trust → Networks → Tunnels → Create a tunnel →
   Cloudflared**. Name it `pocketdesk` and copy the **token** (the long string after `--token`).
2. Under **Public hostnames**, add two entries. Both point at the same service:

   | Subdomain / domain  | Service type | URL                   |
   | ------------------- | ------------ | --------------------- |
   | `pd.example.com`    | HTTP         | `pocketdesk-caddy:80` |
   | `ws.pd.example.com` | HTTP         | `pocketdesk-caddy:80` |

   Two hostnames on purpose: workspace code runs on `ws.…`, so it can never read the app's
   cookies or call its API.

## 3. Install

```bash
git clone https://github.com/<you>/pocketdesk.git && cd pocketdesk
sudo infra/host/install-host.sh --domain pd.example.com --tunnel-token <token>
```

Docker's and gVisor's apt signing keys are pinned by fingerprint in `infra/host/pins.env`. If a
vendor rotates its key, the installer stops with "fingerprint mismatch" and prints the new one:
check it against the vendor's docs, update the pin, and run the installer again.

The installer:

- installs Docker Engine and gVisor from their signed apt repos (pinned keys, held versions);
- turns off swap and core dumps and applies the workspace firewall (now and at every boot);
- generates `.env.host` with fresh secrets (mode 0600). **Back it up**: `VAULT_MASTER_KEY`
  unlocks every encrypted home;
- pins every container image to its sha256 digest;
- builds the web, worker and template images;
- runs the worker on the host as `pocketdesk-worker` (root: LUKS and Docker), listening only on
  the private `pd-ctl` bridge;
- runs Postgres, web, Caddy and cloudflared with Docker Compose as `pocketdesk`;
- writes what got installed to `/var/lib/pocketdesk/installed-versions`.

Run it again any time to repair or update. Secrets and image digests are kept. Pass
`--update-images` to move to newer images on purpose.

## 4. Check it

- Open `https://pd.example.com` on your phone **on mobile data** (a different network).
- `sudo systemctl status pocketdesk pocketdesk-worker pocketdesk-firewall`
- `infra/host/compose.sh logs -f web`
- `sudo infra/iptables-workspaces.sh status` and `sudo infra/host-hardening.sh check`

## Day to day

| Task                 | Command                                                                               |
| -------------------- | ------------------------------------------------------------------------------------- |
| Update               | `git pull && sudo infra/host/install-host.sh`                                         |
| Stop / start         | `sudo systemctl stop pocketdesk pocketdesk-worker` / `start`                          |
| Logs                 | `journalctl -u pocketdesk-worker -f`, `infra/host/compose.sh logs -f`                 |
| Turn on GitHub login | add `GITHUB_ID` / `GITHUB_SECRET` to `.env.host`, `sudo systemctl restart pocketdesk` |
| Turn on push         | `npx web-push generate-vapid-keys`, add `VAPID_*` to `.env.host`, restart             |

## Notes

- **Sleep:** if the PC sleeps, Pocketdesk is offline. Set the power plan to never sleep while
  plugged in. Workspaces stop on their idle timer anyway.
- **WSL2:** Windows decides when WSL starts. Open Ubuntu once after a reboot (or add a Task
  Scheduler entry that runs `wsl -d Ubuntu-24.04 -u root -- true` at logon).
- **No domain?** Quick tunnels (`*.trycloudflare.com`) give only one random hostname. Pocketdesk
  needs two (app and workspaces), so a named tunnel on your own domain is required.
