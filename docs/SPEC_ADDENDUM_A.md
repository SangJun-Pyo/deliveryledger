# SPEC Addendum A — Chain Witness Delivery (RULE_VERSION 2)

> Add to repo as `docs/SPEC_ADDENDUM_A.md`. It extends `docs/SPEC.md`; where they conflict, this addendum wins for delivery and verdict logic. Keep RULE_VERSION 1 code and tests intact (v1 stays selectable for comparison).

## 0. Why (the moat)

v1 weakness: delivery evidence is self-reported on both sides. Seller says "served", buyer says "not received" — nobody can decide. A lying buyer currently drives a `NON_DELIVERY_SUSPECTED` verdict against an honest seller.

v2 idea: **HSK Chain is the delivery witness.**
1. **Before payment**, the seller commits to the exact payload: `commitment = keccak256(canonical(payload))` (payload contains a random `nonce` so it can't be guessed).
2. **After payment**, the seller posts the payload **encrypted to the buyer's public key** (ECIES, secp256k1) to a `DeliveryBoard` contract on HSK testnet.
3. Anyone can see *whether and when* something was delivered; only the buyer can read it. In a dispute, the seller can reveal the ECIES **ephemeral private key**, which lets anyone decrypt and check the payload against the pre-payment commitment.

Resulting dispute table (put this in README and pitch):

| Situation | v1 | v2 |
|---|---|---|
| Seller never delivered | buyer's word | **Provable**: no board post by deadline |
| Seller delivered, buyer lies "not received" | undetectable, seller blamed | **Contradicted**: ciphertext is on-chain |
| Seller delivered garbage | undecidable | **Decidable**: seller reveal → anyone decrypts → hash vs commitment + schema check; refusal to reveal = seller loses |
| Valid format, wrong rate (quality) | undecidable | **Still undecidable** (stated limitation) |
| Buyer reporting gap (T3) | INSUFFICIENT_EVIDENCE | **Resolved by chain**: board shows delivery |

Honest framing: fair exchange via commitments + verifiable encryption is a known idea. Our contribution is a working implementation for HSP agent-to-agent data sales, with HSK Chain as the witness and a deterministic verdict engine on top.

## 1. Contract — `contracts/src/DeliveryBoard.sol` (HSK testnet, operator relays)

Sellers hold no HSK gas → sellers **sign** (EIP-712), operator **relays** and pays gas. Contract verifies seller signatures with `ecrecover`, so the operator cannot forge seller actions.

```solidity
contract DeliveryBoard {
  struct Order { address seller; address buyer; bytes32 commitment; uint64 deliverBy; uint64 committedAt; uint64 deliveredAt; bytes32 ciphertextHash; bool revealed; }
  mapping(bytes32 => Order) public orders; // orderId = keccak256(flowId)

  event Committed(bytes32 indexed orderId, address indexed seller, address indexed buyer, bytes32 commitment, uint64 deliverBy);
  event Delivered(bytes32 indexed orderId, bytes ciphertext, bytes32 ciphertextHash, uint64 at, bool late);
  event KeyRevealed(bytes32 indexed orderId, bytes32 ephemeralPrivKey);

  // all three: signature by seller over EIP-712 typed data (domain: DeliveryBoard, chainId, address)
  function commit(bytes32 orderId, address seller, address buyer, bytes32 commitment, uint64 deliverBy, bytes calldata sellerSig) external;
  function deliver(bytes32 orderId, bytes calldata ciphertext, bytes calldata sellerSig) external;      // stores hash + timestamp, ciphertext in event data
  function revealKey(bytes32 orderId, bytes32 ephemeralPrivKey, bytes calldata sellerSig) external;      // only after Delivered
}
```
Rules: `commit` once per orderId; `deliver` only after commit, once; `late = block.timestamp > deliverBy`; `revealKey` only after deliver. Foundry tests: signature checks (wrong signer rejected), replay, double commit/deliver, late flag, reveal ordering. Deploy to HSK testnet with operator key; save address to `.env` `DELIVERY_BOARD_ADDRESS`.

## 2. Off-chain flow changes

**Buyer**
- Includes `buyerPubKey` (uncompressed secp256k1) in `POST /quotes/terms`. Seller verifies it maps to buyer address.
- **Before paying**: checks `Committed` event exists on DeliveryBoard for this order with matching seller/buyer and `deliverBy` ≥ now + SLA. No commitment on-chain → policy rejects payment (log reason). Store commitment in terms.
- After payment: watches `Delivered` event (poll HSK testnet), decrypts with buyer key, checks `keccak256(canonical(payload)) == commitment`, then the v1 schema validation. Receipt adds `{ boardDeliveryTx, ciphertextHash, commitmentMatched }`.

**Seller**
- At `/quotes/terms`: builds payload (with `nonce`), computes commitment, signs commit typed data, asks operator relay (`POST ledger /relay/commit`) — wait for tx receipt before returning terms. Also put `commitment` into Cart Mandate `contents` if the live schema has a free-form field; otherwise terms only.
- After `payment-safe`: ECIES-encrypt payload to `buyerPubKey` (fresh ephemeral key per order; keep ephemeral private key in seller DB), sign deliver typed data, relay. Fault modes: `fail` = never posts; `garbage` = posts ciphertext of a payload that does NOT match commitment.
- `POST /disputes/:orderId/reveal` → signs + relays `revealKey`.

**Ledger**
- `/relay/commit`, `/relay/deliver`, `/relay/reveal`: verify seller signature off-chain first, then send tx with operator key. Rate-limit; only known seller identities.
- Chain watcher for DeliveryBoard events → tables below.
- **Public verifier** endpoint + dashboard button: given revealed ephemeral key + on-chain ciphertext + buyer pubkey → decrypt → show payload, hash vs commitment, schema result. No private keys involved.

Library: `eciesjs` (secp256k1 + AES-256-GCM) or `@noble/secp256k1` + `@noble/ciphers`. Ciphertext format must be documented in README so a third party can reproduce decryption.

## 3. Data model additions
```
board_commitments(order_id FK, commitment, deliver_by, commit_tx, committed_at)
board_deliveries(order_id FK, ciphertext_hash, ciphertext_hex, deliver_tx, delivered_at, late BOOL)
board_reveals(order_id FK, ephemeral_priv, reveal_tx, revealed_at, decrypted_hash, commitment_match BOOL, schema_valid BOOL)
```

## 4. Verdict rules — RULE_VERSION 2
Precedence (after v1 steps 1–2: PAYMENT_FAILED / PENDING_PAYMENT):
1. No on-chain commitment → `NO_COMMITMENT` (buyer should not have paid; policy breach flag)
2. now ≤ deliverBy + GRACE and no Delivered → `AWAITING_DELIVERY`
3. No Delivered event by deliverBy + GRACE → **`NON_DELIVERY_PROVEN`** (independent of buyer)
4. Delivered and reveal exists → `commitment_match && schema_valid` ? **`DELIVERY_VALID_PROVEN`** : **`INVALID_DELIVERY_PROVEN`**
5. Delivered, buyer receipt `INVALID_DELIVERY`, no reveal yet → `DISPUTE_AWAITING_REVEAL`; if `REVEAL_WINDOW_SEC` (default 300) passes → **`INVALID_DELIVERY_PRESUMED`** (seller refused to reveal)
6. Delivered, buyer receipt `NOT_DELIVERED` → **`BUYER_CLAIM_CONTRADICTED`** (on-chain delivery exists; flag buyer)
7. Delivered, buyer receipt `DELIVERED` with `commitmentMatched` → `COMPLETED`
8. Delivered, no buyer receipt → **`DELIVERED_ONCHAIN`** (receipt missing, chain fills the gap)

Flags kept: `RAPID_OUTFLOW` (context only), `LATE_DELIVERY` (from `late`).
Seller escalation now counts only **proven/presumed** outcomes (`NON_DELIVERY_PROVEN`, `INVALID_DELIVERY_*`). Add buyer-side counter for `BUYER_CLAIM_CONTRADICTED` (abusive buyer signal).
Unit tests for every branch; property: identical on-chain fund flow + different board events ⇒ different verdicts.

## 5. Hero scenarios v2 (`pnpm demo:hero`)
| # | Setup | Expected v2 verdict |
|---|---|---|
| T1 | normal | `COMPLETED` (+RAPID_OUTFLOW) |
| T2 | seller `fail` (never posts) | `NON_DELIVERY_PROVEN` |
| T3 | buyer reporting off | `DELIVERED_ONCHAIN` (v1 said INSUFFICIENT_EVIDENCE — show the upgrade) |
| T4 | seller delivers; buyer lies `NOT_DELIVERED` | `BUYER_CLAIM_CONTRADICTED` |
| T5 (stretch) | seller `garbage`; buyer `INVALID_DELIVERY`; seller reveals | `INVALID_DELIVERY_PROVEN` |

HSP part may still be mock (SIMULATED) until allowlist; **DeliveryBoard runs on real HSK testnet regardless** — label payments SIMULATED, board txs real, and say so in UI and README.

## 6. Dashboard
- Order detail: new **"Chain witness"** panel — commitment tx (pre-payment, with timestamp vs payment time), delivery tx (or "none by deadline"), late flag, reveal tx, "Verify publicly" button (runs public verifier, shows hash match ✓/✗).
- Compare view: v1 verdict vs v2 verdict side by side for T3 and T4.
- Explorer links to HSK testnet explorer for every board tx.

## 7. Milestone & cut order
Target: done by **12/2 18:00 KST**. Order: contract+tests → deploy → relay endpoints → seller/buyer changes → verdict v2+tests → T1–T4 run → dashboard panel → T5.
Cut if behind: T5 → v1/v2 compare view → reveal flow (keep T1–T4). Never cut: pre-payment commitment, on-chain delivery, verdict v2 tests.

## 8. README additions
- "Dispute table" from §0, ciphertext format, how to verify a case yourself.
- Related work, honestly: AP2 (mandates as evidence, resolution out of scope), A-Comm Evidence Protocol draft (evidence bundles, no judgment), ERC-8004 Validation Registry (third-party validation), fair-exchange literature. Position: working delivery-witness layer for HSP, not a new cryptographic primitive.
- Limitations: quality of data not verifiable; seller can still refuse to deliver (we prove it, we don't refund it); refunds/bonds = roadmap (seller bond slashed on `NON_DELIVERY_PROVEN`, ERC-8004 Validation Registry export).
