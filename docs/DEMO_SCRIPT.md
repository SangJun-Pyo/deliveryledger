# Demo video script (target 105 s, range 90-120 s, limit 3 min)

Status: **written before any real payment; DeliveryBoard transactions are already real.** Record only after the checklist passes. Lines in [brackets] are read from the screen on the day; say what the screen shows.

## Before recording

- [ ] `demo:hero` on real HSP ended with "Real hero run: PASS". No `SIMULATED` label on T1, T2 or T3.
- [ ] All three orders show an anchor. On T2's evidence page, **Recompute hash** gives two green checks.
- [ ] `pnpm report` run, README committed.
- [ ] No `.env`, key, token, server address or SSH prompt on screen: full-screen the browser, crop the address bar, use a terminal with a short prompt.
- [ ] Browser zoom 125%, notifications off, window 1920x1080.
- [ ] Approval prompt visible: `APPROVAL_MODE=manual`. A fresh run for the camera makes three more real 1 USD payments.

Terminal command for shot 2, on the server over `ssh -t` (the prompt needs a terminal):
`docker compose run --rm hero node_modules/.bin/tsx scripts/run-hero.ts --external --run video`

## Recording order

Record in this order, not in script order: the terminal run has to exist before the pages that show it. Keep each clip 3 s longer than needed.

| Clip | Screen | What to do |
|---|---|---|
| A | Terminal | Start the run; capture the request, the parsed line, one approval prompt, "yes", the final ledger summary |
| B | Orders `/` | Scroll once so T1, T2, T3 are visible |
| C | T1 detail | From terms to settlement; hover the settlement tx link |
| D | Compare (menu) | Hold still 5 s, then move the pointer: settlement, forwarded on, delivery on chain, verdict; scroll to "What the chain witness changes" |
| E | T5 detail | Chain witness panel top to bottom: commitment before payment, delivery, buyer decryption proof. Click **Verify publicly**, wait for the marks |
| F | Sellers (menu) | Hold on the row that is referred to review |
| G | T2 detail, then "Open the evidence bundle" | Click **Recompute hash**; wait for both checks |
| H | Explorer | Anchor transaction on HSK Chain (opened from G) |
| I | Title card | Project name, team FinVibe, Track 2 |

## Script

| Time | Clip | Say |
|---|---|---|
| 0:00-0:10 | I, B | An AI agent paid for FX data. HSP says the payment succeeded. Did it get the data? |
| 0:10-0:25 | A, C | The buyer agent reads a plain request, checks the seller's terms against its budget, and pays through HSP. Here is the flow ID, the status, and the transaction. |
| 0:25-0:50 | D | Two orders. Both settled. Both sellers forwarded [80 percent] within [seconds on screen]. On-chain they look the same. But each seller committed to its exact answer on HSK Chain before it was paid. On the left, the encrypted delivery is there: completed. On the right, nothing was posted by the deadline. Anyone can re-check that, without trusting the buyer. We switched that fault on for the demo, and the ledger says so. |
| 0:50-1:05 | E | Now the hard case, also on purpose. The seller posted something. But it is not what it committed to before payment. The seller will not help. So the buyer proves, without giving away its key, what the ciphertext decrypts to. I verify it here: the proof holds, and the payload does not match the commitment. |
| 1:05-1:20 | F | One exception is not an accusation. A pattern is a reason to look. This seller repeatedly did not post, or posted something else, so it is referred to human review. [If simulated rows are included: Some of these orders are simulated, and labeled.] |
| 1:20-1:38 | G, H | Every case is frozen as an evidence bundle. My browser recomputes the hash, and it matches the one anchored on HSK Chain. |
| 1:38-1:45 | I | HSP settles the payment. DeliveryLedger proves what was delivered. |

## If real payments are not possible in time

Record the same clips from `pnpm demo:view`, keep every `SIMULATED` label in frame, replace the first line with "This run is simulated; HSP access was not open in time", skip clip H, and drop "it matches the one anchored on HSK Chain". Never present this version as a real run.

## Likely questions

**Why not escrow?** Per-call purchases are instant-pay, and escrow still needs someone to decide whether delivery happened. Our receipt and evidence are the input to that decision.

**Can the buyer lie?** It can complain, and then the case is "posted, disputed", nothing more. If the seller reveals its per-order key, anyone can see that the payload was the committed one, and the claim is flagged as not supported.

**Can the seller post garbage?** It can, but the commitment was made before payment. The buyer proves the mismatch alone, with a Chaum-Pedersen proof, and opens only that one purchase.

**Can you judge quality?** No. A committed but bad rate stays undecidable.

**Who pays gas?** The operator relays. The contract checks the seller's EIP-712 signature, so the operator cannot forge an action.

**Can the seller fake it?** Seller claims never change payment state or verdicts. Payment state comes from our own HSP query, transfers come from chain logs.

**Is AI deciding?** No. Fixed rules decide. AI parses the request and can explain a verdict afterwards.

**What is on HSK Chain?** The payload commitment, the encrypted delivery, and, for real cases, the evidence hash with verdict code and rule version. The bundle stays off-chain.

**Why is T2 not simply fraud?** We never say that. Not posting can be an outage. It is a reason to look.

**What if the payment is safe but not final?** `payment-safe` starts the delivery clock and the page shows which state HSP reported.
