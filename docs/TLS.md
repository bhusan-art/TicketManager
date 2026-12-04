# HTTPS, certificates and TLS 1.3

This guide makes every connection to TicketManager encrypted and checked: browsers, phones, the
Android app and the Windows app. It takes about 30 minutes, plus a few minutes per device.

## In plain words

- **HTTPS** is the padlock in the browser. Everything sent (passwords, bills, amounts) is
  scrambled so nobody on the Wi-Fi or the network can read or change it.
- **TLS** is the technology behind HTTPS. **TLS 1.3** is the newest version: faster, and it drops
  every old, weak option. TicketManager now accepts **only TLS 1.3** by default.
- A **certificate** is the server's ID card. It proves the server really is
  `expenses.yourcompany.com` and not someone pretending to be it.
- A **certificate authority (CA)** is who signs that ID card. A device only believes a
  certificate signed by a CA it trusts.

You have two choices for the CA. Pick by who needs to reach the app:

|                | **A. Let's Encrypt (public CA)**          | **B. Office CA (your own)**                     |
| -------------- | ----------------------------------------- | ----------------------------------------------- |
| Best when      | People use it from outside the office too | Office network or VPN only                      |
| Needs          | A domain name you own                     | Nothing bought                                  |
| Each device    | Nothing to do: already trusted            | Install the office CA once                      |
| Google sign-in | Works                                     | Works, if the name is a real domain (see below) |
| Renewal        | Automatic (certbot)                       | Automatic (cron, step 5)                        |
| Cost           | Free                                      | Free                                            |

**Recommendation:** if you will own a domain (for example `scorigx.com`), use **A**, even for an
office-only server (DNS check, below): no device setup at all. Use **B** when there's no domain,
or the company prefers that nothing about the server is public.

Both give the same protection on the wire. Whatever you choose, TLS 1.3 is on.

## What the server does now

These settings are already in the app (`apps/web/nginx/`); you don't need to change them:

- **TLS 1.3 only.** Older versions (TLS 1.0, 1.1, 1.2) are refused.
- **Strong encryption only**: AES-256-GCM, ChaCha20-Poly1305, AES-128-GCM, with X25519 key
  exchange. Every connection gets fresh keys (forward secrecy), so a stolen server key can't
  unlock recorded old traffic.
- **HTTP goes to HTTPS.** Anyone typing `http://` is sent to `https://`.
- **HSTS for 2 years.** After one visit, browsers refuse to use plain HTTP for this address.
- Security headers, rate limits on sign-in, and so on, as before.

### Old devices

Everything from the last several years speaks TLS 1.3: Chrome, Edge, Firefox, Safari, Android
10+, iPhone with iOS 12.2+, Windows 10/11. The Android app works on older Android too, because its
browser part updates through the Play Store.

If someone has an older device that can't connect, you can also allow TLS 1.2 (still safe, with
strong ciphers only). In `.env`:

```bash
TLS_MIN_VERSION=1.2
```

then `docker compose up -d web`. Change it back to `1.3` once those devices are replaced.

## A. Let's Encrypt

Follow [DEPLOY.md step 5](DEPLOY.md#5-get-a-certificate), option A (server reachable from the
internet) or option B (office-only, checked through your DNS provider). certbot renews by itself.

## B. Your own office CA

The script `deploy/office-ca.sh` creates a small, private CA on the server and uses it to make the
server's certificate.

How it is built, for the curious:

- **Root CA** (10 years). This is what devices trust. Its key is the crown jewel: after setup you
  move it off the server.
- **Issuing CA** (5 years), signed by the root. It signs the server certificate, so renewals work
  without the root key.
- **Server certificate** (13 months), renewed automatically 30 days before it ends.
- **Locked to your server's names.** The CA can only vouch for the names and addresses you give it
  at the start. Even if someone stole its keys, they couldn't use it to fake Google, a bank or any
  other website on your staff's devices.
- Modern keys (ECDSA P-384 and P-256).

### 1. Pick the name

Use a name under a domain the company owns, for example `expenses.scorigx.com`, even if it only
exists inside the office. Your office router or DNS server points it at the VM's address. Google
sign-in needs a real domain name like this (not `.local`, not a bare IP address).

No domain at all? Use the VM's IP address, for example `192.168.1.20`. Everything except Google
sign-in works.

### 2. Make the CA and the certificate

On the server, in the TicketManager folder (`/opt/ticketmanager`):

```bash
./deploy/office-ca.sh init expenses.scorigx.com 192.168.1.20
```

List every name and IP address people will type. The script prints the CA's **fingerprint**
(a long code like `C8:06:8E:...`). Write it down: staff compare it when installing.

