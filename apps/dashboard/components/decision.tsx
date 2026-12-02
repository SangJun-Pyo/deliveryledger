import { VerdictBadge } from '@/components/ui';
import { GLOSSARY } from '@/lib/format';
import { BOND_NOTE } from '@/lib/bond';

type Node = { verdict: string } | { ask: string; yes: Node; no: Node };
/** Same order as apps/ledger/src/rules-v3.ts. */
const TREE: Node = {
  ask: 'Was something posted by the deadline?',
  no: { verdict: 'NOT_POSTED_BY_DEADLINE' },
  yes: {
    ask: 'Has it been opened publicly, by a buyer proof or a seller reveal?',
    yes: { ask: 'Does it match the commitment and the terms?', yes: { verdict: 'COMMITTED_PAYLOAD_VERIFIED' }, no: { verdict: 'COMMITTED_PAYLOAD_MISMATCH' } },
    no: {
      ask: 'Did the buyer sign a complaint after the post?',
      yes: { verdict: 'POSTED_ONCHAIN_DISPUTED' },
      no: { ask: 'Did the buyer sign that it matches?', yes: { verdict: 'COMPLETED' }, no: { verdict: 'POSTED_ONCHAIN' } },
    },
  },
};

function Branch({ node }: { node: Node }) {
  if ('verdict' in node) {
    const g = GLOSSARY[node.verdict];
    return (
      <div className="card p-4"><VerdictBadge verdict={node.verdict} large /><p className="mt-1">Proves: {g?.proven}</p><p className="text-muted">Does not prove: {g?.notProven}</p>
        {node.verdict === 'NOT_POSTED_BY_DEADLINE' && <p className="mt-2 font-semibold">Money moves on this one alone: if a seller bond covers the order, the buyer can claim it. {BOND_NOTE}</p>}
      </div>
    );
  }
  return (
    <div>
      <p className="tree-ask">{node.ask}</p>
      <ul className="tree">
        {(['no', 'yes'] as const).map((k) => <li key={k}><span className={`tree-chip ${k}`}>{k === 'yes' ? 'Yes' : 'No'}</span><Branch node={node[k]} /></li>)}
      </ul>
    </div>
  );
}
export const DecisionTree = () => <Branch node={TREE} />;
