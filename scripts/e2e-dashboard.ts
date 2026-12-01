// Clicks through the dashboard in Chrome on SIMULATED data. Contacts neither HSP nor any chain nor the Anthropic API.
// A proxy in front of the ledger fakes the states that mock data cannot reach (anchored, tampered); they exist only in this test.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Page } from 'playwright-core';

const EXPLANATION = 'TEST STUB explanation: the buyer signed NOT_DELIVERED. Next step: review.';
const PORT = 3100;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
let aiFails = false;
const aiRequests: string[] = [];
let noExplain = false;
let anchored = false;
let tampered = false;

const listen = (s: Server) => new Promise<string>((ok, no) => { s.once('error', no); s.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)); });
const body = async (req: AsyncIterable<Buffer>) => { const parts: Buffer[] = []; for await (const c of req) parts.push(c); return Buffer.concat(parts).toString(); };

const ai = createServer(async (req, res) => {
  aiRequests.push(await body(req));
  res.setHeader('content-type', 'application/json');
  if (aiFails) return res.writeHead(400).end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'stub failure' } }));
  res.end(JSON.stringify({ id: 'msg_stub', type: 'message', role: 'assistant', model: 'stub', content: [{ type: 'text', text: EXPLANATION }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }));
});
let upstream = '';
const proxy = createServer(async (req, res) => {
  try {
    const r = await fetch(new URL(req.url!, upstream), { method: req.method });
    let text = await r.text();
    if (req.url === '/info' && noExplain) text = JSON.stringify({ ...JSON.parse(text), explain: false });
    if (req.url!.endsWith('/evidence') && tampered) {
      const e = JSON.parse(text);
      text = JSON.stringify({ ...e, bundle: { ...e.bundle, verdict: 'COMPLETED' } });
    }
    if (req.url!.endsWith('/onchain') && anchored) {
      const e = (await (await fetch(new URL(req.url!.replace('/onchain', '/evidence'), upstream))).json()) as { evidenceHash: string };
      text = JSON.stringify({ configured: true, chainId: 133, evidenceHash: e.evidenceHash });
    }
    res.writeHead(r.status, { 'content-type': 'application/json' }).end(text);
  } catch {
    res.writeHead(502).end('{}');
  }
});

let failed = 0;
async function check(name: string, run: () => Promise<unknown>) {
  try {
    await run();
    console.log(`PASS  ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}\n      ${(e instanceof Error ? e.message : String(e)).split('\n').slice(0, 4).join('\n      ')}`);
  }
}
function assert(ok: unknown, what: string): asserts ok {
  if (!ok) throw new Error(what);
}

