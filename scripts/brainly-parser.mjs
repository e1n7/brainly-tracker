const COMPACT_UNITS = { K: 1_000, M: 1_000_000, B: 1_000_000_000 };
const COUNT_PATTERN = String.raw`(\d{1,3}(?:[,\s]\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*([KMB])?`;

function decodeEntities(value) {
  return value
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
}

function compactToNumber(raw, unit = "") {
  const normalized = raw.replace(/\s/g, "").replace(/,/g, "");
  const number = Number(normalized);
  if (!Number.isFinite(number)) return null;
  return Math.round(number * (COMPACT_UNITS[unit.toUpperCase()] || 1));
}

function countFromMatch(match, source) {
  if (!match) return null;
  const count = compactToNumber(match[1], match[2] || "");
  if (count === null) return null;
  return { count, approximate: Boolean(match[2]), source };
}

export function parseBrainlyAnswerCount(source) {
  if (!source) return null;
  const text = String(source);

  // 1. Exact profile tab, e.g. <h2 data-testid="profile_page_answers_tab">answers 18,861</h2>.
  //    This is preferred over the rounded sidebar value and over per-subject counts.
  const tabMatch = text.match(new RegExp(`data-testid=["']profile_page_answers_tab["'][^>]*>\\s*answers\\s+${COUNT_PATTERN}`, "i"));
  const tabParsed = countFromMatch(tabMatch, "profile-tab");
  if (tabParsed) return tabParsed;

  // 2. Exact embedded data when Brainly ships it.
  const exactPatterns = [
    /["'](?:answersCount|answerCount|totalAnswers)["']\s*:\s*["']?(\d+)/i,
    /(?:answersCount|answerCount|totalAnswers)\s*[:=]\s*["']?(\d+)/i,
  ];
  for (const pattern of exactPatterns) {
    const match = text.match(pattern);
    if (match) return { count: Number(match[1]), approximate: false, source: "embedded-data" };
  }

  // 3. Sidebar stat block, e.g. label "answers" followed by count "18.9K".
  const sidebarMatch = text.match(
    new RegExp(
      `data-testid=["']user_info_stats_item["'][\\s\\S]*?<h2[^>]*>\\s*answers\\s*<\\/h2>[\\s\\S]*?data-testid=["']user_info_stats_item_count["'][^>]*>\\s*${COUNT_PATTERN}`,
      "i",
    ),
  );
  const sidebarParsed = countFromMatch(sidebarMatch, "visible-profile-stats");
  if (sidebarParsed) return sidebarParsed;

  // 4. Visible-text fallback. Only the forward "Answers <number>" form is used.
  //    The reverse form ("6,053 Answers") is intentionally avoided because the
  //    profile also lists per-subject counts in that form, for example
  //    "Filipino 6,053 Answers", which must never be taken as the total.
  const visible = decodeEntities(
    text
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ");
  const forwardMatch = visible.match(new RegExp(`\\banswers\\b\\s*[:\\-]?\\s*${COUNT_PATTERN}`, "i"));
  return countFromMatch(forwardMatch, "visible-profile-stats");
}

export function parseBrainlyProfile(html) {
  const answerCount = parseBrainlyAnswerCount(html);
  if (!answerCount) throw new Error("Brainly answer count was not found in the public profile response.");
  return answerCount;
}

export function isBrainlyBlockedPage(source) {
  if (!source) return false;
  const visible = String(source)
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");
  return /just a moment|performing security verification|security verification|checking your browser|verify you are (?:a\s+)?human|are you (?:a\s+)?human|please complete (?:the\s+)?captcha|access denied|\bcaptcha\b/i.test(visible);
}

export function parseAnsweredAt(text, now = new Date()) {
  if (!text) return null;
  const value = String(text).toLowerCase();

  if (/just now/.test(value)) return now.toISOString();
  if (/yesterday/.test(value)) return new Date(now.getTime() - 86_400_000).toISOString();
  if (/\btoday\b/.test(value)) return now.toISOString();

  const units = { second: 1_000, minute: 60_000, hour: 3_600_000, day: 86_400_000, week: 604_800_000, month: 2_592_000_000 };
  const numeric = value.match(/(\d+)\s+(second|minute|hour|day|week|month)s?\s+ago/);
  if (numeric) return new Date(now.getTime() - Number(numeric[1]) * units[numeric[2]]).toISOString();

  const worded = value.match(/\ban?\s+(second|minute|hour|day|week|month)\s+ago\b/);
  if (worded) return new Date(now.getTime() - units[worded[1]]).toISOString();

  const absoluteText = String(text);
  const absolute =
    absoluteText.match(/\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2}(?:,\s*\d{4})?\b/i) ||
    absoluteText.match(/\b\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*(?:\s*,?\s*\d{4})?\b/i);
  if (absolute) {
    const parsed = new Date(absolute[0]);
    if (!Number.isNaN(parsed.getTime())) {
      if (!/\d{4}/.test(absolute[0])) {
        parsed.setFullYear(now.getFullYear());
        if (parsed.getTime() > now.getTime()) parsed.setFullYear(now.getFullYear() - 1);
      }
      return parsed.toISOString();
    }
  }
  return null;
}
