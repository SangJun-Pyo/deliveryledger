# Runbook

Server host, user and key path are in `docs/INFRA.local.md` (not tracked) and in the local `.env` as `DEPLOY_HOST` / `DEPLOY_KEY`. Below, `S$` means a shell on the server in `~/deliveryledger`, `L$` the local repo. Docker on the server needs `sudo`.

## Deploy (any time)

```
L$ pnpm deploy:server -- --check   # typecheck (incl. dashboard) + dashboard production build, sends nothing
L$ pnpm deploy:server              # the same checks, then ships the committed HEAD, rebuilds, restarts, checks public and closed paths
```

Nothing is sent unless both checks pass. Uncommitted changes stop it (HEAD is what ships). Data volumes are not touched.

## Server .env

```
L$ pnpm env:push                   # lists names only; read it
L$ pnpm env:push -- --go           # HSP_MODE=mock on the server
L$ pnpm env:push -- --go --mode mcp  # only after the HSP allowlist is approved
S$ sudo docker compose up -d --force-recreate lab   # the lab reads .env at start
```

`env:push` replaces the whole server `.env`. `UPSTREAM_PRIVATE_KEY`, `DEPLOY_*`, `LEDGER_URL`, `SELLER_URL` are never sent.

## Real HSP, step by step (after the allowlist is approved)

Stop after every step, read the output, and only go on when it is right. Never retry a failed payment step blindly: query first (a rerun of `pay:once` or the hero resumes and queries instead of paying twice).

**0. Prepare** (local): commit and stop other work. Then

```
L$ pnpm env:push                     # check the list
L$ pnpm env:push -- --go --mode mcp
L$ pnpm deploy:server
```

**1. hsp:check** (read-only, one attempt, no order)

```
S$ sudo docker compose run --rm --no-deps hero node_modules/.bin/tsx scripts/hsp-check.ts
```

Expect health ok, 8 tools including `finalize_payment`, and the chain config. Saved on the server: `data/hsp-tools.json` (live tool schemas), `data/chain-config.json`, `data/hsp-raw/get_chain_config.*.json` (request and response as received). A 401/403 or connection error means the IP is not allowed yet: stop, do not loop.
Only now: `claude mcp add` (CLAUDE.md).

**2. Fit `cart.ts` to the live schema** (local)

```
L$ scp -i <key> -r <host>:deliveryledger/data/hsp-tools.json <host>:deliveryledger/data/chain-config.json <host>:deliveryledger/data/hsp-raw data/
```

Compare the `create_order` input schema in `data/hsp-tools.json` with `buildCartMandate` in `packages/hsp/src/cart.ts` (fitted 12/2; was provisional: `method_data[].data` names, `amount.value` type, where terms may go). Use the network and token from `get_chain_config`. Change the code, not the checks: `payOrder` still refuses anything that differs from payee, token, chain, amount or cap. Update the spec where the live schema differs. Then

```
L$ pnpm test && git commit ... && pnpm deploy:server
```

**3. pay:once** (one real 1 USD payment, manual approval in the terminal)

```
S$ sudo docker compose run --rm --no-deps hero node_modules/.bin/tsx scripts/pay-once.ts
```

