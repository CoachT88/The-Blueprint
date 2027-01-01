import { describe, test, expect } from 'vitest';
import { createCampSync, decideStart, readDeviceRecord, CAMP_DEVICE_PREFIX, RECHECK_MS } from '../src/trainingCampSync.js';
import { CAMP_START_KEY } from '../src/trainingCamp.js';

/**
 * Where the start date comes from. The server is a fake that keeps the same
 * metadata merge rule as Supabase auth (updateUser merges top-level keys), and
 * can hold every call until the test releases it, so two devices can be made to
 * open Training Camp for the first time at exactly the same moment, in either
 * order, and a dead network is a real failure rather than a shrug.
 */

const settle = () => new Promise((r) => setTimeout(r, 0));

function makeServer(meta = {}) {
    const srv = {
        meta: { ...meta },
        held: [],            // calls waiting for the test to release them
        hold: false,
        log: [],             // every write, verbatim
        reads: 0,
        down: false,         // true: every call fails like a dead network
    };
    srv.user = () => ({ id: 'U1', user_metadata: JSON.parse(JSON.stringify(srv.meta)) });
    /** Wrap an operation so it either runs now or waits to be released. */
    srv.call = (label, fn) => new Promise((resolve, reject) => {
        const run = () => { if (srv.down) return resolve({ ok: false, user: null }); try { resolve(fn()); } catch (e) { reject(e); } };
        if (srv.hold) srv.held.push({ label, run }); else run();
    });
    srv.release = async (label) => {
        const i = srv.held.findIndex((h) => h.label === label);
        if (i < 0) throw new Error('nothing held for ' + label + ': ' + srv.held.map((h) => h.label).join());
        const [h] = srv.held.splice(i, 1);
        h.run();
        await settle();
    };
    return srv;
}

function makeDevice(srv, { name = 'A', today = '2027-01-05', sessionMeta = null, storage = null, neverTimeOut = false } = {}) {
    const store = storage || (() => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), raw: m }; })();
    const dev = {
        name, today, store, states: [],
        sessionUser: sessionMeta ? { id: 'U1', user_metadata: sessionMeta } : { id: 'U1', user_metadata: {} },
        clockMs: Date.parse(today + 'T12:00:00Z'),
    };
    const fakeNow = () => { const d = new Date(today + 'T12:00:00'); return Object.assign(d, { getTime: () => dev.clockMs }); };
    dev.sync = createCampSync({
        uid: 'U1',
        now: () => new Date(dev.today + 'T12:00:00'),      // local noon of that calendar date
        getSessionUser: () => dev.sessionUser,
        fetchUser: () => srv.call(name + ':read', () => { srv.reads++; return { ok: true, user: srv.user() }; }),
        writeStart: (key) => srv.call(name + ':write', () => {
            // updateUser({ data: { training_camp_start: key } }): the payload is exactly one key and the server merges it.
            const payload = { [CAMP_START_KEY]: key };
            srv.log.push({ device: name, payload });
            srv.meta = { ...srv.meta, ...payload };
            return { ok: true, user: srv.user() };
        }),
        storage: store,
        onState: (s) => dev.states.push(s),
        deadlineMs: 50,
        timers: neverTimeOut ? { setTimeout: () => 0, clearTimeout: () => {} } : { setTimeout: (f, ms) => setTimeout(f, 5), clearTimeout },   // the deadline fires quickly in tests
    });
    void fakeNow;
    return dev;
}
const last = (dev) => dev.states[dev.states.length - 1];

