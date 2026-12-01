import { expect, it } from 'vitest';
import { srt } from '../lib/srt.ts';

it('formats cues', () => expect(srt([{ from: 0, to: 8.5, text: 'a' }, { from: 62.25, to: 3661, text: 'b' }])).toBe('1\n00:00:00,000 --> 00:00:08,500\na\n\n2\n00:01:02,250 --> 01:01:01,000\nb\n'));
