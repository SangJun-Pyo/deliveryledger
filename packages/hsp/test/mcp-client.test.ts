// Drives McpHspClient over real Streamable HTTP against a local server (not HSP).
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Server as McpServer } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { HspBlockedError, HspSchemaError, HspToolError, McpHspClient, REQUIRED_TOOLS } from '../src/index.ts';

let server: Server | undefined;
let client: McpHspClient | undefined;
afterEach(async () => {
  await client?.close();
  server?.closeAllConnections();
  await new Promise((r) => (server ? server.close(r) : r(null)));
  server = client = undefined;
});

const obj = (props: Record<string, unknown>, required: string[] = []) =>
  ({ $schema: 'http://json-schema.org/draft-07/schema#', type: 'object', properties: props, required });
const str = { type: 'string' };
const schemas: Record<string, ReturnType<typeof obj>> = {
  create_order: obj({ merchant_name: str, pay_to: str, cart_mandate: { type: 'object' } }, ['merchant_name', 'pay_to', 'cart_mandate']),
  prepare_payment: obj({ flow_id: str, payer: str, protocol: str }, ['flow_id']),
  finalize_payment: obj({ signature: str, payment_payload: { type: 'object' }, payment_mandate_contents: { type: 'object' }, cart_hash: str }),
  submit_payment: obj({ payment_mandate_json: str }),
  query_payment: obj({ flow_id: str, payment_request_id: str, expected_merchant_name: str }),
};

