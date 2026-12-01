import Link from 'next/link';

export default function NotFound() {
  return <div className="card space-y-2 px-6 py-10"><h1 className="text-xl font-bold">Not found</h1><p className="text-muted">The ledger has no such order. <Link className="link" href="/orders">See all orders</Link></p></div>;
}
