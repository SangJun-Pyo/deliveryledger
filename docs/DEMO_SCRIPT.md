# Demo video script, rule version 3

> The submitted video is rendered by `pnpm video -- --variant A|B` (captions only, `video/timeline.json`). This script is for a spoken or hand-recorded version and for questions.

Target 105 s, range 90-120 s, limit 3 min. **T5 is the protagonist; clicking "Verify publicly" is the center of the video.**

- **Version A: real HSP.** Use it only if T1 and T5 were paid on real HSP.
- **Version B: HSP pending.** Payments are SIMULATED, DeliveryBoard transactions are real.

Decide on 12/3 morning. Never mix: no clip of one version goes into the other. Words in [brackets] are read from the screen; say what the screen shows.

## What may be said

| Say | Do not say |
|---|---|
| "not posted by the deadline" | "never delivered", "proven non-delivery" |
| "the payload does not match the commitment" | "fraud", "the seller cheated" |
| "anyone can re-check it" | "trustless", "guaranteed", "refunded" |
| "the buyer proves what the ciphertext decrypts to" | "the buyer proves the data was wrong" |

## Before recording, both versions

- [ ] No `.env`, key, token, server address or SSH prompt on screen: browser full screen, address bar cropped, short terminal prompt.
- [ ] Browser zoom 125%, notifications off, window 1920x1080, dashboard from `pnpm dashboard:build` (no dev badge).
- [ ] `pnpm report` and `pnpm measure` run and committed, so README and video show the same transactions.
- [ ] Wait after the T5 run until the case is frozen: 8 minutes on real HSP, 4 minutes with simulated payments.
- [ ] "Verify publicly" clicked once as a rehearsal, page reloaded.
- [ ] The T5 order is the newest mismatch in the dashboard that is shown.

## The center: T5, "Verify publicly" (clip E)

One continuous shot on the T5 order page, about 40 s. No cuts between the click and the marks.

| Step | On screen | Do |
|---|---|---|
| E1 | Title "Committed payload mismatch", tags | Hold 2 s so `demo-induced fault: garbage` (and `SIMULATED` in version B) can be read |
| E2 | Chain witness panel: **Commitment**, "[n] s before the payment settled" | Point at the time |
| E3 | **Delivery**, on time | Point |
| E4 | **Buyer decryption proof** with a transaction; **Seller key reveal: none** | Point at both. This is the argument: the seller did not help |
| E5 | **Without the chain witness (rule version 1): Non-delivery suspected** | Point briefly |
| E6 | Button **Verify publicly** | Click, then keep the pointer still |
| E7 | ✓ Ciphertext and commitment match the contract / ✓ Buyer proof holds / ✕ Payload hash does not match the commitment / ✕ Payload does not fit the terms | Wait until all four are visible, hold 3 s |
| E8 | The decrypted payload, "not the committed payload" | Hold 2 s |

---

## Version A: real HSP

**Extra checks**

- [ ] T1 and T5: no `SIMULATED` label, `attribution verified: yes`, settlement transaction present, anchor present.
- [ ] T5's evidence page: **Recompute hash** gives two green checks.
- [ ] Say "T1 and T5" only for orders that really ran on HSP. If T2 is simulated, its label stays in frame and clip C is dropped or announced as simulated.

**Recording order:** A, B, E, G, H, C, D, F.

| Clip | Screen | What to do |
|---|---|---|
| A | Terminal on the server, `ssh -t`: `docker compose run --rm hero node_modules/.bin/tsx scripts/run-hero.ts --external --run video --only T1,T5` | Request, parsed line, one approval prompt, "yes", final summary. This makes two real 1 USD payments |
| B | T1 order page | From terms to settlement; hover the settlement transaction |
| C | Compare | T1 against T2: money the same, delivery on chain different |
| D | Compare, "What the chain witness changes" | Hold |
| E | **T5 order page** | The center shot above; first scroll so `flow_id`, the HSP payment transaction and the panel are visible on one page |
| F | Title card | Name, team FinVibe, Track 2, build link |
| G | T5, "Open the evidence bundle" | **Recompute hash**, wait for both checks |
| H | Explorer | T5's decryption proof transaction, then the anchor |

| Time | Clip | Say |
|---|---|---|
| 0:00-0:08 | F, B | An AI agent paid for data. HSP says the payment settled. What did the agent actually get? |
| 0:08-0:22 | A, B | The buyer agent checks the terms and its budget, and pays through HSP. Here is the flow ID, the status, and the transaction. Before that payment, the seller had already committed to its exact answer on HSK Chain. |
| 0:22-0:34 | C | Nothing posted by the deadline? Anyone can re-check that on the board. We switched that fault on for the demo. |
| 0:34-0:48 | E1-E4 | But this is the hard case, also switched on by us. The payment settled. The seller posted something, on time, encrypted for the buyer. The seller reveals nothing. So the buyer published a proof of what the ciphertext decrypts to, without giving away its key. |
| 0:48-1:14 | E5-E8 | With receipts alone, this is only one side's word. Now I click Verify publicly. The ciphertext and the commitment match the contract. The proof holds. And the payload does not match what the seller committed to before it was paid. No cooperation from the seller, and no private key. |
| 1:14-1:24 | D | One exception is not an accusation. When a buyer complains and the payload turns out to be the committed one, we flag that too. |
| 1:24-1:38 | G, H | The case is frozen as an evidence bundle. My browser recomputes its hash, and it matches the one anchored on HSK Chain. |
| 1:38-1:45 | F | HSP settles the payment. DeliveryLedger shows what was posted, and lets anyone check it. |

