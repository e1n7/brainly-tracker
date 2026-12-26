import { chromium } from "playwright";
import { createHash } from "node:crypto";
import { parseBrainlyAnswerCount, parseAnsweredAt, isBrainlyBlockedPage } from "./brainly-parser.mjs";

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!SUPABASE_URL || !SERVICE_KEY) throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required.");
const REST = `${SUPABASE_URL.replace(/\/$/, "")}/rest/v1`;
const headers = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json" };

const NAV_TIMEOUT_MS = 60_000;
const CONTENT_WAIT_MS = 30_000;
const MAX_LOAD_MORE_CLICKS = 12;
const MIN_AGE_DAYS = 90;

async function db(path, init = {}) {
  const response = await fetch(`${REST}/${path}`, { ...init, headers: { ...headers, ...(init.headers || {}) } });
  const text = await response.text();
  if (!response.ok) throw new Error(`Supabase ${response.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

async function assertNotBlocked(page) {
  const text = await page.locator("body").innerText().catch(() => "");
  const html = await page.content().catch(() => "");
  const title = await page.title().catch(() => "");
  if (isBrainlyBlockedPage(`${title}\n${text}\n${html}`)) {
    throw new Error("Brainly requires human verification or blocked automated access.");
  }
  return text;
}

async function isBlocked(page) {
  const text = await page.locator("body").innerText().catch(() => "");
  const html = await page.content().catch(() => "");
  const title = await page.title().catch(() => "");
  return isBrainlyBlockedPage(`${title}\n${text}\n${html}`);
}

async function waitForProfileContent(page) {
  const deadline = Date.now() + CONTENT_WAIT_MS;
  while (Date.now() < deadline) {
    // Tolerate a transient Cloudflare interstitial ("Just a moment...") that
    // clears on its own after a few seconds, as seen in manual browser checks.
    // Only fail if we are still blocked once the full wait window expires.
    if (await isBlocked(page)) {
      await page.waitForTimeout(1_000);
      continue;
    }
    const hasStats = await page
      .locator('[data-testid="profile_page_answers_tab"], [data-testid="user_info_stats_item_count"]')
      .first()
      .isVisible()
      .catch(() => false);
    if (hasStats) return;
    await page.waitForTimeout(1_000);
  }
  await assertNotBlocked(page);
  throw new Error("Brainly profile content did not finish loading within 30 seconds.");
}

async function clickLoadMore(page) {
  for (let click = 0; click < MAX_LOAD_MORE_CLICKS; click += 1) {
    await assertNotBlocked(page);
    const before = await page.locator('[data-testid="user_profile_content_list_item"]').count().catch(() => 0);
    const button = page.locator('[data-testid="user_profile_load_more_button"]').first();
    const visible = await button.isVisible().catch(() => false);
    if (!visible) return;
    try {
      await button.scrollIntoViewIfNeeded({ timeout: 3_000 });
      await button.click({ timeout: 5_000 });
    } catch {
      return;
    }
    try {
      await page.waitForFunction(
        (previous) => document.querySelectorAll('[data-testid="user_profile_content_list_item"]').length > previous,
        before,
        { timeout: 10_000 },
      );
    } catch {
      return;
    }
    await assertNotBlocked(page);
    const after = await page.locator('[data-testid="user_profile_content_list_item"]').count().catch(() => 0);
    if (after <= before) return;
    const oldest = await oldestActivityAgeDays(page);
    if (oldest !== null && oldest > MIN_AGE_DAYS) return;
  }
}

async function oldestActivityAgeDays(page) {
  const items = await extractActivities(page);
  if (!items.length) return null;
  const now = Date.now();
  let oldest = null;
  for (const item of items) {
    const at = Date.parse(item.answeredAt);
    if (Number.isNaN(at)) continue;
    const age = (now - at) / 86_400_000;
    if (oldest === null || age > oldest) oldest = age;
  }
  return oldest;
}

async function extractActivities(page) {
  const rawItems = await page.evaluate(() => {
    const datePattern = /(just now|yesterday|today|an?\s+(?:seconds?|minutes?|hours?|days?|weeks?|months?)\s+ago|\d+\s+(?:seconds?|minutes?|hours?|days?|weeks?|months?)\s+ago)/i;
    const items = [];
    const cards = document.querySelectorAll('[data-testid="user_profile_content_list_item"]');
    for (const card of cards) {
      const header = card.querySelector('[data-testid="user_profile_content_header"]');
      if (!header) continue;
      const text = (card.innerText || "").replace(/\s+/g, " ").trim();
      if (!/\banswered\b/i.test(text)) continue;
      const link = header.querySelector('a[data-testid="user_profile_content_header_question_link"]');
      const href = link?.getAttribute("href") || "";
      const questionId = href.match(/\/question\/(\d+)/)?.[1] || null;
      const dateText = text.match(datePattern)?.[0] || null;
      if (!dateText && !questionId) continue;
      items.push({ text: text.slice(0, 1800), dateText, questionId, href });
    }
    return items;
  });

  const seen = new Set();
  const activities = [];
  for (const item of rawItems) {
    const answeredAt = item.dateText ? parseAnsweredAt(item.dateText) : null;
    const dedupeKey = item.questionId ? `q:${item.questionId}` : `t:${createHash("sha256").update(item.text.slice(0, 500)).digest("hex")}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    activities.push({ ...item, answeredAt, dedupeKey });
  }
  return activities;
}