describe('deciding a start date', () => {
    test('with no date anywhere and a server that answered, today is Day 1 and the server is told', () => {
        expect(decideStart({ serverKnown: true, server: null, known: null, today: '2027-01-05' }))
            .toEqual({ start: '2027-01-05', created: true, writeServer: true });
    });

    test('with no date anywhere and no answer, today is Day 1 on this device and NOTHING is sent blind', () => {
        expect(decideStart({ serverKnown: false, server: null, known: null, today: '2027-01-05' }))
            .toEqual({ start: '2027-01-05', created: true, writeServer: false });
    });

    test('an existing server date is used and never overwritten by today', () => {
        expect(decideStart({ serverKnown: true, server: '2027-01-02', known: null, today: '2027-01-05' }))
            .toEqual({ start: '2027-01-02', created: false, writeServer: false });
    });

    test('the earliest of the server and the device wins, and the server is corrected only if it was later', () => {
        expect(decideStart({ serverKnown: true, server: '2027-01-04', known: '2027-01-03', today: '2027-01-09' }))
            .toEqual({ start: '2027-01-03', created: false, writeServer: true });
        expect(decideStart({ serverKnown: true, server: '2027-01-03', known: '2027-01-04', today: '2027-01-09' }))
            .toEqual({ start: '2027-01-03', created: false, writeServer: false });
    });

    test('a date known here but missing from the server is sent, but only once the server has been seen', () => {
        expect(decideStart({ serverKnown: true, server: null, known: '2027-01-03', today: '2027-01-09' }).writeServer).toBe(true);
        expect(decideStart({ serverKnown: false, server: null, known: '2027-01-03', today: '2027-01-09' }).writeServer).toBe(false);
    });
});

describe('the device record', () => {
    test('garbage reads as an empty record', () => {
        for (const raw of [null, undefined, '', 'nope', '[]', '"x"', '{', 42]) {
            expect(readDeviceRecord(raw), String(raw)).toEqual({ start: null, pending: false, welcomed: false });
        }
    });
    test('a saved record reads back', () => {
        expect(readDeviceRecord(JSON.stringify({ v: 1, start: '2027-01-05', pending: true, welcomed: true })))
            .toEqual({ start: '2027-01-05', pending: true, welcomed: true });
    });
});

describe('first access on one device', () => {
    test('a member with no date gets Day 1 = today, written as exactly one metadata key, and the welcome is marked as pending', async () => {
        const srv = makeServer({ preferred_name: 'Marcus' });
        const a = makeDevice(srv);
        await a.sync.reconcile('open');
        expect(last(a)).toMatchObject({ status: 'ready', start: '2027-01-05', created: true, pending: false });
        expect(srv.log).toEqual([{ device: 'A', payload: { training_camp_start: '2027-01-05' } }]);
        expect(a.sync.welcomePending()).toBe(true);
    });

    test('ALL OTHER METADATA SURVIVES: only one key is ever sent, and what was there is still there', async () => {
        const srv = makeServer({ preferred_name: 'Marcus', theme: 'dark', other: { nested: [1, 2, 3] } });
        const a = makeDevice(srv, { sessionMeta: { preferred_name: 'Marcus', theme: 'dark', other: { nested: [1, 2, 3] } } });
        await a.sync.reconcile('open');
        for (const w of srv.log) expect(Object.keys(w.payload)).toEqual(['training_camp_start']);
        expect(srv.meta).toEqual({ preferred_name: 'Marcus', theme: 'dark', other: { nested: [1, 2, 3] }, training_camp_start: '2027-01-05' });
    });

    test('once it exists it is never rewritten: later opens on later days change nothing on the server', async () => {
        const srv = makeServer();
        const a = makeDevice(srv);
        await a.sync.reconcile('open');
        const writes = srv.log.length;
        for (const day of ['2027-01-06', '2027-02-14', '2027-04-30', '2027-05-01', '2028-01-01']) {
            a.today = day;
            await a.sync.reconcile('open');
            expect(last(a).start).toBe('2027-01-05');
        }
        expect(srv.log.length).toBe(writes);
    });

    test('it is created once: the welcome marker is stored on the device, and a second open is not a creation', async () => {
        const srv = makeServer();
        const a = makeDevice(srv);
        await a.sync.reconcile('open');
        expect(last(a).created).toBe(true);
        a.sync.noteWelcomed();
        expect(a.sync.welcomePending()).toBe(false);
        const a2 = makeDevice(srv, { storage: a.store });     // the app is reopened on the same device
        await a2.sync.reconcile('open');
        expect(last(a2)).toMatchObject({ start: '2027-01-05', created: false });
        expect(a2.sync.welcomePending()).toBe(false);
        expect(srv.log.length).toBe(1);
    });

    test('the device cache is per member', async () => {
        const srv = makeServer();
        const a = makeDevice(srv);
        await a.sync.reconcile('open');
        expect([...a.store.raw.keys()]).toEqual([CAMP_DEVICE_PREFIX + 'U1']);
    });
});

