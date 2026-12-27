import type { CommitResult, CreditLedgerStore } from "./types.js";

export interface WithAtomicCreditsOptions<TResult> {
  userId: string;
  /** Upper-bound credit estimate reserved before the AI call starts. */
  reserveAmount: number;
  /** Your OpenAI / Anthropic / Gemini / Agent call. */
  execute: () => Promise<TResult>;
  /** Computes exact credits to charge once execute() resolves. */
  calculateActualCost: (result: TResult) => number;
  metadata?: Record<string, unknown>;
}

export interface WithAtomicCreditsResponse<TResult> {
  result: TResult;
  settlement: CommitResult;
}

/**
 * Wraps any LLM or Agent call in an atomic reserve -> execute -> commit/refund lifecycle.
 *
 * - Reserves `reserveAmount` before execution (throws `InsufficientCreditsError` if short).
 * - Commits exact cost and auto-refunds unused credits on success.
 * - Refunds 100% of reserved credits automatically if `execute()` throws.
 */
export async function withAtomicCredits<TResult>(
  ledger: CreditLedgerStore,
  options: WithAtomicCreditsOptions<TResult>
): Promise<WithAtomicCreditsResponse<TResult>> {
  const reservation = await ledger.reserveCredits({
    userId: options.userId,
    amount: options.reserveAmount,
    metadata: options.metadata,
  });

  try {
    const result = await options.execute();
    const actualAmount = Math.max(0, Math.round(options.calculateActualCost(result)));

    const settlement = await ledger.commitUsage({
      userId: options.userId,
      reservationId: reservation.reservationId,
      actualAmount,
      metadata: options.metadata,
    });

    return { result, settlement };
  } catch (err) {
    await ledger.refundReservation({
      userId: options.userId,
      reservationId: reservation.reservationId,
      reason: err instanceof Error ? err.message : "ai_call_failed",
    });
    throw err;
  }
}
