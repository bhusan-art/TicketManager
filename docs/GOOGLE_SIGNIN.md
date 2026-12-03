# Google sign-in

TicketManager can show a **Sign in with Google** button next to email and password. It is
optional: leave `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` empty and the button stays hidden.

Who can use it: only people an admin has already added under **Admin > Users**. Their Google
email must be the same as the email on their TicketManager account. The first Google sign-in
links that Google account to the user; changing the user's email later unlinks it.

## What address to use

Google only sends people back to addresses you list in advance, and it accepts only:

- `http://localhost:<port>`, for testing on your own computer, or
- `https://<a host name>`, such as `https://expenses.yourcompany.com`, with a real (not
  self-signed) certificate.

A bare IP such as `http://192.168.1.50` is refused. So on the server, Google sign-in works
only after the domain and HTTPS are set up (see [DEPLOY.md](DEPLOY.md)). The host name may
point to a private office IP; Google never connects to your server itself.

Everything below uses `PUBLIC_URL` from `.env`. Locally that is `http://localhost:9080`.

## 1. Create a Google Cloud project

1. Open https://console.cloud.google.com/ and sign in with the company Google account.
2. Click the project picker at the top, then **New project**. Name it `TicketManager`, create
   it, and make sure it is selected.

## 2. Set up the consent screen

1. Open **APIs & Services > OAuth consent screen** (newer consoles call this
   **Google Auth Platform**; click **Get started**).
2. **App name:** `TicketManager`. **User support email:** your email.
3. **Audience:**
   - **Internal** if everyone signs in with a Google Workspace address of your company.
     Nothing else to do.
   - **External** if people use personal Gmail addresses. While it is in **Testing**, only the
     addresses you add under **Test users** can sign in (up to 100). When ready, click
     **Publish app**. TicketManager asks only for name and email, so Google does not need to
     review it.
4. **Contact email:** your email. Agree to the policy and **Create**.

## 3. Create the OAuth client

1. Open **APIs & Services > Credentials** (or **Google Auth Platform > Clients**) and click
   **Create credentials > OAuth client ID** (or **Create client**).
2. **Application type:** **Web application**. **Name:** `TicketManager`.
3. **Authorized JavaScript origins**, add your `PUBLIC_URL` (no slash at the end):
   - testing: `http://localhost:9080`
   - server: `https://expenses.yourcompany.com`
4. **Authorized redirect URIs**, add `PUBLIC_URL` + `/api/v1/auth/google/callback`:
   - testing: `http://localhost:9080/api/v1/auth/google/callback`
   - server: `https://expenses.yourcompany.com/api/v1/auth/google/callback`
5. Click **Create**. Copy the **Client ID** and **Client secret** (the secret is shown only
   once; download the JSON if you want a copy).

One client can hold both the localhost and the server addresses, so you can test now and add
the domain later: open the client again, add the two server lines, and **Save**.

## 4. Put the values in `.env`

In the TicketManager folder, edit `.env`:

```env
PUBLIC_URL=http://localhost:9080
GOOGLE_CLIENT_ID=1234567890-abc123.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=GOCSPX-xxxxxxxxxxxxxxxx
```

`PUBLIC_URL` must be exactly the address people type in the browser, and must match the
origin you added in Google. Set both Google values, or neither; the API refuses to start with
only one.

## 5. Restart the API

```bash
docker compose up -d api
```

The API log then says `Google sign-in enabled` (`docker compose logs api | grep Google`).
Reload the sign-in page and **Sign in with Google** appears.

## Problems

| What you see                                  | What to do                                                                                             |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| No Google button                              | Both values set in `.env`? Ran `docker compose up -d api`?                                             |
| Google says `redirect_uri_mismatch`           | The redirect URI in Google must equal `PUBLIC_URL` + `/api/v1/auth/google/callback`, letter for letter |
| Google says access blocked / app not verified | External app in Testing: add the person under **Test users**, or **Publish app**                       |
| "This Google account is not registered"       | An admin must add the user with that exact email first                                                 |
| Works on localhost, not on the server         | Add the server origin and redirect URI to the client; check the site has a real HTTPS certificate      |

**Apps:** Google does not allow its sign-in inside the Android app (it is a WebView) and may
refuse it in the Windows app. People use email and password there, or open the site in
Chrome or Edge to use Google. See [APPS.md](APPS.md).
