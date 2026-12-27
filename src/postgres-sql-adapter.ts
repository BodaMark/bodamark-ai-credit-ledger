import crypto from "node:crypto";
import {
  InsufficientCreditsError,
  ReservationNotFoundError,
  type CommitResult,
  type CreditLedgerStore,
  type GrantResult,
  type LedgerEntry,
  type LedgerEntryType,
  type RefundResult,
  type ReserveResult,
} from "./types.js";

/**
 * Minimal SQL client interface compatible with `pg`, `postgres.js`, Neon, or Drizzle.
 */
export interface SqlQueryClient {
  query<TRow extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: unknown[]
  ): Promise<{ rows: TRow[] }>;
}

export interface PostgresPoolLike {
  withTransaction<T>(fn: (tx: SqlQueryClient) => Promise<T>): Promise<T>;
  query: SqlQueryClient["query"];
}

/**
 * Production PostgreSQL adapter using `SELECT ... FOR UPDATE` row-level locking
 * to prevent concurrent double-spending across multiple server instances.
 *
 * Apply `schema.sql` before using this adapter.
 */
export class PostgresCreditLedger implements CreditLedgerStore {
  constructor(private readonly db: PostgresPoolLike) {}

  async getBalance(userId: string): Promise<number> {
    const res = await this.db.query<{ credit_balance: number }>(
      "SELECT credit_balance FROM credit_accounts WHERE user_id = $1 LIMIT 1",
      [userId]
    );
    return Number(res.rows[0]?.credit_balance ?? 0);
  }

