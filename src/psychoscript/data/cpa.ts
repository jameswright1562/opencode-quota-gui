/**
 * The CPA plugin's quota, read for the panel.
 *
 * CPA (ChatGPT/Codex accounts) keeps its quota snapshots in its own plugin
 * storage and serves them over its RPC, so the panel asks that RPC instead of
 * reading its files or credentials. Nothing here touches a token.
 *
 * CPA is optional. A window without the plugin gets a failed read, and the
 * panel draws no CPA card for it: absence is not an error worth a banner.
 */
import type { ReadFailure, ReadOutcome } from "./rpc.js";

export const CPA_RPC_ID = "cpa";
/** CPA's quota check can wait on a slow upstream; the panel's own cap is shorter. */
const CPA_TIMEOUT_SECONDS = 30;

export interface CpaAccountInfo {
  readonly id: string;
  readonly email: string;
  readonly planType: string;
  readonly disabled?: string;
}

export interface CpaQuotaWindow {
  readonly name: string;
  readonly usedPercent?: number;
  readonly resetsAt?: number;
}

/** One banked reset: when it expires, or that it never does. Unknown expiries are left out. */
export interface CpaResetCredit {
  readonly title?: string;
  readonly expiresAt?: number;
  readonly noExpiry?: boolean;
}

export interface CpaQuotaReading {
  readonly ts: number;
  readonly planType?: string;
  /** Banked rate-limit resets the account can still redeem, when CPA reported a count. */
  readonly availableResets?: number;
  /** Per-reset expiry, soonest first; absent when CPA could not fetch it. */
  readonly resetCredits?: readonly CpaResetCredit[];
  readonly windows: readonly CpaQuotaWindow[];
}

export interface CpaSnapshot {
  readonly accounts: readonly CpaAccountInfo[];
  /** The account-wide reading per account id; absent when none was recorded. */
  readonly quotas: Readonly<Record<string, CpaQuotaReading>>;
}

/** The host call, narrowed to what the CPA read needs. */
export type CpaRpcRequest = (
  rpcId: string,
  method: string,
  input: unknown,
  options: { server: "local"; timeout: number },
) => Promise<ServerResponse>;

export interface CpaReads {
  read(): Promise<ReadOutcome<CpaSnapshot>>;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function failure(kind: ReadFailure["kind"], status: number, message: string): ReadOutcome<never> {
  return { ok: false, error: { kind, status, message } };
}

/** Decodes one CPA answer: the HTTP `output` envelope or an already decoded body. */
async function call(
  request: CpaRpcRequest,
  method: "accounts" | "quota",
): Promise<ReadOutcome<Record<string, unknown>>> {
  let response: ServerResponse;
  try {
    response = await request(
      CPA_RPC_ID,
      method,
      {},
      {
        server: "local",
        timeout: CPA_TIMEOUT_SECONDS,
      },
    );
  } catch {
    return failure("unreachable", 0, `POST /api/rpc/${CPA_RPC_ID}/${method}: the request failed`);
  }
  const body = response.json;
  const data = record(body) && "output" in body ? body.output : body;
  if (response.ok === true && record(data)) return { ok: true, data };
  if (response.ok === true) {
    return failure("malformed", response.status, `CPA ${method}: the answer carried no data`);
  }
  return failure(
    response.status === 0 ? "unreachable" : "rejected",
    response.status,
    typeof response.error === "string" && response.error.length > 0
      ? response.error
      : `CPA ${method}: HTTP ${response.status}`,
  );
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function decodeAccounts(data: Record<string, unknown>): CpaAccountInfo[] {
  const rows = Array.isArray(data.accounts) ? data.accounts : [];
  const accounts: CpaAccountInfo[] = [];
  for (const row of rows) {
    if (!record(row)) continue;
    const id = text(row.id);
    if (id === undefined) continue;
    const disabled = text(row.disabled);
    accounts.push({
      id,
      email: text(row.email) ?? id,
      planType: text(row.planType) ?? "",
      ...(disabled === undefined ? {} : { disabled }),
    });
  }
  return accounts;
}

/**
 * The account-wide reading per account. A snapshot key is
 * `quota/latest/<account>[/<model>]`: the account-wide one wins over a
 * model-specific one regardless of scan order, and the newest wins a tie.
 */
export function decodeQuotas(data: Record<string, unknown>): Record<string, CpaQuotaReading> {
  const rows = Array.isArray(data.snapshots) ? data.snapshots : [];
  const best = new Map<string, { accountWide: boolean; reading: CpaQuotaReading }>();
  for (const row of rows) {
    if (!record(row)) continue;
    const key = text(row.key);
    const ts = finite(row.ts);
    if (key === undefined || ts === undefined) continue;
    const parts = key.split("/");
    const id = parts[2];
    if (parts[0] !== "quota" || parts[1] !== "latest" || id === undefined || id.length === 0) {
      continue;
    }
    // CPA stores the account-wide reading as `quota/latest/<id>/` (empty model segment).
    const accountWide = parts.slice(3).join("/") === "";
    const windows: CpaQuotaWindow[] = [];
    for (const entry of Array.isArray(row.windows) ? row.windows : []) {
      if (!record(entry)) continue;
      const name = text(entry.name);
      if (name === undefined) continue;
      const usedPercent = finite(entry.usedPercent);
      const resetsAt = finite(entry.resetsAt);
      windows.push({
        name,
        ...(usedPercent === undefined ? {} : { usedPercent }),
        ...(resetsAt === undefined ? {} : { resetsAt }),
      });
    }
    const planType = text(row.planType);
    const resets = finite(row.availableResets);
    const resetCredits: CpaResetCredit[] = [];
    for (const credit of Array.isArray(row.resetCredits) ? row.resetCredits : []) {
      if (!record(credit)) continue;
      const expiresAt = finite(credit.expiresAt);
      const noExpiry = credit.noExpiry === true;
      if (expiresAt === undefined && !noExpiry) continue;
      const title = text(credit.title);
      resetCredits.push({
        ...(title === undefined ? {} : { title }),
        ...(expiresAt === undefined ? {} : { expiresAt }),
        ...(noExpiry ? { noExpiry } : {}),
      });
    }
    const reading: CpaQuotaReading = {
      ts,
      ...(planType === undefined ? {} : { planType }),
      ...(resets === undefined || resets < 0 ? {} : { availableResets: Math.floor(resets) }),
      ...(resetCredits.length === 0 ? {} : { resetCredits }),
      windows,
    };
    const previous = best.get(id);
    if (
      previous === undefined ||
      (accountWide && !previous.accountWide) ||
      (accountWide === previous.accountWide && ts > previous.reading.ts)
    ) {
      best.set(id, { accountWide, reading });
    }
  }
  const quotas: Record<string, CpaQuotaReading> = {};
  for (const [id, entry] of best) quotas[id] = entry.reading;
  return quotas;
}

export function createCpaReads(request: CpaRpcRequest): CpaReads {
  return {
    async read() {
      const [accounts, quota] = await Promise.all([
        call(request, "accounts"),
        call(request, "quota"),
      ]);
      // `=== false`, not `!outcome.ok`: the Psychoscript project is not strict.
      if (accounts.ok === false) return { ok: false, error: accounts.error };
      if (quota.ok === false) return { ok: false, error: quota.error };
      return {
        ok: true,
        data: { accounts: decodeAccounts(accounts.data), quotas: decodeQuotas(quota.data) },
      };
    },
  };
}
