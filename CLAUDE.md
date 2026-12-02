# DeliveryLedger

`docs/SPEC.md` is the source of truth; `docs/SPEC_ADDENDUM_A.md` wins for delivery, `docs/SPEC_ADDENDUM_B.md` wins over both (RULE_VERSION 3), `docs/SPEC_ADDENDUM_D.md` covers the story page (`/`, Orders moved to `/orders`), `docs/SPEC_ADDENDUM_C.md` covers the public lab, proof page and video (server host redacted; it is in `.env` as PUBLIC_HOST).
**When the human says HSP is approved: commit, stop, do addendum B §5 first.** B4 (bond) only after a real HSP payment and real T1/T5. Live HSP MCP schemas override it (then update the spec).
Deadline: 2026-12-03 13:00 KST (internal 12:00). Team / merchant_name: exactly `FinVibe`.

## Stack
Node 22.12+, pnpm 10 workspaces (via corepack), TypeScript strict run by tsx (no build; import with `.ts` extension), viem, zod, vitest, Fastify, better-sqlite3, `@modelcontextprotocol/sdk`, `@anthropic-ai/sdk`, Next.js 16 + Tailwind 4, Foundry (project-local npm binary via `scripts/forge.mjs`).

- `packages/shared`: canonical JSON, hashing, EIP-191 signatures, zod schemas, env
- `packages/hsp`: `McpHspClient` (real), `MockHspClient` (simulated), cart builder, `payOrder`, `pollPayment`
- `apps/seller`: terms, delivery, fault injection, upstream forward (once per order)
- `apps/buyer`: request parsing, policy, resumable purchase (`data/buyer-orders/<key>.json`), validation, signed receipt, heartbeat
- `apps/ledger`: SQLite, ingest, HSP poller, chain watcher, read API
  - `rules.ts` pure verdict rules, `evidence.ts` bundles, `anchor.ts` HSK anchoring, `explain.ts` AI summary
- `apps/dashboard`: reads only from the ledger
- `contracts`: EvidenceRegistry, DeliveryBoard
- Chain witness: `packages/shared/src/{ecies,board,board-chain}.ts`, `apps/ledger/src/{rules-v2,rules-v3,relay,board-watcher}.ts`, `dleq.ts` (buyer proof)
- `scripts/lib/services.ts`: wiring shared by the scripts

## Commands
Prefix with `corepack` if pnpm is not on PATH.

