'use client';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { TERMS, type TermName } from '@/lib/terms';

/** A word with its explanation on hover, focus or tap. The bubble lives in the body, so no table or card can cut it off. */
export function Term({ name, children, className = 'term' }: { name: TermName; children?: ReactNode; className?: string }) {
  const ref = useRef<HTMLButtonElement>(null);
  const id = useId();
  const [at, setAt] = useState<{ left: number; top: number; up: boolean } | null>(null);
  const open = () => {
    const r = ref.current!.getBoundingClientRect();
    const width = Math.min(340, innerWidth - 24);
    const up = r.bottom + 150 > innerHeight && r.top > 160;
    setAt({ left: Math.max(12, Math.min(r.left, innerWidth - width - 12)), top: up ? r.top - 8 : r.bottom + 8, up });
  };
  const close = () => setAt(null);
  useEffect(() => {
    if (!at) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    addEventListener('scroll', close, true);
    addEventListener('keydown', key);
    return () => { removeEventListener('scroll', close, true); removeEventListener('keydown', key); };
  }, [at]);
  return (
    <>
      <button ref={ref} type="button" className={className} aria-describedby={at ? id : undefined} onMouseEnter={open} onMouseLeave={close} onFocus={open} onBlur={close} onClick={(e) => { e.preventDefault(); e.stopPropagation(); open(); }}>{children ?? name}</button>
      {at && createPortal(<span id={id} role="tooltip" className="term-tip" style={{ left: at.left, top: at.top, transform: at.up ? 'translateY(-100%)' : undefined }}>{TERMS[name]}</span>, document.body)}
    </>
  );
}
