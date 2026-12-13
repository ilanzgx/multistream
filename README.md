<div align="center">
  <h1 align="center">Multistream</h1>

  <p align="center">Twitch, Kick, and YouTube. Side by side. No browser required.</p>

  <p align="center">
    <a href="https://github.com/ilanzgx/multistream/releases"><img src="https://img.shields.io/github/v/release/ilanzgx/multistream?style=flat&color=3b82f6" alt="Latest Release" /></a>
    <a href="https://github.com/ilanzgx/multistream/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/ilanzgx/multistream/ci.yml?branch=main&label=CI" alt="CI Status" /></a>
    <a href="https://github.com/ilanzgx/multistream/releases"><img src="https://img.shields.io/github/downloads/ilanzgx/multistream/total?color=success" alt="Downloads" /></a>
    <a href="https://github.com/ilanzgx/multistream/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0-3b82f6" alt="License: GPL-3.0" /></a>
    <a href="https://www.rust-lang.org/"><img src="https://img.shields.io/badge/rust-1.77%2B-3b82f6?logo=rust&logoColor=white" alt="rust 1.77+" /></a>
    <a href="https://bun.sh/"><img src="https://img.shields.io/badge/bun-1.2%2B-3b82f6?logo=bun&logoColor=white" alt="bun 1.2+" /></a>
  </p>

  <p align="center"><strong>Available for Windows, Linux and macOS</strong></p>

  <p align="center">
    <a href="https://usemultistream.vercel.app/">Website</a>
    ·
    <a href="https://github.com/ilanzgx/multistream/releases">Download</a>
    ·
    <a href="https://ko-fi.com/ilanfonseca">Buy me a coffee</a>
    ·
    <a href="https://github.com/ilanzgx/multistream/issues">Report Bug</a>
    ·
    <a href="https://github.com/ilanzgx/multistream/issues">Request Feature</a>
  </p>
  <br />

  <img src="./docs/preview.png" alt="Multistream Preview" width="100%" />
  <br />
  <br />
</div>

Multistream is a free, open-source desktop app for watching multiple live streams in one window. See who's live across Twitch, Kick, and YouTube. Add streams straight to your grid without copying links.

## Why Multistream?

| Feature                | Multistream                                      | Separate browser tabs                   |
| :--------------------- | :----------------------------------------------- | :-------------------------------------- |
| **RAM usage**          | A shared interface can save RAM across streams    | Each tab loads a separate channel page  |
| **Find live channels** | Check one sidebar across platforms               | Visit each platform separately          |
| **Watch several streams** | Arrange players in one grid                   | Arrange browser windows side by side    |
| **Unified Chat**       | Twitch, Kick, and YouTube in one feed per tab    | Each stream has its own chat            |
| **Privacy**            | Local credential storage and no app telemetry    | Depends on browser and site settings    |
| **Live alerts**        | Desktop notifications for Twitch and Kick        | Depends on site and browser permissions |
| **Stream recording**   | Built-in MP4 recording via Streamlink and FFmpeg | Depends on the platform or extra tools  |
| **Live transcription** | Offline with Whisper.cpp on Windows              | Depends on browser or OS support        |

## Features