The `create_order` request and response land in `data/hsp-raw/create_order.*.json` even when HSP rejects the order: copy them back (step 2's scp) and fix `cart.ts` from them. Stop when the status is `payment-safe` or `payment-finalized` and `attribution_verified` is `true`; note the tx hash. A rejected order: fix, deploy, then `pay-once.ts --new-order` (never reuse an expired quote).

**4. Real T1** (DeliveryBoard transactions use the operator wallet, which the lab shares)

```
S$ sudo docker compose stop lab
S$ sudo docker compose --profile hsp up -d ledger seller
S$ sudo docker compose run --rm hero node_modules/.bin/tsx scripts/run-hero.ts --external --run ec2 --only T1
```

Stop when T1 is `COMPLETED` with a real payment tx. The anchor follows about 30 s after the deadline (the hero waits up to 12 min).

**5. Real T5** (same run name, so T1 is not repeated)

```
S$ sudo docker compose run --rm hero node_modules/.bin/tsx scripts/run-hero.ts --external --run ec2 --only T5
S$ sudo docker compose start lab
```

Stop when T5 is `COMMITTED_PAYLOAD_MISMATCH` with the buyer proof on chain.

**6. Results** (local; T2-T4 only if time allows, same command with `--only T2,T3,T4`)

```
L$ scp -i <key> -r <host>:deliveryledger/data/{ledger.db,evidence,hero.json,hsp-log.jsonl,hsp-raw,buyer-orders} data/
L$ pnpm report && pnpm measure && pnpm lab:export -- --run data
L$ git commit ... && pnpm deploy:server
L$ pnpm video -- --variant A
```

Done on 12/2 (EC2): pay:once, T1, T5 all `payment-safe` with attribution verified; records copied to the local `data/ec2/` (ignored by git). The hero overwrites `data/hero.json` per run: with `--only T5` it names T5 only, so the local copy names T1 and T5 again (the server original is `hero.server.json`).

**After a real run**

- Put the server `.env` back on mock: `L$ pnpm env:push -- --go --mode mock`, then `S$ sudo docker compose up -d --force-recreate lab`. Stop `ledger` and `seller` (`--profile hsp stop`).
- **Later `query_payment` can fail.** On 12/2, `query_payment` answered `gateway code 30001: payment invalid` for pay:once and T1 about 24 minutes after each had reached payment-safe, while T5 at 14 minutes still answered payment-safe. The transfers stay confirmed on Sepolia. Do not retry in a loop; record the last answer (`pnpm measure` lists it in `docs/COST_LATENCY.md`) and describe the payment as "HSP payment-safe (last HSP response) + transfer confirmed on Sepolia", never as finalized.
- **Public order pages** read the lab's ledger. Copy the real orders into it, unchanged:

```
S$ sudo docker compose stop lab
S$ sudo docker compose run --rm --no-deps hero node_modules/.bin/tsx scripts/import-orders.ts --from data/ledger.db --to data/lab/ledger.db --hero data/hero.json        # lists
S$ ... same with --go
S$ sudo cp -n data/evidence/<caseId>.json data/lab/evidence/          # the frozen bundles of those cases
S$ sudo docker compose start lab
```

## Anchoring SIMULATED cases (exception decided 12/2)

Only if HSP is still not approved at 12/3 10:00 KST, and only when the human gives the order.

```
L$ pnpm anchor:simulated                 # dry run: checks each bundle says simulated: true, estimates gas and fee, sends nothing
L$ pnpm anchor:simulated -- --publish    # copies the bundles to evidence/<run>/
L$ git add evidence && git commit ... && git push
S$ sudo docker compose stop lab          # same operator wallet
L$ pnpm anchor:simulated -- --go         # sends; refuses unless the bundles are on origin/main unchanged
S$ sudo docker compose start lab
L$ pnpm lab:export -- --run data/board/<run> && git commit ... && pnpm deploy:server
```

Each anchor's `uri` is the bundle on GitHub at a fixed commit. Pages show "SIMULATED payment, real anchor" for these cases.

## HSK mainnet (chain 177): only on the human's order

```
L$ pnpm mainnet                                         # plan: operator balance, gas price, HSK per step; sends nothing
L$ pnpm mainnet deploy --contract registry --go         # EvidenceRegistry -> data/mainnet.json
L$ pnpm mainnet anchor --run data/ec2 --publish         # copies the real T1/T5 bundles to evidence/ec2/
L$ git add evidence && git commit ... && git push
L$ pnpm mainnet anchor --run data/ec2 --go              # refuses unless the bundles are on origin/main unchanged
```

Mainnet takes the real HSP cases only (bundle `simulated: false`). Board and bond (`--contract board`, `--contract bond`) are prepared but not planned. Every send needs `--go` and an operator balance of twice the estimate. Plan on 12/2 at 500 gwei: registry + two anchors ~0.21 HSK (0.42 HSK with the 2x check); everything ~1.32 HSK. The local `.env` and the server stay on testnet; the script takes `HSK_MAINNET_RPC` or `https://mainnet.hsk.xyz`.

## Narrated video A

```
L$ pnpm video:voice -- --dir video/work/voice --tts     # Piper (video/.piper), voice en_US-ljspeech-high (public-domain dataset)
L$ pnpm video:voice -- --dir <folder>                  # your own recordings 01..12 (.wav/.mp3/.m4a/.flac)
```

Lines and start times are in `video/narration.txt`. A clip longer than its slot is sped up to at most 1.15x; beyond that nothing is written and the lines are listed. Output `video/out/deliveryledger_demo_A_voice.mp4`; the silent `deliveryledger_demo_A.mp4` is not changed. Piper setup: `python -m venv video/.piper/venv`, `pip install piper-tts` (GPL-3.0 tool; the generated audio is ours), voice files from `rhasspy/piper-voices` into `video/.piper/voices/`.
