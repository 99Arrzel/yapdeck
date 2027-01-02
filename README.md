# YapDeck

[![YapDeck: the same Oh My Pi response in Herdr on Linux and in mobile chat](assets/screenshots/yapdeck.png)](assets/screenshots/yapdeck.png)

**YapDeck is a voice-first, installable web app for [Oh My Pi](https://github.com/can1357/oh-my-pi) (OMP).** Leave the agent running on Linux. Check its work, dictate a correction, or start a new session from your phone. Code, tools, profiles and model accounts stay on the workstation. Herdr is optional.

[Quick start](#quick-start) · [Moving from YapDeck Alerts](#moving-from-yapdeck-alerts) · [Voice](#voice-dictation) · [Notifications](#notifications) · [Security](#security-and-privacy)

The cover shows one real conversation in an isolated demo workspace. [Herdr](assets/screenshots/herdr.png) · [Phone chat](assets/screenshots/chat.png)

## Quick start

Use a Linux workstation with [Bun](https://bun.sh/) (1.5.0), OMP, and a private HTTPS connection to your iPhone. No app store account or paid developer membership is needed. For iPhone notifications, use iOS 16.4 or later.

### 1. Start the workstation

If `omp` is already configured, keep your setup. Otherwise install it with `bun install -g @oh-my-pi/pi-coding-agent`, run `omp`, and configure a model provider. Then, as that same Linux user:

```sh
git clone https://github.com/99Arrzel/yapdeck.git
cd yapdeck
bun install --frozen-lockfile
bun run autostart
loginctl enable-linger "$USER"
```

`autostart` builds the phone app and installs, enables and restarts `yapdeck-bridge.service` for your user. The same process serves the app, API and alert monitor on `127.0.0.1:8787`. Lingering lets it start after reboot without a desktop login. For a foreground run instead of a service, use `bun start`.

### 2. Connect privately

Put both devices on the same [Tailscale](https://tailscale.com/) network. Enable HTTPS when prompted by [Tailscale Serve](https://tailscale.com/kb/1312/serve):

```sh
tailscale serve --bg --https=8443 http://127.0.0.1:8787
tailscale serve status
```

Use the private `https://…:8443/` address shown by Serve. Do not use Funnel or publish the bridge on the internet. A different trusted reverse proxy must preserve the Host header and support WebSocket upgrades at `/dictation`.

### 3. Install first, then pair

1. Open the private address in **Safari**. Tap **Share → Add to Home Screen**. Turn on **Open as Web App** if shown, then tap **Add**.
2. Launch **YapDeck** from its new icon. On the computer, run `bun run pair` in this checkout. **Already receiving alerts?** Use [the migration command](#moving-from-yapdeck-alerts) instead.
3. Optionally name the computer. Tap **Scan pairing code** inside YapDeck and point the camera at the terminal QR. For manual entry, run `bun run pair --text` and paste the private JSON code. Each new code invalidates the preceding invitation. Codes expire after five minutes and work once.
4. Open a live session or tap **New session** beside **Oh My Pi**. Tap the bell for [notifications](#notifications).

For a non-default private host, append the origin, for example `bun run pair https://pc.example.test:8443`. On other supported browsers use **Install YapDeck** or the browser’s install menu. Each separate browser or Home Screen installation has its own storage.

### Moving from YapDeck Alerts

Keep your existing Alerts icon installed for now. Install the full app from `/` as above. On the same workstation, run:

```sh
bun run pair --keep-alerts
```

Scan the code in the **new** app. This replaces the old client’s access but retains your current Web Push destination and notification choices. Tap **bell → Move alerts to this app**, allow notifications, and check for the test alert. The bridge waits for the push provider to accept the new subscription before replacing the previous one. Confirm that a test arrives in **YapDeck** before deleting the old Alerts icon. If your camera is unavailable, use `bun run pair --keep-alerts --text`.

## Everyday use

<p>
  <img src="assets/screenshots/sessions.png" width="31%" alt="Live sessions grouped by direct OMP and Herdr space">
  <img src="assets/screenshots/commands.png" width="31%" alt="Slash command previews above the composer">
  <img src="assets/screenshots/notifications.png" width="31%" alt="Choose which events reach this iPhone or PC">
</p>

- **Steer a session.** Type, paste, or dictate. Tap the paperclip to open the system photo picker directly, tap the camera to take a photo, or paste a screenshot into the message field. Tap any of the four attachment previews to inspect it before sending. Follow-ups appear in chat even when OMP is busy. **Stop agent** interrupts the current turn. Closing a session from its **…** menu closes the actual session on the computer.
- **Read replies.** Chat renders Markdown, code, images, Mermaid diagrams and tables. Comparable numeric columns have a chart view. Use **Read aloud** or **Settings → Live output** to follow the terminal.
- **Control OMP.** Tap the model or effort pill, or type `/` to preview commands such as `/context`, `/new` and `/restart`. Expand the context meter for usage, compaction and subagent details when reported by OMP.

### Where sessions run

- **Oh My Pi → New session** starts an independent OMP terminal on the selected workstation. It stays alive when you close the phone app or restart the bridge.
- **Herdr space → New session** starts a tab in that space. YapDeck discovers local OMP terminals through `hc` and uses `herdr-app` for spaces and tabs.
- **From a terminal:** `bun run omp` starts OMP with the YapDeck extension in the checkout. For another folder, run `omp -e /absolute/path/to/yapdeck/workstation/extension.ts` there. The phone lists live sessions, not every saved conversation. A plain OMP process outside Herdr needs the extension to appear.

### Folders, profiles and additional computers

Put optional service settings in `~/.config/yapdeck/bridge.env` as `NAME=value` lines. Use absolute paths, not shell expansions. Restart with `systemctl --user restart yapdeck-bridge`.

- `YAPDECK_WORKSPACES=/home/me/code/api:/home/me/code/site` adds folders to the picker. This is **not** a sandbox for the running agent.
- `YAPDECK_HERDR=0` disables Herdr discovery. By default it is used if `hc` is available.
- **Personal** is OMP’s default profile. Named profiles come from `~/.omp/profiles/<name>/agent` on that computer.
- Keep `XDG_CONFIG_HOME`, `XDG_STATE_HOME` and `XDG_RUNTIME_DIR` consistent across the service, pairing command and desktop OMP sessions.

To add a laptop, install the bridge and private HTTPS there too. On **the laptop**, set `YAPDECK_WEB_ORIGINS=https://pc.example.test:8443` to the exact origin hosting your installed app (no trailing slash). Restart the laptop’s bridge. This allows your PC’s app to control that laptop after pairing. Only allow origins you control; separate multiple trusted origins with commas. Run `bun run pair` on the laptop. In the installed app tap the computer name above **Live sessions → Add computer**, then scan. Switch, rename or remove computers from that menu. Sessions, preferences and credentials are separate per workstation.

## Voice dictation

Install [voice-dictate](https://github.com/99Arrzel/voice-dictate) on each workstation where you want voice input. In `~/.config/voice-dictate/config.toml`, set `[server]` to `enabled = true`, `host = "127.0.0.1"` and `port = 8765`. Generate a private token with `openssl rand -hex 32`, set `token` in the same section, and restart `systemctl --user restart voice-dictate` if using its service. The phone never needs this token.

Tap the microphone, speak, then tap **Review**. The phone streams mono audio to the bridge. The bridge submits speech segments to the local `/transcribe` endpoint. With `[opensky]` enabled, its local `/inference` endpoint (default port `8178`) supplies provisional text between pauses. Edit the draft before sending.

There is no two-minute cutoff. **Keep YapDeck in the foreground while recording.** Switching apps, locking the phone or losing connectivity can interrupt capture. Review any partial draft before sending it.

## Notifications

Open the **bell** on each computer, tap **Enable notifications**, allow the prompt and verify the test. Choose starts, completions, errors, requests for input and interruptions separately for phone and PC. Use **Test** to check delivery. The Linux bridge monitors sessions while the phone app is closed. The workstation must be running, with outbound access to the push service. Opening a session requires a connection to the workstation.

- **iPhone:** Web Push requires the Home Screen app. If permission was denied, allow notifications for YapDeck in iOS Settings. Focus and notification settings can silence a delivered alert.
- **Linux:** PC alerts need a desktop session, `notify-send` and a session bus. On GNOME with `gdbus`, **Quiet iPhone at my PC** can suppress duplicate alerts while the computer is unlocked and recently active.

## Security and privacy

> A paired client can steer an agent with your Linux permissions. Treat a pairing QR or text code like a temporary password. Only pair trusted devices, computers and projects.

- Each bridge accepts **one paired client at a time**. Generating a code does not revoke access. Redeeming a normal code replaces access and clears that computer’s notification registration and preferences. Only use `--keep-alerts` to migrate your own trusted device.
- Lost a phone or shared a code? Run `bun run pair --revoke` on that workstation. This invalidates access and any outstanding invitation without terminating OMP sessions.
- The hosting workstation uses a Secure, HttpOnly cookie and a pairing identifier. Browser storage holds computer names, settings and credentials for additional origins. Removing site data requires pairing again. The service worker saves static UI assets for offline launch, not chat history, API responses, recordings or photos. Live functions need a connection.
- The bridge keeps pairing verifiers, notification settings, push keys and staged photos under `~/.local/state/yapdeck` by default. Private sockets live under `$XDG_RUNTIME_DIR/yapdeck-sessions`, falling back to the state directory.
- OMP and voice-dictate have their own histories and provider settings. Speech cleanup may use a remote provider even if you discard the draft. Lock screen notifications include status and profile or terminal labels, not prompt or reply text. Keep credentials, private configuration and session logs out of commits and screenshots.

## Development and troubleshooting

```sh
bun run check
bun test workstation
bun run build:web
```

Rebuild after UI changes. Open **Settings** in YapDeck to see the installed build and check for updates. Tap **Update now** when available. Finish recording or send or clear a draft first. You don’t need to reinstall or pair again.

To update the installed service after pulling changes, run `bun install --frozen-lockfile` then `bun run autostart`. Use `systemctl --user status yapdeck-bridge` and `journalctl --user -u yapdeck-bridge -n 50` for startup issues. For connection problems, check `tailscale serve status`, the HTTPS origin and whether both devices are on the same private network. If only voice fails, check microphone permission, the speech server and WebSocket forwarding.

## License

YapDeck is released under the [MIT License](LICENSE). Bundled JetBrains Mono Nerd Font files retain their [SIL Open Font License](assets/fonts/OFL.txt) and [Nerd Fonts notices](assets/fonts/Nerd-Fonts-LICENSE).
