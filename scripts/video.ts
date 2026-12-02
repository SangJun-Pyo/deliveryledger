// Renders the demo video from a recorded run: real pages on the left, an explainer panel on the right, captions only.
//   pnpm video -- --variant B [--run <replay id>] [--base https://host]
// Without --base it builds and serves the dashboard locally. Every hash, number and verdict comes from the replay file.
// Frames come from Chrome's screencast (with timestamps) instead of recordVideo, whose low bitrate blurs text.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium, type Page } from 'playwright-core';
import { findRoot } from '@dl/shared';
import type { PublicCase } from '@dl/ledger';
import { contracts } from '../apps/dashboard/lib/contracts.ts';
import { GLOSSARY, VERDICTS, short } from '../apps/dashboard/lib/format.ts';
import { srt, type Cue } from './lib/srt.ts';

interface Action { at: number; do: 'prompt' | 'next' | 'verify' | 'goto' | 'scroll' | 'flow' | 'flownext'; arg?: string }
interface Beat { id: string; seconds: number; caption: string; captionB?: string; only?: 'A' | 'B'; edges: string[]; chips: string[]; actions: Action[] }
interface Timeline { title: { seconds: number; caption: string }; beats: Beat[]; end: { seconds: number; caption: string; limit: string } }
interface Replay { run: string; recordedAt: string; board: { address: string }; cases: Record<string, PublicCase> }

const FADE = 0.5;
const PROMPT: Record<string, string> = { T1: 'Buy a USD→KES quote for 500 USD', T2: 'Buy from a seller that never posts', T5: 'Buy from a seller that posts the wrong data, then prove it' };
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.max(0, ms)));

