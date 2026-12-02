// Puts a narration on video A: one clip per line of video/narration.txt, each starting at its [m:ss].
//   pnpm video:voice -- --dir <folder>          your own recordings 01..12 (.wav/.mp3/.m4a/.flac)
//   pnpm video:voice -- --dir <folder> --tts    first synthesizes 01..12.wav with Piper (video/.piper: venv + voice)
//   [--in video/out/deliveryledger_demo_A.mp4] [--out video/out/deliveryledger_demo_A_voice.mp4]
// A clip longer than its slot (until the next line starts) is sped up, at most 1.15x. If that is still too long,
// nothing is written and the lines are listed. The picture (with its captions) is copied unchanged; no background sound.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { findRoot } from '@dl/shared';

const MAX_TEMPO = 1.15;
const GAP = 0.3; // seconds of silence kept before the next line, and before the end
const VOICE = 'en_US-ljspeech-high'; // LJ Speech: public-domain dataset (model card checked 12/2)

function run(cmd: string, args: string[], input?: string): string {
  const r = spawnSync(cmd, args, { encoding: 'utf8', input, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`${cmd} failed: ${(r.stderr || r.error?.message || '').trim().slice(-800)}`);
  return r.stdout;
}
const duration = (file: string) => Number(run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]).trim());

function main() {
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((a) => a !== '--'),
    options: { dir: { type: 'string' }, tts: { type: 'boolean', default: false }, in: { type: 'string' }, out: { type: 'string' } },
  });
  const root = findRoot();
  if (!values.dir) throw new Error('--dir <folder> is required');
  const dir = resolve(values.dir);
  const input = resolve(values.in ?? join(root, 'video', 'out', 'deliveryledger_demo_A.mp4'));
  const output = resolve(values.out ?? join(root, 'video', 'out', 'deliveryledger_demo_A_voice.mp4'));
  if (input === output) throw new Error('--out must differ from --in (the silent video stays as it is)');
  if (!existsSync(input)) throw new Error(`no video ${input}`);

  const lines = readFileSync(join(root, 'video', 'narration.txt'), 'utf8').split(/\r?\n/).filter((l) => l.trim() && !l.startsWith('#')).map((l) => {
    const m = /^(\d{2}) \[(\d+):(\d{2})\] (.+)$/.exec(l.trim());
    if (!m) throw new Error(`bad narration line: ${l}`);
    return { n: m[1]!, at: Number(m[2]) * 60 + Number(m[3]), text: m[4]! };
  });
  const total = duration(input);

  if (values.tts) {
    const py = join(root, 'video', '.piper', 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
    const model = join(root, 'video', '.piper', 'voices', `${VOICE}.onnx`);
    if (!existsSync(py) || !existsSync(model)) throw new Error('Piper is not set up in video/.piper (venv with piper-tts, voices/en_US-ljspeech-high.onnx)');
    mkdirSync(dir, { recursive: true });
    for (const l of lines) run(py, ['-m', 'piper', '-m', model, '-f', join(dir, `${l.n}.wav`)], l.text);
    console.log(`Piper ${VOICE}: ${lines.length} clips in ${dir}`);
  }

  const files = readdirSync(dir);
  const clips = lines.map((l, i) => {
    const file = files.find((f) => new RegExp(`^${l.n}\\.(wav|mp3|m4a|flac)$`, 'i').test(f));
    if (!file) throw new Error(`no recording ${l.n}.wav (or .mp3/.m4a/.flac) in ${dir}`);
    const len = duration(join(dir, file));
    const slot = (lines[i + 1]?.at ?? total) - l.at - GAP;
    const tempo = len > slot ? len / slot : 1;
    return { ...l, file: join(dir, file), len, slot, tempo };
  });
  for (const c of clips) console.log(`${c.n} at ${c.at}s: ${c.len.toFixed(2)} s in a ${c.slot.toFixed(2)} s slot${c.tempo > 1 ? `, ${c.tempo.toFixed(3)}x` : ''}`);
  const over = clips.filter((c) => c.tempo > MAX_TEMPO);
  if (over.length) {
    throw new Error(`still too long at ${MAX_TEMPO}x, nothing written:\n${over.map((c) => `  ${c.n} [${c.at}s] needs ${c.tempo.toFixed(3)}x (${c.len.toFixed(2)} s for ${c.slot.toFixed(2)} s): shorten the line or move the next start`).join('\n')}`);
  }

  // Every clip: mono 48 kHz, sped up if needed, delayed to its start; then mixed and brought to a common loudness.
  const filters = clips.map((c, i) => `[${i + 1}:a]aformat=sample_rates=48000:channel_layouts=mono${c.tempo > 1 ? `,atempo=${c.tempo.toFixed(4)}` : ''},adelay=${Math.round(c.at * 1000)}:all=1[a${i}]`);
  const mix = `${clips.map((_c, i) => `[a${i}]`).join('')}amix=inputs=${clips.length}:normalize=0:duration=longest,apad,atrim=0:${total.toFixed(3)},loudnorm=I=-16:TP=-1.5:LRA=11,aformat=sample_rates=48000:channel_layouts=stereo[voice]`;
  run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', input, ...clips.flatMap((c) => ['-i', c.file]),
    '-filter_complex', [...filters, mix].join(';'), '-map', '0:v', '-map', '[voice]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k', '-shortest', '-movflags', '+faststart', output]);
  console.log(`${output}: ${duration(output).toFixed(1)} s (video ${total.toFixed(1)} s)`);
}

try {
  main();
} catch (e) {
  console.error(`video:voice stopped: ${e instanceof Error ? e.message : e}`);
  process.exitCode = 1;
}
