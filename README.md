# YapDeck

[![YapDeck: the same Oh My Pi response in Herdr on Linux and in mobile chat](assets/screenshots/yapdeck.png)](assets/screenshots/yapdeck.png)

**YapDeck is a voice-first iPhone remote for [Oh My Pi](https://github.com/can1357/oh-my-pi) (OMP).** Leave the agent running on Linux, check what it’s doing from your phone, and send a correction without opening a remote desktop. OMP keeps using the workstation’s files, profiles, tools, and model accounts.

I built this to steer the OMP sessions I already run in Herdr without having to navigate a desktop terminal on a small screen. **Herdr is optional.** Start sessions directly from the phone, or pick up a conversation in an existing tab. Pair a laptop separately to keep its projects and settings apart from your desktop’s.

[Quick start](#quick-start) · [Voice](#voice-dictation) · [Notifications](#notifications) · [Security](#security-and-privacy) · [Share image](assets/screenshots/yapdeck.png)

The cover shows one real conversation in an isolated demo workspace. Open the [Herdr screenshot](assets/screenshots/herdr.png) or [phone-sized Expo web preview](assets/screenshots/chat.png) at full resolution.

## Quick start

Start with text chat. You don’t need a speech server, Herdr, a paid Apple developer account, or a project `.env` file to try it.

### 1. Prepare the Linux workstation

Install [Bun](https://bun.sh/) (this repo uses 1.5.0), a compatible Node.js version for Expo (for example, Node 24.3+ on the 24.x line), and OMP. If OMP already works in your terminal, keep your setup. Otherwise:

```sh
bun install -g @oh-my-pi/pi-coding-agent
omp
```

Configure a model provider in OMP and make sure it can answer a prompt. Then, as that same Linux user:

```sh
git clone https://github.com/99Arrzel/yapdeck.git
cd yapdeck
bun install --frozen-lockfile
bun run bridge
```

Leave the bridge running. It listens on `127.0.0.1:8787`. Run the remaining commands from the checkout in separate terminals. For an always-on workstation, [install the startup services](#start-after-a-reboot) instead of keeping terminals open.

### 2. Connect the phone privately

Put the computer and iPhone on the same [Tailscale](https://tailscale.com/) network. Use [Tailscale Serve](https://tailscale.com/kb/1312/serve) to provide HTTPS inside that network. Enable HTTPS when prompted.

```sh
tailscale serve --bg --https=8443 http://127.0.0.1:8787
tailscale serve status
```

**Use Serve, not Funnel.** Don’t publish the bridge or the Expo development server to the internet. Restrict access to your own devices.

### 3. Open the app, then pair it

There are **two different QR codes**:

1. **Open YapDeck.** Install [Expo Go](https://expo.dev/go) with SDK 58 support. Run `bun run start` and scan the Expo QR with the iPhone Camera. For the first run, use the same trusted Wi-Fi network and allow local network access.
2. **Authorize the computer.** Run `bun run pair`. In YapDeck, enter a name such as **Studio PC**, tap **Scan pairing code**, and scan this second QR. It’s private, single-use, and valid for five minutes.
3. **Start working.** Open **Live sessions → Oh My Pi → New session**, choose a folder and OMP profile, then tap **Start session**. Try asking “What does this project do?”

Expo Go needs the development server on port `8081` to load the app. When away from Wi-Fi, use a reachable private address for Metro, for example `REACT_NATIVE_PACKAGER_HOSTNAME="$(tailscale ip -4)" bun run start`. A [signed build](#signed-iphone-build) includes the app bundle and doesn’t need Metro. Both options need the workstation bridge online.

Already have a private HTTPS reverse proxy? Forward HTTP **and WebSocket upgrades** to the loopback bridge. Run `bun run pair https://workstation.example.com` with your own HTTPS origin, no path or query string.

### Start after a reboot

On Linux with systemd, stop any manually started bridge and Metro first. Keep the Tailscale Serve route from step 2. From the checkout, as the same user who runs OMP, choose **one**:

```sh
bun run autostart --expo-go   # bridge + Expo Go over Tailscale
bun run autostart             # bridge only, for a signed app or a second computer
```

The installer starts and enables user services and prints an Expo Go launch QR if requested. It doesn’t generate a pairing code or change your phone authorization. **For startup before desktop login**, check `loginctl show-user "$USER" -p Linger`. If it says `Linger=no`, run `loginctl enable-linger "$USER"` once. This keeps your user manager running after logout, including your other enabled user services.

- `yapdeck-bridge.service` starts the API and notification monitor. Put optional `YAPDECK_WORKSPACES` and `YAPDECK_HERDR` settings in `~/.config/yapdeck/bridge.env` as `NAME=value` lines with absolute paths. Restart with `systemctl --user restart yapdeck-bridge`.
- `--expo-go` adds `yapdeck-expo.service` and `yapdeck-tailnet.socket`. Metro listens on loopback. A systemd TCP forwarder listens on this computer’s Tailscale IPv4 address on port `8081`, not your LAN. **Metro has no login:** restrict that port to trusted devices in your tailnet. Run the installer again if you move the checkout, change tool locations or get a new Tailscale IP.
- Check startup with `systemctl --user status yapdeck-bridge` and `journalctl --user -u yapdeck-bridge -b`. The services restart automatically on process exit. They don’t wake a sleeping PC, launch a graphical desktop, or restore OMP processes from before a reboot.

## Everyday use

<p align="center">
  <img src="assets/screenshots/sessions.png" width="31%" alt="Live sessions grouped by direct OMP and Herdr space">
  <img src="assets/screenshots/commands.png" width="31%" alt="Slash command previews above the composer">
  <img src="assets/screenshots/notifications.png" width="31%" alt="Choose which events reach this iPhone or PC">
</p>

- **Steer a session.** Type, paste, dictate, or attach up to four images from the camera, photo library, or clipboard. Follow-ups appear in chat while OMP is busy. **Stop agent** interrupts the current turn. The session’s **…** menu closes the actual session, not just its card.
- **See what changed.** Compact chat renders Markdown, code, local images, Mermaid diagrams, and tables. Comparable numeric columns have a chart view. Use **Read aloud** for the latest reply, or **Settings → Live output** to follow the terminal.
- **Control OMP.** Tap the model or effort pill, or type `/` to preview available commands such as `/context`, `/new`, and `/restart`. Expand the context meter for usage, compaction, and subagent details when reported by OMP.
- **Add a laptop.** Start a bridge and configure private HTTPS on the laptop, then run `bun run pair` **there**. Above **Live sessions**, tap the computer name → **Add computer**. Name it and scan its QR. Use that menu to switch, rename, or remove a computer. Each computer has separate sessions, profiles, credentials, display preferences, and notification rules.

### Where sessions run

| Start here | What you get |
| --- | --- |
| **Oh My Pi → New session** | A dedicated OMP terminal on Linux, with chat, live output, and interactive commands. It survives disconnecting the phone or restarting the bridge. |
| **Herdr space → New session** | A real tab in that desktop space. The bridge discovers local OMP terminals through `hc` and uses `herdr-app` for spaces and tabs. |
| `bun run omp` in the checkout | A desktop OMP process with the YapDeck extension. Without terminal access, it supports chat, model and effort changes, stop, and close, but not a live screen or the full interactive command menu. |

To start OMP from another project, use `omp -e /absolute/path/to/yapdeck/workstation/extension.ts` there. A plain OMP process outside Herdr needs the extension to appear. The browser lists **live** sessions, not every saved OMP conversation.

### Folders, profiles, and environment

The direct session picker includes the bridge’s working directory and trusted local OMP folders discovered through Herdr. To add projects or disable Herdr, set these **on the workstation** when starting the bridge:

```sh
YAPDECK_WORKSPACES="$HOME/code/api:$HOME/code/site" YAPDECK_HERDR=0 bun run bridge
```

- `YAPDECK_WORKSPACES` adds existing absolute directories, separated by `:`. This controls the picker, **not** what an agent can access after launch.
- `YAPDECK_HERDR=0` skips Herdr discovery. By default, YapDeck uses it if `hc` is available.
- **Personal** is OMP’s default profile. Named profiles are discovered under `~/.omp/profiles/<name>/agent` on the selected computer.
- `XDG_CONFIG_HOME`, `XDG_STATE_HOME`, and `XDG_RUNTIME_DIR` control configuration, private state, and session socket locations. Keep them consistent across the bridge, pairing command, and desktop OMP sessions.

## Voice dictation

Install [voice-dictate](https://github.com/99Arrzel/voice-dictate) on each workstation where you want voice input. Enable its HTTP server in `~/.config/voice-dictate/config.toml` (or under `$XDG_CONFIG_HOME`). Set `[server]` to `enabled = true`, `host = "127.0.0.1"`, and `port = 8765`. Generate a private token with `openssl rand -hex 32` and put it in the same section as `token`. Restart the service with `systemctl --user restart voice-dictate` if using its systemd unit. The phone never needs that token.

Tap the microphone, speak, then tap **Review**. The phone streams mono audio to the paired bridge. The bridge submits speech segments to the local `/transcribe` endpoint and returns text as it arrives. With `[opensky]` enabled, its local `/inference` endpoint (default port `8178`) also supplies provisional text between pauses. Edit the draft before sending.

There’s no two-minute cutoff. **Keep YapDeck in the foreground while recording.** Switching apps, locking the phone, or losing the connection can interrupt capture. Review any partial draft before sending it.

## Notifications

Tap the **bell** on each computer. Select starts, completions, errors, requests for input, and interruptions separately for iPhone and PC. Use **Test** to check delivery. The Linux bridge monitors sessions even while the phone app is closed.

- **Linux:** run the bridge in a desktop session with `notify-send` and a session bus. On GNOME with `gdbus`, **Quiet iPhone at my PC** can suppress duplicate phone alerts while the computer is unlocked and recently active.
- **Expo Go:** tap **Set up iPhone alerts**. Open the private setup link in Safari, choose **Share → Add to Home Screen**, then launch **YapDeck Alerts** and tap **Enable alerts**. The link expires after 15 minutes. This companion handles Web Push; the main app is still React Native.
- **Signed iPhone build:** allow notifications when prompted. Native push uses an EAS project ID and Apple push credentials instead of the companion.

### Signed iPhone build

**You can install YapDeck on an iPhone without Expo Go, Metro, or a public App Store release.** From Linux, use [EAS internal distribution](https://docs.expo.dev/build/internal-distribution/) to build and sign the app in the cloud. This still uses the Expo SDK and requires [Apple Developer Program membership](https://developer.apple.com/programs/enroll/). The free [Personal Team](https://developer.apple.com/help/account/basics/about-your-developer-account/) route needs Xcode on a Mac and a new installation every seven days.

Choose your own `ios.bundleIdentifier` in `app.json`, link your EAS project, and register your iPhone:

```sh
bunx --package eas-cli eas login
bunx --package eas-cli eas init
bunx --package eas-cli eas device:create
bunx --package eas-cli eas build --platform ios --profile preview
```

Follow the signing and push credential prompts. Open the private build link on the registered iPhone and tap **Install**. Launch **YapDeck** directly. It has separate storage from Expo Go: pair each computer once with `bun run pair`, then set up notifications again. Redeeming that code replaces the old Expo Go pairing on that computer.

Once you’ve switched, stop the optional Expo Go services and keep the bridge:

```sh
systemctl --user disable --now yapdeck-tailnet.socket yapdeck-expo.service
```

The `production` profile is for store builds. Keep signing files and Apple credentials out of Git.

## Security and privacy

> A paired client can steer an agent with your Linux account’s permissions. Treat a pairing QR like a temporary password. Use trusted projects and devices only.

- One phone can remember multiple computers. **Each bridge accepts one paired client at a time.** Redeeming a new invitation replaces the previous client and resets that computer’s push registration and preferences. Merely generating a code does not disconnect the existing client.
- Lost a phone, shared a pairing code, or removed an offline computer? Run `bun run pair --revoke` on that workstation to invalidate the pairing and any pending invitation. Unlinking does not terminate running OMP sessions.
- iOS stores pairings in SecureStore. The web preview uses browser session storage. The bridge keeps pairing verifiers, notification settings, push keys, and staged photos under `~/.local/state/yapdeck` by default. Its private sockets live under `$XDG_RUNTIME_DIR/yapdeck-sessions`, falling back to the state directory.
- OMP and voice-dictate have their own histories and provider settings. Speech cleanup can use a remote provider, and transcription history can exist even if you discard the draft. Push notifications include status and profile or terminal labels, not prompt or reply text.
- Never put provider keys, pairing links, or speech tokens in `EXPO_PUBLIC_*` variables: those values are bundled into the client. Keep `.env` files, private configuration, session logs, and signing credentials out of commits and screenshots.

## Development and troubleshooting

```sh
bun run check     # mobile and workstation TypeScript
bun test          # Bun tests
```

For a local browser preview, run `bun run web` and `bun run pair --web` with the bridge running. Open the printed link on that computer at `http://localhost:8081`. **Redeeming it replaces that bridge’s phone pairing.** Use a separate test workstation if you want to keep your phone connected.

| Symptom | Check |
| --- | --- |
| Expo opens, but pairing fails | The Expo QR opens the app. Use a fresh `bun run pair` QR inside YapDeck. Check `tailscale serve status` and HTTPS access on port `8443`. |
| Can’t reach the workstation | Check that it’s awake, Tailscale is connected, and the bridge is running. `curl -i http://127.0.0.1:8787/state` should return `401` without a credential. |
| Missing session or folder | Run `omp` as the same user, load the extension outside Herdr, and check the absolute paths in `YAPDECK_WORKSPACES`. For Herdr, check `hc ls` and `herdr-app ls`. |
| Text works, but voice doesn’t | Check microphone access, the local voice-dictate server and token, and WebSocket forwarding at `/dictation`. |
| No iPhone alerts | Check the selected computer’s bell settings, send a test, and check iOS notification permissions and Focus. After re-pairing, set up alerts again. |

## License

YapDeck is released under the [MIT License](LICENSE). Bundled JetBrains Mono Nerd Font files retain their [SIL Open Font License](assets/fonts/OFL.txt) and [Nerd Fonts notices](assets/fonts/Nerd-Fonts-LICENSE).