describe('returning members see the same day on every device', () => {
    test('a second device with a FRESH session reads the date from the session and paints it at once', async () => {
        const srv = makeServer({ training_camp_start: '2027-01-05' });
        const b = makeDevice(srv, { today: '2027-01-20', sessionMeta: { training_camp_start: '2027-01-05' } });
        const p = b.sync.reconcile('open');
        // Painted from the session before the server has even answered.
        expect(b.states[0]).toMatchObject({ status: 'ready', start: '2027-01-05' });
        await p;
        expect(last(b)).toMatchObject({ start: '2027-01-05', created: false });
        expect(srv.log).toEqual([]);
    });

    test('a second device with a STALE session (signed in before the date existed) asks the server and does NOT create a new date', async () => {
        const srv = makeServer({ training_camp_start: '2027-01-05' });
        const b = makeDevice(srv, { today: '2027-01-20', sessionMeta: {} });        // the session predates the date
        await b.sync.reconcile('open');
        expect(last(b)).toMatchObject({ status: 'ready', start: '2027-01-05', created: false });
        expect(srv.log).toEqual([]);                                               // nothing written, so nothing reset
        expect(srv.meta.training_camp_start).toBe('2027-01-05');
        expect(b.sync.welcomePending()).toBe(true);                                // never shown the welcome here...
        expect(last(b).created).toBe(false);                                       // ...because nothing was created here
    });

    test('a stale-session device shows NOTHING for the date until the server has answered', async () => {
        const srv = makeServer({ training_camp_start: '2027-01-05' });
        srv.hold = true;
        const b = makeDevice(srv, { today: '2027-01-20', sessionMeta: {}, neverTimeOut: true });
        const p = b.sync.reconcile('open');
        await settle();
        expect(b.states).toEqual([]);                                              // no Day 1 flashed while we waited
        await srv.release('A:read');
        await p;
        expect(last(b)).toMatchObject({ start: '2027-01-05', created: false });
    });

    test('two devices on different days agree on the same start, and each computes its own Day N from it', async () => {
        const srv = makeServer();
        const a = makeDevice(srv, { name: 'A', today: '2027-01-05' });
        await a.sync.reconcile('open');
        const b = makeDevice(srv, { name: 'B', today: '2027-01-05', sessionMeta: {} });
        await b.sync.reconcile('open');
        expect(last(a).start).toBe(last(b).start);
        expect(srv.log.length).toBe(1);
    });
});

