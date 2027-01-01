// ZMANIM - Shelly Gen2/Gen3/Gen4 script - relay control on Shabbos/Yom Tov (Hebcal) + web page
// The web page files (zmanim.js, zmanim.css) load from your repo via GitHub Pages - set CFG.gh
// Data: Hebcal.com APIs (CC BY 4.0, credit Hebcal.com)

let CFG = {
  loc: "london_precise",  // times file: times/<loc>.csv in the GitHub repo (made daily by the GitHub job)
  switchId: 0,            // relay/output id
  restoreOnBoot: true,    // after reboot, apply the state of the most recent past event
  refreshHrs: 6,          // re-download data every N hours
  gh: "YOUR-GITHUB-NAME/zmanim-ui",  // GitHub "user/repo" holding zmanim.js + zmanim.css
  peers: [],              // other Shellys running this script, shown as tabs on the page, e.g. ["192.168.1.130"]

  // --- Shabbos + Yom Tov (Hebcal candle-lighting / Motzei times) ---
  // Covers Shabbos, RH, YK, Sukkos, Shemini Atzeres/Simchas Torah, Pesach, Shavuos.
  // 2nd-day Yom Tov and YT adjoining Shabbos are handled (no Motzei until the end).
  holy: {
    enabled: true,
    israel: false,        // true = Israel schedule (1-day YT)
    candleMins: 15,       // candle lighting = sunset (seconds dropped) minus N
    havMode: 2,           // Motzei: 0 = Geonim (8.5 deg), 2 = Rabbeinu Tam (72) by the Kedassia rules; 1 = older Rabbeinu Tam setting, kept for devices that still have it
    geo: 0,               // Geonim: 0 = 8.5 deg, 1 = 7.08 deg, 2 = 6 deg, or minutes after sunset (42 / 50 / 60)
    rtMins: 72,           // Rabbeinu Tam: minutes after sunset
    // what happens at candle lighting / Motzei is set by zman schedules on the web page
    // (KVS "zmanim_rules": [[type 1=candle 2=Motzei, offset min, on 1/0, filter 0=all 1=Shabbos 2=YT 3=first night, enabled 1/0, press rule (optional, see zmanim_ia), set-point x10 (optional: sets the temperature instead of switching)], ...])
    pauseSchedules: true  // unused: skipping on Yom Tov is now set per schedule on the web page
  }
};

// --- relays on this device: switch:0..3 (Mini / Pro 1 have one, Pro 4PM has four) ---
// The first relay keeps the original KVS key names, so single-relay devices carry on unchanged.
let CH = [];
for (let i = 0; i < 4; i++) if (Shelly.getComponentStatus("switch:" + i)) CH.push(i);
if (!CH.length) CH.push(CFG.switchId);
function kk(base, ch) { return ch === CH[0] ? base : base + "_" + ch; }
function chOk(c) { return c !== null && has(CH, c); }

// --- call queue: Shelly allows only ~5 RPC calls in flight at once ---
let Q = [], inFlight = 0, QMAX = 3;
function call(m, p, cb) { Q.push([m, p, cb]); kick(); }
// v8.6.1: every Shelly.call starts from a fresh timer - starting them deep inside callbacks overflowed the Pro 1 stack
let QT = null;
function kick() { if (QT === null) QT = Timer.set(5, false, function () { QT = null; pump(); }); }
function run(c) {
  inFlight++;
  Shelly.call(c[0], c[1], function (r, e, msg) {
    inFlight--;
    if (c[2]) c[2](r, e, msg);
    kick();
  });
}
function pump() {
  while (inFlight < QMAX && Q.length) {
    let c = Q[0], nq = [];
    for (let i = 1; i < Q.length; i++) nq.push(Q[i]);
    Q = nq;
    run(c);
  }
}

let events = [];
let YD = [];        // Erev and Yom Tov days around now: [00:00, part, holiday] (v9.3)
let lastT = 0;
let offsetSec = 0;   // GMT/BST offset, read from the Shelly's own clock settings
let made = 0;        // when the times file was generated (unix)
let first = true;

function num(s) { let v = 0; for (let i = 0; i < s.length; i++) v = v * 10 + (s.charCodeAt(i) - 48); return v; }
function pad(x) { return x < 10 ? "0" + x : "" + x; }

// days since 1970-01-01 <-> civil date (H. Hinnant)
function dfc(y, m, d) {
  if (m <= 2) y--;
  let era = Math.floor(y / 400), yoe = y - era * 400;
  let doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  let doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}
function ymd(z) {
  z += 719468;
  let era = Math.floor(z / 146097), doe = z - era * 146097;
  let yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  let y = yoe + era * 400;
  let doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  let mp = Math.floor((5 * doy + 2) / 153);
  let d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  let m = mp + (mp < 10 ? 3 : -9);
  if (m <= 2) y++;
  return y + "-" + pad(m) + "-" + pad(d);
}

// "2026-09-22T19:03:00+01:00" -> unix seconds

// Shelly JS has no Array.sort / Array.indexOf
function sortByT(a) {
  for (let i = 1; i < a.length; i++) {
    let x = a[i], j = i - 1;
    while (j >= 0 && a[j].t > x.t) { a[j + 1] = a[j]; j--; }
    a[j + 1] = x;
  }
}
function has(arr, v) { for (let i = 0; i < arr.length; i++) if (arr[i] === v) return true; return false; }

// unix seconds -> "2026-09-25 18:37" local (offset from last API time; may be 1h off across a GMT/BST change)
function fmt(t) {
  let s = t + offsetSec, d = Math.floor(s / 86400), r = s - d * 86400;
  return ymd(d) + " " + pad(Math.floor(r / 3600)) + ":" + pad(Math.floor((r % 3600) / 60));
}
function listEvents() {
  for (let i = 0; i < events.length; i++) print(fmt(events[i].t) + "  " + actTxt(events[i].on) + (events[i].on === null ? "    " : " #" + events[i].ch + " ") + events[i].why);
}

