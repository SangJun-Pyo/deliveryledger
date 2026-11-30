# DeliveryLedger — Build Spec (Source of Truth)

> Working name. HSK Chain Horizon Hackathon · Seoul — **Track 2: Agent Payments & A2A Settlement (HSP)**
> Team / `merchant_name`: **`FinVibe`** (use this exact string everywhere — HSP aggregates team transactions by it)
> Hard deadline: **2026-12-03 13:00 KST** (registration + submission close together, no late entries). Internal target: **12:00 KST**.
> Demo Day: 2026-12-05, Seoul (in person). Pitch selection announced 2026-12-04.

This file is the single source of truth for Claude Code. When this spec and an assumption conflict, follow the spec. When the spec and the **live HSP MCP tool schemas** conflict, follow the live schemas and update this file.

---

## 0. Instructions for Claude Code

1. Read this whole file before writing code. Then create `CLAUDE.md` at repo root summarizing: stack, commands, guardrails (§12), and current milestone.
2. Work milestone by milestone (§10). Do not start M(n+1) until M(n) acceptance criteria pass. Commit after each passing step with a clear message.
3. **Never fabricate** transaction hashes, signatures, payment statuses, attribution results or receipts. If a value is not returned, show "unavailable".
4. Use HSP MCP tool outputs **unchanged** (eip712, payment_payload, payment_mandate_contents, cart_hash, payment_mandate_json). Do not build x402 payloads, JWTs or hashes for HSP yourself.
5. Before calling any HSP tool, list the live tools and read their input schemas. Adapt types to the live schema.
6. All private keys are **testnet-only**, loaded from `.env`, never logged, never committed.
7. Anything not executed against real HSP must be visibly labeled `SIMULATED` in data and UI. Never mix silently.

---

## 1. One-line pitch & problem

**"An AI agent paid for FX data. HSP confirmed the payment. But did the agent actually receive what it paid for?"**

HSP proves *that a payment was authorized and settled*. It does not prove *that the purchased service was delivered* — and HSP's merchant docs expose payment states and failure reasons but **no refund or dispute API**. Today an operator handling "I paid but got nothing" has to stitch together seller order logs, HSP payment status, on-chain transfers and buyer logs by hand.

**DeliveryLedger** links, per order: the seller's HSP order (Cart Mandate terms) → the buyer's signed payment authorization → HSP settlement result → on-chain fund movement → **the buyer agent's own signed receipt of what it received**. A deterministic reconciliation engine labels each order, aggregates exceptions per seller, and anchors a hash of each case's evidence bundle on HSK Chain.

### Key teaching point for judges (core differentiation)
Fast outbound transfer of received funds looks suspicious on-chain, but **fund flow alone cannot distinguish legitimate resale from non-delivery**. The buyer-side receipt record is the data that separates them. DeliveryLedger shows two orders with identical on-chain flow and different verdicts.

### What we do NOT claim
- We do not claim existing KYT tools "only see addresses" (they accept customer-provided context).
- We do not claim a Payment Mandate proves service delivery or the signer's real identity.
- A single exception is **not** an accusation. Repeated exceptions are an escalation signal for human review (AML hook), nothing more.

### Anticipated judge question: "Why not escrow?" (prepare in README + pitch)
Per-call API purchases are instant-pay; escrow adds latency, cost and a validator problem. Even with escrow, *someone must decide whether delivery happened* — DeliveryLedger's buyer-signed receipt + evidence bundle is exactly that decision input. Escrow integration is roadmap, not scope.

---

## 2. Demo scenario (story)

Context: a remittance-comparison app (Truve-style) needs a **USD → KES quote** for a 500 USD transfer to Kenya.

- **Buyer agent** (`QuoteBuyer`): receives a natural-language request ("How much KES does the recipient get if I send 500 USD to Kenya?"), turns it into a structured quote request, pays the seller via HSP, validates the delivered quote, signs a receipt.
- **Seller agent** (`FxQuoteVendor`): publishes terms (price, delivery SLA), creates the HSP order, verifies payment, delivers a signed quote, then pays its upstream data provider (resale) via an on-chain transfer.
- **Operator** (us, dashboard): sees each order's full trail and verdict.