function ffmpeg(args: string[]) {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffmpeg: ${(r.stderr || r.error?.message || '').trim().slice(0, 600)}`);
}

/** Saves every changed frame with its time; ffmpeg turns them into a constant frame rate later. */
async function record(page: Page, dir: string, width: number, height: number) {
  mkdirSync(dir, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const frames: { file: string; t: number }[] = [];
  cdp.on('Page.screencastFrame', (f) => {
    const file = join(dir, `${String(frames.length).padStart(6, '0')}.jpg`);
    writeFileSync(file, Buffer.from(f.data, 'base64'));
    frames.push({ file, t: (f.metadata.timestamp ?? Date.now() / 1000) });
    void cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {});
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: width, maxHeight: height, everyNthFrame: 1 });
  return {
    async stop(t0: number, t1: number, out: string) {
      await cdp.send('Page.stopScreencast');
      const before = frames.filter((f) => f.t <= t0).at(-1) ?? frames[0];
      const used = [...(before ? [{ ...before, t: t0 }] : []), ...frames.filter((f) => f.t > t0 && f.t < t1)];
      if (!used.length) throw new Error('no frames were captured');
      const list = used.map((f, i) => `file '${f.file.replaceAll('\\', '/')}'\nduration ${((used[i + 1]?.t ?? t1) - f.t).toFixed(4)}`).join('\n');
      writeFileSync(`${out}.txt`, `${list}\nfile '${used.at(-1)!.file.replaceAll('\\', '/')}'\n`);
      ffmpeg(['-f', 'concat', '-safe', '0', '-i', `${out}.txt`, '-vf', `fps=30,scale=${width}:${height}:flags=lanczos,setsar=1,format=yuv420p`, '-t', String(t1 - t0), '-c:v', 'libx264', '-crf', '14', '-preset', 'veryfast', out]);
    },
  };
}

async function main() {
  const { values } = parseArgs({ args: process.argv.slice(2).filter((a) => a !== '--'), options: { variant: { type: 'string', default: 'B' }, run: { type: 'string' }, base: { type: 'string' }, 'all-beats': { type: 'boolean', default: false } } });
  const variant = values.variant;
  if (variant !== 'A' && variant !== 'B') throw new Error('--variant takes A (real HSP) or B (HSP pending)');
  const root = findRoot();
  const replayDir = join(root, 'apps', 'dashboard', 'replays');
  const replays = readdirSync(replayDir).filter((f) => f.endsWith('.json')).sort().reverse().map((f) => JSON.parse(readFileSync(join(replayDir, f), 'utf8')) as Replay);
  const fits = (r: Replay) => ['T1', 'T5'].every((n) => r.cases[n]?.simulatedPayment === (variant === 'B'));
  const run = values.run ? replays.find((r) => r.run === values.run) : replays.find(fits);
  if (!run) throw new Error(values.run ? `no replay ${values.run}` : `no replay for variant ${variant}`);
  if (!fits(run)) throw new Error(`run ${run.run} does not fit variant ${variant}: A needs real HSP payments for T1 and T5, B is for simulated ones`);
  const page0 = replays.find((r) => r.cases.T5 && r.cases.T1 && r.cases.T2);
  if (variant === 'B' && page0?.run !== run.run && !values.base) console.log('note: /lab shows the newest run, which may differ from --run');

  const timeline = JSON.parse(readFileSync(join(root, 'video', 'timeline.json'), 'utf8')) as Timeline;
  const fill = (s: string): string => s.replace(/\{([\w.]+)\}/g, (_m, k: string) => {
    if (k === 'board') return short(run.board.address, 8, 4);
    if (k === 'label') return variant === 'B' ? 'replay of a recorded run' : 'real HSP QA run';
    const [name, field] = k.split('.') as [string, string];
    const c = run.cases[name] ?? replays.find((r) => r.cases[name])?.cases[name];
    if (!c) throw new Error(`no case ${name}`);
    const tx = (h: string | null | undefined) => { if (!h) throw new Error(`${k}: no transaction recorded`); return short(h, 8, 4); };
    switch (field) {
      case 'commit': return tx(c.board.commit?.tx);
      case 'delivery': return tx(c.board.delivery?.tx);
      case 'proof': return tx(c.board.proof?.tx);
      case 'reveal': return c.board.reveal ? 'yes' : 'none';
      case 'before': return String(Math.round((Date.parse(c.payment.settledAt!) - Date.parse(c.board.commit!.at)) / 1000));
      case 'verdict': return VERDICTS[c.verdict!.verdict]?.label ?? c.verdict!.verdict;
      case 'payment': return c.simulatedPayment ? 'SIMULATED payment' : `${c.payment.status} · ${short(c.payment.txHash, 8, 4)}`;
      default: throw new Error(`unknown field ${k}`);
    }
  });
  void GLOSSARY;
  // --all-beats also renders the beats of the other variant, to try them out.
  // The panel footer names the payment of the case the beat shows, read from the replay (no scene says more than its case).
  const SCENE: Record<string, string> = { ask: 'T1', commit: 'T1', pay: 'T1', post: 'T1', t2: 'T2', t5: 'T5', proof: 'T5', verify: 'T5', flow: 'T5' };
  const foot = (id: string): string => {
    const name = SCENE[id];
    if (!name) return 'Read live from HSK Chain testnet.';
    const c = run.cases[name] ?? replays.find((r) => r.cases[name])?.cases[name];
    if (!c) throw new Error(`no case ${name}`);
    return c.simulatedPayment ? 'SIMULATED payment' : 'Real HSP payment (HSP QA, Sepolia USDC)';
  };
  const beats = timeline.beats.filter((b) => !b.only || b.only === variant || values['all-beats']).map((b) => ({ ...b, caption: fill(variant === 'B' ? b.captionB ?? b.caption : b.caption), chips: b.chips.map(fill), foot: foot(b.id) }));

  const work = join(root, 'video', 'work');
  const out = join(root, 'video', 'out');
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  mkdirSync(out, { recursive: true });

  let server: ChildProcess | undefined;
  let base = values.base?.replace(/\/$/, '');
  if (!base) {
    const app = join(root, 'apps', 'dashboard');
    console.log('building the dashboard');
    const b = spawnSync(process.execPath, [join(app, 'node_modules', 'next', 'dist', 'bin', 'next'), 'build'], { cwd: app, encoding: 'utf8', env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' } });
    if (b.status !== 0) throw new Error(`next build failed: ${(b.stderr || b.stdout).slice(-500)}`);
    const standalone = join(app, '.next', 'standalone', 'apps', 'dashboard');
    cpSync(join(app, '.next', 'static'), join(standalone, '.next', 'static'), { recursive: true });
    server = spawn(process.execPath, ['server.js'], { cwd: standalone, env: { ...process.env, PORT: '3300', HOSTNAME: '127.0.0.1', PUBLIC_MODE: '1' }, stdio: 'ignore' });
    base = 'http://127.0.0.1:3300';
  }
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    let up = false;
    for (const until = Date.now() + 60_000; !up && Date.now() < until; await sleep(500)) up = await fetch(`${base}/lab`).then((r) => r.ok, () => false);
    if (!up) throw new Error('the dashboard is not reachable');
    await fetch(`${base}/proof`).catch(() => {}); // fills its cache

    // 640x600 at 1.8: the phone-sized layout, so that the smallest card text is about 26 px in the video.
    const left = await browser.newPage({ viewport: { width: 640, height: 600 }, deviceScaleFactor: 1.8, colorScheme: 'dark' });
    await left.addInitScript(() => {
      addEventListener('DOMContentLoaded', () => {
        const s = document.createElement('style');
        s.textContent = '::-webkit-scrollbar{display:none} main{padding-bottom:300px!important} ol > li[data-step]{transition:opacity .5s} ol > li[data-step]:not([data-current]){opacity:.45} #vc{position:fixed;z-index:99;left:0;top:0;width:26px;height:26px;margin:-13px 0 0 -13px;border-radius:50%;background:#fbb31555;border:3px solid #fbb315;pointer-events:none;transition:transform .15s} #vc.down{transform:scale(.6);background:#fbb315bb}';
        document.head.append(s);
        const c = document.createElement('div');
        c.id = 'vc';
        document.documentElement.append(c);
        const saved = sessionStorage.getItem('vc');
        if (saved) c.style.translate = saved;
        addEventListener('mousemove', (e) => { c.style.translate = `${e.clientX}px ${e.clientY}px`; sessionStorage.setItem('vc', c.style.translate); });
        addEventListener('mousedown', () => c.classList.add('down'));
        addEventListener('mouseup', () => setTimeout(() => c.classList.remove('down'), 250));
      });
    });
    await left.goto(`${base}/lab?pace=manual`);
    await left.waitForLoadState('networkidle');
    const right = await browser.newPage({ viewport: { width: 768, height: 1080 }, colorScheme: 'dark' });
    await right.goto(`file://${join(root, 'video', 'panel.html').replaceAll('\\', '/')}`);
    await right.evaluate(([n, f]) => (window as any).setup(n, f), [beats.length, beats[0]!.foot] as const);

    /** Keeps the card that is being talked about in the middle; a tall one starts near the top. */
    const focus = () => left.evaluate(() => {
      const cards = [...document.querySelectorAll('li[data-step][data-current]')];
      const el = cards.at(-1);
      if (!el) return;
      const r = el.getBoundingClientRect();
      const top = r.height > innerHeight - 60 ? 20 : (innerHeight - r.height) / 2;
      scrollBy({ top: r.top - top, behavior: 'smooth' });
    });
    let mouse = { x: 330, y: 160 };
    const move = async (x: number, y: number) => {
      const n = 24;
      for (let i = 1; i <= n; i++) { await left.mouse.move(mouse.x + ((x - mouse.x) * i) / n, mouse.y + ((y - mouse.y) * i) / n); await sleep(14); }
      mouse = { x, y };
    };
    const clickOn = async (name: string) => {
      const el = left.getByRole('button', { name, exact: true }).last();
      await el.evaluate((e) => e.scrollIntoView({ block: 'center', behavior: 'smooth' }));
      await sleep(700);
      const box = (await el.boundingBox())!;
      await move(box.x + box.width / 2, box.y + box.height / 2);
      await left.mouse.down();
      await sleep(120);
      await left.mouse.up();
      // Out of the way, so that it does not cover the text.
      await sleep(250);
      await move(618, 566);
    };
    const act = async (a: Action) => {
      if (a.do === 'prompt') {
        await clickOn(PROMPT[a.arg!]!);
        await sleep(700);
        await focus();
      } else if (a.do === 'next') {
        await left.evaluate(() => { dispatchEvent(new Event('lab-next')); });
        await sleep(450);
        await focus();
      }
      else if (a.do === 'verify') {
        await clickOn('Verify publicly');
        await left.getByText('Payload hash does not match').waitFor({ timeout: 20_000 });
        await left.locator('li[data-step=verify]').last().evaluate((e) => { scrollBy({ top: e.getBoundingClientRect().top - 24, behavior: 'smooth' }); });
      } else if (a.do === 'goto') await left.goto(base + a.arg!);
      else if (a.do === 'flow') {
        await left.goto(`${base}/`);
        await left.getByRole('radio', { name: a.arg! }).click();
        await left.locator('#flow-box li').nth(0).evaluate((e) => { scrollBy({ top: e.getBoundingClientRect().top - 60, behavior: 'instant' }); });
      } else if (a.do === 'flownext') {
        // Without moving to the button: the step itself is what should be seen.
        await left.locator('#flow-box').getByRole('button', { name: 'Next', exact: true }).evaluate((e) => (e as HTMLButtonElement).click());
        await sleep(120);
        await left.locator('#flow-box li:has([data-on])').evaluate((e) => { const b = e.getBoundingClientRect(); scrollBy({ top: b.height > innerHeight - 60 ? b.top - 24 : b.top - (innerHeight - b.height) / 2, behavior: 'smooth' }); });
      }
      else await left.evaluate((y) => scrollBy({ top: y, behavior: 'smooth' }), Number(a.arg));
    };

    await move(600, 430);
    // Warm-up, so that both recordings have a first frame before t0.
    const recL = await record(left, join(work, 'left'), 1152, 1080);
    const recR = await record(right, join(work, 'right'), 768, 1080);
    await right.evaluate(([i, b]) => (window as any).beat(i, b), [0, beats[0]] as const);
    await sleep(1200);
    const t0 = Date.now() / 1000;
    let start = t0;
    for (const [i, b] of beats.entries()) {
      console.log(`beat ${b.id}`);
      if (i) await right.evaluate(([n, x]) => (window as any).beat(n, x), [i, b] as const);
      for (const a of b.actions) {
        await sleep((start + a.at) * 1000 - Date.now());
        await act(a);
      }
      const over = Date.now() / 1000 - (start + b.seconds);
      if (over > 0.3) throw new Error(`beat ${b.id} needs ${over.toFixed(1)} s more than planned`);
      start += b.seconds;
      await sleep(start * 1000 - Date.now());
    }
    const t1 = start;
    await recL.stop(t0, t1, join(work, 'left.mp4'));
    await recR.stop(t0, t1, join(work, 'right.mp4'));

    const cardPage = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    const card = async (file: string, c: object) => {
      await cardPage.goto(`file://${join(root, 'video', 'card.html').replaceAll('\\', '/')}`);
      await cardPage.evaluate((x) => (window as any).card(x), c);
      await cardPage.screenshot({ path: join(work, file) });
    };
    // The live site, most prominent on both cards.
    const site = process.env.PUBLIC_HOST || 'deliveryledger.markovgames.com';
    await card('title.png', { caption: timeline.title.caption, site, note: variant === 'B' ? 'HSP QA access pending: payments in this video are simulated. The HSK Chain records are real.' : '' });
    await card('end.png', { caption: timeline.end.caption, limit: timeline.end.limit, facts: [['Try it', site], ['GitHub', 'github.com/SangJun-Pyo/deliveryledger'], ['DoraHacks', 'dorahacks.io/build/52826'], ['DeliveryBoard', run.board.address], ['EvidenceRegistry', contracts.registry.address]] });

    const main = t1 - t0;
    const [ts, es] = [timeline.title.seconds, timeline.end.seconds];
    const file = join(out, `deliveryledger_demo_${variant}.mp4`);
    ffmpeg([
      '-loop', '1', '-t', String(ts), '-r', '30', '-i', join(work, 'title.png'), '-i', join(work, 'left.mp4'), '-i', join(work, 'right.mp4'), '-loop', '1', '-t', String(es), '-r', '30', '-i', join(work, 'end.png'),
      '-filter_complex',
      `[0:v]format=yuv420p,setsar=1,fps=30,settb=1/30[t];[1:v][2:v]hstack=inputs=2,format=yuv420p,setsar=1,fps=30,settb=1/30[m];[3:v]format=yuv420p,setsar=1,fps=30,settb=1/30[e];[t][m]xfade=transition=fade:duration=${FADE}:offset=${ts - FADE}[a];[a][e]xfade=transition=fade:duration=${FADE}:offset=${ts - FADE + main - FADE}[v]`,
      '-map', '[v]', '-r', '30', '-c:v', 'libx264', '-crf', '18', '-preset', 'medium', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', file,
    ]);
    const cues: Cue[] = [];
    let at = 0;
    const cue = (seconds: number, text: string) => { cues.push({ from: at, to: at + seconds, text }); at += seconds; };
    cue(ts - FADE, timeline.title.caption);
    for (const b of beats) cue(b.seconds, b.caption);
    cues.at(-1)!.to -= FADE;
    at -= FADE;
    cue(es, timeline.end.caption);
    writeFileSync(join(out, 'captions.srt'), srt(cues));
    rmSync(work, { recursive: true, force: true });
    console.log(`${file}\n${at.toFixed(1)} s, run ${run.run}`);
    if (at > 160) throw new Error('longer than 2:40');
  } finally {
    await browser.close();
    server?.kill();
  }
}

main().catch((e) => {
  console.error(`video stopped: ${e instanceof Error ? e.message : e}`);
  process.exitCode = 1;
});
