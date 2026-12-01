# DoraHacks submission (draft)

Every TODO is filled from real results. Do not submit a TODO, and remove any sentence that is not true on the day.

> **Current status: mock only.** No real HSP payment, no deployed contract. Sections marked (after real run) describe what the code does, and may be submitted as results only once the hero run has passed on real HSP.

| Field | Value |
|---|---|
| Name | DeliveryLedger |
| Team / merchant_name | FinVibe |
| Track | Track 2: Agent Payments & A2A Settlement (HSP) |
| One-liner | HSP settles the payment. DeliveryLedger proves what was delivered. |
| Git | TODO |
| Video | TODO |
| Live dashboard | TODO |
| EvidenceRegistry (HSK Chain) | TODO address, chain, explorer link |
| Hero transactions | TODO T1, T2, T3 payment tx; anchors |

## Short description

An AI agent pays another agent through HSP. The payment settles. Did the service arrive? DeliveryLedger links each order's terms, HSP settlement and on-chain fund movement to the buyer agent's own signed receipt, labels it with deterministic rules, and anchors the evidence hash on HSK Chain.

## Description

**Problem.** HSP proves that a payment was authorized and settled, not that the purchased service was delivered, and its merchant docs expose no refund or dispute API. Operators handling "I paid but got nothing" stitch the story together by hand.

**Insight.** Forwarding received funds within a minute looks suspicious on-chain, but fund flow alone cannot tell legitimate resale from non-delivery. The buyer-side receipt is the missing data.

**What we built.** A buyer agent that checks a seller's terms against a budget policy, pays through HSP Agentic Payment over MCP, validates the delivered quote and signs a receipt. A seller agent with three identities. A ledger that reads payment state from HSP and transfers from the chain, applies deterministic rules, aggregates exceptions per seller and anchors each case's evidence hash in our EvidenceRegistry contract. A dashboard that shows the whole trail and lets anyone recompute the hash in the browser.

**Demo (after real run).** Three orders, the same money pattern, three verdicts: completed, non-delivery suspected, insufficient evidence. The fault and the reporting gap are switched on for the demo and labeled as such.

**HSP integration (after real run).** get_chain_config, create_order, prepare_payment, finalize_payment, submit_payment and query_payment over Streamable HTTP MCP. HSP outputs are passed through unchanged, calls are validated against the live schema first, and attribution is checked through expected_merchant_name.

**HSK Chain (after real run).** EvidenceRegistry stores one evidence hash per case, with verdict code and rule version. Only a higher rule version can supersede it.

**Not claimed.** A receipt is the buyer's signed statement, not absolute truth. One exception is not an accusation; the outcome is human review. No AI decides verdicts. Anything not from real HSP is labeled SIMULATED.

**Next.** Escrow hook, independent sellers and buyers, countersigned receipts, AML case escalation.

## Tech stack

- Agents and ledger: TypeScript (strict), Node 22, Fastify, better-sqlite3, zod, viem, pnpm workspaces
- Payments: HSP Agentic Payment (QA) via the MCP SDK over Streamable HTTP; EIP-712 signing with viem
- Evidence: RFC 8785 canonical JSON, keccak256, EIP-191 signed receipts and quotes
- Contract: Solidity, Foundry, HSK Chain
- Dashboard: Next.js 16, React 19, Tailwind 4
- AI: Claude through the Anthropic SDK, for request parsing and case explanations only (optional; off without an API key)
- Tests and deployment: Vitest, Forge, Playwright, Docker Compose

## Checklist for 2026-12-03 (internal 12:00, hard deadline 13:00 KST)

- [ ] T1, T2, T3 paid on real HSP, `attribution_verified = yes`, anchors present
- [ ] `pnpm report` run, README results committed, README status note updated
- [ ] No TODO left here; "(after real run)" markers and the status note removed or the sentence deleted
- [ ] `pnpm check:secrets` passes; `.env`, `data/`, `*.local.md` and `*.pem` not in the repo or its history
- [ ] Repository is public and opens while logged out
- [ ] Dashboard opens from a phone on mobile data (its address becomes public)
- [ ] Video plays while logged out
- [ ] Registration and build submission both completed
