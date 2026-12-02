# DoraHacks submission (draft)

Every TODO is filled from real results. Do not submit a TODO, and remove any sentence that is not true on the day.

> **Current status (2 December 2026):** three real HSP QA payments in Sepolia USDC (a 1 USD check, T1 and T5), each HSP `payment-safe` with attribution verified (last HSP response) and the transfer confirmed on Sepolia. T1 (`COMPLETED`) and T5 (`COMMITTED_PAYLOAD_MISMATCH`, buyer proof on chain) are anchored in EvidenceRegistry. T2 to T4 and the Lab's live runs use simulated payments; their DeliveryBoard transactions are real.

| Field | Value |
|---|---|
| Name | DeliveryLedger |
| Team / merchant_name | FinVibe |
| Track | Track 2: Agent Payments & A2A Settlement (HSP) |
| One-liner | HSP settles the payment. DeliveryLedger shows what was posted, and lets anyone check it. |
| DoraHacks build | https://dorahacks.io/build/52826 |
| Git | https://github.com/SangJun-Pyo/deliveryledger |
| Video | https://youtu.be/MKOiqT0fBEk (variant B, recorded before HSP access: payments simulated, HSK Chain transactions real). TODO upload variant A (real T1 and T5) and replace this link |
| Live demo | https://deliveryledger.markovgames.com (How it works) |
| Lab | https://deliveryledger.markovgames.com/lab |
| Proof | https://deliveryledger.markovgames.com/proof |
| DeliveryBoard (HSK testnet, 133) | https://testnet-explorer.hskchain.net/address/0x8f502F99b032bd8d74b002AEE4c64FEcE307348B |
| EvidenceRegistry (HSK testnet, 133) | https://testnet-explorer.hskchain.net/address/0xdbf8a80d6216707c4955696a1b40ad8e33950211 |
| Real HSP payments (Sepolia) | pay:once https://sepolia.etherscan.io/tx/0x7e3640e3e4c8efd75af08eb6de63d70893529a657bc9f1989fee1b87736373c3 · T1 https://sepolia.etherscan.io/tx/0x5c2170fcb6406f7a51198304bb48f02b6afb47ea569bd6bab48d8c5bdd34d171 · T5 https://sepolia.etherscan.io/tx/0x9a85ff40138735a8150765702bca35f139efbc2c963d9c9d2883e1fb7901eff5 |
| Anchors (HSK testnet) | T1 https://testnet-explorer.hskchain.net/tx/0x2c7b0eb983549bd1f7a7c0f1e0ddd9d507e45edc42a5e3e3f1ca0c18acbae457 · T5 https://testnet-explorer.hskchain.net/tx/0xc03ba66151cceba7ae6b2ab745fd9b13e89f45f267763a62188db0fd9ad6943e |
| T5 buyer proof (HSK testnet) | https://testnet-explorer.hskchain.net/tx/0xe0888f49e8a08002bdb1f212899b2da1370c4db9a839197b500ccc46e3cb83ba |
| SellerBond (HSK testnet) | https://testnet-explorer.hskchain.net/address/0xf91cf098FBed3BF22C4bb6cf02f3dd3d42AC5E7C (test token DLBOND https://testnet-explorer.hskchain.net/address/0x18d4E6B00164B0be5a564512350e3942f1EF9bE4) |
| All hero transactions | README (status table, results and board blocks) |

## Short description

An AI agent pays another agent through HSP. The payment settles. Did the service arrive? DeliveryLedger makes the seller commit to its exact answer on HSK Chain before payment and post it encrypted afterwards. It links that to the order's terms, the HSP settlement and the buyer's signed receipt. If the content is disputed, the buyer can prove what the ciphertext decrypts to, and anyone can check it against the commitment.

## Description

**Problem.** HSP proves that a payment was authorized and settled, not that the purchased service was delivered, and its merchant docs expose no refund or dispute API. Operators handling "I paid but got nothing" stitch the story together by hand.

