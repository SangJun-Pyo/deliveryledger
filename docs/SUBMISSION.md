# DoraHacks submission (draft)

Fill every `[ ]` from real results. Do not submit a placeholder, and remove any sentence that is not true on the day.

**Project name:** DeliveryLedger
**Team / merchant_name:** FinVibe
**Track:** Track 2: Agent Payments & A2A Settlement (HSP)
**Tagline:** HSP settles the payment. DeliveryLedger proves what was delivered.

**Git:** [ ] **Video (3 min or less):** [ ] **Live dashboard:** [ ] **EvidenceRegistry:** [ ] address, chain

## Short description

An AI agent pays another agent through HSP. The payment settles. Did the service arrive? DeliveryLedger links each order's terms, HSP settlement and on-chain fund movement to the buyer agent's own signed receipt, labels it with deterministic rules, and anchors the evidence hash on HSK Chain.

## Full description

**Problem.** HSP proves that a payment was authorized and settled, not that the purchased service was delivered, and its merchant docs expose no refund or dispute API. Operators handling "I paid but got nothing" stitch the story together by hand.

**Insight.** Forwarding received funds within a minute looks suspicious on-chain, but fund flow alone cannot tell legitimate resale from non-delivery. The buyer-side receipt is the missing data.

**What we built.** A buyer agent that checks a seller's terms against a budget policy, pays through HSP Agentic Payment over MCP, validates the delivered quote and signs a receipt. A seller agent with three identities. A ledger that reads payment state from HSP and transfers from the chain, applies deterministic rules, aggregates exceptions per seller and anchors each case's evidence hash in our EvidenceRegistry contract. A dashboard that shows the whole trail and lets anyone recompute the hash.

**Demo.** Three orders, the same money pattern, three verdicts: completed, non-delivery suspected, insufficient evidence. The fault and the reporting gap are switched on for the demo and labeled as such.

**HSP integration.** create_order, prepare_payment, finalize_payment, submit_payment, query_payment and get_chain_config over Streamable HTTP MCP, with outputs passed through unchanged, live-schema validation before each call, and attribution checked through expected_merchant_name.

**Not claimed.** A receipt is the buyer's signed statement, not absolute truth. One exception is not an accusation; the outcome is human review. No AI decides verdicts.

**Next.** Escrow hook, independent sellers and buyers, countersigned receipts, AML case escalation.

## Checklist for 2026-12-03 (internal 12:00, hard deadline 13:00 KST)

- [ ] T1, T2, T3 paid on real HSP, `attribution_verified = yes`, anchors present
- [ ] `pnpm report` run, README results committed
- [ ] `docs/SPEC.md` contains organizer contact details: remove them or leave the file out before making the repo public
- [ ] Commit author email is acceptable to publish
- [ ] `pnpm check:secrets` passes; `.env` and `data/` not in the repo
- [ ] Dashboard opens from a phone on mobile data
- [ ] Video plays while logged out
- [ ] Registration and build submission both completed
