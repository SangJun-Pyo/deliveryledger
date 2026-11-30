# DeliveryLedger

`docs/SPEC.md` is the source of truth. Live HSP MCP schemas override it (then update the spec).
Deadline: 2026-12-03 13:00 KST (internal 12:00). Team / merchant_name: exactly `FinVibe`.

## Stack
Node 22.12+, pnpm 10 workspaces (via corepack), TypeScript strict run by tsx (no build; import with `.ts` extension), viem, zod, vitest, `@modelcontextprotocol/sdk`. Later: Fastify, better-sqlite3, Next.js, Foundry.

- `packages/shared`: canonical JSON, hashing, EIP-191 signatures, zod schemas, env
- `packages/hsp`: `McpHspClient` (real), `MockHspClient` (simulated), cart builder, `payOrder`, `pollPayment`

## Commands
Prefix with `corepack` if pnpm is not on PATH.

- `pnpm install`, then `pnpm hooks:install`
- `pnpm test`, `pnpm typecheck`, `pnpm check:secrets`
- `pnpm hsp:check`: real HSP, read-only; saves `data/hsp-tools.json` and `data/chain-config.json`
- `pnpm pay:once`: one real 1 USD payment, manual approval
- `pnpm pay:once:mock`: offline, SIMULATED

## Guardrails
- Never fabricate hashes, signatures, statuses, attribution or receipts. Missing value = "unavailable".
- HSP outputs (eip712, payment_payload, payment_mandate_contents, cart_hash, payment_mandate_json) pass through unchanged. No self-built x402/JWT/HSP hashes.
- Testnet keys only, from `.env`; never log or commit. `payOrder` refuses to sign anything that differs from the intended payee, token, chain, amount or cap: adapt to live data deliberately, do not loosen checks to get past an error.
- On uncertainty query first; never create a replacement order; never reuse an expired quote or old signature.
- Blocked endpoint (IP not allowlisted): fail fast, no retry loop. Do not contact HSP until the human confirms the allowlist.
- Anything not from real HSP carries `simulated: true` and shows `SIMULATED`. Induced faults and gaps are logged `induced=true` and shown as "demo-induced".
- LLM never decides verdicts. UI wording is "review", never "fraud" or "laundering".
- Milestone by milestone (spec §10); commit after each passing step.

## Current milestone: M0
- [x] Scaffold, shared env/zod, HspClient (mcp + mock), scripts
- [ ] `pnpm hsp:check` against live HSP (needs IP allowlist)
- [ ] Buyer wallet funded (human)
- [ ] `pnpm pay:once` reaches payment-safe/finalized with attribution_verified=true

## Open items
- [ ] IP allowlist confirmed (local + Lightsail)
- [ ] Network/token and payment_protocol returned by `get_chain_config`
- [ ] `create_order` live schema: `buildCartMandate` in `packages/hsp/src/cart.ts` is PROVISIONAL (method_data.data names, amount.value type, whether terms can be embedded)
- [ ] Whether the live `pay_to` / EIP-712 recipient is the seller wallet (checks currently require it)
- [ ] Minimum order amount (start at 1 USD)
- [ ] Circle faucet daily limit (caps real batch orders)