function actOf(a) { return a === "on" ? true : (a === "off" ? false : null); }
function actTxt(on) { return on === null ? "-- " : (on ? "ON " : "OFF"); }

function now() {
  let s = Shelly.getComponentStatus("sys");
  if (typeof s.utc_offset === "number") offsetSec = s.utc_offset;
  return s.unixtime;
}

// --- history (persisted in KVS, survives reboot) ---
let HS = {};        // per relay: [[unix, on(1/0), reason], ...]
let HIST_MAX = 8;
let KVS_MAX = 250;  // KVS value size limit - oldest entries dropped to fit
function loadHist(i) {
  if (i >= CH.length) return;
  let c = CH[i]; HS[c] = [];
  call("KVS.Get", { key: kk("zmanim_hist", c) }, function (r, e) {
    if (e === 0 && r && r.value) { try { HS[c] = JSON.parse(r.value); } catch (x) { } }
    loadHist(i + 1);
  });
}
loadHist(0);

function dropOldest(c) {
  let h = [], a = HS[c];
  for (let i = 1; i < a.length; i++) h.push(a[i]);
  HS[c] = h;
}
function why(h) { let w = h[2]; if (w === 1) return "boot restore"; return w ? w : ""; }

let selfT = {};   // per relay: time of the script's own last switch command (so the status handler doesn't log it twice)
function setOut(c, on, reason) {
  if (SN[c] && on !== sensOk()) return;      // an occupancy sensor's power: only Shabbos and Yom Tov decide
  selfT[c] = now();
  let sp = { id: c, on: on };
  if (SN[c] && on) { sp.toggle_after = sensT(); RN[c] = now(); }   // goes off by itself if this script stops
  call("Switch.Set", sp);
  print("Switch " + c + " -> " + (on ? "ON" : "OFF") + "  " + reason);
  logHist(c, on, reason);
}
function logHist(c, on, reason) {
  if (!HS[c]) HS[c] = [];
  HS[c].push([now(), on ? 1 : 0, reason.slice(0, 40)]);
  while (HS[c].length > HIST_MAX) dropOldest(c);
  while (HS[c].length > 1 && JSON.stringify(HS[c]).length > KVS_MAX) dropOldest(c);
  call("KVS.Set", { key: kk("zmanim_hist", c), value: JSON.stringify(HS[c]) });
}

// --- log relay changes made by anything other than this script (schedules, app, wall switch) ---
function tok(s) {
  let p = [], cur = "";
  for (let i = 0; i <= s.length; i++) {
    let ch = i < s.length ? s.charAt(i) : " ";
    if (ch === " ") { if (cur.length) p.push(cur); cur = ""; } else cur += ch;
  }
  return p;
}
Shelly.addStatusHandler(function (e) {
  if (!e.component || e.component.indexOf("switch:") !== 0 || !e.delta || (e.delta.output !== true && e.delta.output !== false)) return;
  let c = num(e.component.slice(7));
  if (!has(CH, c)) return;
  let t = now();
  if (SN[c]) { if (e.delta.output) PW[c] = LO[c] = t; sens(c); return; }
  if (!t || t - (selfT[c] || 0) < 5) return;
  pressEnd(c);                                // a schedule, the app etc. switched it: a running press timer no longer applies
  let on = e.delta.output, src = e.delta.source || "";
  call("Schedule.List", {}, function (r) {
    let s = t + offsetSec, hh = Math.floor((s % 86400) / 3600), mm = Math.floor((s % 3600) / 60), label = "";
    let jobs = (r && r.jobs) || [];
    for (let i = 0; i < jobs.length && !label; i++) {
      let p = tok(jobs[i].timespec || "");
      if (!jobs[i].enable || p.length < 3 || num(p[1]) !== mm || num(p[2]) !== hh) continue;
      let cl = jobs[i].calls && jobs[i].calls[0];
      if (cl && cl.params && typeof cl.params.id === "number" && cl.params.id !== c) continue;
      label = "Schedule " + pad(hh) + ":" + pad(mm);
    }
    logHist(c, on, label || ("Manual" + (src ? " (" + src + ")" : "")));
  });
});

// --- the input (push button / wall switch), set up on the web page ---
// The web page sets the input to Detached, so a press only does what this script decides.
// KVS "zmanim_in" (per relay): "e,s"  e = 1 use presses, s = 1 not on Shabbos/Yom Tov
// KVS "zmanim_ia" (per relay): what a press does now - written by the schedule that ran last
//   (time schedules: a second call in the schedule; zman schedules: this script)
//   "" = press does nothing, or "a1,m1,s2,a2,m2": first press a1 on/off for m1 minutes (0 = until the next schedule);
//   second press while that timer runs: s2 = 0 nothing, 1 = a2 for m2 minutes
//   v9.1: m = 9999 is "until room empty" (see the occupancy sensor below). The page may add a 6th part, the time of
//   the schedule, so that two schedules with the same rule can be told apart
let PT = {};   // per relay: running press timer {h, base: state before the first press, r: rule}, or oc: waiting for an empty room
function pressRule(s) {
  if (!s) return null;
  let p = [], c = 0;
  for (let i = 0; i < 5; i++) { let q = s.indexOf(",", c); if (q < 0) q = s.length; p.push(num(s.slice(c, q))); c = q + 1; }
  return p;
}
function ocKeep(c, v) { call("KVS.Set", { key: kk("zmanim_iw", c), value: v }); }   // a press that waits for an empty room outlives a power cut
function pressEnd(c) { if (PT[c]) { if (PT[c].r === "t") TX[c] = "x"; if (PT[c].oc) ocKeep(c, ""); else Timer.clear(PT[c].h); } PT[c] = null; }
function pressBack(c, why) {                  // the press is over: back to how it was before the first press
  let p = PT[c]; PT[c] = null;
  if (!p) return;
  if (p.r === "t") TX[c] = why;
  if (p.oc) ocKeep(c, "");
  call("KVS.Get", { key: kk("zmanim_ia", c) }, function (r, e) {
    if (p.r !== "t" && ((e === 0 && r && r.value) || "") !== p.r) return;   // a schedule has run since: leave it
    setOut(c, p.base, why);
  });
}
function pressAct(c, on, mins, base, rs, why) {
  let oc = mins === 9999;
  if (oc && holyNow) { print("Input " + c + ": the sensor is off on Shabbos/Yom Tov"); return; }
  pressEnd(c);
  setOut(c, on, why + (oc ? " (until room empty)" : mins ? " (" + mins + " min)" : ""));
  if (!mins) return;                          // until the next schedule
  if (!oc) { PT[c] = { base: base, r: rs, h: Timer.set(mins * 60000, false, function () { pressBack(c, "Input timer ended"); }) }; return; }
  ocKeep(c, (base ? "1" : "0") + rs);
  ocStart(c, base, rs);
}
function ocStart(c, base, rs) {
  let t = now(), p = PT[c] = { base: base, r: rs, oc: true, st: t, ok: t, em: 10, mx: 120, u: "" };
  call("KVS.Get", { key: kk("zmanim_io", c) }, function (r, e) {
    if (e !== 0 || !r || !r.value) return;    // no sensor (any more): the longest time decides
    try { let a = JSON.parse(r.value); p.em = a[3]; p.mx = a[4]; p.u = "http://" + a[0] + "/script/" + a[1] + "/occ?" + a[2]; } catch (x) { }
  });
}

