# SPEC Addendum C — Public Lab, Proof page, demo video pipeline

> Extends SPEC + Addenda A/B. **Priority override still holds:** when the human says HSP is approved, commit, stop, and run Addendum B §5 first.
> Reference for look and structure (do not copy code or text): DeSpell's public lab (chat-first page with suggested prompts, step cards), its `/proof` page (one line per transaction, read from chain), and its video (split screen: live app left, explainer panel right, captions, no voice, ~2.5 min).

## C1. Public Lab page — `/lab` (dashboard app)

Chat-first entry point for judges.
- Hero line: **"What did your agent actually get?"** One input box ("Ask DeliveryLedger…") + 5 suggested prompts:
  1. "Buy a USD→KES quote for 500 USD" → T1 path (normal)
  2. "Buy from a seller that never posts" → T2 path
  3. "Buy from a seller that posts the wrong data, then prove it" → **T5 path (featured)**
  4. "How do you know what the seller posted?" → static explainer card (commit → post → proof), no run
  5. "Show me everything on-chain so far" → link to `/proof`
- A run renders **step cards** in order, each with status chip and explorer link:
  `Terms` → `Commitment on HSK Chain (before payment)` → `Payment via HSP` → `Encrypted post on HSK Chain` → `Buyer check` → (T5) `Buyer decryption proof` → `Verify publicly` (button runs the public verifier in the browser) → `Verdict` (v3 name + plain-language glossary line).
- Payment card shows **SIMULATED** while HSP is mock; after real HSP it shows flow_id, status, tx. Never fake a real-looking HSP card.
- LLM: if `ANTHROPIC_API_KEY` is set, free-text input is parsed by Claude into one of the scenarios + params; otherwise only suggested prompts are enabled and free text shows "free-text parsing is off in this demo". Verdicts never from LLM.
- **Run modes**
  - `replay` (default, always safe): animates a recorded run (real HSK board txs) step by step with true timestamps compressed; label "Replay of run <id> recorded <time>".
  - `live` (visitor-triggered): runs a fresh order with **SIMULATED payment** and **real HSK testnet board txs**. Server-side guard: global rate limit 1 run / 60 s, max 30 live runs/day, operator balance floor 0.03 HSK (refuse below), scenario allowlist (T1, T2, T5 only), no visitor-supplied addresses or keys. Real-HSP runs are **never** visitor-triggerable (manual approvals); they are shown via replay.
- Mobile-friendly (judges may open on phone). Dark theme acceptable; keep it clean and readable.

## C2. Proof page — `/proof`
- Header: contract addresses (DeliveryBoard current + EvidenceRegistry), code-on-chain yes/no, "read from chain at <UTC>".
- Sections: **HSK Chain (133)** — contract deployments, commits, posts, decryption proofs/reveals, anchors; **HSP payments** — real ones only, each with flow_id, status, tx (empty state: "No real HSP payment yet — access pending. Simulated payments are not listed here.").
- One line per tx: title, scenario/run label, tx hash link, block, time, from. Status chip from the receipt. **Everything read from chain/receipts at request time (cached ≤60 s), nothing typed.** Missing → "none yet" + reason.
- Old DeliveryBoard (`0x78a4…1144`, pre-B2) listed under "Superseded contracts" with one line why.

## C3. Public hosting on the EC2 server
- Caddy reverse proxy in compose: exposes **only** dashboard routes (`/`, `/lab`, `/proof`, `/orders/*`, `/compare`, `/sellers`, `/cases/*/evidence`, verifier assets) and a narrow `POST /api/lab/run` + `GET /api/lab/run/:id` (rate-limited). Ledger ingest, relay, seller and admin endpoints stay on the internal network.
- HTTPS: host `deliveryledger.markovgames.com` (decided 12/1; Caddy auto TLS). Until its DNS record exists, a temporary host is used; switch `PUBLIC_HOST` only.
- Security headers, no directory listing, request size limit. Logs without IPs of visitors beyond what Caddy needs.
- Do **not** put the public URL on chain (PUBLIC_URL stays empty for anchors).
- After deploy: open `/lab`, `/proof` from outside (curl from local + a phone check by the human), run one live T5 in lab.

## C4. Demo video pipeline — `pnpm video`
Goal: a ~2:00–2:30 MP4 (1920×1080, 30 fps), captions only, reproducible, re-renderable in minutes after real HSP runs.
- **Left 60%: real app capture** — Playwright (Chromium, 1152×1080 viewport) drives `/lab` through the script below with `recordVideo`; deterministic waits; cursor highlight.
- **Right 40%: explainer panel** — a local HTML page (`video/panel.html`) with step dots, one simple diagram per step (boxes/arrows: Buyer agent → HSP → Seller; HSK Chain board), one big caption line, 1–3 fact chips (e.g. "HSK testnet · tx 0x8f50…", "SIMULATED payment"). Driven by a timeline JSON; rendered by Playwright to video too.
- Compose with ffmpeg (hstack) + 0.5 s fades between beats; title card (DeliveryLedger · team FinVibe · Track 2) and end card (GitHub, DoraHacks, contracts).
- Every number/hash on screen comes from the recorded run, not typed. Script `video/timeline.json` references run ids; `pnpm video -- --run <id>`.
- Two variants: **A (real HSP)** and **B (HSP pending)** — B shows the SIMULATED chip on the payment beat and the caption "HSP QA access pending — payment simulated; HSK Chain records are real."
- Output `video/out/deliveryledger_demo_<variant>.mp4` (gitignored) + `video/out/captions.srt`. Human uploads to YouTube as **Unlisted**.

Timeline (variant B; A replaces beat 3 with real HSP data):
| t | Left (app) | Right (caption) |
|---|---|---|
| 0:00 | title card | "An agent paid for data. HSP says paid. Did it get the data?" |
| 0:10 | `/lab` home, click prompt 1 | "Ask for an FX quote in plain words." |
| 0:20 | Terms + Commitment card | "Before payment, the seller commits to the exact answer on HSK Chain." |
| 0:35 | Payment card | "The buyer pays through HSP." (+ SIMULATED chip in B) |
| 0:45 | Post card + Verdict COMPLETED | "After payment, the answer is posted, encrypted to the buyer." |
| 1:00 | prompt 2 (T2) fast-forward | "No post by the deadline: provable from the chain alone." |
| 1:15 | prompt 3 (T5) | "Now a seller posts something else." |
| 1:30 | Buyer decryption proof card | "The buyer proves what the post decrypts to — without its key, without the seller." |
| 1:45 | click **Verify publicly** → mismatch ✗ | "Anyone can re-check: it does not match the commitment." |
| 2:00 | `/proof` scroll | "Every line here is read from the chain." |
| 2:15 | end card | "HSP settles the payment. DeliveryLedger shows what was posted, and lets anyone check it." + one limitation line |

## C5. Order and cut list
Tonight/overnight: C2 → C1 (replay mode first, then live) → C3 → C4 (variant B render with current runs). 12/2: after real HSP (B §5), re-record replays and render variant A.
Cut order: live mode in lab → LLM free text → video fades/polish. Never cut: `/proof` read-from-chain, replay lab with T5 + Verify publicly, variant B video.

## C6. Done means
- `/lab` and `/proof` load over HTTPS from outside; T5 replay + Verify publicly works on a phone.
- `pnpm video -- --variant B` produces an MP4 ≤ 2:40 with correct hashes on screen.
- README + `docs/SUBMISSION.md` get "Live demo" and "Proof" links. DoraHacks page update is done by the human/assistant, not by Claude Code.
