import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { __test } from '../functions/api/create-checkout-session.js';

/**
 * tools/launch/check-live-webhook.mjs is run by the owner, on their own
 * machine, with the live Stripe key. It must tell three failures apart, judge
 * by the SAME rule as the checkout guard, exit non-zero on any failure, and
 * never print the key.
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'tools/launch/check-live-webhook.mjs');
const KEY = 'sk_live_NEVER_PRINT_THIS_0123456789';

const ENDPOINT = { id: 'we_1', status: 'enabled', url: 'https://theblueprint.site/api/stripe-webhook',
    api_version: '2026-09-30.endive', enabled_events: ['checkout.session.completed', 'charge.refunded'] };

let server; let port; let answer = { status: 200, body: { data: [ENDPOINT] } };
beforeAll(async () => {
    server = http.createServer((req, res) => {
        res.writeHead(answer.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(answer.body));
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    port = server.address().port;
});
afterAll(() => new Promise(r => server.close(r)));

/* Async on purpose: the stub Stripe server lives in THIS process, and a
   synchronous spawn would block the event loop that has to answer it. */
const run = (env = {}, extra = []) => new Promise((resolve) => {
    execFile('node', [SCRIPT, ...extra], {
        env: { PATH: process.env.PATH, STRIPE_API_BASE: `http://127.0.0.1:${port}`, STRIPE_SECRET_KEY: KEY, ...env },
        encoding: 'utf8', timeout: 20000,
    }, (err, stdout, stderr) => resolve({ status: err ? (typeof err.code === 'number' ? err.code : -1) : 0, stdout, stderr }));
});

describe('the owner-run live webhook check', () => {
    test('a readable key and an enabled endpoint: PASS, exit 0', async () => {
        answer = { status: 200, body: { data: [ENDPOINT] } };
        const r = await run();
        expect(r.status).toBe(0);
        expect(r.stdout).toMatch(/PASS .*can read webhook endpoints/);
        expect(r.stdout).toMatch(/PASS .*ENABLED endpoint/);
        expect(r.stdout).toContain('key mode: live');
    });

    test('A DISABLED endpoint is reported as disabled, not as a permission problem', async () => {
        answer = { status: 200, body: { data: [{ ...ENDPOINT, status: 'disabled' }] } };
        const r = await run();
        expect(r.status).toBe(1);
        expect(r.stdout).toMatch(/PASS .*can read webhook endpoints/);
        expect(r.stdout).toMatch(/FAIL .*exists but is disabled/);
    });

    test('no endpoint for the host is reported as missing', async () => {
        answer = { status: 200, body: { data: [{ ...ENDPOINT, url: 'https://bedroomathlete.theblueprint.site/api/stripe-webhook' }] } };
        const r = await run();
        expect(r.status).toBe(1);
        expect(r.stdout).toMatch(/FAIL .*no endpoint for https:\/\/theblueprint.site/);
    });

    test('A KEY WITHOUT THE PERMISSION says exactly which permission to add', async () => {
        answer = { status: 403, body: { error: { message: 'The provided key does not have the required permissions' } } };
        const r = await run();
        expect(r.status).toBe(1);
        expect(r.stdout).toMatch(/FAIL .*cannot read webhook endpoints/);
        expect(r.stdout).toContain('Webhook Endpoints');
    });

    test('a rejected key is distinguished from a missing permission', async () => {
        answer = { status: 401, body: { error: { message: 'Invalid API Key' } } };
        const r = await run();
        expect(r.status).toBe(1);
        expect(r.stdout).toMatch(/rejected the key \(401\)/);
    });

    test('no key in the shell: exit 2 with instructions, and nothing is sent', async () => {
        const r = await run({ STRIPE_SECRET_KEY: '' });
        expect(r.status).toBe(2);
        expect(r.stdout).toContain('STRIPE_SECRET_KEY is not set');
    });

    test('THE KEY IS NEVER PRINTED, on any path', async () => {
        for (const a of [{ status: 200, body: { data: [ENDPOINT] } }, { status: 403, body: { error: { message: KEY } } },
            { status: 401, body: { error: { message: KEY } } }, { status: 500, body: {} }]) {
            answer = a;
            const r = await run();
            expect(r.stdout + r.stderr).not.toContain(KEY);
            expect(r.stdout + r.stderr).not.toContain('NEVER_PRINT');
        }
    });

    test('it judges by the same rule as the checkout guard', async () => {
        const cases = [
            [[ENDPOINT], 'theblueprint.site', true],
            [[ENDPOINT], 'www.theblueprint.site', true],
            [[{ ...ENDPOINT, status: 'disabled' }], 'theblueprint.site', false],
            [[{ ...ENDPOINT, enabled_events: ['charge.refunded'] }], 'theblueprint.site', false],
            [[{ ...ENDPOINT, enabled_events: ['*'] }], 'theblueprint.site', true],
            [[], 'theblueprint.site', false],
        ];
        for (const [eps, host, want] of cases) {
            answer = { status: 200, body: { data: eps } };
            expect((await run({}, ['--host', host])).status === 0, JSON.stringify([eps.length, host])).toBe(want);
            expect(__test.hasEnabledEndpoint(eps, host)).toBe(want);
        }
    });
});
