import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { AutoRefresh, Nav } from '@/components/client';
import './globals.css';

export const metadata: Metadata = { title: 'DeliveryLedger', description: 'HSP settles the payment. DeliveryLedger shows what was posted, and lets anyone check it.' };

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="border-b border-line bg-surface">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-x-8 gap-y-2 px-5 py-3">
            <Link href="/" className="text-lg font-bold tracking-tight">DeliveryLedger</Link>
            <Nav />
          </div>
        </header>
        <main className="mx-auto max-w-7xl px-5 py-8">{children}</main>
        <AutoRefresh />
      </body>
    </html>
  );
}