- `pnpm install`, then `pnpm hooks:install`
- `pnpm test`, `pnpm typecheck` (includes the dashboard), `pnpm check:secrets`
- `pnpm deploy:server [-- --check]`: typecheck + dashboard production build locally, then ships the committed HEAD and checks the public/closed paths; nothing is sent if a check fails. Steps in `docs/RUNBOOK.md`
- `pnpm keys:init`: fills empty testnet keys in `.env`, prints addresses only, never replaces a key
- `pnpm fund:sellers`: 0.01 Sepolia ETH from buyer to each seller; asks first, run by the human only
- `pnpm env:push`: lists what would go to the server `.env`; sends only with `-- --go` after the human has seen the list; never `UPSTREAM_PRIVATE_KEY`
- `pnpm e2e`: clicks through the dashboard in Chrome on SIMULATED data
- `pnpm hsp:check`: real HSP, read-only; saves `data/hsp-tools.json`, `data/chain-config.json`; every real `get_chain_config` / `create_order` request and response also goes unchanged to `data/hsp-raw/` (for fitting `cart.ts`). Real-HSP order of steps: `docs/RUNBOOK.md`
- `pnpm pay:once`: one real 1 USD payment, manual approval
- `pnpm pay:once:mock`: offline, SIMULATED
- `pnpm demo:hero`: T1-T5 on real HSP; with `HSP_MODE=mock` payments are SIMULATED but DeliveryBoard transactions are REAL (costs operator HSK), records in `data/board/<time>`; `-- --only T1,T4` picks scenarios; on real HSP a rerun resumes, `-- --run NAME` starts a new set
- `DL_DATA_DIR=data/board/<time> pnpm serve ledger` + `pnpm dashboard:dev`: look at a recorded run
- `pnpm demo:hero:mock`: offline, SIMULATED, in `data/mock/<time>`
- `pnpm demo:hero:mock --keep` + `pnpm dashboard:dev`: look at the UI offline
- `pnpm demo:batch --real N --sim N` (per seller; stop `serve` first)
- `pnpm test:contracts`, `pnpm build:contracts`, `pnpm deploy:registry [--mainnet]`, `pnpm deploy:board`
- `pnpm video -- --variant A|B [--base URL]`: `video/out/*.mp4` and `captions.srt` from a replay; A refuses simulated payments
- `docker compose up -d --build`: public site (caddy, dashboard, lab). Real HSP: `docker compose --profile hsp up -d ledger seller`, `docker compose run --rm hero`; `docker compose stop lab` first (same operator wallet)
- `DL_DATA_DIR=data/lab HSP_MODE=mock pnpm lab`: backend of /lab; `pnpm lab:export`: replay file from the newest recorded run (`apps/dashboard/replays`, generated)
- `pnpm import:orders -- --from A.db --to B.db --hero hero.json [--go]`: copies recorded orders unchanged between ledgers (real run into the lab ledger for the public order pages)
- `pnpm bond deploy | cover --run DIR --case T2 | claim --run DIR --case T2`: seller bond (B4) on HSK testnet; operator wallet, stop the lab first
- `pnpm mainnet [deploy --contract registry|board|bond | anchor --run data/ec2 --publish|--go]`: HSK mainnet 177, plan by default; sends only with `--go` on the human's order; real T1/T5 anchors only
- `pnpm video:voice -- --dir DIR [--tts]`: narration from `video/narration.txt` onto video A (Piper in `video/.piper`, or own recordings 01..12)
- `pnpm measure`: `docs/COST_LATENCY.md`, the README cost block and `apps/dashboard/lib/measured.json` (How it works numbers) from chain receipts; never edit by hand
- `pnpm report`: fills the README results and board blocks; never edit those blocks by hand
- `pnpm explain:export [-- --run DIR]`: AI summaries (model from `ANTHROPIC_MODEL`) of a recorded run's frozen bundles to `apps/dashboard/lib/explanations.json`; read every text before committing. The public order pages show them as "AI summary · not the verdict"; the public site never calls a model and `/api/explain` stays closed
- `pnpm serve [ledger|seller]`, `pnpm buy -- --key K "request"`: real HSP only

## Guardrails
- Never fabricate hashes, signatures, statuses, attribution or receipts. Missing value = "unavailable".
- HSP outputs (eip712, payment_payload, payment_mandate_contents, cart_hash, payment_mandate_json) pass through unchanged. No self-built x402/JWT/HSP hashes.
- Testnet keys only, from `.env`; never log or commit. `payOrder` refuses to sign anything that differs from the intended payee, token, chain, amount or cap: adapt to live data deliberately, do not loosen checks to get past an error.
- On uncertainty query first; never create a replacement order; never reuse an expired quote or old signature.
- Blocked endpoint (IP not allowlisted): fail fast, no retry loop. Do not contact HSP until the human confirms the allowlist.
- Anything not from real HSP carries `simulated: true` and shows `SIMULATED`. Induced faults and gaps are logged `induced=true` and shown as "demo-induced".
- LLM never decides verdicts. UI wording is "review", never "fraud" or "laundering".
- Milestone by milestone (spec §10); work on `main`; commit after each passing step. Push only when asked.

## Design decisions beyond the spec
- `POST /ingest/buyer-event` carries approvals, signature, attempts and the REPORTING_OFF marker; with reporting off only that marker is sent.
- `X-Demo-Fault` goes on `/quotes/terms`, so the induced fault is recorded with the order.
- Payment state comes only from the ledger's own HSP query; seller/buyer claims just trigger one. Real transfers come only from chain logs; a seller claim only links them.
- Heartbeats are stored at arrival time and count only for orders with the same `simulated` label. First valid receipt wins.
- `simulated` on every data table (anchors are always real), `receipts.terms_match`, `receipts.body_json` and table `meta` are added to the §6 model.
- `INGEST_TOKEN` protects ingest and is mandatory when the ledger binds beyond 127.0.0.1.