### The three hero orders (all real HSP QA payments)

| # | Name | What happens | Expected verdict |
|---|------|--------------|------------------|
| T1 | Legit resale | HSP settles. Seller forwards ~80% to upstream wallet within 1 min. Buyer receives a valid KES quote matching terms, signs receipt `DELIVERED`. | `COMPLETED` (+ context flag `RAPID_OUTFLOW`) |
| T2 | Non-delivery | Same amount, same fast forward. Seller runs with fault injection `FAIL`. Buyer retries 2×, all fail, SLA passes. Buyer signs receipt `NOT_DELIVERED` with attempt log. | `NON_DELIVERY_SUSPECTED` → review |
| T3 | Observation gap | HSP settles, but buyer receipt reporting is switched off for this order (heartbeat stops). | `INSUFFICIENT_EVIDENCE` → re-confirm receipt first |

The demo's strongest moment: open T1 and T2 side by side — identical money movement, different verdicts, and the receipt explains why.

### Seller aggregation
Run the same seller code under **3 seller identities** (separate wallets + names): `vendor-alpha` (fault rate 0%), `vendor-beta` (~10%), `vendor-gamma` (~50%). A batch runner creates a small number of additional orders so the Sellers page shows per-seller exception rates. Use real HSP for as many as test-USDC budget allows; any non-real rows must be flagged `SIMULATED`.

---

## 3. Scope

**In scope**
- One buyer agent, one seller service (multi-identity), HSP Agentic Payment integration via MCP
- Ledger: ingest + reconciliation engine + verdicts + per-seller aggregation
- Dashboard: orders list, order detail timeline, sellers page, evidence/anchor view
- `EvidenceRegistry` contract: HSK testnet first, HSK mainnet (chain 177) if selected for demo
- Mock HSP adapter for offline dev/tests (never used in demo, labeled)
- LLM usage: (a) buyer parses natural-language request into structured request; (b) dashboard "case summary" explaining a verdict in plain language. **LLM never decides verdicts.**

