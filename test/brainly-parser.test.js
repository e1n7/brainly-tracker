import test from "node:test";
import assert from "node:assert/strict";
import { parseBrainlyAnswerCount } from "../scripts/brainly-parser.mjs";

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
