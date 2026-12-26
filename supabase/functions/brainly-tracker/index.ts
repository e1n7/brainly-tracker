import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const SLACK_SIGNING_SECRET = Deno.env.get("SLACK_SIGNING_SECRET")!;
const SLACK_BOT_TOKEN = Deno.env.get("SLACK_BOT_TOKEN")!;
const AUTO_SYNC_SECRET = Deno.env.get("AUTO_SYNC_SECRET") || "";
const PUBLIC_APP_URL = (Deno.env.get("PUBLIC_APP_URL") || `${SUPABASE_URL}/functions/v1/brainly-tracker`).replace(/\/$/, "");
const REST_URL = `${SUPABASE_URL}/rest/v1`;
const headers = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json" };

const json = (body: unknown, status = 200, extra: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { ...extra, "Content-Type": "application/json" } });
const html = (body: string, status = 200) => new Response(body, { status, headers: { "content-type": "text/html; charset=UTF-8", "x-content-type-options": "nosniff" } });
const db = async (path: string, init: RequestInit = {}) => {
  const response = await fetch(`${REST_URL}/${path}`, { ...init, headers: { ...headers, ...(init.headers || {}) } });
  if (!response.ok) throw new Error(`Database request failed: ${response.status}`);
  if (response.status === 204) return null;
  const text = await response.text();
  return text ? JSON.parse(text) : null;
};
const nowIso = () => new Date().toISOString();
const escapeHtml = (value: unknown) => String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const userRow = async (slackId: string) => (await db(`ambassadors?slack_id=eq.${encodeURIComponent(slackId)}&select=*`))[0] || null;
const profileHost = (hostname: string) => /(^|\.)brainly\.(ph|com|co\.uk|in|id|pl|es|pt|ro|ru|tr|de|fr|it|br)$/i.test(hostname);
function cleanBrainlyUrl(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || !profileHost(url.hostname) || !url.pathname.includes("/profile/")) throw new Error();
    return `${url.origin}${url.pathname}`;
  } catch { throw new Error("Use a public HTTPS Brainly profile URL, for example https://brainly.ph/app/profile/44277290."); }
}
const COMPACT_UNITS: Record<string, number> = { K: 1_000, M: 1_000_000, B: 1_000_000_000 };
function decodeEntities(value: string) { return value.replace(/&nbsp;|&#160;/gi, " ").replace(/&amp;/gi, "&").replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">"); }
function compactToNumber(raw: string, unit = "") { const number = Number(raw.replace(/\s/g, "").replace(/,/g, "")); return Number.isFinite(number) ? Math.round(number * (COMPACT_UNITS[unit.toUpperCase()] || 1)) : null; }
const COUNT_PATTERN = String.raw`(\d{1,3}(?:[,\s]\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*([KMB])?`;
function parseBrainlyAnswerCount(source: string) {
  const text = String(source || "");
  const fromMatch = (match: RegExpMatchArray | null, src: string) => {
    if (!match) return null;
    const count = compactToNumber(match[1], match[2] || "");
    return count === null ? null : { count, approximate: Boolean(match[2]), source: src };
  };
  const tabParsed = fromMatch(text.match(new RegExp(`data-testid=["']profile_page_answers_tab["'][^>]*>\\s*answers\\s+${COUNT_PATTERN}`, "i")), "profile-tab");
  if (tabParsed) return tabParsed;
  for (const pattern of [/["'](?:answersCount|answerCount|totalAnswers)["']\s*:\s*["']?(\d+)/i, /(?:answersCount|answerCount|totalAnswers)\s*[:=]\s*["']?(\d+)/i]) {
    const match = text.match(pattern);
    if (match) return { count: Number(match[1]), approximate: false, source: "embedded-data" };
  }
  const sidebarParsed = fromMatch(text.match(new RegExp(`data-testid=["']user_info_stats_item["'][\\s\\S]*?<h2[^>]*>\\s*answers\\s*<\\/h2>[\\s\\S]*?data-testid=["']user_info_stats_item_count["'][^>]*>\\s*${COUNT_PATTERN}`, "i")), "visible-profile-stats");
  if (sidebarParsed) return sidebarParsed;
  const visible = decodeEntities(text.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ")).replace(/\u00a0/g, " ").replace(/\s+/g, " ");
  return fromMatch(visible.match(new RegExp(`\\banswers\\b\\s*[:\\-]?\\s*${COUNT_PATTERN}`, "i")), "visible-profile-stats");
}
async function fetchBrainlyCount(profileUrl: string) {
  const response = await fetch(profileUrl, { headers: { Accept: "text/html,application/xhtml+xml", "User-Agent": "BrainlyTracker/1.0 (public-profile-sync)" } });
  if (!response.ok) throw new Error(`Brainly returned HTTP ${response.status}`);
  const parsed = parseBrainlyAnswerCount(await response.text());
  if (!parsed) throw new Error("Brainly answer count was not found; the profile may require a browser or CAPTCHA.");
  return parsed;
}
async function hashToken(token: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function issueToken(slackId: string) {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const token = btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  const expiresAt = new Date(Date.now() + 30 * 60000).toISOString();
  await db(`ambassadors?slack_id=eq.${encodeURIComponent(slackId)}`, { method: "PATCH", body: JSON.stringify({ sync_token_hash: await hashToken(token), sync_token_expires_at: expiresAt, updated_at: nowIso() }) });
  return { token, expiresAt };
}
async function rowForToken(token: string) {
  if (!token) return null;
  const hash = await hashToken(token);
  const row = (await db(`ambassadors?sync_token_hash=eq.${encodeURIComponent(hash)}&select=*`))[0] || null;
  return row && row.sync_token_expires_at && Date.parse(row.sync_token_expires_at) > Date.now() ? row : null;
}
async function saveSync(row: any, url: string, count: number, name: string | null = null) {
  const syncedAt = nowIso();
  await db(`ambassadors?slack_id=eq.${encodeURIComponent(row.slack_id)}`, { method: "PATCH", body: JSON.stringify({ profile_url: url, brainly_name: name, brainly_count: count, synced_at: syncedAt, sync_error: null, sync_token_hash: null, sync_token_expires_at: null, updated_at: syncedAt }) });
  await db("brainly_syncs", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ slack_id: row.slack_id, profile_url: url, brainly_name: name, brainly_count: count, synced_at: syncedAt }) });
}
async function automaticSync() {
  const rows = await db("ambassadors?profile_url=not.is.null&select=slack_id,profile_url,brainly_name&order=slack_id&limit=500");
  const results = [];
  for (const row of rows) {
    try {
      const parsed = await fetchBrainlyCount(row.profile_url);
      await saveSync(row, row.profile_url, parsed.count, row.brainly_name || null);
      results.push({ slack_id: row.slack_id, count: parsed.count, approximate: parsed.approximate, source: parsed.source, ok: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown sync error";
      await db(`ambassadors?slack_id=eq.${encodeURIComponent(row.slack_id)}`, { method: "PATCH", body: JSON.stringify({ sync_error: message, updated_at: nowIso() }) });
      results.push({ slack_id: row.slack_id, ok: false, error: message });
    }
  }
  return { ok: true, synced: results.filter((x) => x.ok).length, failed: results.filter((x) => !x.ok).length, results };
}
async function sendSlackMessage(channel: string, text: string) {
  const response = await fetch("https://slack.com/api/chat.postMessage", { method: "POST", headers: { Authorization: `Bearer ${SLACK_BOT_TOKEN}`, "Content-Type": "application/json; charset=utf-8" }, body: JSON.stringify({ channel, text }) });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error(`Slack reminder failed: ${result.error || response.status}`);
}
async function sendReminders() {
  const rows = await db("ambassadors?profile_url=not.is.null&select=slack_id,profile_url,synced_at,last_reminder_at&order=slack_id&limit=500");
  const now = Date.now();
  const dueBefore = now - 7 * 86400000;
  const reminderAgainAfter = now - 86400000;
  const results = [];
  for (const row of rows) {
    const due = !row.synced_at || Date.parse(row.synced_at) < dueBefore;
    const canRemind = !row.last_reminder_at || Date.parse(row.last_reminder_at) < reminderAgainAfter;
    if (!due || !canRemind) continue;
    try {
      const token = await issueToken(row.slack_id);
      const link = `${PUBLIC_APP_URL}/sync?token=${encodeURIComponent(token.token)}`;
      await sendSlackMessage(row.slack_id, `Your Brainly profile is due for an automatic activity sync. The GitHub Actions browser worker will open the public profile, click Load more, and parse dated answers when Brainly allows access. If a human-verification block is present, the worker records it without bypassing the protection.`);
      await db(`ambassadors?slack_id=eq.${encodeURIComponent(row.slack_id)}`, { method: "PATCH", body: JSON.stringify({ last_reminder_at: nowIso(), updated_at: nowIso() }) });
      results.push({ slack_id: row.slack_id, reminded: true });
    } catch (error) {
      results.push({ slack_id: row.slack_id, reminded: false, error: error instanceof Error ? error.message : "Unknown reminder error" });
    }
  }
  return { ok: true, reminders: results };
}
const periods: Record<string, { days: number; label: string }> = { week: { days: 7, label: "the last 7 days" }, "2 weeks": { days: 14, label: "the last 14 days" }, month: { days: 30, label: "the last 30 days" }, "2 months": { days: 60, label: "the last 60 days" }, "3 months": { days: 90, label: "the last 90 days" } };
async function progress(days: number) {
  const end = new Date();
  const start = new Date(end.getTime() - days * 86400000);
  const rows = await db(`brainly_activities?answered_at=gte.${encodeURIComponent(start.toISOString())}&answered_at=lt.${encodeURIComponent(end.toISOString())}&select=slack_id,answered_at&order=slack_id,answered_at&limit=10000`);
  const ambassadors = await db("ambassadors?select=slack_id,brainly_name,brainly_count&limit=500");
  const profiles = new Map(ambassadors.map((row: any) => [row.slack_id, row]));
  const grouped = new Map<string, any[]>();
  for (const row of rows) grouped.set(row.slack_id, [...(grouped.get(row.slack_id) || []), row]);
  return [...grouped.entries()].map(([slack_id, activities]) => ({ slack_id, total: activities.length, has_baseline: true, brainly_name: profiles.get(slack_id)?.brainly_name || null, brainly_count: Number(profiles.get(slack_id)?.brainly_count || 0) })).sort((a, b) => b.total - a.total || b.brainly_count - a.brainly_count || a.slack_id.localeCompare(b.slack_id)).slice(0, 15);
}
function periodFor(parts: string[]) { return periods[parts.join(" ").toLowerCase()] || null; }
function ephemeral(text: string) { return { response_type: "ephemeral", text }; }
async function slackVerify(req: Request, raw: string) {
  const timestamp = req.headers.get("x-slack-request-timestamp") || "0";
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const base = `v0:${timestamp}:${raw}`;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SLACK_SIGNING_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(base));
  const expected = `v0=${[...new Uint8Array(signature)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
  return expected === req.headers.get("x-slack-signature");
}
function tutorialUrl() { return `${PUBLIC_APP_URL}/tutorial`; }
function syncPage(token: string, expiresAt: string) {
  const endpoint = `${PUBLIC_APP_URL}/api/sync`;
  const bookmarklet = `javascript:(async()=>{const t=${JSON.stringify(token)},u=location.href.split('#')[0],s=((document.body&&document.body.innerText)||document.documentElement.textContent||'').replace(/\\u00a0/g,' ').replace(/\\s+/g,' '),m=s.match(/(?:\\banswers\\b[^\\d]{0,24}([\\d][\\d,\\. ]*)|([\\d][\\d,\\. ]*)[^\\d]{0,24}\\banswers\\b)/i),f=s.match(/\\b\\d{1,3}(?:[,. ]\\d{3})+\\b|\\b\\d{4,}\\b/),raw=m?(m[1]||m[2]):f&&f[0];if(!raw){alert('Could not find an answer count on this Brainly profile. Please wait for the profile to finish loading, then try again.');return}const c=Number(raw.replace(/[ ,.]/g,''));if(!Number.isSafeInteger(c)){alert('The detected Brainly answer count was invalid.');return}const r=await fetch(${JSON.stringify(endpoint)},{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:t,profileUrl:u,count:c})});const j=await r.json();alert(j.message||j.error||'Sync complete.')})()`;
  return `<!doctype html><meta name="viewport" content="width=device-width"><title>Brainly Tracker Sync</title><style>body{font:16px system-ui;max-width:680px;margin:40px auto;padding:0 20px;line-height:1.6}a{display:inline-block;background:#4a154b;color:#fff;padding:12px 18px;border-radius:7px;text-decoration:none;font-weight:700}</style><h1>Sync your Brainly count</h1><p>Drag this button to your bookmarks bar, open your linked Brainly profile, then click the bookmarklet.</p><p><a href="${escapeHtml(bookmarklet)}">Sync to Slack</a></p><p>The helper reads only the visible answer count. It does not collect passwords, cookies, or session credentials.</p><p>This one-time link expires at ${escapeHtml(new Date(expiresAt).toLocaleString())}.</p><p><a href="${escapeHtml(tutorialUrl())}">Read the complete tutorial</a></p>`;
}
async function commandResponse(command: Record<string, string>) {
  const userId = command.user_id;
  const args = (command.text || "").trim().split(/\s+/).filter(Boolean);
  const sub = (args[0] || "").toLowerCase();
  if (sub === "help") return ephemeral(`*Brainly Tracker commands*\n\`/answers link <profile URL>\`\n\`/answers sync\`\n\`/answers week|2 weeks|month|2 months|3 months\`\n\`/answers leaderboard [period]\`\nTutorial: ${tutorialUrl()}`);
  if (sub === "tutorial") return ephemeral(`Open the Brainly Tracker tutorial: ${tutorialUrl()}`);
  if (sub === "link") {
    const url = cleanBrainlyUrl(args[1] || "");
    await db("ambassadors", { method: "POST", headers: { Prefer: "resolution=merge-duplicates" }, body: JSON.stringify({ slack_id: userId, profile_url: url, updated_at: nowIso() }) });
    return ephemeral(`Saved your Brainly profile. The automatic browser worker will open the public profile, click Load more, parse dated answers, and update your period counts.`);
  }
  if (sub === "sync") {
    if (!await userRow(userId)) throw new Error("Link your Brainly profile first with /answers link <profile URL>.");
    return ephemeral("Your profile is already queued for the next automatic browser sync. The worker will record dated answer activity when Brainly allows access.");
  }
  if (sub === "leaderboard") {
    const p = periodFor(args.slice(1)) || periods.week;
    const rows = await progress(p.days);
    if (!rows.length) return { response_type: "in_channel", text: `No parsed Brainly activity has been recorded during ${p.label} yet. Ask ambassadors to link their public profile and wait for the automatic browser sync.` };
    if (rows.length === 1 && rows[0].slack_id === userId) return { response_type: "in_channel", text: `You are currently the only ambassador with a Brainly sync during ${p.label}. Ask another ambassador to link and sync their profile.` };
    return { response_type: "in_channel", text: `*Brainly answer progress leaderboard — ${p.label}*\n${rows.map((r, i) => `${i + 1}. ${r.brainly_name ? `*${r.brainly_name}*` : `<@${r.slack_id}>`} — *${r.total.toLocaleString()}* answers in period${r.has_baseline ? "" : " (baseline needed)"}`).join("\n")}\n_Sync at the beginning and end of a period for accurate progress._` };
  }
  const p = periodFor(args);
  if (p) {
    const rows = await progress(p.days);
    const row = rows.find((r) => r.slack_id === userId);
    if (!row) return ephemeral(`No parsed Brainly activity was found for you during ${p.label}. The automatic browser worker may still be loading your profile or Brainly may require human verification.`);
    return ephemeral(`You made *${row.total.toLocaleString()}* parsed Brainly answers in ${p.label}. Current account count: *${row.brainly_count.toLocaleString()}*.`);
  }
  const row = await userRow(userId);
  if (row?.brainly_count !== null && row?.brainly_count !== undefined) return ephemeral(`Your latest synced Brainly count is *${Number(row.brainly_count).toLocaleString()}* answers.`);
  return ephemeral("No synced Brainly count yet. Use /answers link <public Brainly profile URL>.");
}

Deno.serve(async (req) => {
  try {
    const url = new URL(req.url);
    if (req.method === "GET" && url.pathname.endsWith("/healthz")) return json({ ok: true });
    if (req.method === "OPTIONS" && url.pathname.endsWith("/api/sync")) return new Response(null, { status: 204, headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type" } });
    if (req.method === "POST" && url.pathname.endsWith("/api/auto-sync")) {
      if (!AUTO_SYNC_SECRET || req.headers.get("x-auto-sync-secret") !== AUTO_SYNC_SECRET) return json({ error: "Unauthorized automatic sync request." }, 401);
      return json(await automaticSync());
    }
    if (req.method === "POST" && url.pathname.endsWith("/api/reminders")) {
      if (!AUTO_SYNC_SECRET || req.headers.get("x-auto-sync-secret") !== AUTO_SYNC_SECRET) return json({ error: "Unauthorized reminder request." }, 401);
      return json(await sendReminders());
    }
    if (req.method === "GET" && (url.pathname === "/functions/v1/brainly-tracker" || url.pathname.endsWith("/brainly-tracker/"))) return html(`<!doctype html><meta name="viewport" content="width=device-width"><title>Brainly Tracker</title><style>body{font:16px system-ui;background:#f6f4f8;color:#241b24;margin:0;line-height:1.6}.wrap{max-width:820px;margin:0 auto;padding:48px 22px}.card{background:white;border-radius:18px;padding:28px 30px;box-shadow:0 8px 30px #241b2418}h1{margin-top:0;color:#4a154b}h2{margin-bottom:8px}code{background:#f0ebf1;padding:3px 6px;border-radius:5px}a{color:#4a154b;font-weight:700}</style><div class="wrap"><div class="card"><h1>Brainly Tracker</h1><p>Track parsed Brainly answer activity with your ambassador team in Slack.</p><h2>Quick start</h2><ol><li>Run <code>/answers link &lt;your public Brainly profile URL&gt;</code> in Slack.</li><li>Wait for the scheduled GitHub Actions browser worker.</li><li>The worker opens the public profile, clicks Load more, and records dated answered activity when available.</li></ol><p>Use <code>/answers week</code>, <code>/answers month</code>, or <code>/answers leaderboard</code> to view period activity.</p><p><a href="${escapeHtml(`${PUBLIC_APP_URL}/tutorial`)}">Read the full tutorial</a></p></div></div>`);
    if (req.method === "GET" && url.pathname.endsWith("/tutorial")) return html(`<!doctype html><meta name="viewport" content="width=device-width"><title>Brainly Tracker Tutorial</title><style>body{font:16px system-ui;background:#f6f4f8;color:#241b24;margin:0;line-height:1.6}.wrap{max-width:820px;margin:0 auto;padding:48px 22px}.card{background:white;border-radius:18px;padding:28px 30px;box-shadow:0 8px 30px #241b2418}h1{margin-top:0;color:#4a154b}h2{margin-top:28px}code{background:#f0ebf1;padding:3px 6px;border-radius:5px}a{color:#4a154b;font-weight:700}</style><div class="wrap"><div class="card"><h1>Brainly Tracker tutorial</h1><p>Brainly Tracker uses a scheduled Playwright browser worker to read public profile statistics and dated answered activity.</p><h2>1. Link your profile</h2><p>In Slack, run <code>/answers link &lt;your public Brainly profile URL&gt;</code>.</p><h2>2. Let the worker parse activity</h2><p>Every six hours, GitHub Actions opens saved public profiles, clicks <b>Load more</b> when available, reads the Answers total, and stores dated activity. No manual answer count is accepted.</p><h2>3. Check your progress</h2><p>Use <code>/answers week</code>, <code>/answers 2 weeks</code>, <code>/answers month</code>, <code>/answers 2 months</code>, or <code>/answers 3 months</code>. Use <code>/answers leaderboard</code> to compare the team.</p><h2>Privacy and limits</h2><p>The worker does not request Brainly passwords, cookies, or session tokens. CAPTCHA and human-verification challenges are recorded as errors and are never bypassed.</p><p><a href="${escapeHtml(PUBLIC_APP_URL)}">Back to dashboard</a></p></div></div>`);
    if (req.method === "GET" && url.pathname.endsWith("/sync")) {
      const row = await rowForToken(url.searchParams.get("token") || "");
      return row ? html(syncPage(url.searchParams.get("token")!, row.sync_token_expires_at)) : html("This sync link is invalid or expired. Run /answers sync again in Slack.", 410);
    }
    if (req.method === "POST" && url.pathname.endsWith("/api/sync")) {
      const body = await req.json();
      const row = await rowForToken(body.token);
      if (!row) return json({ error: "This sync link is invalid or expired. Run /answers sync again in Slack." }, 410, { "Access-Control-Allow-Origin": "*" });
      const profileUrl = cleanBrainlyUrl(body.profileUrl);
      if (profileUrl !== row.profile_url) return json({ error: "This profile does not match the profile linked to your Slack account." }, 400, { "Access-Control-Allow-Origin": "*" });
      if (!Number.isSafeInteger(body.count) || body.count < 0) return json({ error: "The answer count must be a non-negative integer." }, 400, { "Access-Control-Allow-Origin": "*" });
      await saveSync(row, profileUrl, body.count, typeof body.name === "string" ? body.name.slice(0, 100) : null);
      return json({ ok: true, message: `Synced ${Number(body.count).toLocaleString()} Brainly answers to Slack.` }, 200, { "Access-Control-Allow-Origin": "*" });
    }
    if (req.method === "POST") {
      const raw = await req.text();
      if (!await slackVerify(req, raw)) return json({ error: "Invalid Slack signature." }, 401);
      const params = new URLSearchParams(raw);
      const command = Object.fromEntries(params.entries());
      return json(await commandResponse(command));
    }
    return json({ error: "Not found" }, 404);
  } catch (error) {
    return json(ephemeral(`Could not process that request: ${error instanceof Error ? error.message : "unknown error"}`), 200);
  }
});
