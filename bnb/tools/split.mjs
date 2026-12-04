#!/usr/bin/env node
/*
 * Extracts the PAID half of "Built, Not Bought" from the original single-file
 * book, so it can be uploaded to Workers KV instead of committed.
 *
 *   node tools/split.mjs path/to/original-index.html
 *
 * writes   paid/chapters.html   Principles 2-11, the close, the playbook
 *          paid/tools.js        the reader tools for those chapters
 *
 * WHY THIS EXISTS. This repository is public. Anything committed here is
 * readable on GitHub whether or not the Worker gates it, so the paid text must
 * never be committed. bnb/paid/ is gitignored; this script regenerates it from
 * the original file on whichever machine pushes the content.
 *
 * The cut points are line ranges in ONE known file. The script refuses any
 * other input (sha256 check) rather than guess, and checks every anchor line
 * before it cuts. If the book is edited, update the hash and ranges together.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';

export const SOURCE_SHA256 = '68f6270382bcb642fab21c8d1a23e3c740ff9e0fc9e83e03e244e07717e01628';

/* 1-based, inclusive line ranges in the original. */
export const HTML_RANGE = [273, 1500];          // Principle 2 cover .. last section before </main>
export const JS_RANGES = [
  [1545, 1554],   // MOVES, ANCHORS
  [1564, 1565],   // today, resets
  [1591, 1611],   // figBook, clock, unit
  [1617, 1646],   // routine, reps, the Reset
  [1719, 1939],   // principles 4-11 tools, playbook
];

const ANCHORS = [
  [273,  '<!-- ============ PRINCIPLE 2 ============ -->'],
  [1500, ''],
  [1501, '</main>'],
  [1545, 'const MOVES=['],
  [1554, 'const ANCHORS='],
  [1564, 'const today='],
  [1565, 'let resets='],
  [1591, 'function figBook(){'],
  [1611, '}'],
  [1617, 'let routine='],
  [1646, "$('resetGo').addEventListener('click',runReset);"],
  [1719, 'function hub(){'],
  [1936, "$('pbCopy').addEventListener('click'"],
];

/* The one line of paid code that reads the shell's mutable `screens`. */
const SCREENS_USE = "go(screens.indexOf($('finder')))";

/* What the shell hands the paid code, and what the paid code hands back. */
const HEADER = `/* Built, Not Bought: paid reader tools. Served only with a valid access cookie.
   Runs as a function body; \`ctx\` is supplied by the shell. */
const {$,store,AREAS,weakest,go}=ctx;
`;

const INIT = `figBook();clock();unit();loopFig();renderSpec();renderFF();renderTapeForm();renderFilm();renderBoard();renderCS();renderPlaybook();hub();unit5();renderQs();renderReport();renderMeter();renderChecks();
initRoutine();renderReps();
return {
  /* the audit changed: refresh the routine's default move unless the reader saved their own */
  onAudit(){if(!routineSaved){routine=null;initRoutine()}},
  /* a screen came into view */
  onScreen(cur){
    if(timer&&cur.getAttribute('aria-label')!=='The Reset')stopReset();
    if(cur.id==='playbook')renderPlaybook();
  },
  /* scrolling stopped on a screen */
  onSettle(cur){if(cur&&cur.id==='playbook')renderPlaybook()}
};
`;

export function split(source) {
  const sha = createHash('sha256').update(source).digest('hex');
  if (sha !== SOURCE_SHA256) {
    throw new Error(`Input is not the book this script was written for.\n  expected ${SOURCE_SHA256}\n  got      ${sha}\nUpdate SOURCE_SHA256, HTML_RANGE, JS_RANGES and ANCHORS together.`);
  }
  const L = source.split('\n');
  for (const [n, want] of ANCHORS) {
    const got = (L[n - 1] ?? '').trimEnd();
    if (want === '' ? got !== '' : !got.startsWith(want)) {
      throw new Error(`Anchor mismatch at line ${n}: expected ${JSON.stringify(want)}, found ${JSON.stringify(got.slice(0, 70))}`);
    }
  }
  const slice = ([a, b]) => L.slice(a - 1, b).join('\n');
  const html = slice(HTML_RANGE).trim() + '\n';

  let js = JS_RANGES.map(slice).join('\n');
  if (js.split(SCREENS_USE).length !== 2) throw new Error('Expected exactly one use of `screens` in the paid code');
  js = js.replace(SCREENS_USE, "go(ctx.screens().indexOf($('finder')))");
  js = HEADER + js + '\n' + INIT;
  new Function('ctx', js);   // syntax check; throws on a bad cut

  return { html, js };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const input = process.argv[2];
  if (!input) { console.error('usage: node tools/split.mjs <original-index.html>'); process.exit(2); }
  const { html, js } = split(readFileSync(input, 'utf8'));
  const out = path.resolve(import.meta.dirname, '..', 'paid');
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, 'chapters.html'), html);
  writeFileSync(path.join(out, 'tools.js'), js);
  console.log(`wrote ${out}/chapters.html (${html.length} bytes) and tools.js (${js.length} bytes)`);
}
