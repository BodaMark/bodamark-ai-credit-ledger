-- PostgreSQL DDL for @bodamark/ai-credit-ledger
-- Compatible with PostgreSQL 14+, Neon, Supabase, and Drizzle ORM.

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS credit_accounts (
  user_id        TEXT PRIMARY KEY,
  credit_balance INTEGER NOT NULL DEFAULT 0 CHECK (credit_balance >= 0),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS credits_ledger (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         TEXT NOT NULL REFERENCES credit_accounts(user_id) ON DELETE CASCADE,
  delta           INTEGER NOT NULL,
  balance_after   INTEGER NOT NULL CHECK (balance_after >= 0),
  type            TEXT NOT NULL CHECK (type IN ('grant', 'topup', 'reserve', 'commit', 'refund', 'adjustment')),
  reservation_id  UUID,
  idempotency_key TEXT,
  metadata        JSONB,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_credits_ledger_user_created
  ON credits_ledger (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_credits_ledger_reservation
  ON credits_ledger (reservation_id)
  WHERE reservation_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_credits_ledger_idempotency
  ON credits_ledger (idempotency_key)
  WHERE idempotency_key IS NOT NULL;
