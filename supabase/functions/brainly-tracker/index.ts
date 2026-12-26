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
function parseAnsweredAt(text: unknown, now = new Date()) {
  if (!text) return null;
  const value = String(text).toLowerCase();
  if (/just now/.test(value)) return now.toISOString();
  if (/yesterday/.test(value)) return new Date(now.getTime() - 86_400_000).toISOString();
  if (/\btoday\b/.test(value)) return now.toISOString();
  const units: Record<string, number> = { second: 1_000, minute: 60_000, hour: 3_600_000, day: 86_400_000, week: 604_800_000, month: 2_592_000_000 };
  const numeric = value.match(/(\d+)\s+(second|minute|hour|day|week|month)s?\s+ago/);
  if (numeric) return new Date(now.getTime() - Number(numeric[1]) * units[numeric[2]]).toISOString();
  const worded = value.match(/\ban?\s+(second|minute|hour|day|week|month)\s+ago\b/);
  if (worded) return new Date(now.getTime() - units[worded[1]]).toISOString();
  const absoluteText = String(text);
  const absolute = absoluteText.match(/\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2}(?:,\s*\d{4})?\b/i) || absoluteText.match(/\b\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*(?:\s*,?\s*\d{4})?\b/i);
  if (absolute) {
    const parsedDate = new Date(absolute[0]);
    if (!Number.isNaN(parsedDate.getTime())) {
      if (!/\d{4}/.test(absolute[0])) {
        parsedDate.setFullYear(now.getFullYear());
        if (parsedDate.getTime() > now.getTime()) parsedDate.setFullYear(now.getFullYear() - 1);
      }
      return parsedDate.toISOString();
    }
  }
  return null;
}
async function hashText(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function saveActivities(row: any, profileUrl: string, activities: unknown, capturedAt: string) {
  if (!Array.isArray(activities) || !activities.length) return 0;
  const seen = new Set<string>();
  const payload: any[] = [];
  for (const item of activities.slice(0, 200)) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const dateText = typeof record.dateText === "string" ? record.dateText : "";
    const questionId = typeof record.questionId === "string" && /^\d+$/.test(record.questionId) ? record.questionId : null;
    const answeredAt = parseAnsweredAt(dateText);
    if (!answeredAt) continue;
    const activityText = typeof record.text === "string" ? record.text.replace(/\s+/g, " ").trim().slice(0, 1000) : "";
    const dedupeKey = questionId ? `q:${questionId}` : `t:${await hashText(activityText.slice(0, 500))}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    payload.push({
      slack_id: row.slack_id,
      profile_url: profileUrl,
      activity_key: await hashText(`${profileUrl}|${dedupeKey}`),
      answered_at: answeredAt,
      activity_text: activityText,
      captured_at: capturedAt,
    });
  }
  if (!payload.length) return 0;
  await db("brainly_activities?on_conflict=slack_id,activity_key", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify(payload),
  });
  return payload.length;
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
      await sendSlackMessage(row.slack_id, `Your Brainly profile is due for a sync. The automatic worker updates Supabase when Brainly allows access. If it is blocked, open this one-time link, drag the bookmarklet to your bookmarks bar, then click it on your loaded Brainly profile to push the count and dated answers to Supabase: ${link} Phone, PC, and Slack all read the same Supabase row.`);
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
function syncPage(row: any, token: string, expiresAt: string) {
  const countText = row?.brainly_count === null || row?.brainly_count === undefined ? "No synced count yet." : `Latest synced count: ${Number(row.brainly_count).toLocaleString()} answers.`;
  const syncedText = row?.synced_at ? `Last synced ${escapeHtml(new Date(row.synced_at).toLocaleString())}.` : "Not synced yet.";
  const errorText = row?.sync_error ? `<p style="color:#8a1c1c">Last sync error: ${escapeHtml(row.sync_error)}</p>` : "";
  const endpoint = `${PUBLIC_APP_URL}/api/sync`;
  const bookmarklet = `javascript:(async()=>{const t=${JSON.stringify(token)},u=location.href.split('#')[0],s=((document.body&&document.body.innerText)||document.documentElement.textContent||'').replace(/\u00a0/g,' ').replace(/\s+/g,' '),tab=(document.querySelector('[data-testid="profile_page_answers_tab"]')?.textContent||'').replace(/\s+/g,' ').trim(),tm=tab.match(/answers\s+([\d][\d,. ]*?)\s*([KMB])?$/i),raw=tm?tm[1]:null,acts=[];document.querySelectorAll('[data-testid="user_profile_content_list_item"]').forEach(c=>{const h=c.querySelector('[data-testid="user_profile_content_header"]');if(!h)return;const x=(c.innerText||'').replace(/\s+/g,' ').trim();if(!/\banswered\b/i.test(x))return;const a=h.querySelector('a[data-testid="user_profile_content_header_question_link"]'),href=a?.getAttribute('href')||'',qm=href.match(/\/question\/(\d+)/),dm=x.match(/(just now|yesterday|today|an?\s+(?:seconds?|minutes?|hours?|days?|weeks?|months?)\s+ago|\d+\s+(?:seconds?|minutes?|hours?|days?|weeks?|months?)\s+ago)/i);if(dm||qm)acts.push({text:x.slice(0,1800),dateText:dm?dm[0]:null,questionId:qm?qm[1]:null})});let count=null,approximate=false;if(raw){const rm=raw.trim().match(/^([\d][\d,. ]*?)\s*([KMB])?$/i);if(rm){const n=Number(rm[1].replace(/[,. ]/g,''));const mult=rm[2]?{K:1e3,M:1e6,B:1e9}[rm[2].toUpperCase()]:1;if(Number.isFinite(n)){count=Math.round(n*mult);approximate=Boolean(rm[2])}}}if(count===null){const m=s.match(/\banswers\b\s*[:\-]?\s*([\d][\d,. ]*)\s*([KMB])?\b/i);if(m){const n=Number(m[1].replace(/[,. ]/g,''));const mult=m[2]?{K:1e3,M:1e6,B:1e9}[m[2].toUpperCase()]:1;if(Number.isFinite(n)){count=Math.round(n*mult);approximate=Boolean(m[2])}}}if(count===null||!Number.isSafeInteger(count)){alert('Could not find an exact Answers count on this page. Wait for your profile to finish loading, then click the bookmarklet again.');return}const r=await fetch(${JSON.stringify(endpoint)},{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:t,profileUrl:u,count,approximate,activities:acts})});const j=await r.json().catch(()=>({}));alert(j.message||j.error||'Sync complete.')})()`;
  return `<!doctype html><meta name="viewport" content="width=device-width"><title>Brainly Tracker Sync</title><style>body{font:16px system-ui;max-width:680px;margin:40px auto;padding:0 20px;line-height:1.6;background:#f6f4f8;color:#241b24}.card{background:#fff;border-radius:18px;padding:28px 30px;box-shadow:0 8px 30px #241b2418}h1{margin-top:0;color:#4a154b}a{color:#4a154b;font-weight:700}a.btn{display:inline-block;background:#4a154b;color:#fff;padding:12px 18px;border-radius:7px;text-decoration:none}.note{background:#f0ebf1;border-radius:10px;padding:12px 16px}</style><div class="card"><h1>Brainly sync status</h1><p>${countText}</p><p>${syncedText}</p>${errorText}<p>Counts are read from Supabase on every device. The automatic browser worker syncs your linked public profile every six hours. When Brainly blocks the worker, use the bookmarklet below from your own signed-in browser instead. It reads the visible Answers total and dated activity on the page, then posts them to Supabase with this one-time token. No service-role key is ever placed in browser code.</p><h2>Push stats from your browser</h2><ol><li>Drag the button below to your bookmarks bar.</li><li>Open your linked Brainly profile and wait until it fully loads.</li><li>Click the bookmarklet. It sends the count and visible dated answers to Supabase, and the token is then cleared server-side.</li></ol><p><a class="btn" href="${escapeHtml(bookmarklet)}">Sync to Supabase</a></p><p class="note">This one-time link expires at ${escapeHtml(new Date(expiresAt).toLocaleString())}. It reads only the visible page. It does not collect passwords, cookies, session tokens, or private credentials, and it cannot change any other ambassador's row.</p><p><a href="${escapeHtml(tutorialUrl())}">Read the complete tutorial</a></p></div>`;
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
    const issued = await issueToken(userId);
    const link = `${PUBLIC_APP_URL}/sync?token=${encodeURIComponent(issued.token)}`;
    return ephemeral(`Open this one-time link (expires ${new Date(issued.expiresAt).toLocaleString()}), drag the bookmarklet to your bookmarks bar, then click it on your loaded Brainly profile to push your count and dated answers to Supabase: ${link} The automatic worker also keeps syncing on its schedule, and phone, PC, and Slack all read the same Supabase row.`);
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
    if (req.method === "GET" && url.pathname.endsWith("/tutorial")) return html(`<!doctype html><meta name="viewport" content="width=device-width"><title>Brainly Tracker Tutorial</title><style>body{font:16px system-ui;background:#f6f4f8;color:#241b24;margin:0;line-height:1.6}.wrap{max-width:820px;margin:0 auto;padding:48px 22px}.card{background:white;border-radius:18px;padding:28px 30px;box-shadow:0 8px 30px #241b2418}h1{margin-top:0;color:#4a154b}h2{margin-top:28px}code{background:#f0ebf1;padding:3px 6px;border-radius:5px}a{color:#4a154b;font-weight:700}</style><div class="wrap"><div class="card"><h1>Brainly Tracker tutorial</h1><p>Brainly Tracker uses a scheduled Playwright browser worker to read public profile statistics and dated answered activity.</p><h2>1. Link your profile</h2><p>In Slack, run <code>/answers link &lt;your public Brainly profile URL&gt;</code>.</p><h2>2. Let the worker parse activity</h2><p>Every six hours, GitHub Actions opens saved public profiles, clicks <b>Load more</b> when available, reads the Answers total, and stores dated activity. If the worker is blocked, use the token bookmarklet from your own browser instead. No count is typed in by hand.</p><h2>3. Check your progress</h2><p>Use <code>/answers week</code>, <code>/answers 2 weeks</code>, <code>/answers month</code>, <code>/answers 2 months</code>, or <code>/answers 3 months</code>. Use <code>/answers leaderboard</code> to compare the team.</p><h2>Privacy and limits</h2><p>The worker does not request Brainly passwords, cookies, or session tokens. CAPTCHA and human-verification challenges are recorded as errors and are never bypassed.</p><p><a href="${escapeHtml(PUBLIC_APP_URL)}">Back to dashboard</a></p></div></div>`);
    if (req.method === "GET" && url.pathname.endsWith("/sync")) {
      const row = await rowForToken(url.searchParams.get("token") || "");
      return row ? html(syncPage(row, url.searchParams.get("token")!, row.sync_token_expires_at)) : html("This sync link is invalid or expired. Run /answers sync again in Slack.", 410);
    }
    if (req.method === "POST" && url.pathname.endsWith("/api/sync")) {
      const cors = { "Access-Control-Allow-Origin": "*" };
      const body = await req.json().catch(() => null);
      if (!body || typeof body !== "object") return json({ error: "Invalid sync request." }, 400, cors);
      const row = await rowForToken(typeof body.token === "string" ? body.token : "");
      if (!row) return json({ error: "This sync link is invalid or expired. Run /answers sync again in Slack." }, 410, cors);
      const normalizeProfile = (value: string) => value.replace(/\/$/, "").replace(/\/answers$/, "");
      const profileUrl = normalizeProfile(cleanBrainlyUrl(typeof body.profileUrl === "string" ? body.profileUrl : ""));
      if (!row.profile_url || profileUrl !== normalizeProfile(row.profile_url)) return json({ error: "This profile does not match the profile linked to your Slack account." }, 400, cors);
      if (!Number.isSafeInteger(body.count) || body.count < 0) return json({ error: "The answer count must be a non-negative integer." }, 400, cors);
      const capturedAt = nowIso();
      await saveSync(row, profileUrl, body.count, typeof body.name === "string" ? body.name.slice(0, 100) : null);
      const savedActivities = await saveActivities(row, profileUrl, body.activities, capturedAt).catch(() => 0);
      return json({ ok: true, message: `Synced ${Number(body.count).toLocaleString()} Brainly answers to Supabase${savedActivities ? ` with ${savedActivities} dated activities` : ""}. Phone, PC, and Slack now read the same count.` }, 200, cors);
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
