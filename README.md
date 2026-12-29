# MailPeek

![Manifest V3](https://img.shields.io/badge/Manifest-V3-2563eb?style=flat-square)
![Browser](https://img.shields.io/badge/Browser-Chrome%20%7C%20Edge%20%7C%20Brave-22c55e?style=flat-square)
![Privacy](https://img.shields.io/badge/Privacy-Local%20Only-18181b?style=flat-square)

> **Chrome extension for instant Gmail OTP notification popups and one-click verification code copy alerts.**

MailPeek monitors multiple Gmail accounts directly from your browser, alerts you the moment a new message arrives, and automatically extracts OTP / 2FA codes so you can copy them in a single click.

---

## Features

- **Multi-Account Support** — Monitor multiple Gmail inboxes side by side without switching tabs.
- **Instant New-Mail Popups** — Get desktop notifications and popups as soon as a new email lands.
- **Smart OTP Detection** — Automatically scans incoming messages for verification codes, 2FA tokens, and passcodes.
- **One-Click Copy Alerts** — Copy detected OTP codes directly from the notification or popup banner.
- **Local & Lightweight** — Runs entirely inside your browser with a clean, dark-themed Manifest V3 design.

---

## Installation

### Windows (Quick Setup)
1. Download the latest `.zip` from **[Releases](https://github.com/Parasite-exe/MailPeek/releases)** and extract it to a permanent folder.
2. Double-click `install.bat` and follow the three steps it displays.

### macOS / Linux / Manual
1. Clone or download this repository and extract it.
2. Open `chrome://extensions` (or `edge://extensions` / `brave://extensions`).
3. Toggle **Developer mode** ON (top right).
4. Click **Load unpacked** and select the `extension` folder.
5. Pin **MailPeek** to your browser toolbar for quick access.

---

## Usage

1. Click the **MailPeek** icon in your toolbar.
2. Grant access / sign in to the Gmail accounts you want to monitor.
3. Keep browsing — whenever a new email or OTP arrives, MailPeek will notify you and surface the verification code with a **Copy** button.

---

## Project Structure

```text
MailPeek/
├── extension/        # Chrome extension source (manifest, scripts, popup UI, icons)
├── install.bat       # Windows helper script for quick setup
└── README.md         # Documentation
