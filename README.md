<div align="center">

<img src="docs/logo.svg" alt="" width="72" height="72">

# Ostler

**The stable hand for your local services. It starts them, keeps them fit and tells you when one goes lame.**

Run, watch and restart your dev servers from one page, on your PC or your phone.

macOS and Linux · one small binary · under 20 MB of memory · no Kubernetes, no cloud account

[![License: MIT](https://img.shields.io/badge/license-MIT-b9461a.svg)](LICENSE)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/overview-dark.png">
  <img src="docs/screenshots/overview-light.png" alt="The Overview page: one service that needs a look, a table of every service with its status, CPU and memory, and what uses the most CPU and memory" width="900">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/log-dark.png">
  <img src="docs/screenshots/log-light.png" alt="The page of one service, with its status, actions and a live log that can be filtered" width="72%">
</picture>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/phone-dark.png">
  <img src="docs/screenshots/phone-light.png" alt="The Overview page on a phone, in one column with a tab bar" width="21%">
</picture>

<sub>The demo services in <a href="examples/demo">examples/demo</a>: the overview, one service with its log, and the same page on a phone.</sub>

</div>

An ostler was the stable hand at an inn, the one who fed the horses, checked their shoes and had them ready
when you came out. Ostler does that for the services you run on your own machine: a small supervisor and
dashboard. It starts your dev servers, rebuilds them when you save, watches their health, and shows
everything in a page you can open from a second screen or from your phone.

It does what [Tilt](https://tilt.dev) does for local processes, without Kubernetes and without a separate
dashboard to babysit. You add and edit your services in the page, or in one JSON file.

## What it does

- **Supervises processes.** Starts each service in its own process group, so stopping it also stops the
  servers a script started. A crash restarts with a growing delay. A service that quits on its own, even
  with exit code 0, counts as a crash.
- **Rebuild on save.** Watches the folders you list, runs your build command, and swaps in the new
  version only if the build succeeds. A failed build keeps the old version running and shows the error.
- **Readiness.** Marks a service as running once its URL answers, and shows "Not responding" when it stops.
- **Health checks.** Runs a command every N seconds and shows whether it passes. Optionally sends a
  heartbeat to another monitor (Uptime Kuma, healthchecks.io) when it does.
- **Buttons.** Restart a remote service, turn something on or off, run a script. Anything risky asks first.
- **Logs.** Per-service and combined logs with build and runtime sources, error and warning levels
  (guessed from the text), and a text or `/regex/` filter with highlighting.
- **Manage services in the page.** Add, edit and delete services from the browser, with a form for each
  kind. Saving writes `ostler.json` and restarts only that service. See
  [Manage services in the page](#manage-services-in-the-page).
- **Overview.** One page that says what needs a look, lists every service in a sortable table, and shows
  which apps and services use the most CPU and memory. Tick several services to start, restart or stop them together.
- **Usage.** CPU and memory per service, over the last hour or day. A service that runs in Docker isn't
  measured, because its work happens outside the processes Ostler starts.
- **Activity.** What you did and what Ostler did by itself (builds, crashes, failed checks), with the result.
  The same failure in a row is one entry with a count.
- **History that survives a restart.** Logs, activity and a day of usage are saved on your machine.
- **A password.** You choose it in the page, and each device stays signed in. Until you set one, other devices
  can't open the page. See [Security](#security).
- **Responsive page.** A sidebar with your services by group, kind or status on a PC; a single column with a
  tab bar on a phone.
  Every service has a status mark with its own shape (circle, triangle, square, ring), so the state reads
  without color.
  Light and dark follow the system. Star services to pin them.

## Quick start

On macOS or Linux, download it and start it:

```bash
curl -fsSL "https://github.com/nineria/ostler/releases/latest/download/ostler-$(uname -s)-$(uname -m).tar.gz" | tar xz
cd ostler && ./ostler
```

Open <http://127.0.0.1:8090> and press **New service**. Your services are saved in
`~/.config/ostler/ostler.json`.

If you download it in a browser instead, macOS blocks it, because it isn't signed by Apple. Use the command
above. To update, run the first line again where you ran it before, then restart Ostler; your services and password stay.
[Each release](https://github.com/nineria/ostler/releases) also has a `checksums.txt`.

### Build it yourself

You need Go 1.24 or newer, Node 20 or newer, and [pnpm](https://pnpm.io).

```bash
git clone https://github.com/nineria/ostler.git && cd ostler
make                                  # builds the page, then the binary
cp ostler.example.json ostler.json    # then edit it for your services
./ostler
```

### Try the demo first

The demo runs three pretend services (an API, a web server and a job worker that logs a warning and an
error) and two checks. From a clone of this repository:

```bash
OSTLER_CONFIG=examples/demo/ostler.json ./ostler
```

## Manage services in the page

Open the page and press **New service**. Pick a kind (process, check or task), fill in the form
and save. Select a service and use **Edit** or **Delete** to change it.

- Saving writes `ostler.json` (atomically) and restarts only that service. Its log history is kept, and a
  disabled service stays disabled. Delete stops the process and removes it from the file.
- The id of a service can't change once it is created.
- If you edited `ostler.json` by hand while Ostler was running, the page refuses to overwrite it. Restart
  Ostler to load your edits, then try again.
- The file is rewritten as plain JSON. Fields left empty are left out.

Editing lets a request set a command, so it is **on only when Ostler listens on this machine alone**
(`OSTLER_BIND` has only loopback addresses). Set `OSTLER_EDIT=1` to allow it on other addresses, or
`OSTLER_EDIT=0` to turn it off. See [Security](#security).

## Configuration

You can still write `ostler.json` by hand; the page and the file edit the same thing.

Ostler uses the first `ostler.json` it finds next to the binary, in the folder you start it from, or in
`~/.config/ostler`, where it creates an empty one if there is none. `OSTLER_CONFIG` names another file. Commands run through `sh -c`, in `root`
joined with the service's `dir`.

```json
{ "root": "~/code", "services": [ { "id": "api", "name": "API server", "kind": "process", ... } ] }
```

| Field | Kinds | Meaning |
| --- | --- | --- |
| `id` | all | Unique, no spaces. |
| `name`, `desc` | all | Shown in the page. |
| `group` | all | Services with the same group are listed together, in the order groups first appear. |
| `kind` | all | `process` (long running), `check` (repeated command) or `task` (on demand). |
| `dir` | all | Working directory, relative to `root`. |
| `build` | process | Run before `run` and after each change. If it fails, the old version keeps running. |
| `run` | process | The command that runs the service. Keep it in the foreground (`exec` it from a script). |
| `watch` | process | Folders or files, relative to `root`. A change rebuilds and restarts. `node_modules`, `.git`, `dist`, `target`, `.next`, `.run`, `logs`, `data` and `tmp` are skipped. |
| `port` | process | Optional. The port the service listens on. If another process is using it, Ostler shows "Port in use" with that process, waits, and offers **Free port and start** instead of retrying in a loop. |
| `ready` | process | A URL. The service counts as running once it answers with a status below 400. |
| `check` | check, task | A command. Exit 0 means healthy. For a `task`, the first line of its output is shown. |
| `interval` | check | Seconds between checks. |
| `failInterval` | check | Seconds to wait before the retry after a check fails, when longer than `interval`. For a machine that is switched off now and then. |
| `slowInterval` | check | Seconds between checks once the retry failed too (`21600` is 6 hours). A passing check goes back to `interval`. |
| `heartbeat` | check | `{ "url": "...", "method": "POST", "tokenEnv": "NAME" }`. Sent after each passing check. `${NAME}` in the URL is filled from your env files. `tokenEnv` sends that variable as a bearer token. |
| `buttons` | check, task | `[{ "id", "label", "cmd", "confirm" }]`. A `confirm` text makes the page ask first. |
| `links` | all | `[{ "label", "path" }]`. A path like `:8080` is listed on every address Ostler is reachable at; a full URL or `/path` is used as written. |

See [`ostler.example.json`](ostler.example.json) for a complete example.

### Environment variables

| Variable | Default | Meaning |
| --- | --- | --- |
| `OSTLER_CONFIG` | `ostler.json` beside the binary | Config file. |
| `OSTLER_PORT` | `8090` | Port of the page. |
| `OSTLER_BIND` | `127.0.0.1` | Comma-separated addresses to listen on. |
| `OSTLER_AUTOSTART` | on | `0` starts Ostler without starting the services. |
| `OSTLER_ENV_FILES` | `~/.config/ostler/env` | Comma-separated files of `KEY=value` lines. They are passed to every command, so tokens stay out of the config. |
| `OSTLER_PROXIES` | none | `PORT=URL,...` also serves other local pages on Ostler's addresses, for example `8082=http://127.0.0.1:8081`. |
| `OSTLER_UI` | built in | Serve the page from a folder, so you can rebuild it without restarting Ostler. |
| `OSTLER_EDIT` | on for loopback only | `1` allows editing services from the page on any bind address, `0` turns it off. |
| `OSTLER_AUTH` | on | `0` turns the login off, for a page behind a proxy that has its own. |
| `OSTLER_HOSTS` | none | Extra host names the page may be opened with while editing is on, for example a VPN name. The bind addresses and `localhost` are always allowed. |
| `OSTLER_HISTORY` | `~/.config/ostler/history` | Folder for saved logs, activity and usage. `0` keeps them in memory only. |
| `OSTLER_STATE` | `~/.config/ostler/state.json` | Remembers which services you disabled. |

## Use it from your phone

Listen on your VPN address as well as localhost (Tailscale, NetBird, WireGuard and similar):

```bash
OSTLER_BIND=127.0.0.1,100.64.0.12 ./ostler
```

First open <http://localhost:8090> on the computer that runs Ostler and choose a password. Until you do, the
page stays closed.

Then open `http://100.64.0.12:8090` on a device on the same VPN and sign in. If the VPN name resolves to both IPv4 and
IPv6, add the IPv6 address to `OSTLER_BIND` too.

## Security

**One password protects everything.** Whoever has it can restart, stop or disable your services and, with
editing on, run any command as you. There are no separate users. So:

- Choose it at `http://localhost:8090` on the computer that runs Ostler; no other device can set the first
  one. Change it later under **Account**, which signs your other devices out. It is stored as a salted hash in
  `~/.config/ostler/password.json`.
- On a server without a browser, or if you forgot the password, run `./ostler password` there. A running
  Ostler uses the new one at once.
- Once a password is set, every address asks for it, `localhost` included. Without one, Ostler is open
  to this machine if it listens on this machine alone, and refuses every request if others can reach it. A proxy on
  the same machine makes a loopback-only Ostler reachable too. Ostler notices most proxies by the headers they
  add, but nginx adds none by default, so set a password before you put one in front.
- A device stays signed in for 30 days after its last use. Signing out clears that browser only; if a
  session may have been stolen, set the password again.
- After 5 wrong passwords an address has to wait, from 30 seconds up to 15 minutes. Behind a proxy everyone
  shares the proxy's address, so they share the wait; devices that are signed in aren't affected.
- Scripts can send the password instead: `Authorization: Bearer <password>`.
- It listens on `127.0.0.1` only unless you say otherwise. Add only addresses you trust, such as a VPN
  interface. Never put it on the open internet.
- The login doesn't cover `OSTLER_PROXIES`: those pages need a login of their own.
- Commands come from `ostler.json`. A request can add or change one only through the editing routes, which
  are off unless Ostler listens on this machine alone (or you set `OSTLER_EDIT=1`). With editing on,
  anyone with the password can run any command as you. `OSTLER_EDIT=0` turns editing off.
- Actions need an `X-Ostler: 1` header, which a web page open in your browser cannot send to another
  origin. To stop DNS rebinding, every route (actions, logs and editing) also checks the `Host` header
  against the bind addresses and `OSTLER_HOSTS` and refuses a foreign `Origin`. That check is always on
  for the editing routes; for the other routes it is on when Ostler listens on this machine alone, or when
  `OSTLER_HOSTS` is set. The login is asked for either way.
- Give every `process` a `port` or a `ready` URL. The services run in their own process groups, so if Ostler
  is killed hard they keep running; a service with a `port` is then shown as blocked, but one without it
  would be started a second time.
- There is no TLS, so over plain `http` the password can be read on the way. Use a VPN, or put Ostler behind a
  reverse proxy that adds TLS.

Treat `ostler.json` like a shell script, because it is one, and the page can now edit it.

Found a security problem? [SECURITY.md](SECURITY.md) says how to report it privately.

## Start it automatically

### macOS

A launch agent works. Put the binary and config somewhere stable and create
`~/Library/LaunchAgents/dev.ostler.plist`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>dev.ostler</string>
  <key>ProgramArguments</key><array><string>/path/to/ostler</string></array>
  <key>EnvironmentVariables</key><dict><key>OSTLER_BIND</key><string>127.0.0.1</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
</dict></plist>
```

Load it with `launchctl load ~/Library/LaunchAgents/dev.ostler.plist`. Ostler adds the usual tool folders
(Homebrew, Cargo, Go) to the `PATH` it gives your commands, because launchd starts with a short one.

### Linux

With systemd, which most distributions use, a user service works. This one expects the download in your home
folder; if yours is elsewhere, change the path. Create `~/.config/systemd/user/ostler.service`:

```ini
[Unit]
Description=Ostler

[Service]
ExecStart=%h/ostler/ostler
Environment=OSTLER_BIND=127.0.0.1
Restart=always
RestartSec=5
# Ostler stops its own services, so only Ostler gets the signal.
KillMode=mixed

[Install]
WantedBy=default.target
```

If Ostler is already running, stop it first. Then turn the service on:

```bash
systemctl --user daemon-reload
systemctl --user enable --now ostler
sudo loginctl enable-linger "$USER"   # start at boot and keep running after you log out
```

`systemctl --user restart ostler` restarts it, for example after an update, and
`journalctl --user -u ostler` shows what Ostler itself says. Commands get systemd's short `PATH` plus the
same tool folders as above. For tools installed elsewhere, such as Node from nvm, add their folder under
`[Service]`: `Environment=PATH=%h/.nvm/versions/node/v24.0.0/bin:/usr/local/bin:/usr/bin:/bin`.

## How it works

- Only one Ostler can run at a time (a lock file in the config folder). A second one exits at once instead
  of starting every service twice and fighting over their ports.
- Each service runs in its own process group; stopping signals the group, then kills it after 8 seconds.
- File watching polls the watched folders every 2 seconds instead of using one file descriptor per file,
  so large `node_modules` trees can't exhaust the limit. Changes are debounced until the files settle.
- Each service keeps its last 2000 log lines, and Ostler its last 500 activity entries and a day of usage.
  They are saved in `~/.config/ostler/history`, readable by you only, so they outlive a restart. Logs and
  activity are saved every 2 seconds and usage every 5 minutes, which is the most a hard crash can lose.
  Logs can hold secrets that a service prints; `OSTLER_HISTORY=0` keeps everything in memory instead.
- Usage comes from `ps` every 5 seconds. It adds up a service's process, its group and everything they
  started. Memory is resident memory, so what macOS has compressed isn't counted. On Linux `ps` reports
  CPU averaged over each process's life, so the CPU numbers there react slowly. The list of what uses the
  most reads program names only, never their arguments, which can hold secrets. Memory that an app's
  processes share is counted once for each of them.
- The page polls `/api/services` every 3 seconds while it is visible, and streams logs with server-sent
  events.

## Development

```bash
make check                           # go vet, go test -race, type check and lint the page
OSTLER_UI=web/dist ./ostler          # serve the page from disk, then rebuild it with:
cd web && pnpm run build
```

[CONTRIBUTING.md](CONTRIBUTING.md) explains how to report a bug or send a change. Pull requests go to `develop`.
`develop` reaches `main` by a pull request merged by hand.

To publish a release, push a tag such as `v0.1.0`. GitHub builds the downloads, tests one and publishes them.

The page is React with Tailwind, TanStack Query and [ui-sdk](https://ui-sdk.dev), built with Vite+.

## What it is not

It has no resource dependencies or start order, no snapshots, no Kubernetes or container support, no
user accounts, and no notifications of its own. Use a monitor such as Uptime Kuma (a push monitor), fed by the
heartbeat, for alerts.

## License

[MIT](LICENSE)
