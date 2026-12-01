import type { Metadata, Viewport } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { AutoRefresh, Nav } from '@/components/client';
import { Footer, Logo } from '@/components/brand';
import { PageFade } from '@/components/page-fade';
import { meta } from '@/lib/meta';
import './globals.css';

export const metadata: Metadata = meta(null, 'HSP settles the payment. DeliveryLedger shows what was posted, and lets anyone check it.');
export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: [{ media: '(prefers-color-scheme: light)', color: '#f5f6f3' }, { media: '(prefers-color-scheme: dark)', color: '#101412' }] };

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="border-b border-line bg-surface">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-x-8 gap-y-2 px-5 py-3">
            <Link href="/lab" aria-label="DeliveryLedger, open the lab"><Logo /></Link>
            <Nav />
          </div>
        </header>
        <main className="mx-auto min-h-[70vh] max-w-7xl px-5 py-8"><PageFade><div>{children}</div></PageFade></main>
        <Footer />
        <AutoRefresh />
      </body>
    </html>
  );
}
