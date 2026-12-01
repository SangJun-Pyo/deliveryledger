import { describe, expect, it } from 'vitest';
import { SERVER_ENV, buildServerEnv } from '../lib/server-env.ts';

const local = {
  HSP_MODE: 'mcp', BUYER_PRIVATE_KEY: 'b1', SELLER_ALPHA_PRIVATE_KEY: 's1', SELLER_BETA_PRIVATE_KEY: 's2', SELLER_GAMMA_PRIVATE_KEY: 's3',
  OPERATOR_PRIVATE_KEY: 'o1', INGEST_TOKEN: 't1', UPSTREAM_PRIVATE_KEY: 'never-send-me', DEPLOY_HOST: 'u@h', DEPLOY_KEY: '/k', ANTHROPIC_API_KEY: '',
};

describe('buildServerEnv', () => {
  it('never sends the upstream key, deploy settings or unknown names', () => {
    const e = buildServerEnv({ ...local, SOMETHING_NEW: 'x' }, 'mock');
    expect(SERVER_ENV).not.toContain('UPSTREAM_PRIVATE_KEY');
    expect(e.text).not.toMatch(/never-send-me|UPSTREAM_PRIVATE_KEY|DEPLOY_|SOMETHING_NEW/);
    expect(e.withheld).toEqual(['UPSTREAM_PRIVATE_KEY', 'DEPLOY_HOST', 'DEPLOY_KEY', 'SOMETHING_NEW']);
  });
  it('takes the mode from the caller, not from the local file', () => {
    expect(buildServerEnv(local, 'mock').text).toContain('HSP_MODE=mock\n');
    expect(buildServerEnv({ ...local, HSP_MODE: 'mock' }, 'mcp').text).toContain('HSP_MODE=mcp\n');
  });
  it('skips empty values', () => expect(buildServerEnv(local, 'mock').empty).toContain('ANTHROPIC_API_KEY'));
  it.each(['a$b', 'a b', 'a"b', 'a#b', 'a\nX=1'])('refuses %j without leaking it', (bad) => {
    expect(() => buildServerEnv({ ...local, INGEST_TOKEN: bad }, 'mock')).toThrow(/^Unsupported characters in: INGEST_TOKEN$/);
  });
  it('names what is missing', () => expect(() => buildServerEnv({ ...local, INGEST_TOKEN: '' }, 'mock')).toThrow('INGEST_TOKEN'));
});
