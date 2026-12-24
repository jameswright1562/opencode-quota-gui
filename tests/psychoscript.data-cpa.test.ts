import { describe, expect, it } from "vitest";
import { createCpaReads, decodeQuotas } from "../src/psychoscript/data/cpa.js";

/**
 * The CPA read: it moves the plugin's two answers into one snapshot, prefers an
 * account-wide quota reading over a model-specific one, and reports an absent or
 * refusing plugin as a failed read rather than as empty data.
 */

const ok = (json: unknown) => Promise.resolve({ ok: true, status: 200, json }) as never;

describe("decodeQuotas", () => {
  it("keeps the account-wide reading whatever order the scan returned", () => {
    const quotas = decodeQuotas({
      snapshots: [
        { key: "quota/latest/a/", ts: 1, windows: [{ name: "primary", usedPercent: 10 }] },
        { key: "quota/latest/a/gpt-5", ts: 9, windows: [{ name: "primary", usedPercent: 99 }] },
      ],
    });
    expect(quotas.a?.windows[0]?.usedPercent).toBe(10);
  });

  it("keeps the newest of two readings at the same scope", () => {
    const quotas = decodeQuotas({
      snapshots: [
        { key: "quota/latest/a/", ts: 5, windows: [{ name: "primary", usedPercent: 50 }] },
        { key: "quota/latest/a/", ts: 2, windows: [{ name: "primary", usedPercent: 20 }] },
      ],
    });
    expect(quotas.a?.ts).toBe(5);
  });

  it("drops malformed rows, keys and windows instead of throwing", () => {
    const quotas = decodeQuotas({
      snapshots: [
        null,
        { key: "other/latest/a", ts: 1, windows: [] },
        { key: "quota/latest/", ts: 1, windows: [] },
        { key: "quota/latest/b/", ts: "x", windows: [] },
        { key: "quota/latest/c/", ts: 1, windows: [{ usedPercent: 5 }, { name: "primary" }] },
      ],
    });
    expect(Object.keys(quotas)).toEqual(["c"]);
    expect(quotas.c?.windows).toEqual([{ name: "primary" }]);
  });
});

describe("decodeQuotas reset credits", () => {
  it("keeps the per-reset expiry, drops entries with neither an expiry nor no-expiry", () => {
    const quotas = decodeQuotas({
      snapshots: [
        {
          key: "quota/latest/a/",
          ts: 1,
          availableResets: 3,
          resetCredits: [
            { title: "Weekly", expiresAt: 5 },
            { noExpiry: true },
            { title: "unknown" },
            null,
          ],
          windows: [],
        },
      ],
    });
    expect(quotas.a?.availableResets).toBe(3);
    expect(quotas.a?.resetCredits).toEqual([{ title: "Weekly", expiresAt: 5 }, { noExpiry: true }]);
  });
});

describe("createCpaReads", () => {
  it("joins accounts and quota, asks the local server, and unwraps the output envelope", async () => {
    const seen: { method: string; options: unknown }[] = [];
    const reads = createCpaReads((rpcId, method, _input, options) => {
      expect(rpcId).toBe("cpa");
      seen.push({ method, options });
      return method === "accounts"
        ? ok({ output: { accounts: [{ id: "a", email: "a@example.com", planType: "plus" }] } })
        : ok({ snapshots: [{ key: "quota/latest/a/", ts: 1, windows: [] }] });
    });
    const outcome = await reads.read();
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.data.accounts.map((account) => account.id)).toEqual(["a"]);
      expect(Object.keys(outcome.data.quotas)).toEqual(["a"]);
    }
    expect(seen.map((call) => call.method).sort()).toEqual(["accounts", "quota"]);
    for (const call of seen) expect(call.options).toMatchObject({ server: "local" });
  });

  it("fails the read when the plugin does not answer", async () => {
    const reads = createCpaReads(
      () => Promise.resolve({ ok: false, status: 0, error: "no such rpc" }) as never,
    );
    const outcome = await reads.read();
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error.kind).toBe("unreachable");
  });

  it("fails the read when the request throws", async () => {
    const reads = createCpaReads(() => Promise.reject(new Error("boom")));
    const outcome = await reads.read();
    expect(outcome.ok).toBe(false);
  });
});
