# SPEC Addendum B — Honest verdicts, buyer-side proof, cost/latency, bond (RULE_VERSION 3)

> Extends `docs/SPEC.md` and `docs/SPEC_ADDENDUM_A.md`. Where they conflict, this file wins.
> Scope tiers: **B1–B3 confirmed (do now)**, **B4 conditional (only after a real HSP QA payment works)**.
> **Priority override:** the moment the human says HSP is approved → commit current work, stop, run `hsp:check` → `pay:once` → **real T1**, then **real T5** (see §5). Return to this addendum afterwards.

## 0. Principles for this round
- A verdict name states **exactly the fact that was verified**, nothing more. Every verdict gets a row in a README glossary: "what is proven / what is NOT proven".
- "Public evidence moves money" is claimed **only** where a contract checks the condition itself (B4: not posted by deadline). Everywhere else we say "anyone can re-check the decision".
- No rule forces a seller to publish paid data. Reveals are voluntary (seller) or buyer-side (B2).

## B1. Verdict renames and rule changes → RULE_VERSION 3 (keep v1, v2 code for comparison)

| v2 | v3 | What is proven | Not proven |
|---|---|---|---|
| `NON_DELIVERY_PROVEN` | `NOT_POSTED_BY_DEADLINE` | No `Delivered` event on DeliveryBoard by `deliverBy + GRACE` (all blocks up to deadline read) | That nothing was sent off-chain |
| `DELIVERED_ONCHAIN` | `POSTED_ONCHAIN` | Ciphertext was posted by deadline | That the buyer read it, or that it opens |
| `BUYER_CLAIM_CONTRADICTED` | removed | — | — |
| (new) | `COMMITTED_PAYLOAD_VERIFIED` | Public decryption of the posted ciphertext yields a payload whose hash equals the pre-payment commitment and passes schema checks | That the buyer agent actually read it; data quality |
| `INVALID_DELIVERY_PROVEN` | `COMMITTED_PAYLOAD_MISMATCH` | Public decryption yields a payload that does not match the commitment, or fails schema | — |
| `DISPUTE_AWAITING_REVEAL`, `INVALID_DELIVERY_PRESUMED` | `POSTED_ONCHAIN_DISPUTED` | Posted, buyer signed a complaint, no public decryption yet | Who is right. No automatic consequence |
| `COMPLETED` | `COMPLETED` | Posted + buyer-signed receipt says commitment matched | — |

Flags (context, never verdicts): `RAPID_OUTFLOW`, `LATE_POST`, `BUYER_CLAIM_NOT_SUPPORTED_BY_PAYLOAD` (buyer complained, payload later verified).

Precedence v3 (after PAYMENT_FAILED / PENDING_PAYMENT / NO_COMMITMENT / AWAITING_DELIVERY):
1. no post by deadline (all blocks read) → `NOT_POSTED_BY_DEADLINE`
2. public decryption exists (seller reveal or buyer proof, §B2) → match & schema ok ? `COMMITTED_PAYLOAD_VERIFIED` : `COMMITTED_PAYLOAD_MISMATCH`
3. buyer complaint (`NOT_DELIVERED` / `INVALID_DELIVERY`) signed **after** the post → `POSTED_ONCHAIN_DISPUTED` (complaints signed before the post are ignored, as in v2)
4. valid buyer receipt with commitment matched → `COMPLETED`
5. otherwise → `POSTED_ONCHAIN`

Seller escalation counts only `NOT_POSTED_BY_DEADLINE` and `COMMITTED_PAYLOAD_MISMATCH`. Buyer counter counts `BUYER_CLAIM_NOT_SUPPORTED_BY_PAYLOAD`.
Keep the v2 refinements (full SLA after late payment, deadline only after all blocks read, reveal window from receipt arrival where still relevant).
Dashboard: verdict glossary tooltip on every badge; show **"frozen bundle (rule vN, at T)"** vs **"live verdict"** separately so a later change is readable. Compare view: v1 vs v3.

## B2. Buyer-side proof of mismatch (no seller cooperation needed)

Problem: a cheating seller simply won't reveal its ephemeral key, so T5 currently depends on a seller confession.
Fix: the **buyer** proves what the ciphertext decrypts to, without revealing its private key.

