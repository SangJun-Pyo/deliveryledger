# DeliveryLedger

<details>
<summary>한국어 요약</summary>

### DeliveryLedger: 에이전트가 돈을 낸 뒤 무엇이 전달됐는지 누구나 확인하게 하는 도구

AI 에이전트끼리 데이터를 사고팔 때, HSP는 "결제가 완료됐다"는 것만 증명합니다. 산 데이터를 실제로 받았는지는 아무도 증명하지 않습니다. 정상적인 재판매자와 아무것도 보내지 않은 판매자는 온체인 돈 흐름이 똑같아 보이고, 양쪽 로그는 각자의 주장일 뿐입니다.

**작동 방식**

1. **약속(Commit)**: 결제 전에 판매자가 보낼 답의 지문(해시)을 HSK Chain에 올립니다. 이 약속이 없으면 구매 에이전트는 결제하지 않습니다.
2. **결제(Pay)**: 구매 에이전트가 HSP로 결제합니다.
3. **게시(Post)**: 결제 후 판매자가 답을 구매자 공개키로 암호화해 HSK Chain에 올립니다. 언제 올라왔는지는 누구나 보지만, 내용은 구매자만 읽을 수 있습니다.
4. **증명(Prove)**: 약속과 다른 내용이면, 구매자는 개인키를 공개하지 않고 판매자의 협조 없이도 "이 게시물을 열면 이 내용이 나온다"를 증명합니다. 누구나 브라우저에서 다시 확인할 수 있습니다.

판정은 AI가 아니라 고정된 규칙이 내리고, 판정 이름에는 확인된 사실만 담습니다(예: 기한 내 미게시, 약속 불일치).

**증명하지 않는 것**: 데이터의 품질, 구매자가 실제로 읽었는지, 체인 밖 전달 여부. 증명 코드는 외부 감사를 받지 않았습니다.

**현재 상태**: HSP QA 접속 허용을 기다리고 있어 결제는 모의(SIMULATED)이고, HSK Chain 기록은 모두 실제입니다.

</details>

**An AI agent paid for FX data. HSP confirmed the payment. But did the agent actually receive what it paid for?**

HSP settles the payment. DeliveryLedger shows what was posted, and lets anyone check it.

HSK Chain Horizon Hackathon, Seoul. Track 2: Agent Payments & A2A Settlement (HSP). Team `FinVibe`. DoraHacks build: https://dorahacks.io/build/52826

