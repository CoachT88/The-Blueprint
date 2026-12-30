import { describe, test, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { judge, failed } from '../tools/launch/check-stripe-config.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');
const by = (findings, check) => findings.find(f => f.check === check);

describe('the post-deploy Stripe configuration check', () => {
    test('A CORRECTLY CONFIGURED LIVE WORKER PASSES', () => {
        const f = judge({ webhookGet: 200, webhookPost: 401, sameModeStatus: 404,
            otherModeStatus: 400 }, { mode: 'live' });
        expect(failed(f)).toBe(false);
        expect(f.every(x => x.level === 'ok')).toBe(true);
    });

    test('THE DECEMBER 2026 OUTAGE IS NAMED, VARIABLE BY VARIABLE', () => {
        /* What the live Worker actually answered when the webhook was found
           disabled: 200, 503, 400 (a cs_live_ id), 503 (a cs_test_ id). */
        const f = judge({ webhookGet: 200, webhookPost: 503, sameModeStatus: 400,
            otherModeStatus: 503 }, { mode: 'live' });
        expect(failed(f)).toBe(true);
        expect(by(f, 'webhook configuration').level).toBe('fail');
        expect(by(f, 'webhook configuration').detail)
            .toMatch(/STRIPE_WEBHOOK_SECRET.*SUPABASE_URL.*SUPABASE_SERVICE_ROLE_KEY/);
        expect(by(f, 'livemode').detail).toMatch(/STRIPE_LIVEMODE is not "true"/);
    });

    test('a missing verification variable is a failure that names them', () => {
        const f = judge({ webhookGet: 200, webhookPost: 401, sameModeStatus: 503,
            otherModeStatus: 503 }, { mode: 'live' });
        expect(failed(f)).toBe(true);
        expect(by(f, 'verification configuration').detail)
            .toMatch(/STRIPE_SECRET_KEY.*STRIPE_PRICE_ID.*STRIPE_PRICE_CENTS/);
    });

    test('THE WRONG MODE FAILS BOTH WAYS', () => {
        /* A live-mode Worker answering a cs_test_ id as "not found" means test
           events would be accepted on a live deployment. */
        const f = judge({ webhookGet: 200, webhookPost: 401, sameModeStatus: 404,
            otherModeStatus: 404 }, { mode: 'live' });
        expect(failed(f)).toBe(true);
        expect(by(f, 'mode separation').level).toBe('fail');
    });

    test('a test-mode deployment is judged against test mode', () => {
        const ok = judge({ webhookGet: 200, webhookPost: 401, sameModeStatus: 404,
            otherModeStatus: 400 }, { mode: 'test' });
        expect(failed(ok)).toBe(false);
        const live = judge({ webhookGet: 200, webhookPost: 401, sameModeStatus: 400,
            otherModeStatus: 404 }, { mode: 'test' });
        expect(by(live, 'livemode').detail).toMatch(/STRIPE_LIVEMODE is "true"/);
    });

    test('A REQUEST THAT NEVER COMPLETED IS A FAILURE, NOT A PASS', () => {
        const f = judge({ webhookGet: null, webhookPost: null, sameModeStatus: null,
            otherModeStatus: null });
        expect(failed(f)).toBe(true);
        expect(f.filter(x => x.level === 'fail')).toHaveLength(4);
    });

    test('IT NEVER OPENS A CHECKOUT, SIGNS ANYTHING OR READS A SECRET', () => {
        const src = read('tools/launch/check-stripe-config.mjs')
            .split('\n').filter(l => !l.trim().startsWith('//')).join('\n');
        expect(src).not.toMatch(/create-checkout-session/);
        expect(src).not.toMatch(/Stripe-Signature|process\.env|Authorization/i);
        expect(src).not.toMatch(/api\.stripe\.com/);
    });

    test('and is never served as a website file', () => {
        const ignore = read('.assetsignore').split('\n').map(l => l.trim());
        expect(ignore).toContain('tools');
    });
});