- ECIES ciphertext contains ephemeral public key `R`. Buyer key pair `(b, B = b·G)`. Shared point `S = b·R`.
- Buyer publishes `S` plus a **Chaum-Pedersen DLEQ proof** that `log_G(B) = log_R(S)` (Fiat-Shamir, secp256k1, `@noble/curves`).
- Anyone verifies the proof, derives the symmetric key from `S` exactly as the ECIES library does, decrypts, hashes, compares with the commitment.
- Exposes only that one purchased payload (the buyer's own data), never `b`.
- On-chain: add `DeliveryBoard.submitDecryptionProof(orderId, S, proof, buyerSig)` storing `S` and proof in an event (verification stays off-chain in the public verifier; the contract only records). Operator relays, buyer signs.
- Tests: valid proof verifies; proof for another order fails; tampered `S` fails; wrong buyer key fails; round-trip with the exact ECIES KDF used for encryption.
- Fallback if this is not green by **12/2 12:00 KST**: keep seller reveal only, and state in README that mismatch proof currently needs the seller's key.

Hero scenes v3:
| # | Setup | v3 verdict |
|---|---|---|
| T1 | normal | `COMPLETED` |
| T2 | seller never posts | `NOT_POSTED_BY_DEADLINE` |
| T3 | buyer reporting off | `POSTED_ONCHAIN` |
| T4 | buyer complains; seller voluntarily reveals | `COMMITTED_PAYLOAD_VERIFIED` + flag `BUYER_CLAIM_NOT_SUPPORTED_BY_PAYLOAD` |
| T5 | seller posts garbage; **buyer** submits decryption proof | `COMMITTED_PAYLOAD_MISMATCH` (**video protagonist**) |

## B3. Cost and latency, measured (no hand-typed numbers)
`pnpm measure` → `docs/COST_LATENCY.md` + README table, generated from chain receipts and ledger timestamps:
- Gas used and fee (HSK) per tx type: commit, deliver, decryption proof / reveal, anchor; per-order total.
- Latency segments per order: **commit confirmed (pre-payment overhead)** → **HSP settlement observed** → **post confirmed** → **buyer able to decrypt**.
- Mock HSP segments are printed in a separate, labeled column (`SIMULATED`), never mixed with real numbers. Real HSP column fills after the real run.

## B4. Conditional: seller bond compensation for "not posted by deadline" only
Start only after a real HSP QA payment has succeeded and real T1/T5 are done.

- `SellerBond.sol` on HSK testnet, test token `DLBOND` (clearly labeled test bond token; minted by operator).
- `depositFor(seller, amount)` (operator funds bonds for the demo, labeled).
- `registerCoverage(orderId, buyer, seller, amount, deliverBy, hspPaymentRef)` — **operator only**, after checking the official HSP status (`payment-safe/finalized`, `attribution_verified`) and the settlement tx; reserves `amount` from the seller's bond so many orders can share one bond safely. `hspPaymentRef = keccak256(flow_id, tx_hash)`.
- `claim(orderId)` — **anyone**; succeeds only if DeliveryBoard has no `Delivered` for `orderId` and `block.timestamp > deliverBy + GRACE`; pays the reserved amount to the buyer.
- `release(orderId)` — anyone, after a `Delivered` event exists → unreserve.
- No compensation for key non-reveal or content disputes in this submission (future work).
- UI wording: **"판매자 보증금 보상 / seller bond compensation"** — explicitly not a refund of the Sepolia USDC payment.
- README states the trust boundary: the operator attests that an HSP payment happened; the contract alone decides non-posting and pays.

## 5. Real-HSP hero path (when approved)
1. `hsp:check` once; fix `cart.ts` to the live schema (it is PROVISIONAL).
2. `pay:once` (manual approval) → real **T1**.
3. Real **T5**: one order showing `flow_id` → HSP payment tx → board commit (before payment) → post → buyer decryption proof → `COMMITTED_PAYLOAD_MISMATCH` → evidence anchor — on **one dashboard page**.
4. `pnpm report`, then T2–T4 real if time allows.

## 6. Pitch / README sentences (use these, not stronger ones)
- "HSP settles instantly. If nothing is posted by the deadline, the seller's bond pays compensation (B4). If the posted content is disputed, anyone can check it against the pre-payment commitment."
- Related work, stated fairly: escrow-based verdicts (e.g. fee released by a buyer-signed verdict) and receipt anchoring. Our difference: commitment before payment, encrypted posting on HSK Chain, and decryption that a third party can re-check — including a buyer-side proof that needs no seller cooperation.
- Limitations: data quality is not verified; posting ≠ reading; reveal discloses that payload; bond token is a test token on HSK testnet while payment is Sepolia USDC.

## 7. Order and cut list
Tonight: B1 → B3 → B2. 12/2 morning: B2 finish (fallback at 12:00). HSP approved → §5 immediately. B4 only after §5 step 3.
Cut order if behind: B4 → B3 latency segments (keep gas) → B2 (fallback to seller reveal). Never cut: B1 renames + tests, real T5 if HSP works.
