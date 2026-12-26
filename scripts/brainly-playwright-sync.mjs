import { chromium } from "playwright";
import { createHash } from "node:crypto";

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!SUPABASE_URL || !SERVICE_KEY) throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required.");
const REST = `${SUPABASE_URL.replace(/\/$/, "")}/rest/v1`;
const headers = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json" };

async function db(path, init = {}) {
  const response = await fetch(`${REST}/${path}`, { ...init, headers: { ...headers, ...(init.headers || {}) } });
  const text = await response.text();
  if (!response.ok) throw new Error(`Supabase ${response.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

function parseCount(text) {
  const exact = text.match(/["'](?:answersCount|answerCount|totalAnswers)["']\s*:\s*["']?(\d+)/i);
  if (exact) return { count: Number(exact[1]), approximate: false };
  const visible = text.replace(/\u00a0/g, " ").replace(/\s+/g, " ");
  const match = visible.match(/\bAnswers\b\s*[:\-]?\s*([\d][\d,\. ]*)\s*([KMB])?\b/i) || visible.match(/([\d][\d,\. ]*)\s*([KMB])?\s*\bAnswers\b/i);
  if (!match) return null;
  const unit = { K: 1_000, M: 1_000_000, B: 1_000_000_000 }[String(match[2] || "").toUpperCase()] || 1;
  return { count: Math.round(Number(match[1].replace(/[ ,]/g, "")) * unit), approximate: Boolean(match[2]) };
}

function parseAnsweredAt(text, now = new Date()) {
  const value = text.toLowerCase();
  if (/just now|today/.test(value)) return now.toISOString();
  if (/yesterday/.test(value)) return new Date(now - 86400000).toISOString();
  const relative = value.match(/(\d+)\s+(minute|hour|day|week|month)s?\s+ago/);
  if (relative) {
    const units = { minute: 60000, hour: 3600000, day: 86400000, week: 604800000, month: 2592000000 };
    return new Date(now.getTime() - Number(relative[1]) * units[relative[2]]).toISOString();
  }
  const absolute = text.match(/\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2}(?:,\s*\d{4})?/i);
  if (absolute) {
    const parsed = new Date(absolute[0]);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return null;
}

async function clickShowMore(page) {
  for (let i = 0; i < 20; i += 1) {
    const buttons = page.locator('button, a').filter({ hasText: /show more/i });
    const count = await buttons.count();
    if (!count) break;
    try {
      await buttons.first().click({ timeout: 2500 });
      await page.waitForTimeout(700);
    } catch {
      break;
    }
  }
}

async function extractActivities(page) {
  return page.evaluate(() => {
    const datePattern = /(just now|today|yesterday|\d+\s+(?:minute|minutes|hour|hours|day|days|week|weeks|month|months)\s+ago|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2}(?:,\s*\d{4})?)/i;
    const seen = new Set();
    const items = [];
    for (const element of document.querySelectorAll('article, [role="article"], main div')) {
      const text = (element.innerText || "").replace(/\s+/g, " ").trim();
      if (text.length < 30 || text.length > 1800 || !/\banswered\b/i.test(text)) continue;
      const date = text.match(datePattern)?.[0];
      if (!date) continue;
      const key = text.slice(0, 500);
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({ text: text.slice(0, 1800), dateText: date });
    }
    return items;
  });
}

async function syncProfile(browser, row) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  try {
    await page.goto(row.profile_url, { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForTimeout(2500);
    const initialText = await page.locator("body").innerText().catch(() => "");
    if (/captcha|are you human|verify you are human|security challenge|access denied/i.test(initialText)) throw new Error("Brainly requires human verification or blocked automated access.");
    await clickShowMore(page);
    const html = await page.content();
    const bodyText = await page.locator("body").innerText();
    const parsed = parseCount(`${html}\n${bodyText}`);
    if (!parsed) throw new Error("The Answers statistic was not found after loading the profile.");
    const activities = (await extractActivities(page)).map((item) => ({ ...item, answeredAt: parseAnsweredAt(item.dateText) })).filter((item) => item.answeredAt);
    const capturedAt = new Date().toISOString();
    await db(`ambassadors?slack_id=eq.${encodeURIComponent(row.slack_id)}`, { method: "PATCH", body: JSON.stringify({ brainly_count: parsed.count, synced_at: capturedAt, sync_error: null, updated_at: capturedAt }) });
    if (activities.length) {
      const payload = activities.map((item) => ({ slack_id: row.slack_id, profile_url: row.profile_url, activity_key: createHash("sha256").update(`${row.profile_url}|${item.text}`).digest("hex"), answered_at: item.answeredAt, activity_text: item.text.slice(0, 1000), captured_at: capturedAt }));
      await db("brainly_activities", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify(payload) });
    }
    return { slack_id: row.slack_id, count: parsed.count, approximate: parsed.approximate, activities: activities.length, ok: true };
  } finally {
    await page.close();
  }
}

const rows = await db("ambassadors?profile_url=not.is.null&select=slack_id,profile_url&order=slack_id&limit=500");
const browser = await chromium.launch({ headless: true });
const results = [];
for (const row of rows) {
  try {
    results.push(await syncProfile(browser, row));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown browser sync error";
    await db(`ambassadors?slack_id=eq.${encodeURIComponent(row.slack_id)}`, { method: "PATCH", body: JSON.stringify({ sync_error: message, updated_at: new Date().toISOString() }) }).catch(() => {});
    results.push({ slack_id: row.slack_id, ok: false, error: message });
  }
}
await browser.close();
console.log(JSON.stringify({ ok: true, synced: results.filter((row) => row.ok).length, failed: results.filter((row) => !row.ok).length, results }, null, 2));
