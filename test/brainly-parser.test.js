import test from "node:test";
import assert from "node:assert/strict";
import { parseBrainlyAnswerCount, parseAnsweredAt, isBrainlyBlockedPage } from "../scripts/brainly-parser.mjs";

test("parses the Brainly profile layout shown in the dashboard", () => {
  const html = '<div class="stat"><span>Answers</span><strong>18.9K</strong></div>';
  assert.deepEqual(parseBrainlyAnswerCount(html), { count: 18900, approximate: true, source: "visible-profile-stats" });
});

test("prefers an exact embedded answer count over rounded UI text", () => {
  const html = '<script>window.__PROFILE__={"answersCount":18858}</script><span>Answers</span><strong>18.9K</strong>';
  assert.deepEqual(parseBrainlyAnswerCount(html), { count: 18858, approximate: false, source: "embedded-data" });
});

test("parses comma-separated exact visible values", () => {
  assert.equal(parseBrainlyAnswerCount("<span>Answers</span><strong>18,858</strong>").count, 18858);
});

test("prefers the exact answers tab over the rounded sidebar value", () => {
  const html =
    '<h2 data-testid="profile_page_answers_tab" role="button">answers 18,861</h2>' +
    '<div data-testid="user_info_stats_item"><h2>answers</h2><div data-testid="user_info_stats_item_count">18.9K</div></div>';
  assert.deepEqual(parseBrainlyAnswerCount(html), { count: 18861, approximate: false, source: "profile-tab" });
});

test("does not mistake a per-subject count for the profile total", () => {
  const html =
    '<h2 data-testid="profile_page_answers_tab">answers 18,861</h2>' +
    "<div>Filipino</div><div>6,053 Answers (15 Brainliest)</div>";
  assert.equal(parseBrainlyAnswerCount(html).count, 18861);
});

test("falls back to the sidebar stat when the tab is absent", () => {
  const html =
    '<div data-testid="user_info_stats_item"><div><h2>answers</h2></div>' +
    '<div data-testid="user_info_stats_item_count">18.9K</div></div>' +
    "<div>Filipino 6,053 Answers</div>";
  assert.deepEqual(parseBrainlyAnswerCount(html), { count: 18900, approximate: true, source: "visible-profile-stats" });
});

test("ignores the reverse per-subject form in the visible fallback", () => {
  const html = "<div>Filipino</div><div>6,053 Answers (15 Brainliest)</div><div>Answers 18,861 Questions 0</div>";
  assert.equal(parseBrainlyAnswerCount(html).count, 18861);
});

test("detects Cloudflare verification pages as blocked", () => {
  assert.equal(isBrainlyBlockedPage("Just a moment... Performing security verification This website uses a security service"), true);
  assert.equal(isBrainlyBlockedPage('<html><body><h1>Just a moment...</h1></body></html>'), true);
  assert.equal(isBrainlyBlockedPage("Answers 18,861 Sefton answered a question 1 hour ago"), false);
});

test("parses relative answered dates", () => {
  const now = new Date("2026-12-26T10:00:00.000Z");
  assert.equal(parseAnsweredAt("1 hour ago", now), "2026-12-26T09:00:00.000Z");
  assert.equal(parseAnsweredAt("23 hours ago", now), "2026-12-25T11:00:00.000Z");
  assert.equal(parseAnsweredAt("2 days ago", now), "2026-12-24T10:00:00.000Z");
  assert.equal(parseAnsweredAt("a day ago", now), "2026-12-25T10:00:00.000Z");
  assert.equal(parseAnsweredAt("just now", now), "2026-12-26T10:00:00.000Z");
  assert.equal(parseAnsweredAt("yesterday", now), "2026-12-25T10:00:00.000Z");
  assert.equal(parseAnsweredAt("no date here", now), null);
});

test("parses absolute answered dates and infers the year", () => {
  const now = new Date("2026-12-26T10:00:00.000Z");
  const parsed = parseAnsweredAt("December 20", now);
  assert.ok(parsed && parsed.startsWith("2026-12-20"), `expected 2026-12-20, got ${parsed}`);
  const withYear = parseAnsweredAt("Dec 20, 2025", now);
  assert.ok(withYear && withYear.startsWith("2025-12-20"), `expected 2025-12-20, got ${withYear}`);
});
