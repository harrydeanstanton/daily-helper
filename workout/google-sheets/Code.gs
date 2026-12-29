/**
 * Workout Log – Google Sheets sync.
 *
 * Paste this into the sheet's Extensions → Apps Script editor and deploy it
 * as a web app (see README.md next to this file). The app then reads and
 * writes your workouts here:
 *   Log      – one row per set, newest workouts at the bottom
 *   Plans    – the exercises of each workout plan, in order
 *   Settings – the rest timer length
 * You can edit values in the sheet. Rows you add by hand need a Date,
 * Workout and Exercise; the ID columns are filled in on the next sync.
 */

// Pick your own password and type the same one into the app.
const PASSWORD = 'change-me';

const LOG = 'Log';
const PLANS = 'Plans';
const SETTINGS = 'Settings';
const LOG_HEAD = ['Date', 'Workout', 'Exercise', 'Set', 'kg', 'Reps', 'Seconds', 'Session ID', 'Exercise ID', 'Plan ID', 'Saved at'];
const PLAN_HEAD = ['Workout', 'Exercise', 'Type', 'Min reps', 'Max reps', 'Step kg', 'Archived', 'Plan ID', 'Exercise ID'];
const SETTINGS_HEAD = ['Setting', 'Value'];
const REST_SETTING = 'Rest timer (seconds)';

function doGet(e) {
  return handle(e && e.parameter && e.parameter.key, readAll);
}

function doPost(e) {
  let body;
  try {
    body = JSON.parse(e.postData.contents);
  } catch (err) {
    return json({ error: 'bad_request' });
  }
  return handle(body.key, () => {
    switch (body.action) {
      case 'saveSession': return saveSession(body.session);
      case 'deleteSession': return deleteSession(body.id);
      case 'savePlans': return savePlans(body.plans, body.settings);
      case 'replaceAll': return replaceAll(body.data);
      default: throw new Error('Unknown action: ' + body.action);
    }
  });
}

function handle(key, fn) {
  if (PASSWORD === 'change-me') return json({ error: 'set_password' });
  if (key !== PASSWORD) return json({ error: 'wrong_password' });
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    return json({ ok: true, data: fn() || {} });
  } catch (err) {
    return json({ error: 'server', message: String((err && err.message) || err) });
  } finally {
    lock.releaseLock();
  }
}

function json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// ---------- reading ----------

function readAll() {
  const P = table(PLANS, PLAN_HEAD);
  const L = table(LOG, LOG_HEAD);
  const S = table(SETTINGS, SETTINGS_HEAD);
  const tz = SpreadsheetApp.getActive().getSpreadsheetTimeZone();

  const plans = [];
  const planByName = name => plans.find(p => p.name.toLowerCase() === name.toLowerCase());
  P.rows.forEach((r, i) => {
    const name = text(P.get(r, 'Workout'));
    if (!name) return;
    const pid = text(P.get(r, 'Plan ID'));
    let plan = pid ? plans.find(p => p.id === pid) : planByName(name);
    if (!plan) {
      plan = { id: pid || newId(), name, exercises: [] };
      plans.push(plan);
    }
    if (!pid) P.set(i, 'Plan ID', plan.id);
    const exName = text(P.get(r, 'Exercise'));
    if (!exName) return;
    let xid = text(P.get(r, 'Exercise ID'));
    if (!xid) {
      xid = newId();
      P.set(i, 'Exercise ID', xid);
    }
    const ex = {
      id: xid,
      name: exName,
      kind: /time|sec|czas/i.test(text(P.get(r, 'Type'))) ? 'time' : 'weight',
      repMin: numOr(P.get(r, 'Min reps'), 10),
      repMax: numOr(P.get(r, 'Max reps'), 12),
      step: numOr(P.get(r, 'Step kg'), 2.5),
    };
    if (isYes(P.get(r, 'Archived'))) ex.archived = true;
    plan.exercises.push(ex);
  });

  const findExercise = (plan, name) => {
    for (const p of plan ? [plan] : plans) {
      const ex = p.exercises.find(x => x.name.toLowerCase() === name.toLowerCase());
      if (ex) return ex;
    }
    return null;
  };

  const sessions = [];
  const byId = {};
  const manual = {};
  L.rows.forEach((r, i) => {
    const date = dateStr(L.get(r, 'Date'), tz);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;

    // Rows typed into the sheet get their IDs from the workout and exercise names.
    let planId = text(L.get(r, 'Plan ID'));
    let plan = planId ? plans.find(p => p.id === planId) : null;
    if (!planId) {
      const workout = text(L.get(r, 'Workout'));
      if (!workout) return;
      plan = planByName(workout) || addPlan(P, plans, workout);
      planId = plan.id;
      L.set(i, 'Plan ID', planId);
    }
    let exId = text(L.get(r, 'Exercise ID'));
    if (!exId) {
      const exName = text(L.get(r, 'Exercise'));
      if (!exName) return;
      const ex = findExercise(plan, exName) || (plan && addExercise(P, plan, exName));
      if (!ex) return;
      exId = ex.id;
      L.set(i, 'Exercise ID', exId);
    }
    let sid = text(L.get(r, 'Session ID'));
    if (!sid) {
      const k = date + '|' + planId;
      sid = manual[k] || (manual[k] = newId());
      L.set(i, 'Session ID', sid);
    }

    const secs = numOr(L.get(r, 'Seconds'), 0);
    const reps = numOr(L.get(r, 'Reps'), 0);
    const set = secs > 0 ? { t: Math.round(secs) }
      : reps > 0 ? { w: numOr(L.get(r, 'kg'), 0), r: Math.round(reps) }
      : null;
    if (!set) return;

    let s = byId[sid];
    if (!s) {
      const saved = L.get(r, 'Saved at');
      s = byId[sid] = {
        id: sid, planId, date,
        created: isDate(saved) ? saved.getTime() : numOr(saved, i),
        entries: [],
      };
      sessions.push(s);
    }
    let entry = s.entries.find(en => en.exId === exId);
    if (!entry) {
      entry = { exId, sets: [] };
      s.entries.push(entry);
    }
    entry.sets.push(set);
  });

  const restRow = S.rows.find(r => /rest/i.test(text(S.get(r, 'Setting'))));
  const settings = { rest: restRow ? numOr(S.get(restRow, 'Value'), 90) : 90 };

  return { plans, sessions, settings };
}