function answersUrl(profileUrl) {
  const url = new URL(profileUrl);
  if (!url.pathname.endsWith("/answers")) url.pathname = `${url.pathname.replace(/\/$/, "")}/answers`;
  return url.toString();
}

async function syncProfile(browser, row) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  try {
    await page.goto(answersUrl(row.profile_url), { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT_MS });
    await waitForProfileContent(page);
    await clickLoadMore(page);
    await assertNotBlocked(page);

    const html = await page.content();
    const bodyText = await page.locator("body").innerText().catch(() => "");
    const parsed = parseBrainlyAnswerCount(`${html}\n${bodyText}`);
    if (!parsed) throw new Error("The Answers statistic was not found after loading the profile.");

    const extracted = await extractActivities(page);
    const activities = extracted.filter((item) => item.answeredAt);
    const capturedAt = new Date().toISOString();
    await db(`ambassadors?slack_id=eq.${encodeURIComponent(row.slack_id)}`, {
      method: "PATCH",
      body: JSON.stringify({ brainly_count: parsed.count, synced_at: capturedAt, sync_error: null, updated_at: capturedAt }),
    });

    let saved = 0;
    if (activities.length) {
      const payload = activities.map((item) => ({
        slack_id: row.slack_id,
        profile_url: row.profile_url,
        activity_key: createHash("sha256").update(`${row.profile_url}|${item.dedupeKey}`).digest("hex"),
        answered_at: item.answeredAt,
        activity_text: item.text.slice(0, 1000),
        captured_at: capturedAt,
      }));
      await db("brainly_activities?on_conflict=slack_id,activity_key", {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify(payload),
      });
      saved = activities.length;
    }

    return {
      slack_id: row.slack_id,
      count: parsed.count,
      approximate: parsed.approximate,
      source: parsed.source,
      activities: saved,
      activities_seen: extracted.length,
      activities_without_date: extracted.length - activities.length,
      ok: true,
    };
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
    await db(`ambassadors?slack_id=eq.${encodeURIComponent(row.slack_id)}`, {
      method: "PATCH",
      body: JSON.stringify({ sync_error: message, updated_at: new Date().toISOString() }),
    }).catch(() => {});
    results.push({ slack_id: row.slack_id, ok: false, error: message });
  }
}
await browser.close();
console.log(JSON.stringify({ ok: true, synced: results.filter((row) => row.ok).length, failed: results.filter((row) => !row.ok).length, results }, null, 2));
