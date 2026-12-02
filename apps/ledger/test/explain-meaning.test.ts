import { describe, expect, it } from 'vitest';
import { VERDICT_MEANING } from '../src/explain.ts';
import { GLOSSARY } from '../../dashboard/lib/format.ts';

describe('AI explanation', () => {
  it('gets the same "proven / not proven" words as the site shows', () => {
    expect(VERDICT_MEANING).toEqual(GLOSSARY);
  });
});
