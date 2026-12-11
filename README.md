<p align="center"><img src="docs/brand/logo-512.png" width="112" alt="Scrapwarden logo"></p>

# Scrapwarden

[Website](https://jvlsile.github.io/scrapwarden/) · [English](README.md) · [Español](README.es.md)

[![CI](https://github.com/jvlsile/scrapwarden/actions/workflows/ci.yml/badge.svg)](https://github.com/jvlsile/scrapwarden/actions/workflows/ci.yml) [![Latest release](https://img.shields.io/github/v/release/jvlsile/scrapwarden?include_prereleases)](https://github.com/jvlsile/scrapwarden/releases/latest) [![License: MIT](https://img.shields.io/badge/license-MIT-5BB5A2)](LICENSE)

**A free, self-hosted web panel to install, run, moderate and grow your Rust dedicated server.**
Windows and Linux. English, Spanish, Portuguese and French. No cloud account, no subscription: it runs on your own machine and your data stays with you.

![Live map with roads, rails, rivers, monuments, events and players](docs/screenshots/map.png)

> **🧪 Public beta.** Scrapwarden is new: things may break. If you find a bug, use **Report a bug** in the panel's side menu or [open an issue](https://github.com/jvlsile/scrapwarden/issues/new/choose); it helps a lot.

> Scrapwarden is free and open source (MIT). If it saves you time, you can support development on [Ko-fi](https://ko-fi.com/scrapwarden) ❤

---

## Why Scrapwarden

Most Rust admins juggle several tools: one to install the server, a paid RCON dashboard, a Discord bot, a store plugin and a pile of scripts for wipes. Scrapwarden puts all of it in one panel:

- **Set up**: installs SteamCMD, the server, and Oxide or Carbon in one click, with a real progress bar.
- **Run**: live console, scheduled restarts with warnings, backups, and a wipe planner that knows Facepunch's forced wipe.
- **Moderate**: F7 report tickets, an in-game `/staff` menu, a chat filter that blocks messages before they're sent, warnings with automatic sanctions, cheat alerts and Steam profile checks.
- **Grow**: a public server page with a "Connect" button, a two-way Discord bot, Tebex store delivery and VIP that expires on its own.

## Features

| | |
|---|---|
| **Existing & rented servers** | Import a server you already have on the same machine (reads your `.bat`/`.sh`, keeps your map and plugins) or connect to a **rented server over RCON** with just the IP, port and password. Add FTP/SFTP access to manage its plugins too. |
| **Installer** | SteamCMD, Rust (`public` / `staging` / `aux`), Oxide or Carbon in one click, or back to vanilla. Progress, speed and ETA. |
| **Dashboard** | Players and queue, FPS, entities, CPU, RAM. Global message, save, restart with countdown warnings. |
| **Live map** | Players by team, sleepers, cargo / heli / Bradley / Chinook, roads, rails, rivers, power lines, monuments, grid and a legend. |
| **Structures** | Paste saved CopyPaste builds (arenas, bases, event areas) anywhere on the live map with the server running, undo them, and paste them again after every wipe. |
| **Map finder** | Search procedural maps on RustMaps by size, monuments, islands and rivers, see them before picking a seed, and queue maps for the next wipes. |
| **Custom maps** | Upload a RustEdit `.map` and the panel hosts the download link for players, or use your own URL. |
| **Console & chat** | Live server log with filters and RCON history. Global, team and private chat history with search; message players from the panel. |
| **Players & teams** | Kick, ban, owner/moderator, give items, inventory viewer with item icons. Team-size limit alerts. |
| **F7 report tickets** | Every in-game F7 opens a ticket, grouped by reported player. Assign, add staff notes, close with a sanction and thank the reporters. |
| **In-game staff (`/staff`)** | A UI inside Rust for your mods and admins: reports, warn, mute, kick, ban, teleport, heal, time, weather, events. Two levels, everything logged. |
| **Shared bans** | Scrapwarden acts as a server for Rust's official **Centralized Banning**: a ban on one server applies to all of them, vanilla included, no plugins. One secret key per server, optional external lists (another Scrapwarden, Server Armour) in alert or block mode. |
| **Moderation** | Notes, warnings with automatic escalation, timed mutes and temp bans, word filter with wildcards. |
| **Watch** | Alerts for suspicious headshot rates, impossible distances, antihack violations, kill streaks, shared IPs and ban evasion. Steam checks (VAC, recent game bans, account age, private profile, hours). VPN, proxy, hosting-IP and country detection. |
| **Rates & world** | One-click PvP/PvE, gather / pickup / quarry / craft multipliers, decay, upkeep, radiation, time of day, weather and events. |
| **Quests** | **Quest House** NPCs on the map plus `/quest`. Gather, craft, kill, loot, explore and deliver quests. **Daily and weekly generator** plus your own quests. Rewards in points, items, kits or VIP for N days, and a **points shop**. |
| **PvE tools** | PvE protection enforced by the panel plugin (no player damage, no damage to other bases, traps and turrets, optional heli), PvP zones on monuments, abandoned base finder with manual or automatic cleanup, built-in kits, homes and teleport (/home, /tpr), auto doors, furnace splitter and stack sizes, scheduled bosses and night zombies, plus a one-click pack with Backpacks and RemoverTool. |
| **Wipe planner** | Facepunch forced wipe (first Thursday, 19:00 London) plus weekly or biweekly wipes, with countdown, chat and Discord warnings, backup, update and new seed. |
| **Statistics** | Players over time, peak hours heatmap, new vs returning players, playtime and kill rankings, per wipe or up to 90 days. |
| **Performance** | Startup timing by phase with tips to boot faster, low-FPS / high-RAM / frozen-server alerts and optional auto-restart. |
| **Discord bot** | Game chat ↔ Discord channel, `/status`, `/players`, `/wipe` (shown in each user's Discord language), plus staff commands (`/say`, `/kick`, `/ban`, `/vip`, `/tickets`). No extra dependencies. |
| **Public page** | A page for your players at `/server`: status, connect button, wipe countdown, rates, activity, map (without player positions), rules and links. |
| **Tebex store** | Purchases are delivered automatically over RCON: no Tebex plugin, no open ports. `scrapwarden.vip {id} vip 30` grants a VIP that expires on its own. |
| **VIP with expiry** | Put a player in an Oxide/Carbon group for N days. Optional queue priority. Removed automatically when it expires. |
| **Plugins & permissions** | uMod search and one-click install, upload `.cs`, enable/disable, reload, JSON config editor, update checks. Grant permissions and manage groups. |
| **Admins** | Multiple users with roles (owner, admin, moderator, viewer), two-factor authentication (TOTP) and an activity log of who did what. |
| **Built-in wiki** | Every feature explained inside the panel, in every language. |

<table>
<tr>
<td><img src="docs/screenshots/ticket.png" alt="F7 report ticket"></td>
<td><img src="docs/screenshots/store.png" alt="Tebex store delivery"></td>
</tr>
<tr>
<td><img src="docs/screenshots/public-page.png" alt="Public server page"></td>
<td><img src="docs/screenshots/wipes.png" alt="Wipe planner"></td>
</tr>
<tr>
<td><img src="docs/screenshots/rates.png" alt="Rates, PvP/PvE, time, weather and events"></td>
<td><img src="docs/screenshots/watch.png" alt="Cheat alerts"></td>
</tr>
</table>

More screenshots in [`docs/screenshots`](docs/screenshots).

**Try it without installing:** [live demo](https://jvlsile.github.io/scrapwarden/demo/) with sample data.

The full guide is in the built-in wiki and online at **[jvlsile.github.io/scrapwarden/wiki.html](https://jvlsile.github.io/scrapwarden/wiki.html)**. New admins get a short welcome tour the first time they sign in.

## Requirements

- **Windows** 10/11 or Windows Server 2019+, **or Linux** (Ubuntu 22.04/24.04, Debian 12), 64-bit.
- **Node.js 18.20+** (20 or 22 LTS recommended) (the Windows installer installs it with winget if missing).
- About **12 GB of free RAM** for a 3500 map and **20 GB of disk**.

## Quick start

Download the [latest release](https://github.com/jvlsile/scrapwarden/releases/latest) (or `git clone https://github.com/jvlsile/scrapwarden.git`).

**Windows**

1. Extract it, for example to `C:\Scrapwarden`.
2. Right-click **`install-windows.ps1`** → **Run with PowerShell**. It installs Node.js and the dependencies, opens the firewall ports and can register the panel to start with Windows.
3. Open <http://localhost:8080> and create your owner account.

Next time, just double-click **`start-windows.bat`**.

**Linux**

```bash
cd scrapwarden
sudo bash install.sh
```

This creates a `rustserver` user, installs Node.js, runs the panel as a `systemd` service on port 8080 and opens the ports in `ufw`.

**Manual (any OS)**

```bash
npm install --omit=dev
npm start            # http://localhost:8080
```

**Already have a server?** In **Install**, pick **I already have one here** to import its folder, or **Rented server (RCON)** to connect to a server at a game host. See below.

**New server**: Install → Install server → (optional) Install Oxide or Carbon → set the name and map in Server settings → Start.
The built-in **Wiki** walks you through everything else.

## Existing and rented servers

**Same machine.** Install → *I already have one here*: point to the folder that contains `RustDedicated` and click **Detect**. Scrapwarden reads your start script (`.bat`, `.cmd`, `.sh`) and `server.cfg` to keep the same ports, identity, RCON password, name, map and seed, and keeps your other launch parameters. Nothing is reinstalled or deleted. If the server is already running, the panel attaches to it.

**Rented server (remote mode).** Install → *Rented server (RCON)*: enter the IP, RCON port and password from your host. Everything that works over RCON is available: console, players, chat, moderation, F7 tickets, `/staff`, watch, statistics, Discord bot, Tebex, VIP, rates, world controls and the public page. Installing, backups and wipes stay with your host.

**FTP/SFTP access (optional).** In remote mode, add your host's FTP, FTPS or SFTP details and the folder that contains `RustDedicated`, then press **Test**. The **Plugins** section then works as usual (uMod install, upload, enable/disable, config editor) and the panel uploads and updates `ScrapwardenBridge.cs` itself. Without it, download `ScrapwardenBridge.cs` from the panel and upload it to `oxide/plugins` or `carbon/plugins` with your host's file manager. Prefer SFTP: plain FTP sends the password unencrypted.

 Scheduled restarts warn players, save and shut the server down so your host can start it again.

## Shared bans

**Shared bans** turns the panel into an endpoint for Rust's [Centralized Banning](https://wiki.facepunch.com/rust/centralized-banning). Enable it and the panel sets `server.bansServerEndpoint` on its own server. For other servers, set the panel's public address, add a server to get its command (each one has its own 256-bit key you can rotate or revoke) and paste it into that server's console and `server.cfg`. The list contains your server's native bans, bans added in the panel and, optionally, mutes. External lists in the same format can be checked in alert or block mode; only the SteamID is sent. With the default failure mode, players can still join if the panel is down, so your servers never depend on it.

## VPN and country detection

**Watch → VPN, proxy and country** checks each player's IP when they join, using [proxycheck.io](https://proxycheck.io) (free key, 1,000 queries a day) or ip-api.com (no key, non-commercial use only). For VPN/proxy, hosting IPs and country you can do nothing, alert or kick, with a country block or allow list and a whitelist of SteamIDs or IPs. Results are cached for 3 days in `data/ipcheck.json`.

## Updating

The panel checks this repository's releases every 6 hours and shows **New version** in the sidebar when one is out. It only notifies: nothing is downloaded or installed automatically. Turn it off in **Account → Panel updates** or with `SCRAPWARDEN_NO_UPDATE_CHECK=1`.

**Usage count.** Once a day the panel downloads `ping.txt`, a file of a few bytes, from the GitHub release of its version. GitHub only adds that download to a public counter, which shows how many panels of each version are active. No data about you or your server is sent. Turn it off in **Account → Panel updates** or with `SCRAPWARDEN_NO_USAGE_PING=1`.

From 1.0.0-beta.4, press **Update now** in **Account → Panel updates**. The panel downloads the release zip, checks it against GitHub's checksum, keeps a copy of the current version in `backups/panel/`, installs the new files and dependencies, and restarts itself. Your `data/`, `server/`, `steamcmd/` and `backups/` folders are never touched. If the panel started the Rust server, it saves and stops it before restarting and starts it again afterwards. If anything fails, the previous version is restored.

To update by hand (or from 1.0.0-beta.3 and earlier), stop the panel, replace the files with the new release (keep your `data/`, `server/`, `steamcmd/` and `backups/` folders), run `npm install --omit=dev` and start it again. A copy installed with `git clone` updates with `git pull`.

## Ports

| Port | Protocol | Purpose |
|---|---|---|
| 28015 | UDP | Game |
| 28017 | UDP | Query (server browser) |
| 28016 | TCP | RCON: **don't open it**, the panel connects locally |
| 28082 | TCP | Rust+ companion app |
| 8080 | TCP | Web panel |

## The ScrapwardenBridge plugin

With Oxide or Carbon, the panel installs and updates its companion plugin **ScrapwardenBridge** automatically. It powers the live map, inventories, cheat detection, F7 tickets, rates, events, the chat filter, `/staff` and queue priority. It can only be used over RCON, never by players. Without a framework you still get the installer, console, players, chat, scheduled restarts, wipes, statistics, the Discord bot and the public page.

## Security

- Passwords hashed with `scrypt`, optional TOTP two-factor with recovery codes, `HttpOnly` + `SameSite=Strict` session cookie, login lockout after failed attempts.
- Permissions are enforced by the server, not just hidden in the UI. Every action is written to the activity log.
- Secrets (Steam API key, Discord token, Tebex key) are stored only in `data/config.json` and never sent back to the browser.
- To reach the panel from the Internet, put it behind HTTPS (Caddy, Nginx) or use a VPN / SSH tunnel:

  ```
  panel.example.com {
      reverse_proxy localhost:8080
  }
  ```

Found a vulnerability? See [SECURITY.md](SECURITY.md).

## Translations

The UI and the wiki live in `public/i18n/<code>.json`. To add a language, copy `en.json`, change `meta.code` and `meta.name`, translate, and run:

```bash
node tools/check-i18n.js
```

It appears in the language selector automatically. Pull requests with new languages are very welcome.

## Contributing

The website wiki (`docs/wiki.html`) is generated from the panel's wiki with `npm run build:wiki`, and the live demo (`docs/demo/`) with `npm run build:demo`, which runs the real panel against a simulated Rust server (`tools/demo/`). Run both before a release.


Bug reports, ideas and pull requests are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) first.

## Support the project

Scrapwarden is built in spare time and is free for everyone. If it helps you run your server:

- ⭐ Star the repository
- ☕ Support it on [Ko-fi](https://ko-fi.com/scrapwarden)
- 🗣️ Tell other server owners about it

## License

[MIT](LICENSE). Bundled fonts use the SIL Open Font License 1.1; dependencies have their own licenses. See [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

*Rust is a trademark of Facepunch Studios. Scrapwarden is an independent project and is not affiliated with or endorsed by Facepunch, Valve, uMod, Carbon or Tebex.*
