# Demo script (about 110 s, limit 3 min)

## Before recording

- [ ] `pnpm demo:hero` finished with "Real hero run: PASS". No `SIMULATED` label on T1, T2 or T3.
- [ ] All three orders show an anchor. Open the T2 evidence page once, press **Recompute hash**, see two green checks.
- [ ] `pnpm report` run and README committed.
- [ ] Tabs open in this order: terminal, Orders, T1 detail, Compare, T3 detail, Sellers, T2 evidence, explorer (payment tx).
- [ ] Terminal has no `.env`, keys or tokens on screen. Browser zoom 125%, notifications off.
- [ ] If the Sellers page includes simulated orders, the label stays visible and is said out loud.

For the terminal shot, use a fresh run (`pnpm demo:hero --run video`) with `APPROVAL_MODE=manual`, so the approval prompt is visible. It makes three more real payments. Cut the waiting time in the edit and say so if asked.

## Script

| Time | Screen | Say |
|---|---|---|
| 0:00-0:10 | Title, then Orders | "An AI agent paid for FX data. HSP says the payment succeeded. Did it get the data?" |
| 0:10-0:25 | Terminal: request, approval prompt, settled. Then T1 detail: flow_id, payment status, tx link | "The buyer agent reads a plain request, checks the seller's terms against its budget, and pays through HSP. Here is the flow ID, and here is the settlement on-chain." |
| 0:25-0:50 | Compare | "Two orders. Both settled. Both sellers forwarded 80 percent within a minute. On-chain they look the same. But the buyer signed a receipt for each. On the left, a valid quote: completed. On the right, three failed attempts: non-delivery suspected. The receipt is the difference. We switched that fault on for the demo, and the ledger says so." |
| 0:50-1:05 | T3 detail | "Here the money settled too, but the buyer stopped reporting. We do not guess. Insufficient evidence: confirm the receipt first." |
| 1:05-1:20 | Sellers | "One exception is not an accusation. A pattern is. This seller keeps failing to deliver, so it is referred to human review, which is where AML can pick it up." If simulated rows are included: "Some of these orders are simulated, and labeled." |
| 1:20-1:35 | T2 evidence, press Recompute hash, then anchor tx | "Every case is frozen as an evidence bundle. My browser recomputes the hash, and it matches the one anchored on HSK Chain." |
| 1:35-1:45 | Title | "HSP settles the payment. DeliveryLedger proves what was delivered." |

Check the Compare numbers before saying "80 percent within a minute". The page shows the measured share and delay; say what it shows.

## Likely questions

**Why not escrow?** Per-call purchases are instant-pay, and escrow still needs someone to decide whether delivery happened. Our receipt and evidence are the input to that decision.

**Can the buyer lie?** Yes. A signature proves who said it, not that it is true. So the result is "review", the seller's delivery record is kept beside it, and repeated patterns matter more than one case.

**Can the seller fake it?** Seller claims never change payment state or verdicts. Payment state comes from our own HSP query, transfers come from chain logs.

**Is AI deciding?** No. Fixed rules decide. AI parses the request and can explain a verdict afterwards.

**What is on HSK Chain?** Only the hash, verdict code, rule version and a link. The bundle stays off-chain.

**Why is T2 not simply fraud?** We never say that. Non-delivery can be an outage. It is a reason to look.

**What if the payment is safe but not final?** `payment-safe` starts the delivery clock and the page shows which state HSP reported.