describe('SIMULTANEOUS first access from two devices', () => {
    test('both read "none" before either writes, same day: both end on one date and the server has one value', async () => {
        const srv = makeServer({ preferred_name: 'Marcus' });
        srv.hold = true;
        const a = makeDevice(srv, { name: 'A', today: '2027-01-05', neverTimeOut: true });
        const b = makeDevice(srv, { name: 'B', today: '2027-01-05', neverTimeOut: true });
        const pa = a.sync.reconcile('open'), pb = b.sync.reconcile('open');
        await settle();
        await srv.release('A:read'); await srv.release('B:read');       // both see "none"
        await srv.release('A:write'); await srv.release('B:write');     // both write
        await srv.release('A:read'); await srv.release('B:read');       // both verify
        await Promise.all([pa, pb]);
        expect(last(a).start).toBe('2027-01-05');
        expect(last(b).start).toBe('2027-01-05');
        expect(srv.meta.training_camp_start).toBe('2027-01-05');
        expect(srv.meta.preferred_name).toBe('Marcus');
    });

    test('different calendar days (a timezone apart), A writes first: the later date overwrites, A puts its earlier one back, and B converges on the next open', async () => {
        const srv = makeServer();
        srv.hold = true;
        const a = makeDevice(srv, { name: 'A', today: '2027-01-05', neverTimeOut: true });
        const b = makeDevice(srv, { name: 'B', today: '2027-01-06', neverTimeOut: true });
        const pa = a.sync.reconcile('open'), pb = b.sync.reconcile('open');
        await settle();
        await srv.release('A:read'); await srv.release('B:read');
        await srv.release('A:write');                                   // server: 5 Jan
        await srv.release('B:write');                                   // server: 6 Jan (overwrote)
        await srv.release('A:read');                                    // A verifies: sees 6 Jan, later than its own, so rewrites
        await srv.release('B:read');                                    // B verifies: sees 6 Jan, its own
        await srv.release('A:write');                                   // A puts 5 Jan back
        await srv.release('A:read');
        await Promise.all([pa, pb]);
        expect(srv.meta.training_camp_start).toBe('2027-01-05');        // the earlier date is the one that stands
        expect(last(a).start).toBe('2027-01-05');
        // B still holds 6 Jan on its device until it next reconciles, and then it converges.
        srv.hold = false;
        await b.sync.reconcile('open');
        expect(last(b).start).toBe('2027-01-05');
        expect(readDeviceRecord(b.store.getItem(CAMP_DEVICE_PREFIX + 'U1')).start).toBe('2027-01-05');
    });

    test('different calendar days, B writes first: A\'s earlier date replaces it at once and B adopts it when it looks', async () => {
        const srv = makeServer();
        srv.hold = true;
        const a = makeDevice(srv, { name: 'A', today: '2027-01-05', neverTimeOut: true });
        const b = makeDevice(srv, { name: 'B', today: '2027-01-06', neverTimeOut: true });
        const pa = a.sync.reconcile('open'), pb = b.sync.reconcile('open');
        await settle();
        await srv.release('A:read'); await srv.release('B:read');
        await srv.release('B:write');                                   // server: 6 Jan
        await srv.release('A:write');                                   // server: 5 Jan
        await srv.release('B:read');                                    // B verifies: sees 5 Jan, earlier, adopts it
        await srv.release('A:read');
        await Promise.all([pa, pb]);
        expect(srv.meta.training_camp_start).toBe('2027-01-05');
        expect(last(a).start).toBe('2027-01-05');
        expect(last(b).start).toBe('2027-01-05');
        expect(srv.log.filter((w) => w.device === 'B').length).toBe(1); // B never wrote again
    });

    test('EVERY interleaving of two first accesses ends on the earliest date, on the server and on both devices', async () => {
        /* Depth first over every order in which the held server calls can be released, so no
           schedule the network could produce is assumed away. Two devices, a calendar day apart. */
        const results = [];
        async function runPath(path, todays) {
            const srv = makeServer({ preferred_name: 'Marcus' });
            srv.hold = true;
            const a = makeDevice(srv, { name: 'A', today: todays[0], neverTimeOut: true });
            const b = makeDevice(srv, { name: 'B', today: todays[1], neverTimeOut: true });
            const pa = a.sync.reconcile('open'), pb = b.sync.reconcile('open');
            await settle();
            const branching = [], trace = [];
            let step = 0;
            while (srv.held.length) {
                branching.push(srv.held.length);
                const idx = step < path.length ? path[step] : 0;
                const [h] = srv.held.splice(idx, 1);
                trace.push(h.label);
                h.run();
                await settle();
                step++;
                if (step > 40) throw new Error('did not terminate: ' + trace.join());
            }
            await Promise.all([pa, pb]);
            srv.hold = false;
            // The next opens, in either order, apply the same rule.
            await a.sync.reconcile('open'); await b.sync.reconcile('open'); await a.sync.reconcile('open');
            const where = `${todays.join('/')} via ${trace.join(' ')}`;
            // One date, everywhere, and it is a date one of the devices really began on.
            const final = srv.meta.training_camp_start;
            expect(todays, where).toContain(final);
            expect(last(a).start, where).toBe(final);
            expect(last(b).start, where).toBe(final);
            expect(readDeviceRecord(a.store.getItem(CAMP_DEVICE_PREFIX + 'U1')).start, where).toBe(final);
            expect(readDeviceRecord(b.store.getItem(CAMP_DEVICE_PREFIX + 'U1')).start, where).toBe(final);
            // When both devices really did create one (both wrote), the earlier of the two is the one that stands.
            const writers = new Set(srv.log.map((w) => w.device));
            if (writers.size === 2) expect(final, where).toBe(todays[0] < todays[1] ? todays[0] : todays[1]);
            expect(srv.meta.preferred_name, where).toBe('Marcus');
            for (const w of srv.log) expect(Object.keys(w.payload), where).toEqual(['training_camp_start']);
            results.push(where);
            return branching;
        }
        async function explore(path, todays) {
            const branching = await runPath(path, todays);
            for (let i = path.length; i < branching.length; i++) {
                for (let c = 1; c < branching[i]; c++) {
                    const next = [...path, ...Array(i - path.length).fill(0), c];
                    await explore(next, todays);
                }
            }
        }
        await explore([], ['2027-01-05', '2027-01-06']);
        await explore([], ['2027-01-06', '2027-01-05']);
        await explore([], ['2027-01-05', '2027-01-05']);
        expect(results.length).toBeGreaterThan(20);
    });
});

