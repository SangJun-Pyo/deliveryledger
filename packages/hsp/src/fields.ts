import { HspSchemaError, type ChainConfig, type Hex, type PaySelection, type PaymentStatus, type PreparedPayment, type Protocol } from './types.ts';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Breadth-first: every non-null value stored under one of `names`, shallowest first. */
export function findAll(root: unknown, names: string[]): unknown[] {
  const out: unknown[] = [];
  let level: unknown[] = [root];
  while (level.length) {
    const next: unknown[] = [];
    for (const node of level) {
      if (Array.isArray(node)) next.push(...node);
      else if (isObj(node)) {
        for (const [k, v] of Object.entries(node)) {
          if (names.includes(k) && v !== null && v !== undefined) out.push(v);
          if (typeof v === 'object' && v !== null) next.push(v);
        }
      }
    }
    level = next;
  }
  return out;
}

/** Looked up at the top level or inside a common response envelope. */
function envelopeField(raw: unknown, name: string): unknown {
  const tops = [raw, ...['data', 'result', 'order', 'payment'].map((k) => (isObj(raw) ? raw[k] : undefined))];
  for (const t of tops) if (isObj(t) && t[name] !== undefined && t[name] !== null) return t[name];
  return undefined;
}

export function requiredField(tool: string, raw: unknown, name: string): unknown {
  const v = envelopeField(raw, name);
  if (v === undefined || v === '') throw new HspSchemaError(`${tool} did not return "${name}"; see data/hsp-log.jsonl`);
  return v;
}

export function requiredString(tool: string, raw: unknown, name: string): string {
  const v = requiredField(tool, raw, name);
  if (typeof v !== 'string' && typeof v !== 'number') throw new HspSchemaError(`${tool}: "${name}" is not a string`);
  return String(v);
}

export function optionalString(raw: unknown, name: string): string | null {
  const v = envelopeField(raw, name);
  return typeof v === 'string' && v !== '' ? v : null;
}

/** JSON.parse silently rounds integers above 2^53; amounts and nonces must not be altered. */
export function assertExactNumbers(value: unknown): void {
  if (typeof value === 'number' && Number.isInteger(value) && !Number.isSafeInteger(value)) {
    throw new HspSchemaError('HSP returned an integer too large to represent exactly; refusing to use it');
  }
  if (typeof value === 'object' && value !== null) Object.values(value).forEach(assertExactNumbers);
}

/**
 * Live shape (12/2): {networks: [{chain_id, name}], tokens: [{chain_id, address, symbol, decimals, payment_protocol}]}, every enabled one.
 * Picks the one token with the selected chain id and exact symbol; none or several stays undefined (refuse, never guess).
 */
function selectFromLists(raw: Obj, pay: PaySelection | undefined, simulated: boolean): ChainConfig {
  const tokens = (raw.tokens as unknown[]).filter(isObj);
  const hits = pay ? tokens.filter((t) => Number(t.chain_id) === pay.chainId && t.symbol === pay.symbol) : tokens;
  const t = hits.length === 1 ? hits[0]! : undefined;
  const nets = t ? (raw.networks as unknown[]).filter(isObj).filter((n) => Number(n.chain_id) === Number(t.chain_id)) : [];
  const ambiguous = [...(hits.length > 1 ? ['token'] : []), ...(nets.length > 1 ? ['network'] : [])];
  const protocol = typeof t?.payment_protocol === 'string' ? t.payment_protocol.toLowerCase() : undefined;
  return {
    network: nets.length === 1 && typeof nets[0]!.name === 'string' ? nets[0]!.name : undefined,
    chainId: t && Number.isInteger(Number(t.chain_id)) ? Number(t.chain_id) : undefined,
    tokenAddress: typeof t?.address === 'string' && /^0x[0-9a-fA-F]{40}$/.test(t.address) ? (t.address.toLowerCase() as Hex) : undefined,
    coin: typeof t?.symbol === 'string' ? t.symbol : undefined,
    decimals: typeof t?.decimals === 'number' && Number.isInteger(t.decimals) ? t.decimals : undefined,
    paymentProtocol: protocol === 'eip3009' || protocol === 'permit2' ? protocol : undefined,
    ambiguous, raw, simulated,
  };
}