type Call = { name: string; arguments?: Record<string, unknown> };
async function start(handle: (c: Call) => string | { isError: true; text: string }, o: { omit?: string; status?: number; rawDir?: string } = {}) {
  const calls: Call[] = [];
  const logs: Record<string, unknown>[] = [];
  let hits = 0;
  server = createServer(async (req, res) => {
    hits++;
    if (o.status) return void res.writeHead(o.status).end('nope');
    if (req.url === '/health') return void res.end('{"status":"ok"}');
    const mcp = new McpServer({ name: 't', version: '1' }, { capabilities: { tools: {} } });
    mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: REQUIRED_TOOLS.filter((n) => n !== o.omit).map((name) => ({ name, inputSchema: (schemas[name] ?? obj({})) as { type: 'object' } })),
    }));
    mcp.setRequestHandler(CallToolRequestSchema, async (r) => {
      calls.push(r.params as Call);
      const out = handle(r.params as Call);
      return typeof out === 'string' ? { content: [{ type: 'text', text: out }] } : { isError: true, content: [{ type: 'text', text: out.text }] };
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await mcp.connect(transport);
    await transport.handleRequest(req, res);
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  client = new McpHspClient({ url, merchantName: 'FinVibe', log: (e) => void logs.push(e), timeoutMs: 5000, ...(o.rawDir ? { rawDir: o.rawDir } : {}) });
  return { client, calls, logs, hits: () => hits };
}

describe('McpHspClient', () => {
  it('checks health and lists the tools', async () => {
    const { client } = await start(() => '{}');
    expect(await client.health()).toEqual({ status: 'ok' });
    expect(await client.listTools()).toEqual([...REQUIRED_TOOLS]);
  });
  it('aborts when finalize_payment is missing', async () => {
    const { client } = await start(() => '{}', { omit: 'finalize_payment' });
    await expect(client.listTools()).rejects.toThrow(/finalize_payment/);
  });
  it.each([401, 403])('fails fast on HTTP %i', async (status) => {
    const { client, hits } = await start(() => '{}', { status });
    await expect(client.health()).rejects.toBeInstanceOf(HspBlockedError);
    await expect(client.listTools()).rejects.toBeInstanceOf(HspBlockedError);
    expect(hits()).toBeLessThanOrEqual(3);
  });
  it('sends merchant name, logs raw traffic, returns ids', async () => {
    const { client, calls, logs } = await start(() => JSON.stringify({ data: { flow_id: 'f1', payment_request_id: 'p1' } }));
    const o = await client.createOrder({ merchantName: 'FinVibe', payTo: '0x01', cartMandate: { contents: {} } });
    expect(o).toMatchObject({ flowId: 'f1', paymentRequestId: 'p1', paymentUrl: null, simulated: false });
    expect(calls[0]!.arguments).toMatchObject({ merchant_name: 'FinVibe', cart_mandate: { contents: {} } });
    expect(logs.map((l) => l.kind)).toEqual(['request', 'response']);
    await client.queryPayment({ flowId: 'f1' });
    expect(calls[1]!.arguments).toEqual({ flow_id: 'f1', expected_merchant_name: 'FinVibe' });
  });
  it('saves create_order request and response unchanged when rawDir is set, and nothing for other tools', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hsp-raw-'));
    try {
      const body = JSON.stringify({ data: { flow_id: 'f1', payment_request_id: 'p1', extra: { amount: '1.00' } } });
      const { client } = await start(() => body, { rawDir: dir });
      await client.createOrder({ merchantName: 'FinVibe', payTo: '0x01', cartMandate: { contents: { id: 'c1' } } });
      await client.queryPayment({ flowId: 'f1' });
      const files = readdirSync(dir);
      expect(files).toHaveLength(1);
      expect(files[0]).toMatch(/^create_order\./);
      const saved = JSON.parse(readFileSync(join(dir, files[0]!), 'utf8'));
      expect(saved.args).toMatchObject({ merchant_name: 'FinVibe', cart_mandate: { contents: { id: 'c1' } } });
      expect(saved.response.content[0].text).toBe(body);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('sends nothing when arguments do not match the live schema', async () => {
    const { client, calls } = await start(() => '{}');
    await expect(client.submitPayment({ not: 'a string' })).rejects.toBeInstanceOf(HspSchemaError);
    await expect(client.getOrder('f1')).rejects.toThrow(/no argument flow_id/);
    expect(calls).toEqual([]);
  });
  it('passes prepare outputs through finalize unchanged', async () => {
    const pre = {
      eip712: { a: 1 }, cart_hash: '0xabc', token_total_raw: '1000000', pay_to: '0x1', payer: '0x2', payment_request_id: 'p1',
      payment_payload: { z: 1, a: [{ n: '123456789012345678901234567890' }] }, payment_mandate_contents: { b: null, a: 'é' },
    };
    const { client, calls } = await start((c) => JSON.stringify(c.name === 'prepare_payment' ? pre : { payment_mandate_json: '{"x": 1}' }));
    const prepared = await client.preparePayment({ flowId: 'f1', payer: '0x2', protocol: 'eip3009' });
    const { paymentMandateJson } = await client.finalizePayment({ signature: '0xsig', prepared });
    expect(paymentMandateJson).toBe('{"x": 1}');
    expect(calls[1]!.arguments).toEqual({
      signature: '0xsig', payment_payload: pre.payment_payload, payment_mandate_contents: pre.payment_mandate_contents, cart_hash: '0xabc',
    });
  });
  it('surfaces 30043 from error results and from error codes', async () => {
    const a = await start(() => ({ isError: true, text: 'Gateway error 30043: quote expired' }));
    await expect(a.client.submitPayment('x')).rejects.toMatchObject({ code: '30043' });
    await a.client.close();
    server!.closeAllConnections();
    await new Promise((r) => server!.close(r));
    const b = await start(() => JSON.stringify({ code: 30043, msg: 'expired' }));
    await expect(b.client.submitPayment('x')).rejects.toBeInstanceOf(HspToolError);
    await expect(b.client.submitPayment('x')).rejects.toMatchObject({ code: '30043' });
  });
  it('refuses rounded integers and missing fields', async () => {
    const { client } = await start((c) => (c.name === 'get_chain_config' ? '{"nonce": 123456789012345678901}' : '{}'));
    await expect(client.getChainConfig()).rejects.toThrow(/too large/);
    await expect(client.createOrder({ merchantName: 'FinVibe', payTo: '0x01', cartMandate: {} })).rejects.toThrow(/flow_id/);
  });
});
