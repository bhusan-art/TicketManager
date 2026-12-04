# Install the whole server with one command

This puts TicketManager on a fresh Ubuntu VM in about 15 minutes: Docker, the app, the
database, nightly backups, HTTPS and the firewall. The longer manual runbook is
[DEPLOY.md](DEPLOY.md); you only need it if something here doesn't fit.

## 1. Make the VM (Proxmox)

**Create VM** in the Proxmox web UI:

- ISO: **Ubuntu Server 24.04 LTS** (22.04 or Debian 12 also work).
- 2 CPU cores, 4 GB memory, 40 GB disk.
- Network: your LAN bridge (usually `vmbr0`). Options: turn on **QEMU Guest Agent**.

Install Ubuntu with **OpenSSH server** ticked. Give the VM a fixed address (a DHCP reservation
on your router, or a static IP during install), so phones and PCs always find it.

## 2. Decide the address and HTTPS

You'll be asked two things first. Pick the row that fits:

| Your situation                                                  | Address                                         | HTTPS         |
| --------------------------------------------------------------- | ----------------------------------------------- | ------------- |
| A domain, and port 80 of the VM is reachable from the internet  | `expenses.yourcompany.com` (DNS A record → VM)  | `letsencrypt` |
| Office-only, with or without a domain                           | the name, or just press Enter for the VM's IP   | `office`      |
| Your IT gave you a certificate                                  | the name on the certificate                     | `own`         |

- **letsencrypt** gives a certificate every browser trusts and renews itself. If the check fails
  (DNS not set yet, router not forwarding port 80), the script uses an office certificate for now
  and tries again the next time you run it.
- **office** makes a small certificate authority just for this server. Each phone and PC installs
  it once from `http://<address>/ca.crt` ([TLS.md](TLS.md) shows how), then there are no warnings.
- **own**: copy the certificate (with intermediates) to `/opt/ticketmanager/deploy/certs/fullchain.pem`
  and its key to `privkey.pem` before running the script.

Google sign-in needs a domain with **letsencrypt** (or a trusted **own** certificate). With an IP
address, people sign in with email and password.

## 3. Run the command

Sign in to the VM (`ssh you@<vm address>`) and paste:

```bash
curl -fsSL https://raw.githubusercontent.com/bhusan-art/TicketManager/main/deploy/install.sh | sudo bash
```

Answer the questions (press Enter to take the value in `[brackets]`):

1. **Address**: a name or the VM's IP (step 2).
2. **HTTPS**: `letsencrypt`, `office` or `own` (step 2).
3. **Your email and name**: you become the first admin.
4. **Time zone**: for the nightly backup (default Asia/Kolkata).
5. **Mailbox** that sends invitations: `gmail`, `microsoft`, `other` or `none` for now
   (details: [EMAIL.md](EMAIL.md)). With `none`, you add users with a temporary password.
6. **Google Client ID** (only with a domain and letsencrypt; Enter to skip).

Then it works by itself: installs Docker, downloads the app to `/opt/ticketmanager`, makes the
database password, sign-in secret and your first admin password, opens only ports 22, 80 and
443 in the firewall, gets the certificate, builds and starts the app, and runs
`deploy/preflight.sh` to check everything.

At the end it prints:

```
TicketManager is running

  Open:            https://expenses.yourcompany.com
  Sign in as:      you@yourcompany.com
  First password:  Tm-1a2b3c4d5e6f-XyZ...#7
```

**Write the first password down.** Sign in, change it under **Profile**, then remove the
`BOOTSTRAP_ADMIN_PASSWORD=` line from `/opt/ticketmanager/.env`. Keep a copy of `.env` in a
password manager: it holds the secrets and the backups don't include it.

With the **office** certificate it also prints the `/ca.crt` link and the certificate's
fingerprint, and reminds you to move `deploy/ca/root.key` to a USB stick.

## Updating

Run the same command again, or the shorter:

```bash
sudo /opt/ticketmanager/deploy/install.sh
```

It takes a backup, downloads the newest version, keeps all your settings, secrets and data,
rebuilds and restarts, and checks everything again. It never asks questions on an update.

## Changing answers later

To add a real mailbox, switch from the IP to a domain, move from `office` to `letsencrypt` or
add Google sign-in:

```bash
sudo /opt/ticketmanager/deploy/install.sh --reconfigure
```

It asks the questions again with your current answers as the defaults. The database password,
sign-in secret and all data stay. The old `.env` is saved as `.env.backup-<time>`.

## Options

| Option            | What it does                                                    |
| ----------------- | --------------------------------------------------------------- |
| `--reconfigure`   | Ask the questions again                                         |
| `--yes`           | No questions; answers come from `TM_*` variables (see below)    |
| `--dir <folder>`  | Install somewhere other than `/opt/ticketmanager`               |
| `--branch <name>` | Run another version than `main`                                 |
| `--no-firewall`   | Don't touch the firewall                                        |

Unattended install, e.g. from a Proxmox cloud-init script:

```bash
curl -fsSL https://raw.githubusercontent.com/bhusan-art/TicketManager/main/deploy/install.sh |
  sudo TM_ADDRESS=192.168.1.20 TM_HTTPS=office TM_ADMIN_EMAIL=you@yourcompany.com \
  TM_ADMIN_NAME="Your Name" TM_MAIL=none bash -s -- --yes
```

The mailbox variables (`TM_MAIL`, `TM_SMTP_*`) are listed at the top of `deploy/setup.sh`.

## If something goes wrong

The script stops at the first problem and says what to do. Fix it and run the same command
again: every step is safe to repeat.

| Message                                         | What to do                                                                                     |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `Let's Encrypt couldn't reach http://<name>`    | Check the DNS A record and that the router forwards port 80 to the VM, then run it again       |
| `files in /opt/ticketmanager were changed`      | Someone edited the app's files. `cd /opt/ticketmanager && git status` shows which              |
| `the app didn't start within 10 minutes`        | `cd /opt/ticketmanager && docker compose logs --tail=50 api web`                               |
| A FAIL line from preflight                      | It says what to fix. Run `cd /opt/ticketmanager && ./deploy/preflight.sh` again after fixing   |

Backups, restoring and logs are the same as in the manual runbook: [DEPLOY.md](DEPLOY.md)
sections 7 to 10.
