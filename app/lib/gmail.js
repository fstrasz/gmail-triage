import fs from "node:fs";
import https from "node:https";
import path from "node:path";
import { google } from "googleapis";
import { loadRules } from "./rules.js";

const TOKEN_PATH = path.join(process.cwd(), "token.json");
const CRED_PATH = path.join(process.cwd(), "credentials.json");

// ─── Auth ──────────────────────────────────────────────────────────────────────
// A scan issues thousands of requests at once (one list per listed sender, one get
// per match). Node's default agent opens a TLS connection for each, and the memory
// those bursts take is not returned to the OS, so the process grows with every scan.
// The scan has its own pool so its backlog never queues ahead of a user's request.
export const SCAN_MAX_SOCKETS = 10;
export const INTERACTIVE_MAX_SOCKETS = 50;

export function createGmailApi(auth, maxSockets) {
  return google.gmail({
    version: "v1",
    auth,
    // Node's global agent settings plus the cap.
    agent: new https.Agent({
      keepAlive: true,
      scheduling: "lifo",
      timeout: 5000,
      maxSockets,
    }),
  });
}

let _clients = null;
function loadClients() {
  if (_clients) return _clients;
  const credentials = JSON.parse(fs.readFileSync(CRED_PATH));
  const { client_id, client_secret, redirect_uris } = credentials.installed;
  const oAuth2Client = new google.auth.OAuth2(
    client_id,
    client_secret,
    redirect_uris[0],
  );
  const token = JSON.parse(fs.readFileSync(TOKEN_PATH));
  oAuth2Client.setCredentials(token);
  oAuth2Client.on("tokens", (t) =>
    fs.writeFileSync(TOKEN_PATH, JSON.stringify({ ...token, ...t }, null, 2)),
  );
  _clients = {
    interactive: createGmailApi(oAuth2Client, INTERACTIVE_MAX_SOCKETS),
    scan: createGmailApi(oAuth2Client, SCAN_MAX_SOCKETS),
  };
  return _clients;
}
export async function getGmailClient() {
  return loadClients().interactive;
}
export async function getScanGmailClient() {
  return loadClients().scan;
}