// --- occupancy sensor (v9.1). Its own Shelly: the output powers the sensor, the input reads it. An output is a sensor
// when KVS "zmanim_kinds" says so: {"0":"sensor"}. Powered all the time, but not on Shabbos and Yom Tov, and not while the
// times aren't known. It never switches a light on. The lights ask it, every 30 s, while a press waits for an empty room:
// KVS "zmanim_io" (per relay of a light): [address, script id, output, minutes empty, longest minutes without an answer]
// v9.2: the same by text message. The website asks with Script.Eval, the script waits for the empty room as after a press (rule "t")
let TX = {};   // per relay: how the last one ended: the reason, or "x" = a press or a schedule took over
function txOcc(c, on, base, why) {
  if (!chOk(c) || SN[c] || holyNow) return 0;
  pressEnd(c); TX[c] = ""; selfT[c] = now(); logHist(c, on, why);
  ocKeep(c, (base ? "1" : "0") + "t"); ocStart(c, base, "t");
  return 1;
}
function txSt(c) { let p = PT[c]; return p && p.r === "t" ? "w" : TX[c] || ""; }        // "w" = still waiting
function txBase(c, b) {                       // a schedule would have switched it meanwhile: how it goes back
  let p = PT[c];
  if (!p || p.r !== "t" || p.base === b) return 0;
  p.base = b; ocKeep(c, (b ? "1" : "0") + "t");
  return 1;
}
let SN = {};   // per relay: true = a sensor
let PW = {};   // when its power came on; it isn't listened to for a minute
let RN = {};   // when its power was last renewed (toggle_after)
let LO = {};   // when somebody was last seen
function loadSens() {
  call("KVS.Get", { key: "zmanim_kinds" }, function (r, e) {
    let k = {};
    if (e === 0 && r && r.value) { try { k = JSON.parse(r.value); } catch (x) { } }
    for (let i = 0; i < CH.length; i++) { SN[CH[i]] = k["" + CH[i]] === "sensor"; if (SN[CH[i]]) pressEnd(CH[i]); }
    occTick();
  });
}
function loadWait(c) {                        // after a restart: was a press waiting for an empty room?
  call("KVS.Get", { key: kk("zmanim_iw", c) }, function (r, e) {
    let v = (e === 0 && r && r.value) || "", st = Shelly.getComponentStatus("switch:" + c);
    if (v && !PT[c] && !SN[c] && st && st.output) ocStart(c, v.charAt(0) === "1", v.slice(1));
  });
}
function sensOk() {                           // may it have power? Only when the next candle lighting or Motzei is known
  let t = now(), f = false, h = false;
  if (!t || first || holyNow) return false;
  for (let i = 0; i < events.length; i++) if (events[i].kind) { if (due(events[i]) <= t) h = events[i].kind === 1; else f = true; }
  return f && !h;
}
function sensT() {                            // seconds of power at a time: 10 minutes, or until candle lighting
  let t = now(), m = 600;
  for (let i = 0; i < events.length; i++) { let d = due(events[i]) - t + 1; if (events[i].kind === 1 && d > 0 && d < m) m = d; }
  return m;
}
function sens(c) {
  let on = sensOk(), st = Shelly.getComponentStatus("switch:" + c);
  if (!st) return;
  if (!!st.output === on) {
    if (on && now() - (RN[c] || 0) >= 240) { RN[c] = now(); call("Switch.Set", { id: c, on: true, toggle_after: sensT() }); }
    return;
  }
  setOut(c, on, on ? "Sensor on" : holyNow ? "Sensor off, Shabbos / Yom Tov" : "Sensor off, times not known");
}
function occ(c) {                             // seconds since somebody was seen: 0 = somebody is there, -1 = can't tell
  let t = now(), s = Shelly.getComponentStatus("switch:" + c), i = Shelly.getComponentStatus("input:" + c);
  if (!SN[c] || !s || !s.output || !i || !sensOk() || t - (PW[c] || 0) < 60) return -1;
  if (i.state === true || !LO[c]) LO[c] = t;
  return i.state === true ? 0 : i.state === false ? t - LO[c] : -1;
}
function occTick() {
  let t = now();
  for (let i = 0; i < CH.length; i++) {
    let c = CH[i], p = PT[c];
    if (SN[c]) sens(c);
    else if (t && p && p.oc) {
      if (!p.ok) p.st = p.ok = t;             // the clock wasn't set yet when it began
      if (holyNow) pressBack(c, "Shabbos / Yom Tov");
      else if (t - p.ok >= p.mx * 60) pressBack(c, "Sensor doesn't answer");
      else if (p.u) occAsk(c, p);
    }
  }
}
function occAsk(c, p) {
  call("HTTP.GET", { url: p.u, timeout: 5 }, function (r, e) {
    if (PT[c] !== p || e !== 0 || !r || r.code !== 200 || !r.body) return;
    let s = toInt(r.body), t = now();
    if (s === null || s < 0) return;
    p.ok = t;
    if (t - p.st < s) s = t - p.st;           // empty before the press doesn't count
    if (s >= p.em * 60) pressBack(c, "Room empty");
  });
}
HTTPServer.registerEndpoint("occ", function (req, res) {
  let c = toInt(req.query || "0");
  res.code = 200; res.body = "" + (chOk(c) ? occ(c) : -1); res.send();
});
function onPress(c) {
  let st = Shelly.getComponentStatus("switch:" + c), cur = !!(st && st.output);
  if (!now()) { pressEnd(c); setOut(c, !cur, "Input (clock not set)"); return; }   // time unknown: just toggle
  call("KVS.Get", { key: kk("zmanim_in", c) }, function (r, e) {
    let v = (e === 0 && r && r.value) || "";
    if (v.charAt(0) !== "1") { print("Input " + c + ": off on the web page"); return; }
    if (v.charAt(2) === "1" && holyNow) { print("Input " + c + ": not on Shabbos/Yom Tov"); return; }
    call("KVS.Get", { key: kk("zmanim_ia", c) }, function (r2, e2) {
      let rs = (e2 === 0 && r2 && r2.value) || "", p = pressRule(rs), t = PT[c];
      if (!p) { print("Input " + c + ": not active now"); return; }
      if (t && t.r === rs) {                  // second press while the first press's timer runs
        if (p[2]) pressAct(c, p[3] === 1, p[4], t.base, rs, "Input, 2nd press");
        else print("Input " + c + ": 2nd press does nothing");
      } else pressAct(c, p[0] === 1, p[1], t && t.r === "t" ? t.base : cur, rs, "Input");
    });
  });
}
Shelly.addEventHandler(function (e) {        // button-type input
  if (!e || !e.component || e.component.indexOf("input:") !== 0 || !e.info || e.info.event !== "single_push") return;
  let c = num(e.component.slice(6));
  if (has(CH, c) && !SN[c]) onPress(c);
});
Shelly.addStatusHandler(function (e) {       // switch-type input: every flick counts as a press
  if (!e || !e.component || e.component.indexOf("input:") !== 0 || !e.delta || (e.delta.state !== true && e.delta.state !== false)) return;
  let c = num(e.component.slice(6));
  if (SN[c]) LO[c] = now();                   // somebody came, or the last one left
  else if (has(CH, c)) onPress(c);
});
function zmIa(c, ia) {                        // a zman schedule ran: its press rule applies from now
  pressEnd(c);
  call("KVS.Set", { key: kk("zmanim_ia", c), value: ia || "" });
}