describe('launch day, west of UTC', () => {
    test('a member whose today is 31 December starts on it, and it reads back as valid on every reopen (one write, ever)', async () => {
        const srv = makeServer();
        const a = makeDevice(srv, { today: '2026-12-31' });
        await a.sync.reconcile('open');
        expect(last(a)).toMatchObject({ start: '2026-12-31', created: true, pending: false });
        await a.sync.reconcile('open');
        const b = makeDevice(srv, { today: '2027-01-01', storage: a.store });
        await b.sync.reconcile('open');
        expect(last(b).start).toBe('2026-12-31');
        expect(srv.log.length).toBe(1);
    });
});

describe('offline and unreachable servers never reset a date', () => {
    test('a member with a known date who opens offline keeps it, and nothing is written', async () => {
        const srv = makeServer({ training_camp_start: '2027-01-05' });
        const a = makeDevice(srv, { today: '2027-01-12', sessionMeta: { training_camp_start: '2027-01-05' } });
        srv.down = true;
        await a.sync.reconcile('open');
        expect(last(a)).toMatchObject({ status: 'ready', start: '2027-01-05', created: false });
        expect(srv.log).toEqual([]);
    });

    test('a device cache is enough to paint offline, even with a stale session', async () => {
        const srv = makeServer({ training_camp_start: '2027-01-05' });
        const a = makeDevice(srv, { today: '2027-01-05', sessionMeta: {} });
        await a.sync.reconcile('open');                                  // online first: cache is filled
        const a2 = makeDevice(srv, { today: '2027-01-14', sessionMeta: {}, storage: a.store });
        srv.down = true;
        await a2.sync.reconcile('open');
        expect(last(a2)).toMatchObject({ start: '2027-01-05' });
        expect(srv.log).toEqual([]);
    });

    test('a NEW device that opens offline with nothing known starts Day 1 today, marked pending, and writes nothing', async () => {
        const srv = makeServer();
        srv.down = true;
        const a = makeDevice(srv, { today: '2027-01-05' });
        await a.sync.reconcile('open');
        expect(last(a)).toMatchObject({ status: 'ready', start: '2027-01-05', created: true, pending: true });
        expect(srv.log).toEqual([]);
        expect(readDeviceRecord(a.store.getItem(CAMP_DEVICE_PREFIX + 'U1'))).toMatchObject({ start: '2027-01-05', pending: true });
    });

    test('that pending date is sent when the connection returns, if it is still the earliest', async () => {
        const srv = makeServer({ preferred_name: 'Marcus' });
        srv.down = true;
        const a = makeDevice(srv, { today: '2027-01-05' });
        await a.sync.reconcile('open');
        srv.down = false;
        a.today = '2027-01-06';
        await a.sync.reconcile('online');
        expect(srv.meta).toEqual({ preferred_name: 'Marcus', training_camp_start: '2027-01-05' });
        expect(last(a)).toMatchObject({ start: '2027-01-05', pending: false });
    });

    test('offline-first on a device, but the member already has an EARLIER date from another device: the earlier date replaces it, nothing is overwritten', async () => {
        const srv = makeServer({ training_camp_start: '2027-01-02' });
        srv.down = true;
        const a = makeDevice(srv, { today: '2027-01-05', sessionMeta: {} });
        await a.sync.reconcile('open');
        expect(last(a).start).toBe('2027-01-05');                        // provisional
        srv.down = false;
        await a.sync.reconcile('online');
        expect(last(a)).toMatchObject({ start: '2027-01-02', pending: false });
        expect(srv.meta.training_camp_start).toBe('2027-01-02');
        expect(srv.log).toEqual([]);                                     // the server's date was never touched
    });

    test('offline-first on a device whose local date is EARLIER than the server\'s: it corrects the server once reachable', async () => {
        const srv = makeServer({ training_camp_start: '2027-01-08' });
        srv.down = true;
        const a = makeDevice(srv, { today: '2027-01-05', sessionMeta: {} });
        await a.sync.reconcile('open');
        srv.down = false;
        await a.sync.reconcile('online');
        expect(srv.meta.training_camp_start).toBe('2027-01-05');
        expect(last(a).start).toBe('2027-01-05');
    });

    test('a server that never answers is waited for only as long as the deadline, then the card is painted from what is known', async () => {
        const srv = makeServer();
        srv.hold = true;                                                 // nothing is ever released
        const a = makeDevice(srv, { today: '2027-01-05' });
        await a.sync.reconcile('open');                                  // resolves when the 50ms deadline fires
        expect(last(a)).toMatchObject({ status: 'ready', start: '2027-01-05', created: true, pending: true });
        expect(srv.log).toEqual([]);
    });

    test('a read that throws is treated as unreachable, not as "no date"', async () => {
        const srv = makeServer({ training_camp_start: '2027-01-05' });
        const dev = makeDevice(srv, { today: '2027-01-09', sessionMeta: { training_camp_start: '2027-01-05' } });
        const sync = createCampSync({
            uid: 'U1', now: () => new Date('2027-01-09T12:00:00'), getSessionUser: () => dev.sessionUser,
            fetchUser: () => Promise.reject(new Error('network')), writeStart: () => { throw new Error('must not write'); },
            storage: dev.store, onState: (s) => dev.states.push(s), deadlineMs: 50,
            timers: { setTimeout: (f) => setTimeout(f, 5), clearTimeout },
        });
        await sync.reconcile('open');
        expect(last(dev)).toMatchObject({ start: '2027-01-05' });
    });

    test('a failed write leaves the date pending rather than lost, and a later reconcile sends it', async () => {
        const srv = makeServer();
        const failing = { n: 0 };
        const dev = makeDevice(srv, { today: '2027-01-05' });
        const sync = createCampSync({
            uid: 'U1', now: () => new Date('2027-01-05T12:00:00'), getSessionUser: () => dev.sessionUser,
            fetchUser: () => srv.call('read', () => ({ ok: true, user: srv.user() })),
            writeStart: (k) => { failing.n++; if (failing.n === 1) return Promise.resolve({ ok: false }); srv.meta = { ...srv.meta, training_camp_start: k }; return Promise.resolve({ ok: true, user: srv.user() }); },
            storage: dev.store, onState: (s) => dev.states.push(s), deadlineMs: 50, timers: { setTimeout: (f) => setTimeout(f, 5), clearTimeout },
        });
        await sync.reconcile('open');
        expect(last(dev)).toMatchObject({ start: '2027-01-05', pending: true });
        expect(srv.meta.training_camp_start).toBeUndefined();
        await sync.reconcile('online');
        expect(srv.meta.training_camp_start).toBe('2027-01-05');
        expect(last(dev).pending).toBe(false);
    });

    test('storage that refuses is survivable: the date still comes from the server, and nothing throws', async () => {
        const srv = makeServer({ training_camp_start: '2027-01-05' });
        const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
        const a = makeDevice(srv, { today: '2027-01-09', sessionMeta: {}, storage: broken });
        await a.sync.reconcile('open');
        expect(last(a)).toMatchObject({ start: '2027-01-05', created: false });
    });
});

