# Installing TicketManager on a phone and on Windows

There are three ways to get TicketManager as an app. All three open the same TicketManager
server, so claims, bills and chats are the same everywhere.

| Way                         | Phone (Android) | iPhone | Windows laptop | Updates             |
| --------------------------- | --------------- | ------ | -------------- | ------------------- |
| 1. Install from the browser | Yes             | Yes    | Yes            | Automatic           |
| 2. Android app (APK)        | Yes             | No     | No             | Install the new APK |
| 3. Windows app (MSI)        | No              | No     | Yes            | Install the new MSI |

Way 1 is the simplest and is enough for most people. The APK and MSI are for when you want a
file to hand out, or when the server is on the office network without HTTPS (see "Camera
and HTTPS" below).

**Before you start:** you need the address of your TicketManager server, the same one you
type in the browser. While TicketManager runs on your own computer with `docker compose`,
that is `http://<your computer's IP address>:9080`, for example `http://192.168.1.20:9080`.
Find the IP address on Windows with `ipconfig` (the "IPv4 Address" line). The phone or
laptop must be on the same Wi-Fi or network. Once the server has a domain, use that instead,
for example `https://expenses.yourcompany.com`.

## Taking photos of bills

Every place where you add a bill (new or edited claims, and answering an Accounts query) has
a **Take a photo** button next to "browse files":

- **Phone or tablet:** opens the phone camera. Take the photo, tap the tick, and it is added.
- **Laptop or desktop:** opens a webcam window. Hold the bill up to the camera, press
  **Capture**, then **Use photo** (or **Retake**). **Switch camera** appears when there is
  more than one camera.

Manual claims and advance requests don't have bill uploads, so they have no camera button.

### Camera and HTTPS

Browsers only allow the webcam on a secure address: `https://…` or `http://localhost`. So:

| How you open TicketManager                         | Phone camera | Laptop webcam |
| -------------------------------------------------- | ------------ | ------------- |
| Browser, `https://…` address                       | Works        | Works         |
| Browser on the server computer, `http://localhost` | n/a          | Works         |
| Browser, `http://192.168.x.x` (office network)     | Works        | Blocked       |
| Android app (APK), any address                     | Works        | n/a           |
| Windows app (MSI), any address                     | n/a          | Works         |

If the webcam is blocked, the app says why and you can still choose a file. Once the server
moves to a domain with HTTPS, the camera works everywhere.

## 1. Install from the browser (simplest)

### Android phone (Chrome)

1. Open Chrome and go to your TicketManager address. Sign in.
2. Tap the **⋮** menu, then **Add to Home screen** (or **Install app**), then **Install**.
3. TicketManager appears on the home screen and opens full screen like a normal app.

Note: Chrome only offers a real "install" on `https://` addresses. On an `http://192.168.…`
address it still adds a home-screen shortcut, which works the same way.

### iPhone (Safari)

1. Open Safari and go to your TicketManager address. Sign in.
2. Tap the **Share** button, then **Add to Home Screen**, then **Add**.

### Windows laptop (Edge or Chrome)

1. Open Edge or Chrome and go to your TicketManager address. Sign in.
2. Click the **install** icon at the right of the address bar (a screen with a down arrow),
   or the **⋯** menu, then **Apps** > **Install TicketManager**.
3. TicketManager gets a Start menu entry and its own window. Pin it to the taskbar if you like.

Updates arrive by themselves: when there is a new version, the app shows "New version
available – Reload".

## 2. Android app (APK)

### Get the APK

- From a pull request or a "Run workflow" build: open the run on GitHub under
  **Actions** > **Phone and Windows apps**, scroll to **Artifacts**, and download
  **TicketManager-android** (a zip with the `.apk` inside).
- From a release: open **Releases** and download `TicketManager-<version>.apk`.

### Install it

1. Copy the `.apk` to the phone (WhatsApp it to yourself, Google Drive, USB cable or email).
2. Tap the file. Android asks to allow installing apps from this source (for example "Files"
   or "Chrome"): tap **Settings**, turn on **Allow from this source**, then go back.
3. Tap **Install**. If Play Protect warns that it doesn't recognise the app, tap
   **More details** > **Install anyway**. This happens because the app is not from the Play
   Store.
4. Open **TicketManager**. The first time, type the server address (for example
   `http://192.168.1.20:9080`) and tap **Connect**. The app checks the address and remembers it.
5. The first time you tap **Take a photo**, allow camera access.

**Office certificate authority:** if the server uses one, install it on the phone first
([TLS.md](TLS.md#6-install-the-ca-on-each-device)); the app trusts it then.

**Change the server later:** press and hold the TicketManager icon, then tap
**Change server address**. If the server can't be reached, the app also offers
**Change server**.

**Updating:** install the new APK over the old one. This keeps your sign-in only when both
APKs were signed with the same key; see "Signing key" below. Otherwise uninstall the old app
first.

**Google sign-in:** Google doesn't allow its sign-in inside apps like this one. Use your
email and password in the APK, or use way 1.

## 3. Windows app (MSI)

### Get the MSI

The same places as the APK: the **TicketManager-windows** artifact of an Actions run (a zip
with the `.msi` inside), or `TicketManager-<version>-x64.msi` on a release.

### Install it

1. Double-click `TicketManager-<version>-x64.msi`.
2. If Windows shows "Windows protected your PC", click **More info** > **Run anyway**. This
   happens because the installer isn't code-signed yet.
3. It installs for your Windows user (no administrator needed), adds Start menu and desktop
   shortcuts, and opens TicketManager.
4. The first time, type the server address, click **Test connection**, then
   **Save and open**. If the server uses the office certificate authority, install it in
   Windows first ([TLS.md](TLS.md#6-install-the-ca-on-each-device)). Only for a self-signed
   certificate (`deploy/self-signed-cert.sh`), tick **The server uses a self-signed certificate**.
5. The first time you press **Take a photo**, the webcam turns on. No extra prompt is needed;
   the Windows app allows the camera for the TicketManager server only, never the microphone.

**Change the server later:** **File** > **Change server address…**.

**Updating:** run the newer MSI. **Uninstall:** Windows Settings > Apps > TicketManager.

**Google sign-in:** may be refused by Google inside the Windows app. Use email and password,
or way 1.

## For whoever builds the apps

Both are built by the GitHub Actions workflow `.github/workflows/apps.yml`:

- Every pull request that changes `native/` builds both and keeps them as artifacts for 90 days.
- **Actions** > **Phone and Windows apps** > **Run workflow** builds them on demand. The
  optional **server address** box fills in the address on first start, so people only need
  to tap **Connect**.
- Pushing a tag such as `apps-v1.0.0` also creates a GitHub release with both files.

Build on your own computer instead:

```bash
# Android: needs JDK 17 and the Android SDK (Android Studio installs both)
cd native/android
TM_SERVER_URL=http://192.168.1.20:9080 ./gradlew assembleRelease
# -> app/build/outputs/apk/release/app-release.apk

# Windows: run on Windows with Node.js 22
cd native/desktop
npm ci
npm run dist:msi
# -> dist/TicketManager-1.0.0-x64.msi
# npm start opens the app without installing it
```

### Signing key (Android)

Android only lets an APK update an installed app when both were signed with the same key.
Without a key, CI signs with a throwaway debug key and every build needs an uninstall first.
To fix that once:

```bash
keytool -genkeypair -v -keystore ticketmanager.jks -alias ticketmanager \
  -keyalg RSA -keysize 4096 -validity 10000
base64 -w0 ticketmanager.jks   # copy the output
```

if error:
1)docker run --rm -it -v "$((Get-Location).Path):/work" -w /work eclipse-temurin:21-jdk keytool -genkeypair -v -keystore ticketmanager.jks -alias ticketmanager -keyalg RSA -keysize 4096 -validity 10000
2)Get-ChildItem ticketmanager.jks
3)docker run --rm -it -v "$((Get-Location).Path):/work" -w /work eclipse-temurin:21-jdk keytool -list -v -keystore ticketmanager.jks
4)[Convert]::ToBase64String([IO.File]::ReadAllBytes("$((Get-Location).Path)\ticketmanager.jks")) | Set-Clipboard

Then in GitHub, **Settings** > **Secrets and variables** > **Actions**, add:
`ANDROID_KEYSTORE_BASE64` (the base64 text), `ANDROID_KEYSTORE_PASSWORD`,
`ANDROID_KEY_ALIAS` (`ticketmanager`) and `ANDROID_KEY_PASSWORD`. Keep `ticketmanager.jks`
safe: losing it means everyone has to uninstall and reinstall.

### What is inside

- `native/android`: a small Android app (Java, no extra frameworks) that shows the
  TicketManager server full screen. It handles the camera and file picker for bills, opens
  PDFs and CSV exports in the phone's viewer, sends links to other sites (WhatsApp, maps) to
  the right app, and allows `http://` office addresses.
- `native/desktop`: an Electron app for Windows that does the same. It treats the chosen
  `http://` server as secure so the webcam works, and allows the camera for that server only.