function status() { print(JSON.stringify(apiData())); }

let DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
function fmtShort(t) {
  let s = t + offsetSec, d = Math.floor(s / 86400), r = s - d * 86400, f = ymd(d);
  return DAYS[(d + 4) % 7] + " " + f.slice(8, 10) + "/" + f.slice(5, 7) + " " +
         pad(Math.floor(r / 3600)) + ":" + pad(Math.floor((r % 3600) / 60));
}



// --- local web UI ---
function apiData(c) {
  let n = now(), st = Shelly.getComponentStatus("switch:" + c);
  let h = CFG.holy;
  let d = { now: n ? fmtShort(n) : "clock not set", relay: !!(st && st.output), next: [], hist: [],
            cfg: { c: h.candleMins, hm: h.havMode, g: h.geo, rt: h.rtMins, il: h.israel, ps: h.pauseSchedules, l: CFG.loc }, paused: paused };
  d.ts = n; d.off = offsetSec; d.holy = false; d.yt = false; d.made = made; d.ch = c; d.chs = []; d.v = 93; d.yd = YD;   // v8.5: input presses, v8.6: temperature set-points, v8.8: skip = Yom Tov only (yt), v8.9: "Motzei" instead of "Havdalah", v9.1: occupancy sensor (sn: seconds empty, power allowed, holy; wt: a press waits for an empty room), v9.2: "until room empty" by text (txOcc), a sensor's power runs out by itself, v9.3: Yom Tov schedules (yd: the Erev and Yom Tov days around now)
  for (let i = 0; i < CH.length; i++) {
    let k = Shelly.getComponentConfig("switch:" + CH[i]);
    d.chs.push([CH[i], (k && k.name) || ""]);
  }
  for (let i = 0; i < events.length; i++) {
    if (events[i].wd !== undefined || (events[i].ch !== undefined && events[i].ch !== c)) continue;
    if (events[i].t > n) d.next.push([fmtShort(events[i].t), events[i].on, events[i].why, events[i].t, events[i].kind || 0, events[i].sp, events[i].yt ? 1 : 0]);
    else if (events[i].kind) { d.holy = events[i].kind === 1; d.yt = !!events[i].yt; }
  }
  if (SN[c]) d.sn = [occ(c), sensOk() ? 1 : 0, holyNow ? 1 : 0];
  if (PT[c] && PT[c].oc) d.wt = 1;
  let hs = HS[c] || [];
  for (let i = hs.length - 1; i >= 0; i--)
    d.hist.push([fmtShort(hs[i][0]), hs[i][1] === 1, why(hs[i]), hs[i][0]]);   // raw time: the page shows it in local time
  return d;
}

