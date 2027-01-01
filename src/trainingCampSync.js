/**
 * Where a member's Training Camp start date comes from, and how two devices,
 * a stale session and a dead network agree on it.
 *
 * THE DATE LIVES IN ONE PLACE: Supabase auth user_metadata.training_camp_start
 * (see trainingCamp.js for why). This file is the only thing that creates it,
 * and it is written as one key on its own. updateUser merges top-level
 * metadata keys, so the preferred name and anything else a member has stored
 * is never sent, never replaced and never read back over.
 *
 * THE DEVICE CACHE is one localStorage record per member, bp_camp_v1_<uid>:
 * { start, pending, welcomed }. It exists so the card can paint offline and so
 * a date created without a connection can be sent later. It is not the
 * source of truth and never outranks an earlier date from the server.
 *
 * THE RULES, in the order they matter:
 *
 *  1. EARLIEST DATE WINS. If a member has a date on the server, on this device
 *     and in the session, the earliest is the date. Every device applies the
 *     same rule, so every device converges on the same one.
 *
 *  2. A STALE SESSION NEVER DECIDES "NO DATE". The session's copy of the
 *     metadata is as old as the session: a second device signed in yesterday
 *     does not have a date the first device wrote this morning. Before any
 *     date is created, the server is asked directly (getUser, not the cached
 *     session). Only a successful answer of "none" allows creating one.
 *
 *  3. AN UNREACHABLE SERVER NEVER RESETS ANYTHING. If the question cannot be
 *     answered (offline, timeout, error) a date already known (session or
 *     device) is used as it is. If none is known, Day 1 is today on this
 *     device, marked pending, and nothing is written. The next successful
 *     answer is reconciled by rule 1: an earlier date from elsewhere replaces
 *     this one, and a date that is still the earliest is sent then.
 *
 *  4. A WRITE IS CHECKED. Two devices can open Training Camp for the first
 *     time at the same moment and both see "none". After writing, the server
 *     is read again. If someone else's earlier date is there, it is adopted;
 *     if a later one overwrote ours, ours is put back (once). Whatever is
 *     left over settles at the next reconcile, because rule 1 is applied
 *     on every one.
 *
 * Nothing here reads training data, progression, XP or goals, and nothing
 * here calls analytics. I/O is injected, so every path above is tested
 * against a fake server with two devices and a dead network.
 */
import { validStart, readCampStart, earlierOf, todayKey } from './trainingCamp.js';

export const CAMP_DEVICE_PREFIX = 'bp_camp_v1_';

/** A foreground return only re-checks the server this often, unless a send is pending. */
export const RECHECK_MS = 30 * 60 * 1000;

/** How long the first server answer is waited for before the card is painted from what is known. */
export const DEFAULT_DEADLINE_MS = 4000;

/** What the device remembers: the start it has seen, whether the server still has to be told, and whether the welcome has been shown. */
export function readDeviceRecord(raw) {
    const empty = { start: null, pending: false, welcomed: false };
    if (typeof raw !== 'string' || !raw) return empty;
    try {
        const o = JSON.parse(raw);
        if (!o || typeof o !== 'object') return empty;
        return {
            start: typeof o.start === 'string' ? o.start : null,
            pending: o.pending === true,
            welcomed: o.welcomed === true,
        };
    } catch (e) {
        return empty;
    }
}

/**
 * Decide the start date from what is known. Pure.
 *
 *   serverKnown   the server answered this time (true) or could not be asked (false)
 *   server        the valid date the server holds, or null for none
 *   known         the earliest valid date from this device and this session, or null
 *
 * Returns the date to use, whether this call is the one that creates it, and
 * whether the server has to be sent it. `writeServer` is never true while the
 * server's answer is unknown: a date is not sent blind over one we have not
 * seen.
 */
export function decideStart({ serverKnown, server, known, today }) {
    const have = earlierOf(server, known);
    if (have) {
        return {
            start: have,
            created: false,
            writeServer: serverKnown && server !== have,
        };
    }
    return { start: today, created: true, writeServer: serverKnown };
}

/**
 * @param deps.uid           the member this belongs to; everything here is scoped to it
 * @param deps.now           () => Date
 * @param deps.getSessionUser () => the in-memory auth user (may be stale) or null
 * @param deps.fetchUser     () => Promise<{ ok: boolean, user: object|null }>  a server read; ok is false when it could not be answered
 * @param deps.writeStart    (key) => Promise<{ ok: boolean, user?: object }>  updateUser({ data: { training_camp_start: key } }) and nothing else
 * @param deps.storage       { getItem, setItem }, may throw
 * @param deps.onState       (state) => void, called whenever what to show changes
 * @param deps.deadlineMs    how long to wait for the first server answer
 * @param deps.timers        { setTimeout, clearTimeout }, for tests
 */