**Out of scope (do not build)**
- Cycle detection, structuring detection, graph analytics
- Escrow / refunds / dispute resolution
- Real KYC, real FX data provider (seller may generate plausible quotes from a static rate table + jitter; label source as `demo rate table`)
- Mainnet HSP payments (QA MCP does not support mainnet payments — confirmed in hackathon Q&A #30; contracts on mainnet + payments on QA is acceptable)

---

## 4. HSP integration (from official "HSP Agentic Payment — Setup and Execution Guide", rev. 2026-10-30)

### 4.1 Prerequisites (human, not agent)
- Egress IP of each machine that calls MCP must be on HSP QA allowlist (local dev IP + Lightsail static IP). Contact: HSP organizers, via the hackathon channel. **If not confirmed, pause; do not hammer the endpoint.**
- Human funds payer wallet with the exact token returned by `get_chain_config`, and completes any Permit2 approval manually if `payment_protocol == permit2`.
- Test USDC: Circle faucet, Ethereum Sepolia USDC `0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238`. Gas: Sepolia ETH; HSK testnet gas from HSKChain faucet. **Network actually used = whatever `get_chain_config` returns.**
- App Key / App Secret are managed server-side by HSP. We do not configure them.

### 4.2 Endpoint
- MCP: `https://mcp-qa.hashkeymerchant.com/` — transport **Streamable HTTP**
- Health: `GET https://mcp-qa.hashkeymerchant.com/health` → `{"status":"ok"}` (process alive only, not tool availability)
- Required tools (abort if any missing, especially `finalize_payment`):
  `get_chain_config, create_order, get_order, prepare_payment, finalize_payment, estimate_fee, submit_payment, query_payment`

### 4.3 Flow
1. **Seller** `create_order` with `merchant_name="FinVibe"`, `pay_to=<seller identity wallet>`, `cart_mandate`:
   - `amount.currency` must be `USD`; **do not** supply `merchant_authorization`
   - must include `contents.id`, `contents.cart_expiry` (RFC3339), `contents.payment_request.method_data[]`, `contents.payment_request.details`
   - each `method_data`: `supported_methods: ["https://www.x402.org/"]`, `data.x402Version: 2`, network/token values from `get_chain_config`
   - returns `flow_id`, `payment_request_id`, `payment_url` → persist both IDs
   - put our own `terms` (sku, request params hash, SLA seconds, seller identity) into `contents` where the schema allows (e.g. item description/metadata); also store full terms in ledger and compute `terms_hash` (RFC 8785 canonical JSON → keccak256)
2. **Buyer** `prepare_payment(flow_id, payer, protocol)` → `eip712, cart_hash, token_total_raw, quote_expires_at, pay_to, payer, payment_request_id, payment_payload, payment_mandate_contents`
3. **Buyer** policy check (§5.2), then signs `eip712` exactly as returned (viem `signTypedData`, local testnet key). Preserve domain/types/primaryType/message.
4. **Buyer** `finalize_payment(signature, payment_payload, payment_mandate_contents, cart_hash)` → `payment_mandate_json`
5. **Buyer** `submit_payment(payment_mandate_json)` → `payment-submitted` (not final)
6. **Both** poll `query_payment(flow_id | payment_request_id, expected_merchant_name="FinVibe")` every 15 s.
   - continue: `payment-submitted, payment-verified, payment-processing, payment-included, payment-timeout`
   - stop: `payment-safe` (half confirmations, NOT final), `payment-finalized` (final), `payment-failed` (record `status_reason`)
   - `attribution_verified` must be `true` before claiming team attribution
   - tx hash: `payment.tx_signature` (empty before broadcast)
   - >10 min without terminal state → show "Pending confirmation", keep IDs, keep polling; never create a replacement order
7. Quote validity 5 min (`quote_expires_at`). On expiry or Gateway error `30043` → `prepare_payment` again, re-sign new `eip712`. Never reuse old signature.
8. Fees: read `gas_fee_advanced` from order. `true` → platform advances gas; `false` → included in authorization.

### 4.4 Approval mode
Guide requires user confirmation before signing and before submission for interactive agents. Implement `APPROVAL_MODE`:
- `manual` — CLI/dashboard prompt shows `pay_to`, `payer`, `token_total_raw` before sign and before submit (use for first real payment + video)
- `policy` — auto-approve only if within budget policy (§5.2); log the approval decision as an event

### 4.5 Adapter interface (`packages/hsp`)
```ts
interface HspClient {
  listTools(): Promise<string[]>;
  getChainConfig(): Promise<ChainConfig>;
  createOrder(input: CreateOrderInput): Promise<{ flowId: string; paymentRequestId: string; paymentUrl: string; raw: unknown }>;
  getOrder(flowId: string): Promise<unknown>;
  preparePayment(input: { flowId: string; payer: `0x${string}`; protocol: 'eip3009' | 'permit2' }): Promise<PreparedPayment>;
  finalizePayment(input: { signature: `0x${string}`; prepared: PreparedPayment }): Promise<{ paymentMandateJson: unknown }>;
  submitPayment(paymentMandateJson: unknown): Promise<{ status: string; raw: unknown }>;
  queryPayment(input: { flowId?: string; paymentRequestId?: string }): Promise<PaymentStatus>;
}
```
Implementations: `McpHspClient` (real, `@modelcontextprotocol/sdk` Streamable HTTP client) and `MockHspClient` (offline; every record it produces carries `simulated: true`). Select via `HSP_MODE=mcp|mock`. Log every raw request/response (minus signatures' private material — signatures themselves are fine to store) to `data/hsp-log.jsonl`.

---

## 5. Components

### 5.1 Seller service — `apps/seller` (Fastify, TypeScript)
- `GET /.well-known/agent-card.json` — name, skills (`fx-quote`), price, SLA, payment method HSP
- `POST /quotes/terms` `{ from:"USD", to:"KES", amount:500, sellerId }` → terms `{ sku, priceUsd, slaSeconds:60, requestHash, sellerId, payTo }` + creates HSP order → returns terms + `flowId, paymentRequestId`
- `POST /quotes/deliver` `{ flowId }` → seller calls `queryPayment`; only if `payment-safe|payment-finalized` returns:
  ```json
  { "flowId":"...", "from":"USD", "to":"KES", "amount":500, "rate":129.4, "recipientGets":64700,
    "quotedAt":"RFC3339", "validUntil":"RFC3339", "source":"demo rate table",
    "termsHash":"0x...", "sellerSig":"0x..." }
  ```
  `sellerSig` = EIP-191 signature by seller identity key over keccak256(canonical(payload without sellerSig)).
- Fault injection per seller identity / per order: `FAULT_MODE=none|fail|timeout` and `FAULT_RATE` (0–1). `fail` → HTTP 503; `timeout` → hang > SLA. Per-order override header `X-Demo-Fault` for hero orders (log that it was induced).
- **Upstream resale forward**: after payment reaches `payment-safe`, seller transfers `UPSTREAM_SHARE` (default 0.8) of received token amount to `UPSTREAM_WALLET` via plain ERC-20 `transfer` on the payment network. Do this for T1 and T2 alike. Record tx hash.
- Seller emits events to Ledger: `ORDER_CREATED`, `PAYMENT_OBSERVED`, `DELIVERY_SERVED`, `DELIVERY_FAILED`, `UPSTREAM_TRANSFER_SENT`.

### 5.2 Buyer agent — `apps/buyer` (TypeScript CLI + small loop)
- Input: natural-language request → LLM (Anthropic API, model via env) → `{from,to,amount}`; fallback regex parser if no API key.
- Discover seller via agent card → `POST /quotes/terms`.
- **Budget policy** (`policy.json`): `maxPerOrderUsd`, `maxDailyUsd`, `allowedSkus`, `maxSlaSeconds`. Reject if violated; log decision.
- Pay via HSP flow (§4.3) with `APPROVAL_MODE`.
- Delivery: wait for payment terminal state, then `POST /quotes/deliver` with retries (`MAX_ATTEMPTS=3`, backoff 5 s), each attempt logged (`DELIVERY_ATTEMPT {n, httpStatus, latencyMs, error}`).
- Validation of delivered quote: currency pair matches request, amount matches, `quotedAt` within `[paidAt - 5s, now]`, `validUntil > now`, `termsHash` equals terms received pre-payment, `sellerSig` recovers to seller identity address.
- **Receipt**: buyer signs (EIP-191, buyer key) `{ flowId, paymentRequestId, termsHash, outcome: DELIVERED|NOT_DELIVERED|INVALID_DELIVERY, deliveredPayloadHash|null, attempts:[...], signedAt }` → POST to Ledger.
- **Heartbeat**: every 10 s `POST /ingest/heartbeat {agent:"buyer", ts}`. `REPORTING=off` (per-order flag for T3) stops heartbeats + receipt posting for that order; log locally that the gap was induced for the demo.

### 5.3 Ledger — `apps/ledger` (Fastify + SQLite via better-sqlite3/drizzle)
- Ingest endpoints: `/ingest/seller-event`, `/ingest/receipt`, `/ingest/heartbeat`
- Pollers: HSP `queryPayment` for non-terminal orders (15 s); chain watcher (viem) for ERC-20 `Transfer` events **from** seller identity wallets → links outbound transfers to the most recent settled order of that seller within `OUTFLOW_WINDOW_SEC` (default 600).
- Receipt verification: recover signer == configured buyer address; `termsHash` matches order.
- Reconciliation engine (§7) runs on every new event + every 15 s; writes `verdicts` with `rule_version`.
- Evidence bundle builder + anchoring (§8).
- Read API for dashboard: `/orders`, `/orders/:id`, `/sellers`, `/cases/:id/evidence`.

### 5.4 Dashboard — `apps/dashboard` (Next.js App Router, Tailwind)
- **Orders**: table — order id, seller, amount, HSP status, outflow flag, receipt outcome, verdict badge, SIMULATED badge if applicable
- **Order detail**: vertical timeline with timestamps and links: terms (+hash) → HSP order (flow_id) → approval decision → signature → submitted → settled (tx link to explorer) → upstream transfer (tx link) → delivery attempts → buyer receipt (signature verified ✓/✗) → verdict + rule that fired → anchor tx link. Button: "Explain case" (LLM summary from the evidence bundle; label as AI-generated explanation).
- **Compare view**: T1 vs T2 side by side (same on-chain flow, different receipt, different verdict) — this is the demo hero screen
- **Sellers**: per-seller orders, completed, non-delivery, insufficient evidence, non-delivery rate, outflow co-occurrence, escalation flag
- **Evidence**: canonical JSON viewer + "recompute hash" button + on-chain anchor lookup
- Dashboard reads **only** from Ledger (works even if HSP is unreachable)

### 5.5 Contract — `contracts/` (Foundry)
```solidity
contract EvidenceRegistry {
    event CaseAnchored(bytes32 indexed caseId, bytes32 evidenceHash, uint8 verdict, uint32 ruleVersion, string uri, uint256 ts);
    address public operator;
    mapping(bytes32 => bytes32) public evidenceOf;
    function anchor(bytes32 caseId, bytes32 evidenceHash, uint8 verdict, uint32 ruleVersion, string calldata uri) external; // onlyOperator; one anchor per caseId unless superseding with higher ruleVersion
}
```
- Tests: only operator, no overwrite without higher ruleVersion, event fields
- Deploy: HSK testnet (chain 133, RPC `https://testnet.hsk.xyz`) first; HSK mainnet (chain 177, explorer `https://hsk.blockscout.com`) when selected for demo (~0.1 HSK gas budget). Verify contract on explorer if possible.

---

## 6. Data model (SQLite)

```
orders(id PK, seller_id, flow_id, payment_request_id, terms_json, terms_hash, price_usd, sla_seconds,
       created_at, simulated BOOL, induced_fault TEXT NULL, induced_reporting_off BOOL)
payments(order_id FK, status, status_reason, tx_hash, network, payer, pay_to, token_total_raw,
         attribution_verified, settled_at, last_polled_at, raw_json)
transfers(id PK, order_id FK NULL, seller_id, from_addr, to_addr, token, amount_raw, tx_hash, block_time)
delivery_attempts(id PK, order_id FK, n, http_status, latency_ms, error, at)
receipts(order_id FK, outcome, delivered_payload_hash, attempts_json, buyer_sig, sig_valid BOOL, signed_at)
heartbeats(agent, ts)
verdicts(order_id FK, verdict, flags_json, rule_fired, rule_version, decided_at)
anchors(case_id PK, order_id FK, evidence_hash, chain_id, tx_hash, uri, anchored_at)
events(id PK, order_id NULL, source, type, payload_json, at)   -- append-only audit log
```

---

## 7. Reconciliation rules (deterministic, `RULE_VERSION = 1`)

Definitions per order:
- `settled` = payment status ∈ {`payment-safe`, `payment-finalized`}; `settled_at` = first time observed
- `deadline` = `settled_at + sla_seconds + GRACE_SEC` (GRACE_SEC default 30)
- `valid_receipt_delivered` = receipt.outcome == `DELIVERED` AND sig_valid AND terms_hash matches
- `buyer_observed_window` = heartbeats exist with no gap > `HEARTBEAT_GAP_SEC` (default 30) across `[settled_at, deadline]`
- Flag `RAPID_OUTFLOW` = linked outbound transfers ≥ `OUTFLOW_SHARE` (0.7) of received amount within `OUTFLOW_WINDOW_SEC` of `settled_at`. **Context only; never a verdict by itself.**

Verdict precedence:
1. status == `payment-failed` → `PAYMENT_FAILED`
2. not settled → `PENDING_PAYMENT`
3. `valid_receipt_delivered` and receipt.signed_at ≤ deadline → `COMPLETED`
4. now ≤ deadline → `AWAITING_DELIVERY`
5. receipt.outcome ∈ {`NOT_DELIVERED`, `INVALID_DELIVERY`} with sig_valid, OR (no receipt AND buyer_observed_window AND ≥1 failed attempt logged) → `NON_DELIVERY_SUSPECTED`
6. otherwise (no receipt and observation gap) → `INSUFFICIENT_EVIDENCE`

Seller escalation (Sellers page), rolling window = all orders in demo:
- `REFER_TO_REVIEW` if `non_delivery_count ≥ 3` AND `non_delivery_rate ≥ 0.3`
- add note "repeated non-delivery with rapid outflow — consider AML review" if ≥ 2 of those orders also have `RAPID_OUTFLOW`
- Wording in UI: "review", never "fraud"/"laundering".

Unit tests (vitest) must cover every precedence branch, including T1/T2/T3 fixtures with identical transfer data.

---

## 8. Evidence bundle & anchoring
- Bundle = `{ caseId, ruleVersion, verdict, flags, order:{terms, termsHash, flowId, paymentRequestId}, payment:{status, txHash, network, attributionVerified}, transfers:[...], attempts:[...], receipt:{...buyerSig}, generatedAt }`
- `caseId = keccak256(flowId)`; `evidenceHash = keccak256(RFC8785(bundle))` (npm `canonicalize`)
- Anchor when verdict becomes terminal (`COMPLETED`, `NON_DELIVERY_SUSPECTED`, `INSUFFICIENT_EVIDENCE`, `PAYMENT_FAILED`). Store bundle at `data/evidence/<caseId>.json`, served at `/cases/:id/evidence`; `uri` = that path or public URL.
- `ANCHOR_CHAIN=hsk-testnet|hsk-mainnet`.

---

## 9. Repo structure & stack
```
deliveryledger/
  CLAUDE.md
  docs/SPEC.md            # this file
  docs/DEMO_SCRIPT.md
  packages/hsp/           # HspClient (mcp + mock), types
  packages/shared/        # canonical json, hashing, sig helpers, zod schemas, env loader
  apps/seller/
  apps/buyer/
  apps/ledger/
  apps/dashboard/
  contracts/              # Foundry
  scripts/
    hsp-check.ts          # health + list tools + get_chain_config, no orders
    pay-once.ts           # single real 1 USD payment end-to-end (manual approval)
    run-hero.ts           # T1, T2, T3
    run-batch.ts          # seller aggregation orders
  docker-compose.yml
  .env.example
  README.md
```
Stack: Node 20+, pnpm workspaces, TypeScript strict, viem, zod, Fastify, better-sqlite3 (+drizzle optional), Next.js + Tailwind, vitest, Foundry, `@modelcontextprotocol/sdk`, `@anthropic-ai/sdk` (optional).

`.env.example`
```
HSP_MODE=mcp                     # mcp | mock
HSP_MCP_URL=https://mcp-qa.hashkeymerchant.com/
MERCHANT_NAME=FinVibe
APPROVAL_MODE=manual             # manual | policy
BUYER_PRIVATE_KEY=               # TESTNET ONLY
SELLER_ALPHA_PRIVATE_KEY=        # TESTNET ONLY
SELLER_BETA_PRIVATE_KEY=
SELLER_GAMMA_PRIVATE_KEY=
UPSTREAM_WALLET=0x...
UPSTREAM_SHARE=0.8
PAYMENT_RPC_URL=                 # RPC for the network get_chain_config returns (e.g. Sepolia)
HSK_TESTNET_RPC=https://testnet.hsk.xyz
HSK_MAINNET_RPC=
OPERATOR_PRIVATE_KEY=            # anchoring; testnet first
EVIDENCE_REGISTRY_ADDRESS=
ANCHOR_CHAIN=hsk-testnet
ANTHROPIC_API_KEY=               # optional
LEDGER_URL=http://localhost:4000
SELLER_URL=http://localhost:4100
```

---

## 10. Milestones (KST)

**M0 — today 11/30 (blocking everything)**
- [ ] Scaffold monorepo, shared env/zod, `HspClient` (mcp + mock)
- [ ] `pnpm hsp:check` → health ok, 8 tools listed, `get_chain_config` printed and saved to `data/chain-config.json` *(needs IP allowlist)*
- [ ] Human: fund buyer wallet with the returned token; approvals if permit2
- [ ] `pnpm pay:once` → one real payment reaches `payment-safe|finalized`, `attribution_verified=true`, tx hash printed
- Acceptance: one real HSP payment linked by `flow_id` across create → prepare → finalize → submit → query, raw logs in `data/hsp-log.jsonl`
- If allowlist not confirmed by tonight: build everything against `MockHspClient`, keep `pay:once` ready.

**M1 — 12/1**
- [ ] Seller service (terms, HSP order, deliver, fault injection, upstream forward)
- [ ] Buyer agent (NL parse, policy, pay, deliver retries, validation, signed receipt, heartbeat)
- [ ] Ledger ingest + HSP poller + chain watcher + DB
- [ ] `pnpm demo:hero` produces T1, T2, T3 with real HSP payments
- Acceptance: DB contains all three orders with payment tx hashes, transfers, attempts, receipts (T3 without receipt)

**M2 — 12/2**
- [ ] Reconciliation engine + unit tests (all branches green)
- [ ] Dashboard: orders, detail timeline, compare T1 vs T2, sellers, evidence
- [ ] EvidenceRegistry tests + deploy to HSK testnet; anchoring live for terminal verdicts
- [ ] `pnpm demo:batch` for seller aggregation
- [ ] Docker compose; deploy to Lightsail; rerun hero orders from Lightsail IP
- Acceptance: from a fresh browser, the Lightsail URL shows T1/T2/T3 with correct verdicts and anchor tx links

**M3 — 12/3 by 12:00**
- [ ] README (English): problem, architecture diagram, HSP flow, how verdicts work, honest limitations, run instructions, contract addresses, tx links, roadmap (escrow hook, more sellers, AML escalation)
- [ ] Demo video ≤ 3 min (see §11)
- [ ] DoraHacks build submission: Git link, video, description, Track 2

**Cut list if behind (in order):** LLM case summary → batch runner real payments (use fewer + label) → compare view (use two tabs) → mainnet anchoring (testnet only). **Never cut:** real HSP for T1/T2/T3, signed receipts, verdict engine tests.

**Post-selection (12/4–12/5):** deploy EvidenceRegistry to HSK mainnet, re-anchor hero cases, rehearse live run from Lightsail.

---

## 11. Demo video script (~90–120 s)
1. (10 s) Hook: "An AI agent paid for FX data. HSP says the payment succeeded. Did it get the data?"
2. (15 s) Buyer gets NL request → terms → policy approval → HSP payment (show flow_id, payment-safe, tx link).
3. (25 s) T1 and T2 compare view: same settlement, same 80% outflow within a minute. Open receipts: T1 delivered quote (valid signature), T2 three failed attempts → `NON_DELIVERY_SUSPECTED`.
4. (15 s) T3: settlement fine, buyer reporting gap → `INSUFFICIENT_EVIDENCE`, "confirm receipt first".
5. (15 s) Sellers page: vendor-gamma repeated non-delivery → review flag (AML hook).
6. (15 s) Evidence bundle → recompute hash → matches on-chain anchor on HSK Chain.
7. (5 s) Close: "HSP settles the payment. DeliveryLedger proves what was delivered."

---

## 12. Guardrails
- Testnet keys only; `.env` gitignored; add a pre-commit check that greps for `PRIVATE_KEY=0x` in tracked files.
- No secrets or full signatures of private material in logs; tx hashes and public signatures are fine.
- Respect HSP guide: no duplicate orders on uncertainty — query first; no reuse of expired quotes; no self-built JWT/x402.
- Every induced fault / reporting gap is logged as `induced=true` and shown in the UI as "demo-induced".
- `SIMULATED` label on anything not from real HSP.
- Don't retry a blocked (non-allowlisted) endpoint in a loop; fail fast with a clear message.

## 13. Open items (track in CLAUDE.md)
- [ ] IP allowlist confirmation (local + Lightsail)
- [ ] Which network/token `get_chain_config` returns; `payment_protocol` (eip3009 vs permit2)
- [ ] Whether `cart_mandate.contents` schema has a field for item description/metadata to embed terms
- [ ] Minimum order amount accepted by HSP QA (start with 1 USD per guide example; try lower later)
- [ ] Circle faucet daily limit → caps how many real batch orders we can run