**Insight.** Forwarding received funds within a minute looks suspicious on-chain, but fund flow alone cannot tell legitimate resale from non-delivery. The missing data is what was actually posted, and whether it is what the seller committed to.

**What we built.** A buyer agent that checks a seller's terms against a budget policy, pays through HSP Agentic Payment over MCP, reads the encrypted delivery from HSK Chain, checks it against the commitment and signs a receipt. A seller agent with three identities. A ledger that reads payment state from HSP and transfers from the chain, applies deterministic rules, aggregates exceptions per seller and anchors each case's evidence hash in our EvidenceRegistry contract. A dashboard that shows the whole trail and lets anyone recompute the hash in the browser.

**Chain witness.** The seller commits to the exact payload on HSK Chain before payment and posts it encrypted to the buyer afterwards. Anyone can re-check whether something was posted by the deadline. If the posted content is disputed, anyone can check it against the pre-payment commitment: the buyer can prove what the ciphertext decrypts to without its private key and without the seller's cooperation. Commitments and verifiable encryption are known ideas; our difference is commitment before payment, encrypted posting on HSK Chain, and decryption a third party can re-check, for HSP agent-to-agent data sales.

**Demo.** Same money pattern, different outcomes: completed, not posted by the deadline, posted although the buyer reports nothing, committed payload verified after a buyer complaint, committed payload mismatch proven by the buyer. Faults, the reporting gap and the false claim are switched on for the demo and labeled as such. T1 and T5 were paid on real HSP QA in Sepolia USDC; T2 to T4 use simulated payments. All DeliveryBoard transactions are real.

**HSP integration.** get_chain_config, create_order, prepare_payment, finalize_payment, submit_payment and query_payment over Streamable HTTP MCP. HSP outputs are passed through unchanged, calls are validated against the live schema first, and attribution is checked through expected_merchant_name. The payment token is chosen from the live get_chain_config list (Sepolia USDC, eip3009); the buyer agent signs only after checking payee, token, chain, amount and cap. HSP settlement, submit to payment-safe: about 3 minutes in our runs.

**HSK Chain.** EvidenceRegistry stores one evidence hash per case, with verdict code and rule version. Only a higher rule version can supersede it.

**Not claimed.** A receipt is the buyer's signed statement, not absolute truth. One exception is not an accusation; the outcome is human review. No AI decides verdicts. Data quality is not verified, and posting is not reading. Our proof code has not been audited. Anything not from real HSP is labeled SIMULATED.

**Seller bond (demo).** For orders not posted by the deadline only: the SellerBond contract on HSK testnet pays the buyer from its own read of the DeliveryBoard, and anyone can trigger the claim. The operator attests that the payment happened, because it is on another chain. Bonds are a test token (DLBOND, no value), not a refund. Shown once on T2 (simulated payment, real board): claim https://testnet-explorer.hskchain.net/tx/0xdb0c86563dda2767e5f1eaae155c39d0f75de2463a87cbf3c1b9ce12edf46c5f

**Next.** Bond compensation in a real token, escrow hook, independent sellers and buyers, countersigned receipts, AML case escalation.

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

- [x] T1 and T5 paid on real HSP, `attribution_verified = yes`, anchors present (12/2). T2 to T4 stay simulated and are labeled so
- [x] `pnpm report` and `pnpm measure` run, README results committed, README status note updated
- [ ] No TODO left here; "(after real run)" markers and the status note removed or the sentence deleted
- [ ] `pnpm check:secrets` passes; `.env`, `data/`, `*.local.md` and `*.pem` not in the repo or its history
- [ ] Repository is public and opens while logged out
- [ ] Dashboard opens from a phone on mobile data (its address becomes public)
- [ ] Video version matches reality: upload variant A (real T1 and T5), then replace the link here, in the README and in `VIDEO_URL`
- [ ] Video plays while logged out
- [ ] Registration and build submission both completed
