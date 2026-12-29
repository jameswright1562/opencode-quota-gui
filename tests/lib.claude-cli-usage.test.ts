import { describe, expect, it } from "vitest";
import { parseClaudeCliUsageResult } from "../src/lib/anthropic.js";

const NOW_MS = Date.parse("2026-12-29T13:07:00.000Z");

const SAMPLE = [
  "You are currently using your subscription to power your Claude Code usage",
  "",
  "Current session: 36% used · 3h 7m of 5h · resets Dec 29 at 3pm (Europe/London)",
  "Current week (all models): 6% used · day 1 of 7 · resets Jan 4, 2027 at 5pm (Europe/London)",
  "",
  "What's contributing to your usage?",
].join("\n");

describe("Claude CLI /usage parsing", () => {
  it("maps the local subscription usage lines and reset times", () => {
    expect(parseClaudeCliUsageResult(SAMPLE, NOW_MS)).toEqual({
      success: true,
      five_hour: {
        percentRemaining: 64,
        resetTimeIso: "2026-12-29T15:00:00.000Z",
      },
      seven_day: {
        percentRemaining: 94,
        resetTimeIso: "2027-01-04T17:00:00.000Z",
      },
    });
  });

  it("keeps one window when only one reports, and ignores unrelated output", () => {
    expect(
      parseClaudeCliUsageResult(
        "Current session: 100% used · resets Dec 29 at 11pm (Europe/London)",
        NOW_MS,
      ),
    ).toEqual({
      success: true,
      five_hour: {
        percentRemaining: 0,
        resetTimeIso: "2026-12-29T23:00:00.000Z",
      },
    });
    expect(
      parseClaudeCliUsageResult("/usage isn't available in this environment.", NOW_MS),
    ).toBeNull();
  });
});