**[Live demo](https://deliveryledger.markovgames.com)** (How it works) · **[Lab](https://deliveryledger.markovgames.com/lab)** (replays, or a live run with a simulated payment and real HSK testnet transactions) · **[Proof](https://deliveryledger.markovgames.com/proof)** (every line read from the chain) · **[Video](https://youtu.be/MKOiqT0fBEk)**

> **Status, 2 December 2026: payments are simulated, the delivery witness is real.** **No real HSP payment has been made yet**: our access to the HSP QA endpoint is waiting for IP allowlisting, so payments run against our own offline mock, are stored with `simulated = 1` and shown as `SIMULATED`. `EvidenceRegistry` and `DeliveryBoard` are deployed on HSK Chain testnet, and the `DeliveryBoard` transactions below are real. No case is anchored yet, because simulated cases never are.

## The problem

HSP proves that a payment was authorized and settled. It does not prove that the purchased service arrived. HSP's merchant docs expose payment states and failure reasons, but no refund or dispute API. When a buyer says "I paid and got nothing", an operator has to piece the story together from seller logs, HSP status, on-chain transfers and buyer logs.

DeliveryLedger links them per order:

1. the seller's terms and HSP order
2. the buyer's signed payment authorization
3. the HSP settlement result
4. the on-chain movement of the funds
5. **the delivery itself: committed before payment and posted encrypted on HSK Chain**
6. the buyer agent's own signed receipt of what it received

A deterministic rule engine labels each order, exceptions are aggregated per seller, and the hash of each case's evidence is anchored on HSK Chain.

## The point of the demo

Forwarding received funds within a minute looks suspicious on-chain. But **fund flow alone cannot tell legitimate resale from non-delivery**. Three orders move money in the same pattern and get three different verdicts from receipts alone (rule version 1, so far on simulated payments only):

| | Money | Buyer's record | Verdict |
|---|---|---|---|
| T1 | settled, about 80% forwarded upstream | valid quote, receipt `DELIVERED` | `COMPLETED` |
| T2 | settled, about 80% forwarded upstream | nothing received, receipt `NOT_DELIVERED` | `NON_DELIVERY_SUSPECTED` |
| T3 | settled, about 80% forwarded upstream | reporting gap, no receipt | `INSUFFICIENT_EVIDENCE` |

T2's fault and T3's reporting gap are switched on for the demo. They are recorded as induced and shown as "demo-induced".

Receipts have a weakness: both sides only report about themselves. A false complaint makes an honest seller look bad. The chain witness replaces part of that trust with facts anyone can re-check.

## Chain witness delivery (rule version 3)

1. **Before payment** the seller commits to the exact payload on `DeliveryBoard`: `keccak256(RFC 8785 JSON)`, including a random nonce. The buyer reads the contract itself and refuses to pay without a matching commitment.
2. **After payment** the seller posts the payload encrypted to the buyer's public key. Anyone can see whether and when something was posted; only the buyer can read it.
3. **If the content is disputed**, it can be opened for everyone from either side: the **buyer** publishes a proof of what the ciphertext decrypts to, without its private key and **without the seller's cooperation**; or the seller voluntarily reveals the per-order ephemeral key. Anyone can then compare the payload with the commitment made before payment.

The author of each action signs it with EIP-712 (the seller, or the buyer for its proof). The operator relays and pays gas. It cannot forge an action, because the contract checks the signature.

| Situation | Receipts only (v1) | Chain witness (v3) |
|---|---|---|
| Seller never posted | the buyer's word | **Anyone can re-check**: no post by the deadline |
| Seller posted the committed payload, buyer says "not received" | the seller is suspected | disputed; after a reveal **anyone can check** that the payload is the committed one |
| Seller posted something else | undecidable | **the buyer proves the mismatch alone** |
| Valid format, wrong rate (quality) | undecidable | **still undecidable** |
| Buyer reports nothing (T3) | `INSUFFICIENT_EVIDENCE` | shown as posted; whether the buyer read it stays open |

<!-- board:start -->
Generated by `pnpm report` from the recorded run. **DeliveryBoard transactions are real, on HSK Chain testnet (133). Payments marked SIMULATED are not real HSP payments.**

| Case | Payment | Commitment tx (before payment) | Delivery tx | Publicly opened by | Rule version 1 | Rule version 3 | Demo-induced |
|---|---|---|---|---|---|---|---|
| T1 | SIMULATED | [`0x55d6959b…f99f02`](https://testnet-explorer.hskchain.net/tx/0x55d6959b6adbdcaac29c5295d5b6f5e26a528592b4ccf94d624733a4e1f99f02) | [`0x292ac6a8…1faba2`](https://testnet-explorer.hskchain.net/tx/0x292ac6a8d37e9a963cb2ca5b903a487254592f8ae56d205f7f44ae9dfc1faba2) | none | COMPLETED | **COMPLETED** | no |
| T2 | SIMULATED | [`0x4231a41b…b3d913`](https://testnet-explorer.hskchain.net/tx/0x4231a41b3d3d7f6d49776f7c921e5711eadd10e85f8a7948cbfef1926eb3d913) | none | none | NON_DELIVERY_SUSPECTED | **NOT_POSTED_BY_DEADLINE** | seller fault: fail |
| T3 | SIMULATED | [`0x7d5251ba…58f7bf`](https://testnet-explorer.hskchain.net/tx/0x7d5251babb0f38999bde099578d1c75c1f07f02c7151c4d5e842b04bc158f7bf) | [`0xcc089896…b49458`](https://testnet-explorer.hskchain.net/tx/0xcc089896e807235fe1855cf596ad577da9b479f4d1a8c8891dcd9e78c1b49458) | none | INSUFFICIENT_EVIDENCE | **POSTED_ONCHAIN** | buyer reporting off |
| T4 | SIMULATED | [`0xc74e86d7…18593a`](https://testnet-explorer.hskchain.net/tx/0xc74e86d7b063f0f78a49c5e61b5bdd90b98a63c0bdf44dd5f414f66dc718593a) | [`0x50215c3e…75c5f6`](https://testnet-explorer.hskchain.net/tx/0x50215c3e89dd27a2cd5ad010b1a0654de5a3573e38790515423b8a2ef375c5f6) | seller reveal [`0x15295fd4…c7cd9a`](https://testnet-explorer.hskchain.net/tx/0x15295fd4b8937eccf596f4ebabfe94664a574f644a93501dcbdd9f17a3c7cd9a) | NON_DELIVERY_SUSPECTED | **COMMITTED_PAYLOAD_VERIFIED** BUYER_CLAIM_NOT_SUPPORTED_BY_PAYLOAD | buyer false claim |
| T5 | SIMULATED | [`0xffdb1ccb…c07c10`](https://testnet-explorer.hskchain.net/tx/0xffdb1ccb5f6de00046c52ae94682bbb2e5076ecf88face064d725afd48c07c10) | [`0x857833f8…b287e2`](https://testnet-explorer.hskchain.net/tx/0x857833f8793dbedb378c42337313d9989bc619e53a9756b8ea87ad2ca6b287e2) | buyer proof [`0x7cbd7ceb…a6307e`](https://testnet-explorer.hskchain.net/tx/0x7cbd7ceb4c44bc24a6613539b59819b47bb45f452ac84555ebc41daa76a6307e) | NON_DELIVERY_SUSPECTED | **COMMITTED_PAYLOAD_MISMATCH** | seller fault: garbage |

DeliveryBoard: [`0x8f502F99b032bd8d74b002AEE4c64FEcE307348B`](https://testnet-explorer.hskchain.net/address/0x8f502F99b032bd8d74b002AEE4c64FEcE307348B) on HSK testnet (133)
<!-- board:end -->

### Verdict glossary

A verdict name states the fact that was verified, and nothing more.

| Verdict | What is proven | What is NOT proven |
|---|---|---|
| `NOT_POSTED_BY_DEADLINE` | no `Delivered` event by the deadline; every block up to it was read | that nothing was sent off-chain |
| `POSTED_ONCHAIN` | a ciphertext was posted by the deadline | that the buyer read it, or that it opens |
| `POSTED_ONCHAIN_DISPUTED` | posted, and the buyer signed a complaint afterwards; nobody has opened it publicly | who is right; nothing follows automatically |
| `COMMITTED_PAYLOAD_VERIFIED` | the ciphertext opens to a payload that matches the commitment and passes the schema checks | that the buyer agent read it; data quality |
| `COMMITTED_PAYLOAD_MISMATCH` | it opens to something else, fails the schema checks, or cannot be opened by anyone | why |
| `COMPLETED` | posted, and the buyer signed that it matches the commitment | data quality |
| `NO_COMMITMENT` | no matching commitment was on-chain before the payment settled | whether anything was delivered |
| `PENDING_PAYMENT`, `PAYMENT_FAILED`, `AWAITING_DELIVERY` | what HSP reported; that the deadline is still open | anything about delivery |

Flags are context and never verdicts: `RAPID_OUTFLOW`, `LATE_POST`, `BUYER_CLAIM_NOT_SUPPORTED_BY_PAYLOAD` (the buyer complained, and the payload was verified).

### Rules, version 3

After the payment and commitment checks, the first matching row wins ([`rules-v3.ts`](apps/ledger/src/rules-v3.ts)). The deadline is the later of `deliverBy` and settlement + SLA, plus 30 s, so a seller who is paid late still gets the full SLA.

| # | Condition | Verdict |
|---|---|---|
| 1 | nothing posted by the deadline | `NOT_POSTED_BY_DEADLINE` |
| 2 | opened publicly, by a valid buyer proof or a seller reveal | `COMMITTED_PAYLOAD_VERIFIED` or `COMMITTED_PAYLOAD_MISMATCH` |
| 3 | the buyer signed a complaint after the post | `POSTED_ONCHAIN_DISPUTED` |
| 4 | the buyer signed `DELIVERED` and the commitment matches | `COMPLETED` |
| 5 | otherwise | `POSTED_ONCHAIN` |

Sellers are referred to review only for `NOT_POSTED_BY_DEADLINE` and `COMMITTED_PAYLOAD_MISMATCH`. For buyers, `BUYER_CLAIM_NOT_SUPPORTED_BY_PAYLOAD` is counted. Version 1 is shown next to it; version 2 was an intermediate step and stays in the code only.

### Ciphertext format

```
0x02 | R (65 bytes, ephemeral public key, uncompressed secp256k1) | proof of knowledge (64) | nonce (12) | AES-256-GCM ciphertext | tag (16)

shared    = x coordinate of ECDH(ephemeral private key, buyer public key), 32 bytes
key       = HKDF-SHA256(ikm = shared, salt = empty, info = utf8("DeliveryBoard/2") | orderId, length = 32)
aad       = orderId = keccak256(utf8(flow_id))
plaintext = UTF-8 RFC 8785 JSON of the payload
```

The proof of knowledge is a Schnorr proof that the seller knows the secret of `R`, bound to the order. It is there for the buyer's safety: if a buyer published `b*R` for an `R` copied or shifted from another delivery, that other delivery would open too. A posting without a valid one is publicly malformed, and the buyer makes no proof for it.

### Buyer decryption proof

With buyer key pair `(b, B = b*G)` the shared point is `S = b*R`. The buyer publishes `S` and a Chaum-Pedersen proof that `log_G(B) = log_R(S)`. It opens this one delivery and does not expose `b`.

```
proof = c (32) | z (32)      A1 = z*G - c*B      A2 = z*R - c*S
valid when c = keccak256(utf8("DeliveryBoard/DLEQ/1") | orderId | B | R | S | A1 | A2) mod n     (points uncompressed)
```

The contract only records the proof. Verification is off-chain and open to anyone.

### Verify a case yourself

No private key of the buyer or the seller is needed.

1. Read `Committed`, `Delivered` and `DecryptionProof` (or `KeyRevealed`) for the `orderId` from `DeliveryBoard`.
2. Check that the buyer's public key `B` (in the terms) belongs to `buyer` in `Committed`.
3. Check the proof as above, or that the revealed key has public key `R`.
4. Derive the key from the x coordinate of `S` (or of revealed key times `B`) and decrypt.
5. `keccak256` of the plaintext must equal `commitment`. [`verifyPublicly`](packages/shared/src/board.ts) does exactly this, and so does the "Verify publicly" button.

### Cost and latency

<!-- cost:start -->
Generated by `pnpm measure`; details in [docs/COST_LATENCY.md](docs/COST_LATENCY.md).

| Transaction (HSK testnet) | Count | Gas, median (range) | Average fee, HSK |
|---|---|---|---|
| commit | 5 | 121320 (121308 to 121320) | 0.000121448995176227 |
| deliver | 4 | 74855 (67945 to 74909) | 0.000073239657759776 |
| decryption proof | 1 | 62236 (62236 to 62236) | 0.000062311408191269 |
| key reveal | 1 | 56532 (56532 to 56532) | 0.000056596461589748 |
| anchor | 0 | TODO | TODO |

| Order | Commit confirmed (before payment) | Settlement observed: SIMULATED | Settlement observed: real HSP | Post confirmed | Buyer able to decrypt |
|---|---|---|---|---|---|
| **median, SIMULATED payments (5)** | 5.3 s | 1.5 s | TODO | 4.4 s | 1.3 s |

Fees are gas used times the effective gas price plus the L1 data fee, from transaction receipts. Segments follow each other: terms created to commitment recorded, to settlement observed, to post recorded, to decrypted by the buyer. A SIMULATED settlement says nothing about HSP speed. The post segment starts at the settlement and includes the seller's payment poll (0.2 s with simulated payments, 15 s with HSP).
<!-- cost:end -->

### Related work

Fair exchange with commitments and verifiable encryption is a known idea; we claim no new cryptographic primitive. [AP2](https://github.com/google-agentic-commerce/AP2) uses mandates as evidence and leaves dispute resolution out of scope. The [A-Comm Evidence Protocol](https://acommevidenceprotocol.org/) draft defines evidence bundles without a judgment. [ERC-8004](https://eips.ethereum.org/EIPS/eip-8004) has a registry for third-party validation. Others release an escrowed fee on a buyer-signed verdict, or anchor receipts. Our difference: commitment before payment, encrypted posting on HSK Chain, and decryption that a third party can re-check, including a buyer-side proof that needs no seller cooperation.

## Live results

<!-- results:start -->
**No real HSP payments have been recorded yet.** Every TODO below is filled by `pnpm report` from real records after `pnpm demo:hero`; nothing here is typed by hand.

| Order | HSP payment tx | Attribution verified | Upstream transfer tx | Verdict | Anchor tx (HSK Chain) |
|---|---|---|---|---|---|
| T1 | TODO | TODO | TODO | TODO | TODO |
| T2 | TODO | TODO | TODO | TODO | TODO |
| T3 | TODO | TODO | TODO | TODO | TODO |

EvidenceRegistry: `0xdbf8a80d6216707c4955696a1b40ad8e33950211` on HSK testnet (133)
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
  ledger -- relay signed actions --> board[(DeliveryBoard<br/>HSK Chain)]
  board -- commitment, delivery --> buyer
  board -- events --> ledger
  ledger -- evidence hash --> registry[(EvidenceRegistry<br/>HSK Chain)]
  ledger --> dash[Dashboard]
```

| Path | What it is |
|---|---|
| `packages/hsp` | HSP MCP client, offline mock, guarded payment flow |
| `packages/shared` | RFC 8785 canonical JSON, hashes, signatures, schemas, delivery encryption and proofs, DeliveryBoard client |
| `apps/seller` | Agent card, terms, signed quotes, fault injection, upstream transfer |
| `apps/buyer` | Request parsing, budget policy, payment, validation, signed receipt |
| `apps/ledger` | SQLite ledger, HSP poller, chain watcher, rules, evidence, anchoring |
| `apps/dashboard` | Next.js dashboard; reads only from the ledger |
| `contracts` | `EvidenceRegistry`, `DeliveryBoard` (Foundry) |

## How HSP is used

1. The seller calls `create_order` with `merchant_name = FinVibe`. The hash of its terms goes into the order's item description.
2. The buyer calls `prepare_payment` and checks that payer, payee, token, chain and amount are exactly what it intended. It refuses to sign anything else.
3. The buyer signs the returned EIP-712 data locally, then calls `finalize_payment` and `submit_payment`. HSP outputs are passed through unchanged; no x402 payload, JWT or HSP hash is built here.
4. The buyer, the seller and the ledger each call `query_payment`. Only HSP's answer to the ledger's own query changes the recorded payment state.

Every call is checked against the live MCP tool schema before it is sent. If a submission's outcome is unknown, the code only queries: it never creates a replacement order and never reuses an expired quote.

## How a verdict is reached from receipts (version 1)

Rules run in this order ([`rules.ts`](apps/ledger/src/rules.ts), rule version 1). No LLM takes part in any version. `RULE_VERSION=1` selects this one; the dashboard shows it next to version 3. The deadline is settlement + SLA + 30 s.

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
- In every version, a seller is referred to review at 3 or more counted exceptions and a rate of 30% or more. One exception is not an accusation.

**Evidence.** After the deadline the case is frozen as a JSON bundle. Its hash is `keccak256(RFC 8785 JSON)`, and `EvidenceRegistry` stores that hash under `keccak256(flow_id)`. An anchor can be replaced only under a higher rule version. The dashboard recomputes the hash in your browser and compares it with the chain.

## Why not escrow?

Per-call API purchases are instant-pay. Escrow adds latency, cost and the question of who validates. Even with escrow, *someone has to decide whether delivery happened*. The commitment, the posting, the buyer-signed receipt and the evidence bundle are the input to that decision. An escrow hook is on the roadmap.

## Honest limitations

- A Payment Mandate proves neither delivery nor the signer's real identity, and we do not claim it does.
- Data quality is not verified: a committed but bad rate stays undecidable.
- Posting is not reading. Nothing here shows that the buyer agent used the data, or that nothing was sent off-chain.
- A seller can still post nothing. Anyone can re-check that; nothing is refunded.
- Opening a delivery makes that payload public forever. No rule forces a seller to reveal, and a buyer proof opens only that buyer's own purchase.
- A buyer proof can be recorded once per order. A buyer that submits a wrong one can only hurt its own case.
- The code for the decryption proof and for the proof of key knowledge was written by us and has not been audited externally.
- The commitment is stored under `keccak256(flow_id)`, first come first served. Someone who learns a flow ID early could take the slot; the buyer then refuses to pay.
- The buyer's public key is in the terms, so it is public in the evidence.
- A receipt is the buyer's statement. The signature proves who said it and that it was not changed, not that it is true. A dishonest buyer can sign `NOT_DELIVERED`; that is why the outcome is "review", and why a complaint alone decides nothing in version 3. The seller's own delivery record is kept next to it.
- The buyer, the sellers and the ledger are run by us in this demo. The receipt's signing time is the buyer's claim.
- Quotes come from a static rate table with jitter (`demo rate table`), not from a market feed.
- So far every payment ran against our own mock of HSP. The `create_order` payload is provisional until we can read the live tool schema.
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
corepack pnpm deploy:board         # then set DELIVERY_BOARD_ADDRESS
corepack pnpm fund:sellers         # gas for the sellers, asks before sending
corepack pnpm demo:hero            # T1 to T5; rerunning resumes, never pays twice
corepack pnpm report               # writes the results tables above
corepack pnpm measure              # writes cost and latency from chain receipts
```

**Simulated payments, real DeliveryBoard.** With `HSP_MODE=mock` and `DELIVERY_BOARD_ADDRESS` set, `corepack pnpm demo:hero` runs T1 to T5 on HSK testnet without contacting HSP (the operator needs a little HSK).

**Server:** `corepack pnpm env:push` lists which settings would be copied and sends them only with `-- --go`. The server `.env` has mode 600 and is injected by Compose at run time; it is not part of any image. Then `docker compose up -d --build` starts the public site: Caddy (HTTPS, an allowlist of paths, no access log), the dashboard (no keys) and the lab. Ledger ingest, relay and seller are on an internal network that Caddy cannot reach. Real HSP services: `docker compose --profile hsp up -d ledger seller`, then `docker compose run --rm hero`.

**Video:** `corepack pnpm video -- --variant B` renders the captioned demo from a recorded run (needs Chrome and ffmpeg). Hashes and verdicts come from the run; variant A refuses simulated payments.

## AI in this project

The buyer can use Claude to turn a plain-language request into a structured one, with a deterministic parser as fallback. The dashboard can ask Claude to explain a case, labeled as AI-generated. Neither can influence a verdict.

## Roadmap

- Seller bond compensation for `NOT_POSTED_BY_DEADLINE`, checked by the contract itself
- Export to the ERC-8004 Validation Registry
- Escrow hook: release or hold on the recorded verdict
- Independent sellers and buyers, with receipts countersigned by both sides
- AML case escalation from repeated seller exceptions
- Third-party attestation of agent uptime instead of self-reported heartbeats
