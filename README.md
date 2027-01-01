<h1 align="center">📧&nbsp; Gmail Triage</h1>

<p align="center">
  <strong>Stop drowning in email. Triage your inbox one message at a time.<br>
  Powered by Gmail API &amp; Anthropic Claude.</strong>
</p>

<p align="center">
  <a href="#quick-start"><img src="https://img.shields.io/badge/Quick_Start-4_Steps-blue?style=for-the-badge" alt="Quick Start"></a>
  <a href="#features"><img src="https://img.shields.io/badge/Actions-10_Types-green?style=for-the-badge" alt="Actions"></a>
  <a href="#deployment-optional"><img src="https://img.shields.io/badge/Deploy-Docker-2496ED?style=for-the-badge&logo=docker&logoColor=white" alt="Docker"></a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/node-%E2%89%A522-brightgreen?logo=node.js&logoColor=white" alt="Node.js">
  <img src="https://img.shields.io/badge/express-4.x-lightgrey?logo=express&logoColor=white" alt="Express">
  <img src="https://img.shields.io/badge/Gmail_API-OAuth2-red?logo=gmail&logoColor=white" alt="Gmail API">
  <img src="https://img.shields.io/badge/Claude_API-Anthropic-blueviolet" alt="Anthropic">
  <img src="https://img.shields.io/badge/storage-JSON_files-orange" alt="Storage">
  <img src="https://img.shields.io/badge/license-MIT-yellow" alt="License">
</p>

---

## Features

### Inbox Triage

- **Triage queue** — Fetches up to 25 unread emails and presents them one at a time with sender, subject, and action buttons: VIP, VIP & Clean, OK, OK & Clean, Junk, Unsubscribe, Archive, Delete, and Review. As emails are actioned, new ones load automatically to keep the queue topped up. The first email in the queue auto-previews on load. After clicking any action, the next email is previewed immediately — no waiting for the server.

- **Thread-aware archive** — Archiving an email archives the entire Gmail conversation thread, not just the single message. Any other cards from the same thread currently visible in the triage queue are simultaneously greyed out and dismissed, keeping the UI in sync without a page reload.

