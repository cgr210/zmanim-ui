/**
 * @OnlyCurrentDoc
 * ZMANIM TEMPERATURE LOG v1.0.1 - Apps Script for a Google Sheet that keeps the pool temperatures sent by the
 * thermo script (v1.4+) on the Shellys, and gives them to the zmanim page for its 30-day and longer graphs.
 *
 * Set-up (once):
 *   1. New Google Sheet (e.g. "Mikvah temperatures"). Extensions > Apps Script. Replace Code.gs with this file.
 *   2. Change TOKEN below to a long random word (letters and digits). Save.
 *   3. Deploy > New deployment > gear > Web app. Execute as: Me. Who has access: Anyone. Deploy, allow access
 *      (Advanced > Go to ... (unsafe) - it's your own script). Copy the Web app URL (ends in /exec).
 *   4. On the zmanim page: the pool > Temperature > Long-term history: paste the URL and the token, Save.
 * After changing this script: Deploy > Manage deployments > pencil > Version: New version > Deploy (the URL stays).
 *
 * The sheet: a tab per pool, named "<pool name> [<shelly mac>-<relay>]", a row every 5 minutes:
 *   Time | Temperature °C | Set-point °C | Heating (min) | Slot (5-minute step number, for the scripts)
 * Rows older than the time kept (set on the page) are deleted once a day. Only rows you can read; nothing else.
 */
const TOKEN = "change-this-to-a-long-random-word";

const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function doGet(e) {
  const q = e.parameter || {};
  if (TOKEN.indexOf("change-this") === 0) return out({ err: "set the TOKEN in the Apps Script first" });
  if (q.k !== TOKEN) return out({ err: "token" });
  try {
    if (q.a === "w") return out(write(q));
    if (q.a === "day") return out(day(q));
    if (q.a === "r") return out(range(q));
    return out({ err: "unknown request" });
  } catch (x) {
    return out({ err: String(x && x.message || x) });
  }
}
function out(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

function n2(s, i) { return A.indexOf(s.charAt(i)) * 64 + A.indexOf(s.charAt(i + 1)); }
function e2(v) { return A.charAt(Math.floor(v / 64)) + A.charAt(v % 64); }
function key(q) { return String(q.d || "").replace(/[^0-9a-f]/g, "") + "-" + String(q.c || "0").replace(/[^0-9]/g, ""); }

function tab(q, make) {                         // the pool's tab, found by the [mac-relay] at the end of its name
  const ss = SpreadsheetApp.getActive(), k = "[" + key(q) + "]";
  let sh = ss.getSheets().find(function (s) { return s.getName().slice(-k.length) === k; });
  const want = (q.n ? String(q.n).slice(0, 60) + " " : "") + k;
  if (!sh && make) {
    sh = ss.insertSheet(want);
    sh.getRange(1, 1, 1, 5).setValues([["Time", "Temperature °C", "Set-point °C", "Heating (min)", "Slot"]]).setFontWeight("bold");
    sh.setFrozenRows(1);
    sh.getRange("A:A").setNumberFormat("ddd d mmm yyyy hh:mm");
    sh.setColumnWidth(1, 170);                   // wide enough for the time
    sh.getRange("B:C").setNumberFormat("0.0");
    const first = ss.getSheets()[0];             // drop the empty "Sheet1" the sheet came with
    if (first.getName() !== want && first.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(first);
  } else if (sh && q.n && sh.getName() !== want) sh.setName(want);   // the pool was renamed
  return sh;
}
function lastSlot(sh) { const lr = sh.getLastRow(); return lr < 2 ? -1 : Number(sh.getRange(lr, 5).getValue()); }

function write(q) {                             // a=w: points p (5 characters each) from slot s
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = tab(q, true), s0 = Number(q.s), p = String(q.p || ""), keep = Math.max(7, Number(q.r) || 62);
    let last = lastSlot(sh);
    const rows = [];
    for (let i = 0; i + 5 <= p.length; i += 5) {
      const sl = s0 + i / 5, t = n2(p, i), sp = n2(p, i + 2), m = A.indexOf(p.charAt(i + 4));
      if (sl <= last || (!t && !sp)) continue;  // already there / no reading
      rows.push([new Date((sl + 1) * 300000), t ? (t - 1000) / 10 : "", sp ? (sp - 1000) / 10 : "", m, sl]);
    }
    if (rows.length) { sh.getRange(sh.getLastRow() + 1, 1, rows.length, 5).setValues(rows); last = rows[rows.length - 1][4]; }
    tidy(sh, q, keep);
    return { ok: 1, last: last };
  } finally { lock.releaseLock(); }
}

function tidy(sh, q, keep) {                    // once a day: rows older than the time kept go
  const props = PropertiesService.getScriptProperties(), pk = "tidy-" + key(q), today = new Date().toDateString();
  if (props.getProperty(pk) === today) return;
  props.setProperty(pk, today);
  const lr = sh.getLastRow();
  if (lr < 2) return;
  const cut = Math.floor(Date.now() / 300000) - keep * 288, slots = sh.getRange(2, 5, lr - 1, 1).getValues();
  let n = 0;
  while (n < slots.length && Number(slots[n][0]) < cut) n++;
  if (n) sh.deleteRows(2, n);
}

function tail(sh, from) {                       // rows with slot >= from: [[slot, t, sp, m], ...]
  const lr = sh.getLastRow();
  if (lr < 2) return [];
  const want = Math.min(lr - 1, Math.max(20, Math.ceil((Math.floor(Date.now() / 300000) - from) * 1.05) + 20));
  const v = sh.getRange(lr - want + 1, 2, want, 4).getValues(), r = [];
  for (let i = 0; i < v.length; i++) if (Number(v[i][3]) >= from) r.push([Number(v[i][3]), v[i][0], v[i][1], Number(v[i][2]) || 0]);
  return r;
}

function day(q) {                               // a=day: points from slot s on, packed, for a Shelly after a restart
  const sh = tab(q, false), s0 = Number(q.s);
  if (!sh) return { ok: 1, last: -1, p: "" };
  const rows = tail(sh, s0), last = lastSlot(sh);
  let p = "", at = s0;
  rows.forEach(function (r) {
    if (r[0] < at) return;
    while (at < r[0]) { p += "AAAAA"; at++; }
    p += (r[1] === "" ? "AA" : e2(Math.round(r[1] * 10) + 1000)) + (r[2] === "" ? "AA" : e2(Math.round(r[2] * 10) + 1000)) + A.charAt(Math.min(63, r[3]));
    at++;
  });
  return { ok: 1, last: last, p: p };
}

function range(q) {                             // a=r: from unix time f, steps of st seconds: average temperature, last set-point, minutes heating
  const sh = tab(q, false), st = Math.max(300, Number(q.st) || 3600), from = Math.floor(Number(q.f) / 300);
  if (!sh) return { ok: 1, pts: [] };
  const by = {}, keys = [];
  tail(sh, from).forEach(function (r) {
    const t = (r[0] + 1) * 300, k = Math.ceil(t / st) * st;
    let b = by[k];
    if (!b) { b = by[k] = { n: 0, sum: 0, sp: null, m: 0 }; keys.push(k); }
    if (r[1] !== "") { b.n++; b.sum += Number(r[1]); }
    if (r[2] !== "") b.sp = Number(r[2]);
    b.m += r[3];
  });
  return { ok: 1, st: st, pts: keys.map(function (k) { const b = by[k]; return [k, b.n ? Math.round(b.sum / b.n * 10) / 10 : null, b.sp, b.m]; }) };
}
