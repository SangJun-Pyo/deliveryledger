import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { assertExactNumbers, optionalString, parseChainConfig, parsePrepared, parseStatus, requiredField, requiredString } from './fields.ts';
import type { LogFn } from './log.ts';
import {
  HspBlockedError, HspSchemaError, HspToolError, REQUIRED_TOOLS,
  type CreateOrderInput, type HspClient, type Hex, type PaySelection, type PreparedPayment, type Protocol,
} from './types.ts';

const RAW_TOOLS = new Set(['get_chain_config', 'create_order', 'get_order']);
/** One file per call, written as received; numbers stay as the transport delivered them. */
function saveRaw(dir: string, tool: string, args: unknown, response: unknown) {
  mkdirSync(dir, { recursive: true });
  const at = new Date().toISOString();
  writeFileSync(join(dir, `${tool}.${at.replace(/[:.]/g, '-')}.json`), `${JSON.stringify({ tool, at, args, response }, null, 2)}
`);
}

type Args = Record<string, unknown>;
export interface LiveTool { name: string; description?: string; inputSchema: Record<string, unknown> }

/** rawDir: every get_chain_config and create_order request and response is also saved there as one JSON file, unchanged (for fitting cart.ts to the live schema). */
/** pay: which enabled token to use; without it a config listing several tokens is refused. */
export interface McpOptions { url: string; merchantName: string; log: LogFn; timeoutMs?: number; rawDir?: string; pay?: PaySelection }

function rethrowConnection(e: unknown, url: string): never {
  const msg = e instanceof Error ? e.message : String(e);
  const code = (e as { code?: unknown })?.code;
  if (code === 401 || code === 403 || /\b(401|403)\b|forbidden|unauthorized/i.test(msg)) {
    throw new HspBlockedError(`HSP refused this machine (${url}). Confirm the egress IP is on the QA allowlist. Not retrying.`);
  }
  throw e;
}

export class McpHspClient implements HspClient {
  readonly simulated = false;
  private client: Client | null = null;
  private tools = new Map<string, LiveTool>();
  private readonly opts: McpOptions;
  private readonly timeout: number;

  constructor(opts: McpOptions) {
    // Every record names its endpoint, so local test traffic can never pass for HSP evidence.
    this.opts = { ...opts, log: (e) => opts.log({ ...e, endpoint: opts.url }) };
    this.timeout = opts.timeoutMs ?? 30_000;
  }

  async health(): Promise<unknown> {
    const url = new URL('health', this.opts.url).href;
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    const body = await res.text();
    this.opts.log({ kind: 'health', simulated: false, httpStatus: res.status, response: body.slice(0, 2000) });
    if (res.status === 401 || res.status === 403) rethrowConnection({ code: res.status }, url);
    if (!res.ok) throw new Error(`HSP health returned HTTP ${res.status}`);
    return JSON.parse(body);
  }

  private async connect(): Promise<Client> {
    if (this.client) return this.client;
    const client = new Client({ name: 'deliveryledger', version: '0.1.0' });
    const transport = new StreamableHTTPClientTransport(new URL(this.opts.url), {
      reconnectionOptions: { maxRetries: 0, initialReconnectionDelay: 1000, maxReconnectionDelay: 1000, reconnectionDelayGrowFactor: 1 },
    });
    try {
      await client.connect(transport, { timeout: this.timeout });
      let cursor: string | undefined;
      do {
        const page = await client.listTools(cursor ? { cursor } : {}, { timeout: this.timeout });
        for (const t of page.tools) this.tools.set(t.name, t as LiveTool);
        cursor = page.nextCursor;
      } while (cursor);
    } catch (e) {
      this.opts.log({ kind: 'connect_error', simulated: false, error: e instanceof Error ? e.message : String(e) });
      await client.close().catch(() => {});
      rethrowConnection(e, this.opts.url);
    }
    const missing = REQUIRED_TOOLS.filter((t) => !this.tools.has(t));
    if (missing.length) {
      await client.close().catch(() => {});
      throw new HspSchemaError(`HSP MCP is missing required tools: ${missing.join(', ')}`);
    }
    this.client = client;
    return client;
  }

  async listTools(): Promise<string[]> {
    await this.connect();
    return [...this.tools.keys()];
  }

  async toolSchemas(): Promise<LiveTool[]> {
    await this.connect();
    return [...this.tools.values()];
  }

