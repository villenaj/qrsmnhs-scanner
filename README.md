# SMNHS Attendance Scanner

A phone or tablet app that sits at the school entrance and records employee attendance by scanning their QR cards. It records into the same database as the SMNHS attendance website ([qrsmnhs](../qrsmnhs)). Built with Expo (React Native), SDK 58.

## How it works

1. An administrator sets the device up once with a **setup code** (see below). No admin password is ever typed on the gate phone. The device keeps its own token in secure storage and stays on the scanner screen from then on.
2. Each employee holds their QR card up to the camera. The app shows their photo (large, so the guard can check that the face matches), name, which slot was recorded (AM in, AM out, PM in, PM out) and the time, with a green, amber or red banner and a vibration.
3. A list of today's scans sits beside or below the camera.

### Setting up a device

1. On the website: **Scanner devices → Add device**. It shows an 8-character code like `ABCD-EFGH`.
2. In the app, enter the website address, the setup code (case, spaces and dashes don't matter) and a device name (prefilled, e.g. "Gate scanner (Pixel 7)"; admins see it on the website).
3. Tap **Set up scanner**. The code works once and expires.

To take a device out of service, remove it on the website. The next time the app talks to the server it clears its token and returns to the setup screen with a message saying it was removed. Devices still holding a session from the old email/password sign-in are treated as signed out and need a setup code.

### When the Wi-Fi drops

If a scan can't reach the server (no connection, server error, or the server is busy), the app keeps it on the device and shows an amber **"Saved — will send when the connection is back"** banner instead of an error. Saved scans:

- survive the app being closed or the phone restarting;
- are sent automatically, oldest first, when the app comes back to the foreground, every 20 seconds while any are waiting, and right after any request that reaches the server;
- carry the time the card was actually scanned, so the server records the right time (the server refuses saved scans older than 72 hours, and the app warns if the phone's clock is more than 2 minutes off the server's);
- are each sent with a unique ID, so a scan that reached the server just as the connection dropped is never recorded twice.

A strip under the clock shows how many scans are waiting. Tap it to see them, send them now, or see **problems**: saved scans the server refused for good (unknown or invalid card, deactivated employee, a card that was replaced, or too old). Those are not recorded; the guard can read why and clear the list. While scans are waiting, new scans queue up behind them so they reach the server in order.

Offline, the app can't check a card's signature, but anything that isn't shaped like an SMNHS card (`SMNHS1:…` or `SMNHS2:…` for employees, `SMNHSL1:…` for learners) is rejected straight away with "Not an SMNHS ID card". Learner scans show the learner's grade and section in place of a position, and the server notifies their parents.

### Undo

An accidental second scan (for example "AM out" a minute after "AM in") can be undone from the device. After a live scan is recorded, its banner has an **Undo** button with a countdown. When the banner fades it shrinks to a strip that keeps the button until 2 minutes after the scan. Undo asks for confirmation, then shows e.g. "AM out removed" and refreshes today's list. The server refuses an undo after 2 minutes, if a later scan exists, or for scans from another device. Scans sent from the offline queue can't be undone from the app.

The website decides which slot a scan fills, using the server clock:

| Time of scan | Records |
|---|---|
| Before 12:00 | AM in, or AM out if already in |
| 12:00–13:00 | AM out if they're in for the morning and haven't checked out; otherwise PM in |
| From 13:00 | PM in, or PM out if already in |

A second scan of the same card within 5 minutes is ignored ("Already scanned"). The cutoffs and the 5-minute window can be changed in `config/attendance.php` on the server, or with the `ATTENDANCE_*` environment variables.

## Setting up the server

The website needs the scanner-device changes from the qrsmnhs repo (setup codes, the device list, idempotent scans and undo). Then on the server:

```bash
php artisan migrate
```

- **Timezone:** the website now defaults to `Asia/Manila` (`APP_TIMEZONE` in `.env`). Before this change it ran on UTC, so early-morning times were stored on the previous day.
- **QR cards:** print them from **Employees → Print all QR cards**, or from the QR button on each employee's row. Each card is signed with `QR_SECRET` (or `APP_KEY` if that's empty), so an ID number alone can't be turned into a working card. **Changing that secret invalidates every printed card.**
- **HTTPS:** use an `https://` address in production. Android blocks plain `http://` in release builds.

## Running it

```bash
npm install
npx expo start
```

Then scan the QR code shown in the terminal with **Expo Go** on an Android phone or an iPhone. Every library this app uses is included in Expo Go, so you don't need Android Studio or Xcode to try it. To reach a website running on your own computer, use your computer's LAN address (for example `http://192.168.1.20:8000`) and start Laravel with `php artisan serve --host=0.0.0.0`.

To test on a laptop instead, press `w` to open the app in the browser and scan cards with the webcam. On web the device token and the offline queue are kept in the browser's localStorage rather than secure storage, so use the browser version for testing only. After adding or upgrading packages, restart with `npx expo start --clear`.

If the terminal says "Development build: Unable to determine the default URI scheme", press `s` to switch to Expo Go mode.

## Building an installable app

Use Expo's cloud build service (no Android Studio or Xcode needed):

```bash
npx eas-cli@latest build --platform android --profile preview   # an APK you can install directly
```

This needs a free Expo account. For a dedicated gate tablet, Android's built-in **app pinning** (Settings → Security → App pinning) keeps the tablet on the scanner.

## Project layout

| Path | What it is |
|---|---|
| `src/app/index.tsx` | Sends the device to the scanner if signed in, otherwise to setup |
| `src/app/setup.tsx` | Device setup with a setup code |
| `src/app/scan.tsx` | Camera, result banner with Undo, waiting-scans strip and sheet, today's scans, camera/light/sign-out buttons |
| `src/lib/api.ts` | Client for the website's `/api/scanner/*` endpoints, and which scan errors are worth retrying |
| `src/lib/queue.ts` | Offline queue logic: no React or Expo imports, storage/clock/sender are passed in |
| `src/lib/scanQueue.ts` | The app's queue instance and a React hook for it |
| `src/lib/qr.ts` | Offline check that a code looks like an SMNHS card |
| `src/lib/session.tsx` | Keeps the device token and preferences in secure storage |
| `src/lib/__tests__/` | Jest unit tests |

## Server API

All endpoints are under `/api/scanner` and need the `Accept: application/json` header.

| Method | Path | Notes |
|---|---|---|
| POST | `/enroll` | `code` (setup code), `device_name`. Returns `token`, `device`, `school`. 422 for a wrong or expired code, 429 when throttled |
| POST | `/scan` | `code` (the QR text), `client_id` (a UUID per scan, reused on retries), `scanned_at` (only for saved offline scans) and `sent_at` (the phone's clock when sending a saved scan; the server uses it to correct a wrong phone clock). 200 with `status` `recorded` / `duplicate` / `complete`, plus `scan_id` and `can_undo`; 422 `invalid` / `inactive` / `replaced` / `too_old`; 404 `unknown` |
| POST | `/scans/{scan_id}/undo` | Removes a scan made by this device within the last 2 minutes |
| GET | `/today` | Today's scans, newest first |
| GET | `/me` | This device and the server time |
| POST | `/logout` | Revokes this device's token |

Send the token as `Authorization: Bearer <token>`. Any `401` means the device was removed on the website.

## Checks

```bash
npm run typecheck
npm run lint
npm test          # Jest (jest-expo preset): offline queue, QR checks and the scan request
npx expo-doctor
```

GitHub Actions runs the type check, lint and tests on every push and pull request (`.github/workflows/tests.yml`).