- A case is frozen and anchored only 30 s after its deadline, so the bundle contains the money flow. Frozen bundles never change; a later receipt only changes the live verdict.
- v2 needs `DELIVERY_BOARD_ADDRESS` (or the offline `MemoryBoard`); otherwise v1. v1 code and tests stay untouched; `Ledger` defaults to v1, the services to v2.
- v3 is the default; v1 and v2 stay for comparison. Malformed postings (no valid proof of knowledge of R) count as publicly opened mismatches, and the buyer never makes a DLEQ proof for them (it could open another delivery).
- v2 refines addendum §4 so that "proven" stays true: deadline = max(deliverBy, settlement + SLA) + grace; absence counts only up to the last board block read; complaints signed before the delivery (15 s clock tolerance) are ignored; the reveal window runs from the receipt's arrival; a revealed key that does not fit the ciphertext is no reveal.
- The v2 payload has no flowId/termsHash (it is committed before the order exists); the order binding is the seller-signed on-chain commitment, and termsHash covers the commitment.
- Payment window (commitment to payment): 300 s on real HSP, 120 s simulated, unless `PAYMENT_WINDOW_SEC` is set. The hero waits up to 12 min for anchors on real HSP.
- Public exposure: only the paths in `Caddyfile` (pages, static assets, icons, `og.png`). `pnpm brand` renders icons and og.png from `brand/`; `VIDEO_URL` is in `components/brand.tsx`. The lab is always `HSP_MODE=mock`, visitor runs are limited (1/min, 30/day, 0.03 HSK floor, T1/T2/T5, no visitor input reaches keys or addresses). Free-text parsing (needs `ANTHROPIC_API_KEY` on the server) is limited to one per 5 s and 300 per UTC day. /lab verifies in the visitor's browser (`apps/dashboard/lib/verify.ts`, independent of `packages/shared`, tested against it).
- The seller delivers when it sees the settlement itself, never because the buyer asks. It reveals only voluntarily while the ledger records a dispute.
- Board rows carry their own `simulated` label: a SIMULATED payment can have a real board transaction.
- Simulated cases are frozen but never anchored. A receipt with a bad signature counts as no receipt.
  - **One exception (decided 12/2, no longer needed: HSP was approved 12/2 and real T1/T5 are anchored; do not run `anchor:simulated --go`):** if HSP is not approved by 12/3 10:00 KST, the SIMULATED hero cases T1-T5 of the recorded run are anchored with `pnpm anchor:simulated -- --go`, only on the human's order at that time. The automatic anchorer never does it. Bundles keep `simulated: true`, the uri is the bundle on GitHub at a fixed commit, and pages say "SIMULATED payment, real anchor". Dry run 12/2: 5 anchors, about 0.00038 HSK.
- Received amount comes from the settlement tx logs (`payments.received_raw`). Anchors are keyed by case and chain, so hero cases can be re-anchored on mainnet.
- non_delivery_rate = non-delivery / (completed + non-delivery + insufficient).

## Current milestone: addendum A, then M3 (live steps of M0-M2 still open)
- [x] 12/1: EvidenceRegistry `0xdbf8a80d6216707c4955696a1b40ad8e33950211` and DeliveryBoard `0x8f502F99b032bd8d74b002AEE4c64FEcE307348B` (with buyer proofs; the first one, `0x78a4A277e844769F3676D5bd6d6E892697bC1144`, is retired) on HSK testnet
- [x] Addendum A code; addendum B1 (rules v3), B3 (`pnpm measure`), B2 (buyer proof); 245 tests x3 on Linux
- [x] 12/1: T1-T5 v3 on the new board, real board transactions, payments SIMULATED; T5 re-verified from chain logs
- [x] 12/1: addendum C: /lab, /proof at `deliveryledger.markovgames.com` (PUBLIC_HOST), live T5 from the public page, variant B video
- [x] 12/2: addendum D: How it works page with the step diagram (data from replays), decision tree, plain labels, tooltips; video beat `flow` (variant A only)
- [x] 12/2 real T1 (`COMPLETED`) and T5 (`COMMITTED_PAYLOAD_MISMATCH`, buyer proof) on HSP QA from EC2, anchored; `lab:export -- --run data/ec2` (replay `ec2`), imported into the lab ledger for the public order pages (`pnpm import:orders`), `pnpm video -- --variant A`
- [x] 12/2 B4 reduced (NOT_POSTED_BY_DEADLINE only): `SellerBond` `0xf91cf098FBed3BF22C4bb6cf02f3dd3d42AC5E7C` + test token `DLBond` `0x18d4E6B00164B0be5a564512350e3942f1EF9bE4` on HSK testnet (`pnpm bond deploy|cover|claim`, `apps/dashboard/lib/bond.json`); T2 run `2026-12-02T08-45-40-306Z` (SIMULATED payment) covered and claimed. Operator attests the payment (`registerCoverage`); claims are decided by the contract from the board. Real HSP path untouched
- [x] 12/1: T1-T5 with real board transactions, payments SIMULATED (README board block)
- [x] `demo:batch --sim`: SIMULATED orders next to real ones use an in-memory board of their own; events never cross labels. With `HSP_MODE=mock` only `--mock` is allowed (no gas for batches)
- [x] 12/1: server has the v3 code, new addresses (`HSP_MODE=mock`), both images built, 246 tests x3; no container running

