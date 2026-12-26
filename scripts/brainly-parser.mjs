const COMPACT_UNITS = { K: 1_000, M: 1_000_000, B: 1_000_000_000 };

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

export function parseBrainlyAnswerCount(html) {
  const exactPatterns = [
    /["'](?:answersCount|answerCount|totalAnswers)["']\s*:\s*["']?(\d+)/i,
    /(?:answersCount|answerCount|totalAnswers)\s*[:=]\s*["']?(\d+)/i,
  ];
  for (const pattern of exactPatterns) {
    const match = html.match(pattern);
    if (match) return { count: Number(match[1]), approximate: false, source: "embedded-data" };
  }

  const visible = decodeEntities(html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " "))
    .replace(/\u00a0/g, " ").replace(/\s+/g, " ");
  const labelPattern = /\bAnswers\b\s*[:\-]?\s*([\d][\d,\. ]*)\s*([KMB])?\b/i;
  const reversePattern = /([\d][\d,\. ]*)\s*([KMB])?\s*\bAnswers\b/i;
  const match = visible.match(labelPattern) || visible.match(reversePattern);
  if (!match) return null;
  const count = compactToNumber(match[1], match[2] || "");
  if (count === null) return null;
  return { count, approximate: Boolean(match[2]), source: "visible-profile-stats" };
}

export function parseBrainlyProfile(html) {
  const answerCount = parseBrainlyAnswerCount(html);
  if (!answerCount) throw new Error("Brainly answer count was not found in the public profile response.");
  return answerCount;
}