async function main() {
  // The SDK reads these; the model call goes to the stub above.
  process.env.ANTHROPIC_BASE_URL = await listen(ai);
  process.env.ANTHROPIC_API_KEY = 'stub-key-for-e2e-only';
  process.env.HSP_MODE = 'mock';
  const { createBuyer, createContext, startLedger, startSeller } = await import('./lib/services.ts');
  const c = await createContext({ mock: true });
  if (!c.mock) throw new Error('e2e runs on mock data only');
  const ledger = await startLedger(c, { port: 0, pollMs: 200 });
  upstream = ledger.url;
  const ledgerUrl = await listen(proxy);
  const seller = await startSeller(c, { port: 0, ledgerUrl: ledger.url });
  const buyer = createBuyer(c, { sellerUrl: seller.url, ledgerUrl: ledger.url });
  let dash: ChildProcess | undefined;
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const request = { from: 'USD', to: 'KES', amount: 500 };
    const t1 = (await buyer.agent.run({ key: 'e2e-T1', request, sellerId: 'vendor-alpha', demoFault: 'none', reporting: true })).flowId!;
    const t2 = (await buyer.agent.run({ key: 'e2e-T2', request, sellerId: 'vendor-gamma', demoFault: 'fail', reporting: true })).flowId!;
    const t4 = (await buyer.agent.run({ key: 'e2e-T4', request, sellerId: 'vendor-alpha', demoFault: 'none', reporting: true, demoFalseClaim: true })).flowId!;
    const t5 = (await buyer.agent.run({ key: 'e2e-T5', request, sellerId: 'vendor-gamma', demoFault: 'garbage', reporting: true })).flowId!;
    await seller.idle();
    await buyer.ledger.flush();
    await ledger.tick();
    const want = { [t1]: 'COMPLETED', [t2]: 'NOT_POSTED_BY_DEADLINE', [t4]: 'POSTED_ONCHAIN_DISPUTED', [t5]: 'COMMITTED_PAYLOAD_MISMATCH' };
    for (const until = Date.now() + 20_000; Date.now() < until; await sleep(300)) {
      await ledger.tick();
      const frozen = await Promise.all(Object.keys(want).map(async (id) => ((await (await fetch(`${ledger.url}/cases/${id}/evidence`)).json()) as { frozen: boolean }).frozen));
      if (frozen.every(Boolean)) break;
    }
    const rows = ledger.ledger.verdictRows();
    for (const [id, v] of Object.entries(want)) assert(rows.find((r) => r.id === id)?.verdict === v, `setup: ${id} is not ${v}`);

    const app = join(c.root, 'apps', 'dashboard');
    dash = spawn(process.execPath, [join(app, 'node_modules', 'next', 'dist', 'bin', 'next'), 'dev', '-p', String(PORT)], { cwd: app, env: { ...process.env, LEDGER_URL: ledgerUrl }, stdio: 'ignore' });
    const base = `http://localhost:${PORT}`;
    let up = false;
    for (const until = Date.now() + 60_000; !up && Date.now() < until; await sleep(500)) up = await fetch(base).then((r) => r.ok, () => false);
    assert(up, 'dashboard did not start');

    const page: Page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(20_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const open = async (path: string) => { await page.goto(base + path); await page.waitForLoadState('networkidle').catch(() => {}); };
    const see = (text: string | RegExp) => page.getByText(text).first().waitFor();
    const click = (role: 'button' | 'link', name: string) => page.getByRole(role, { name, exact: true }).click();

    await check('navigation: Orders -> Compare shows T1 and T2 with different verdicts', async () => {
      await open('/orders');
      await page.getByRole('navigation').first().getByRole('link', { name: 'Compare', exact: true }).click();
      await page.waitForURL('**/compare');
      await see('The money moved the same way. The verdicts differ, and the delivery record is why.');
      const row = async (label: string) => (await page.getByRole('row').filter({ has: page.getByRole('rowheader', { name: label, exact: true }) }).getByRole('cell').allInnerTexts()).map((s) => s.replace(/\s+/g, ' '));
      const verdicts = await row('Decided by rules');
      assert(verdicts[0]?.includes('Completed') && verdicts[1]?.includes('Not posted by deadline'), `verdict cells: ${verdicts.join(' | ')}`);
      const receipts = await row('Signed receipt');
      assert(receipts[0]?.startsWith('Buyer said: delivered') && receipts[1]?.startsWith('Buyer said: not delivered'), `receipt cells: ${receipts.join(' | ')}`);
      await page.getByText('Money movement (SIMULATED): the same', { exact: true }).waitFor();
      const board = await row('Delivery on chain');
      assert(board[0] === 'SIMULATED' && board[1] === 'none by the deadline', `board cells: ${board.join(' | ')}`);
      const changed = (await page.getByRole('row').filter({ hasText: 'the buyer disputes it' }).innerText()).replace(/\s+/g, ' ');
      assert(changed.includes('Non-delivery suspected') && changed.includes('Posted, disputed'), `v1/v3 row: ${changed}`);
    });
    await check('compare: clicking a seller opens that order', async () => {
      await page.getByRole('link', { name: 'vendor-gamma', exact: true }).first().click();
      await page.waitForURL(`**/orders/${t2}`);
      await see('none by the deadline');
      assert(await page.getByRole('button', { name: 'Verify publicly' }).count() === 0, 'verify offered without a delivery');
    });
    await check('chain witness: verify is off until somebody opens the delivery', async () => {
      await open(`/orders/${t4}`);
      assert(await page.getByRole('button', { name: 'Verify publicly' }).isDisabled(), 'button is enabled');
      await see('demo-induced false claim');
      await see('Who is right. Nothing follows automatically.');
      await see('Live verdict (rule v3)');
      await see(/^Frozen bundle \(rule v3, /);
    });
    await check('chain witness: verify publicly checks the buyer proof and shows the mismatch', async () => {
      await open(`/orders/${t5}`);
      await click('button', 'Verify publicly');
      await see('Buyer proof holds: this is what the ciphertext decrypts to');
      await see('Ciphertext and commitment match the contract');
      await see('Payload hash does not match the commitment');
      await see('Payload does not fit the terms');
      await see(/not the committed payload/);
    });
    await check('navigation: Sellers, then Orders', async () => {
      await click('link', 'Sellers');
      await page.waitForURL('**/sellers');
      await click('link', 'Orders');
      await page.waitForURL(`${base}/orders`);
      await see('Buyer said: not what was promised');
    });
    await check('how it works: the root tells the story, steps and scenarios work, links come from the recorded run', async () => {
      await open('/');
      await see('HSP proves the payment. Nobody proves the delivery.');
      const box = page.locator('#flow-box');
      const replay = JSON.parse(readFileSync(join(c.root, 'apps/dashboard/replays', readdirSync(join(c.root, 'apps/dashboard/replays')).filter((f) => f.endsWith('.json')).sort().at(-1)!), 'utf8')) as { cases: Record<string, any> };
      for (const [label, name, steps, verdict] of [['Normal (T1)', 'T1', 5, 'Completed'], ['Never posts (T2)', 'T2', 4, 'Not posted by deadline'], ['Wrong data (T5)', 'T5', 7, 'Committed payload mismatch']] as const) {
        await box.getByRole('radio', { name: label }).click();
        assert(await box.getAttribute('data-steps') === String(steps), `${name}: ${await box.getAttribute('data-steps')} steps`);
        const known = JSON.stringify(replay.cases[name]);
        for (let i = 1; i < steps; i++) {
          await box.getByRole('button', { name: 'Next', exact: true }).click();
          for (const h of await box.locator('a[href*="/tx/"]').evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).href.split('/tx/')[1]!))) assert(known.includes(h), `${name}: link not in the recorded run`);
        }
        assert(await box.getByRole('button', { name: 'Next', exact: true }).isDisabled(), 'Next goes past the end');
        assert((await box.innerText()).includes(verdict), `${name}: outcome`);
      }
      await box.getByRole('radio', { name: 'Normal (T1)' }).click();
      await box.getByRole('button', { name: 'Play' }).click();
      await page.waitForFunction(() => document.querySelector('#flow-box')?.getAttribute('data-at') === '2');
      await box.getByRole('button', { name: 'Pause' }).click();
      await page.getByRole('button', { name: 'ciphertext' }).first().hover();
      await page.getByRole('tooltip').waitFor();
    });
    await check('explain: click shows the text with the AI label; the model got simulated data only', async () => {
      await open(`/orders/${t2}`);
      await click('button', 'Explain case');
      await see(EXPLANATION);
      await see('AI-generated explanation. The verdict was decided by fixed rules, not by AI.');
      assert(aiRequests.length === 1 && aiRequests[0]!.includes('\\"simulated\\":true'), 'unexpected model request');
    });
    await check('explain: an API failure is shown, then a retry works', async () => {
      aiFails = true;
      await open(`/orders/${t1}`);
      await click('button', 'Explain case');
      await see('AI explanation unavailable');
      aiFails = false;
      await click('button', 'Explain case');
      await see(EXPLANATION);
    });
    await check('explain: verdict is unchanged afterwards', async () => {
      const now = ledger.ledger.verdictRows();
      for (const [id, v] of Object.entries(want)) assert(now.find((r) => r.id === id)?.verdict === v, 'verdict changed');
    });
    await check('explain: disabled without an API key', async () => {
      noExplain = true;
      await open(`/orders/${t2}`);
      assert(await page.getByRole('button', { name: 'Explain case' }).isDisabled(), 'button is enabled');
      await see('AI explanation is not configured on this ledger.');
      noExplain = false;
    });
    await check('evidence: opens from the order; recompute matches the ledger, not anchored', async () => {
      await open(`/orders/${t2}`);
      await click('link', 'Open the evidence bundle');
      await page.waitForURL(`**/evidence/${t2}`);
      await click('button', 'Recompute hash');
      await see('Matches the ledger hash');
      await see('Not anchored on-chain');
    });
    await check('evidence: recompute matches an anchored hash (faked anchor)', async () => {
      anchored = true;
      await open(`/evidence/${t2}`);
      await click('button', 'Recompute hash');
      await see('Matches the on-chain anchor');
    });
    await check('evidence: a changed bundle is detected against ledger and anchor (faked)', async () => {
      tampered = true;
      await open(`/evidence/${t2}`);
      await click('button', 'Recompute hash');
      await see('Does not match the ledger hash');
      await see('Does not match the on-chain anchor');
      tampered = anchored = false;
    });
    await check('no page errors', async () => assert(!errors.length, errors.join('; ')));
  } finally {
    await browser.close();
    if (dash?.pid) {
      if (process.platform === 'win32') spawnSync('taskkill', ['/F', '/T', '/PID', String(dash.pid)]);
      else dash.kill();
    }
    buyer.agent.heartbeat.stop();
    await seller.app.close();
    await ledger.close();
    await c.client.close();
    proxy.close();
    ai.close();
  }
  console.log(failed ? `\n${failed} check(s) failed` : '\nAll dashboard checks passed (SIMULATED data)');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(`e2e stopped: ${e instanceof Error ? e.message : e}`);
  process.exit(1);
});