---

## Version B: HSP pending

Payments are SIMULATED, board transactions are real. Keep every `SIMULATED` label in frame, say it in the first 15 seconds, and put "Payments simulated. DeliveryBoard transactions real, HSK testnet." as a caption on every dashboard clip.

**Extra checks**

- [ ] A `data/board/...` run with T1 to T5 is open: `DL_DATA_DIR=data/board/<run> pnpm serve ledger` with the dashboard next to it.
- [ ] The explorer opens T5's commitment, delivery and proof transactions.
- [ ] No anchor clip, no settlement transaction, no word about HSP speed or attribution.

**Recording order:** A, E, H, C, D, F.

| Clip | Screen | What to do |
|---|---|---|
| A | Terminal: `pnpm demo:hero -- --only T1,T5` | The line "Payments are SIMULATED. DeliveryBoard transactions are REAL (HSK testnet)." must be readable; then the final summary. Costs a little operator HSK |
| C | Compare | T1 against T2; the group title reads "Money movement (SIMULATED)" |
| D | Compare, "What the chain witness changes" | Hold |
| E | **T5 order page** | The center shot above, with the `SIMULATED` tag and the sentence "The payment is SIMULATED. These board transactions are real, on HSK Chain testnet." in frame |
| F | Title card | Name, team FinVibe, Track 2, build link, "Payments simulated: HSP QA access pending" (variant B only; variant A: real HSP payments for T1 and T5) |
| H | Explorer, HSK testnet | T5: commitment, delivery, decryption proof, in this order, with their times |

| Time | Clip | Say |
|---|---|---|
| 0:00-0:08 | F | An AI agent pays for data, and the payment settles. What did the agent actually get? |
| 0:08-0:20 | A | One thing first: our HSP access was not open in time, so the payments you see are simulated, and labeled. The delivery witness on HSK testnet is real. |
| 0:20-0:34 | C | Two orders, same simulated money flow. Each seller committed to its exact answer on chain before payment. Here the delivery was posted. Here, nothing by the deadline, and anyone can re-check that. We switched that fault on. |
| 0:34-0:48 | E1-E4 | Now the hard case, also switched on by us. The seller posted something, on time, encrypted for the buyer. The seller reveals nothing. So the buyer published a proof of what the ciphertext decrypts to, without giving away its key. |
| 0:48-1:14 | E5-E8 | With receipts alone, this is only one side's word. Now I click Verify publicly. The ciphertext and the commitment match the contract. The proof holds. And the payload does not match what the seller committed to beforehand. No cooperation from the seller, and no private key. |
| 1:14-1:26 | H | These are the transactions on HSK testnet: commitment, delivery, proof. You can repeat the check from them. |
| 1:26-1:36 | D | One exception is not an accusation. When a buyer complains and the payload turns out to be the committed one, we flag that too. |
| 1:36-1:45 | F | HSP settles the payment. DeliveryLedger shows what was posted, and lets anyone check it. |

---

## Likely questions

**Why not escrow?** Per-call purchases are instant-pay, and escrow still needs someone to decide what happened. The commitment, the posting and the proof are the input to that decision.

**Can the buyer lie?** It can complain, and then the case is "posted, disputed", nothing more. If the seller chooses to reveal its per-order key, anyone can see that the payload was the committed one, and the claim is flagged as not supported.

**Can the seller post garbage?** It can, but the commitment was made before payment. The buyer proves the mismatch alone, with a Chaum-Pedersen proof, and opens only that one purchase.

**Does the proof leak the buyer's key?** It is a zero-knowledge proof of equality, so it should not. The proof code is ours and was not audited.

**Why does the seller prove it knows its ephemeral key?** Otherwise a seller could reuse a key from another delivery, and the buyer's proof would open that one too.

**Can you judge quality?** No. A committed but bad rate stays undecidable.

**Was it delivered off-chain instead?** We cannot see that. "Not posted by deadline" says only what it says.

**Who pays gas?** The operator relays. The contract checks the author's EIP-712 signature, so the operator cannot forge an action. Measured costs are in `docs/COST_LATENCY.md`.

**Is AI deciding?** No. Fixed rules decide. AI parses the request and can explain a verdict afterwards.

**What is on HSK Chain?** The payload commitment, the encrypted delivery, the decryption proof, and, for real cases, the evidence hash with verdict code and rule version. The bundle stays off-chain.

**Does anyone get money back?** No. Bond compensation is future work unless it is shown.