### M3
- [x] README, `docs/DEMO_SCRIPT.md`, `docs/SUBMISSION.md`, `pnpm report`; README steps verified in a fresh clone (mock only)
- [x] 12/2 `pnpm report` and `pnpm measure` from the real run (local `data/ledger.db`, `data/hero.json` = copies of `data/ec2/`)
- [ ] Upload video A, DoraHacks submission (human)
- [x] Organizer contacts removed from history (original SPEC in ignored `data/SPEC.original.md`); commits use the GitHub noreply address

### M2
- [x] Rules with tests, dashboard, contract tests, batch, compose file; 12/1: both images build on EC2 (Linux), 142 tests and the mock hero pass inside, dashboard pages checked on simulated data
- [x] 12/2 first anchors: real T1 and T5. PUBLIC_URL stays empty (decided 12/1)
- [x] Dashboard buttons click-tested with Playwright (`pnpm e2e`)
- [x] Deploy to the EC2 server, hero from its IP (12/2)

### M1
- [x] Seller, buyer, ledger, `demo:hero`; verified with the mock only (12/1: full timings, all rows `simulated`)
- [x] 12/2 real hero T1 and T5 (payment tx, transfers, receipts, board, anchors); T2 to T4 not run on real HSP

### M0
- [x] Scaffold, shared env/zod, HspClient (mcp + mock), scripts
- [x] 12/2 `hsp:check` against live HSP from the EC2 IP (allowlist approved 12/2)
- [x] Buyer wallet funded (human): 20 Sepolia USDC, 0.02 ETH
- [x] 12/2 `pay:once` on EC2: flow `31b48c41-c3c9-474d-82f5-2ec806f6b9d5`, payment-safe, attribution_verified true, gas_fee_advanced false, tx `0x7e3640e3e4c8efd75af08eb6de63d70893529a657bc9f1989fee1b87736373c3` (Sepolia block 12255286, 1.000201 USDC buyer -> seller alpha, checked from chain logs)

## Server and HSP access
- Server `.env` backup `.env.bak-20261202` (before the 12/2 env:push) stays on the server until the hackathon ends.
- 인프라 정보는 `docs/INFRA.local.md` 참고 (gitignored; never put addresses, hosts or key paths in tracked files).
- The Windows dev PC randomly fails local sockets with EFAULT (plain Node too, about 1.5% of listens): rerun failing tests, judge by Linux, prefer the server for real payments.
- **HSP allowlist 승인됨 (12/2, EC2 egress IP).** Real HSP runs from the server only; the local PC is not confirmed on the allowlist, and local `.env` stays on `HSP_MODE=mock`.

## Open items
- [x] 12/2 IP allowlist approved (EC2 egress); server `.env` on `HSP_MODE=mcp` since 12/2 (backup `.env.bak-mock-20261202`; the lab stays mock via compose). `claude mcp add` still open
- [x] 12/2 `get_chain_config` (from the EC2 IP): lists 5 testnets and 11 tokens; we pay with `HSP_PAY_CHAIN_ID`/`HSP_PAY_TOKEN` (default Sepolia 11155111, exact symbol `USDC` = `0x1c7D…7238`, eip3009, 6 decimals; `USDC1` is a different token). Fixture: `packages/hsp/test/fixtures/chain-config.live.json`
- [ ] `create_order`: `buildCartMandate` fitted 12/2 to the live description (supported_methods string, user_cart_confirmation_required, coin); first real response comes with `pay:once` (`data/hsp-raw/`). `payOrder` calls `get_order` before signing, as the description requires
- [ ] Whether the live `pay_to` / EIP-712 recipient is the seller wallet (checks currently require it)
- [ ] Minimum order amount (start at 1 USD)
- [ ] Circle faucet daily limit (caps real batch orders)
