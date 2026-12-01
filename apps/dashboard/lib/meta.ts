import type { Metadata } from 'next';

export const SITE_URL = process.env.SITE_URL || 'https://deliveryledger.markovgames.com';
const IMAGE = { url: '/og.png', width: 1200, height: 630, alt: 'DeliveryLedger: What did your agent actually get?' };

/** Title, description, Open Graph and Twitter tags with absolute image URLs (metadataBase). */
export function meta(title: string | null, description: string, path?: string): Metadata {
  const full = title ? `${title} · DeliveryLedger` : 'DeliveryLedger: What did your agent actually get?';
  return {
    metadataBase: new URL(SITE_URL), title: full, description,
    openGraph: { type: 'website', siteName: 'DeliveryLedger', title: full, description, images: [IMAGE], ...(path ? { url: path } : {}) },
    twitter: { card: 'summary_large_image', title: full, description, images: [IMAGE] },
    ...(path ? { alternates: { canonical: path } } : {}),
    icons: { icon: [{ url: '/favicon.ico', sizes: '16x16 32x32' }, { url: '/favicon-32.png', type: 'image/png', sizes: '32x32' }], apple: { url: '/apple-touch-icon.png', sizes: '180x180' } },
  };
}
