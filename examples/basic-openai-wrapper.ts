import {
  InMemoryCreditLedger,
  InsufficientCreditsError,
  withAtomicCredits,
} from "../src/index.js";

async function main() {
  const ledger = new InMemoryCreditLedger({ founder_1: 100 });

  try {
    const { result, settlement } = await withAtomicCredits(ledger, {
      userId: "founder_1",
      reserveAmount: 20,
      metadata: { model: "gpt-4o-mini" },
      execute: async () => ({
        reply: "Atomic credit metering keeps your AI margins safe.",
        totalTokens: 1500,
      }),
      calculateActualCost: (res) => Math.max(1, Math.ceil(res.totalTokens / 500)),
    });

    console.log("Reply:", result.reply);
    console.log("Charged:", settlement.actualAmount, "credits");
    console.log("Auto-refunded:", settlement.refundedDelta, "credits");
    console.log("Balance after:", settlement.balanceAfter, "credits");
  } catch (err) {
    if (err instanceof InsufficientCreditsError) {
      console.error(`Top up required (have ${err.available}, need ${err.required})`);
    } else {
      throw err;
    }
  }
}

void main();
