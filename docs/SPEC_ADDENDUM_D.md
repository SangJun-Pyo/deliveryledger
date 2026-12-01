# SPEC Addendum D — Explain the system visually (How it works)

> Priority override unchanged: HSP approval → stop, Addendum B §5 first.
> Audience: a judge who has 3 minutes, may not know what a "commitment" or "ciphertext" is, and lands on the domain root.

## Findings from a first-time walkthrough (why this addendum exists)
1. The domain root `/` opens the **Orders table** (raw mock flows, enum values like `INVALID_DELIVERY`, `payment-finalized`, horizontal scroll). First impression = ops console, not the story.
2. `/lab` explains **what** (4 steps) but not **why**: the problem (payment ≠ delivery, no refund/dispute API in HSP, same money flow for resale and non-delivery) is never stated on the site.
3. The diagram is a static architecture picture. It does not show **time order**, **who signs what**, or **what is public vs private**. The "read" arrow is unexplained.
4. The strongest explanatory asset, `/compare` ("The money moved the same way. The verdicts differ."), is hidden in the nav and not linked from the Lab story.
5. Jargon without help: commitment, hash, encrypted to the buyer, decryption proof, rule version 3, rapid outflow.

## D1. Root and navigation
- `/` → the story page (D2). Orders table moves to `/orders` (nav label "Orders"). Keep old links working.
- Nav order: **How it works · Lab · Compare · Proof · Orders · Sellers**.
- Lab gets a line under the steps: "See two orders side by side →" (`/compare`) and "How it works →" (`/`).

## D2. Story page `/` ("How it works")
Sections top to bottom, all mobile-friendly:

**A. Hero + problem (3 cards)**
- "HSP proves the payment. Nobody proves the delivery." 
- Cards: (1) *Paid ≠ delivered* — HSP has payment states, no refund or dispute API. (2) *Money looks the same* — a reseller forwarding 80% and a seller who never delivers look identical on-chain. (3) *Receipts are one side's word* — buyer and seller logs can both lie.

**B. Interactive flow (the centerpiece)** — swimlane sequence diagram, time flows downward.
- Lanes: **Buyer agent · Seller agent · HSP · DeliveryBoard (HSK Chain) · Anyone**.
- Steps (stepper with Prev/Next + "Play"; each step highlights its arrow and shows a side panel):
  1. Seller sends terms (price, deadline)
  2. **Commit**: seller puts hash of its exact answer on HSK Chain (public)
  3. Buyer checks the commitment exists, then **pays via HSP** (sign → submit → settled)
  4. **Post**: seller posts the answer encrypted to the buyer (public but unreadable)
  5. Buyer decrypts and checks against the commitment (private)
  6. *(dispute)* **Prove**: buyer publishes a decryption proof (public; private key stays private)
  7. **Check**: anyone recomputes and compares; rules give the verdict
- Side panel per step: *Who acts* · *What is signed* · *Where it lives* (icons: 🌐 public on HSK Chain / 🔒 only buyer / 🏦 HSP) · *Real example* (tx link from the recorded run of the selected scenario, read from data, never typed).
- Scenario toggle above the diagram: **Normal (T1) · Never posts (T2) · Wrong data (T5)**. Arrows/outcome change per scenario (T2: step 4 turns into a red "nothing by deadline" marker; T5: step 5 red, steps 6–7 appear). Outcome badge at the bottom uses v3 names + plain words.
- Implementation: SVG + React state, no heavy diagram lib needed. Deterministic, no autoplay by default (Play button only), `prefers-reduced-motion` respected. Mobile: lanes collapse to a vertical timeline with lane chips.

**C. What is public, what is private** — one compact table/visual:
| Item | Who can see | Where |
|---|---|---|
| Commitment (hash) | everyone | HSK Chain |
| Posted answer (ciphertext) | everyone sees it exists; only buyer can read | HSK Chain |
| Answer (plaintext) | buyer only (unless proof/reveal) | buyer |
| Decryption proof | everyone | HSK Chain |
| Payment | HSP + chain | HSP / Sepolia |

**D. How a verdict is decided** — small decision tree (flowchart):
Posted by deadline? → No → **Not posted by deadline** · Yes → Any complaint or proof? → No → buyer receipt? → **Completed** / **Posted on-chain** · Proof/reveal exists → matches commitment? → **Committed payload verified** / **Committed payload mismatch** · complaint without proof → **Posted on-chain, disputed**.
Each leaf: one line "proves / does not prove". Footnote: decided by fixed rules, never by AI.

**E. Compare teaser** — embed the top of `/compare` (same money, different verdicts) with "Open the full comparison →".

**F. Honest limits** — 3 bullets (data quality not verified; posting ≠ reading; proof code not externally audited) + status banner (HSP pending / payments simulated / chain records real).

## D3. Plain language everywhere
- Glossary tooltips (hover/tap) on: commitment, hash, ciphertext, decryption proof, rule version, rapid outflow, SIMULATED.
- Orders table: show friendly labels with the raw enum in a tooltip (e.g. "Buyer said: not delivered" instead of `NOT_DELIVERED`); avoid horizontal scroll on desktop (wrap the context column).

## D4. Video hook
Add the D2-B flow (scenario T5, steps 2→7) as a beat in the video timeline for variant A (replacing the static right-panel diagram for those beats if it reads better). Do not re-render B now.

## D5. Done means
- Landing on the domain root, a first-time visitor can answer in 60 s: what problem, what goes on-chain, what the buyer proves, and why the money flow alone is not enough.
- D2-B works on desktop and a 390px phone; every tx link comes from recorded data.
- Contrast/size rules from before still hold; dashboard click tests updated and passing.
- push + server update.

Cut order if short on time: D4 → D3 Orders relabel → D2-E embed (keep a link) → D2-C table. Never cut: D1 root change, D2-A, D2-B with scenario toggle, D2-D decision tree.