export function parseChainConfig(raw: unknown, simulated: boolean, pay?: PaySelection): ChainConfig {
  if (isObj(raw) && Array.isArray(raw.tokens) && Array.isArray(raw.networks)) return selectFromLists(raw, pay, simulated);
  const ambiguous: string[] = [];
  function one<T>(label: string, values: T[]): T | undefined {
    const distinct = [...new Set(values)];
    if (distinct.length > 1) ambiguous.push(label);
    return distinct.length === 1 ? distinct[0] : undefined;
  }
  const strings = (names: string[]) => findAll(raw, names).filter((v): v is string => typeof v === 'string' && v !== '');
  const ints = (names: string[]) =>
    findAll(raw, names)
      .filter((v) => (typeof v === 'number' && Number.isInteger(v)) || (typeof v === 'string' && /^\d+$/.test(v)))
      .map(Number);

  const networks = strings(['network', 'network_id', 'networkId']);
  const network = one('network', networks);
  const caip = networks.flatMap((n) => /^eip155:(\d+)$/.exec(n)?.[1] ?? []).map(Number);
  const chainId = one('chainId', [...ints(['chain_id', 'chainId']), ...caip]);
  const tokenAddress = one(
    'tokenAddress',
    strings(['token_address', 'tokenAddress', 'contract_address', 'contractAddress', 'asset', 'token', 'usdc_address'])
      .filter((v) => /^0x[0-9a-fA-F]{40}$/.test(v))
      .map((v) => v.toLowerCase()),
  ) as Hex | undefined;
  const coin = one('coin', strings(['coin', 'symbol', 'token_symbol', 'tokenSymbol']));
  const decimals = one('decimals', ints(['decimals', 'token_decimals', 'tokenDecimals']));
  const paymentProtocol = one(
    'paymentProtocol',
    strings(['payment_protocol', 'paymentProtocol']).map((v) => v.toLowerCase()).filter((v) => v === 'eip3009' || v === 'permit2'),
  ) as Protocol | undefined;
  return { network, chainId, tokenAddress, coin, decimals, paymentProtocol, ambiguous, raw, simulated };
}

export function parsePrepared(raw: unknown, simulated: boolean): PreparedPayment {
  const t = 'prepare_payment';
  const total = requiredString(t, raw, 'token_total_raw');
  if (!/^\d+$/.test(total)) throw new HspSchemaError(`${t}: token_total_raw is not an integer`);
  const exp = envelopeField(raw, 'quote_expires_at');
  return {
    eip712: requiredField(t, raw, 'eip712'),
    cartHash: requiredField(t, raw, 'cart_hash'),
    paymentPayload: requiredField(t, raw, 'payment_payload'),
    paymentMandateContents: requiredField(t, raw, 'payment_mandate_contents'),
    tokenTotalRaw: total,
    quoteExpiresAt: typeof exp === 'string' || typeof exp === 'number' ? exp : null,
    payTo: requiredString(t, raw, 'pay_to'),
    payer: requiredString(t, raw, 'payer'),
    paymentRequestId: requiredString(t, raw, 'payment_request_id'),
    raw,
    simulated,
  };
}

const isPaymentStatus = (s: unknown): s is string => typeof s === 'string' && s.startsWith('payment-');

export function parseStatus(raw: unknown, simulated: boolean): PaymentStatus {
  const payment = findAll(raw, ['payment']).find(isObj);
  const all = [...new Set(findAll(raw, ['status', 'payment_status']).filter(isPaymentStatus))];
  const own = isPaymentStatus(payment?.status) ? payment.status : null;
  const bool = (name: string) => {
    const vals = [...new Set(findAll(raw, [name]).filter((v): v is boolean => typeof v === 'boolean'))];
    return vals.length === 1 ? vals[0]! : null;
  };
  const str = (root: unknown, name: string) =>
    findAll(root, [name]).find((v): v is string => typeof v === 'string' && v !== '') ?? null;
  return {
    status: own ?? (all.length === 1 ? all[0]! : null),
    statusReason: str(raw, 'status_reason'),
    txHash: str(payment ?? raw, 'tx_signature'),
    attributionVerified: bool('attribution_verified'),
    gasFeeAdvanced: bool('gas_fee_advanced'),
    raw,
    simulated,
  };
}