- **Privacy by design**: Everything runs locally. No middleman servers, no data collection.
- **Lightweight**: Built with [Tauri](https://v2.tauri.app/) and [Rust](https://www.rust-lang.org/), with a shared interface designed to keep RAM usage low.
- **Account Authentication & Unified Chat**: Read Twitch, Kick, and YouTube messages together in one feed for the active tab. Sign in to the corresponding platform to send messages from an individual chat. Free, no subscription. Supports 7TV, BTTV, and platform emotes.
- **Channel search**: Search Twitch, Kick, and YouTube from the app and add live channels to your grid without copying links.
- **Stream tabs**: Each tab has its own grid and chat selection. Move streams between tabs without adding them again.
- **Desktop live notifications**: Native OS alerts when followed Twitch and Kick channels go live, without needing browser tabs open in the background.
- **Smart YouTube live detection**: Follow YouTube channels without needing Google accounts or Cloud API keys. If a channel runs multiple streams at once (such as tournament coverage or multi-camera broadcasts), Multistream lists the broadcasts it finds individually with real-time viewer counts.
- **Direct from the source**: Streams load in the official Twitch, Kick, and YouTube players by default.
- **Custom streams**: Add a stream that supports embedding using its embed URL to watch it alongside official platforms.
- **Browser extension**: Add active Twitch, Kick, YouTube broadcasts, and web video players into your desktop grid with one click, without clearing existing streams.
- **Local stream recording**: Record streams directly from the source using [Streamlink](https://streamlink.github.io/). FFmpeg automatically remuxes the recording to MP4 without re-encoding the video.
- **Available in 10 languages**: English, Portuguese, Spanish, German, Russian, Chinese, French, Turkish, Hindi, and Indonesian. _(Note: Languages other than English and Portuguese were AI-translated. Native speakers are highly welcome to open a PR to improve them!)_
- **Cross-platform**: Works on Windows, macOS, and Linux.
- **Local AI transcription**: _(Windows only)_ Real-time transcription powered by [Whisper.cpp](https://github.com/ggerganov/whisper.cpp), running fully offline on your CPU. Useful for streams in languages you don't speak. No API keys, no costs, no audio ever leaves your machine.

## Security and authentication

You can watch public streams without signing in. Kick and YouTube also support native chat and Unified Chat for public streams while signed out. Twitch uses its embedded chat until you sign in to enable native chat and Unified Chat.

- **Sign-in:** Twitch and Kick use OAuth through `id.twitch.tv` and `kick.com`. For YouTube, you sign in directly with Google in a private window. The app never sees or handles your password.
- **Direct connections:** Your machine connects straight to Twitch IRC, Kick Pusher, and YouTube servers. There are no middleman proxies, servers, or analytics tracking your traffic.
- **Local storage:** Session tokens and YouTube cookies stay on your machine in standard app directories:
  - Windows: `%APPDATA%\multistream\`
  - macOS: `~/Library/Application Support/multistream/`
  - Linux: `~/.config/multistream/`
- **Open source:** The network calls and token handling live in [`apps/desktop/src-tauri/`](./apps/desktop/src-tauri/) for anyone to inspect. For security disclosures, see [`SECURITY.md`](./SECURITY.md).

## Downloads

| Platform                  | Download                                                                                                                                                                                                                            |
| :------------------------ | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Windows (x64)**         | [Installer (.exe)](https://github.com/ilanzgx/multistream/releases/latest/download/Multistream-windows-x64-setup.exe) · [MSI (.msi)](https://github.com/ilanzgx/multistream/releases/latest/download/Multistream-windows-x64.msi)   |
| **macOS (Apple Silicon)** | [DMG (.dmg)](https://github.com/ilanzgx/multistream/releases/latest/download/Multistream-macos-arm64.dmg)                                                                                                                           |
| **macOS (Intel)**         | [DMG (.dmg)](https://github.com/ilanzgx/multistream/releases/latest/download/Multistream-macos-x64.dmg)                                                                                                                             |
| **macOS (Homebrew)**      | `brew install --cask ilanzgx/multistream/multistream`                                                                                                                                                                               |
| **Linux (x64)**           | [AppImage (.AppImage)](https://github.com/ilanzgx/multistream/releases/latest/download/Multistream-linux-x64.AppImage) · [Debian (.deb)](https://github.com/ilanzgx/multistream/releases/latest/download/Multistream-linux-x64.deb) · [RPM (.rpm)](https://github.com/ilanzgx/multistream/releases/latest/download/Multistream-linux-x64.rpm) |
| **Browser Extension**     | [multistream-extension.zip](https://github.com/ilanzgx/multistream/releases/latest/download/multistream-extension.zip) (Chrome, Brave, Edge, Firefox) · [Guide](./apps/extension/README.md)                                        |

You can also check previous versions and signatures on the [Releases page](https://github.com/ilanzgx/multistream/releases).

## Important for macOS Users

As a free, open-source project, Multistream is distributed without a paid Apple Developer certificate. This causes macOS Gatekeeper to flag the application as "damaged" by default.

If you see the error _"Multistream is damaged and can't be opened"_, you have two options:

**1. Install via Homebrew (Recommended):**

```sh
brew install --cask ilanzgx/multistream/multistream
```

**2. Fix manually after downloading the DMG:**

Move `Multistream.app` to your `/Applications` folder, then run:

```sh
xattr -dr com.apple.quarantine /Applications/Multistream.app
```

## Keyboard Shortcuts

You can navigate the app quickly using these global hotkeys (they even work when you are interacting with a stream iframe):

| Shortcut                                                                                    | Action                                                |
| :------------------------------------------------------------------------------------------ | :---------------------------------------------------- |
| <kbd>D</kbd>                                                                                | Open add stream dialog                                |
| <kbd>F</kbd>                                                                                | Expand hovered stream as main view                    |
| <kbd>S</kbd>                                                                                | Capture screenshot of focused stream                  |
| <kbd>1</kbd> - <kbd>9</kbd>                                                                 | Switch to stream chat 1–9                             |
| <kbd>F11</kbd>                                                                              | Toggle application fullscreen                         |
| <kbd>Esc</kbd>                                                                              | Exit fullscreen, immersive view, or dismiss sidebars  |
| <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>T</kbd> (<kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>T</kbd>) | Reopen the last closed tab                            |

## Local Development

If you want to compile the app yourself or contribute to the project, follow the instructions below to set up your local development environment. See [`CONTRIBUTING.md`](./CONTRIBUTING.md) for full development workflows, translation guides, and testing commands.

### Prerequisites

- [Bun](https://bun.sh/)
- [Rust](https://www.rust-lang.org/)
- [cargo-nextest](https://nexte.st/) _(optional, recommended for ~10x faster backend tests)_
- _Linux users:_ Standard [Tauri Linux dependencies](https://v2.tauri.app/start/prerequisites/#linux) (`libwebkit2gtk-4.1-dev`, `libappindicator3-dev`, etc.)

### Setup

1. Clone the repository
   ```sh
   git clone https://github.com/ilanzgx/multistream.git
   ```
2. Install dependencies
   ```sh
   bun install
   ```
3. Set up environment variables (required for Kick chat login)
   Create a `.env` file inside `apps/desktop/src-tauri/` and add your Kick app credentials:
   ```env
   KICK_CLIENT_ID=your_client_id
   KICK_CLIENT_SECRET=your_client_secret
   TWITCH_CLIENT_ID=your_client_id
   ```
4. Start in development mode
   ```sh
   bun run desktop:tauri:dev
   ```

## Legal Notice

Multistream uses internal YouTube interfaces for native chat. Changes to those interfaces may affect how chat works.

Multistream is an independent open-source project and is not affiliated with, endorsed by, or connected to Twitch, Kick, YouTube, Amazon, or Google.

All trademarks, logos, and brand names belong to their respective owners.

## License

Distributed under the GPL-3.0 License. See [`LICENSE`](./LICENSE) for more information.