  private validateArgs(tool: string, args: Args): void {
    const { $schema: _ignored, ...schema } = this.tools.get(tool)!.inputSchema;
    const validate = new Ajv2020({ strict: false, allErrors: true, validateFormats: false }).compile(schema);
    if (!validate(args)) {
      const why = (validate.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message}`).join('; ');
      throw new HspSchemaError(`${tool}: arguments do not match the live schema, nothing was sent. ${why}`);
    }
    // Without additionalProperties:false a misnamed argument passes validation and the server may drop it.
    const props = schema.properties as Record<string, unknown> | undefined;
    const extra = props ? Object.keys(args).filter((k) => !(k in props)) : [];
    if (extra.length) throw new HspSchemaError(`${tool}: live schema has no argument ${extra.join(', ')}, nothing was sent.`);
  }

  private async call(tool: string, args: Args): Promise<unknown> {
    const client = await this.connect();
    this.validateArgs(tool, args);
    this.opts.log({ kind: 'request', simulated: false, tool, args });
    const started = Date.now();
    let res: Awaited<ReturnType<Client['callTool']>>;
    try {
      res = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: this.timeout });
    } catch (e) {
      this.opts.log({ kind: 'error', simulated: false, tool, ms: Date.now() - started, error: e instanceof Error ? e.message : String(e) });
      rethrowConnection(e, this.opts.url);
    }
    this.opts.log({ kind: 'response', simulated: false, tool, ms: Date.now() - started, response: res });
    if (this.opts.rawDir && RAW_TOOLS.has(tool)) saveRaw(this.opts.rawDir, tool, args, res);

    const content = Array.isArray(res.content) ? (res.content as { type: string; text?: string }[]) : [];
    const text = content.filter((c) => c.type === 'text').map((c) => c.text ?? '').join('');
    const parse = (s: string): unknown => { try { return JSON.parse(s); } catch { return s; } };
    let value: unknown = res.structuredContent ?? parse(text);
    // FastMCP wraps non-object results as {result: "..."}.
    if (typeof value === 'object' && value !== null && Object.keys(value).length === 1 && typeof (value as Args).result === 'string') {
      value = parse((value as Args).result as string);
    }
    const env = typeof value === 'object' && value !== null ? (value as Args) : {};
    const rawCode = env.code ?? env.error_code;
    const code = rawCode === undefined || rawCode === null ? null : String(rawCode);
    const codeOk = code === null || ['0', '200', 'ok', 'success'].includes(code.toLowerCase());
    const hasError = env.error !== undefined && env.error !== null && env.error !== '' && env.error !== false;
    if (res.isError || hasError || env.success === false || !codeOk) {
      const detail = text || JSON.stringify(value);
      throw new HspToolError(tool, codeOk ? (/\b30043\b/.exec(detail)?.[0] ?? null) : code, detail.slice(0, 1000));
    }
    if (typeof value !== 'object' || value === null) throw new HspSchemaError(`${tool} did not return a JSON object; see data/hsp-log.jsonl`);
    assertExactNumbers(value);
    return value;
  }

  async getChainConfig() {
    return parseChainConfig(await this.call('get_chain_config', {}), false, this.opts.pay);
  }

  async createOrder(input: CreateOrderInput) {
    await this.connect();
    const props = this.tools.get('create_order')!.inputSchema.properties as Record<string, { type?: string }> | undefined;
    // cart_mandate is our own object, so it may be serialized when the live schema asks for a string.
    const cart = props?.cart_mandate?.type === 'string' ? JSON.stringify(input.cartMandate) : input.cartMandate;
    const raw = await this.call('create_order', { merchant_name: input.merchantName, pay_to: input.payTo, cart_mandate: cart });
    return {
      flowId: requiredString('create_order', raw, 'flow_id'),
      paymentRequestId: requiredString('create_order', raw, 'payment_request_id'),
      paymentUrl: optionalString(raw, 'payment_url'),
      raw,
      simulated: false,
    };
  }

  getOrder(flowId: string) {
    return this.call('get_order', { flow_id: flowId });
  }

  async preparePayment(i: { flowId: string; payer: Hex; protocol: Protocol }) {
    return parsePrepared(await this.call('prepare_payment', { flow_id: i.flowId, payer: i.payer, protocol: i.protocol }), false);
  }

  async finalizePayment({ signature, prepared }: { signature: Hex; prepared: PreparedPayment }) {
    const raw = await this.call('finalize_payment', {
      signature,
      payment_payload: prepared.paymentPayload,
      payment_mandate_contents: prepared.paymentMandateContents,
      cart_hash: prepared.cartHash,
    });
    return { paymentMandateJson: requiredField('finalize_payment', raw, 'payment_mandate_json') };
  }

  async submitPayment(paymentMandateJson: unknown) {
    const raw = await this.call('submit_payment', { payment_mandate_json: paymentMandateJson });
    return { status: parseStatus(raw, false).status, raw };
  }

  async queryPayment(i: { flowId?: string; paymentRequestId?: string }) {
    const id = i.flowId ? { flow_id: i.flowId } : { payment_request_id: i.paymentRequestId };
    return parseStatus(await this.call('query_payment', { ...id, expected_merchant_name: this.opts.merchantName }), false);
  }

  async close() {
    await this.client?.close();
    this.client = null;
  }
}
