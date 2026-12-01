'use client';
import { usePathname } from 'next/navigation';
import { ViewTransition, type ReactNode } from 'react';

/** Cross-fades when the route changes. Background refreshes of the same page do not animate. */
export function PageFade({ children }: { children: ReactNode }) {
  return <ViewTransition key={usePathname()} enter="page" exit="page" update="none" default="none">{children}</ViewTransition>;
}
