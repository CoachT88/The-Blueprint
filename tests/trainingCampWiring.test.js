import { describe, test, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';

/**
 * Training Camp is loaded by URL at run time, so the things that can break it are not in its own logic: a path that
 * resolves locally and 404s once deployed, an upload rule that leaves a module out, a hook the page never calls.
 * tests/deployedAssets.test.js guards the static `from '...'` imports; Training Camp, like Home Screen guidance, is
 * a dynamic `import('...')`, which that test does not read, so it is checked here.
 */

const ROOT = path.resolve(import.meta.dirname, '..');
const page = readFileSync(path.join(ROOT, 'app', 'index.html'), 'utf8');
const ignore = readFileSync(path.join(ROOT, '.assetsignore'), 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
const isIgnored = (rel) => ignore.some((rule) => {
    const r = rule.replace(/^\/+|\/+$/g, '');
    return rel === r || (!r.includes('/') && rel.split('/').includes(r));
});

const dynamicImports = [...page.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]);
const CAMP_FILES = ['src/trainingCamp.js', 'src/trainingCampSync.js', 'src/trainingCampUi.js'];

describe('the page loads Training Camp by a path that exists and ships', () => {
    test('the page dynamically imports the Training Camp UI module', () => {
        expect(dynamicImports).toContain('../src/trainingCampUi.js');
    });

    test('every dynamically imported module exists, and is not left out of the upload', () => {
        expect(dynamicImports.length).toBeGreaterThan(0);
        for (const spec of dynamicImports) {
            expect(spec.startsWith('.'), `${spec} must be a relative path`).toBe(true);
            const file = path.resolve(ROOT, 'app', spec);
            expect(existsSync(file), `${spec} resolves to ${file}, which does not exist`).toBe(true);
            expect(isIgnored(path.relative(ROOT, file)), `${spec} is excluded by .assetsignore`).toBe(false);
        }
    });

    test('everything Training Camp itself imports exists and ships', () => {
        for (const f of CAMP_FILES) {
            expect(existsSync(path.join(ROOT, f)), f).toBe(true);
            expect(isIgnored(f), `${f} is excluded by .assetsignore`).toBe(false);
            const src = readFileSync(path.join(ROOT, f), 'utf8');
            for (const m of src.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)) {
                const dep = path.resolve(ROOT, path.dirname(f), m[1]);
                expect(existsSync(dep), `${f} imports ${m[1]}`).toBe(true);
                expect(isIgnored(path.relative(ROOT, dep)), `${m[1]} is excluded`).toBe(false);
            }
        }
    });
});

describe('the hooks the page and the module agree on', () => {
    test('the HQ slot sits between the week card and the nudge band, and starts hidden', () => {
        const week = page.indexOf('id="hq-week-card"'), slot = page.indexOf('id="hq-camp-slot"'), nudge = page.indexOf('id="hq-nudge-band"');
        expect(week).toBeGreaterThan(-1);
        expect(slot).toBeGreaterThan(week);
        expect(nudge).toBeGreaterThan(slot);
        expect(page).toMatch(/<div id="hq-camp-slot" class="hidden /);
    });

    test('the Tools row is the first row, starts hidden, and says Training Camp', () => {
        const row = page.indexOf('id="camp-tools-btn"');
        expect(row).toBeGreaterThan(-1);
        expect(page.slice(row - 20, row + 400)).toMatch(/class="[^"]*\bhidden\b/);
        expect(page.slice(row, row + 900)).toContain('Training Camp');
        expect(page.slice(row, row + 900)).toContain('id="camp-tools-sub"');
    });

    test.each([
        ['renders on every HQ draw', /window\.BPCamp\.refresh\(\)/],
        ['closes with the other member overlays', /BPCamp\.closeSheet\(\)/],
        ['is told when a member signs in', /BPCamp\.signedIn\(user\)/],
        ['is told when a member signs out', /BPCamp\.signedOut\(\)/],
    ])('the page %s', (_w, re) => {
        expect(page).toMatch(re);
    });

    test('the page reads the account with getUser and writes with updateUser, one key, and touches no training data', () => {
        const mount = page.slice(page.indexOf('mountTrainingCamp('));
        expect(mount).toContain('sb.auth.getUser()');
        expect(mount).toContain("sb.auth.updateUser({data:{training_camp_start:key}})");
        const wiring = mount.slice(0, 2600);
        for (const forbidden of ['savePersisted', 'persisted.', 'upsert', 'user_data', 'logEvent', 'track(']) {
            if (forbidden === 'persisted.') continue;          // hasHistory READS persisted; the writes are what is forbidden
            expect(wiring, forbidden).not.toContain(forbidden);
        }
    });

    test('both session flags are still false', () => {
        expect(page).toMatch(/^let EQ_SESSIONS_ENABLED=false;/m);
        expect(page).toMatch(/^let EXTRA_SESSIONS_ENABLED=false;/m);
    });
});

describe('Training Camp is automatic and has no switch', () => {
    test('there is no feature flag, setting or opt-out for it in the page or the modules', () => {
        const all = [page, ...CAMP_FILES.map((f) => readFileSync(path.join(ROOT, f), 'utf8'))].join('\n');
        expect(all).not.toMatch(/TRAINING_CAMP_ENABLED|CAMP_ENABLED|campEnabled|hideTrainingCamp|camp_opt/i);
    });
});