- **Tier labels** — Senders are marked `..VIP` or `..OK` (the `..` prefix sorts these labels to the top of Gmail's sidebar). On each triage load, all inbox emails from known VIP/OK senders are auto-labeled. Unread VIP/OK emails still appear in the triage queue; already-read ones are skipped. Label changes propagate in real time to all cards in the current triage session via an activity log. Triage cards show colored left borders and light background tints: amber for VIP, teal for OK. Custom rule labels appear as indigo badges with a matching indigo border and background.

- **Blocklist** — Block by email address + display name, or entire domain (`@example.com`). On triage load, all matching inbox emails are labeled `.DelPend` and removed. Blocked senders are also filtered out of the triage queue before it renders.

- **Hide VIP/OK senders filter** — A toggle on the triage screen that hides emails whose sender is already on the VIP or OK list, so you only triage senders not yet on a list. It applies to both the initial queue and the follow-ups loaded as you action emails. The toggle is per-visit (defaults off, carried in the URL as `?hideListed=1`, and resets each time you open the triage screen).

- **OK & Clean / VIP & Clean** — Adds the sender to the OK (or VIP) list so future mail from this sender is auto-labeled, AND uniformly archives every CURRENT inbox message from that sender — including the clicked one — by adding `.DelPend` and removing `INBOX` + `UNREAD` labels. The list entry governs future mail; current inbox state is wiped uniformly. Excludes `..VIP`-labeled messages from cleanup as a safety against demoting an existing VIP sender.

- **Bulk safety guard** — Any action that would label or archive more than 100 emails (VIP, OK, VIP & Clean, OK & Clean, Junk, list Reapply) triggers a confirmation dialog showing the exact count before proceeding. Cancel cleanly reverts the card to its pre-click state. The guard applies to UI-triggered actions only; scheduler auto-scans run without prompts. The guard is a per-mailbox setting, `bulkGuardEnabled` (default on). Turn it off for a mailbox where you want large senders to queue with no dialog: `POST /api/settings/bulk-guard-enabled {"enabled": false}` (send it to the running container, then read it back from `GET /api/settings`). With it off, the per-card triage actions run no pre-flight count; the Reapply guard on the Lists page is unaffected and still confirms above the threshold.

- **Background action queue** — Clicking an action returns at once: the server queues the Gmail work and a background worker (two jobs at a time) runs it. The cards the action covers leave the deck immediately (for example Junk removes the sender's other cards too), and a counter shows the work still to do, such as `3 actions · 412 emails left`, with `(1 counting)` while a sender-wide job's size is not yet known. It disappears when the queue is empty. A job that fails shows as `1 failed` with **Retry** and **Dismiss**; Retry re-runs the whole job (safe to repeat), Dismiss drops it. If Gmail authorization lapses the queue pauses, a Reconnect Gmail banner appears above the deck, and it resumes on the next action or after 5 minutes. **Undo** applies to the job: a job that has not started is cancelled, a running one is undone as soon as it finishes, and a finished one is reversed as before (list membership and single-message moves; the bulk `.DelPend` from Clean and Junk stays). Unsubscribe, Review, Delete All and Archive All cannot be undone. The queue is saved to `config/queue/actions.json`, so queued work survives a restart, deploy or crash and resumes where it stopped. Status: `GET /api/queue`.

- **Delete All / Archive All confirmation** — These act on every message from the sender, under any display name. With the bulk guard on, Archive All always asks first and Delete All asks only above 75 emails (a handful goes straight to Trash, recoverable for 30 days). With the guard off, both always ask, and the dialog gives no count since none is run. When asked, the dialog names the sender and, with the guard on, gives the count. For Delete All it states that the mail goes to Gmail Trash and can be recovered for 30 days; for Archive All, that mail stays in All Mail and unread stays unread. Both sit apart from the per-email actions, under "All from this sender".

- **Keyboard shortcuts (desktop)** — Each key acts on the selected email. Clicking a sender in the queue selects it, and the keys then act on it straight away.

  | Key | Action |
  |---|---|
  | `j` / `k` | Next / previous email (selects only) |
  | `e` | Archive |
  | `#` | Delete |
  | `!` | Junk |
  | `v` | VIP |
  | `o` | OK |
  | `r` | Review |
  | `u` | Undo the last action |
  | `?` | Show all shortcuts |
  | Arrow keys | Hide VIP/OK on: → OK & Clean, ← Junk, ↑ VIP, ↓ Delete. Off: → Archive, ← Junk, ↑ OK, ↓ Review |

  Each action button shows its key. Delete All, Archive All, the Clean actions and Unsubscribe deliberately have no key; use the buttons. On iPhone, the result of the last action and its **Undo** appear just above the action buttons, within thumb reach. Every action is a visible button there — no overflow menu — and the four swipe actions are also tappable entries in the card's swipe legend. With Hide VIP/OK on (unlisted senders), the card swipes → OK & Clean, ← Unsub, ↑ VIP, ↓ Delete All, and one button row holds OK, VIP & Clean and Archive All; Junk, Delete, Archive and Review are not offered there. With it off, one row holds this message's actions and a second row the actions on all of the sender's mail.

- **Auto-unsubscribe** — Reads `List-Unsubscribe` / `List-Unsubscribe-Post` headers and attempts removal in order: RFC 8058 one-click POST, HTTP GET, unsubscribe email via Gmail API, open URL in browser tab. Falls back to a pre-filled Gmail compose window if no header is present.

---

### Labeled Email Browse Pages

- **Per-label browse pages** — Dedicated pages for VIP (`/labeled/vip`), OK (`/labeled/ok`), and Del. Pending (`/labeled/delpend`) emails. Each renders as triage-style cards with a color-coded left border (gold for VIP, green for OK, red for Del. Pending) and an inline preview panel.

- **Auto-preview** — The first email card auto-previews on page load. Clicking any card opens its full content in the preview panel without leaving the page.

---

### Automated Cleaning

- **Auto-clean scheduler** — Runs blocklist + VIP/OK scans on a configurable timer (start time + interval, down to 30-minute increments) while the app is running. Every scheduled run is written to `scan-log.json` with sender, label applied, count, subjects, and the email received timestamp for accurate sorting.

- **Daily email summary** — Sends a digest of auto-clean activity to your configured address on a configurable schedule (time of day + interval in hours, days, or weeks). Groups results by scan run (most recent first), shows each sender moved, label applied, and sample subjects. Also triggerable on demand from Settings.

- **Debug send mode** — A checkbox in Settings sends a test summary after every auto-clean scan. Auto-disables after 12 hours. The enabled timestamp is shown and updated live in the browser without polling; a client-side `setTimeout` unchecks the box at the exact expiry moment.

- **Manual scan** — "Run Auto-Clean Now" button in Settings triggers an immediate scan and writes results to the scan log.

---

### Events of Interest

- **Claude web search** — Provide a list of interests (e.g., "wine festivals", "trap shooting") and locations (e.g., "Las Vegas, NV", "Temecula, CA"). Claude uses its web search capability to find upcoming real-world events over a 90-day lookahead window, with venue, date, rating, price estimate, and a direct link. Interest matching is semantic ("wine dinners" includes wine tastings, pairings, festivals); location matching is regional (Las Vegas includes Henderson; Temecula includes Murrieta and the wine-country corridor).

- **Inbox event scan with full-body extraction** — Claude scans the most recent 100 inbox emails (last 3 days, excluding `.DelPend` and self-sent "Gmail Triage" subjects) using the email's full text body, picking whichever of text/plain or HTML-stripped is longer. Multi-event newsletters (e.g., a weekly events digest with 16 events listed) produce 16 separate entries, not one summary entry. Bodies are batched into Claude calls with a token-budget packer (180k input budget, max 20 emails per batch for attention quality).

- **Image vision date enrichment** — Marketing emails frequently embed event dates inside flyer images. When the text pass returns an event with `date: null`, the source email's images are sent to Claude's vision API with a strict prompt asking for the date visible in the image. Returned dates are window-validated (must fall in `[today, today+90d]`) before being accepted.

- **Canonical-link extraction** — Email-source events default to a Gmail message URL (`#all/<id>`) that only works for the recipient's account. After extraction, each event's source email is parsed for anchors and the canonical public event URL (registration, ticket, or "view in browser" page) is identified — using title-word ranking when the URL slug clearly matches, falling back to Claude when ambiguous. Recipients of the events email can click links that work for them.

- **24-hour web-search gate** — `searchEventsOfInterest` is the most expensive Claude call. The web search is gated to at most once per 24 hours of rolling time; manual "Search Now" within that window runs the cheap inbox-scan only. **Reset & Rebuild** clears the gate and forces a fresh search.

- **Auto-prune of invalid links** — Before each events-email send, every persisted email-source event is checked: if the source Gmail message returns 404, is labeled `TRASH`, or has a self-referential "Gmail Triage" subject, the event is marked ignored automatically.

- **Events page** (`/events`) — Displays all upcoming events sorted by date with TBD events at the bottom of each location group. Location groups are ordered to match your configured `settings.locations`, so the page doesn't reflow when you ignore a single event. **Send Email** re-delivers the current set; **Search Now** runs a fresh search (respects the 24h gate); **Reset & Rebuild** wipes `found-events.json` + the inbox-scan dedup set + the web-search gate, then runs a complete fresh search. Ignoring an event greys the card in-place without a page reload.

- **Configurable interests and schedule** — Add, edit, or remove interest topics from the Settings page. Set a search interval (daily, weekly, etc.) and recipient email(s). Comma, semicolon, or space-separated recipients are all accepted.

---

### Custom Label Rules

- **Rules engine** — Create rules that automatically apply a Gmail label when a sender's name or email matches a pattern. Rules are evaluated on every triage load and auto-clean scan.

- **Enable/disable toggle** — Each rule can be toggled on or off individually without deleting it.

- **Inline edit** — Edit a rule's pattern or label directly on the Rules page without navigating away.

---

### Label Lists

- **Unified Lists page** (`/lists`) — All three sender lists (Blocked, VIP, OK) in one page with filter chips and live search by name or email.

- **Sortable table view** — Click any column header (Name, Email, Date Added, Label) to sort; click again to reverse. Drag column headers to reorder them. Layout (column order, sort column/direction, active filter, search query) is persisted in `localStorage` and restored on every page load.

- **Compact view** — A denser single-line layout: badge, Name, email, date, remove button. Filter chips and search work identically in both modes. Switch between Table and Compact in Settings under Display.

- **Blocklist backup & restore** — "Create Backup" on the Lists page saves a numbered snapshot to `blocklist.backups.json`. Resetting the blocklist auto-saves a pre-reset backup to `blocklist.backup.json`. A backup is also saved automatically at the start of every scheduled scan. Both are managed in Settings with options to replace or merge into the current list.

- **Danger zone reset** — Resetting the blocklist requires typing `RESET` in a confirmation modal. A backup is always saved before the wipe.

- **Removals confirm first** — Each list entry has a small × to remove it. The × asks first, naming the entry, the list and the address ("Remove Dana CEO from VIP?"), and says that mail already labeled keeps its label. Deleting a rule asks the same way, naming the rule.

---

### Claude AI and Calendar

- **Claude AI analysis** — Sends the full email body to Claude for: a plain-English summary, suggested action with reasoning, detection of local real-world events (filtered by your configured locations), extracted calendar events (title/date/time/location/description), and a suggested draft reply.

- **Google Calendar integration** — When Claude detects events in an email, extracted details appear in the Review queue. One click creates the event in your primary Google Calendar using your configured timezone.

- **Review queue** (`/review`) — Emails sent for Claude review are labeled `For_Review` in Gmail and queued here. Actions: Keep (adds to OK list), Archive, Junk (blocks sender), create Calendar events, send a draft reply, or Dismiss.

---

### UI and Settings

- **Persistent sidebar** — A Gmail-style sidebar is present on every page (Home, Triage, Stats, Review, Lists, Events, Rules, Settings, Sender detail). Shows navigation with sender counts and total emails labeled per tier.

- **Stats dashboard** (`/stats`) — Per-action totals as large number cards, a 30-day stacked bar chart, an inbox size trend line, and recently-blocked senders.

- **Settings page** (`/settings`) — Locations of interest for Claude, timezone, auto-clean schedule, daily summary email configuration and schedule, events search interests and schedule, display preferences (Table vs Compact for Lists), and blocklist backup management.

---

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Runtime | Node.js 22+, ES Modules (22 is the floor — `node:sqlite` is a built-in only from 22) |
| Web framework | Express 4.x |
| Email | Gmail API (OAuth2) |
| AI | Anthropic Claude API (`claude-sonnet-4-6`) |
| Calendar | Google Calendar API |
| Container | Docker / Docker Compose (`node:24-alpine`) |
| Storage | JSON files in `config/`, plus SQLite (`node:sqlite`) for Events of Interest |

---

## Quick Start

### Prerequisites

- [Docker](https://docs.docker.com/get-docker/) (Desktop, Engine, or any Docker-compatible runtime)
- A [Google Cloud project](https://console.cloud.google.com/) with Gmail API and Google Calendar API enabled
- An [Anthropic API key](https://console.anthropic.com/)

### Step 1: Clone the repo

```bash
git clone <repo-url>
cd gmail-triage
```

### Step 2: Set up the config folder

```powershell
.\scripts\setup-config.ps1
```

Creates `config/`, prompts for your Anthropic API key, writes `config/.env`, and creates the placeholder files needed by Docker bind mounts. All other JSON data files are created automatically on first run.

**`config/credentials.json`** must be obtained manually from Google Cloud:

1. Go to [Google Cloud Console](https://console.cloud.google.com/)
2. Create a project, enable **Gmail API** and **Google Calendar API**
3. Go to **APIs & Services > Credentials**
4. Create an **OAuth 2.0 Client ID** (Desktop app type)
5. Download and save as `config/credentials.json`

### Step 3: Authorize Gmail access (first time only)

```bash
cd app
npm install
node auth.js
```

Follow the browser prompt and confirm `config/token.json` was saved.

### Step 4: Run with Docker

```bash
docker-compose up        # foreground
docker-compose up -d     # background
```

App at [http://localhost:3000](http://localhost:3000).

To get a shell inside the running container:

```bash
docker exec -it gmail-triage sh
```

---

## Gmail OAuth Scopes

| Scope | Purpose |
|-------|---------|
| `gmail.modify` | Read, label, and move emails |
| `gmail.labels` | Create and manage labels |
| `gmail.send` | Send unsubscribe requests and daily summaries |
| `gmail.settings.basic` | Read filter/settings info |

---

## Project Structure

```
gmail-triage/
├── app/
│   ├── triage.js          # Express routes (all HTTP handlers)
│   ├── auth.js            # One-time OAuth2 setup
│   └── lib/
│       ├── gmail.js       # Gmail API wrapper (scan, label, block, trash)
│       ├── scheduler.js   # Auto-clean scheduler + daily summary email
│       ├── pages.js       # Server-rendered HTML for all pages
│       ├── html.js        # Shell template, CSS, shared components
│       ├── blocklist.js   # Blocklist load/save/backup/restore
│       ├── viplist.js     # VIP and OK list logic
│       ├── stats.js       # Per-action stats tracking
│       ├── settings.js    # Settings load/save/helpers
│       ├── unsub.js       # Auto-unsubscribe logic
│       ├── keepClean.js   # OK & Clean action
│       ├── keptlist.js    # Kept senders list
│       ├── rules.js       # Custom label rules engine
│       ├── activityLog.js # Real-time label propagation log
│       ├── eventSearch.js # Claude web search + full-body inbox scan with token-budget batching, image vision date enrichment, canonical-link extraction, 24h web-search gate
│       ├── foundEvents.js # Found events persistence
│       ├── claude.js      # Anthropic Claude API integration
│       ├── readTriage.js  # Read/unread triage pass (clears UNREAD on tiered mail Claude confidently classifies as safe to mark read)
│       ├── localLlm.js    # EXPERIMENTAL — local Ollama adapter for read-triage classification; not called by any production path (see Caution below)
│       ├── calendar.js    # Google Calendar API integration
│       └── review.js      # Review queue persistence
├── config/                # NOT in git — created by setup script
│   ├── .env                     # ANTHROPIC_API_KEY
│   ├── credentials.json         # Google OAuth2 client credentials
│   ├── token.json               # OAuth2 token (auto-managed)
│   ├── settings.json            # App settings
│   ├── blocklist.json           # Blocked senders
│   ├── viplist.json             # VIP senders
│   ├── oklist.json              # OK senders
│   ├── keptlist.json            # Kept senders
│   ├── rules.json               # Custom label rules
│   ├── stats.json               # Running stats
│   ├── scan-log.json            # Last 48h of auto-clean results
│   ├── activity-log.json        # Real-time label activity log
│   ├── review.json              # Review queue
│   ├── eventsdb/                # Events of Interest — SQLite (see below)
│   │   └── events.db            #   plus events.db-wal / events.db-shm (WAL mode)
│   ├── queue/                   # Triage action queue (directory mount, like eventsdb)
│   │   └── actions.json         #   pending/running/failed jobs, resumed on restart
│   ├── blocklist.backup.json    # Pre-reset auto backup
│   └── blocklist.backups.json   # Named numbered backups
├── scripts/
│   ├── setup-config.ps1         # First-time config setup
│   ├── cleanup-worktrees.ps1
│   └── compare-read-triage-models.mjs  # EXPERIMENTAL — dry-run comparison of Claude vs. local Ollama models on real inbox data; never mutates Gmail
├── Dockerfile
├── compose.yaml
└── deploy.ps1             # Sync to NAS via robocopy (version is bumped in the PR)
```

---

## Configuration Reference

All settings persist to `config/settings.json` and are managed at `/settings`:

| Setting | Default | Description |
|---------|---------|-------------|
| `locations` | `[]` | Cities for Claude event detection. Empty = all locations |
| `timezone` | `America/Los_Angeles` | Used for Calendar events and scheduler display |
| `schedulerEnabled` | `true` | Enable/disable auto-clean timer |
| `schedulerStartHour` | `10` | Hour to start the first scan each day |
| `schedulerStartMinute` | `0` | Minute offset for scan start time |
| `schedulerIntervalHours` | `2` | Hours between scans (supports decimals, e.g. `0.5` for 30 min) |
| `dailySummaryEnabled` | `false` | Enable daily summary email |
| `dailySummaryEmail` | `""` | Recipient address (blank = your Gmail account) |
| `dailySummaryHour` | `6` | Hour to send the summary |
| `dailySummaryMinute` | `0` | Minute offset for summary send time |
| `dailySummaryIntervalUnit` | `"days"` | Summary interval unit: `"hours"`, `"days"`, or `"weeks"` |
| `dailySummaryIntervalValue` | `1` | How many of the above units between sends |
| `listsViewMode` | `"table"` | Lists page layout: `"table"` or `"compact"` |
| `eventInterests` | `[]` | Topics for Claude event search (e.g. "wine festivals") |
| `eventsSearchEnabled` | `false` | Enable scheduled events search |
| `eventsSearchEmail` | `null` | Recipient(s) for events email (comma/semicolon/space separated) |
| `eventsSearchIntervalDays` | `7` | Days between event search runs |
| `bulkGuardEnabled` | `true` | Ask for confirmation before per-card triage actions that touch more than the threshold (the Lists-page Reapply guard is unaffected). Set with `POST /api/settings/bulk-guard-enabled {"enabled": false}`; with it off, Delete All / Archive All always confirm, with no count |

### Request security (environment, `config/.env`)

The app has no login, so it defends itself against requests a hostile web page could make the operator's browser send:

- **Origin check (always on).** Any `POST`/`PUT`/`DELETE` is rejected with `403 {"ok":false,"error":"cross-origin"}` when the browser marks it cross-site (`Sec-Fetch-Site`) or its `Origin` host differs from the `Host` it was sent to. Requests with neither header (curl, the compose healthcheck, scripts) pass.
- **`ALLOWED_HOSTS` (opt-in, recommended).** Comma-separated `host[:port]` list. When set, any request whose `Host` header is not listed gets `421` — this blocks DNS-rebinding attacks. When unset the Host check is skipped and a line is logged at startup. Hosts must match exactly as the browser sends them (port included unless it is 80/443). Include **every** name you reach the app by, plus `localhost:3000` for the compose healthcheck and any external `/health` monitor's host:

  ```
  ALLOWED_HOSTS=localhost:3000,192.168.20.10:3000,vegasnas:3000,100.x.y.z:3000,vegasnas.your-tailnet.ts.net:3000
  ```

  (LAN IP, LAN hostname, Tailscale IP and Tailscale MagicDNS name — substitute your own.) An `Origin` whose host is in this list is also accepted even if it differs from `Host`.
- **Bulk-guard confirmation** only accepts a JSON boolean `confirmed: true`; a form-encoded `confirmed=1` is treated as unconfirmed.
- **`POST /reset`** resets the stats counters (previously `GET`).

---

## Second mailbox (one container per person)

A second person's mailbox runs as its own container (`gmail-triage-robin` in `compose.yaml`, port 3001) from the same code, with its own state under `config-robin/`. Setup runbook:

1. **Why one container per mailbox.** The app keeps all per-mailbox state (lists, settings, stats, events database, OAuth token) in files, so a separate container with a separate state directory gives full isolation without changing the app.
2. **Google Cloud.** The OAuth project must be in the strasz.com organization. Set the OAuth consent screen to Internal: no verification is needed and refresh tokens do not expire weekly. Both instances share `credentials.json`.
3. **Anthropic.** Use Team plan API credits: claude.ai Organization settings > Billing > API credits, and link one Console organization (one link per plan; changing it needs support). Either share one API key across both instances (the current setup: `config-robin/.env` carries the same key as `config/.env`, so spend is pooled and not capped or reported per person), or create a workspace per person with a spend limit and an API key in each.
4. **Seed `config-robin/` on the NAS** (`/volume1/docker/gmail-triage/config-robin`):
   a. `credentials.json`, copied from `config/`.
   b. `[]` in `activity-log.json`, `blocklist.json`, `blocklist.backups.json`, `keptlist.json`, `viplist.json`, `oklist.json`, `review.json`, `scan-log.json` and `rules.json`.
   c. `null` in `blocklist.backup.json` (a `{}` seed makes Settings show a phantom empty backup) and `{}` in `settings.json`.
   d. `stats.json` containing `{"kept":0,"cleaned":0,"junked":0,"unsubbed":0,"vip":0,"ok":0,"daily":[]}`.
   e. Empty `eventsdb/` and `queue/` directories (compose mounts `./config-robin/queue` for the triage action queue; `config/queue` likewise for the first instance).
   f. `.env` with `ANTHROPIC_API_KEY=<the shared key from config/.env, or Robin's workspace key>`, `OWNER_NAME=Robin`, and optionally `ALLOWED_HOSTS=localhost:3000,192.168.20.10:3001,vegasnas:3001,<tailscale-ip>:3001,<magicdns>:3001` (the container-internal healthcheck is still `localhost:3000`). List every name Robin's browser will use, including the full MagicDNS name (`*.ts.net`) if Robin browses by it, since an unlisted host gets HTTP 421. The React UI is served unless `WEB_APP_ENABLED=0`. Copy any other keys from `config/.env` that are not mailbox-specific.
5. **Add `OWNER_NAME=Frank` to `config/.env`** (back it up first).
6. **Mint the token.** Locally create `config-robin/` with `credentials.json`, run `cd app && node auth.js ../config-robin`, sign in as Robin in the browser that opens. `auth.js` prints the account the token is for; confirm it is Robin's address before copying `config-robin/token.json` to the NAS. If it shows any other address, delete `config-robin/token.json` and re-run, choosing Robin's account (use a private/incognito window or sign out first).
7. **Deploy.** Run `.\deploy.ps1`. It starts Robin's service only once `config-robin/token.json` exists on the NAS, and probes `:3001/health`. Open `http://vegasnas:3001/app/` and confirm the label shows Robin's address.
8. **Monitoring.** Add `:3001/health` to the external uptime poll.

---

## Deployment (optional)

`deploy.ps1` syncs the app to a mapped network drive via robocopy. Edit the destination path in the script to match your setup. Config files are not overwritten by the sync. It then rebuilds the image and recreates the containers, which is when new code loads.

The version is bumped in the change itself, not by the deploy: run `npm run bump` (patch +1 in `app/lib/pages.js`) in the branch before opening the PR. The deploy commits nothing, refuses to run with uncommitted changes to tracked files (it builds and copies the working tree), and refuses to deploy a version that is already live unless told to.

```powershell
.\deploy.ps1            # deploy (refuses if this version is already live)
.\deploy.ps1 -Redeploy  # re-sync the version that is already live, on purpose
.\deploy.ps1 -WhatIf    # dry run (shows what would change, no files written)
```

## Health Check

`GET /health` returns a JSON liveness + readiness verdict — HTTP **200** when healthy, **503** when degraded — built from cheap, in-process signals (no Gmail API call, so it is safe to poll frequently):

```json
{ "status": "ok", "version": "v1.2.04", "uptimeSec": 84213,
  "checks": { "config": "ok", "token": "ok", "scheduler": "enabled",
              "lastScanAgeMin": 47, "staleness": "ok" } }
```

The checks cover: config readability, Gmail token presence, whether the scheduler is enabled, and how long since the last successful scheduled scan (`staleness` goes `stale` → 503 after roughly two missed scan intervals). The Docker Compose `healthcheck:` probes this endpoint via Node's built-in `fetch`, so `docker ps` reports container health. To catch a fully-down container (which an in-process endpoint can't report), poll `/health` from an external monitor and alert on any non-200 or unreachable response.

---

## Events of Interest Database

Events of Interest are stored in SQLite at `config/eventsdb/events.db`, read and written through `app/lib/foundEvents.js` using Node's built-in `node:sqlite` (which is why the container base is `node:24-alpine` — the module does not exist before Node 22). This replaced `found-events.json`, which was rewritten in full on every upsert and had accumulated 75% dead past-dated rows.

**The database is mounted as a directory, not a single file.** WAL mode writes `events.db-wal` and `events.db-shm` beside the database; under the single-file mount style used for the other config files, those sidecars would be created inside the container's ephemeral layer, leaving any host-side reader on a stale database and losing WAL state on every container recreate.

**Schema** (`events` table) — this is a stable contract for external readers/writers:

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | primary key (UUID) |
| `title` | TEXT | |
| `date` | TEXT | `YYYY-MM-DD`, or NULL for TBD |
| `time` | TEXT | `HH:MM` 24h, or NULL |
| `location` | TEXT | venue + city |
| `url` | TEXT | source URL (Gmail message URL for email-sourced events) |
| `canonicalUrl` | TEXT | public event page, when resolved |
| `description` | TEXT | |
| `interest` | TEXT | which configured interest matched |
| `configuredLocation` | TEXT | which configured location matched |
| `rating` | REAL | |
| `pricePerPerson` | TEXT | |
| `source` | TEXT | `web` or `email` |
| `foundAt` | TEXT | ISO timestamp |
| `ignored` | INTEGER | `1` = **NOT INTERESTED** |
| `calendarEventUrl` | TEXT | non-NULL = **ADDED TO CALENDAR** |

WAL mode is enabled with `busy_timeout = 5000`, so an external application (such as an EventViewer) can read and write concurrently with the app. One writer at a time; a contended write waits rather than failing immediately.

The weekly events email excludes past-dated and `ignored` events, and visibly marks entries carrying a `calendarEventUrl`.

---

## Caution: Experimental Local-Model Read-Triage Adapter

`app/lib/localLlm.js` and `scripts/compare-read-triage-models.mjs` are **not wired into any production path** — nothing in `triage.js` or `scheduler.js` calls them, so their presence in the repo has no effect on the running app. They exist to evaluate replacing Claude Haiku with a self-hosted Ollama model for the read-triage classification pass (`app/lib/readTriage.js`), for cost reasons.

Testing against two local models on real inbox data surfaced multiple unresolved reliability gaps, each confirmed by direct inspection of the raw model response (not assumed):

- One candidate model consistently invented incorrect argument field names for the tool schema's nested properties, regardless of prompt forcing or temperature.
- The other candidate was reliable on straightforward batches but failed differently on harder ones — truncating mid-response before completing its tool call in one case, and returning a JSON-encoded string instead of a native array in another.

Both failure modes are safely contained by `readTriage.js`'s existing fail-safe (a message with no valid decision always stays unread — nothing is ever mis-cleared), but neither model is currently reliable enough to fully replace Claude for this task. Do not enable this adapter in production without first building the hybrid design under discussion (local-model first pass, explicit throw-on-malformed-response, Claude fallback for whatever the local pass couldn't resolve).