function addPlan(P, plans, name) {
  const plan = { id: newId(), name, exercises: [] };
  plans.push(plan);
  appendRows(P, [P.row({ Workout: name, 'Plan ID': plan.id })]);
  return plan;
}

function addExercise(P, plan, name) {
  const ex = { id: newId(), name, kind: 'weight', repMin: 10, repMax: 12, step: 2.5 };
  plan.exercises.push(ex);
  appendRows(P, [P.row({
    Workout: plan.name, Exercise: name, Type: 'Weight', 'Min reps': 10, 'Max reps': 12,
    'Step kg': 2.5, 'Plan ID': plan.id, 'Exercise ID': ex.id,
  })]);
  return ex;
}

// ---------- writing ----------

function saveSession(s) {
  checkSession(s);
  deleteSession(s.id);
  const L = table(LOG, LOG_HEAD);
  const tz = SpreadsheetApp.getActive().getSpreadsheetTimeZone();
  const rows = sessionRows(L, s);
  if (!rows.length) return;
  // Keep the log in date order: insert before the first later workout.
  let at = L.rows.findIndex(r => dateStr(L.get(r, 'Date'), tz) > s.date);
  if (at < 0) {
    appendRows(L, rows);
  } else {
    L.sh.insertRowsBefore(at + 2, rows.length);
    writeRows(L, at + 2, rows);
  }
}

function deleteSession(id) {
  const L = table(LOG, LOG_HEAD);
  for (let i = L.rows.length - 1; i >= 0; i--) {
    if (text(L.get(L.rows[i], 'Session ID')) !== id) continue;
    let j = i;
    while (j > 0 && text(L.get(L.rows[j - 1], 'Session ID')) === id) j--;
    const count = i - j + 1;
    // A sheet must keep at least one row below the frozen header.
    if (L.sh.getMaxRows() - count < 2) L.sh.insertRowsAfter(L.sh.getMaxRows(), 1);
    L.sh.deleteRows(j + 2, count);
    i = j;
  }
}

function savePlans(plans, settings) {
  if (!Array.isArray(plans)) throw new Error('Plans are missing');
  const P = table(PLANS, PLAN_HEAD);
  clearRows(P);
  const rows = [];
  plans.forEach(p => {
    if (!p.exercises.length) rows.push(P.row({ Workout: p.name, 'Plan ID': p.id }));
    p.exercises.forEach(ex => rows.push(P.row({
      Workout: p.name,
      Exercise: ex.name,
      Type: ex.kind === 'time' ? 'Time' : 'Weight',
      'Min reps': ex.kind === 'time' ? '' : ex.repMin,
      'Max reps': ex.kind === 'time' ? '' : ex.repMax,
      'Step kg': ex.kind === 'time' ? '' : ex.step,
      Archived: ex.archived ? 'Yes' : '',
      'Plan ID': p.id,
      'Exercise ID': ex.id,
    })));
  });
  writeRows(P, 2, rows);

  const S = table(SETTINGS, SETTINGS_HEAD);
  clearRows(S);
  writeRows(S, 2, [S.row({ Setting: REST_SETTING, Value: numOr(settings && settings.rest, 90) })]);
}

