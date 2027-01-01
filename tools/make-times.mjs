// Builds times/<id>.csv (v1, for script v8.2) and times/<id>.v2.csv (v2, for script v8.3+) for each entry in
// locations.json, using Hebcal's own library (@hebcal/core).
//
// v2 file: exact times in unix seconds (not rounded); each Shelly applies its own rounding rules and settings.
//   #zmanim v2,made=<unix>,loc=<id>
//   type,sunset,tz85,tz708,tz6,mode,shab,yt,first,memo
//     tz85 / tz708 / tz6   nightfall with the sun 8.5 / 7.08 / 6 degrees below the horizon (0 if it doesn't happen)
//     other fields as in v1 below
//   and one line for each Erev Yom Tov and Yom Tov day (script v9.3; older scripts pass over them, as their times are 0):
//   3,0,0,0,0,clocks,part,holiday,midnight,name
//     clocks    0, or 1 = the clocks go forward that day, 2 = back
//     part      1 = Erev, 2 = 1st day, 3 = 2nd day
//     holiday   1 Pesach, 2 Shvii shel Pesach, 3 Shavuos, 4 Rosh Hashana, 5 Yom Kippur, 6 Sukkos, 7 Shmini Atzeres (as on the PLC)
//     midnight  00:00 local time, unix seconds
// Runs daily on GitHub Actions. The Shellys read these files; they apply their own candle/havdalah minutes.
//
// File format (plain ASCII, one event per line):
//   #zmanim v1,made=<unix>,loc=<id>
//   type,sunset,tzeit,mode,shab,yt,first,memo
//     type   1 = candle lighting, 2 = havdalah
//     sunset that civil day's sunset, unix seconds, rounded to the minute (as Hebcal rounds)
//     tzeit  that day's tzeit 8.5 deg, unix seconds, rounded to the minute
//     mode   0 = candle lighting is "sunset minus N"; 1 = it is at nightfall (2nd night Yom Tov / after Shabbos)
//     shab   1 = for candles: tomorrow is Shabbos; for havdalah: today is Shabbos
//     yt     1 = for candles: tomorrow is Yom Tov; for havdalah: today is Yom Tov
//     first  1 = candles on a weekday evening (not lit at nightfall)
//     memo   ASCII name, e.g. "Shabbat", "Sukkot I"
import { HebrewCalendar, HDate, Location, Zmanim, flags } from '@hebcal/core';
import { readFileSync, writeFileSync, mkdirSync } from 'fs';

const DAYS_BACK = 1, DAYS_AHEAD = 35;
const locs = JSON.parse(readFileSync(new URL('../locations.json', import.meta.url)));
// Locations removed in Dec 2026. A Shelly still set to one of these ids (or on an older script, where "london" is the
// default) keeps getting times: those of the location that replaced it.
const REPLACED = { 'london': 'london_precise', 'new-london-test': 'london_precise' };
for (const id of Object.keys(REPLACED)) {
  const to = locs.find((L) => L.id === REPLACED[id]);
  if (to && !locs.some((L) => L.id === id)) locs.push({ ...to, id });
}
mkdirSync(new URL('../times/', import.meta.url), { recursive: true });

const unix = (d) => Math.round(d.getTime() / 1000);
const ymd = (d) => d.toISOString().slice(0, 10);
const ascii = (s) => String(s).replace(/[^\x20-\x7E]/g, '').replace(/,/g, ' ').trim();

// Hebrew month (Nisan = 1), day -> part, holiday, name
const YT = [[1, 14, 1, 1, 'Erev Pesach'], [1, 15, 2, 1, 'Pesach 1st day'], [1, 16, 3, 1, 'Pesach 2nd day'],
  [1, 20, 1, 2, 'Erev Shvii shel Pesach'], [1, 21, 2, 2, 'Shvii shel Pesach'], [1, 22, 3, 2, 'Acharon shel Pesach'],
  [3, 5, 1, 3, 'Erev Shavuos'], [3, 6, 2, 3, 'Shavuos 1st day'], [3, 7, 3, 3, 'Shavuos 2nd day'],
  [6, 29, 1, 4, 'Erev Rosh Hashana'], [7, 1, 2, 4, 'Rosh Hashana 1st day'], [7, 2, 3, 4, 'Rosh Hashana 2nd day'],
  [7, 9, 1, 5, 'Erev Yom Kippur'], [7, 10, 2, 5, 'Yom Kippur'],
  [7, 14, 1, 6, 'Erev Sukkos'], [7, 15, 2, 6, 'Sukkos 1st day'], [7, 16, 3, 6, 'Sukkos 2nd day'],
  [7, 21, 1, 7, 'Hoshana Rabba'], [7, 22, 2, 7, 'Shmini Atzeres'], [7, 23, 3, 7, 'Simchas Torah']];