// --- settings (persisted in KVS "zmanim_cfg") ---
function qv(q, k) {
  let s = "&" + q + "&", p = s.indexOf("&" + k + "=");
  if (p < 0) return null;
  p += k.length + 2;
  return s.slice(p, s.indexOf("&", p));
}
function toInt(s) {
  if (s === null || !s.length) return null;
  let neg = s.charAt(0) === "-", i = neg ? 1 : 0, v = 0;
  if (i >= s.length) return null;
  for (; i < s.length; i++) { let c = s.charCodeAt(i) - 48; if (c < 0 || c > 9) return null; v = v * 10 + c; }
  return neg ? -v : v;
}
function applyCfg(o) {
  let h = CFG.holy;
  h.candleMins = o.c;
  if (typeof o.hm === "number") { h.havMode = o.hm; h.geo = o.g; h.rtMins = o.rt; }
  else if (typeof o.h === "number") {          // settings saved by v8.2: h = minutes after sunset, 0 = 8.5 deg
    if (o.h >= 72) { h.havMode = 1; h.geo = 0; h.rtMins = o.h; }
    else { h.havMode = 0; h.geo = o.h > 0 ? o.h : 0; }
  }
  h.israel = !!o.il; h.pauseSchedules = !!o.ps;
  if (typeof o.l === "string" && o.l.length) CFG.loc = o.l;   // times file: times/<l>.csv
}
function locOk(s) {
  if (s === null || !s.length || s.length > 30) return false;
  for (let i = 0; i < s.length; i++) {          // a-z 0-9 - _  (char codes: the Shelly can't compare strings with < >)
    let c = s.charCodeAt(i);
    if (!((c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 45 || c === 95)) return false;
  }
  return true;
}
function okGeo(g) { return g === 0 || g === 1 || g === 2 || g === 42 || g === 50 || g === 60; }
function setCfg(q) {
  let o = { c: toInt(qv(q, "c")), hm: toInt(qv(q, "hm")), g: toInt(qv(q, "g")), rt: toInt(qv(q, "rt")),
            il: toInt(qv(q, "il")) === 1, ps: toInt(qv(q, "ps")) === 1 };
  if (o.hm === null) {                          // older page: h = minutes after sunset, 0 = 8.5 deg
    let hh = toInt(qv(q, "h"));
    if (hh === null) return "Motzei setting missing";
    if (hh >= 72) { o.hm = 1; o.g = 0; o.rt = hh; } else { o.hm = 0; o.g = hh; o.rt = CFG.holy.rtMins; }
  }
  if (o.c === null || o.c < 0 || o.c > 60) return "Candle lighting must be 0-60";
  if (o.hm !== 0 && o.hm !== 1 && o.hm !== 2) return "Motzei must be Geonim or Rabbeinu Tam";
  if (o.g === null || !okGeo(o.g)) return "Geonim setting not valid";
  if (o.rt === null || o.rt < 60 || o.rt > 120) return "Rabbeinu Tam must be 60-120 minutes";
  let l = qv(q, "l");
  if (l !== null) { if (!locOk(l)) return "Location name not valid"; o.l = l; }
  else o.l = CFG.loc;
  applyCfg(o);
  call("KVS.Set", { key: "zmanim_cfg", value: JSON.stringify(o) });
  schedRefresh(500);
  print("Settings saved: " + JSON.stringify(o));
  return "Saved - reloading times...";
}

// called by the web page via Script.Eval - returns JSON text
function webCmd(q) {
  let msg = "", c = toInt(qv(q, "ch"));
  if (!chOk(c)) c = CH[0];
  if (qv(q, "set") === "1") msg = setCfg(q);
  else if (q.indexOf("cmd=on") >= 0) setOut(c, true, "Manual (web page)");
  else if (q.indexOf("cmd=off") >= 0) setOut(c, false, "Manual (web page)");
  else if (q.indexOf("cmd=sens") >= 0) loadSens();
  else if (q.indexOf("cmd=refresh") >= 0) schedRefresh(100);
  else if (q.indexOf("cmd=clear") >= 0) { HS[c] = []; call("KVS.Set", { key: kk("zmanim_hist", c), value: "[]" }); }
  let d = apiData(c);
  if (msg) d.msg = msg;
  return JSON.stringify(d);
}

function httpRaw(url, cb) {
  // start the request from a fresh timer: on the Pro 1 a request made deep inside other callbacks
  // fails with "Malformed JSON request" (its engine runs out of call depth)
  Timer.set(20, false, function () {
  call("HTTP.GET", { url: url, timeout: 20 }, function (res, err, msg) {
    if (err !== 0 || !res || res.code !== 200) { print("HTTP fail: " + err + " " + msg); cb(null); return; }
    let b = res.body; res = null;
    // continue from a fresh timer callback: keeps the call stack shallow
    // (the Pro 1 overflowed its stack parsing inside the nested HTTP callback)
    Timer.set(10, false, function () { cb(b); b = null; });
  });
  });
}


// --- schedule cache (KVS) so a reboot while Hebcal is unreachable still works ---
// Format: [offsetSec, baseUnix, (t-base)*2+on, ...]  - keeps last past event + upcoming ones
let savedSched = "";
function saveSched() {
  let n = now(), start = 0;
  for (let i = 0; i < events.length; i++) if (events[i].t <= n) start = i;
  for (let i = start; i >= 0; i--) if (events[i].kind && events[i].t <= n) { start = i; break; }   // v8.8: from the last candle lighting / Motzei, so a restart knows if it's Yom Tov
  if (!events.length) return;
  let base = events[start].t, a = ["v4", offsetSec, base];
  for (let i = start; i < events.length; i++) {
    if (JSON.stringify(a).length + 12 > KVS_MAX) break;
    let e = events[i];
    if (e.sp !== undefined) continue;          // set-points aren't cached (the thermo script keeps the last one)
    if (e.wd !== undefined) a.push((e.t - base) * 64 + (e.wd ? 16 : 32) + 14);   // v9.3: Yom Tov days begin / end
    else a.push((e.t - base) * 64 + (e.on === null ? (e.yt ? 1 : 2) : e.ch) * 16 + (e.on === null ? (e.kind || 0) : (e.ty || 0)) * 4 + (e.on === null ? 2 : (e.on ? 1 : 0)));
  }
  let str = JSON.stringify(a);
  if (str === savedSched) return;           // avoid needless flash writes
  savedSched = str;
  call("KVS.Set", { key: "zmanim_sched", value: str });
}

// --- pause the device's own schedules during Yom Tov ---
// v8.8: Yom Tov only, as on the PLC (Shabbos has the weekday buttons and candle lighting / Motzei schedules).
// From candle lighting (or Yom Tov night) that begins a Yom Tov day, until Motzei or until candle lighting
// for a Shabbos that isn't Yom Tov. Yom Tov that falls on Shabbos is Yom Tov.
let paused = [];   // schedule ids this script disabled (persisted)
call("KVS.Get", { key: "zmanim_paused" }, function (r, e) {
  if (e === 0 && r && r.value) { try { paused = JSON.parse(r.value); } catch (x) { } }
});
function savePaused() { call("KVS.Set", { key: "zmanim_paused", value: JSON.stringify(paused) }); }
// KVS "zmanim_skip": schedule ids ticked "Skip on Yom Tov" (made before v9.3), off from candle lighting to Motzei
// KVS "zmanim_wd" (v9.3): ids of weekday schedules, off on Erev Yom Tov and Yom Tov, from 00:00 to 24:00
let holyNow = false;   // Shabbos or Yom Tov (input presses)
let ytNow = false;     // Yom Tov (skipped schedules)
let wdNow = false;     // Erev Yom Tov or Yom Tov, by the date: only Yom Tov schedules run
function ids(key, cb) {
  call("KVS.Get", { key: key }, function (r, e) {
    let a = [];
    if (e === 0 && r && r.value) { try { a = JSON.parse(r.value); } catch (x) { } }
    cb(a);
  });
}
function pauseSchedules() {                   // every schedule as it should be now: paused or not
  ids("zmanim_skip", function (sk) { ids("zmanim_wd", function (wk) {
    if (!sk.length && !wk.length && !paused.length) return;
    call("Schedule.List", {}, function (r, e) {
      if (e !== 0 || !r || !r.jobs) { print("Schedule.List failed"); Timer.set(10000, false, pauseSchedules); return; }
      let p = [], ch = false;
      for (let i = 0; i < r.jobs.length; i++) {
        let j = r.jobs[i], off = (ytNow && has(sk, j.id)) || (wdNow && has(wk, j.id)), was = has(paused, j.id);
        if (off && (was || j.enable)) p.push(j.id);
        if (off ? !j.enable : !was) continue;
        call("Schedule.Update", { id: j.id, enable: !off });
        print((off ? "Paused schedule " : "Resumed schedule ") + j.id);
        ch = true;
      }
      if (ch || p.length !== paused.length) { paused = p; savePaused(); }
    });
  }); });
}
function holyAction(e) {
  if (e.wd !== undefined) wdNow = e.wd;
  else if (e.kind) { holyNow = e.kind === 1; ytNow = holyNow && !!e.yt; }
  else return;
  pauseSchedules();
}
function wdSet(t) {                           // is it Erev Yom Tov or Yom Tov now? By the last begin / end, or else the next one
  wdNow = false;
  for (let i = 0; i < events.length; i++) if (events[i].wd !== undefined) {
    if (due(events[i]) > t) { wdNow = !events[i].wd; return; }
    wdNow = events[i].wd;
  }
}

// temperature set-point for the thermo script (KVS thermo_sp<relay>, degrees x10) - zman schedules with "Set temperature"
// v8.8: the thermo script looks at it every 10 s, which could be after candle lighting: it is told to look at once
function setSp(c, v, why) { print("Set-point " + c + " -> " + v / 10 + " C  " + why); call("KVS.Set", { key: "thermo_sp" + c, value: "" + v }, thNow); }
let thB = false, thA = false;                   // busy telling it / again afterwards
function thNow() {
  if (thB) { thA = true; return; }
  thB = true;
  call("Script.List", {}, function (r, e) {     // whichever other running script has thermoCmd; none: nothing happens
    let l = (e === 0 && r && r.scripts) || [], n = 0;
    for (let i = 0; i < l.length; i++) {
      if (!l[i].running || l[i].id === Shelly.getCurrentScriptId()) continue;
      n++;
      call("Script.Eval", { id: l[i].id, code: 'typeof thermoCmd==="function"?(thermoCmd("reload"),1):0' }, function () { n--; if (!n) thEnd(); });
    }
    if (!n) thEnd();
  });
}
function thEnd() { thB = false; if (thA) { thA = false; thNow(); } }
function initRestore() {
  first = false;
  let n = now();
  wdSet(n);
  for (let k = 0; k < CH.length; k++) {
    let last = null;
    for (let i = 0; i < events.length; i++) if (due(events[i]) <= n && events[i].sp !== undefined && events[i].ch === CH[k]) last = events[i];
    if (last) setSp(CH[k], last.sp, "boot (" + last.why + ")");
  }
  for (let k = 0; k < CH.length; k++) {
    let last = null;
    for (let i = 0; i < events.length; i++) if (due(events[i]) <= n && events[i].on !== null && events[i].ch === CH[k]) last = events[i];
    if (CFG.restoreOnBoot && last) setOut(CH[k], last.on, "Boot restore (" + last.why + ")");
  }
  let lastHoly = null;
  for (let i = 0; i < events.length; i++) if (due(events[i]) <= n && events[i].kind) lastHoly = events[i];
  if (lastHoly) holyAction(lastHoly);
  else pauseSchedules();
  lastT = n;
  occTick();
}

let rTimer = null;
function schedRefresh(ms) {
  if (rTimer !== null) Timer.clear(rTimer);
  rTimer = Timer.set(ms, false, function () { rTimer = null; refresh(); });
}

function retry() {
  if (first) {
    call("KVS.Get", { key: "zmanim_sched" }, function (r, e) {
      if (!first || e !== 0 || !r || !r.value) return;
      let list = [];
      try {
        let a = JSON.parse(r.value);
        let v4 = a[0] === "v4";
        if (!v4 && a[0] !== "v3") return;
        offsetSec = a[1];
        for (let i = 3; i < a.length; i++)
          { let k = Math.floor(a[i] / 4) % 4, mk = a[i] % 4 === 2, m = v4 ? Math.floor(a[i] / 16) % 4 : 0, x = mk && k === 3;   // markers: k = kind, m = 1 Yom Tov begins, 2 not (0: saved before v8.8, not known: taken as Yom Tov, as it was then); switching events: k = timing side, m = relay
          list.push({ t: a[2] + Math.floor(a[i] / (v4 ? 64 : 16)), on: mk ? null : a[i] % 4 === 1,
                      kind: mk && !x ? k : 0, wd: x ? m === 1 : undefined, ty: mk ? (k === 2 ? 2 : 1) : k, yt: mk && k === 1 && m !== 2, ch: mk ? undefined : (v4 ? m : CH[0]), why: "cached schedule" }); }
      } catch (x) { return; }
      if (!list.length) return;
      events = list;
      savedSched = r.value;
      print("Hebcal unreachable - using cached schedule (" + events.length + " events):");
      listEvents();
      initRestore();
    });
  }
  schedRefresh(300000);
}

// Motzei up to 24 seconds past the minute -> that minute, otherwise the next minute
function r24(t) { let s = t % 60; return s <= 24 ? t - s : t - s + 60; }
function up60(t) { let s = t % 60; return s ? t - s + 60 : t; }
function havTime(f) {                           // f = parsed v2 line
  let h = CFG.holy, sun = f[1], g = h.geo;
  if (h.havMode === 2) {                        // London (Kedassia luach): 73 min (24-second rule), or 8.5 deg + 8 min rounded up if later
    if (!f[2]) return 0;
    let a = r24(sun + 4380), b = up60(f[2] + 480);
    return b > a ? b : a;
  }
  let gt = g >= 42 ? sun + g * 60 : f[2 + g];    // Geonim: minutes after sunset, or 8.5 / 7.08 / 6 degrees
  if (!gt) return 0;
  gt = r24(gt);
  if (h.havMode !== 1) return g === 0 ? up60(f[2]) : gt;   // v9.0: Geonim (8.5 deg) is never early, as on the PLC
  let rt = r24(sun + h.rtMins * 60);
  return rt < gt + 480 ? gt + 480 : rt;         // Rabbeinu Tam: at least 8 minutes after the Geonim
}

function refresh() {
  let t = now();
  if (!t) { schedRefresh(10000); return; } // wait for NTP
  let today = Math.floor((t + offsetSec) / 86400);
  let list = [];

  let R = {}, Y = {}, yd = [], ye = 0;         // zman schedules and Yom Tov schedules per relay, Yom Tov days, end of the last one
  function doRules(next, i) {
    i = i || 0;
    if (i >= CH.length) { next(); return; }
    let c = CH[i];
    ids(kk("zmanim_rules", c), function (a) { R[c] = a; ids(kk("zmanim_yt", c), function (b) { Y[c] = b; doRules(next, i + 1); }); });
  }
  // v9.3: a day of the times file, type 3: 3,0,0,0,0,clocks (1 = forward, 2 = back),part,holiday,00:00 that day,name
  //   part 1 = Erev, 2 = 1st day, 3 = 2nd day; holiday 1 Pesach, 2 Shvii, 3 Shavuos, 4 RH, 5 YK, 6 Sukkos, 7 Shmini Atzeres
  // KVS "zmanim_yt" (per relay): [[minutes after 00:00, part, holidays (bit 0 = Pesach .. bit 6), on 1/0, enabled 1/0, press rule, set-point x10], ...]
  function ytDay(f, memo, lo, hi) {
    let m = f[8], z = f[5] === 1 ? -3600 : f[5] === 2 ? 3600 : 0;
    if (m < t - 432000 || m > hi) return;
    yd.push([m, f[6], f[7]]);
    if (m !== ye) { if (ye) list.push({ t: ye, on: null, wd: false, ty: 1, why: "End of Yom Tov" }); list.push({ t: m, on: null, wd: true, ty: 1, why: memo }); }
    ye = m + 86400 + z;
    for (let ci = 0; ci < CH.length; ci++) {
      let c = CH[ci], a = Y[c];
      for (let k = 0; k < a.length; k++) {
        let r = a[k], u = m + r[0] * 60 + (r[0] >= 120 ? z : 0);
        if (!r[4] || r[1] !== f[6] || !(r[2] & (1 << (f[7] - 1))) || u < lo) continue;
        let q = { t: u, on: null, kind: 0, ch: c, why: memo };
        if (typeof r[6] === "number") q.sp = r[6]; else { q.on = r[3] === 1; q.ia = r[5] || ""; }
        list.push(q);
      }
    }
  }
  // times file v2 (plain text, one event per line): type,sunset,tz85,tz708,tz6,mode,shab,yt,first,memo
  // exact unix seconds - see tools/make-times.mjs. Rounding rules:
  //   sunset and candle lighting: seconds dropped; Motzei: up to 24 seconds -> that minute, otherwise the next minute
  function doHoly(next) {
    let h = CFG.holy;
    if (!h.enabled) { next(); return; }
    let url = "https://raw.githubusercontent.com/" + CFG.gh + "/main/times/" + CFG.loc + ".v2.csv";
    httpRaw(url, function (b) {
      if (!b || b.indexOf("#zmanim v2") !== 0) { print("Times file missing or invalid"); retry(); return; }
      let p = b.indexOf("made="), lo = t - 86400, hi = t + 8 * 86400;
      made = num(b.slice(p + 5, b.indexOf(",", p)));
      let pos = b.indexOf("\n") + 1;
      while (pos > 0 && pos < b.length) {
        let e = b.indexOf("\n", pos); if (e < 0) e = b.length;
        let f = [], c = pos;
        for (let k = 0; k < 9; k++) { let q = b.indexOf(",", c); f.push(num(b.slice(c, q))); c = q + 1; }
        let memo = b.slice(c, e);
        pos = e + 1;
        if (f[0] === 3) { ytDay(f, memo, lo, hi); continue; }
        let type = f[0], mode = f[5], shab = f[6] === 1, ytd = f[7] === 1, firstN = f[8] === 1;
        // candle lighting: sunset minus N. Second night of Yom Tov / Yom Tov after Shabbos: no candle lighting time,
        // the Motzei time of the day that's ending is used ("Yom Tov night"). Motzei: per Motzei setting.
        let t0 = (type === 1 && mode === 0) ? f[1] - f[1] % 60 - h.candleMins * 60 : havTime(f);
        if (!t0 || t0 < lo - 14400 || t0 > hi) continue;   // v8.8: 4 hours more, as candle lighting to Motzei is longer than a day
        let name = type === 2 ? "Motzei" : (mode === 0 ? "Candle lighting" : "Yom Tov night");
        let ty = (type === 1 && mode === 0) ? 1 : 2;   // 1 = never late (candle lighting), 2 = never early (tzeis)
        // marker: drives the schedule pause/resume and shows the zman in Next
        list.push({ t: t0, on: null, why: name + (memo ? " - " + memo : ""), kind: type, ty: ty, yt: type === 1 && ytd });
        if (t0 < lo) continue;
        for (let ci = 0; ci < CH.length; ci++) {
          let rules = R[CH[ci]];
          for (let k = 0; k < rules.length; k++) {
            let r = rules[k];
            if (r[0] !== type || !r[4]) continue;
            if ((r[3] === 1 && !shab) || (r[3] === 2 && !ytd) || (r[3] === 3 && !firstN)) continue;
            let w = name + (r[1] ? (r[1] > 0 ? " +" : " ") + r[1] + "m" : "") + (memo ? " - " + memo : "");
            if (typeof r[6] === "number") list.push({ t: t0 + r[1] * 60, on: null, kind: 0, ty: ty, ch: CH[ci], sp: r[6], why: w });   // temperature set-point
            else list.push({ t: t0 + r[1] * 60, on: r[2] === 1, kind: 0, ty: ty, ch: CH[ci], ia: r[5] || "", why: w });
          }
        }
      }
      b = null;
      if (ye) list.push({ t: ye, on: null, wd: false, ty: 1, why: "End of Yom Tov" });
      YD = yd;
      next();
    });
  }

  doRules(function () { doHoly(function () {
      sortByT(list);
      events = list;
      print("Loaded " + events.length + " events:");
      listEvents();
      if (first) initRestore(); else { wdSet(now()); pauseSchedules(); }
      saveSched();
      schedRefresh(CFG.refreshHrs * 3600000);
  }); });
}

// --- web page shell (the real page code loads from GitHub Pages) ---
let devName = (function () { let d = Shelly.getDeviceInfo(); return (d && (d.name || d.id)) || "Zmanim relay"; })();
HTTPServer.registerEndpoint("ui", function (req, res) {
  // GitHub Pages: https://<user>.github.io/<repo>/  (?v= stops browsers using a stale copy)
  let sl = CFG.gh.indexOf("/");
  let cdn = "https://" + CFG.gh.slice(0, sl) + ".github.io/" + CFG.gh.slice(sl + 1) + "/zmanim.";
  let v = "?v=" + now();
  res.code = 200;
  res.headers = [["Content-Type", "text/html"], ["Cache-Control", "no-store"]];
  res.body = '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Zmanim</title><link rel="stylesheet" href="' + cdn + 'css' + v + '"></head><body><main id="app">Loading... (needs internet to load the page files from ' +
    CFG.gh + ')</main><script>var CORE=' + Shelly.getCurrentScriptId() + ',SW=' + CH[0] + ',NM=' + JSON.stringify(devName) + ',PEERS=' + JSON.stringify(CFG.peers) + ';</script><script src="' + cdn + 'js' + v + '"></script></body></html>';
  res.send();
});

// v8.7: switching to the second, with a safe side. Candle lighting (and anything set from it, + or -) is done
// 2 s early, never late; Motzei and Yom Tov night (tzeis) 1 s late, never early. Time schedules: on the second.
function due(e) { return e.ty === 1 ? e.t - 2 : (e.ty === 2 ? e.t + 1 : e.t); }
let ET = null;                                  // one-shot timer for the next event
function tick() {
  let t = now();
  if (!t || first) { occTick(); return; }
  if (ET !== null) { Timer.clear(ET); ET = null; }
  for (let i = 0; i < events.length; i++) {
    if (due(events[i]) > lastT && due(events[i]) <= t) { if (events[i].on !== null) { setOut(events[i].ch, events[i].on, events[i].why); zmIa(events[i].ch, events[i].ia); } if (events[i].sp !== undefined) setSp(events[i].ch, events[i].sp, events[i].why); holyAction(events[i]); }
  }
  lastT = t;
  occTick();
  let nx = 0;                                   // the next event within 35 s: a timer for its exact second
  for (let i = 0; i < events.length; i++) { let d = due(events[i]); if (d > t && (!nx || d < nx)) nx = d; }
  if (nx && nx - t <= 35) {
    ET = Timer.set((nx - t) * 1000 + 50, false, function () { ET = null; tick(); });
    if (ET === null) {                          // no timer free: candle lighting goes now (early, allowed),
      for (let i = 0; i < events.length; i++)   // Motzei waits for the next check (late, allowed)
        if (events[i].ty === 1 && due(events[i]) > lastT && due(events[i]) <= nx) { lastT = nx; tick2(t, nx); occTick(); break; }
    }
  }
}
function tick2(t, upto) {                       // run everything due up to 'upto' now (only candle-side events end here)
  for (let i = 0; i < events.length; i++) {
    let e = events[i], d = due(e);
    if (d > t && d <= upto) { if (e.on !== null) { setOut(e.ch, e.on, e.why); zmIa(e.ch, e.ia); } if (e.sp !== undefined) setSp(e.ch, e.sp, e.why); holyAction(e); }
  }
}

loadSens();
for (let i = 0; i < CH.length; i++) loadWait(CH[i]);
call("KVS.Get", { key: "zmanim_cfg" }, function (r, e) {
  if (e === 0 && r && r.value) {
    try { applyCfg(JSON.parse(r.value)); print("Settings loaded: " + r.value); } catch (x) { }
  }
  refresh();
});
Timer.set(30000, true, tick);