  async getHistory(userId: string, limit = 50): Promise<LedgerEntry[]> {
    const res = await this.db.query<{
      id: string;
      user_id: string;
      delta: number;
      balance_after: number;
      type: LedgerEntryType;
      reservation_id: string | null;
      idempotency_key: string | null;
      metadata: Record<string, unknown> | null;
      created_at: Date | string;
    }>(
      `SELECT id, user_id, delta, balance_after, type, reservation_id, idempotency_key, metadata, created_at
       FROM credits_ledger
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT $2`,
      [userId, limit]
    );

    return res.rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      delta: Number(r.delta),
      balanceAfter: Number(r.balance_after),
      type: r.type,
      reservationId: r.reservation_id,
      idempotencyKey: r.idempotency_key,
      metadata: r.metadata ?? null,
      createdAt: new Date(r.created_at),
    }));
  }

  async reserveCredits(params: {
    userId: string;
    amount: number;
    metadata?: Record<string, unknown>;
  }): Promise<ReserveResult> {
    const reservationId = crypto.randomUUID();
    return this.db.withTransaction(async (tx) => {
      const locked = await tx.query<{ credit_balance: number }>(
        "SELECT credit_balance FROM credit_accounts WHERE user_id = $1 FOR UPDATE",
        [params.userId]
      );
      const current = Number(locked.rows[0]?.credit_balance ?? 0);
      if (current < params.amount) {
        throw new InsufficientCreditsError(current, params.amount);
      }

      const balanceAfter = current - params.amount;
      await tx.query(
        "UPDATE credit_accounts SET credit_balance = $1, updated_at = NOW() WHERE user_id = $2",
        [balanceAfter, params.userId]
      );
      await tx.query(
        `INSERT INTO credits_ledger (user_id, delta, balance_after, type, reservation_id, metadata)
         VALUES ($1, $2, $3, 'reserve', $4, $5::jsonb)`,
        [
          params.userId,
          -params.amount,
          balanceAfter,
          reservationId,
          JSON.stringify(params.metadata ?? {}),
        ]
      );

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
    return this.db.withTransaction(async (tx) => {
      const locked = await tx.query<{ credit_balance: number }>(
        "SELECT credit_balance FROM credit_accounts WHERE user_id = $1 FOR UPDATE",
        [params.userId]
      );
      const current = Number(locked.rows[0]?.credit_balance ?? 0);

      const related = await tx.query<{ type: LedgerEntryType; delta: number }>(
        "SELECT type, delta FROM credits_ledger WHERE reservation_id = $1 AND user_id = $2",
        [params.reservationId, params.userId]
      );
      const reserveRow = related.rows.find((r) => r.type === "reserve");
      if (!reserveRow) {
        throw new ReservationNotFoundError(params.reservationId);
      }

      const reservedAmount = Math.abs(Number(reserveRow.delta));
      if (related.rows.some((r) => r.type === "commit" || r.type === "refund")) {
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

      if (appliedDelta !== 0) {
        await tx.query(
          "UPDATE credit_accounts SET credit_balance = $1, updated_at = NOW() WHERE user_id = $2",
          [balanceAfter, params.userId]
        );
      }

      await tx.query(
        `INSERT INTO credits_ledger (user_id, delta, balance_after, type, reservation_id, metadata)
         VALUES ($1, $2, $3, 'commit', $4, $5::jsonb)`,
        [
          params.userId,
          appliedDelta,
          balanceAfter,
          params.reservationId,
          JSON.stringify({
            ...(params.metadata ?? {}),
            reservedAmount,
            actualAmount: params.actualAmount,
          }),
        ]
      );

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
    return this.db.withTransaction(async (tx) => {
      const locked = await tx.query<{ credit_balance: number }>(
        "SELECT credit_balance FROM credit_accounts WHERE user_id = $1 FOR UPDATE",
        [params.userId]
      );
      const current = Number(locked.rows[0]?.credit_balance ?? 0);

      const related = await tx.query<{ type: LedgerEntryType; delta: number }>(
        "SELECT type, delta FROM credits_ledger WHERE reservation_id = $1 AND user_id = $2",
        [params.reservationId, params.userId]
      );
      const reserveRow = related.rows.find((r) => r.type === "reserve");
      if (!reserveRow) {
        throw new ReservationNotFoundError(params.reservationId);
      }

      const reservedAmount = Math.abs(Number(reserveRow.delta));
      if (related.rows.some((r) => r.type === "commit" || r.type === "refund")) {
        return {
          reservationId: params.reservationId,
          refundedAmount: 0,
          balanceAfter: current,
          alreadySettled: true,
        };
      }

      const balanceAfter = current + reservedAmount;
      await tx.query(
        "UPDATE credit_accounts SET credit_balance = $1, updated_at = NOW() WHERE user_id = $2",
        [balanceAfter, params.userId]
      );
      await tx.query(
        `INSERT INTO credits_ledger (user_id, delta, balance_after, type, reservation_id, metadata)
         VALUES ($1, $2, $3, 'refund', $4, $5::jsonb)`,
        [
          params.userId,
          reservedAmount,
          balanceAfter,
          params.reservationId,
          JSON.stringify({ reason: params.reason ?? "execution_error" }),
        ]
      );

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
    return this.db.withTransaction(async (tx) => {
      if (params.idempotencyKey) {
        const dup = await tx.query<{ balance_after: number }>(
          "SELECT balance_after FROM credits_ledger WHERE idempotency_key = $1 LIMIT 1",
          [params.idempotencyKey]
        );
        if (dup.rows[0]) {
          return {
            grantedAmount: 0,
            balanceAfter: Number(dup.rows[0].balance_after),
            duplicate: true,
          };
        }
      }

      const updated = await tx.query<{ credit_balance: number }>(
        `INSERT INTO credit_accounts (user_id, credit_balance)
         VALUES ($1, $2)
         ON CONFLICT (user_id)
         DO UPDATE SET credit_balance = credit_accounts.credit_balance + EXCLUDED.credit_balance,
                       updated_at = NOW()
         RETURNING credit_balance`,
        [params.userId, params.amount]
      );
      const balanceAfter = Number(updated.rows[0]?.credit_balance ?? params.amount);

      await tx.query(
        `INSERT INTO credits_ledger (user_id, delta, balance_after, type, idempotency_key, metadata)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
        [
          params.userId,
          params.amount,
          balanceAfter,
          params.type,
          params.idempotencyKey ?? null,
          JSON.stringify(params.metadata ?? {}),
        ]
      );

      return {
        grantedAmount: params.amount,
        balanceAfter,
        duplicate: false,
      };
    });
  }
}
