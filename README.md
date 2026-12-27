# @bodamark/ai-credit-ledger

**Race-condition-free atomic credit metering (`reserve` -> `commit` / `refund`) for AI SaaS & Agent applications in TypeScript and PostgreSQL.**

- **Zero runtime dependencies**
- **Prevents parallel double-spending** via PostgreSQL `SELECT ... FOR UPDATE` row-level locking
- **Automatic refunds** when an LLM provider times out, rate-limits, or returns fewer tokens than reserved
- **Idempotent credit grants** so retried Stripe / Lemon Squeezy webhooks never grant credits twice
- **Drop-in `withAtomicCredits()` wrapper** for OpenAI, Anthropic Claude, Google Gemini, or any Agent loop

---

## Why This Exists

Most AI SaaS apps implement credits like this:

```ts
// ❌ BROKEN UNDER CONCURRENCY
const user = await db.getUser(userId);
if (user.credits < 10) throw new Error("No credits");
const answer = await openai.chat.completions.create(...);
await db.decrementCredits(userId, 10);
```

If a user opens 5 tabs (or fires 5 parallel requests) with **10 credits**, all 5 read `credits = 10`, all 5 call OpenAI, and you pay for **50 credits** of LLM tokens out of pocket.

`@bodamark/ai-credit-ledger` fixes this with a **double-entry reserve / commit / refund** lifecycle backed by row-level locks.

---

## Quickstart (10 Lines)

```bash
npm install @bodamark/ai-credit-ledger
```

```ts
import {
  InMemoryCreditLedger,
  withAtomicCredits,
} from "@bodamark/ai-credit-ledger";

const ledger = new InMemoryCreditLedger({ user_1: 100 });

const { result, settlement } = await withAtomicCredits(ledger, {
  userId: "user_1",
  reserveAmount: 25, // upper-bound estimate locked BEFORE calling the LLM
  execute: async () => {
    // Call OpenAI / Anthropic / Gemini / Agent here
    return { text: "Hello world", totalTokens: 1200 };
  },
  calculateActualCost: (res) => Math.ceil(res.totalTokens / 200), // 6 credits
});

console.log(settlement.refundedDelta); // 19 unused credits refunded automatically
console.log(settlement.balanceAfter);  // 94
```

If `execute()` throws (API 503, timeout, rate limit), **all 25 reserved credits are refunded automatically**.

---

## Production PostgreSQL Setup

1. Apply [`schema.sql`](./schema.sql) to PostgreSQL (works on Neon, Supabase, Railway, or self-hosted Postgres 14+).
2. Pass your pool/transaction wrapper into `PostgresCreditLedger`:

```ts
import { PostgresCreditLedger } from "@bodamark/ai-credit-ledger";

const ledger = new PostgresCreditLedger(yourPostgresPoolAdapter);

// Idempotent webhook grant (safe on Stripe / Lemon Squeezy retries)
await ledger.grantCredits({
  userId: "user_1",
  amount: 5000,
  type: "topup",
  idempotencyKey: "lemonsqueezy:evt_99123",
});
```

---

## Concurrency Guarantee (Tested)

Run the included Vitest concurrency benchmark:

```bash
npm test
```

Our test suite fires **50 simultaneous `Promise.all` reservations** of `10` credits against a `100`-credit account:
- Exactly **10** succeed
- Exactly **40** throw `InsufficientCreditsError`
- Final balance is strictly **`0`** (never negative)

---

## Need the Full Production AI-SaaS & Agent Stack?

`@bodamark/ai-credit-ledger` is extracted directly from **[BodaMark AI-SaaS & Agent Boilerplate Pro](https://whop.com/bodamark-dev/)** ($279 Solo / $599 Agency, one-time on Whop) — the production Next.js 15 + TypeScript + Drizzle + `pgvector` boilerplate for AI founders and agencies.

What's inside the full Pro codebase:
- Multi-LLM Router (**OpenAI**, **Anthropic Claude**, **Google Gemini**)
- Production **PostgreSQL + `pgvector` RAG Pipeline** with clickable citation badges
- **2 Working Reference Apps**: RAG Knowledge Assistant + Multi-Tool Research Agent
- **Dual Billing Adapter** (Lemon Squeezy Merchant of Record + Stripe HMAC-verified webhooks)
- **BodaMark Growth Kit**: Conversion landing page, 5 Resend lifecycle emails, AI token unit-economics calculator, and 14-day launch playbook

**Creators & Dev Educators:** Share BodaMark Dev & Growth kits for up to **60% affiliate commission** → [Join BodaMark Partners on Whop](https://whop.com/bodamark-partners/bodamark-60-vip-affiliate-hub/).

---

## License

MIT © [BodaMark Dev](https://whop.com/bodamark-dev/)

---

<p align="center">
  <a href="https://whop.com/bodamark-dev/" aria-label="Crafted by BodaMark">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="./brand/bodamark-signature-white.png">
      <source media="(prefers-color-scheme: light)" srcset="./brand/bodamark-signature-ink.png">
      <img src="./brand/bodamark-signature-ink.png" alt="Crafted by BodaMark" width="220">
    </picture>
  </a>
</p>
