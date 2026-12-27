import { describe, expect, it } from "vitest";
import {
  InMemoryCreditLedger,
  InsufficientCreditsError,
  withAtomicCredits,
} from "../src/index.js";

describe("@bodamark/ai-credit-ledger", () => {
  it("prevents double-spending across 50 simultaneous parallel reservations", async () => {
    const ledger = new InMemoryCreditLedger({ user_race: 100 });

    const attempts = Array.from({ length: 50 }, (_, i) =>
      ledger
        .reserveCredits({ userId: "user_race", amount: 10, metadata: { i } })
        .then(() => "ok" as const)
        .catch((err: unknown) => {
          expect(err).toBeInstanceOf(InsufficientCreditsError);
          return "insufficient" as const;
        })
    );

    const outcomes = await Promise.all(attempts);
    expect(outcomes.filter((o) => o === "ok")).toHaveLength(10);
    expect(outcomes.filter((o) => o === "insufficient")).toHaveLength(40);
    expect(await ledger.getBalance("user_race")).toBe(0);
  });

  it("reserves, commits actual cost, and refunds unused credits via withAtomicCredits", async () => {
    const ledger = new InMemoryCreditLedger({ user_1: 100 });

    const { result, settlement } = await withAtomicCredits(ledger, {
      userId: "user_1",
      reserveAmount: 25,
      execute: async () => ({ tokens: 600, text: "Done" }),
      calculateActualCost: (r) => Math.ceil(r.tokens / 100), // 6 credits
    });

    expect(result.text).toBe("Done");
    expect(settlement.actualAmount).toBe(6);
    expect(settlement.refundedDelta).toBe(19);
    expect(settlement.balanceAfter).toBe(94);
    expect(await ledger.getBalance("user_1")).toBe(94);
  });

  it("automatically refunds 100% of reserved credits when execute() throws", async () => {
    const ledger = new InMemoryCreditLedger({ user_err: 80 });

    await expect(
      withAtomicCredits(ledger, {
        userId: "user_err",
        reserveAmount: 30,
        execute: async () => {
          throw new Error("OpenAI 503 Service Unavailable");
        },
        calculateActualCost: () => 30,
      })
    ).rejects.toThrow("OpenAI 503 Service Unavailable");

    expect(await ledger.getBalance("user_err")).toBe(80);
    const history = await ledger.getHistory("user_err");
    expect(history[0]?.type).toBe("refund");
    expect(history[0]?.delta).toBe(30);
  });

  it("deduplicates retried webhook grants using idempotencyKey", async () => {
    const ledger = new InMemoryCreditLedger({ user_wh: 50 });

    const first = await ledger.grantCredits({
      userId: "user_wh",
      amount: 1000,
      type: "topup",
      idempotencyKey: "stripe:evt_abc123",
    });
    const retry = await ledger.grantCredits({
      userId: "user_wh",
      amount: 1000,
      type: "topup",
      idempotencyKey: "stripe:evt_abc123",
    });

    expect(first.duplicate).toBe(false);
    expect(retry.duplicate).toBe(true);
    expect(await ledger.getBalance("user_wh")).toBe(1050);
  });
});
