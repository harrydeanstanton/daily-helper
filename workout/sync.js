'use strict';

// Optional sync with a Google Sheet through the Apps Script web app in google-sheets/.
// Changes are saved on the phone first and queued; the queue is sent when online,
// then the sheet is read back, so edits made in the sheet show up in the app.
const Sync = (() => {
    const CFG_KEY = 'workout-sync-config';
    const OUTBOX_KEY = 'workout-sync-outbox';
    const SETUP_URL = 'https://github.com/harrydeanstanton/daily-helper/blob/master/workout/google-sheets/README.md';

    let cfg = read(CFG_KEY);
    let outbox = read(OUTBOX_KEY) || [];
    let state = 'idle';
    let problem = '';
    let busy = false;
    let lastPull = 0;

    function read(k) {
        try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; }
    }
    function write(k, v) {
        try {
            if (v == null) localStorage.removeItem(k);
            else localStorage.setItem(k, JSON.stringify(v));
        } catch (e) { /* kept in memory */ }
    }

    function fail(kind, message) {
        return Object.assign(new Error(message || kind), { kind });
    }

    async function call(c, body) {
        let res;
        try {
            res = body
                ? await fetch(c.url, {
                    method: 'POST',
                    // text/plain keeps this a simple request, which Apps Script accepts
                    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                    body: JSON.stringify(Object.assign({ key: c.key }, body)),
                })
                : await fetch(`${c.url}${c.url.includes('?') ? '&' : '?'}key=${encodeURIComponent(c.key)}`);
        } catch (e) {
            throw fail('offline');
        }
        if (!res.ok) throw fail('http', `HTTP ${res.status}`);
        let out;
        try { out = await res.json(); } catch (e) { throw fail('not_json'); }
        if (out.error) throw fail(out.error, out.message);
        return out.data;
    }

    function explain(e) {
        switch (e.kind) {
            case 'wrong_password': return 'Wrong password. Use the one set in the script’s PASSWORD line.';
            case 'set_password': return 'Change the PASSWORD line in the script first, then deploy a new version.';
            case 'not_json': return 'That link did not return workout data. Deploy the script as a web app with access set to “Anyone”.';
            case 'server': return `The sheet reported a problem: ${e.message}`;
            default: return 'Could not reach the sheet. Check the link and your connection.';
        }
    }

    function setState(s, msg) {
        const changed = (msg || '') !== problem;
        state = s;
        problem = msg || '';
        if (changed) renderSoon();
        document.querySelectorAll('[data-sync-status]').forEach(el => {
            el.textContent = statusText();
            el.dataset.state = state;
        });
    }

    function statusText() {
        if (!cfg) return '';
        if (state === 'syncing') return 'Syncing…';
        if (state === 'offline') return outbox.length ? `Offline · ${outbox.length} to sync` : 'Offline';
        if (state === 'error') return 'Sync problem';
        return outbox.length ? `${outbox.length} to sync` : 'Synced';
    }

    // Workouts as the sheet stores them: with plan and exercise names for people reading it.
    function forSheet(s) {
        return Object.assign({}, s, {
            planName: (findPlan(s.planId) || {}).name || '',
            entries: s.entries.map(en => Object.assign({}, en, { name: (findExercise(en.exId) || {}).name || '' })),
        });
    }
    const allData = () => ({ plans: db.plans, settings: db.settings, sessions: db.sessions.map(forSheet) });

    function enqueue(op) {
        if (!cfg) return;
        op = JSON.parse(JSON.stringify(op));
        // Only the latest change per workout (or to the plans) needs sending.
        if (op.action === 'replaceAll') outbox = [];
        else if (op.action === 'savePlans') outbox = outbox.filter(o => o.action !== 'savePlans');
        else outbox = outbox.filter(o => o.id !== op.id);
        outbox.push(op);
        write(OUTBOX_KEY, outbox);
        setState(state === 'error' || state === 'offline' ? state : 'idle', problem);
        flush();
    }

    async function flush() {
        if (!cfg || busy) return;
        busy = true;
        setState('syncing');
        try {
            while (outbox.length) {
                const op = outbox[0];
                await call(cfg, op);
                // enqueue() may have replaced the list meanwhile, so remove this exact item
                outbox = outbox.filter(o => o !== op);
                write(OUTBOX_KEY, outbox);
            }
            const data = await call(cfg);
            lastPull = Date.now();
            // Anything queued while reading waits for the next round instead of being overwritten.
            if (!outbox.length) applyRemote(data);
            setState('idle');
        } catch (e) {
            if (e.kind === 'offline') setState('offline');
            else setState('error', explain(e));
        } finally {
            busy = false;
        }
        if (outbox.length && state === 'idle') flush();
    }

    function applyRemote(data) {
        const before = JSON.stringify([db.plans, db.sessions, db.settings]);
        db.plans = data.plans;
        db.sessions = data.sessions;
        db.settings = Object.assign({ rest: 90 }, data.settings);
        if (JSON.stringify([db.plans, db.sessions, db.settings]) === before) return;
        save();
        renderSoon();
    }

    async function connect(url, key) {
        const c = { url: url.trim(), key: key.trim() };
        if (!/^https:\/\/script\.google\.com\/.+\/exec$/.test(c.url)) {
            throw new Error('Paste the web app URL from Apps Script. It starts with https://script.google.com/ and ends with /exec.');
        }
        if (!c.key) throw new Error('Enter the password from the script.');
        let remote;
        try {
            remote = await call(c);
        } catch (e) {
            throw new Error(explain(e));
        }

        let ops;
        if (!remote.plans.length && !remote.sessions.length) {
            // Empty sheet: fill it with what is on this phone.
            cfg = c;
            ops = [{ action: 'replaceAll', data: allData() }];
        } else {
            // The sheet already has data: keep it, and add workouts that only this phone has.
            const known = new Set();
            remote.plans.forEach(p => p.exercises.forEach(ex => known.add(ex.id)));
            const inSheet = new Set(remote.sessions.map(s => s.id));
            const local = db.sessions.filter(s => !inSheet.has(s.id));
            const extra = local.filter(s => s.entries.every(en => known.has(en.exId)));
            const lost = local.length - extra.length;
            if (lost && !confirm(`${lost} workout${lost > 1 ? 's' : ''} on this phone use exercises that are not in the sheet, so they will be removed from this phone. Export a backup first if you want to keep them. Continue?`)) {
                return false;
            }
            cfg = c;
            db.plans = remote.plans;
            db.settings = Object.assign({ rest: 90 }, remote.settings);
            db.sessions = remote.sessions.concat(extra);
            save();
            ops = extra.map(s => ({ action: 'saveSession', id: s.id, session: forSheet(s) }));
        }
        write(CFG_KEY, cfg);
        outbox = ops;
        write(OUTBOX_KEY, outbox);
        flush();
        return true;
    }

    function disconnect() {
        cfg = null;
        outbox = [];
        write(CFG_KEY, null);
        write(OUTBOX_KEY, null);
        setState('idle');
    }

    function start() {
        window.addEventListener('online', flush);
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible' && Date.now() - lastPull > 30000) flush();
        });
        flush();
    }

    return {
        start, connect, disconnect, statusText,
        connected: () => !!cfg,
        pending: () => outbox.length,
        problem: () => problem,
        setupUrl: SETUP_URL,
        now: flush,
        saveSession: s => enqueue({ action: 'saveSession', id: s.id, session: forSheet(s) }),
        deleteSession: id => enqueue({ action: 'deleteSession', id }),
        savePlans: () => enqueue({ action: 'savePlans', plans: db.plans, settings: db.settings }),
        replaceAll: () => enqueue({ action: 'replaceAll', data: allData() }),
    };
})();