export function createCampSync(deps) {
    const { uid, now, getSessionUser, fetchUser, writeStart, storage, onState } = deps;
    const deadlineMs = deps.deadlineMs == null ? DEFAULT_DEADLINE_MS : deps.deadlineMs;
    const timers = deps.timers || { setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (t) => clearTimeout(t) };
    const key = CAMP_DEVICE_PREFIX + uid;

    let disposed = false;
    let memory = null;                  // used only if storage refuses
    let inflight = null, again = false;
    let lastCheckedAt = 0;
    let state = { status: 'loading', start: null, created: false, pending: false };

    const loadDevice = () => {
        try {
            const raw = storage.getItem(key);
            if (raw !== null && raw !== undefined) return readDeviceRecord(raw);
        } catch (e) { /* storage unavailable: fall through to memory */ }
        return memory ? { ...memory } : readDeviceRecord(null);
    };
    const saveDevice = (rec) => {
        memory = { ...rec };
        try { storage.setItem(key, JSON.stringify({ v: 1, ...rec })); } catch (e) { /* kept in memory for this load */ }
    };
    const publish = (next) => {
        state = { ...state, ...next };
        if (!disposed) onState({ ...state });
    };

    /** One server read, bounded. A late answer is ignored; the next reconcile picks it up. */
    function ask() {
        return new Promise((resolve) => {
            let done = false;
            const finish = (v) => { if (!done) { done = true; timers.clearTimeout(t); resolve(v); } };
            const t = timers.setTimeout(() => finish({ ok: false, user: null }), deadlineMs);
            let p;
            try { p = Promise.resolve(fetchUser()); } catch (e) { finish({ ok: false, user: null }); return; }
            p.then((r) => finish(r && r.ok && r.user ? { ok: true, user: r.user } : { ok: false, user: null }),
                   () => finish({ ok: false, user: null }));
        });
    }

    async function run(reason) {
        const today = todayKey(now());
        let dev = loadDevice();
        const local = validStart(dev.start, today);
        const fromSession = readCampStart(getSessionUser(), today);
        const known = earlierOf(local, fromSession);

        // What is already known paints straight away; the server then confirms or improves it.
        if (known && (state.status !== 'ready' || state.start !== known)) {
            publish({ status: 'ready', start: known, pending: dev.pending });
        }
        if (disposed) return;

        const answer = await ask();
        if (disposed) return;
        lastCheckedAt = now().getTime();
        const server = answer.ok ? readCampStart(answer.user, today) : null;
        // Anything the server says is earlier than what this run started with wins, including across the await.
        const d = decideStart({ serverKnown: answer.ok, server, known: earlierOf(known, readDeviceKnown(today)), today });

        let start = d.start;
        let pending = dev.pending;

        if (d.writeServer) {
            start = await sendAndVerify(d.start, today);
            pending = start === null;
            if (start === null) start = d.start;     // could not be sent: keep it, pending
        } else if (answer.ok) {
            pending = false;                         // the server already holds exactly this date
        } else if (!known) {
            pending = true;                          // created here with no way to ask or tell
        }
        if (disposed) return;

        dev = loadDevice();
        saveDevice({ start, pending, welcomed: dev.welcomed });
        // "Created here" means this device made the date that is now in force, not an earlier one it found.
        const created = d.created && start === d.start;
        publish({ status: 'ready', start, created: created || (state.created && state.start === start), pending });
        return { reason, created };
    }

    const readDeviceKnown = (today) => validStart(loadDevice().start, today);

    /**
     * Send one date and check it took. Returns the date that is now the
     * member's (ours, or an earlier one found on the server), or null if it
     * could not be sent at all.
     */
    async function sendAndVerify(startKey, today) {
        let current = startKey;
        for (let attempt = 0; attempt < 2; attempt++) {
            const w = await writeStart(current);
            if (disposed) return current;
            if (!w || !w.ok) return null;
            const check = await ask();
            if (disposed) return current;
            if (!check.ok) return current;                       // written; the checking read failed, the next reconcile will look again
            const theirs = readCampStart(check.user, today);
            if (!theirs || theirs === current) return current;
            if (theirs < current) return theirs;                 // someone else's earlier date: adopt it, write nothing
            // A later date overwrote ours in the gap between our read and our write: put ours back, once.
        }
        return current;
    }

    /**
     * Read the member's date, creating it on first access. Safe to call as often
     * as the page likes; calls that arrive while one is running are folded in.
     * A foreground return within RECHECK_MS of the last check does nothing
     * unless a send is still pending.
     */
    function reconcile(reason) {
        if (disposed) return Promise.resolve(null);
        if (reason === 'resume' && state.status === 'ready' && !state.pending
            && now().getTime() - lastCheckedAt < RECHECK_MS) return Promise.resolve(null);
        if (inflight) { again = true; return inflight; }
        inflight = run(reason).catch(() => null).then((r) => {
            inflight = null;
            if (again && !disposed) { again = false; return reconcile('again'); }
            return r;
        });
        return inflight;
    }

    function noteWelcomed() {
        const dev = loadDevice();
        saveDevice({ ...dev, welcomed: true });
    }
    function welcomePending() {
        return !loadDevice().welcomed;
    }

    return {
        reconcile,
        noteWelcomed,
        welcomePending,
        getState: () => ({ ...state }),
        dispose() { disposed = true; },
    };
}