function replaceAll(data) {
  if (!data || !Array.isArray(data.plans) || !Array.isArray(data.sessions)) throw new Error('Backup data is missing');
  savePlans(data.plans, data.settings);
  const L = table(LOG, LOG_HEAD);
  clearRows(L);
  const sorted = data.sessions.slice().sort((a, b) => a.date.localeCompare(b.date) || (a.created || 0) - (b.created || 0));
  const rows = [];
  sorted.forEach(s => {
    checkSession(s);
    sessionRows(L, s).forEach(r => rows.push(r));
  });
  writeRows(L, 2, rows);
}

function checkSession(s) {
  if (!s || !s.id || !s.planId || !/^\d{4}-\d{2}-\d{2}$/.test(s.date) || !Array.isArray(s.entries)) {
    throw new Error('Workout data is incomplete');
  }
}

function sessionRows(L, s) {
  const rows = [];
  s.entries.forEach(en => en.sets.forEach((x, k) => rows.push(L.row({
    Date: s.date,
    Workout: s.planName || '',
    Exercise: en.name || '',
    Set: k + 1,
    kg: x.t ? '' : x.w,
    Reps: x.t ? '' : x.r,
    Seconds: x.t || '',
    'Session ID': s.id,
    'Exercise ID': en.exId,
    'Plan ID': s.planId,
    'Saved at': s.created > 1e12 ? new Date(s.created) : '',
  }))));
  return rows;
}

// ---------- sheet helpers ----------

// A tab with its header row; columns are found by name, so they can be moved.
function table(name, head) {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    const first = ss.getSheets()[0];
    // Reuse the empty first tab of a new spreadsheet instead of leaving it behind.
    if (ss.getSheets().length === 1 && first.getLastRow() === 0 && first.getName() !== LOG && first.getName() !== PLANS && first.getName() !== SETTINGS) {
      sh = first.setName(name);
    } else {
      sh = ss.insertSheet(name);
    }
  }
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  const header = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0].map(text);
  head.forEach(h => {
    if (header.indexOf(h) < 0) {
      header.push(h);
      sh.getRange(1, header.length).setValue(h).setFontWeight('bold');
    }
  });
  const idx = {};
  header.forEach((h, i) => { if (h && !(h in idx)) idx[h] = i; });
  const n = sh.getLastRow() - 1;
  const rows = n > 0 ? sh.getRange(2, 1, n, header.length).getValues() : [];
  return {
    sh, idx, rows, width: header.length,
    get: (r, h) => r[idx[h]],
    set: (i, h, v) => sh.getRange(i + 2, idx[h] + 1).setValue(v),
    row: obj => {
      const r = header.map(() => '');
      Object.keys(obj).forEach(h => { r[idx[h]] = obj[h]; });
      return r;
    },
    textCols: ['Workout', 'Exercise', 'Setting'].filter(h => h in idx).map(h => idx[h] + 1),
  };
}

function writeRows(T, start, rows) {
  if (!rows.length) return;
  const need = start + rows.length - 1;
  if (T.sh.getMaxRows() < need) T.sh.insertRowsAfter(T.sh.getMaxRows(), need - T.sh.getMaxRows());
  // Names stay text, so "1/2 squat" is not turned into a date.
  T.textCols.forEach(c => T.sh.getRange(start, c, rows.length, 1).setNumberFormat('@'));
  T.sh.getRange(start, 1, rows.length, T.width).setValues(rows);
}

function appendRows(T, rows) {
  writeRows(T, T.sh.getLastRow() + 1, rows);
}

function clearRows(T) {
  const n = T.sh.getLastRow() - 1;
  if (n > 0) T.sh.getRange(2, 1, n, T.width).clearContent();
}

function text(v) {
  return v == null ? '' : String(v).trim();
}

function numOr(v, fallback) {
  if (typeof v === 'number') return v;
  const n = parseFloat(String(v == null ? '' : v).replace(',', '.'));
  return Number.isFinite(n) ? n : fallback;
}

function isYes(v) {
  return v === true || /^(yes|y|true|tak|x|1)$/i.test(text(v));
}

function dateStr(v, tz) {
  if (isDate(v)) return Utilities.formatDate(v, tz, 'yyyy-MM-dd');
  const s = text(v);
  const m = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/); // 26.10.2026
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : s.slice(0, 10);
}

function isDate(v) {
  return Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v.getTime());
}

function newId() {
  return Utilities.getUuid().replace(/-/g, '').slice(0, 8);
}