function midnight(y, m, d, tz) {                         // 00:00 local time of a civil date, unix seconds
  const u = Date.UTC(y, m, d) / 1000, f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
  const off = (t) => { const p = {}; for (const x of f.formatToParts(new Date(t * 1000))) p[x.type] = +x.value; return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) / 1000 - t; };
  return u - off(u - off(u));
}

for (const L of locs) {
  const loc = new Location(L.lat, L.lon, false, L.tz, L.name || L.id, 'XX');
  const today = process.env.TODAY ? new Date(process.env.TODAY) : new Date();   // TODAY=2026-09-20 for testing
  const start = new Date(today.getTime() - DAYS_BACK * 86400e3);
  const end = new Date(today.getTime() + DAYS_AHEAD * 86400e3);
  // candleLightingMins / havdalahMins here only decide WHICH evenings have events and whether they are at nightfall;
  // the actual minutes are applied on each Shelly from its own settings.
  const evs = HebrewCalendar.calendar({
    start, end, location: loc, il: false, candlelighting: true,
    candleLightingMins: 18, havdalahDeg: 8.5,
    noMinorFast: true, noModern: true, noRoshChodesh: true, noSpecialShabbat: true,
  });
  // Yom Tov days (civil dates of Hebcal CHAG holiday events)
  const yt = new Set(evs.filter(e => e.getDesc() !== 'Candle lighting' && e.getDesc() !== 'Havdalah' && (e.getFlags() & flags.CHAG))
    .map(e => ymd(e.getDate().greg())));
  const name = {};
  for (const e of evs) {
    if (e.getDesc() === 'Candle lighting' || e.getDesc() === 'Havdalah') continue;
    if (e.getFlags() & flags.CHAG) name[ymd(e.getDate().greg())] = ascii(e.render('en'));
  }
  const lines = [`#zmanim v1,made=${unix(today)},loc=${L.id}`];
  const lines2 = [`#zmanim v2,made=${unix(today)},loc=${L.id}`];
  const exact = (d) => (d instanceof Date && !isNaN(d.getTime())) ? Math.floor(d.getTime() / 1000) : 0;
  for (const e of evs) {
    const desc = e.getDesc();
    if (desc !== 'Candle lighting' && desc !== 'Havdalah') continue;
    const g = e.getDate().greg();                        // civil date of the event
    const d = ymd(g);
    const z = new Zmanim(loc, g, false);
    const sunset = Zmanim.roundTime(z.sunset());
    const tzeit = Zmanim.roundTime(z.tzeit(8.5));
    const wd = g.getDay();
    const next = new Date(g.getTime() + 86400e3), nd = ymd(next);
    let row;
    if (desc === 'Candle lighting') {
      const mode = e.eventTime.getTime() > z.sunset().getTime() ? 1 : 0;
      const shab = next.getDay() === 6 ? 1 : 0, ytn = yt.has(nd) ? 1 : 0;
      const first = mode === 0 && wd !== 6 && !yt.has(d) ? 1 : 0;
      row = [1, unix(sunset), unix(tzeit), mode, shab, ytn, first, name[nd] || (shab ? 'Shabbat' : '')];
    } else {
      row = [2, unix(sunset), unix(tzeit), 1, wd === 6 ? 1 : 0, yt.has(d) ? 1 : 0, 0, name[d] || (wd === 6 ? 'Shabbat' : '')];
    }
    lines.push(row.join(','));
    lines2.push([row[0], exact(z.sunset()), exact(z.tzeit(8.5)), exact(z.tzeit(7.083)), exact(z.tzeit(6))].concat(row.slice(3)).join(','));
  }
  for (let i = -4; i <= DAYS_AHEAD; i++) {
    const g = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i, 12), h = new HDate(g);
    const y = YT.find((x) => x[0] === h.getMonth() && x[1] === h.getDate());
    if (!y) continue;
    const m = midnight(g.getFullYear(), g.getMonth(), g.getDate(), L.tz), len = midnight(g.getFullYear(), g.getMonth(), g.getDate() + 1, L.tz) - m;
    lines2.push([3, 0, 0, 0, 0, len < 86400 ? 1 : len > 86400 ? 2 : 0, y[2], y[3], m, y[4]].join(','));
  }
  writeFileSync(new URL(`../times/${L.id}.csv`, import.meta.url), lines.join('\n') + '\n');
  writeFileSync(new URL(`../times/${L.id}.v2.csv`, import.meta.url), lines2.join('\n') + '\n');
  console.log(`${L.id}: ${lines.length - 1} events`);
}