### 3. Switch the app to HTTPS

In `.env`, set `PUBLIC_URL=https://expenses.scorigx.com` (the first name you gave), then:

```bash
docker compose up -d web
./deploy/preflight.sh
```

The Certificate section should show "signed by the office CA" and "TLS 1.3 only". Once running,
the "Running app" section checks that TLS 1.3 works and TLS 1.2 is refused.

### 4. Put the root key in a safe place

```bash
sudo cp deploy/ca/root.key /media/usb/          # a USB stick kept locked away
sudo shred -u deploy/ca/root.key
```

Day-to-day renewals don't need it. You need it again only in about 4 years, to renew the issuing
CA (`office-ca.sh renew` tells you; preflight warns 90 days ahead). Then copy it back, run
`./deploy/office-ca.sh renew`, and remove it again.

### 5. Renew automatically

```bash
sudo crontab -e
```

Add this line (every night at 03:17):

```
17 3 * * * cd /opt/ticketmanager && ./deploy/office-ca.sh renew >> /var/log/office-ca.log 2>&1
```

It does nothing until the certificate has under 30 days left, then makes a new one and reloads
nginx. Devices don't need anything: they trust the CA, not the individual certificate.

`./deploy/office-ca.sh status` shows the dates and the fingerprint at any time.

### 6. Install the CA on each device

The CA certificate can be downloaded from the server at
**`http://expenses.scorigx.com/ca.crt`** (plain `http`, because the device doesn't trust HTTPS
yet). Check the fingerprint the device shows matches the one from step 2 before trusting it.

The file contains only the public part. It is safe to email or share in WhatsApp.

**Windows 10/11** (also makes the Windows app, Chrome and Edge trust it):

1. Download `ca.crt` and double-click it, then **Install Certificate…**
2. Choose **Local Machine**, then **Place all certificates in the following store** >
   **Browse** > **Trusted Root Certification Authorities**. Finish, and answer Yes.
3. Close and reopen the browser or the TicketManager app.

For many PCs at once, in an Administrator PowerShell:

```powershell
Import-Certificate -FilePath .\ca.crt -CertStoreLocation Cert:\LocalMachine\Root
```

(or push it to all PCs with a Group Policy, if you have a Windows domain).

**Android** (also makes the TicketManager Android app and Chrome trust it):

1. Open `http://expenses.scorigx.com/ca.crt` in Chrome to download it.
2. **Settings > Security > More security settings > Encryption & credentials > Install a
   certificate > CA certificate** (the words differ a little by phone; search Settings for
   "CA certificate"). Choose **Install anyway**, then the downloaded file.
3. Android asks for a screen lock if the phone has none.

**iPhone / iPad:**

1. Open `http://expenses.scorigx.com/ca.crt` in Safari and **Allow** the profile download.
2. **Settings > General > VPN & Device Management**: tap the profile, **Install**.
3. **Settings > General > About > Certificate Trust Settings**: turn on **TicketManager Office
   Root CA**.

**Mac:** double-click `ca.crt`, add it to the **System** keychain, open it in Keychain Access, and
under **Trust** set **When using this certificate** to **Always Trust**.

**Firefox** (any computer) keeps its own list on older versions: **Settings > Privacy & Security >
Certificates > View Certificates > Authorities > Import**, tick "Trust this CA to identify
websites".

### Apps

- **Android app**: trusts any CA installed in step 6. In its first-start screen, use the
  `https://` address. If the CA isn't installed yet, it says so and where to get it.
- **Windows app**: uses the Windows list, so step 6 for Windows is all it needs. Don't tick
  "self-signed certificate"; that box is only for the old self-signed setup.

### Starting over

If the root key is lost, or you want different names: delete `deploy/ca`, run `init` again, and
install the new CA on every device (remove the old one there too).

## Questions

| Question                                         | Answer                                                                                                                                                                       |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Is the office CA less secure than Let's Encrypt? | No, the encryption is the same. The difference is only who vouches for the server and who must install what.                                                                 |
| Does it protect email?                           | Email goes through your mail provider with its own TLS (`SMTP_SECURE`, docs/EMAIL.md).                                                                                       |
| Can I check the server from outside?             | For a public server, `https://www.ssllabs.com/ssltest/` grades it (expect A or A+).                                                                                          |
| A device says "not secure"                       | The CA isn't installed (step 6), the address isn't one of the names from step 2, or the device is too old for TLS 1.3.                                                       |
| What happened to the self-signed certificate?    | `deploy/self-signed-cert.sh` still works for a quick test, but every device must trust each certificate separately and Google sign-in won't work. The office CA replaces it. |