describe('corrupt or tampered values never become a day', () => {
    test('a bad stored date is treated as no date, and a good one is created over it', async () => {
        for (const bad of ['nonsense', '2027-02-30', '1999-01-01', '2099-01-01', 12345, { a: 1 }]) {
            const srv = makeServer({ training_camp_start: bad, preferred_name: 'M' });
            const a = makeDevice(srv, { today: '2027-01-05', sessionMeta: { training_camp_start: bad } });
            await a.sync.reconcile('open');
            expect(last(a).start, String(bad)).toBe('2027-01-05');
            expect(srv.meta.training_camp_start, String(bad)).toBe('2027-01-05');
            expect(srv.meta.preferred_name).toBe('M');
        }
    });
});

describe('foreground returns', () => {
    test('a return the same day does not ask the server again', async () => {
        const srv = makeServer();
        const a = makeDevice(srv);
        await a.sync.reconcile('open');
        const reads = srv.reads;
        await a.sync.reconcile('resume');
        await a.sync.reconcile('resume');
        expect(srv.reads).toBe(reads);
    });

    test('a return after the recheck window asks again, and picks up a date that arrived meanwhile', async () => {
        expect(RECHECK_MS).toBe(30 * 60 * 1000);
        const srv = makeServer();
        const a = makeDevice(srv, { today: '2027-01-09', sessionMeta: {} });
        srv.down = true;
        await a.sync.reconcile('open');                                  // offline: provisional Day 1 on 9 Jan, pending
        srv.down = false;
        srv.meta = { training_camp_start: '2027-01-03' };                // the other device's date
        a.today = '2027-01-10';                                          // the next day: well past the window
        await a.sync.reconcile('resume');
        expect(last(a).start).toBe('2027-01-03');
    });

    test('a pending date is retried on every return, window or not', async () => {
        const srv = makeServer();
        srv.down = true;
        const a = makeDevice(srv, { today: '2027-01-05' });
        await a.sync.reconcile('open');
        expect(last(a).pending).toBe(true);
        srv.down = false;
        await a.sync.reconcile('resume');                                // same day, inside the window, but pending
        expect(srv.meta.training_camp_start).toBe('2027-01-05');
        expect(last(a).pending).toBe(false);
    });

    test('concurrent reconciles are folded into one run', async () => {
        const srv = makeServer();
        const a = makeDevice(srv);
        await Promise.all([a.sync.reconcile('open'), a.sync.reconcile('open'), a.sync.reconcile('open')]);
        expect(srv.log.length).toBe(1);
    });
});

describe('disposal', () => {
    test('after a member leaves, nothing more is published for them', async () => {
        const srv = makeServer();
        srv.hold = true;
        const a = makeDevice(srv, { neverTimeOut: true });
        const p = a.sync.reconcile('open');
        await settle();
        a.sync.dispose();
        await srv.release('A:read');
        await p;
        expect(a.states).toEqual([]);
        expect(srv.log).toEqual([]);
    });
});
