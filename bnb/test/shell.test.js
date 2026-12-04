import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { split } from '../tools/split.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
const BNB = path.resolve(import.meta.dirname, '..');
const shell = readFileSync(path.join(BNB, 'public/index.html'), 'utf8');
const have = (f) => existsSync(path.join(BNB, 'paid', f));

describe('the public page carries nothing that is sold', () => {
  it('has Principle 1 and the paywall, and no paid section markup', () => {
    expect(shell).toContain('data-ch="1"');
    expect(shell).toContain('data-ch="pay"');
    expect(shell).not.toMatch(/data-ch="(2|3|4|5|6|7|8|9|10|11|end|p1|p2)"/);
    expect(shell).not.toMatch(/class="[^"]*\bpaid\b/);
    for (const id of ['playbook', 'doctorList', 'tapeForm', 'finder', 'routine', 'rcard', 'pbCopy']) {
      expect(shell, id).not.toMatch(new RegExp(`id="${id}"`));
    }
  });
  it('no longer has the fake unlock or any client-side flag that grants access', () => {
    expect(shell).not.toMatch(/bnb-unlocked/);
    expect(shell).not.toMatch(/Prototype/i);
    expect(shell).not.toMatch(/lockAgain/);
    expect(shell).toContain("post('/api/checkout')");
    expect(shell).toContain('/api/book/content');
    expect(shell).toContain('id="restoreForm"');
  });
  it('its script is valid', () => {
    expect(() => new Function(shell.match(/<script>([\s\S]*)<\/script>/)[1])).not.toThrow();
  });

  // Only meaningful where the paid files exist locally (they are never committed).
  it.skipIf(!have('chapters.html'))('shares no paid sentence with the paid chapters', () => {
    const text = readFileSync(path.join(BNB, 'paid/chapters.html'), 'utf8');
    const sentences = [...text.matchAll(/<p[^>]*>([^<]{60,})<\/p>/g)].map((m) => m[1].trim());
    expect(sentences.length).toBeGreaterThan(50);
    // The standard disclaimer closes every chapter's sources screen, free one included.
    const BOILERPLATE = new Set(["This book is for education. It isn't medical advice and doesn't replace a visit with your doctor."]);
    const leaked = sentences.filter((s) => !BOILERPLATE.has(s) && shell.includes(s));
    expect(leaked).toEqual([]);
  });
  it.skipIf(!have('tools.js'))('the paid tools code is not in the page either', () => {
    const js = readFileSync(path.join(BNB, 'paid/tools.js'), 'utf8');
    for (const marker of ['function renderPlaybook', 'const PB=[', 'function renderQs', 'const FFQ=', 'bnb-tape']) {
      expect(js).toContain(marker);
      expect(shell).not.toContain(marker);
    }
  });
});

describe('this folder cannot reach the live theblueprint.site Worker', () => {
  it('the root .assetsignore excludes bnb/, so none of it is served from the live site', () => {
    const rules = readFileSync(path.join(ROOT, '.assetsignore'), 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    expect(rules).toContain('bnb');
  });
  it('the paid chapters are gitignored, because this repository is public', () => {
    const rules = readFileSync(path.join(ROOT, '.gitignore'), 'utf8').split('\n').map((l) => l.trim());
    expect(rules).toContain('bnb/paid/');
  });
  it('wrangler config: separate Worker names, MODE pinned per environment, no shared bindings', () => {
    const cfg = JSON.parse(readFileSync(path.join(BNB, 'wrangler.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, ''));
    expect(cfg.name).toBe('bnb');
    expect(cfg.name).not.toBe('the-blueprint');
    expect(cfg.vars.MODE).toBe('live');
    expect(cfg.env.test.name).toBe('bnb-test');
    expect(cfg.env.test.vars.MODE).toBe('test');
    expect(cfg.env.test.kv_namespaces[0].id).not.toBe(cfg.kv_namespaces[0].id);
    for (const secret of ['STRIPE_SECRET_KEY', 'SIGNING_SECRET', 'RESEND_API_KEY']) {
      expect(JSON.stringify(cfg)).not.toContain(secret);
    }
  });
});

describe('tools/split.mjs', () => {
  it('refuses any file other than the book it was written for', () => {
    expect(() => split('<html>not the book</html>')).toThrow(/not the book/);
  });
  it.skipIf(!process.env.BNB_ORIGINAL)('splits the real book into valid paid files (BNB_ORIGINAL=path)', () => {
    const { html, js } = split(readFileSync(process.env.BNB_ORIGINAL, 'utf8'));
    expect(html).toContain('data-ch="2"');
    expect(html).toContain('id="playbook"');
    expect(js).toContain('function renderPlaybook');
    expect(js).toContain('return {');
  });
});
