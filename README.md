# DeliveryLedger

**An AI agent paid for FX data. HSP confirmed the payment. But did the agent actually receive what it paid for?**

HSP settles the payment. DeliveryLedger proves what was delivered.

HSK Chain Horizon Hackathon, Seoul. Track 2: Agent Payments & A2A Settlement (HSP). Team `FinVibe`.

> **Status, 1 December 2026: mock only.** The code is complete and has been exercised end to end with an offline mock of HSP. **No real HSP payment has been made and no contract has been deployed yet.** Our access to the HSP QA endpoint is waiting for IP allowlisting. Every mock record is stored with `simulated = 1` and shown as `SIMULATED`. Transaction links and contract addresses are marked TODO until they exist.

## The problem

HSP proves that a payment was authorized and settled. It does not prove that the purchased service arrived. HSP's merchant docs expose payment states and failure reasons, but no refund or dispute API. When a buyer says "I paid and got nothing", an operator has to piece the story together from seller logs, HSP status, on-chain transfers and buyer logs.

DeliveryLedger links them per order:

1. the seller's terms and HSP order
2. the buyer's signed payment authorization
3. the HSP settlement result
4. the on-chain movement of the funds
5. **the buyer agent's own signed receipt of what it received**

A deterministic rule engine labels each order, exceptions are aggregated per seller, and the hash of each case's evidence is anchored on HSK Chain.

## The point of the demo

Forwarding received funds within a minute looks suspicious on-chain. But **fund flow alone cannot tell legitimate resale from non-delivery**. Three orders move money in the same pattern and are designed to get three different verdicts (so far confirmed on simulated orders only):

| | Money | Buyer's record | Verdict |
|---|---|---|---|
| T1 | settled, about 80% forwarded upstream | valid quote, receipt `DELIVERED` | `COMPLETED` |
| T2 | settled, about 80% forwarded upstream | three failed attempts, receipt `NOT_DELIVERED` | `NON_DELIVERY_SUSPECTED` |
| T3 | settled, about 80% forwarded upstream | reporting gap, no receipt | `INSUFFICIENT_EVIDENCE` |

T2's fault and T3's reporting gap are switched on for the demo. They are recorded as induced and shown as "demo-induced".

## Live results

<!-- results:start -->
**No real HSP payments have been recorded yet.** Every TODO below is filled by `pnpm report` from real records after `pnpm demo:hero`; nothing here is typed by hand.

| Order | HSP payment tx | Attribution verified | Upstream transfer tx | Verdict | Anchor tx (HSK Chain) |
|---|---|---|---|---|---|
| T1 | TODO | TODO | TODO | TODO | TODO |
| T2 | TODO | TODO | TODO | TODO | TODO |
| T3 | TODO | TODO | TODO | TODO | TODO |

EvidenceRegistry: TODO (not deployed yet)
<!-- results:end -->

## Architecture

```mermaid
flowchart LR
  user([Request in plain language]) --> buyer
  subgraph agents [Agents]
    buyer[QuoteBuyer<br/>policy, payment, validation, signed receipt]
    seller[FxQuoteVendor<br/>3 seller identities]
  end
  buyer -- terms, delivery --> seller
  seller -- create_order, query --> hsp[(HSP QA over MCP)]
  buyer -- prepare, finalize, submit --> hsp
  hsp -- settlement --> chain[(Payment chain)]
  seller -- upstream transfer --> chain
  buyer -- attempts, receipt, heartbeat --> ledger
  seller -- events --> ledger[Ledger<br/>rules, evidence]
  hsp -- query_payment --> ledger
  chain -- Transfer logs --> ledger
  ledger -- evidence hash --> registry[(EvidenceRegistry<br/>HSK Chain)]
  ledger --> dash[Dashboard]
```

| Path | What it is |
|---|---|
| `packages/hsp` | HSP MCP client, offline mock, guarded payment flow |
| `packages/shared` | RFC 8785 canonical JSON, hashes, EIP-191 signatures, schemas |
| `apps/seller` | Agent card, terms, signed quotes, fault injection, upstream transfer |
| `apps/buyer` | Request parsing, budget policy, payment, validation, signed receipt |
| `apps/ledger` | SQLite ledger, HSP poller, chain watcher, rules, evidence, anchoring |
| `apps/dashboard` | Next.js dashboard; reads only from the ledger |
| `contracts` | `EvidenceRegistry` (Foundry) |

## How HSP is used

1. The seller calls `create_order` with `merchant_name = FinVibe`. The hash of its terms goes into the order's item description.
2. The buyer calls `prepare_payment` and checks that payer, payee, token, chain and amount are exactly what it intended. It refuses to sign anything else.
3. The buyer signs the returned EIP-712 data locally, then calls `finalize_payment` and `submit_payment`. HSP outputs are passed through unchanged; no x402 payload, JWT or HSP hash is built here.
4. The buyer, the seller and the ledger each call `query_payment`. Only HSP's answer to the ledger's own query changes the recorded payment state.

