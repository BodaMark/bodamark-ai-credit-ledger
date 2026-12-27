import crypto from "node:crypto";
import {
  InsufficientCreditsError,
  ReservationNotFoundError,
  type CommitResult,
  type CreditLedgerStore,
  type GrantResult,
  type LedgerEntry,
  type RefundResult,
  type ReserveResult,
} from "./types.js";

function assertPositiveInt(value: number, name: string): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive integer.`);
  }
}

function assertNonNegativeInt(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative integer.`);
  }
}

/**
 * Zero-dependency atomic in-memory credit ledger using per-user async mutexes.
 * Ideal for local development, CI unit tests, and concurrency verification.
 */
export class InMemoryCreditLedger implements CreditLedgerStore {
  private readonly balances = new Map<string, number>();
  private readonly entries: LedgerEntry[] = [];
  private readonly idempotencyKeys = new Set<string>();
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(initialBalances?: Record<string, number>) {
    if (initialBalances) {
      for (const [userId, balance] of Object.entries(initialBalances)) {
        this.balances.set(userId, balance);
      }
    }
  }

  private withUserLock<T>(userId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(userId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    this.locks.set(
      userId,
      next.catch(() => undefined)
    );
    return next;
  }

  async getBalance(userId: string): Promise<number> {
    return this.balances.get(userId) ?? 0;
  }

  async getHistory(userId: string, limit = 50): Promise<LedgerEntry[]> {
    return this.entries
      .filter((e) => e.userId === userId)
      .slice(-limit)
      .reverse();
  }

  async reserveCredits(params: {
    userId: string;
    amount: number;
    metadata?: Record<string, unknown>;
  }): Promise<ReserveResult> {
    assertPositiveInt(params.amount, "amount");
    return this.withUserLock(params.userId, async () => {
      await Promise.resolve();
      const current = this.balances.get(params.userId) ?? 0;
      if (current < params.amount) {
        throw new InsufficientCreditsError(current, params.amount);
      }

      const balanceAfter = current - params.amount;
      const reservationId = crypto.randomUUID();
      this.balances.set(params.userId, balanceAfter);

      this.entries.push({
        id: crypto.randomUUID(),
        userId: params.userId,
        delta: -params.amount,
        balanceAfter,
        type: "reserve",
        reservationId,
        idempotencyKey: null,
        metadata: params.metadata ?? null,
        createdAt: new Date(),
      });

      return {
        reservationId,
        reservedAmount: params.amount,
        balanceAfter,
      };
    });
  }

  async commitUsage(params: {
    userId: string;
    reservationId: string;
    actualAmount: number;
    metadata?: Record<string, unknown>;
  }): Promise<CommitResult> {
    assertNonNegativeInt(params.actualAmount, "actualAmount");
    return this.withUserLock(params.userId, async () => {
      const current = this.balances.get(params.userId) ?? 0;
      const related = this.entries.filter(
        (e) =>
          e.reservationId === params.reservationId &&
          e.userId === params.userId
      );
      const reserveEntry = related.find((e) => e.type === "reserve");
      if (!reserveEntry) {
        throw new ReservationNotFoundError(params.reservationId);
      }

      const reservedAmount = Math.abs(reserveEntry.delta);
      const alreadySettled = related.some(
        (e) => e.type === "commit" || e.type === "refund"
      );

      if (alreadySettled) {
        return {
          reservationId: params.reservationId,
          reservedAmount,
          actualAmount: params.actualAmount,
          refundedDelta: 0,
          balanceAfter: current,
          alreadySettled: true,
        };
      }

      const diff = reservedAmount - params.actualAmount;
      const appliedDelta = diff < 0 ? Math.max(diff, -current) : diff;
      const balanceAfter = current + appliedDelta;
      this.balances.set(params.userId, balanceAfter);

      this.entries.push({
        id: crypto.randomUUID(),
        userId: params.userId,
        delta: appliedDelta,
        balanceAfter,
        type: "commit",
        reservationId: params.reservationId,
        idempotencyKey: null,
        metadata: {
          ...(params.metadata ?? {}),
          reservedAmount,
          actualAmount: params.actualAmount,
        },
        createdAt: new Date(),
      });

      return {
        reservationId: params.reservationId,
        reservedAmount,
        actualAmount: params.actualAmount,
        refundedDelta: Math.max(0, appliedDelta),
        balanceAfter,
        alreadySettled: false,
      };
    });
  }

  async refundReservation(params: {
    userId: string;
    reservationId: string;
    reason?: string;
  }): Promise<RefundResult> {
    return this.withUserLock(params.userId, async () => {
      const current = this.balances.get(params.userId) ?? 0;
      const related = this.entries.filter(
        (e) =>
          e.reservationId === params.reservationId &&
          e.userId === params.userId
      );
      const reserveEntry = related.find((e) => e.type === "reserve");
      if (!reserveEntry) {
        throw new ReservationNotFoundError(params.reservationId);
      }

      const reservedAmount = Math.abs(reserveEntry.delta);
      const alreadySettled = related.some(
        (e) => e.type === "commit" || e.type === "refund"
      );

      if (alreadySettled) {
        return {
          reservationId: params.reservationId,
          refundedAmount: 0,
          balanceAfter: current,
          alreadySettled: true,
        };
      }

      const balanceAfter = current + reservedAmount;
      this.balances.set(params.userId, balanceAfter);

      this.entries.push({
        id: crypto.randomUUID(),
        userId: params.userId,
        delta: reservedAmount,
        balanceAfter,
        type: "refund",
        reservationId: params.reservationId,
        idempotencyKey: null,
        metadata: { reason: params.reason ?? "execution_error" },
        createdAt: new Date(),
      });

      return {
        reservationId: params.reservationId,
        refundedAmount: reservedAmount,
        balanceAfter,
        alreadySettled: false,
      };
    });
  }

  async grantCredits(params: {
    userId: string;
    amount: number;
    type: "grant" | "topup" | "adjustment";
    idempotencyKey?: string;
    metadata?: Record<string, unknown>;
  }): Promise<GrantResult> {
    assertPositiveInt(params.amount, "amount");
    return this.withUserLock(params.userId, async () => {
      const current = this.balances.get(params.userId) ?? 0;
      if (params.idempotencyKey) {
        if (this.idempotencyKeys.has(params.idempotencyKey)) {
          return {
            grantedAmount: 0,
            balanceAfter: current,
            duplicate: true,
          };
        }
        this.idempotencyKeys.add(params.idempotencyKey);
      }

      const balanceAfter = current + params.amount;
      this.balances.set(params.userId, balanceAfter);

      this.entries.push({
        id: crypto.randomUUID(),
        userId: params.userId,
        delta: params.amount,
        balanceAfter,
        type: params.type,
        reservationId: null,
        idempotencyKey: params.idempotencyKey ?? null,
        metadata: params.metadata ?? null,
        createdAt: new Date(),
      });

      return {
        grantedAmount: params.amount,
        balanceAfter,
        duplicate: false,
      };
    });
  }
}
