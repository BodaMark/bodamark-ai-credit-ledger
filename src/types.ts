export type LedgerEntryType =
  | "grant"
  | "topup"
  | "reserve"
  | "commit"
  | "refund"
  | "adjustment";

export interface LedgerEntry {
  id: string;
  userId: string;
  delta: number;
  balanceAfter: number;
  type: LedgerEntryType;
  reservationId: string | null;
  idempotencyKey: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: Date;
}

export interface ReserveResult {
  reservationId: string;
  reservedAmount: number;
  balanceAfter: number;
}

export interface CommitResult {
  reservationId: string;
  reservedAmount: number;
  actualAmount: number;
  refundedDelta: number;
  balanceAfter: number;
  alreadySettled: boolean;
}

export interface RefundResult {
  reservationId: string;
  refundedAmount: number;
  balanceAfter: number;
  alreadySettled: boolean;
}

export interface GrantResult {
  grantedAmount: number;
  balanceAfter: number;
  duplicate: boolean;
}

export class InsufficientCreditsError extends Error {
  readonly available: number;
  readonly required: number;

  constructor(available: number, required: number) {
    super(
      `Insufficient credits: required ${required}, available ${available}.`
    );
    this.name = "InsufficientCreditsError";
    this.available = available;
    this.required = required;
  }
}

export class ReservationNotFoundError extends Error {
  constructor(reservationId: string) {
    super(`Credit reservation not found: ${reservationId}`);
    this.name = "ReservationNotFoundError";
  }
}

export interface CreditLedgerStore {
  getBalance(userId: string): Promise<number>;
  getHistory(userId: string, limit?: number): Promise<LedgerEntry[]>;
  reserveCredits(params: {
    userId: string;
    amount: number;
    metadata?: Record<string, unknown>;
  }): Promise<ReserveResult>;
  commitUsage(params: {
    userId: string;
    reservationId: string;
    actualAmount: number;
    metadata?: Record<string, unknown>;
  }): Promise<CommitResult>;
  refundReservation(params: {
    userId: string;
    reservationId: string;
    reason?: string;
  }): Promise<RefundResult>;
  grantCredits(params: {
    userId: string;
    amount: number;
    type: "grant" | "topup" | "adjustment";
    idempotencyKey?: string;
    metadata?: Record<string, unknown>;
  }): Promise<GrantResult>;
}
