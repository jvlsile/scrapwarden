# Changelog

## Unreleased

- Minigames → Gun Game (bridge 1.21.0): turn a server into a Gun Game to practise aim. Everyone starts with the first weapon on the list, each kill gives the next and whoever kills with the last one wins the round. Arena around a chosen monument or a spot set with `/gungame here`, instant respawn with clothes, bandages, weapon and ammo, on-screen level and leader, knife kills demote, no building, dropping or corpses, winner reward and a wins ranking. Weapons, order, clothes and reward are edited in the panel with the item picker (new ordered list mode).
- Kits: `/kit` now opens an in-game window with every kit, the pictures and amounts of its items, cooldown, uses left and a Claim button (with pages if there are many). `/kit name` still works. Bridge 1.20.0.
- Bosses and zombies: fixed the water check used to pick spawn spots (it rejected dry land and accepted the sea), which made bosses spawn together underwater by the harbour, "No spot found for the boss" and zombies not appearing. Now uses Rust's own water test (sea, rivers and lakes). The admin menu marker teleport no longer uses that water height either. Bridge 1.19.1.
- Servers: keep several servers in the panel and choose which one to use (one running at a time). Each has its own Rust folder, panel settings (rates, PvE, bosses, quests, skills, friends, tasks, public page) and data (players, stats, chat, alerts, staff, VIP, tickets, wipes); panel users, ban list and activity log are shared. Add one from scratch, copying the current settings or from an existing folder; switch with one click (the panel saves the current one and restarts); rename; delete with or without its folder.
- Antihack alerts for staff members are now low priority with a note (staff fly, teleport and test things, which Rust's antihack often flags) instead of medium/high alerts.
- Bosses: several at once (5 by default, up to 10), each at a different monument and with its own difficulty: Easy (green), Normal (yellow), Hard (orange) and Extreme (purple). Each shows a circle of its colour on the in-game map (G). Harder bosses have more health, damage and guards and drop better crates (military for Easy, hackable for Extreme). Choose how many and which difficulties in the panel; the events panel lists every live boss. Bridge 1.19.0.
- Bosses and zombies: the spawn spot now checks every NPC navmesh in the game and, if none is found, places them on the ground next to the monument or player (fixes "No spot found for the boss" and zombies not appearing on some maps). Bridge 1.18.2.
- Zombies: new "Also during the day" and "Also near bases" options, a "Spawn zombies now (5 min)" button for testing, and the events panel now says why there are no zombies (daytime, everyone at base or in a safe zone, no walkable ground, nobody online). Bridge 1.18.1.
- In-game admin menu (`/admin`, bridge 1.18.0) for staff admins and Rust admins: fly (noclip), invisible (hidden from other players, ignored by NPCs, turrets and the Bradley), god mode, teleport to map marker, heal and day/night.
- In-game staff: new "Also Rust admin" option. Staff admins become Rust owners and moderators become Rust moderators (ownerid / moderatorid, saved with server.writecfg), so the F1 item menu, inventory.give and noclip work for them. It can be turned on or off per member and is removed when they leave the staff.
- PvE → Recommended pack → Backpacks: set the backpack size for everyone and for VIP groups, the on-screen button, gather mode, keep on death and no food spoiling from the panel; it grants and revokes the Backpacks permissions itself whenever the server connects.
- Item picker with pictures for kits, quest rewards, the quest shop, boss loot and stack sizes: each item shows its icon, name and amount (and price in the shop), and "Add items" opens a searchable menu of every game item by category. The list comes from the installed server's own item files (or from the bridge on remote servers, bridge 1.17.1), and the text view is still there. Also fixes item lines with an "x" in the name (box.wooden) being split.
- Quests: the generator now has 20 mission types per category (gather, craft, kill, loot, deliver; visits depend on the map's monuments). Kill and loot quests can target specific enemies (heavy scientists, tunnel dwellers, bears, wolves, sharks…) and crates (military, elite, food, medical, supply drops, heli and Bradley crates…). Boss and zombie quests only appear when those events are on; the hardest targets only appear in weekly quests (bridge 1.17.0).
- Bridge 1.16.1: permissions renamed to `scrapwardenbridge.mod`, `.admin` and `.skipqueue` (Oxide requires the plugin name as prefix; removes the "Missing plugin name prefix" warning). Grants made with the old names are moved over automatically.

- **Skills** (new section, ScrapwardenBridge 1.15.0): experience from gathering, crafting, kills, looting and quests; levels with a configurable curve; skill points spent with `/skills` in five trees (gathering, crafting, combat, survival, looting) with tier-2 upgrades; reset for scrap; optional reset on wipe; per-action XP, upgrade values and a level ranking in the panel. Damage upgrades only apply against NPCs, animals and bosses. Each tree and upgrade shows a Rust item icon in game (editable per upgrade in the panel).
- "Create my game" wizard: 3 steps with four templates (Vanilla, x2 with friends, Relaxed PvE, Creative and testing). Sets rates, PvE protection, server features and kits, events, skills, quests, private or public access and a map size that fits this PC, applies low-usage settings on modest PCs and ends with what's missing and a start button. Shown on the dashboard until used.
- Performance → Modest PC and low usage: checks RAM, CPU and disk, estimates the memory your map needs (optionally counting the Rust client on the same PC) and applies low-usage settings in one click: smaller map, fewer slots, server FPS limit, standard tick rate, less frequent saves, high priority.
- Skills phase 2: one ultimate per tree (Smelter, Master crafter, Vampire, Second chance, Jackpot) plus Regeneration, and a custom upgrade editor (own name, description, icon, tree and tier on top of a built-in effect). Points are refunded when an upgrade is removed or loses levels.
- **Quests** (new section, ScrapwardenBridge 1.14.0): Quest House NPCs placed where an admin stands (press E to open the quest window) plus `/quest`; gather, craft, kill (NPCs, zombies, animals, bosses, heli, Bradley), loot (barrels, crates, hackable), explore and deliver quests; automatic daily and weekly quests scaled by difficulty and rates, plus your own quests (once or repeatable); rewards in points, items, kits or a VIP group for N days; a points shop and a points ranking.
- **Plugin scan** (Plugins → Security): reviews every installed plugin for the usual backdoor patterns of leaked plugins (ownerid/moderatorid, hard-coded SteamIDs next to permissions, running programs, loading hidden or base64 code, reading the RCON password, unknown sites) and explains each warning with its line. The panel's own plugin is trusted only if it matches the bundled file.
- **Play with friends** (new section, ScrapwardenBridge 1.13.0): a connection checker (public IP, whether Steam sees the server from the internet, `client.connect` ready to copy, which UDP ports to forward and to which local IP, automatic opening through UPnP, CG-NAT detection) and a **private game** with a guest list (SteamID64, profile link, or people who joined recently): anyone else is turned away on connect; owners and moderators can always join.
- **Security**: RCON now listens only on this computer by default (`rcon.ip 127.0.0.1`), so it is not exposed to the internet. A new option re-enables outside access for tools such as RustAdmin. Applies on the next server restart.
- **Panel level**: a Basic / Medium / Pro switch at the bottom of the menu (also offered in the welcome tour). Basic shows just what you need to play with friends, Medium adds console, plugins, stats, scheduler, Discord and the public page, Pro shows everything. It only hides menu sections; permissions still apply.
- **Security**: security headers (the panel cannot be framed by other sites, nosniff, referrer policy) and the session cookie is marked Secure when the panel is served over HTTPS.
- **PvE section** (new):
  - **PvE protection** enforced by ScrapwardenBridge 1.9.0: players cannot damage each other or other players' bases and items (owner, team and cupboard-authorised players can), turrets and traps do not hurt other players, optional protection of sleepers and of bases against the helicopter, and an in-game warning. NPCs, animals, heli and Bradley work as usual. It replaces Rust's `server.pve`, which is turned off.
  - **PvP zones** on monuments with a radius: PvP only when attacker and victim are both inside.
  - **Abandoned bases**: lists every cupboard with its players and last connection, remove a whole base or protect it, and optional automatic cleanup every 6 hours after N days (protected and "No data" bases are never touched).
  - **Server features built into the panel plugin** (ScrapwardenBridge 1.10.0, no uMod plugins needed): stack sizes (multiplier and per item), auto doors (`/autodoor` per player), furnace ore splitting, kits (`/kit`, wait, uses per wipe, optional group, respawn kits), homes (`/sethome`, `/home`, `/delhome`) and teleport between players (`/tpr`, `/tpa`, `/tpc`) with countdown, combat block and cooldowns. Cleared on wipe.
  - **PvE pack**: installs Backpacks and RemoverTool from uMod in one click.
  - **Boss abilities and adaptive power (ScrapwardenBridge 1.12.0)**: rage, reinforcements at 75/50/25 %, one-time heal, guard shield, grenades at attackers' feet (never damage bases) and bleeding, each configurable. The boss scales its health and damage with the number of players fighting it and their combined armour, up to a cap; it only goes up during a fight. Live power shown in the panel.
  - **PvE events (in testing, ScrapwardenBridge 1.11.0)**: scheduled **boss** at a large monument (or chosen ones) with its own name, health, damage and guards, chat announcement, map marker and an elite or locked crate (default or custom loot) reserved for the top damage dealer's team; start or end it from the panel; Discord notices. **Night zombies** (scarecrows) spawn near players outside their base at dusk and vanish at dawn.
- **Fix:** gather, pickup, quarry and craft rates were not applied if the ScrapwardenBridge plugin loaded after the panel connected by RCON (for example after fixing or updating the plugin). They are now sent again as soon as the plugin is loaded.

## 1.0.0-beta.7

- **Fix:** ScrapwardenBridge did not compile on current Rust builds (`cannot convert from 'Facepunch.StringView' to 'string'`): console arguments are now `StringView`. Bridge 1.8.2 is checked against the real Rust and Oxide assemblies.

## 1.0.0-beta.6

- **Fix:** the ScrapwardenBridge plugin (1.8.0) did not compile on Oxide (`The type or namespace name 'Plugin' could not be found`) because of a missing `using Oxide.Core.Plugins;`. Bridge 1.8.1 fixes it; the panel replaces it automatically when it starts.
- **Live demo** on the website (`/demo/`): the real panel with sample data from a simulated Rust server, so anyone can try it without installing. Nothing is saved.
- The demo includes the **public server page** (Public page → open, or `demo/server.html`) and a connected **Tebex store** with sample purchases.
- Ticket report counts use proper singular and plural ("1 report · 1 player").
- **Update only when there is a new version:** with "Update on restart" on, the panel compares the installed Rust build with the latest one on your branch and skips SteamCMD when it is already up to date (saves 1–3 minutes per restart). If it cannot check, it updates as before.
- **Fast boot (experimental)** in Performance: loads game files in parallel (`global.asyncwarmup`, `warmupconcurrency`, `preloadconcurrency`). Boots made with it are marked ⚡ in the history so you can compare.
- Boot timer: the update (or the update check) now shows as the first phase, and the **slowest plugins** are listed, including Oxide (from its `Calling … took … ms` warnings), not only Carbon.

## 1.0.0-beta.5

- The boot animation still showed the old "Oxidian" name; it now says Scrapwarden.
- **Map finder** (new **Maps** section), using the RustMaps API with your own free key: search procedural maps by size, large monuments wanted or ruled out, monument count, islands and rivers; open any map to see the full image, monuments and biomes; view or generate a specific size and seed; keep favorites; and **Use now** to set size and seed for the next wipe.
- **Next wipes queue:** wipes with "new seed" on use the first queued map instead of a random seed.
- **Paste structures live** (Live map → Structures), with the uMod CopyPaste plugin: keep a library of CopyPaste files (save in game with `/copy name` or upload a `.json`), pick a spot on the live map, set rotation and height, and paste with the server running. Every paste can be undone from the history, and structures can be pasted again automatically after each wipe. The panel installs CopyPaste with one button. Needs ScrapwardenBridge 1.8.0, which the panel updates by itself.
- **Custom maps (.map)** in Maps: upload a RustEdit `.map` (the panel serves it on a public link with a secret token) or add a direct download URL, then **Use this map** to start the server with `+server.levelurl` on its next start. Switch back to procedural with one click.
- **Welcome tour:** the first time someone signs in, a short tour walks through the server bar, every section of the menu (with one line on what each does) and the account area. Skip it any time and take it again from the Wiki.

## 1.0.0-beta.4

- **Update with one button.** Account → Panel updates now has **Update now**. The panel downloads the release zip, checks it against GitHub's sha256, keeps a copy of the current version in `backups/panel/` (last 3), replaces its files and runs `npm install --omit=dev`. Your `data/`, `server/`, `steamcmd/` and `backups/` folders are never touched, and if anything fails the previous version is restored. If the panel started the Rust server, it is saved and stopped before the restart and started again afterwards.
- `start-windows.bat` restarts the panel after an update; with systemd the service does it. Without either, the panel launches a new copy of itself.
- Copies installed with `git clone` keep updating with `git pull`; the button explains this instead.

## 1.0.0-beta.3

- New Rust engine: you can pick the `new-engine` Steam branch in Server settings to try Facepunch's new engine on a test server. The panel warns that Oxide, Carbon and the Scrapwarden plugin don't work there yet, won't install Oxide or Carbon on that branch, and leaves the server vanilla (plugins kept) if you update with one installed.
- New wiki section explaining what's known about the new engine so far and how to try it and switch back.
- Usage count: once a day the panel downloads a tiny `ping.txt` from its version's GitHub release, so the public download counter shows how many panels are active. Nothing about you or your server is sent. Turn it off in Account → Panel updates or with `SCRAPWARDEN_NO_USAGE_PING=1`.
- Releases now include a `scrapwarden-<version>.zip` download (GitHub doesn't count source-code downloads).

## 1.0.0-beta.2

- Fixed "Map not available: unexpected server response" on real servers. Rust sends log lines printed while an RCON command runs with the same id as the reply, and Oxide's slow-call warning (`Calling 'CmdMap' ... took 2268ms`) arrived before the map data. The panel now skips those lines and waits for the real reply.
- `ScrapwardenBridge` 1.7.1 keeps the rendered map in memory and only renders it again when the world changes or you press refresh, so opening the map no longer stalls the server for 2-3 seconds.

## 1.0.0-beta.1

First public beta.

- The project is now called **Scrapwarden** (formerly Oxidian). The companion plugin is now `ScrapwardenBridge` 1.7.0 and its permissions use the `scrapwarden.` prefix; the panel removes the old `OxidianBridge.cs` automatically.
- Fixed a plugin compile error on current Rust builds (`PlayerMetabolism.SendChangesToClient` was removed).
- Installer for SteamCMD, Rust, Oxide and Carbon (Windows and Linux) with progress.
- Import an existing server on the same machine (reads its start script and `server.cfg`) and attach to it if it's already running.
- Remote mode: manage a rented server over RCON, with optional FTP/FTPS/SFTP access to manage plugins and upload the companion plugin automatically.
- Dashboard, live console, chat history and messaging, players, teams and inventories.
- Live map with roads, rails, rivers, power lines, monuments, events and a legend.
- Moderation: notes, warnings with automatic sanctions, timed mutes and temp bans, word filter.
- Watch: cheat alerts, Steam profile checks (including recent game bans), ban evasion and shared IP detection.
- Shared bans: Scrapwarden serves Rust's official Centralized Banning API (works on vanilla), with a secret key per server and optional external lists in alert or block mode.
- VPN, proxy, hosting-IP and country detection (proxycheck.io or ip-api.com) with alert or kick.
- F7 report tickets, in-game staff menu (`/staff`) and VIP with expiry and queue priority.
- Tebex store delivery without the Tebex plugin.
- Rates, PvP/PvE, time, weather and events.
- Scheduled restarts, backups and a wipe planner aware of the Facepunch forced wipe.
- Statistics, startup diagnostics and performance alerts.
- Two-way Discord bot and a public server page.
- Multiple admins with roles, two-factor authentication and an activity log.
- English, Spanish, Portuguese and French, with a built-in wiki.
- Update notifications from GitHub releases (can be turned off).
- Project website (GitHub Pages) in English and Spanish.
- **Report a bug** button that opens a GitHub issue with the technical details pre-filled.
