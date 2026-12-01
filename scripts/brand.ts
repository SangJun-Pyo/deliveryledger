// Renders favicon.ico, favicon-32.png, apple-touch-icon.png and og.png from brand/*.svg and brand/og.html.   pnpm brand
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { findRoot } from '@dl/shared';

/** An .ico is a small directory followed by PNG files. */
function ico(images: { size: number; png: Buffer }[]): Buffer {
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach(({ size, png }, i) => {
    const at = 6 + 16 * i;
    head.writeUInt8(size, at);
    head.writeUInt8(size, at + 1);
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(png.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([head, ...images.map((x) => x.png)]);
}

async function main() {
  const root = findRoot();
  const url = (f: string) => `file://${join(root, 'brand', f).replaceAll('\\', '/')}`;
  const out = (f: string) => join(root, 'apps', 'dashboard', 'public', f);
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const icon = async (size: number, pad = 0, background = 'transparent') => {
      const page = await browser.newPage({ viewport: { width: size, height: size } });
      // The page has to be a file, otherwise the image is not allowed to load.
      await page.goto(url('og.html'));
      await page.evaluate(([s, p, b]) => {
        document.documentElement.innerHTML = `<body style="margin:0;background:${b};width:${s}px;height:${s}px;display:block;padding:${p}px;border:0;box-sizing:border-box"><img src="mark.svg" style="width:${s - 2 * p}px;height:${s - 2 * p}px;display:block"></body>`;
      }, [size, pad, background] as const);
      await page.waitForFunction(() => document.images[0]?.complete && document.images[0].naturalWidth > 0);
      const png = await page.screenshot({ omitBackground: true });
      await page.close();
      return png;
    };
    const [p16, p32, p180] = [await icon(16, 0, '#101412'), await icon(32, 0, '#101412'), await icon(180, 22, '#101412')];
    writeFileSync(out('favicon.ico'), ico([{ size: 16, png: p16 }, { size: 32, png: p32 }]));
    writeFileSync(out('favicon-32.png'), p32);
    writeFileSync(out('apple-touch-icon.png'), p180);
    const og = await browser.newPage({ viewport: { width: 1200, height: 630 } });
    await og.goto(url('og.html'));
    await og.waitForFunction(() => document.images[0]?.complete && document.images[0].naturalWidth > 0);
    await og.screenshot({ path: out('og.png') });
  } finally {
    await browser.close();
  }
  console.log('apps/dashboard/public: favicon.ico, favicon-32.png, apple-touch-icon.png, og.png');
}

main().catch((e) => {
  console.error(`brand stopped: ${e instanceof Error ? e.message : e}`);
  process.exitCode = 1;
});