Every call is checked against the live MCP tool schema before it is sent. If a submission's outcome is unknown, the code only queries: it never creates a replacement order and never reuses an expired quote.

## How a verdict is reached

Rules run in this order ([`rules.ts`](apps/ledger/src/rules.ts), rule version 1). No LLM takes part. The deadline is settlement + SLA + 30 s.

| # | Condition | Verdict |
|---|---|---|
| 1 | HSP reports `payment-failed` | `PAYMENT_FAILED` |
| 2 | not settled | `PENDING_PAYMENT` |
| 3 | `DELIVERED` receipt, valid signature, matching terms, signed by the deadline | `COMPLETED` |
| 4 | deadline not reached | `AWAITING_DELIVERY` |
| 5 | buyer-signed negative receipt; or no receipt, buyer observed throughout, and a failed attempt logged | `NON_DELIVERY_SUSPECTED` |
| 6 | anything else | `INSUFFICIENT_EVIDENCE` |

- `RAPID_OUTFLOW` (70% or more forwarded within 10 minutes) is a context flag. It never decides a verdict.
- A receipt without a valid buyer signature counts as no receipt.
- Heartbeats are stored at arrival time, so an observation gap cannot be filled in later.
- A seller is referred to review at 3 or more suspected non-deliveries and a rate of 30% or more. One exception is not an accusation.

**Evidence.** After the deadline the case is frozen as a JSON bundle. Its hash is `keccak256(RFC 8785 JSON)`, and `EvidenceRegistry` stores that hash under `keccak256(flow_id)`. An anchor can be replaced only under a higher rule version. The dashboard recomputes the hash in your browser and compares it with the chain.

## Why not escrow?

Per-call API purchases are instant-pay. Escrow adds latency, cost and the question of who validates. Even with escrow, *someone has to decide whether delivery happened*. The buyer-signed receipt and the evidence bundle are the input to that decision. An escrow hook is on the roadmap.

## Honest limitations

- A Payment Mandate proves neither delivery nor the signer's real identity, and we do not claim it does.
- A receipt is the buyer's statement. The signature proves who said it and that it was not changed, not that it is true. A dishonest buyer can sign `NOT_DELIVERED`; that is why the outcome is "review". The seller's own delivery record is kept next to it.
- The buyer, the sellers and the ledger are run by us in this demo. The receipt's signing time is the buyer's claim.
- Quotes come from a static rate table with jitter (`demo rate table`), not from a market feed.
- So far everything ran against our own mock of HSP. The `create_order` payload is provisional until we can read the live tool schema.
- HSP QA payments are on a testnet. Anything not from real HSP is labeled `SIMULATED`, kept out of anchoring, and excluded from the results above.
- Money flow is observed up to the moment a case is frozen (30 s after the deadline). Later transfers show up live, not in the bundle.
- Existing KYT tools can take customer-provided context too. We add a signed, per-order delivery record; we do not claim they only see addresses.

## Run it

Needs Node 22.12 or newer. pnpm comes with Node through corepack.

```bash
corepack pnpm install
corepack pnpm hooks:install        # blocks commits that contain keys
corepack pnpm test
corepack pnpm test:contracts
corepack pnpm e2e                  # clicks through the dashboard in Chrome, simulated data
```

**Offline, no keys** (everything is labeled `SIMULATED`):

```bash
corepack pnpm demo:view               # terminal 1
corepack pnpm dashboard:dev           # terminal 2, then open http://localhost:3000
```

**Real HSP QA.** Your egress IP must be on the HSP QA allowlist. Copy `.env.example` to `.env`, fill in testnet-only keys, and fund the wallets.

```bash
corepack pnpm hsp:check            # read-only: health, tools, chain config
corepack pnpm pay:once             # one 1 USD payment, approved by hand
corepack pnpm build:contracts
corepack pnpm deploy:registry      # then set EVIDENCE_REGISTRY_ADDRESS
corepack pnpm fund:sellers         # gas for the sellers, asks before sending
corepack pnpm demo:hero            # T1, T2, T3; rerunning resumes, never pays twice
corepack pnpm report               # writes the results table above
```

**Server:** `corepack pnpm env:push` lists which settings would be copied and sends them only with `-- --go`. The server `.env` has mode 600 and is injected by Compose at run time; it is not part of any image. Then `docker compose up -d --build` and `docker compose run --rm hero`. Only the dashboard is published.

## AI in this project

The buyer can use Claude to turn a plain-language request into a structured one, with a deterministic parser as fallback. The dashboard can ask Claude to explain a case, labeled as AI-generated. Neither can influence a verdict.

## Roadmap

- Escrow hook: release or hold on the recorded verdict
- Independent sellers and buyers, with receipts countersigned by both sides
- AML case escalation from repeated seller exceptions
- Third-party attestation of agent uptime instead of self-reported heartbeats
