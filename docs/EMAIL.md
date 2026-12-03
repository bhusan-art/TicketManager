# Email: sending to real inboxes

TicketManager sends invitations, password resets and workflow notifications through an SMTP
mailbox. Out of the box it sends everything to **Mailpit**, a test mail catcher that runs next to
the app (http://localhost:8025 on the server). Mailpit keeps the emails for you to look at; **it
never delivers them to anyone**. That is why a new user does not receive their invitation until
you set up a real mailbox.

You can see where email goes right now in **Admin → Settings → Email delivery** and on the
**Dashboard → System status** card. While Mailpit is in use, the Users screens also show a yellow
"Emails are not reaching real inboxes yet" banner.

> No mailbox yet? You do not need email to add people. When you add a user, pick **Give them a
> temporary password**. You hand the password over (in person, phone or WhatsApp), and they must
> choose their own the first time they sign in. See [Without email](#without-email-temporary-passwords).

## What you need from your mailbox

| Setting         | What it is                                                          | Example                                     |
| --------------- | ------------------------------------------------------------------- | ------------------------------------------- |
| `SMTP_HOST`     | The provider's SMTP server                                          | `smtp.gmail.com`                            |
| `SMTP_PORT`     | `465` (TLS from the start) or `587` (STARTTLS)                      | `465`                                       |
| `SMTP_SECURE`   | `true` for port 465, `false` for 587 (465 is always treated as TLS) | `true`                                      |
| `SMTP_USER`     | The mailbox's full address (the account it signs in as)             | `expenses@yourcompany.com`                  |
| `SMTP_PASSWORD` | An **app password** for that mailbox (not its normal password)      | 16 letters from Google, spaces don't matter |
| `MAIL_FROM`     | The sender people see. Use the same address as `SMTP_USER`          | `TicketManager <expenses@yourcompany.com>`  |

Use a dedicated mailbox such as `expenses@yourcompany.com` rather than someone's personal one.
On port 587 the app refuses to send the password unless the server switches to an encrypted
connection (STARTTLS), so the password never travels in the clear.

### Gmail or Google Workspace (recommended)

1. Sign in to the sending mailbox and turn on **2-Step Verification**
   (Google Account → Security).
2. Open https://myaccount.google.com/apppasswords, create an app password named
   "TicketManager", and copy the 16 letters. (Workspace: your Google admin must allow
   2-Step Verification for the account.)
3. Use:

   ```
   SMTP_HOST=smtp.gmail.com
   SMTP_PORT=465
   SMTP_SECURE=true
   SMTP_USER=expenses@yourcompany.com
   SMTP_PASSWORD=abcdefghijklmnop
   MAIL_FROM=TicketManager <expenses@yourcompany.com>
   ```

Gmail sends up to about 500 emails a day from a normal account, more on Workspace, which is
plenty for expense workflows. Gmail rewrites the sender to the signed-in mailbox, so keep
`MAIL_FROM` on that same address.

### Microsoft 365 / Outlook

```
SMTP_HOST=smtp.office365.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=expenses@yourcompany.com
SMTP_PASSWORD=<the mailbox password or app password>
MAIL_FROM=TicketManager <expenses@yourcompany.com>
```

The mailbox needs **Authenticated SMTP** turned on (Microsoft 365 admin centre → Users → the
mailbox → Mail → Manage email apps). Microsoft is retiring username-and-password SMTP sign-in
(Basic authentication) for Exchange Online during 2026, so this may stop working, or may already
be blocked for your organisation. If the test email fails with a sign-in error, use a Google
mailbox or a sending service instead.

### Any other provider (Zoho, your hosting company, Brevo, Amazon SES, …)

Ask the provider for "SMTP settings" and fill in the same six values. Most offer port 587 with
STARTTLS (`SMTP_SECURE=false`) or 465 with SSL (`SMTP_SECURE=true`).

## Turning it on

On the server, in the TicketManager folder:

1. Either run `./deploy/setup.sh` again and answer the mailbox question (`gmail`, `microsoft` or
   `other`), or edit `.env` and replace the `SMTP_*` and `MAIL_FROM` lines.
2. Restart the worker, which is the part that sends email:

   ```
   docker compose up -d worker
   ```

   On your own PC with Docker Desktop, run the same command in the project folder.

3. In the app, open **Admin → Settings → Email delivery**. The status should say **Working** and
   show your mail server. Within a minute of restarting, the worker connects and signs in to the
   mail server to check the details (it does not send anything to do that).
4. Click **Send test email** (to yourself, or type another address) and check that inbox,
   including the spam folder. **Admin → Email log** shows whether it was sent or why it failed.
5. For people who were invited while email went to Mailpit: open each user and click
   **Resend invite**, or give them a temporary password.

## When it does not work

| Status / error                                            | What to do                                                                                |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| "Test catcher only"                                       | `SMTP_HOST` is still `mailpit`. Edit `.env`, then `docker compose up -d worker`.          |
| "refused the username or password … need an app password" | Use an app password, not the normal one. Check `SMTP_USER` is the full address.           |
| "Could not find the mail server"                          | Typo in `SMTP_HOST`, or the server has no internet/DNS.                                   |
| "No answer from host:port"                                | Wrong port, or the network blocks outgoing SMTP. Try 465 instead of 587 (or the reverse). |
| "TLS mismatch"                                            | Port 465 needs `SMTP_SECURE=true`; port 587 needs `SMTP_SECURE=false`.                    |
| "Worker not reporting"                                    | The worker is not running: `docker compose ps`, then `docker compose logs worker`.        |
| Sent, but nobody receives it                              | Look in spam. Make sure `MAIL_FROM` is the same address as `SMTP_USER`.                   |

The worker also writes what it is doing to its log: `docker compose logs -f worker`.

## Without email: temporary passwords

You can run TicketManager with no mailbox at all:

- **Adding a user:** under **First sign-in**, choose **Give them a temporary password**. Leave the
  box empty to get one made up (like `Kp7m-Xw4q-Rt9z`) or type your own (it must meet the password
  rules). After **Create user**, the password is shown **once**, with a Copy button.
- **An existing user** (forgot their password, or never got the invite): open them in **Users**
  and click **Give a temporary password**. This replaces their password and signs them out on all
  devices.
- **The user's first sign-in:** they enter their email and the temporary password. Instead of
  going in, they are asked to **choose their own password** (it must differ from the temporary
  one). Then they are signed in. The temporary password stops working at that moment.
- The Users list marks people who still have a temporary password.

Forgot-password emails still need a real mailbox. Without one, the admin gives a new temporary
password instead.
