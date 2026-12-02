# DoraHacks submission (draft)

Every TODO is filled from real results. Do not submit a TODO, and remove any sentence that is not true on the day.

> **Current status:** payments are simulated (HSP allowlist pending). EvidenceRegistry and DeliveryBoard are deployed on HSK testnet and the DeliveryBoard transactions are real. No case anchored yet. Sections marked (after real run) describe what the code does, and may be submitted as results only once the hero run has passed on real HSP.

| Field | Value |
|---|---|
| Name | DeliveryLedger |
| Team / merchant_name | FinVibe |
| Track | Track 2: Agent Payments & A2A Settlement (HSP) |
| One-liner | HSP settles the payment. DeliveryLedger shows what was posted, and lets anyone check it. |
| DoraHacks build | https://dorahacks.io/build/52826 |
| Git | https://github.com/SangJun-Pyo/deliveryledger |
| Video | https://youtu.be/MKOiqT0fBEk (variant B: HSP access pending, payments simulated, HSK Chain transactions real) |
| Live demo | https://deliveryledger.markovgames.com (How it works) |
| Lab | https://deliveryledger.markovgames.com/lab |
| Proof | https://deliveryledger.markovgames.com/proof |
| DeliveryBoard (HSK testnet, 133) | https://testnet-explorer.hskchain.net/address/0x8f502F99b032bd8d74b002AEE4c64FEcE307348B |
| EvidenceRegistry (HSK testnet, 133) | https://testnet-explorer.hskchain.net/address/0xdbf8a80d6216707c4955696a1b40ad8e33950211 |
| Hero transactions | Board transactions: README. TODO real T1 and T5 payment tx and anchors |

## Short description

An AI agent pays another agent through HSP. The payment settles. Did the service arrive? DeliveryLedger makes the seller commit to its exact answer on HSK Chain before payment and post it encrypted afterwards. It links that to the order's terms, the HSP settlement and the buyer's signed receipt. If the content is disputed, the buyer can prove what the ciphertext decrypts to, and anyone can check it against the commitment.

## Description

**Problem.** HSP proves that a payment was authorized and settled, not that the purchased service was delivered, and its merchant docs expose no refund or dispute API. Operators handling "I paid but got nothing" stitch the story together by hand.

**Insight.** Forwarding received funds within a minute looks suspicious on-chain, but fund flow alone cannot tell legitimate resale from non-delivery. The missing data is what was actually posted, and whether it is what the seller committed to.

**What we built.** A buyer agent that checks a seller's terms against a budget policy, pays through HSP Agentic Payment over MCP, reads the encrypted delivery from HSK Chain, checks it against the commitment and signs a receipt. A seller agent with three identities. A ledger that reads payment state from HSP and transfers from the chain, applies deterministic rules, aggregates exceptions per seller and anchors each case's evidence hash in our EvidenceRegistry contract. A dashboard that shows the whole trail and lets anyone recompute the hash in the browser.

**Chain witness.** The seller commits to the exact payload on HSK Chain before payment and posts it encrypted to the buyer afterwards. Anyone can re-check whether something was posted by the deadline. If the posted content is disputed, anyone can check it against the pre-payment commitment: the buyer can prove what the ciphertext decrypts to without its private key and without the seller's cooperation. Commitments and verifiable encryption are known ideas; our difference is commitment before payment, encrypted posting on HSK Chain, and decryption a third party can re-check, for HSP agent-to-agent data sales.

**Demo.** Same money pattern, different outcomes: completed, not posted by the deadline, posted although the buyer reports nothing, committed payload verified after a buyer complaint, committed payload mismatch proven by the buyer. Faults, the reporting gap and the false claim are switched on for the demo and labeled as such. Payments are simulated until HSP access opens; the DeliveryBoard transactions are real.

**HSP integration (after real run).** get_chain_config, create_order, prepare_payment, finalize_payment, submit_payment and query_payment over Streamable HTTP MCP. HSP outputs are passed through unchanged, calls are validated against the live schema first, and attribution is checked through expected_merchant_name.

**HSK Chain (after real run).** EvidenceRegistry stores one evidence hash per case, with verdict code and rule version. Only a higher rule version can supersede it.

**Not claimed.** A receipt is the buyer's signed statement, not absolute truth. One exception is not an accusation; the outcome is human review. No AI decides verdicts. Data quality is not verified, and posting is not reading. Our proof code has not been audited. Anything not from real HSP is labeled SIMULATED.

**Next.** Seller bond compensation for orders not posted by the deadline, escrow hook, independent sellers and buyers, countersigned receipts, AML case escalation.

## Tech stack

- Agents and ledger: TypeScript (strict), Node 22, Fastify, better-sqlite3, zod, viem, pnpm workspaces
- Payments: HSP Agentic Payment (QA) via the MCP SDK over Streamable HTTP; EIP-712 signing with viem
- Evidence: RFC 8785 canonical JSON, keccak256, EIP-191 signed receipts and quotes
- Contracts: Solidity, Foundry, HSK Chain (EvidenceRegistry, DeliveryBoard with EIP-712 relayed actions)
- Delivery encryption: ECIES on secp256k1 (ECDH, HKDF-SHA256, AES-256-GCM) with Node's built-in crypto; Schnorr and Chaum-Pedersen proofs with @noble/curves
- Dashboard: Next.js 16, React 19, Tailwind 4
- AI: Claude through the Anthropic SDK, for request parsing and case explanations only (optional; off without an API key)
- Tests and deployment: Vitest, Forge, Playwright, Docker Compose

## Checklist for 2026-12-03 (internal 12:00, hard deadline 13:00 KST)

- [ ] T1 and T5 (then T2 to T4) paid on real HSP, `attribution_verified = yes`, anchors present; otherwise the simulated wording stays
- [ ] `pnpm report` and `pnpm measure` run, README results committed, README status note updated
- [ ] No TODO left here; "(after real run)" markers and the status note removed or the sentence deleted
- [ ] `pnpm check:secrets` passes; `.env`, `data/`, `*.local.md` and `*.pem` not in the repo or its history
- [ ] Repository is public and opens while logged out
- [ ] Dashboard opens from a phone on mobile data (its address becomes public)
- [ ] Video version matches reality (A: real HSP, B: HSP pending)
- [ ] Video plays while logged out
- [ ] Registration and build submission both completed