// ─── Helpers ───────────────────────────────────────────────────────────────────
export function extractEmail(from) {
  const m = from.match(/<(.+?)>/);
  return (m ? m[1] : from).toLowerCase().trim();
}
export function extractName(from) {
  const m = from.match(/^(.+?)\s*</);
  return m ? m[1].replace(/"/g, "").trim() : from;
}
// Gmail's `snippet` is HTML-escaped (an apostrophe arrives as &#39;), and React
// renders text literally. One pass, so an escaped "&amp;#39;" stays "&#39;".
const SNIPPET_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};
export function decodeSnippet(s) {
  return (s || "").replace(
    /&(?:#(\d+)|#x([0-9a-f]+)|(amp|lt|gt|quot|apos|nbsp));/gi,
    (_, dec, hex, name) =>
      dec || hex
        ? String.fromCodePoint(Number.parseInt(dec ?? hex, dec ? 10 : 16))
        : SNIPPET_ENTITIES[name.toLowerCase()],
  );
}
// A sender value interpolated into a Gmail search must be a single token: an
// address or an @domain wildcard. Whitespace, quotes, parentheses or braces would
// let a value close the quoted `from:"…"` term and add operators (e.g. `OR in:all`)
// that widen a bulk label/archive/trash to unrelated mail.
const SAFE_QUERY_EMAIL_RE = /^@?[^\s"(){}]+$/;
export function isSafeQueryEmail(v) {
  return typeof v === "string" && SAFE_QUERY_EMAIL_RE.test(v);
}
export function fromQuery(fromEmail) {
  if (!isSafeQueryEmail(fromEmail))
    throw new Error("Invalid sender for Gmail query");
  return `from:"${fromEmail}" -in:sent -in:trash`;
}

// ─── Label cache ───────────────────────────────────────────────────────────────
const labelCache = {};
export async function ensureLabel(gmail, name) {
  if (labelCache[name]) return labelCache[name];
  const list = await gmail.users.labels.list({ userId: "me" });
  const ex = list.data.labels.find((l) => l.name === name);
  if (ex) {
    labelCache[name] = ex.id;
    return ex.id;
  }
  const cr = await gmail.users.labels.create({
    userId: "me",
    requestBody: {
      name,
      labelListVisibility: "labelShow",
      messageListVisibility: "show",
    },
  });
  labelCache[name] = cr.data.id;
  return cr.data.id;
}
export function getLabelId(name) {
  return labelCache[name] || null;
}

// ─── Triage queue query builder ───────────────────────────────────────────────
// One source of truth for the inbox triage-queue query, used by fetchEmails (the
// /triage + /api/triage/queue pool) and selectNextTriageMessage (/api/next +
// /api/triage/next). Excludes .DelPend (blocklist-bound) and For_Review (already
// queued for Claude review) — without the For_Review exclusion a reviewed-but-
// still-in-inbox message reappears in the triage stream on every refetch. Hidden
// mode additionally drops already-labeled ..VIP/..OK at the query level.
export function buildQueueQuery({ excludeListedLabels = false } = {}) {
  let q = "in:inbox -label:.DelPend -label:For_Review";
  if (excludeListedLabels) q += " -label:..VIP -label:..OK";
  return q;
}

// ─── Reapply query builder ────────────────────────────────────────────────────
// Builds the Gmail search query used by the /api/reapply guard and /api/reapply/preview
// in triage.js. reapplyTier/reapplyBlocklist/reapplyRules do NOT call this — they each
// build byte-identical query strings inline (verified 2026-08-19) — so those three must
// be kept in step by hand with this function until they are wired up to call it.
// Returns null if the entry is empty.
export function buildReapplyQuery(list, entry) {
  const email = entry.email || "";
  const fromClause =
    list === "rules"
      ? entry.senders?.length
        ? "(" +
          entry.senders
            .map((s) => (s.startsWith("@") ? `from:*${s}` : `from:${s}`))
            .join(" OR ") +
          ")"
        : ""
      : email.startsWith("@")
        ? `from:*${email}`
        : `from:${email}`;
  const subjectPart =
    list === "rules" && entry.subjects?.length
      ? "(" + entry.subjects.map((s) => `subject:"${s}"`).join(" OR ") + ")"
      : "";
  const labelExcl =
    list === "vip"
      ? " -label:..VIP"
      : list === "ok"
        ? " -label:..OK"
        : list === "blocklist"
          ? " -label:.DelPend"
          : entry.label
            ? ` -label:${entry.label.includes(" ") ? '"' + entry.label + '"' : entry.label}`
            : "";
  const q =
    [fromClause, subjectPart].filter(Boolean).join(" ") +
    labelExcl +
    " -in:sent -in:trash";
  if (q.trim() === "-in:sent -in:trash") return null;
  return q;
}

// ─── Bulk guard ───────────────────────────────────────────────────────────────
export const BULK_GUARD_THRESHOLD = 100;

export async function countMatchingEmails(gmail, query) {
  let count = 0;
  let pageToken = null;
  do {
    const params = { userId: "me", q: query, maxResults: 500 };
    if (pageToken) params.pageToken = pageToken;
    const res = await gmail.users.messages.list(params);
    count += (res.data.messages || []).length;
    pageToken = res.data.nextPageToken || null;
  } while (pageToken);
  return count;
}

// ─── Paginate a query and harvest matching message IDs ──────────────────────────
// Shared by reapplyRules + scanAndApplyRules (the rules pair) — their pagination loops
// were byte-identical. The caller builds and OWNS the query string, so the scan-vs-
// reapply exclusion semantics stay divergent at the call site (master-design invariant:
// never merge scan and reapply into one function — this only collapses the shared loop).
// Read-only: it never labels. Tier/blocklist intentionally keep their inline loops —
// their bodies do per-message gets + filtering that don't reduce to a pure harvest
// without a side-effecting predicate (lateral churn; left as-is per Session 7 review).
export async function collectMatchingIds(
  gmail,
  query,
  { maxResults = 500 } = {},
) {
  const ids = [];
  let pageToken = null;
  do {
    const params = { userId: "me", q: query, maxResults };
    if (pageToken) params.pageToken = pageToken;
    const res = await gmail.users.messages.list(params);
    for (const m of res.data.messages || []) ids.push(m.id);
    pageToken = res.data.nextPageToken || null;
  } while (pageToken);
  return ids;
}

// ─── Label all sender emails ───────────────────────────────────────────────────
export async function labelSender(
  gmail,
  labelName,
  fromEmail,
  fromName = null,
  removeLabels = [],
  onProgress = null,
) {
  const labelId = await ensureLabel(gmail, labelName);
  const ids = [];
  let pageToken = null;
  do {
    // in:inbox naturally excludes sent-only and trashed mail
    const params = {
      userId: "me",
      q: `from:"${fromEmail}" in:inbox`,
      maxResults: 500,
    };
    if (pageToken) params.pageToken = pageToken;
    const res = await gmail.users.messages.list(params);
    for (const m of res.data.messages || []) {
      if (fromName) {
        const d = await gmail.users.messages.get({
          userId: "me",
          id: m.id,
          format: "metadata",
          metadataHeaders: ["From"],
        });
        const fh =
          d.data.payload.headers.find((h) => h.name === "From")?.value || "";
        if (extractName(fh) !== fromName) continue;
      }
      ids.push(m.id);
    }
    pageToken = res.data.nextPageToken || null;
  } while (pageToken);

  onProgress?.({ total: ids.length });
  if (!ids.length) return 0;
  for (let i = 0; i < ids.length; i += 1000) {
    await gmail.users.messages.batchModify({
      userId: "me",
      requestBody: {
        ids: ids.slice(i, i + 1000),
        addLabelIds: [labelId],
        removeLabelIds: removeLabels,
      },
    });
    onProgress?.({ processed: Math.min(i + 1000, ids.length) });
  }
  return ids.length;
}

// ─── Block sender → DelPend ────────────────────────────────────────────────────
export async function blockSender(
  gmail,
  fromEmail,
  fromName = null,
  excludeId = null,
  onProgress = null,
) {
  const labelId = await ensureLabel(gmail, ".DelPend");
  const ids = [];
  let pageToken = null;
  do {
    const params = { userId: "me", q: fromQuery(fromEmail), maxResults: 500 };
    if (pageToken) params.pageToken = pageToken;
    const res = await gmail.users.messages.list(params);
    for (const m of res.data.messages || []) {
      if (excludeId && m.id === excludeId) continue;
      if (fromName) {
        const d = await gmail.users.messages.get({
          userId: "me",
          id: m.id,
          format: "metadata",
          metadataHeaders: ["From"],
        });
        const fh =
          d.data.payload.headers.find((h) => h.name === "From")?.value || "";
        if (extractName(fh) !== fromName) continue;
      }
      ids.push(m.id);
    }
    pageToken = res.data.nextPageToken || null;
  } while (pageToken);

  onProgress?.({ total: ids.length });
  if (!ids.length) return 0;
  let processed = 0;
  for (let i = 0; i < ids.length; i += 1000) {
    const chunk = ids.slice(i, i + 1000);
    try {
      await gmail.users.messages.batchModify({
        userId: "me",
        requestBody: {
          ids: chunk,
          addLabelIds: [labelId],
          removeLabelIds: ["INBOX", "UNREAD"],
        },
      });
      processed += chunk.length;
      onProgress?.({ processed });
    } catch (e) {
      console.error("blockSender batchModify FAILED:", e.message);
      onProgress?.({ failedChunk: true, processed });
    }
  }
  return ids.length;
}

// ─── Delete all / Archive all (address-wide, no name filter) ──────────────────
// Both share the same reach as Junk (fromQuery: entire mailbox, any display
// name) — deliberately UN-scoped by name, unlike labelSender/blockSender/
// keepAndClean. "Delete All" must mean all; a destructive action that silently
// skips messages sent under a different display name is the failure mode this
// feature exists to prevent.
export async function deleteAllFromSender(gmail, fromEmail, onProgress = null) {
  const ids = await collectMatchingIds(gmail, fromQuery(fromEmail));
  onProgress?.({ total: ids.length });
  let processed = 0;
  for (let i = 0; i < ids.length; i += 1000) {
    const chunk = ids.slice(i, i + 1000);
    try {
      // To TRASH via batchModify — never the permanent/irreversible bulk-delete
      // API. That is the whole point of this function.
      await gmail.users.messages.batchModify({
        userId: "me",
        requestBody: {
          ids: chunk,
          addLabelIds: ["TRASH"],
        },
      });
      processed += chunk.length;
      onProgress?.({ processed });
    } catch (e) {
      console.error("deleteAllFromSender batchModify FAILED:", e.message);
      onProgress?.({ failedChunk: true, processed });
    }
  }
  return ids.length;
}

// Removes INBOX only — deliberately does NOT remove UNREAD. Archiving is not
// reading; conflating them is how mail disappears unreviewed. This differs
// from archiveMessage (single message), which removes both.
export async function archiveAllFromSender(
  gmail,
  fromEmail,
  onProgress = null,
) {
  const ids = await collectMatchingIds(gmail, fromQuery(fromEmail));
  onProgress?.({ total: ids.length });
  let processed = 0;
  for (let i = 0; i < ids.length; i += 1000) {
    const chunk = ids.slice(i, i + 1000);
    try {
      await gmail.users.messages.batchModify({
        userId: "me",
        requestBody: {
          ids: chunk,
          removeLabelIds: ["INBOX"],
        },
      });
      processed += chunk.length;
      onProgress?.({ processed });
    } catch (e) {
      console.error("archiveAllFromSender batchModify FAILED:", e.message);
      onProgress?.({ failedChunk: true, processed });
    }
  }
  return ids.length;
}

// ─── Scan inbox for blocked senders ───────────────────────────────────────────
export async function scanAndCleanBlocklist(gmail, blocklist) {
  if (!blocklist.length) return [];
  const labelId = await ensureLabel(gmail, ".DelPend");
  const vipLabelId = await ensureLabel(gmail, "..VIP");
  const okLabelId = await ensureLabel(gmail, "..OK");
  const skip = new Set([labelId, vipLabelId, okLabelId]);

  const results = await Promise.all(
    blocklist.map(async (entry) => {
      const base = entry.email.startsWith("@")
        ? "from:*" + entry.email
        : "from:" + entry.email;
      const q =
        base +
        " in:inbox -label:.DelPend -label:..OK -label:..VIP -in:sent -in:trash";
      const ids = [];
      const subjects = [];
      const dates = [];
      let pageToken = null;
      do {
        const params = { userId: "me", q, maxResults: 500 };
        if (pageToken) params.pageToken = pageToken;
        const res = await gmail.users.messages.list(params);
        const fetches = await Promise.all(
          (res.data.messages || []).map((m) =>
            gmail.users.messages.get({
              userId: "me",
              id: m.id,
              format: "metadata",
              metadataHeaders: ["From", "Subject"],
            }),
          ),
        );
        for (const full of fetches) {
          const labels = full.data.labelIds || [];
          if (!labels.includes("INBOX") || labels.some((l) => skip.has(l)))
            continue;
          if (entry.name) {
            const fromHeader =
              full.data.payload?.headers?.find((h) => h.name === "From")
                ?.value || "";
            if (extractName(fromHeader) !== entry.name) continue;
          }
          ids.push(full.data.id);
          subjects.push(
            full.data.payload?.headers?.find((h) => h.name === "Subject")
              ?.value || "(no subject)",
          );
          dates.push(parseInt(full.data.internalDate || "0"));
        }
        pageToken = res.data.nextPageToken || null;
      } while (pageToken);

      if (!ids.length) return null;
      for (let i = 0; i < ids.length; i += 1000) {
        await gmail.users.messages.batchModify({
          userId: "me",
          requestBody: {
            ids: ids.slice(i, i + 1000),
            addLabelIds: [labelId],
            removeLabelIds: ["INBOX", "UNREAD"],
          },
        });
      }
      return {
        email: entry.email,
        reason: entry.reason,
        moved: ids.length,
        labelName: ".DelPend",
        subjects: subjects.slice(0, 5),
        latestEmailDate: dates.length ? Math.max(...dates) : null,
      };
    }),
  );
  return results.filter(Boolean);
}

// ─── Fetch emails for triage ───────────────────────────────────────────────────
// maxPages: how many 100-message inbox pages to walk while collecting up to
//   `max` actionable emails. Default 1 = single page (legacy behavior; the old
//   /triage UI relies on it). The React queue passes a higher cap so it can
//   reach unprocessed mail buried past the newest 100 (FIX b).
// excludeListedLabels: drop already-labeled ..VIP/..OK mail at the QUERY level
//   (hidden mode). Most listed mail IS labeled, so this thins the pool at the
//   source and the deep walk rarely needs more than a page (FIX a).
export async function fetchEmails(
  gmail,
  max = 25,
  { skipSender = null, maxPages = 1, excludeListedLabels = false } = {},
) {
  await Promise.all(
    ["..VIP", "..OK", ".DelPend"].map((n) =>
      ensureLabel(gmail, n).catch(() => {}),
    ),
  );

  // Build rule label ID → name map for badge display (once, before the walk).
  const ruleLabelMap = {};
  for (const r of loadRules()) {
    if (r.enabled === false || !r.label) continue;
    const id = labelCache[r.label];
    if (id) ruleLabelMap[id] = r.label;
  }

  const q = buildQueueQuery({ excludeListedLabels });

  const vipId = labelCache["..VIP"] || "";
  const okId = labelCache["..OK"] || "";
  const emails = [];
  let pageToken = null;
  let pages = 0;

  do {
    const res = await gmail.users.messages.list({
      userId: "me",
      q,
      maxResults: 100,
      ...(pageToken ? { pageToken } : {}),
    });
    const messages = res.data.messages || [];
    pageToken = res.data.nextPageToken || null;
    pages += 1;

    const details = await Promise.all(
      messages.map((msg) =>
        gmail.users.messages.get({
          userId: "me",
          id: msg.id,
          format: "metadata",
          metadataHeaders: [
            "Subject",
            "From",
            "Date",
            "List-Unsubscribe",
            "List-Unsubscribe-Post",
          ],
        }),
      ),
    );

    for (const d of details) {
      if (emails.length >= max) break;
      const h = d.data.payload.headers;
      const g = (n) => h.find((x) => x.name === n)?.value || "";
      const fromRaw = g("From");
      const fromEmail = extractEmail(fromRaw);
      const fromName = extractName(fromRaw);

      // Skip senders the caller wants hidden (e.g. VIP/OK-listed when the triage
      // filter is on) — catches listed-but-not-yet-labeled stragglers that the
      // query exclusion misses.
      if (skipSender?.(fromEmail, fromName)) continue;

      const lbls = d.data.labelIds || [];
      const tier = lbls.includes(vipId)
        ? "..VIP"
        : lbls.includes(okId)
          ? "..OK"
          : null;

      // VIP/OK emails that are already read need no action — skip them
      if (tier && !lbls.includes("UNREAD")) continue;

      const ruleLabels = lbls.map((id) => ruleLabelMap[id]).filter(Boolean);

      emails.push({
        id: d.data.id,
        threadId: d.data.threadId,
        subject: g("Subject"),
        from: fromRaw,
        date: g("Date"),
        snippet: d.data.snippet,
        listUnsubscribe: g("List-Unsubscribe"),
        listUnsubscribePost: g("List-Unsubscribe-Post"),
        tier,
        ruleLabels,
      });
    }
  } while (emails.length < max && pageToken && pages < maxPages);

  return emails;
}

// ─── Fetch all emails from one sender (for sender detail page) ────────────────
export async function fetchSenderEmails(gmail, fromEmail, maxResults = 100) {
  const res = await gmail.users.messages.list({
    userId: "me",
    q: `from:"${fromEmail}" -in:trash -in:sent`,
    maxResults,
  });
  const messages = res.data.messages || [];
  if (!messages.length) return [];
  const details = await Promise.all(
    messages.map((m) =>
      gmail.users.messages.get({
        userId: "me",
        id: m.id,
        format: "metadata",
        metadataHeaders: ["Subject", "From", "Date"],
      }),
    ),
  );
  return details.map((d) => {
    const h = d.data.payload.headers;
    const g = (n) => h.find((x) => x.name === n)?.value || "";
    const lbls = d.data.labelIds || [];
    return {
      id: d.data.id,
      subject: g("Subject"),
      date: g("Date"),
      snippet: d.data.snippet,
      isRead: !lbls.includes("UNREAD"),
    };
  });
}

// ─── Fetch emails by label ─────────────────────────────────────────────────────
export async function fetchLabeledEmails(gmail, labelName, maxResults = 200) {
  const labelId = await ensureLabel(gmail, labelName);
  let ids = [],
    pageToken;
  do {
    const p = { userId: "me", labelIds: [labelId], maxResults: 500 };
    if (pageToken) p.pageToken = pageToken;
    const r = await gmail.users.messages.list(p);
    if (r.data.messages) ids.push(...r.data.messages.map((m) => m.id));
    pageToken = r.data.nextPageToken;
  } while (pageToken && ids.length < maxResults);
  ids = ids.slice(0, maxResults);
  if (!ids.length) return [];
  const details = await Promise.all(
    ids.map((id) =>
      gmail.users.messages.get({
        userId: "me",
        id,
        format: "metadata",
        metadataHeaders: ["Subject", "From", "Date"],
      }),
    ),
  );
  return details.map((d) => {
    const h = d.data.payload.headers;
    const g = (n) => h.find((x) => x.name === n)?.value || "";
    const lbls = d.data.labelIds || [];
    return {
      id: d.data.id,
      subject: g("Subject"),
      from: g("From"),
      date: g("Date"),
      snippet: decodeSnippet(d.data.snippet),
      isRead: !lbls.includes("UNREAD"),
    };
  });
}

// ─── Trash a single message ────────────────────────────────────────────────────
export async function trashMessage(gmail, id) {
  await gmail.users.messages.batchModify({
    userId: "me",
    requestBody: {
      ids: [id],
      addLabelIds: ["TRASH"],
      removeLabelIds: ["INBOX", "UNREAD"],
    },
  });
}

// ─── Undo a trash: restore the message to the inbox ────────────────────────────
// untrash clears TRASH; batchModify then re-adds INBOX (trashMessage removed it).
// UNREAD is NOT restored — the prior read state isn't tracked (best-effort undo).
export async function untrashMessage(gmail, id) {
  await gmail.users.messages.untrash({ userId: "me", id });
  await gmail.users.messages.batchModify({
    userId: "me",
    requestBody: { ids: [id], addLabelIds: ["INBOX"] },
  });
}

// ─── DelPend summary (total + per-sender counts) ───────────────────────────────
// Paginates all DelPend IDs, fetches From headers in chunks, groups by sender.
// Returns exact counts for every sender in DelPend regardless of blocklist.
// Home page DelPend section:
// 1) Total count comes from messages.list pagination over the label (cheap).
// 2) Senders discovered by fetching From headers for the SAMPLE_CAP newest messages.
// 3) Each discovered sender's accurate count fetched separately, capped at PER_SENDER_CAP
//    to bound per-call cost (display shows "200+" when capped).
const DELPEND_SAMPLE_CAP = 200;
const DELPEND_PER_SENDER_CAP = 200;

export async function getDelPendSummary(gmail) {
  const delPendId = await ensureLabel(gmail, ".DelPend");
  const ids = [];
  let pageToken = null;
  do {
    const params = { userId: "me", labelIds: [delPendId], maxResults: 500 };
    if (pageToken) params.pageToken = pageToken;
    const res = await gmail.users.messages.list(params);
    for (const m of res.data.messages || []) ids.push(m.id);
    pageToken = res.data.nextPageToken || null;
  } while (pageToken);

  const total = ids.length;
  if (total === 0) return { total: 0, senders: [], sampled: 0 };

  // Discover unique senders from the newest SAMPLE_CAP messages
  const sampledIds = ids.slice(0, DELPEND_SAMPLE_CAP);
  const CHUNK = 25;
  const details = [];
  for (let i = 0; i < sampledIds.length; i += CHUNK) {
    const batch = await Promise.all(
      sampledIds.slice(i, i + CHUNK).map((id) =>
        gmail.users.messages.get({
          userId: "me",
          id,
          format: "metadata",
          metadataHeaders: ["From"],
        }),
      ),
    );
    details.push(...batch);
  }
  const senderInfo = {};
  for (const d of details) {
    const from =
      d.data.payload.headers.find((h) => h.name === "From")?.value || "";
    const email = extractEmail(from);
    if (!email) continue;
    const name = extractName(from);
    if (!senderInfo[email]) senderInfo[email] = { email, name };
  }

  // Per-sender accurate count, capped — one cheap messages.list per sender
  const senders = [];
  for (const info of Object.values(senderInfo)) {
    const escaped = info.email.replace(/"/g, '\\"');
    const q = `from:"${escaped}" label:.DelPend`;
    try {
      const res = await gmail.users.messages.list({
        userId: "me",
        q,
        maxResults: DELPEND_PER_SENDER_CAP + 1,
      });
      const matched = (res.data.messages || []).length;
      senders.push({
        email: info.email,
        name: info.name,
        count: Math.min(matched, DELPEND_PER_SENDER_CAP),
        capped: matched > DELPEND_PER_SENDER_CAP,
      });
    } catch (e) {
      console.error(
        `getDelPendSummary count failed for ${info.email}:`,
        e.message,
      );
    }
  }
  senders.sort((a, b) => b.count - a.count);

  return { total, sampled: sampledIds.length, senders };
}

// ─── Trash all DelPend messages (optionally scoped to one sender) ───────────────
export async function trashDelPend(gmail, fromEmail = null) {
  const delPendId = await ensureLabel(gmail, ".DelPend");
  const q = fromEmail ? `label:.DelPend from:"${fromEmail}"` : "label:.DelPend";
  const ids = [];
  let pageToken = null;
  do {
    const params = { userId: "me", q, maxResults: 500 };
    if (pageToken) params.pageToken = pageToken;
    const res = await gmail.users.messages.list(params);
    for (const m of res.data.messages || []) ids.push(m.id);
    pageToken = res.data.nextPageToken || null;
  } while (pageToken);
  for (let i = 0; i < ids.length; i += 1000) {
    try {
      await gmail.users.messages.batchModify({
        userId: "me",
        requestBody: {
          ids: ids.slice(i, i + 1000),
          addLabelIds: ["TRASH"],
          removeLabelIds: [delPendId, "INBOX", "UNREAD"],
        },
      });
    } catch (e) {
      console.error("trashDelPend batchModify FAILED:", e.message);
    }
  }
  return { trashed: ids.length };
}

// ─── Archive a single message (read + remove inbox) ───────────────────────────
export async function archiveMessage(gmail, id) {
  await gmail.users.messages.batchModify({
    userId: "me",
    requestBody: { ids: [id], removeLabelIds: ["INBOX", "UNREAD"] },
  });
}

// ─── Archive all messages in a thread (read + remove inbox) ───────────────────
export async function archiveThread(gmail, threadId) {
  await gmail.users.threads.modify({
    userId: "me",
    id: threadId,
    requestBody: { removeLabelIds: ["INBOX", "UNREAD"] },
  });
}

// ─── Auto-label VIP / OK senders ───────────────────────────────────────────────
export async function scanAndLabelTier(gmail, list, tierName) {
  if (!list.length) return [];
  const labelId = await ensureLabel(gmail, tierName);

  const results = await Promise.all(
    list.map(async (entry) => {
      const fromClause = entry.email.startsWith("@")
        ? `from:*${entry.email}`
        : `from:${entry.email}`;
      const otherTier = tierName === "..VIP" ? "-label:..OK" : "-label:..VIP";
      const q = `${fromClause} in:inbox -label:${tierName} ${otherTier} -label:.DelPend -in:sent -in:trash`;
      const ids = [];
      const subjects = [];
      const dates = [];
      let pageToken = null;
      do {
        const params = { userId: "me", q, maxResults: 500 };
        if (pageToken) params.pageToken = pageToken;
        const res = await gmail.users.messages.list(params);
        for (const m of res.data.messages || []) {
          if (entry.name) {
            const d = await gmail.users.messages.get({
              userId: "me",
              id: m.id,
              format: "metadata",
              metadataHeaders: ["From", "Subject"],
            });
            const fh =
              d.data.payload.headers.find((h) => h.name === "From")?.value ||
              "";
            if (extractName(fh) !== entry.name) continue;
            subjects.push(
              d.data.payload?.headers?.find((h) => h.name === "Subject")
                ?.value || "(no subject)",
            );
            dates.push(parseInt(d.data.internalDate || "0"));
          }
          ids.push(m.id);
        }
        pageToken = res.data.nextPageToken || null;
      } while (pageToken);

      if (!ids.length) return null;

      // For entries without name filter, fetch subjects + dates for first 5 messages
      if (!entry.name && ids.length) {
        const fetched = await Promise.all(
          ids.slice(0, 5).map((id) =>
            gmail.users.messages.get({
              userId: "me",
              id,
              format: "metadata",
              metadataHeaders: ["Subject"],
            }),
          ),
        );
        subjects.push(
          ...fetched.map(
            (d) =>
              d.data.payload?.headers?.find((h) => h.name === "Subject")
                ?.value || "(no subject)",
          ),
        );
        dates.push(...fetched.map((d) => parseInt(d.data.internalDate || "0")));
      }

      for (let i = 0; i < ids.length; i += 1000) {
        await gmail.users.messages.batchModify({
          userId: "me",
          requestBody: { ids: ids.slice(i, i + 1000), addLabelIds: [labelId] },
        });
      }
      return {
        email: entry.email,
        reason: `auto-${tierName}`,
        moved: ids.length,
        labelName: tierName,
        subjects: subjects.slice(0, 5),
        latestEmailDate: dates.length ? Math.max(...dates) : null,
      };
    }),
  );
  return results.filter(Boolean);
}

// ─── Reapply tier labels across all mail ──────────────────────────────────────
export async function reapplyTier(gmail, list, tierName, onProgress = null) {
  if (!list.length) return [];
  const labelId = await ensureLabel(gmail, tierName);
  const results = [];

  for (let idx = 0; idx < list.length; idx++) {
    const entry = list[idx];
    if (onProgress)
      onProgress({ current: idx + 1, total: list.length, email: entry.email });
    try {
      const fromClause = entry.email.startsWith("@")
        ? `from:*${entry.email}`
        : `from:${entry.email}`;
      const q = `${fromClause} -label:${tierName} -in:sent -in:trash`;
      const ids = [];
      let pageToken = null;
      do {
        const params = { userId: "me", q, maxResults: 500 };
        if (pageToken) params.pageToken = pageToken;
        const res = await gmail.users.messages.list(params);
        for (const m of res.data.messages || []) {
          if (entry.name) {
            const d = await gmail.users.messages.get({
              userId: "me",
              id: m.id,
              format: "metadata",
              metadataHeaders: ["From"],
            });
            const fh =
              d.data.payload.headers.find((h) => h.name === "From")?.value ||
              "";
            if (extractName(fh) !== entry.name) continue;
          }
          ids.push(m.id);
        }
        pageToken = res.data.nextPageToken || null;
      } while (pageToken);

      if (!ids.length) continue;
      for (let i = 0; i < ids.length; i += 1000) {
        await gmail.users.messages.batchModify({
          userId: "me",
          requestBody: { ids: ids.slice(i, i + 1000), addLabelIds: [labelId] },
        });
      }
      results.push({ email: entry.email, labeled: ids.length, ids });
    } catch (e) {
      console.error(`reapplyTier failed for ${entry.email}:`, e.message);
      if (onProgress)
        onProgress({
          current: idx + 1,
          total: list.length,
          email: entry.email,
          error: e.message,
        });
      results.push({ email: entry.email, labeled: 0, error: e.message });
    }
  }
  return results;
}

// ─── Reapply blocklist labels across all mail ─────────────────────────────────
export async function reapplyBlocklist(gmail, blocklist, onProgress = null) {
  if (!blocklist.length) return [];
  const labelId = await ensureLabel(gmail, ".DelPend");
  const vipLabelId = await ensureLabel(gmail, "..VIP");
  const okLabelId = await ensureLabel(gmail, "..OK");
  const skip = new Set([labelId, vipLabelId, okLabelId]);
  const results = [];

  for (let idx = 0; idx < blocklist.length; idx++) {
    const entry = blocklist[idx];
    if (onProgress)
      onProgress({
        current: idx + 1,
        total: blocklist.length,
        email: entry.email,
      });
    try {
      const fromClause = entry.email.startsWith("@")
        ? `from:*${entry.email}`
        : `from:${entry.email}`;
      const q = `${fromClause} -label:.DelPend -in:sent -in:trash`;
      const ids = [];
      let pageToken = null;
      do {
        const params = { userId: "me", q, maxResults: 500 };
        if (pageToken) params.pageToken = pageToken;
        const res = await gmail.users.messages.list(params);
        const fetches = await Promise.all(
          (res.data.messages || []).map((m) =>
            gmail.users.messages.get({
              userId: "me",
              id: m.id,
              format: "metadata",
              metadataHeaders: ["From"],
            }),
          ),
        );
        for (const full of fetches) {
          const labels = full.data.labelIds || [];
          if (labels.some((l) => skip.has(l))) continue;
          if (entry.name) {
            const fromHeader =
              full.data.payload?.headers?.find((h) => h.name === "From")
                ?.value || "";
            if (extractName(fromHeader) !== entry.name) continue;
          }
          ids.push(full.data.id);
        }
        pageToken = res.data.nextPageToken || null;
      } while (pageToken);

      if (!ids.length) continue;
      for (let i = 0; i < ids.length; i += 1000) {
        await gmail.users.messages.batchModify({
          userId: "me",
          requestBody: {
            ids: ids.slice(i, i + 1000),
            addLabelIds: [labelId],
            removeLabelIds: ["INBOX", "UNREAD"],
          },
        });
      }
      results.push({ email: entry.email, labeled: ids.length, ids });
    } catch (e) {
      console.error(`reapplyBlocklist failed for ${entry.email}:`, e.message);
      if (onProgress)
        onProgress({
          current: idx + 1,
          total: blocklist.length,
          email: entry.email,
          error: e.message,
        });
      results.push({ email: entry.email, labeled: 0, error: e.message });
    }
  }
  return results;
}

// ─── Reapply custom label rules across all mail ───────────────────────────────
export async function reapplyRules(gmail, rules, onProgress = null) {
  const results = [];
  let idx = 0;
  for (const rule of rules) {
    idx++;
    if (rule.enabled === false) continue;
    if (onProgress)
      onProgress({ current: idx, total: rules.length, email: rule.name });
    if (!rule.senders?.length && !rule.subjects?.length) continue;
    try {
      const fromPart = rule.senders?.length
        ? "(" +
          rule.senders
            .map((s) => (s.startsWith("@") ? `from:*${s}` : `from:${s}`))
            .join(" OR ") +
          ")"
        : "";
      const subjectPart = rule.subjects?.length
        ? "(" + rule.subjects.map((s) => `subject:"${s}"`).join(" OR ") + ")"
        : "";
      const labelQ = rule.label.includes(" ") ? `"${rule.label}"` : rule.label;
      const q =
        [fromPart, subjectPart].filter(Boolean).join(" ") +
        ` -label:${labelQ} -in:sent -in:trash`;
      const ids = await collectMatchingIds(gmail, q);
      if (!ids.length) continue;
      const labelId = await ensureLabel(gmail, rule.label);
      const removeLabels = rule.skipInbox ? ["INBOX", "UNREAD"] : [];
      for (let i = 0; i < ids.length; i += 1000) {
        await gmail.users.messages.batchModify({
          userId: "me",
          requestBody: {
            ids: ids.slice(i, i + 1000),
            addLabelIds: [labelId],
            removeLabelIds: removeLabels,
          },
        });
      }
      results.push({
        ruleName: rule.name,
        label: rule.label,
        labeled: ids.length,
        ids,
        skipInbox: !!rule.skipInbox,
      });
    } catch (e) {
      console.error(`reapplyRules failed for ${rule.name}:`, e.message);
      if (onProgress)
        onProgress({
          current: idx,
          total: rules.length,
          email: rule.name,
          error: e.message,
        });
      results.push({
        ruleName: rule.name,
        label: rule.label,
        labeled: 0,
        error: e.message,
      });
    }
  }
  return results;
}

// Resolve label NAMES to the IDs batchModify needs. INBOX/UNREAD are system labels
// (their own ids); custom labels resolve via the cache or ensureLabel.
async function resolveLabelIds(gmail, names) {
  const out = [];
  for (const n of names) {
    if (n === "INBOX" || n === "UNREAD") out.push(n);
    else out.push(getLabelId(n) || (await ensureLabel(gmail, n)));
  }
  return out;
}

// ─── Undo a captured reapply run (#6) ─────────────────────────────────────────
// Inverts each stored batch: re-adds what reapply removed (INBOX/UNREAD for the
// blocklist + skipInbox rules) and strips the label reapply added, in <=1000-id
// chunks. One bad batch doesn't kill the run. Returns { reversed, markedUnread } —
// markedUnread flags that UNREAD was re-added wholesale (read state is NOT restored,
// matching the untrashMessage best-effort precedent).
export async function undoReapply(gmail, record) {
  let reversed = 0,
    markedUnread = false;
  for (const batch of record?.batches || []) {
    try {
      const addIds = await resolveLabelIds(gmail, batch.removeLabelIds || []);
      const removeIds = await resolveLabelIds(gmail, batch.addLabelIds || []);
      if ((batch.removeLabelIds || []).includes("UNREAD")) markedUnread = true;
      const ids = batch.ids || [];
      for (let i = 0; i < ids.length; i += 1000) {
        await gmail.users.messages.batchModify({
          userId: "me",
          requestBody: {
            ids: ids.slice(i, i + 1000),
            addLabelIds: addIds,
            removeLabelIds: removeIds,
          },
        });
      }
      reversed += ids.length;
    } catch (e) {
      console.error("undoReapply batch failed:", e.message);
    }
  }
  return { reversed, markedUnread };
}

// ─── Apply custom label rules ──────────────────────────────────────────────────
export async function scanAndApplyRules(gmail, rules) {
  const results = [];
  for (const rule of rules) {
    if (rule.enabled === false) continue;
    if (!rule.senders?.length && !rule.subjects?.length) continue;
    const fromPart = rule.senders?.length
      ? "(" +
        rule.senders
          .map((s) => (s.startsWith("@") ? `from:*${s}` : `from:${s}`))
          .join(" OR ") +
        ")"
      : "";
    const subjectPart = rule.subjects?.length
      ? "(" + rule.subjects.map((s) => `subject:"${s}"`).join(" OR ") + ")"
      : "";
    const labelQ = rule.label.includes(" ") ? `"${rule.label}"` : rule.label;
    const q =
      [fromPart, subjectPart].filter(Boolean).join(" ") +
      ` in:inbox -label:${labelQ} -in:sent -in:trash`;
    const ids = await collectMatchingIds(gmail, q);
    if (!ids.length) continue;
    const labelId = await ensureLabel(gmail, rule.label);
    const firstMsg = await gmail.users.messages.get({
      userId: "me",
      id: ids[0],
      format: "minimal",
    });
    const latestEmailDate = parseInt(firstMsg.data.internalDate || "0") || null;
    const removeLabels = rule.skipInbox ? ["INBOX", "UNREAD"] : [];
    for (let i = 0; i < ids.length; i += 1000) {
      await gmail.users.messages.batchModify({
        userId: "me",
        requestBody: {
          ids: ids.slice(i, i + 1000),
          addLabelIds: [labelId],
          removeLabelIds: removeLabels,
        },
      });
    }
    results.push({
      email: rule.name,
      reason: `rule:${rule.label}`,
      moved: ids.length,
      labelName: rule.label,
      subjects: [],
      latestEmailDate,
    });
  }
  return results;
}

// ─── Inbox size snapshot ───────────────────────────────────────────────────────
export async function snapshotInboxSize(gmail) {
  try {
    const res = await gmail.users.messages.list({
      userId: "me",
      q: "in:inbox",
      maxResults: 1,
    });
    return res.data.resultSizeEstimate ?? null;
  } catch (e) {
    console.error("inboxSize snapshot failed:", e.message);
    return null;
  }
}
