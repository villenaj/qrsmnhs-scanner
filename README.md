# SMNHS Attendance Scanner

A phone or tablet app that sits at the school entrance and records employee attendance by scanning their QR cards. It records into the same database as the SMNHS attendance website ([qrsmnhs](../qrsmnhs)). Built with Expo (React Native), SDK 58.

## How it works

1. An administrator opens the app once, enters the website address and signs in with their admin email and password. The device keeps a login token in its secure storage and stays on the scanner screen from then on.
2. Each employee holds their QR card up to the camera. The app shows their name and photo, which slot was recorded (AM in, AM out, PM in, PM out) and the time, with a green, amber or red banner and a vibration.
3. A list of today's scans sits beside or below the camera.

The website decides which slot a scan fills, using the server clock:

| Time of scan | Records |
|---|---|
| Before 12:00 | AM in, or AM out if already in |
| 12:00–13:00 | AM out if they're in for the morning and haven't checked out; otherwise PM in |
| From 13:00 | PM in, or PM out if already in |

A second scan of the same card within 5 minutes is ignored ("Already scanned"). The cutoffs and the 5-minute window can be changed in `config/attendance.php` on the server, or with the `ATTENDANCE_*` environment variables.

## Setting up the server

The website needs the scanner changes from the qrsmnhs repo. Then on the server:

```bash
php artisan migrate   # updates the login tokens table and makes attendance IDs auto-increment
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

To test on a laptop instead, press `w` to open the app in the browser and scan cards with the webcam. On web the login token is kept in the browser's localStorage rather than secure storage, so use the browser version for testing only. After adding or upgrading packages, restart with `npx expo start --clear`.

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
| `src/app/setup.tsx` | Admin sign-in for the device |
| `src/app/scan.tsx` | Camera, result banner, today's scans, camera/light/sign-out buttons |
| `src/lib/api.ts` | Client for the website's `/api/scanner/*` endpoints |
| `src/lib/session.tsx` | Keeps the login token and preferences in secure storage |

## Server API

All endpoints are under `/api/scanner` and need the `Accept: application/json` header.

| Method | Path | Notes |
|---|---|---|
| POST | `/login` | `email`, `password`, `device_name`. Admins only. Returns `token` |
| POST | `/scan` | `code` (the QR text). Returns `status`: `recorded`, `duplicate`, `complete`, or `invalid` (422) / `unknown` (404) |
| GET | `/today` | Today's scans, newest first |
| GET | `/me` | Checks the token is still valid |
| POST | `/logout` | Revokes this device's token |

Send the token as `Authorization: Bearer <token>`. To take away a lost device's access, delete its row from the `personal_access_tokens` table (its `name` is the device name entered at setup).

## Checks

```bash
npm run typecheck
npm run lint
npx expo-doctor
```
