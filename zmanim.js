/* Zmanim relay page.
   Loaded by the Shelly script's starter page, which defines: CORE (script id), SW (switch id), NM (device name), PEERS (fallback list).
   All devices are shown on one page; tap a device for its details. */

// ------------------------------------------------------------------ helpers
var DN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
var MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
var DL = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
var SD = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
var FL = ["Every time", "Shabbos only", "Yom Tov only", "First night only"];
function $(i) { return document.getElementById(i); }
function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
function p2(x) { return (x < 10 ? "0" : "") + x; }
// Local time: the device's time zone (Europe/London etc.), so times either side of a clock change are right.
// Falls back to the device's current UTC offset if the browser can't do time zones.
var TZ = null, TZF = {}, OFFC = {};
function tzOff(t, tz) {                        // seconds east of UTC in time zone tz at unix time t
  var k = tz + Math.floor(t / 900); if (k in OFFC) return OFFC[k];
  if (!TZF[tz]) TZF[tz] = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
  var p = {}; TZF[tz].formatToParts(new Date(t * 1000)).forEach(function (x) { p[x.type] = +x.value; });
  return (OFFC[k] = Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second) / 1000 - t);
}
function offAt(t) { if (!TZ) return null; try { return tzOff(t, TZ); } catch (e) { TZ = null; return null; } }
function setTZ(z) { if (!z) return; try { tzOff(0, z); TZ = z; } catch (e) { } }
function O(t, off) { var o = offAt(t); return o === null ? (off || 0) : o; }
function wall(w, off) { var t = w - O(w, off); return w - O(t, off); }   // local wall-clock seconds -> unix
function local(t, off) { return new Date((t + O(t, off)) * 1000); }   // read with getUTC* = local time
function hm(t, off) { var d = local(t, off); return p2(d.getUTCHours()) + ":" + p2(d.getUTCMinutes()); }
function dmy(t, off) { var d = local(t, off); return DN[d.getUTCDay()] + " " + p2(d.getUTCDate()) + "/" + p2(d.getUTCMonth() + 1); }
function dayLabel(t, ref, off) {                                     // "Today", "Tomorrow", "Friday", "Fri 23/10"
  var a = Math.floor((t + O(t, off)) / 86400), b = Math.floor((ref + O(ref, off)) / 86400), d = local(t, off);
  if (a === b) return "Today";
  if (a === b + 1) return "Tomorrow";
  if (a - b < 7) return DL[d.getUTCDay()];
  return DN[d.getUTCDay()] + " " + d.getUTCDate() + "/" + (d.getUTCMonth() + 1);
}
function lc(s) { return s === "Today" || s === "Tomorrow" ? s.toLowerCase() : s; }   // "on Friday", "today"
function until(t, ref) {
  var m = Math.round((t - ref) / 60);
  if (m < 60) return "in " + m + " min";
  var h = Math.round(m / 60);
  if (h < 36) return "in " + h + " hours";
  return "in " + Math.round(h / 24) + " days";
}

// ------------------------------------------------------------------ talking to Shellys
// This device: its own RPC. Other devices: relayed through this Shelly's built-in HTTP.Request.
function rpcLocal(method, params) {
  return fetch("/rpc", { method: "POST", body: JSON.stringify({ id: 1, method: method, params: params || {} }) })
    .then(function (r) { return r.json(); })
    .then(function (j) { if (j.error) throw new Error(j.error.message || "RPC error"); return j.result; });
}
function rpcAt(base, method, params) {
  var rd = /\.(Get|List|GetMany|GetStatus|GetConfig|GetDeviceInfo)$/.test(method) ||
    (method === "Script.Eval" && !/cmd=|set=|=\[\]|KVS\.Set|Switch\.Set/.test(String(params && params.code)));   // status reads and checks change nothing
  if (!rd) delete RAWC[base || ""];                                     // a change: read again next time
  if (!base) return rpcLocal(method, params);
  return rpcLocal("HTTP.Request", { method: "POST", url: base + "/rpc", timeout: 10,
      body: JSON.stringify({ id: 1, method: method, params: params || {} }) })
    .then(function (r) {
      if (!r || r.code !== 200) throw new Error("HTTP " + (r && r.code));
      var j = JSON.parse(r.body);
      if (j.error) throw new Error(j.error.message || "RPC error");
      return j.result;
    });
}
function evalAt(base, id, code) {
  return rpcAt(base, "Script.Eval", { id: id, code: code }).then(function (r) { return r && r.result !== undefined ? r.result : r; });
}
function core(d, q) {
  q = (q ? q + "&" : "") + "ch=" + (d.sw || 0);
  return evalAt(d.base, d.core, "webCmd(" + JSON.stringify(q) + ")")
    .then(function (v) { return typeof v === "string" ? JSON.parse(v) : v; });
}

// ------------------------------------------------------------------ devices
// d = { base, ip, mac, core, sw, name, dname, err, sum (status from the script), sj (schedules), sk (skip list), rj (zman schedules) }
// A device with several relays (Pro 4PM) gets one entry per relay: the first is the device itself, the others have
// sub = that first entry and share its address and script. Settings, the device list and renaming use first entries only.
var DEVS = [{ base: "", core: CORE, sw: SW, name: window.NM || "This device", sj: [], sk: [] }];
var SEL = null, PEERS_DIRTY = false, LATE = [];

// device list entry: "ip#mac#script#output" (script id and output remembered so the page needn't look for them each time)
function parsePeer(s) {
  var p = String(s).split("#"), n = function (x) { return /^\d+$/.test(x || "") ? +x : undefined; };
  return { ip: p[0], mac: (p[1] || "").toLowerCase(), core: n(p[2]), sw: n(p[3]) };
}
function peerStr(ip, mac, core, sw) { return ip + (mac ? "#" + mac + (core !== undefined ? "#" + core + "#" + (sw || 0) : "") : ""); }
function main(d) { return !d.sub; }
// ---- lists kept on a device over several keys: zmanim_peers, zmanim_peers_2, ... (a stored value holds at most 253 characters)
function listKeys(base, pre) {
  return kvMany(base, pre + "*").then(function (o) {
    var re = new RegExp("^" + pre + "(_(\\d+))?$"), ks = Object.keys(o).filter(function (k) { return re.test(k); });
    ks.sort(function (a, b) { return (+(re.exec(a)[2] || 1)) - (+(re.exec(b)[2] || 1)); });
    return { keys: ks, o: o };
  });
}
function listRead(base, pre) {                   // rejects if there's no list at all
  return listKeys(base, pre).then(function (r) {
    if (!r.keys.length) throw new Error("none");
    var all = [];
    r.keys.forEach(function (k) { try { all = all.concat(JSON.parse(r.o[k])); } catch (e) { } });
    return all;
  }, function () { return rpcAt(base, "KVS.Get", { key: pre }).then(function (r) { return JSON.parse(r.value); }); });
}
function listWrite(base, pre, arr) {
  var parts = [[]];
  arr.forEach(function (x) {
    var cur = parts[parts.length - 1];
    if (cur.length && JSON.stringify(cur.concat([x])).length > 250) parts.push([x]); else cur.push(x);
  });
  return listKeys(base, pre).then(function (r) { return r.keys; }, function () { return []; }).then(function (old) {
    var p = Promise.resolve();
    parts.forEach(function (pt, i) {
      var k = i ? pre + "_" + (i + 1) : pre;
      p = p.then(function () { return rpcAt(base, "KVS.Set", { key: k, value: JSON.stringify(pt) }); });
    });
    old.forEach(function (k) {                    // parts no longer needed
      var n = k === pre ? 1 : +k.slice(pre.length + 1);
      if (n > parts.length) p = p.then(function () { return rpcAt(base, "KVS.Delete", { key: k }).catch(function () {}); });
    });
    return p;
  });
}
function savePeers() {
  var v = DEVS.filter(function (d) { return d.base && !d.sub; }).map(function (d) { return peerStr(d.ip, d.mac, d.core, d.sw); });
  return listWrite("", "zmanim_peers", v);
}

// ---- groups: several main devices on one site, each showing its own devices. The list of groups
// [[name, ip, script id], ...] is kept the same on every main device (zmanim_groups).
var GROUPS = [], MYIP = null;
function gMine() { for (var i = 0; i < GROUPS.length; i++) if (GROUPS[i][1] === MYIP) return i; return -1; }
function gGo(i) {
  var g = GROUPS[i]; if (!g || i === gMine()) return;
  if (window.SIM) location.href = location.pathname + "?host=" + g[1] + location.hash;
  else location.href = "http://" + g[1] + "/script/" + g[2] + "/ui" + location.hash;
}
function gshow() {                               // the group switcher in the top bar
  var me = gMine();
  if (GROUPS.length > 1 && me >= 0) {
    $("tbt").innerHTML = '<select id="grp" class="grp" aria-label="Main device" onchange="gGo(+this.value)">' +
      GROUPS.map(function (g, i) { return '<option value="' + i + '"' + (i === me ? " selected" : "") + ">" + esc(g[0]) + "</option>"; }).join("") + "</select>";
  } else $("tbt").textContent = "Zmanim Controller";
  if ($("manage").open) glist();
}
function findScript(base) {                      // id of the zmanim script on a device (running, defines webCmd)
  return rpcAt(base, "Script.List").then(function (r) {
    var run = (r.scripts || []).filter(function (x) { return x.running; }), found = null;
    return run.reduce(function (p, x) {
      return p.then(function () {
        if (found !== null) return;
        return evalAt(base, x.id, "typeof webCmd").then(function (t) { if (t === "function") found = x.id; }).catch(function () {});
      });
    }, Promise.resolve()).then(function () { if (found === null) throw new Error("the zmanim script isn't running there"); return found; });
  });
}
var GE = null;                                    // groups being edited: [{name, ip, self}]
function glist() {
  if (GE === null) {
    GE = GROUPS.map(function (g) { return { name: g[0], ip: g[1], self: g[1] === MYIP }; });
    if (!GE.some(function (g) { return g.self; })) GE.unshift({ name: DEVS[0].dname || "Main", ip: MYIP || "", self: true });
  }
  $("gvl").innerHTML = GE.map(function (g, i) {
    return '<li class="dv"><input aria-label="Name" placeholder="Name" value="' + esc(g.name) + '" oninput="GE[' + i + '].name=this.value">' +
      (g.self ? '<span class="dv-self">This device</span>' :
        '<input aria-label="IP of its main device" placeholder="IP of its main device" inputmode="decimal" value="' + esc(g.ip) + '" oninput="GE[' + i + '].ip=this.value.trim()">' +
        '<button onclick="GE.splice(' + i + ',1);glist()">Remove</button>') + "</li>";
  }).join("");
  $("gsave").hidden = !GE.length;
}
function gadd() { if (GE === null) glist(); GE.push({ name: "", ip: "", self: false }); glist(); }
function gsave() {
  var m = $("gmsg"), list = GE.filter(function (g) { return g.self || g.ip || g.name; }), bad = null;
  list.forEach(function (g) {
    if (!g.name.trim()) bad = "Every main device needs a name";
    else if (g.name.length > 30) bad = "Names can be up to 30 characters";
    else if (!g.self && !/^\d+\.\d+\.\d+\.\d+$/.test(g.ip)) bad = "Not a valid IP address: " + (g.ip || "(empty)");
    else if (!g.self && (g.ip === MYIP || DEVS.some(function (d) { return d.ip === g.ip; }))) bad = g.ip + " is in this device list already. A device belongs to one main device: move it to that group or remove it here first.";
  });
  if (bad) { m.textContent = bad; return; }
  m.textContent = "Checking the main devices";
  var out = [], old = GROUPS.slice();
  // every other main device must answer and run the zmanim script, before anything is written
  list.reduce(function (p, g) {
    return p.then(function () {
      if (g.self) { out.push([g.name.trim(), MYIP, CORE]); return; }
      return findScript("http://" + g.ip).then(function (id) { out.push([g.name.trim(), g.ip, id]); },
        function (e) { throw new Error(g.name + " (" + g.ip + "): " + e.message); });
    });
  }, Promise.resolve()).then(function () {
    m.textContent = "Saving on every main device";
    var keep = out.length > 1 ? out : [];         // one group is no groups
    var errs = [], p = Promise.resolve();
    out.forEach(function (g) {
      p = p.then(function () { return listWrite(g[1] === MYIP ? "" : "http://" + g[1], "zmanim_groups", keep).catch(function (e) { errs.push(g[0] + ": " + e.message); }); });
    });
    old.forEach(function (g) {                    // removed groups: their main device shows only its own devices again
      if (out.some(function (x) { return x[1] === g[1]; })) return;
      p = p.then(function () { return listWrite("http://" + g[1], "zmanim_groups", []).catch(function () {}); });
    });
    return p.then(function () {
      GROUPS = keep; GE = null; gshow();
      m.textContent = errs.length ? "Saved, except on " + errs.join("; ") : "Saved. " + (keep.length ? "Switch between them at the top of the page." : "This is the only main device.");
    });
  }).catch(function (e) { m.textContent = "Not saved: " + e.message; });
}
function gall() {                                // every device on the site: [{base, core, sw, name}], this group first
  var mine = DEVS.filter(function (d) { return d.core !== undefined && !d.dead && !d.sub; }), seen = {}, all = mine.slice();
  mine.forEach(function (d) { seen[d.ip || MYIP] = 1; });
  return GROUPS.reduce(function (p, g) {
    if (g[1] === MYIP) return p;
    return p.then(function () {
      var base = "http://" + g[1];
      if (!seen[g[1]]) { seen[g[1]] = 1; all.push({ base: base, ip: g[1], core: g[2], sw: 0, name: g[0] + " (main)" }); }
      return listRead(base, "zmanim_peers").catch(function () { return []; }).then(function (ps) {
        return ps.reduce(function (q, s2) {
          var e = parsePeer(s2); if (seen[e.ip]) return q; seen[e.ip] = 1;
          return q.then(function () {
            var d = { base: "http://" + e.ip, ip: e.ip, core: e.core, sw: e.sw || 0, name: e.ip + " (" + g[0] + ")" };
            if (d.core !== undefined) { all.push(d); return; }
            return findScript(d.base).then(function (id) { d.core = id; all.push(d); }, function () { all.push(d); });
          });
        }, Promise.resolve());
      });
    });
  }, Promise.resolve()).then(function () { return all; });
}
function dmove(i, gi) {                          // move a device to another group's list
  var e = DE[i], g = GROUPS[gi]; if (!e || !g) return;
  if (!confirm("Move " + (e.name || e.ip) + " to " + g[0] + "?")) { dlist(); return; }
  var base = "http://" + g[1], k = DEVS.filter(function (x) { return !x.sub && x.base && x.mac && x.mac === e.mac; })[0];
  var entry = k ? peerStr(k.ip, k.mac, k.core, k.sw) : e.ip + (e.mac ? "#" + e.mac : "");
  $("dmsg").textContent = "Moving to " + g[0];
  listRead(base, "zmanim_peers").catch(function () { return []; }).then(function (ps) {
    var have = ps.some(function (s2) { var x = parsePeer(s2); return x.ip === e.ip || (e.mac && x.mac === e.mac); });
    return have ? null : listWrite(base, "zmanim_peers", ps.concat([entry]));
  }).then(function () {
    DE.splice(i, 1);
    var mine = DEVS.filter(function (d) { return d.base && !d.sub && !(e.mac ? d.mac === e.mac : d.ip === e.ip); }).map(function (d) { return peerStr(d.ip, d.mac, d.core, d.sw); });
    return listWrite("", "zmanim_peers", mine);
  }).then(function () { again(); })
    .catch(function (x) { $("dmsg").textContent = "Not moved: " + g[0] + " didn't answer (" + x.message + "). Nothing was changed."; dlist(); });
}
// check it is the expected device, then find its zmanim script (the running script that defines webCmd)
function connect(d) {
  return rpcAt(d.base, "Shelly.GetDeviceInfo").then(function (i) {
    var mac = String(i.mac || "").toLowerCase();
    if (d.mac && mac && mac !== d.mac) { var e = new Error("A different device is now at " + d.ip); e.moved = true; throw e; }
    if (mac && !d.mac) { d.mac = mac; PEERS_DIRTY = true; }
    d.dname = i.name || ""; d.name = i.name || i.id || d.ip; cards();
  }, function (e) { e.moved = true; throw e; })
    .then(function () {
      if (d.core0 !== undefined) { d.core = d.core0; d.sw = d.sw0 || 0; d.cached = true; return "done"; }   // remembered: no search
      return rpcAt(d.base, "Script.List");
    })
    .then(function (r) { if (r === "done") return "done"; return r; })
    .then(function (r) {
      if (r === "done") return "done";
      var run = (r.scripts || []).filter(function (x) { return x.running; }), found = null;
      return run.reduce(function (p, x) {
        return p.then(function () {
          if (found !== null) return;
          return evalAt(d.base, x.id, "typeof webCmd").then(function (t) { if (t === "function") found = x.id; }).catch(function () {});
        });
      }, Promise.resolve()).then(function () { return found; });
    })
    .then(function (id) {
      if (id === "done") return;
      if (id === null) throw new Error("The zmanim script isn't running on this device");
      d.core = id; d.cached = false;
      return evalAt(d.base, id, "CFG.switchId").then(function (sw) {
        d.sw = +sw || 0;
        if (d.core !== d.core0 || d.sw !== d.sw0) PEERS_DIRTY = true;       // remember it for next time
      });
    });
}
// scan this network (x.x.x.1-254) for a device's MAC, 4 at a time, nearest to its old address first
function myIps() {                                // this device's own addresses, Wi-Fi and cable; not "0.0.0.0" of the one that isn't used
  var l = [], add = function (x) { if (/^\d+\.\d+\.\d+\.\d+$/.test(x || "") && !/^(0|127|169\.254)\./.test(x) && l.indexOf(x) < 0) l.push(x); };
  return rpcLocal("Wifi.GetStatus").then(function (s) { add(s && s.sta_ip); }).catch(function () {})
    .then(function () { return rpcLocal("Eth.GetStatus"); }).then(function (s) { add(s && s.ip); }).catch(function () {})
    .then(function () { if (!l.length) add(location.hostname); return l; });
}
function myIp() { return myIps().then(function (l) { return l[0] || null; }); }
function myNet(l) {                              // every address in the networks of these addresses
  var o = [];
  l.map(function (x) { return x.slice(0, x.lastIndexOf(".") + 1); }).filter(function (x, i, a) { return a.indexOf(x) === i; })
    .forEach(function (pre) { for (var n = 1; n < 255; n++) if (l.indexOf(pre + n) < 0) o.push(pre + n); });
  return o;
}
function webNear() { return window.WEB ? rpcLocal("Host.Devices").then(function (r) { return r.devices || []; }).catch(function () { return []; }) : Promise.resolve([]); }
function scan(d) {
  return webNear().then(function (l) { var x = l.filter(function (y) { return y.mac === d.mac; })[0]; return x ? x.ip : scanLan(d); });
}
function scanLan(d) {
  return myIps().then(function (me) {
    if (!me.length) return null;
    var end = function (x) { return +x.split(".")[3]; }, old = end(String(d.ip)) || end(me[0]), list = myNet(me);
    list.sort(function (a, b) { return Math.abs(end(a) - old) - Math.abs(end(b) - old); });
    var next = 0, done = 0, found = null;
    function worker() {
      if (found || next >= list.length) return Promise.resolve();
      var ip = list[next++];
      return rpcLocal("HTTP.Request", { method: "POST", url: "http://" + ip + "/rpc", timeout: 2,
          body: JSON.stringify({ id: 1, method: "Shelly.GetDeviceInfo" }) })
        .then(function (r) { var j = JSON.parse(r.body); if (j.result && String(j.result.mac).toLowerCase() === d.mac) found = ip; })
        .catch(function () {})
        .then(function () { done++; d.err = "Looking for this device on the network (" + done + " of " + list.length + ")"; cards(); return worker(); });
    }
    return Promise.all([worker(), worker(), worker(), worker()]).then(function () { return found; });
  });
}
function newPeer(entry) {
  var e = parsePeer(entry), d = { base: "http://" + e.ip, ip: e.ip, mac: e.mac, core0: e.core, sw0: e.sw, name: e.ip, sj: [], sk: [], err: "Connecting" };
  DEVS.push(d); return d;
}
function peerRead(d) {
  d.err = null;
  return refreshDev(d, true).then(function () {   // remembered script didn't answer (reinstalled?): look for it again
    if (!d.err || !d.cached) return;
    d.cached = false; d.core0 = undefined; d.err = "Connecting"; cards();
    return connect(d).then(function () { d.err = null; return refreshDev(d, true); });
  });
}
function peerDead(d, x) { d.err = x.message || "Not reachable"; d.dead = true; cards(); }
function peerMoved(d, ip) { d.ip = ip; d.base = "http://" + ip; PEERS_DIRTY = true; return connect(d).then(function () { return peerRead(d); }); }
function peerGo(d, late) {                        // one that isn't at its address goes to "late", so it doesn't hold up the others
  return connect(d).then(function () { return peerRead(d); }).catch(function (err) {
    if (!err.moved || !d.mac) return peerDead(d, err);
    d.err = "Looking for this device on the network"; cards();
    late.push(d);
  });
}
function peersKeep() {
  if (!PEERS_DIRTY) return Promise.resolve();
  PEERS_DIRTY = false;
  if (!$("manage").open) DE = null; else (DE || []).forEach(function (e) { var d = DEVS.filter(function (x) { return main(x) && x.base && x.mac && x.mac === e.mac; })[0]; if (d && e.ip === e.oip && !e.fresh) e.ip = e.oip = d.ip; });          // don't lose what is being typed there
  return savePeers().catch(function () {});
}
function side(list, n, f) {                       // f for every one of the list, n at a time
  var i = 0;
  function go() { return i < list.length ? f(list[i++]).then(go) : Promise.resolve(); }
  for (var w = [], k = 0; k < n; k++) w.push(go());
  return Promise.all(w);
}
// on the website 4 at a time, as most Shellys have their own connection there; at the address itself one Shelly relays everything: 2
function loadPeers(ips) {
  var late = [], ds = ips.map(newPeer); if (ds.length) cards();
  return side(ds, window.WEB ? 4 : 2, function (d) { return peerGo(d, late); }).then(peersKeep).then(function () { return late; });
}
function latePeers(late) {                        // after everything else is on the page: the ones that didn't answer, one by one
  return side(late, 1, function (d) {
    return scan(d).then(function (ip) { if (!ip) throw new Error("Not found on this network"); return peerMoved(d, ip); }).catch(function (x) { peerDead(d, x); });
  }).then(peersKeep);
}

// ------------------------------------------------------------------ data per device
function parseSpec(ts) {                       // "0 30 7 * * MON,WED" -> {t:"07:30", d:[1,3]}
  var p = String(ts).trim().split(/\s+/);
  if (p.length !== 6 || p[0] !== "0" || p[3] !== "*" || p[4] !== "*") return null;
  if (!/^\d+$/.test(p[1]) || !/^\d+$/.test(p[2]) || +p[1] > 59 || +p[2] > 23) return null;
  var d = [];
  if (p[5] === "*") d = [0, 1, 2, 3, 4, 5, 6];
  else {
    var items = p[5].split(",");
    for (var i = 0; i < items.length; i++) {
      var r = items[i].split("-");
      if (r.length === 2) {
        var a = dayIdx(r[0]), b = dayIdx(r[1]); if (a < 0 || b < 0) return null;
        for (var k = a, g = 0; g < 7; g++) { d.push(k); if (k === b) break; k = (k + 1) % 7; }
      } else { var k2 = dayIdx(items[i]); if (k2 < 0) return null; d.push(k2); }
    }
    d = [0, 1, 2, 3, 4, 5, 6].filter(function (x) { return d.indexOf(x) >= 0; });
  }
  return { t: p2(+p[2]) + ":" + p2(+p[1]), d: d };
}
function dayIdx(s) { var i = SD.indexOf(String(s).toUpperCase()); if (i >= 0) return i; var n = parseInt(s, 10); return n >= 0 && n <= 7 && String(n) === s ? n % 7 : -1; }
function jobIa(j) {                             // press rule carried by a schedule (2nd call), or null
  var c = j.calls && j.calls[1];
  return c && c.method && c.method.toLowerCase() === "kvs.set" && c.params && /^zmanim_ia/.test(c.params.key || "") ? String(c.params.value || "") : null;
}
// Shabbos mode (THERMO v1.7+): the set-point is sent + 10000, e.g. "10400" = 40.0 °C in Shabbos mode. The heating then
// only changes every 10 minutes on the clock, never straight from a reading.
var SM = 10000;
function spEnc(sp, sm) { return sm ? sp + SM : sp; }
function jobSp(j) {                             // a time schedule that sets a temperature: {ch, v, sm} or null
  var c = j.calls && j.calls.length === 1 && j.calls[0], m = c && c.method && c.method.toLowerCase() === "kvs.set" && c.params && /^thermo_sp(\d)$/.exec(c.params.key || "");
  if (!m) return null;
  var v = +c.params.value; return { ch: +m[1], v: v >= SM ? v - SM : v, sm: v >= SM };
}
function rjDec(rj) {                            // zman schedules as kept: the set-point (r[6]) may carry + 10000; in memory r[7] = 1
  return rj.map(function (r) { r = r.slice(); if (typeof r[6] === "number" && r[6] >= SM) { r[6] -= SM; r[7] = 1; } return r; });
}
function rjEnc(rj) {
  return rj.map(function (r) { var o = r.slice(0, 7); if (typeof o[6] === "number" && r[7]) o[6] += SM; return o; });
}
function spTxt(sp, sm) { return c10(sp) + (sm ? " · Shabbos mode" : ""); }
function smOk(d) {                              // THERMO on this device knows Shabbos mode
  var c = THS[d.base || ""]; return !!(c && c.st && c.st.v >= 4);
}
function jobAction(j) {
  if (jobSp(j)) return "sp";
  if (!j.calls || !(j.calls.length === 1 || (j.calls.length === 2 && jobIa(j) !== null))) return null;
  var c = j.calls[0];
  if (!c.method || c.method.toLowerCase() !== "switch.set" || !c.params) return null;
  return c.params.on === true ? true : (c.params.on === false ? false : null);
}
function rkey(d) { return d.sub ? "zmanim_rules_" + d.sw : "zmanim_rules"; }   // zman schedules: one list per relay
function ikey(d, b) { return d.sub ? b + "_" + d.sw : b; }   // input: zmanim_in (settings) / zmanim_ia (what a press does now)
// One read per DEVICE (not per output): its schedule list and its zmanim_* settings, kept for a short while so the
// outputs of a Pro 4PM share it. Anything that writes to a device drops its copy (see rpcAt).
var RAWC = {};
function kvMany(base, pat) {                     // KVS.GetMany; firmware answers with an array or an object of items
  return rpcAt(base, "KVS.GetMany", { match: pat }).then(function (r) {
    var o = {}, it = r && r.items;
    if (Array.isArray(it)) it.forEach(function (x) { o[x.key] = x.value; });
    else if (it) Object.keys(it).forEach(function (k) { var v = it[k]; o[k] = v && typeof v === "object" && "value" in v ? v.value : v; });
    return o;
  });
}
function devRaw(d) {
  var b = d.base || "", c = RAWC[b];
  if (c && Date.now() - c.t < 20000) return c.p;
  var raw = { jobs: [], kv: null };
  var p = rpcAt(d.base, "Schedule.List").then(function (r) { raw.jobs = r.jobs || []; })
    .then(function () {
      var kv = {};
      return ["zmanim_s*", "zmanim_r*", "zmanim_i*", "zmanim_k*"].concat(ytOk(d) ? ["zmanim_y*", "zmanim_w*"] : []).reduce(function (q, pat) {
        return q.then(function () { return kvMany(d.base, pat).then(function (o) { for (var k in o) kv[k] = o[k]; }); });
      }, Promise.resolve()).then(function () { raw.kv = kv; }, function () { raw.kv = null; });   // null: read keys one by one
    })
    .then(function () { return raw; });
  RAWC[b] = { t: Date.now(), p: p };
  p.catch(function () { if (RAWC[b] && RAWC[b].p === p) delete RAWC[b]; });
  return p;
}
function kvOne(d, raw, key) {                     // a value from the device copy, or read it on its own (older firmware)
  if (raw.kv) return Promise.resolve(key in raw.kv ? raw.kv[key] : null);
  return rpcAt(d.base, "KVS.Get", { key: key }).then(function (r) { return r.value; }).catch(function () { return null; });
}
function loadSchedules(d) {                    // one request at a time: the main Shelly relays requests for the others
  return devRaw(d).then(function (raw) {
    d.sj = raw.jobs.filter(function (j) {
      var c = j.calls && j.calls[0], sp = jobSp(j), id = sp ? sp.ch : (c && c.params && typeof c.params.id === "number" ? c.params.id : null);
      return id === null ? !d.sub : (id === d.sw || (!d.multi && !d.sub));
    }).map(function (j) {
      var ps = parseSpec(j.timespec || ""), a = jobAction(j), m = j.calls && j.calls[0] && j.calls[0].method;
      var sp = jobSp(j);
      return { id: j.id, en: !!j.enable, t: ps && ps.t, d: ps && ps.d, a: a, sp: sp ? sp.v : undefined, sm: !!(sp && sp.sm), ts: j.timespec, fx: !!(ps && a !== null), m: m, ia: jobIa(j) };
    });
    if (d === DEVS[0] && raw.kv) smsRead(raw.kv);
    function js(v, dflt) { try { return v === null || v === undefined ? dflt : JSON.parse(v); } catch (e) { return dflt; } }
    return kvOne(d, raw, "zmanim_skip").then(function (v) { d.sk = js(v, []); })
      .then(function () { return kvOne(d, raw, rkey(d)); }).then(function (v) { d.rj = rjDec(js(v, [])); })
      .then(function () { return ytOk(d) ? kvOne(d, raw, "zmanim_wd") : null; }).then(function (v) { d.wd = js(v, []); })
      .then(function () { return ytOk(d) ? kvOne(d, raw, ikey(d, "zmanim_yt")) : null; }).then(function (v) { d.yj = rjDec(js(v, [])); })
      .then(function () { return kvOne(d, raw, ikey(d, "zmanim_in")); }).then(function (v) { d.inp = v === null ? "" : String(v); })
      .then(function () { return kvOne(d, raw, ikey(d, "zmanim_ia")); }).then(function (v) { d.ia = v === null ? "" : String(v); })
      .then(function () { return kvOne(d, raw, "zmanim_kinds"); }).then(function (v) { d.kind = js(v, {})[d.sw] || ""; })
      .then(function () { return kvOne(d, raw, "zmanim_rooms"); }).then(function (v) { d.room = js(v, {})[d.sw] || ""; })
      .then(function () { return kvOne(d, raw, "zmanim_rocc"); }).then(function (v) { d.rocc = js(v, {})[d.sw] || OCD; })
      .then(function () { return kvOne(d, raw, ikey(d, "zmanim_io")); }).then(function (v) { d.io = v === null ? "" : String(v); d.ld = true; });
  });
}
function refreshDev(d, withSchedules) {
  if (d.core === undefined) return Promise.resolve();
  return core(d, "")
    .then(function (s) { d.sum = s; s.at = performance.now(); d.err = null; chNames(d); render(d); return chExpand(d, s); })
    .then(function () { return thCard(d); })
    .then(function () { if (withSchedules) return loadSchedules(d).then(function () { render(d); }, function () {}); })
    .catch(function (e) { d.err = "Not reachable just now (" + e.message + ")"; cards(); });
}
// names for relays of a multi-relay device: the relay's own name in the Shelly app, else "<device>, output N"
function chNames(d) {
  var s = d.sum, m = d.sub || d; if (!s || !s.chs || s.chs.length < 2) return;
  if (!m.devName) m.devName = m.dname || m.name;          // the device's own name, before any relay naming
  s.chs.forEach(function (c) {
    var e = c[0] === m.sw ? m : DEVS.filter(function (x) { return x.sub === m && x.sw === c[0]; })[0];
    if (e) e.name = c[1] || ((m.dname || m.devName || "This device") + ", output " + (c[0] + 1));
  });
}
function chExpand(d, s) {                        // first reply from a multi-relay device: add its other relays
  if (d.sub || d.multi || !s || !s.chs || s.chs.length < 2) return;
  d.multi = true;
  var at = DEVS.indexOf(d) + 1, add = [];
  s.chs.forEach(function (c) {
    if (c[0] === d.sw) return;
    add.push({ base: d.base, ip: d.ip, mac: d.mac, core: d.core, sw: c[0], sub: d, dname: d.dname, name: "", sj: [], sk: [] });
  });
  Array.prototype.splice.apply(DEVS, [at, 0].concat(add));
  chNames(d); cards(); DE = null;
  // relay 1's schedules: filtered again now we know there are several relays (from the device copy, no new read)
  return add.reduce(function (p, x) { return p.then(function () { return refreshDev(x, true); }); },
    loadSchedules(d).then(function () { render(d); }).catch(function () {}));
}
// "Skip" on a schedule: script v8.8 and later skips Yom Tov only, older scripts Shabbos too
function ytOnly(d) { return !!(d && d.sum && d.sum.v >= 88); }
function skDays(d) { return ytOnly(d) ? "Yom Tov" : "Shabbos/Yom Tov"; }
// ---- occupancy sensors (script v9.1). An output that is a sensor (zmanim_kinds) has a room (zmanim_rooms), and minutes
// (zmanim_rocc {"0":[empty, longest without an answer]}). Every other output in that room gets zmanim_io, which tells its script whom to ask.
var OC = 9999, OCD = [10, 120];                   // the minutes that mean "until room empty"; the usual minutes of a sensor
function rkeyOf(n) { return String(n || "").trim().toLowerCase(); }
function isSens(d) { return !!d && (d.kind === "sensor" || !!(d.sum && d.sum.sn)); }
function ocSens(d) { return d && d.room ? DEVS.filter(function (x) { return x.kind === "sensor" && x.room && rkeyOf(x.room) === rkeyOf(d.room); })[0] || null : null; }
function ocNew(d) { return !!(d && d.sum && d.sum.v >= 91); }
function ocWhy(d) {                               // why "until room empty" can't be chosen here, or ""
  return !ocNew(d) ? "“Until room empty” needs script v9.1 on this Shelly." : !d.room ? "“Until room empty” needs a room with an occupancy sensor. This output has no room yet: Settings, Manage devices." :
    !ocSens(d) ? "“Until room empty” needs an occupancy sensor. " + d.room + " has none." : !ocNew(ocSens(d)) ? "“Until room empty” needs script v9.1 on the sensor's Shelly." : "";
}
function ocUses(rs) { return !!rs && String(rs).split(",").some(function (x, i) { return (i === 1 || i === 4) && +x === OC; }); }
function ocSync() {                               // after loading or saving: every script knows its sensor
  var all = DEVS.every(function (d) { return d.ld && !d.err && !d.dead && d.core !== undefined; }), p = Promise.resolve(), who = MYIP ? Promise.resolve(MYIP) : myIp().catch(function () { return ""; });
  return who.then(function (me) {
    DEVS.forEach(function (d) {
      if (!d.ld || d.err || !ocNew(d)) return;
      if ((d.kind === "sensor") !== !!d.sum.sn) p = p.then(function () { return core(d, "cmd=sens"); }).then(function () { return refreshDev(d); });
      var x = d.kind === "sensor" ? null : ocSens(d), ip = x && (x.base ? x.ip : me), want = x && ip && x.core !== undefined ? JSON.stringify([ip, x.core, x.sw, x.rocc[0], x.rocc[1]]) : "";
      if (want === d.io || (!want && !all)) return;   // a Shelly that doesn't answer now may be the sensor: keep what's there
      p = p.then(function () { return want ? rpcAt(d.base, "KVS.Set", { key: ikey(d, "zmanim_io"), value: want }) : rpcAt(d.base, "KVS.Delete", { key: ikey(d, "zmanim_io") }); }).then(function () { d.io = want; });
    });
    return p;
  }).catch(function () {});
}
function minTxt(s) { var m = Math.floor(s / 60); return m < 1 ? "less than a minute" : m < 120 ? m + " min" : Math.floor(m / 60) + " hours"; }
function ocTxt(d) {                               // what a sensor sees
  var n = d.sum && d.sum.sn; if (!n) return d.sum && !ocNew(d) ? "Needs script v9.1" : "Setting up";
  return n[2] ? "Off for Shabbos / Yom Tov" : !n[1] ? "Off, the times aren't known" : n[0] < 0 ? "Starting up" : n[0] === 0 ? "Somebody is there" : "Empty for " + minTxt(n[0]);
}
// ---- Yom Tov schedules (script v9.3). A schedule at a fixed time is for weekdays or for Yom Tov, as on the PLC:
// on Erev Yom Tov and Yom Tov (00:00 to 24:00) only the Yom Tov schedules run, even if there are none.
// KVS zmanim_yt (per output): [[minutes, part 1 Erev / 2 1st / 3 2nd day, holidays (bits), on, enabled, press rule, set-point], ...]
// KVS zmanim_wd (per device): ids of the weekday schedules. A schedule made before v9.3 isn't in it: it carries on as it was.
var YP = ["", "Erev", "1st day", "2nd day"], YALL = 127;
var YN = [["Pesach", "Erev Pesach", "Pesach", "Pesach"], ["Shvii shel Pesach", "Erev Shvii", "Shvii shel Pesach", "Acharon shel Pesach"], ["Shavuos", "Erev Shavuos", "Shavuos", "Shavuos"],
  ["Rosh Hashana", "Erev Rosh Hashana", "Rosh Hashana", "Rosh Hashana"], ["Yom Kippur", "Erev Yom Kippur", "Yom Kippur", ""], ["Sukkos", "Erev Sukkos", "Sukkos", "Sukkos"],
  ["Shmini Atzeres", "Hoshana Rabba", "Shmini Atzeres", "Simchas Torah"]];
function ytOk(d) { return !!(d && d.sum && d.sum.v >= 93); }
function isWd(d, j) { return (d.wd || []).indexOf(j.id) >= 0; }
function yName(part, hol) {                       // "Erev Pesach", "Pesach, 1st day", "Acharon shel Pesach"
  return YN[hol - 1][part] + (part > 1 && (hol === 1 || hol === 3 || hol === 4 || hol === 6) ? ", " + YP[part] : "");
}
function ytxt(r) {                                // which days a Yom Tov schedule is for
  if ((r[2] & YALL) === YALL) return YP[r[1]] + (r[1] === 1 ? " of every Yom Tov" : ", every Yom Tov");
  var n = YN.map(function (x) { return x[r[1]]; }).filter(function (x, i) { return x && (r[2] & (1 << i)); });
  return (r[1] > 1 ? YP[r[1]] + ": " : "") + n.join(", ");
}
function yAct(r) { return typeof r[6] === "number" ? spTxt(r[6], r[7]) : r[3] ? "On" : "Off"; }
function mhm(m) { return p2(Math.floor(m / 60)) + ":" + p2(m % 60); }
function dayOf(t, off) { return Math.floor((t + O(t, off)) / 86400); }
function yDay(d, day) { return ((d.sum && d.sum.yd) || []).filter(function (y) { return dayOf(y[0], d.sum.off) === day; })[0] || null; }   // the day's [midnight, part, holiday], or null
function yErev(d) {                               // an Erev Yom Tov in the next 7 days that nothing is set for
  var s = d.sum; if (!ytOk(d) || !s.ts || !d.sj || isSens(d)) return "";
  var on = d.sj.filter(function (j) { return j.fx && j.en || (s.paused || []).indexOf(j.id) >= 0; }), t0 = dayOf(s.ts, s.off);
  if (!on.some(function (j) { return isWd(d, j); }) || on.some(function (j) { return !isWd(d, j); })) return "";
  var y = (s.yd || []).filter(function (y) { var n = dayOf(y[0], s.off) - t0; return y[1] === 1 && n >= 0 && n <= 7 && !(d.yj || []).some(function (r) { return r[4] && r[1] === 1 && (r[2] & (1 << (y[2] - 1))); }); })[0];
  return y ? "Nothing is set for " + yName(1, y[2]) + ", " + dayLabel(y[0], s.ts, s.off) : "";
}
// the Erev and Yom Tov days of the coming 13 months, for the form
var YEAR = null, YEARL = false, YH = { "1-14": [1, 1], "1-15": [2, 1], "1-16": [3, 1], "1-20": [1, 2], "1-21": [2, 2], "1-22": [3, 2], "3-5": [1, 3], "3-6": [2, 3], "3-7": [3, 3], "6-29": [1, 4], "7-1": [2, 4], "7-2": [3, 4],
  "7-9": [1, 5], "7-10": [2, 5], "7-14": [1, 6], "7-15": [2, 6], "7-16": [3, 6], "7-21": [1, 7], "7-22": [2, 7], "7-23": [3, 7] };
function ytYear() {
  if (YEAR || YEARL || !DEVS[0].sum) return;
  YEARL = true;
  hebcalLib().then(function (hc) {
    var s = DEVS[0].sum, t0 = dayOf(s.ts, s.off); YEAR = [];
    for (var i = 0; i < 396; i++) {
      var g = new Date((t0 + i) * 86400000), h = new hc.HDate(new Date(g.getUTCFullYear(), g.getUTCMonth(), g.getUTCDate(), 12)), y = YH[h.getMonth() + "-" + h.getDate()];
      if (y) YEAR.push({ g: g, p: y[0], h: y[1], heb: h.renderGematriya(true) });
    }
    spv();
  }).catch(function () { YEARL = false; var e = $("yprev"); if (e) e.innerHTML = '<p class="hint">The coming dates need internet.</p>'; });
}
function gdate(g) { return DN[g.getUTCDay()] + " " + g.getUTCDate() + " " + MON[g.getUTCMonth()]; }
function ypv() {                                  // under a fixed time: when a Yom Tov schedule runs, or when a weekday one doesn't
  var w = $("wprev"), el = $("yprev"); if (!w || !ytOk(SEL)) return;
  if (!YEAR) { w.textContent = "On Erev Yom Tov and Yom Tov it doesn't run."; el.innerHTML = ""; ytYear(); return; }
  var a = YEAR[0], b = a; YEAR.some(function (y, i) { if (i && y.g - b.g > 86400000) return true; b = y; });
  w.textContent = "On Erev Yom Tov and Yom Tov it doesn't run. Next time: " + gdate(a.g) + " to " + gdate(b.g) + " (" + YN[a.h - 1][0] + ").";
  var l = YEAR.filter(function (y) { return y.p === YPART && (YMASK & (1 << (y.h - 1))); });
  el.innerHTML = !YPART ? "" : !l.length ? '<p class="hint">Choose at least one Yom Tov.</p>' : '<p class="sprev-h">It runs on:</p><table class="sprev-t"><tbody>' + l.slice(0, 7).map(function (y) {
    return "<tr><td>" + gdate(y.g) + (innerWidth < 560 ? "" : " " + y.g.getUTCFullYear()) + '</td><td class="sprev-tm">' + esc($("stm").value) + "</td><td>" + esc(yName(y.p, y.h)) + '</td><td class="sprev-r"><span lang="he" dir="rtl">' + esc(y.heb) + "</span></td></tr>";
  }).join("") + "</tbody></table>";
}
// the form: Weekdays or Yom Tov; one part (Erev, 1st day or 2nd day); the names follow the part
var YKIND = 0, YPART = 0, YMASK = YALL;
function ykind(k) { YKIND = k; sform(); }
function ypart(p) { YPART = p; msg(""); yform(); }
function yhol(i) { if (i < 0) YMASK = YMASK === YALL ? 0 : YALL; else YMASK = YMASK === YALL ? 1 << i : YMASK ^ (1 << i); yform(); }
function yform() {
  var ok = ytOk(SEL), yt = ok && YKIND === 1, old = ok && typeof ED === "number" && SEL.sj.some(function (j) { return j.id === ED && !isWd(SEL, j); });
  $("ykinds").hidden = !ok; $("yt").hidden = !yt; $("wk").hidden = yt;
  $("yold").hidden = !old; $("sskl").hidden = $("sskh").hidden = ok; $("wprev").hidden = !ok || (old && $("yos").value !== "wd");
  if (!ok) return;
  [0, 1].forEach(function (k) { $("yk" + k).setAttribute("aria-pressed", k === YKIND); });
  $("yparts").innerHTML = [1, 2, 3].map(function (p) { return '<button type="button" aria-pressed="' + (p === YPART) + '" onclick="ypart(' + p + ')">' + YP[p] + "</button>"; }).join("");
  $("yhols").innerHTML = '<button type="button" aria-pressed="' + (YMASK === YALL) + '" onclick="yhol(-1)">Every Yom Tov</button>' + YN.map(function (x, i) {
    var n = x[YPART]; return '<button type="button" aria-pressed="' + (YMASK !== YALL && !!(YMASK & (1 << i)) && !!n) + '"' + (n ? "" : " disabled") + ' onclick="yhol(' + i + ')">' + esc(n || x[0]) + "</button>"; }).join("");
  ypv();
}
// the schedule at a fixed time that ran last on this output (weekday or Yom Tov), for what a change puts in force at once
function lastRun(d, ok) {
  var ts = d.sum.ts, off = d.sum.off, day0 = dayOf(ts, off), best = null, bt = 0;
  function see(x, day, sec) { var t = wall(day * 86400 + sec, off); if (t <= ts && t > bt) { bt = t; best = x; } }
  for (var k = 0; k < 8; k++) {
    var y = yDay(d, day0 - k), wd = (day0 - k + 4) % 7;
    (d.sj || []).forEach(function (j) { if (j.fx && (j.en || (d.sum.paused || []).indexOf(j.id) >= 0) && ok(j) && j.d.indexOf(wd) >= 0 && !(y && isWd(d, j))) see(j, day0 - k, +j.t.slice(0, 2) * 3600 + +j.t.slice(3) * 60); });
    if (y) (d.yj || []).forEach(function (r) { var x = { a: typeof r[6] === "number" ? "sp" : !!r[3], sp: r[6], sm: !!r[7], ia: r[5] || "" }; if (r[4] && r[1] === y[1] && (r[2] & (1 << (y[2] - 1))) && ok(x)) see(x, day0 - k, r[0] * 60); });
  }
  return best;
}
// upcoming events for a device: zmanim events from the script + its fixed-time schedules, next 7 days
function upcoming(d) {
  var s = d.sum; if (!s || s.ts === undefined) return [];
  var list = s.next.map(function (e) { return { t: e[3], on: e[1], why: mz(e[2]), kind: e[4], sp: typeof e[5] === "number" ? e[5] % SM : undefined, sm: typeof e[5] === "number" && e[5] >= SM }; }), end = s.ts + 7 * 86400;
  var win = [], st = s.holy ? s.ts : null, paused = s.paused || [];
  s.next.forEach(function (e) { if (e[4] === 1 && st === null) st = e[3]; else if (e[4] === 2 && st !== null) { win.push([st, e[3]]); st = null; } });
  if (st !== null) win.push([st, Infinity]);
  if (ytOnly(d)) {                                // v8.8: skipped on Yom Tov only
    win = []; st = s.yt ? s.ts : null;
    s.next.forEach(function (e) { if (!e[4]) return; if (e[4] === 1 && e[6]) { if (st === null) st = e[3]; } else if (st !== null) { win.push([st, e[3]]); st = null; } });
    if (st !== null) win.push([st, Infinity]);
  }
  (d.sj || []).forEach(function (j) {
    if (!j.t || j.a === null || !(j.en || paused.indexOf(j.id) >= 0)) return;
    var sec = +j.t.slice(0, 2) * 3600 + +j.t.slice(3) * 60, day0 = Math.floor((s.ts + O(s.ts, s.off)) / 86400);
    for (var k = 0; k <= 7; k++) {
      var day = day0 + k; if (j.d.indexOf((day + 4) % 7) < 0) continue;
      var t = wall(day * 86400 + sec, s.off); if (t <= s.ts || t > end) continue;
      var yday = isWd(d, j) && yDay(d, day), skip = !!yday || ((d.sk || []).indexOf(j.id) >= 0 && win.some(function (w) { return t >= w[0] && t < w[1]; }));
      list.push({ t: t, on: j.a === "sp" ? null : j.a, sp: j.a === "sp" ? j.sp : undefined, sm: j.a === "sp" && j.sm, why: yday ? "Weekday schedule, not on " + yName(yday[1], yday[2]) : skip ? "Schedule, skipped for " + skDays(d) : "Schedule", kind: 0, skip: skip });
    }
  });
  // hide a zman's information line when a zman schedule already switches near it
  list = list.filter(function (e) {
    if (e.on !== null || !e.kind) return true;
    var name = String(e.why).split(" - ")[0];
    return !list.some(function (x) { return x.kind === 0 && x.on !== null && String(x.why).indexOf(name) === 0 && Math.abs(x.t - e.t) <= 10800; });
  });
  return list.sort(function (a, b) { return a.t - b.t; });
}
function statusNote(s) {
  if (!s) return null;
  if (s.made === 0) return "No zmanim times loaded";
  if (s.made && s.ts - s.made >= 3 * 86400) return "Zmanim file is " + Math.floor((s.ts - s.made) / 86400) + " days old. Check the GitHub job.";
  return null;
}

// ------------------------------------------------------------------ rendering
function render(d) { clockNow(); hero(); cards(); if (d === SEL) details(); zshow(); }

// the Hebrew date of a day, with its parsha / Yom Tov / Chanukah etc., in Hebrew (Hebcal, loaded once from the internet)
var HEB = {}, HEBT = 0, MONL = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
function heb(t, off, lighting) {                  // that day: עש״ק and the parsha before Shabbos, Yom Tov, Chanukah etc., the Hebrew date
  var dd = local(t, off), k = dd.getUTCFullYear() + "-" + dd.getUTCMonth() + "-" + dd.getUTCDate() + (lighting ? "L" : "");
  if (k in HEB) return HEB[k];
  HEB[k] = "";
  hebcalLib().then(function (hc) {
    var hd = new hc.HDate(new Date(dd.getUTCFullYear(), dd.getUTCMonth(), dd.getUTCDate(), 12)), parts = [];
    var F = hc.flags, keep = F.CHAG | F.CHOL_HAMOED | F.MINOR_HOLIDAY | F.SPECIAL_SHABBAT | F.ROSH_CHODESH | F.MAJOR_FAST | F.MINOR_FAST | F.EREV | F.CHANUKAH_CANDLES;
    var sh = hd.getDay() === 6 ? hd : hd.getDay() === 5 && lighting ? hd.next() : null;   // the Shabbos: this day, or tomorrow when lighting on Friday
    if (sh) {
      var sd = hc.getSedra(sh.getFullYear(), false).lookup(sh);
      parts.push((sh !== hd ? "עש״ק " : "") + (sd.chag ? "" : new hc.ParshaEvent(sd).render("he-x-NoNikud")));
    }
    (hc.getHolidaysOnDate(hd, false) || []).forEach(function (e) {
      if (e.getFlags() & keep) { var n = e.render("he-x-NoNikud").replace(/\s*\d+$/, ""); if (parts.indexOf(n) < 0) parts.push(n); }
    });
    parts.push(hd.renderGematriya(true));
    HEB[k] = parts.filter(function (x) { return x.trim(); }).join(" · ");
    clearTimeout(HEBT); HEBT = setTimeout(function () { hero(); spv(); }, 50);
  }).catch(function () { });
  return "";
}
// the list in the top box: the coming Shabbosim and Yamim Tovim for a year, worked out in this browser with Hebcal
// with this site's saved settings (the same rows and rules as the GitHub job and the script)
var HYEAR = null, HPICK = 0, HYL = false;
function hyear() {
  if (HYEAR || HYL) return;
  var d = DEVS[0], cf = cfgOf(d); if (!cf) return;
  HYL = true;
  hebcalLib().then(function (hc) {
    var L = locById(cf.l) || { id: "london_precise", name: "London", lat: 51.6, lon: -0.1, tz: "Europe/London" }, now = new Date();
    var rows = zrows(hc, L, new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1), new Date(now.getFullYear() + 1, now.getMonth(), now.getDate()));
    var c = cf.c || 0, ts = d.sum.ts;
    HYEAR = rows.map(function (r) {
      var t = r.type === 1 && r.mode === 0 ? r.sunset - r.sunset % 60 - c * 60 : havCalc(r, cf).t;
      return { t: t, e: [0, null, (r.type === 2 ? "Motzei" : r.mode === 0 ? "Candle lighting" : "Yom Tov night") + (r.memo ? " - " + r.memo : ""), t, r.type], r: r };
    }).filter(function (x) { return x.t && x.t > ts; }).sort(function (x, y) { return x.t - y.t; });
    hero(true); spv();
  }).catch(function () { HYL = false; });
}
function hopts() {
  var s = DEVS[0].sum, o = '<option value="">' + (HPICK ? "The next one" : "Another date…") + "</option>";
  if (!HYEAR) return o + (HYL ? "<option disabled>Working them out</option>" : "");
  var mon = -1;
  HYEAR.forEach(function (x) {
    if (x.r.type !== 1) return;                       // one line per candle lighting; Motzei follows on the card
    var dd = local(x.t, s.off);
    if (dd.getUTCMonth() !== mon) { o += (mon < 0 ? "" : "</optgroup>") + '<optgroup label="' + MONL[dd.getUTCMonth()] + " " + dd.getUTCFullYear() + '">'; mon = dd.getUTCMonth(); }
    o += '<option value="' + x.t + '"' + (x.t === HPICK ? " selected" : "") + ">" + DN[dd.getUTCDay()] + " " + dd.getUTCDate() + " " + MONL[dd.getUTCMonth()].slice(0, 3) + ", " + esc(x.r.memo || "Shabbat").replace("Shabbat", "Shabbos") + (x.r.mode === 1 ? " (second night)" : "") + "</option>";
  });
  return o + (mon < 0 ? "" : "</optgroup>");
}
function hpick(v) { HPICK = +v || 0; hero(true); }
// the next candle lighting / Motzei, from this device's times
function hero(force) {
  var s = DEVS[0].sum, el = $("hero"), ae = document.activeElement;
  if (!force && ae && ae.closest && ae.closest(".hero-pick")) return;   // not while the list is open
  if (s && s.ts !== undefined && !HYEAR) setTimeout(hyear, 500);
  if (!s || s.ts === undefined) { el.innerHTML = '<p class="hero-wait">Loading zmanim</p>'; return; }
  var seen = {}, zs = [];                       // one entry per zman (the script's info markers)
  s.next.forEach(function (e) { if ((e[4] === 1 || e[4] === 2) && e[1] === null && !seen[e[3]]) { seen[e[3]] = 1; zs.push(e); } });
  if (!zs.length) { el.innerHTML = '<p class="hero-wait">' + esc(statusNote(s) || "No candle lighting or Motzei in the next week") + "</p>"; return; }
  function name(e) { var i = e[2].indexOf(" - "), n = i > 0 ? e[2].slice(0, i) : e[2]; return mz(n) === "Motzei" ? "Motzei" : "candle lighting"; }   // Yom Tov night (second night, after nightfall) is candle lighting too
  function memo(e) { var i = e[2].indexOf(" - "); return i > 0 ? e[2].slice(i + 3) : ""; }
  var a = zs[0], b = zs[1], pick = "";
  if (HPICK && HYEAR) {                             // a Shabbos / Yom Tov chosen in the list: worked out in this browser
    var k = -1; HYEAR.some(function (e, j) { if (e.t === HPICK) { k = j; return true; } });
    if (k >= 0) { a = HYEAR[k].e; b = HYEAR[k + 1] ? HYEAR[k + 1].e : null; pick = " picked"; }
  }
  var dd = local(a[3], s.off), dl = dayLabel(a[3], s.ts, s.off);
  var when = DL[dd.getUTCDay()] + " " + dd.getUTCDate() + " " + MONL[dd.getUTCMonth()], he = heb(a[3], s.off, a[4] === 1);
  el.innerHTML =
    '<p class="hero-kind">' + (pick ? name(a).charAt(0).toUpperCase() + name(a).slice(1) : "Next " + name(a)) + " " + until(a[3], s.ts) + "</p>" +
    '<p class="hero-time">' + hm(a[3], s.off) + "</p>" +
    '<p class="hero-when">' + esc(when) + (he ? ' &ndash; <span class="hero-heb" lang="he" dir="rtl">' + esc(he) + "</span>" : "") + "</p>" +
    (b ? '<p class="hero-then">Then ' + name(b) + " " + (/^(Today|Tomorrow)$/.test(dayLabel(b[3], s.ts, s.off)) ? "" : "on ") + lc(dayLabel(b[3], s.ts, s.off)) + " at " + hm(b[3], s.off) + "</p>" : "") +
    '<div class="hero-pick"><select aria-label="Show another Shabbos or Yom Tov" onchange="hpick(this.value)" onfocus="hyear()">' + hopts() + "</select>" +
      (HPICK ? '<button onclick="hpick(0)">Today</button>' : "") + "</div>";
}

function atTxt(t, s) { return (/^(Today|Tomorrow)$/.test(dayLabel(t, s.ts, s.off)) ? "" : "on ") + lc(dayLabel(t, s.ts, s.off)) + " at " + hm(t, s.off); }
function sinceTxt(t, s) {                         // "today 16:00", "yesterday 23:30", "Friday 13:38", "Fri 23/10 13:38"
  var a = Math.floor((t + O(t, s.off)) / 86400), b = Math.floor((s.ts + O(s.ts, s.off)) / 86400), dd = local(t, s.off);
  return (a === b ? "today" : a === b - 1 ? "yesterday" : b - a < 7 ? DL[dd.getUTCDay()] : DN[dd.getUTCDay()] + " " + dd.getUTCDate() + "/" + (dd.getUTCMonth() + 1)) + " " + hm(t, s.off);
}
function cards() {
  var G = [], by = {}, last = { h: "" };               // rooms in the order of their first device; what has no room comes last
  DEVS.forEach(function (d, i) {
    var k = rkeyOf(d.room), g = k ? by[k] : last;
    if (!g) G.push(g = by[k] = { n: d.room, h: "", sen: null });
    if (k && isSens(d) && !g.sen) g.sen = [d, i]; else g.h += card(d, i);
  });
  var wait = DEVS.some(function (d) { return !d.room && !d.ld && !d.err && !d.dead; });
  $("cards").innerHTML = G.map(function (g) {
    return '<section class="room"><div class="room-h"><h2>' + esc(g.n) + "</h2>" + (g.sen ? senLine(g.sen[0], g.sen[1]) : "") + "</div>" + (g.h ? '<div class="cards">' + g.h + "</div>" : '<p class="hint">Only the sensor is in this room.</p>') + "</section>";
  }).join("") + (last.h ? '<section class="room">' + (G.length ? '<div class="room-h"><h2>' + (wait ? "Loading" : "No room") + "</h2></div>" : "") + '<div class="cards">' + last.h + "</div></section>" : "");
}
function senLine(d, i) {                          // the room's occupancy sensor, in its heading
  var s = d.sum && d.sum.sn, there = !!(s && !s[2] && s[1] && s[0] === 0);
  return '<button class="sen' + (there ? " is-there" : "") + '" onclick="pick(' + i + ')" aria-label="Occupancy sensor of ' + esc(d.room) + ": " + esc(d.err ? "not reachable" : ocTxt(d)) + ', open"><span class="lamp" aria-hidden="true"></span>' + esc(d.err ? "Sensor not reachable" : ocTxt(d)) + "</button>";
}
function card(d, i) {
    var s = d.sum, on = s && s.relay, note = d.err || statusNote(s) || yErev(d), nx = null, tz = s ? thZone(d) : null, nowTxt = "", setTxt = "";
    if (s) upcoming(d).some(function (e) { if ((e.on !== null || e.sp !== undefined) && !e.skip) { nx = e; return true; } });
    var nextTxt = !s ? "" : nx ? (nx.sp !== undefined ? "Set to " + c10(nx.sp) : "Turns " + (nx.on ? "on" : "off")) + " " + atTxt(nx.t, s) : "Nothing scheduled this week";
    if (tz) {                                     // temperature control: the pool now, its set-point (or override), the next real change
      on = tz.on;
      if (tz.ov && tz.ov.u && tz.ov.u <= s.ts) { tz.ov = null; tz.sp = tz.ss; }   // ended since the last reading
      nx = null;
      upcoming(d).some(function (e) { if (e.sp !== undefined && !e.skip && (e.sp !== tz.ss || !!e.sm !== !!tz.sm)) { nx = e; return true; } });
      nowTxt = tz.t === null ? "" : c10(tz.t);
      setTxt = tz.ov ? (tz.ov.u ? "Override until " + sinceTxt(tz.ov.u, s) : "Held until you cancel") :   // the set-point itself is in the - / +
        tz.sp !== null ? "On schedule" + (tz.spT ? " since " + sinceTxt(tz.spT, s) : "") : "";
      nextTxt = nx ? (tz.ov && !tz.ov.u ? "Schedules wait; next would be " : "Next: ") + spTxt(nx.sp, nx.sm) + " " + atTxt(nx.t, s) : "No set-point changes this week";
      if (!note && tz.why) note = tz.why === "Off" ? "Temperature control is off" : tz.why;
    }
    var ready = s && d.core !== undefined && !d.dead;
    if (isSens(d)) {                              // an occupancy sensor: no switch, only what it sees
      var sn = s && s.sn, there = !!(sn && sn[0] === 0);
      return '<article class="dev dev-oc' + (there ? " is-on" : "") + (d === SEL ? " is-sel" : "") + (ready ? "" : " is-wait") + '"><button class="dev-head" onclick="pick(' + i + ')" aria-label="' + esc(d.name) + ', occupancy sensor">' +
        '<span class="lamp" aria-hidden="true"></span><span class="dev-txt"><span class="dev-name">' + esc(d.name) + "</span>" +
        '<span class="dev-next">Occupancy sensor' + (d.ld && !d.room ? ", needs a room" : "") + '</span><span class="dev-now oc-now">' + esc(ocTxt(d)) + "</span>" + (d.err ? '<span class="dev-note">' + esc(d.err) + "</span>" : "") + "</span></button></article>";
    }
    if (s && s.wt) setTxt = "On until room empty";
    if (tz) return tcard(d, i, tz, on, ready, setTxt, nextTxt, note);
    return '<article class="dev' + (on ? " is-on" : "") + (d === SEL ? " is-sel" : "") + (ready ? "" : " is-wait") + '">' +
      '<button class="dev-head" onclick="pick(' + i + ')" aria-label="' + esc(d.name) + ', schedules and details">' +
        '<span class="lamp" aria-hidden="true"></span>' +
        '<span class="dev-txt"><span class="dev-name">' + esc(d.name) + "</span>" +
          (nowTxt ? '<span class="dev-now">' + esc(nowTxt) + "</span>" : "") +
          (setTxt ? '<span class="dev-next">' + esc(setTxt) + "</span>" : "") +
          (nextTxt ? '<span class="dev-next">' + esc(nextTxt) + "</span>" : "") +
          (note ? '<span class="dev-note">' + esc(note) + "</span>" : "") + "</span>" +
      "</button>" + smsMark(d, i) +
      tgl(on, "sw(" + i + "," + (on ? 0 : 1) + ")", d.name, !ready) +
    "</article>";
}
// Which outputs a text message can switch: the website keeps that on this Shelly (zmanim_sms, zmanim_sms_2, ...: [[":0", room, who, text, text], ...]),
// so the mark is there on the local IP address too. Nothing is kept there when the site has no SMS.
var SMSL = {};
function smsRead(kv) {
  var o = {}; Object.keys(kv).forEach(function (k) { if (!/^zmanim_sms(_\d+)?$/.test(k)) return; try { JSON.parse(kv[k]).forEach(function (x) { o[x[0]] = x; }); } catch (e) { } });
  if (JSON.stringify(o) !== JSON.stringify(SMSL)) { SMSL = o; cards(); }
}
function smsKey(d) { return (d.base ? d.base.replace(/^https?:\/\//, "") : "") + ":" + d.sw; }
function smsMark(d, i) {
  return SMSL[smsKey(d)] ? '<button class="smsm" onclick="smsShow(' + i + ')" aria-label="' + esc(d.name) + ': SMS, show how"><i><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 1h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H7l-4 4v-4H2a2 2 0 0 1-2-2V3a2 2 0 0 1 2-2z"/></svg>SMS</i></button>' : "";
}
function smsShow(i) {
  var d = DEVS[i], x = SMSL[smsKey(d)]; if (!x) return;
  $("smsd-in").innerHTML = "<h2>" + esc(d.name) + '</h2><p class="hint">Can be controlled by text</p><h3>Room</h3><p>' + esc(x[1]) + "</p><h3>Texts that work</h3><div>" + x.slice(3).map(function (t) { return '<span class="smsq">' + esc(t) + "</span>"; }).join("") + "</div><h3>Who may text</h3><p>" + esc(x[2]) + "</p>";
  $("smsd").showModal();
}
// today's date and the time on this Shelly's own clock, not the phone's: a wrong clock shows at once
function clockNow() {
  var s = DEVS[0].sum, el = $("now"), t, d; if (!el) return;
  if (!s) { el.textContent = "\u00a0"; return; }
  if (!s.ts) { el.textContent = "The clock of this Shelly isn't set"; return; }
  t = s.ts + (performance.now() - s.at) / 1000; d = local(t, s.off);
  var x = DL[d.getUTCDay()] + " " + d.getUTCDate() + " " + MONL[d.getUTCMonth()] + " " + d.getUTCFullYear(), h = "<span>" + x + "</span> <b>" + hm(t, s.off) + "</b>";
  if (el.innerHTML !== h) el.innerHTML = h;
}
setInterval(clockNow, 1000);
// a temperature card: name; the pool now with heating / idle and the set-point - / +; then the set-point, override and next change
function tcard(d, i, tz, on, ready, setTxt, nextTxt, note) {
  var v = d.ovp !== undefined ? d.ovp : tz.sp !== null ? tz.sp : tz.ss;
  var acts = tz.ov ? ' <span class="tsx">' + (tz.ov.u ? '<button onclick="tov(' + i + ',\'hold\')">Hold</button>' : "") + '<button onclick="tov(' + i + ',\'cancel\')">Cancel</button></span>' : "";
  return '<article class="dev dev-t' + (on ? " is-on" : "") + (d === SEL ? " is-sel" : "") + (ready ? "" : " is-wait") + '">' +
    '<button class="dev-head" onclick="pick(' + i + ')" aria-label="' + esc(d.name) + ', schedules and details">' +
      '<span class="lamp" aria-hidden="true"></span><span class="dev-name">' + esc(d.name) + "</span></button>" +
    '<div class="dt-mid">' +
      '<div class="dt-now"><span class="dt-temp">' + (tz.t === null ? "&ndash;" : esc(c10(tz.t))) + "</span>" +
        '<span class="dt-state">' + (tz.t === null ? "no reading" : (tz.sm ? (tz.tT && d.sum ? "at " + hm(tz.tT, d.sum.off) : "last reading") : "now") + (tz.why ? "" : tz.on ? ", heating" : ", idle")) + (tz.sm ? '<br><span class="dt-sm">Shabbos mode</span>' : "") + "</span></div>" +
      '<div class="tstep" role="group" aria-label="Set-point for ' + esc(d.name) + '">' +
        '<button class="tsb" onclick="tstep(' + i + ',-5)" aria-label="Lower the set-point">&minus;</button>' +
        '<span class="tsv" aria-live="polite">' + esc(c10(v)) + "</span>" +
        '<button class="tsb" onclick="tstep(' + i + ',5)" aria-label="Raise the set-point">+</button></div>' +
    "</div>" +
    '<div class="dt-lines">' +
      (setTxt ? '<p class="dev-next">' + esc(setTxt) + acts + "</p>" : "") +
      (nextTxt ? '<p class="dev-next">' + esc(nextTxt) + "</p>" : "") +
      (note ? '<p class="dev-note">' + esc(note) + "</p>" : "") +
    "</div></article>";
}
function tstep(i, dv) {
  var d = DEVS[i], tz = thZone(d); if (!tz) return;
  var lo = typeof tz.lo === "number" ? tz.lo : 50, hi = typeof tz.hi === "number" ? tz.hi : 450;
  var v = (d.ovp !== undefined ? d.ovp : tz.sp !== null ? tz.sp : tz.ss !== null ? tz.ss : 300) + dv;
  d.ovp = Math.max(lo, Math.min(hi, Math.round(v / 5) * 5));
  cards();
  clearTimeout(d.ovt);
  d.ovt = setTimeout(function () { tov(i, "set"); }, 1500);   // a moment after the last press: one change
}
function tov(i, what) {
  var d = DEVS[i], tz = thZone(d), s = d.sum, q; if (!tz || !s) return;
  if (what === "cancel") q = { ch: d.sw, x: 1 };
  else if (what === "hold") q = { ch: d.sw, sp: tz.ov.sp, u: 0 };
  else {
    var nx = null;                                  // until the next scheduled set-point; a hold stays a hold
    upcoming(d).some(function (e) { if (e.sp !== undefined && !e.skip) { nx = e; return true; } });
    q = { ch: d.sw, sp: d.ovp, u: tz.ov && !tz.ov.u ? 0 : nx ? nx.t : 0 };
  }
  thCmd(d, "ov=" + JSON.stringify(q)).then(function (st) {
    THS[d.base || ""] = { st: st, at: Date.now() }; d.ovp = undefined; cards();
  }).catch(function (e) { d.ovp = undefined; d.err = "Couldn't change the set-point (" + e.message + ")"; cards(); });
}
function tgl(on, act, label, off, bare, words) {  // on/off switch; bare = no On/Off word (schedule rows, where On/Off is the action); words = [on, off] instead of On/Off
  return '<button class="tgl' + (on ? " is-on" : "") + '" role="switch" aria-checked="' + !!on + '" aria-label="' + esc(label) + '"' +
    (off ? " disabled" : "") + ' onclick="event.stopPropagation();' + act + '">' + (bare ? "" : '<span class="tgl-t">' + (words ? words[on ? 0 : 1] : on ? "On" : "Off") + "</span>") + '<span class="tgl-k"></span></button>';
}
function sw(i, on) {
  var d = DEVS[i];
  core(d, on ? "cmd=on" : "cmd=off").then(function () { setTimeout(function () { refreshDev(d); }, 1200); })
    .catch(function (e) { d.err = "Couldn't switch (" + e.message + ")"; cards(); });
}
function pick(i) {
  var d = DEVS[i];
  if (d.core === undefined) return;
  SEL = SEL === d ? null : d;
  ED = null; msg(""); if ($("cpbox")) cpclose();
  if (SEL) sreset();
  document.body.classList.toggle("sheet-open", !!SEL);
  if (SEL) { OCF = null; tab(isSens(SEL) ? "oc" : "sch"); sform(); $("sform").hidden = true; $("sadd").hidden = false; }
  cards(); details();
  if (SEL) { $("sheet-in").scrollTop = 0; $("det-close").focus(); refreshDev(d, true); thShow(d); }
}
var TAB = "sch";
function tab(t) {
  TAB = t;
  if (t === "tmp") thRender();
  ["sch", "up", "hist", "tmp", "oc"].forEach(function (k) {
    $("t-" + k).hidden = k !== t;
    var b = $("tb-" + k); b.setAttribute("aria-selected", k === t); b.classList.toggle("on", k === t);
  });
}
document.addEventListener("keydown", function (e) { if (e.key === "Escape" && SEL && $("cpbox").hidden) pick(DEVS.indexOf(SEL)); });

// ------------------------------------------------------------------ details of the selected device
var ED = null;
function details() {
  var el = $("detail");
  if (!SEL) { el.hidden = true; return; }
  el.hidden = false;
  var d = SEL, s = d.sum;
  $("det-name").textContent = d.name;
  $("det-bar").classList.toggle("is-on", !!(s && s.relay));
  var oc = isSens(d); $("tb-sch").hidden = $("tb-up").hidden = oc; $("tb-oc").hidden = !oc; if (oc) ocShow(d);
  $("det-state").innerHTML = oc ? "" : s ? tgl(s.relay, "sw(DEVS.indexOf(SEL)," + (s.relay ? 0 : 1) + ")", d.name, d.core === undefined || d.dead) : "";
  var up = upcoming(d);
  $("up").innerHTML = !s ? '<li class="empty">Loading</li>' : up.length ? up.map(function (e) {
    var spx = e.sp !== undefined;
    return '<li class="ev' + (e.skip ? " skip" : "") + (e.on === null && !spx ? " info" : "") + '">' +
      '<span class="ev-when">' + esc(dayLabel(e.t, s.ts, s.off)) + "<b>" + hm(e.t, s.off) + "</b></span>" +
      '<span class="ev-act ' + (spx ? "on" : e.on === null ? "" : e.on ? "on" : "off") + '">' + (spx ? c10(e.sp).replace(" °C", "°") : e.on === null ? "" : e.on ? "On" : "Off") + "</span>" +
      '<span class="ev-why">' + esc(e.why) + "</span></li>";
  }).join("") : '<li class="empty">Nothing in the next 7 days</li>';
  $("hist").innerHTML = !s ? "" : s.hist.length ? s.hist.map(function (e) {
    var p = typeof e[3] === "number" ? [dmy(e[3], s.off), hm(e[3], s.off)] : String(e[0]).split(/ (?=\d\d:)/);   // v8.2 sends "Fri 09/10 18:25" only
    return '<li class="ev"><span class="ev-when">' + esc(p[0]) + "<b>" + esc(p[1] || "") + '</b></span><span class="ev-act ' + (e[1] ? "on" : "off") + '">' + (e[1] ? "On" : "Off") + '</span><span class="ev-why">' + esc(hwhy(d, e[2])) + "</span></li>";
  }).join("") : '<li class="empty">No switching recorded yet</li>';
  slist(); ishow();
}

var OCF = null;                                   // the sensor whose minutes are in the form
function ocShow(d) {
  var l = DEVS.filter(function (x) { return x !== d && x.kind !== "sensor" && d.room && rkeyOf(x.room) === rkeyOf(d.room); });
  $("oc-now").textContent = ocTxt(d);
  $("oc-room").textContent = !d.room ? "It has no room yet. Choose one in Settings, Manage devices." : "Room: " + d.room + ". " +
    (l.length ? "“Until room empty” can be used on: " + l.map(function (x) { return x.name; }).join(", ") + "." : "No lights are in this room yet. Put them in it in Settings, Manage devices.");
  if (OCF !== d) { OCF = d; $("oc1").value = (d.rocc || OCD)[0]; $("oc2").value = (d.rocc || OCD)[1]; $("ocmsg").textContent = ""; }
}
function ocSave() {
  var d = SEL, a = Math.round(+$("oc1").value), b = Math.round(+$("oc2").value);
  if (!(a >= 1 && a <= 240)) { $("ocmsg").textContent = "Minutes empty must be 1 to 240"; return; }
  if (!(b >= 5 && b <= 720)) { $("ocmsg").textContent = "Without an answer must be 5 to 720 minutes"; return; }
  $("ocmsg").textContent = "Saving";
  mapSet(d.base, "zmanim_rocc", d.sw, [a, b]).then(function () { d.rocc = [a, b]; return ocSync(); })
    .then(function () { $("ocmsg").textContent = "Saved. It counts from the next press."; }).catch(function (e) { $("ocmsg").textContent = "Failed: " + e.message; });
}
function mapSet(base, key, sw, v) {               // one output's value in a map on its device
  return rpcAt(base, "KVS.Get", { key: key }).then(function (r) { return JSON.parse(r.value) || {}; }).catch(function () { return {}; })
    .then(function (m) { if (v) m[sw] = v; else delete m[sw]; return rpcAt(base, "KVS.Set", { key: key, value: JSON.stringify(m) }); });
}
// scripts before v8.9 say "Havdalah": shown as Motzei
function mz(w) { return String(w).replace(/^((?:Boot restore \(|boot \()?)Havdalah/, "$1Motzei"); }
function hwhy(d, w) {                            // the Shelly's own source names, in plain words
  w = mz(w || "");
  if (w === "Manual (loopback)") return THC[d.base || ""] ? "Temperature control" : "Another script";
  return w.replace("(SHC)", "(Shelly app)").replace("(WS_in)", "(another device)").replace("(http)", "(web request)").replace("(button)", "(wall switch)").replace("(switch)", "(wall switch)");
}
// ---- schedules
function dtxt(d) { return d.length === 7 ? "Every day" : d.map(function (x) { return DN[x]; }).join(", "); }
function rtxt(r) {
  return (r[0] === 1 ? "Candle lighting" : "Motzei") + (r[1] ? ", " + Math.abs(r[1]) + " min " + (r[1] < 0 ? "before" : "after") : "");
}
function slist() {
  var d = SEL, s = d.sum, paused = (s && s.paused) || [], ok = ytOk(d), h = "", y = "", z = "", er = yErev(d);
  (d.sj || []).forEach(function (j, i) {
    var p = paused.indexOf(j.id) >= 0, skip = d.sk.indexOf(j.id) >= 0, old = ok && !isWd(d, j);
    var what = j.a === "sp" ? spTxt(j.sp, j.sm) : j.a !== null ? (j.a ? "On" : "Off") : (j.m === "Shelly.Update" ? "Firmware update" : esc(j.m || "Other action"));
    var tags = (skip ? '<span class="tag">Skips ' + skDays(d) + "</span>" : old && j.a !== null ? '<span class="tag">Runs on Yom Tov too</span>' : "") + (p ? '<span class="tag">Paused now</span>' : "") + itag(d, j.ia);
    var body = '<span class="sch-when">' + (j.t || "Custom") + "</span>" +
        '<span class="sch-what ' + (j.a === null ? "" : j.a ? "on" : "off") + '">' + what + "</span>" +
        '<span class="sch-days">' + (j.t ? dtxt(j.d) : esc(j.ts)) + "</span>" + (tags ? '<span class="sch-tags">' + tags + "</span>" : "");
    h += '<li class="sch' + (j.en || p ? "" : " off") + '">' +
      (j.fx ? '<button class="sch-main" onclick="sedit(' + i + ')" aria-label="Edit ' + esc(j.t + " " + what) + '">' + body + '<span class="sch-go" aria-hidden="true"></span></button>'
            : '<div class="sch-main">' + body + '<span class="sch-ctl"><button onclick="sktog(' + i + ')">' + (skip ? "Run on " : "Skip ") + (ytOnly(d) ? "Yom Tov" : "Shabbos") + '</button><button onclick="sdel(' + i + ')">Delete</button></span></div>') +
      tgl(j.en || p, "sen(" + i + ")", (j.t || "Schedule") + " schedule active", false, true) + "</li>";
  });
  (d.yj || []).map(function (r, i) { return [r, i]; }).sort(function (a, b) { return a[0][1] - b[0][1] || a[0][0] - b[0][0]; }).forEach(function (x) {
    var r = x[0], i = x[1], it = typeof r[6] === "number" ? "" : itag(d, r[5] || "");
    y += '<li class="sch' + (r[4] ? "" : " off") + '"><button class="sch-main" onclick="yedit(' + i + ')" aria-label="Edit ' + esc(mhm(r[0]) + " " + yAct(r) + ", " + ytxt(r)) + '"><span class="sch-when">' + mhm(r[0]) + "</span>" +
        '<span class="sch-what ' + (typeof r[6] === "number" || r[3] ? "on" : "off") + '">' + yAct(r) + '</span><span class="sch-days">' + esc(ytxt(r)) + "</span>" + (it ? '<span class="sch-tags">' + it + "</span>" : "") +
        '<span class="sch-go" aria-hidden="true"></span></button>' + tgl(r[4], "yen(" + i + ")", mhm(r[0]) + " Yom Tov schedule active", false, true) + "</li>";
  });
  (d.rj || []).forEach(function (r, i) {
    var it = typeof r[6] === "number" ? "" : itag(d, r[5] || "");
    z += '<li class="sch zman' + (r[4] ? "" : " off") + '">' +
      '<button class="sch-main" onclick="redit(' + i + ')" aria-label="Edit ' + esc(rtxt(r)) + '"><span class="sch-when">' + rtxt(r) + "</span>" +
        '<span class="sch-what ' + (typeof r[6] === "number" || r[2] ? "on" : "off") + '">' + (typeof r[6] === "number" ? spTxt(r[6], r[7]) : r[2] ? "On" : "Off") + "</span>" +
        '<span class="sch-days">' + (r[3] ? FL[r[3]] : "Every time") + "</span>" + (it ? '<span class="sch-tags">' + it + "</span>" : "") +
        '<span class="sch-go" aria-hidden="true"></span></button>' +
      tgl(r[4], "ren(" + i + ")", rtxt(r) + " schedule active", false, true) + "</li>";
  });
  function hd(t, l) { return l ? '<li class="sch-h"><h4>' + t + "</h4></li>" + l : ""; }
  $("sl").innerHTML = (er ? '<li class="sch-w">' + esc(er) + ". The weekday schedules don't run that day, so it stays as it was.</li>" : "") +
    (ok ? hd("Weekdays", h) + hd("Yom Tov", y) + hd("Candle lighting and Motzei", z) : h + z) || '<li class="empty">No schedules yet.</li>';
  $("cpall").hidden = !((d.sj || []).some(function (j) { return j.fx; }) || (d.rj || []).length || (d.yj || []).length);
}

// ---- copy schedules to another device or output
var CP = null;                                    // { d: source, items: [{j}|{r}], label }
function cptargets(src) { return DEVS.filter(function (x) { return x !== src && x.core !== undefined && !x.dead && !isSens(x); }); }
function cpopen(kind, i) {
  var d = SEL, items = [], label;
  if (kind === "all") {
    (d.sj || []).forEach(function (j) { if (j.fx) items.push({ j: j }); });
    (d.rj || []).forEach(function (r) { items.push({ r: r }); });
    (d.yj || []).forEach(function (r) { items.push({ y: r }); });
    label = "all " + items.length + " schedules";
  } else if (kind === "j") { var j = d.sj[i]; items.push({ j: j }); label = "the " + j.t + " " + (j.a === "sp" ? spTxt(j.sp, j.sm) : j.a ? "On" : "Off") + " schedule (" + dtxt(j.d) + ")"; }
  else if (kind === "y") { var q = d.yj[i]; items.push({ y: q }); label = "the " + mhm(q[0]) + " " + yAct(q) + " schedule (" + ytxt(q) + ")"; }
  else { var r = d.rj[i]; items.push({ r: r }); label = "the " + rtxt(r) + " " + (typeof r[6] === "number" ? spTxt(r[6], r[7]) : r[2] ? "On" : "Off") + " schedule"; }
  var all = cptargets(d);
  if (!all.length) { msg("There's no other device or output to copy to."); return; }
  msg("Checking the outputs");
  // temperature schedules go only to temperature outputs, on/off schedules only to the others
  Promise.all(all.map(cpkind)).then(function () {
    var ts = all.filter(function (t) { return items.some(function (it) { return cpfits(it, t); }); });
    if (!ts.length) { msg(cpmix(items) === 1 ? "There's no other temperature output to copy to." : "There's no other on/off output to copy to."); return; }
    CP = { d: d, items: items };
    $("cplabel").textContent = "Copy " + label + " to";
    $("cpto").innerHTML = '<option value="*">All other ' + (cpmix(items) === 1 ? "temperature outputs" : cpmix(items) === 0 ? "on/off outputs" : "devices and outputs") + "</option>" +
      ts.map(function (x) { return '<option value="' + DEVS.indexOf(x) + '">' + esc(x.name) + (x.thz ? " (temperature)" : "") + "</option>"; }).join("");
    $("cpbox").hidden = false; msg(cpmix(items) === 2 ? "Temperature schedules go only to temperature outputs, on/off schedules only to the others." : "");
    $("cpbox").scrollIntoView({ behavior: "smooth", block: "center" });
  });
}
function cptemp(it) { return it.j ? it.j.a === "sp" : typeof (it.r || it.y)[6] === "number"; }
function cpfits(it, t) { return cptemp(it) === !!t.thz && (!it.y || ytOk(t)); }
function cpmix(items) {                           // 0 all on/off, 1 all temperature, 2 both
  var n = items.filter(cptemp).length; return n === items.length ? 1 : n ? 2 : 0;
}
function cpkind(t) {                              // is the target a temperature output? (its thermo settings exist)
  if (t.thz !== undefined) return Promise.resolve(t.thz);
  return rpcAt(t.base, "KVS.Get", { key: "thermo_z" + t.sw }).then(function (r) { t.thz = !!(r && r.value); }, function () { t.thz = false; });
}
function cpclose() { CP = null; $("cpbox").hidden = true; }
function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
function cpgo() {
  if (!CP) return;
  var v = $("cpto").value, src = CP.d, items = CP.items;
  var ts = (v === "*" ? cptargets(src) : [DEVS[+v]]).filter(function (t) { return items.some(function (it) { return cpfits(it, t); }); });
  var done = [], skipped = [], errs = [], nosens = [];
  msg("Copying");
  ts.reduce(function (p, t) {
    return p.then(function () {
      // fresh copy of the target's schedules first, so nothing on it is overwritten or doubled
      return loadSchedules(t).then(function () {
        var rj = (t.rj || []).slice(), yj = (t.yj || []).slice(), newR = 0, newY = 0, q = Promise.resolve();
        items.forEach(function (it) {
          if (!cpfits(it, t)) return;               // temperature only to temperature outputs, on/off only to the others
          if (ocUses(it.j ? it.j.ia : (it.r || it.y)[5]) && ocWhy(t)) { nosens.push(t.name); return; }
          if (it.r) {
            if (rj.some(function (x) { return same(x.slice(0, 4), it.r.slice(0, 4)); })) { skipped.push(t.name); return; }
            rj.push(it.r.slice()); newR++;
            return;
          }
          if (it.y) {
            if (yj.some(function (x) { return same(x.slice(0, 4), it.y.slice(0, 4)) && x[6] === it.y[6]; })) { skipped.push(t.name); return; }
            yj.push(it.y.slice()); newY++;
            return;
          }
          var j = it.j;
          if ((t.sj || []).some(function (x) { return x.fx && x.ts === j.ts && x.a === j.a && x.sp === j.sp && !!x.sm === !!j.sm; })) { skipped.push(t.name); return; }
          q = q.then(function () {
            return rpcAt(t.base, "Schedule.Create", { enable: j.en, timespec: j.ts, calls: jcalls(t, j.a, j.ia, j.sp, j.sm) })
              .then(function (c) { done.push(t.name); if (src.sk.indexOf(j.id) >= 0) return skset(t, c.id, true); if (isWd(src, j)) return ytOk(t) ? wdset(t, c.id, true) : skset(t, c.id, true); });
          });
        });
        if (newR) q = q.then(function () {
          var val = JSON.stringify(rjEnc(rj));
          if (val.length > 250) throw new Error("too many zman schedules for its storage");
          return rpcAt(t.base, "KVS.Set", { key: rkey(t), value: val }).then(function () { done.push(t.name); return core(t, "cmd=refresh"); });
        });
        if (newY) q = q.then(function () { t.yj = yj; return ysave(t).then(function () { done.push(t.name); }); });
        return q;
      }).catch(function (e) { errs.push(t.name + ": " + e.message); })
        .then(function () { return refreshDev(t, true); });
    });
  }, Promise.resolve()).then(function () {
    function uniq(a) { return a.filter(function (x, i) { return a.indexOf(x) === i; }); }
    cpclose();
    msg((done.length ? "Copied to " + uniq(done).join(", ") + "." : "Nothing copied.") +
      (skipped.length ? " Already there on " + uniq(skipped).join(", ") + "." : "") +
      (nosens.length ? " Left out, no occupancy sensor in the room: " + uniq(nosens).join(", ") + "." : "") +
      (errs.length ? " Failed: " + errs.join("; ") : ""));
  });
}
function msg(t) { $("smsg").textContent = t || ""; }
function after(p) {                              // run a change, then reload this device's schedules and status
  var d = SEL; msg("Saving");
  return p.then(function () { return refreshDev(d, true); }).then(function () { return iforce(d); }).then(function () { return spforce(d); }).catch(function (e) { msg("Failed: " + e.message); throw e; });
}
function lset(d, key, prop, id, on) {            // a list of schedule ids is one per device, shared by its relays: read it fresh first
  return rpcAt(d.base, "KVS.Get", { key: key }).then(function (r) { return JSON.parse(r.value); }).catch(function () { return []; })
    .then(function (l) {
      var i = l.indexOf(id); if (on ? i >= 0 : i < 0) return;
      if (on) l.push(id); else l.splice(i, 1);
      DEVS.forEach(function (x) { if (x.base === d.base) x[prop] = l.slice(); });
      return rpcAt(d.base, "KVS.Set", { key: key, value: JSON.stringify(l) });
    });
}
function skset(d, id, on) { return lset(d, "zmanim_skip", "sk", id, on); }
function wdset(d, id, on) { return ytOk(d) ? lset(d, "zmanim_wd", "wd", id, on).then(function () { return core(d, "cmd=refresh"); }) : Promise.resolve(); }
function sktog(i) { var d = SEL, j = d.sj[i]; after(skset(d, j.id, d.sk.indexOf(j.id) < 0)).then(function () { msg(""); }); }
function sen(i) {
  var d = SEL, j = d.sj[i];
  if (((d.sum && d.sum.paused) || []).indexOf(j.id) >= 0) { msg(isWd(d, j) ? "Paused for Yom Tov. It carries on the day after." : "Paused for Shabbos/Yom Tov. It resumes at Motzei Shabbos / YT."); return; }
  after(rpcAt(d.base, "Schedule.Update", { id: j.id, enable: !j.en })).then(function () { msg(""); });
}
function sdel(i) {
  var d = SEL, id = d.sj[i].id;
  if (confirm("Delete this schedule?")) after(rpcAt(d.base, "Schedule.Delete", { id: id }).then(function () { return skset(d, id, false); }).then(function () { return wdset(d, id, false); })).then(function () { sclose(); msg("Deleted"); });
}
function rsave(d) {
  var v = JSON.stringify(rjEnc(d.rj));
  if (v.length > 250) return Promise.reject(new Error("too many zman schedules for the device's storage"));
  return rpcAt(d.base, "KVS.Set", { key: rkey(d), value: v }).then(function () { return core(d, "cmd=refresh"); })
    .then(function () { return new Promise(function (ok) { setTimeout(ok, 2500); }); });
}
function ysave(d) {
  var v = JSON.stringify(rjEnc(d.yj || []));
  if (v.length > 250) return Promise.reject(new Error("too many Yom Tov schedules on this output for the device's storage"));
  return rpcAt(d.base, "KVS.Set", { key: ikey(d, "zmanim_yt"), value: v }).then(function () { return core(d, "cmd=refresh"); })
    .then(function () { return new Promise(function (ok) { setTimeout(ok, 2500); }); });
}
function ychange(f) { var d = SEL, old = JSON.stringify(d.yj || []); d.yj = d.yj || []; f(d.yj); return after(ysave(d).catch(function (e) { d.yj = JSON.parse(old); throw e; })); }
function yen(i) { ychange(function (l) { l[i][4] = l[i][4] ? 0 : 1; }).then(function () { msg(""); }); }
function ydel(i) { if (confirm("Delete this schedule?")) ychange(function (l) { l.splice(i, 1); }).then(function () { sclose(); msg("Deleted"); }); }
function rchange(f) { var d = SEL, old = JSON.stringify(d.rj || []); d.rj = d.rj || []; f(d.rj); return after(rsave(d).catch(function (e) { d.rj = JSON.parse(old); throw e; })); }
function ren(i) { rchange(function (rj) { rj[i][4] = rj[i][4] ? 0 : 1; }).then(function () { msg(""); }); }
function scopy() { var d = SEL; if (typeof ED === "string") cpopen(ED.charAt(0), +ED.slice(1)); else cpopen("j", d.sj.map(function (j) { return j.id; }).indexOf(ED)); }
function sdelEd() { var d = SEL; if (typeof ED === "string") (ED.charAt(0) === "y" ? ydel : rdel)(+ED.slice(1)); else sdel(d.sj.map(function (j) { return j.id; }).indexOf(ED)); }
function sadd() { sreset(); msg(""); $("sform").hidden = false; $("sadd").hidden = true; $("sform").scrollIntoView({ behavior: "smooth", block: "nearest" }); }
function sclose() { sreset(); msg(""); $("sform").hidden = true; $("sadd").hidden = false; }
function rdel(i) { if (confirm("Delete this schedule?")) rchange(function (rj) { rj.splice(i, 1); }).then(function () { sclose(); msg("Deleted"); }); }

function hclear() {
  var d = SEL; if (!d || !confirm("Clear the switching history for " + d.name + "?")) return;
  (d.sum && d.sum.chs ? core(d, "cmd=clear")                       // v8.4: per relay
    : evalAt(d.base, d.core, 'history=[];call("KVS.Set",{key:"zmanim_hist",value:"[]"});1'))
    .then(function () { return refreshDev(d); })
    .catch(function (e) { alert("Couldn't clear: " + e.message); });
}

// ---- the input (push button / wall switch): what a press does, per schedule
// Device keeps: zmanim_in = "e,s" (e: use presses, s: not on Shabbos/Yom Tov); zmanim_ia = the rule now in force.
// A rule is "" (press does nothing) or "a1,m1,s2,a2,m2" - see the script (v8.5).
function ion(d) { return !!d && String(d.inp || "").charAt(0) === "1"; }
function iok(d) { return !!(d && d.sum && d.sum.v >= 85); }
function jcalls(d, on, ia, sp, sm) {             // a time schedule: switch, plus (input in use) the press rule from then on; or set a temperature
  if (on === "sp") return [{ method: "KVS.Set", params: { key: "thermo_sp" + d.sw, value: String(spEnc(sp, sm)) } }];
  var c = [{ method: "Switch.Set", params: { id: d.sw, on: on } }];
  if (ia !== null && ia !== undefined) c.push({ method: "KVS.Set", params: { key: ikey(d, "zmanim_ia"), value: ia } });
  return c;
}
function itxt(rs) {
  if (!rs) return "Press does nothing";
  var p = rs.split(",").map(Number);
  function a(on, m) { return (on ? "on" : "off") + (m === OC ? " until room empty" : m ? " for " + m + " min" : ""); }
  return "Press: " + a(p[0], p[1]) + (p[1] ? (p[2] ? ", again: " + a(p[3], p[4]) : ", again: nothing") : "");
}
function isent(rs) {                            // the rule in words: "a press turns it on for 20 min; a second press ..."
  if (!rs) return "a press does nothing";
  var p = rs.split(",").map(Number);
  function a(on, m) { return "turns it " + (on ? "on" : "off") + (m === OC ? " until room empty" : m ? " for " + m + " min" : " until the next schedule"); }
  return "a press " + a(p[0], p[1]) + (p[1] ? "; a second press before that " + (p[2] ? a(p[3], p[4]) : "does nothing") : "");
}
function itag(d, rs) { return ion(d) && rs !== undefined && rs !== null ? '<span class="tag">' + esc(itxt(rs)) + "</span>" + (ocUses(rs) && d.ld && ocWhy(d) ? '<span class="tag tag-w">No sensor in its room: ends after ' + OCD[1] / 60 + " hours</span>" : "") : ""; }
function ipShow() {                              // the output's input settings, in Manage devices
  var d = OD; if (!d) return;
  var ok = iok(d), on = ok && ion(d);
  $("iold").hidden = ok; $("iset").hidden = !ok;
  $("ien").checked = on; $("ish").checked = ok && (!on || String(d.inp || "").charAt(2) === "1"); $("ish").disabled = !on;          // first time on: "Ignore it on Shabbos and Yom Tov" is ticked
  $("inow").hidden = !on;
  if (on) $("inow").textContent = "Right now: " + isent(d.ia) +
    (String(d.inp).charAt(2) === "1" && d.sum && d.sum.holy ? " (but it's Shabbos/Yom Tov, so presses are ignored)" : "") + ".";
}
function ishow() {                               // input part of the schedule form
  var d = SEL; if (!d) return;
  var ok = iok(d), on = ok && ion(d);
  $("ifm").hidden = !on || $("sac").value === "sp";
  var act = $("iac").value === "1", tm = act && $("im1").value === "1";
  var no = ocWhy(d), oc1 = act && $("im1").value === "2", s2 = $("is2").value !== "0";
  [["im1", "ia1"], ["im2", "is2"]].forEach(function (x) { var o = $(x[0]).options[2], off = $(x[1]).value === "off"; o.disabled = !!no || off; if (off && $(x[0]).value === "2") $(x[0]).value = "0"; });
  oc1 = act && $("im1").value === "2"; tm = act && $("im1").value === "1";
  $("ioc").hidden = !act; $("ioc").textContent = no || "“Until room empty”: " + d.room + " must be empty for " + ocSens(d).rocc[0] + " minutes. A schedule still switches it on time, and on Shabbos and Yom Tov the sensor is off, so such a press does nothing.";
  $("ifirst").hidden = !act; $("in1").hidden = !tm; $("isec").hidden = !(tm || oc1);
  $("im2l").hidden = !s2; $("in2").hidden = !(s2 && $("im2").value === "1");
}
function ifill(rs) {
  var p = rs ? rs.split(",").map(Number) : null;
  $("iac").value = p ? "1" : "0";
  function m(x) { return x === OC ? "2" : x ? "1" : "0"; }
  $("ia1").value = p && !p[0] ? "off" : "on"; $("im1").value = p ? m(p[1]) : "0"; $("in1").value = (p && p[1] !== OC && p[1]) || 20;
  $("is2").value = p && p[2] ? (p[3] ? "on" : "off") : "0"; $("im2").value = p ? m(p[4]) : "0"; $("in2").value = (p && p[4] !== OC && p[4]) || 20;
  ishow();
}
function iread() {                               // the form's rule, or false if a number is wrong
  if ($("iac").value !== "1") return "";
  function mins(sel, inp) {
    if ($(sel).value === "2") { var no = ocWhy(SEL); if (no) { msg(no); throw 0; } return OC; }
    if ($(sel).value !== "1") return 0;
    var m = Math.round(+$(inp).value);
    if (!(m >= 1 && m <= 720)) { msg("Press minutes must be between 1 and 720"); throw 0; }
    return m;
  }
  try {
    var m1 = mins("im1", "in1"), s2 = m1 ? $("is2").value : "0", m2 = s2 !== "0" ? mins("im2", "in2") : 0;
    return [$("ia1").value === "on" ? 1 : 0, m1, s2 !== "0" ? 1 : 0, s2 === "on" ? 1 : 0, m2].join(",");
  } catch (e) { return false; }
}
function spforce(d) {                           // after a change: the set-point of the time schedule that ran last
  if (!d.thz || !d.sum || !d.sum.ts) return;
  var best = lastRun(d, function (j) { return j.a === "sp"; });
  if (best) return rpcAt(d.base, "KVS.Set", { key: "thermo_sp" + d.sw, value: String(spEnc(best.sp, best.sm)) })
    .then(function () { if (THC[d.base || ""]) return thCmd(d, "reload"); });
}
function iforce(d) {                            // after a change: put the rule of the time schedule that ran last in force now
  if (!ion(d) || !iok(d) || !d.sum || !d.sum.ts) return;
  var best = lastRun(d, function (j) { return j.ia !== null; });
  if (best) return rpcAt(d.base, "KVS.Set", { key: ikey(d, "zmanim_ia"), value: best.ia }).then(function () { d.ia = best.ia; if (d === SEL) ishow(); if (d === OD) ipShow(); });
}
function isave() {                               // tick boxes: save on the device, input Detached, schedules carry a press rule
  var d = OD, en = $("ien").checked, sh = $("ish").checked;
  $("imsg").textContent = "Saving";
  var p = rpcAt(d.base, "KVS.Set", { key: ikey(d, "zmanim_in"), value: (en ? "1" : "0") + "," + (sh ? "1" : "0") })
    .then(function () { return rpcAt(d.base, "Switch.SetConfig", { id: d.sw, config: { in_mode: "detached" } }); });
  if (en && !ion(d)) p = p.then(function () {    // first time on: existing time schedules get "press does nothing" until edited
    return (d.sj || []).filter(function (j) { return j.fx && j.ia === null; }).reduce(function (q, j) {
      return q.then(function () { return rpcAt(d.base, "Schedule.Update", { id: j.id, calls: jcalls(d, j.a, "") }); });
    }, Promise.resolve());
  });
  p.then(function () { d.inp = (en ? "1" : "0") + "," + (sh ? "1" : "0"); return refreshDev(d, true); }).then(function () { return iforce(d); })
    .then(function () { $("imsg").textContent = en ? "Saved. Set what a press does on each schedule." : "Saved. Presses now do nothing."; })
    .then(function () { ipShow(); if (d === SEL) ishow(); })
    .catch(function (e) { $("imsg").textContent = "Failed: " + e.message; ipShow(); });
}

// ---- temperature control (thermo script, e.g. mikvah pools) - one zone per relay
var THC = {};                                     // per device (base): thermo script id, or null
function thFind(d) {
  var b = d.base || "";
  if (THC[b] !== undefined) return Promise.resolve(THC[b]);
  return rpcAt(d.base, "Script.List").then(function (r) {
    var run = (r.scripts || []).filter(function (x) { return x.running && x.id !== d.core; }), found = null;
    return run.reduce(function (p, x) {
      return p.then(function () { if (found !== null) return; return evalAt(d.base, x.id, "typeof thermoCmd").then(function (t) { if (t === "function") found = x.id; }).catch(function () {}); });
    }, Promise.resolve()).then(function () { THC[b] = found; return found; });
  }).catch(function () { return null; });
}
function thShow(d) {
  $("tb-tmp").hidden = true;
  thFind(d).then(function (id) {
    if (id === null) { d.thz = false; return; }
    if (SEL === d) $("tb-tmp").hidden = false;
    return rpcAt(d.base, "KVS.Get", { key: "thermo_z" + d.sw }).then(function (r) { d.thz = true; try { d.thc = JSON.parse(r.value); } catch (e) { d.thc = null; } }, function () { d.thz = false; })
      .then(function () { if (SEL === d) { sform(); slist(); } });
  });
}
var THS = {};                                     // per device (base): the thermo status for the cards, {st, at}
function thCard(d) {                              // after a refresh: the thermo status, at most once in 12 s per Shelly
  var b = d.base || "", c = THS[b];
  if (THC[b] === null || (c && Date.now() - c.at < 12000)) return Promise.resolve();
  return thFind(d).then(function (id) {
    if (id === null) return;
    return thCmd(d, "").then(function (st) { THS[b] = { st: st, at: Date.now() }; cards(); });
  }).catch(function () { });
}
function thZone(d) { var c = THS[d.base || ""]; return c ? (c.st.z || []).filter(function (x) { return x.ch === d.sw; })[0] || null : null; }
function thCmd(d, q) { return evalAt(d.base, THC[d.base || ""], "thermoCmd(" + JSON.stringify(q || "") + ")").then(function (v) { return typeof v === "string" ? JSON.parse(v) : v; }); }
function c10(v) { return v === null || v === undefined ? "–" : (v / 10).toFixed(1) + "\u00a0°C"; }
function thDays(m) { var a = []; for (var i = 0; i < 7; i++) if (m & (1 << i)) a.push(i); return dtxt(a); }
var TH = null;                                     // what's shown: {d, st, z, cfg, s}
function thRender() {
  var d = SEL; if (!d || THC[d.base || ""] === undefined || THC[d.base || ""] === null) return;
  Promise.all([thCmd(d, ""), rpcAt(d.base, "KVS.Get", { key: "thermo_z" + d.sw }).then(function (r) { return JSON.parse(r.value); }).catch(function () { return null; })])
    .then(function (a) {
      if (SEL !== d) return;
      var st = a[0], z = (st.z || []).filter(function (x) { return x.ch === d.sw; })[0] || null;
      THS[d.base || ""] = { st: st, at: Date.now() };
      TH = { d: d, st: st, z: z };
      thStatus(); thChart(d);
      if (!a[1]) $("thst").innerHTML = '<p class="hint">Temperature control isn\'t set up on this output yet.</p><div class="row"><button class="primary" onclick="osettings()">Set it up</button></div>';
    }).catch(function (e) { $("thst").innerHTML = '<p class="empty">Not reachable just now (' + esc(e.message) + ")</p>"; });
}
function thStatus() {
  var z = TH.z, s = TH.d.sum;
  if (!z) return;
  var n1 = null; if (s) upcoming(TH.d).some(function (e) { if (e.sp !== undefined && !e.skip) { n1 = e; return true; } });
  var nx = n1 ? " · " + dayLabel(n1.t, s.ts, s.off) + " " + hm(n1.t, s.off) + " → " + c10(n1.sp) : "";
  var state = z.on ? '<span class="th-chip on">Heating</span>' : '<span class="th-chip">Not heating' + (z.why ? ": " + esc(z.why) : "") + "</span>";
  $("thst").innerHTML =
    '<div class="th-now"><span class="th-t">' + c10(z.t) + '</span><span class="th-sp">set-point ' + c10(z.sp) + esc(nx) + "</span></div>" +
    '<div class="th-chips">' + state +
      (z.on && z.run >= 60 ? '<span class="th-chip">On for ' + Math.round(z.run / 60) + " min</span>" : "") + "</div>" +
    (z.f ? '<div class="th-fault"><b>' + esc(z.f) + '</b> Heating is stopped until you reset it. Check the system first. <button onclick="thReset()">Reset</button></div>' : "");
}
// Graph: pool temperature (line), set-point (dashed step), heating (shaded bands). One axis, °C.
// 24 h: 5-minute points in the Shelly's memory; 7 days: hourly points kept on the Shelly;
// 30 days / all kept: the Google Sheet the Shelly sends its readings to (Apps Script zmanim_temperature_log.gs).
var THG = null, THR = "d";
var B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
function thDec(s, start, step) {                 // packed points -> [{t: end of the step, v, sp, m}]
  var out = [];
  function n2(i) { return B64.indexOf(s.charAt(i)) * 64 + B64.indexOf(s.charAt(i + 1)); }
  for (var i = 0; i + 5 <= s.length; i += 5) {
    var a = n2(i), b = n2(i + 2), m = B64.indexOf(s.charAt(i + 4));
    out.push({ t: start + (i / 5 + 1) * step, v: a ? (a - 1000) / 10 : null, sp: b ? (b - 1000) / 10 : null, m: m < 0 ? 0 : m });
  }
  return out;
}
function thRange(r) {
  THR = r; THG = null;
  Array.prototype.forEach.call(document.querySelectorAll("#thrg button"), function (b) { b.setAttribute("aria-pressed", b.getAttribute("data-r") === r ? "true" : "false"); });
  if (TH) thChart(TH.d);
}
function shGet(g, q) {                          // the Google Sheet's web app -> JSON
  return fetch(g.u + "?k=" + encodeURIComponent(g.k) + "&" + q, { cache: "no-store" })
    .then(function (r) { return r.text(); }, function () { throw new Error("The Google Sheet isn't reachable (no internet?)."); })
    .then(function (t) {
      var j; try { j = JSON.parse(t); } catch (e) { throw new Error("The web app answered with a page, not data: deploy it with Who has access: Anyone."); }
      if (!j.ok) throw new Error(j.err === "token" ? "The Google Sheet didn't accept the token." : "Google Sheet: " + j.err);
      return j;
    });
}
function thChart(d) {
  var r = THR, el = $("thch"), s = d.sum, g = TH && TH.d === d && TH.st ? TH.st.gs : null;
  $("thhint").textContent = g ? (r === "d" ? "Every 5 minutes, from the Google Sheet." : "From the Google Sheet, in " + (r === "w" ? "1-hour" : r === "m" ? "2-hour" : g.r > 200 ? "12-hour" : "6-hour") + " steps.") :
    r === "d" ? "Hourly, from the Shelly. With a Google Sheet (Settings) it's every 5 minutes." : r === "w" ? "Hourly, kept on the Shelly over restarts." : "";
  $("thrg-m").hidden = $("thrg-a").hidden = !g;
  if ((r === "m" || r === "a") && !g) { thRange("d"); return; }
  if (!g && (r === "w" || r === "d")) {         // from the Shelly: hourly points (thermo v1.5), or older formats
    thCmd(d, "hist=" + d.sw).then(function (h) {
      if (SEL !== d || THR !== r) return;
      var pts, t1, span = r === "w" ? 7 * 86400 : 86400, step;
      if (h.h) {                                 // thermo v1.2: 10-minute points, newest last
        var n = h.h.length; t1 = h.s * 600; step = 600; span = 86400;
        pts = h.h.map(function (p, i) { var a = Math.floor(p / 1e6), b = Math.floor((p % 1e6) / 100); return { t: (h.s - n + i + 1) * 600, v: a ? (a - 1000) / 10 : null, sp: b ? (b - 1000) / 10 : null, m: p % 100 }; });
      } else if (!h.w) { el.innerHTML = '<p class="empty">Building up: a point every hour.</p>'; THG = null; return; }
      else { t1 = (h.wh + 1) * 3600; step = 3600; pts = thDec(h.w, t1 - h.w.length / 5 * 3600, 3600); }
      thDraw(d, pts, t1 - span, t1, step);
    }).catch(function () { el.innerHTML = '<p class="empty">Graph not available (update the thermo script).</p>'; THG = null; });
    return;
  }
  if (THG && THG.r === r && THG.dv === d && Date.now() - THG.at < 300000) return;   // sheet ranges: read again every 5 minutes
  var days = r === "d" ? 1 : r === "w" ? 7 : r === "m" ? 30 : g.r, size = r === "d" ? 300 : r === "w" ? 3600 : r === "m" ? 7200 : g.r > 200 ? 43200 : 21600, T = (s && s.ts) || Math.floor(Date.now() / 1000);
  var t1 = Math.ceil(T / size) * size, t0 = t1 - days * 86400;
  el.innerHTML = '<p class="empty">Reading the Google Sheet</p>';
  shGet(g, "a=r&d=" + g.p + "&c=" + d.sw + "&f=" + t0 + "&st=" + size).then(function (j) {
    if (SEL !== d || THR !== r) return;
    thDraw(d, j.pts.map(function (p) { return { t: p[0], v: p[1], sp: p[2], m: p[3] }; }), t0, t1, size);
    if (THG) { THG.r = r; THG.dv = d; THG.at = Date.now(); }
  }).catch(function (e) { if (SEL === d && THR === r) { el.innerHTML = '<p class="empty">' + esc(e.message) + "</p>"; THG = null; } });
}
function thDraw(d, pts, t0, t1, step) {
  var el = $("thch"), s = d.sum, off = s && s.off, span = t1 - t0, lo = Infinity, hi = -Infinity;
  pts = pts.filter(function (p) { return p.t > t0 && p.t <= t1; });
  pts.forEach(function (p) { [p.v, p.sp].forEach(function (x) { if (x !== null) { lo = Math.min(lo, x); hi = Math.max(hi, x); } }); });
  if (lo === Infinity) { el.innerHTML = '<p class="empty">No readings in this period yet.</p>'; THG = null; return; }
  lo = Math.floor(lo - 1); hi = Math.ceil(hi + 1);
  var W = 600, H = 220, L = 34, R = 8, T = 10, B = 24, w = W - L - R, ht = H - T - B, mmax = step / 60;
  function X(t) { return L + (t - t0) / span * w; }
  function Y(v) { return T + (hi - v) / (hi - lo) * ht; }
  var ys = (hi - lo) > 12 ? 5 : (hi - lo) > 5 ? 2 : 1, g = "";
  for (var v = Math.ceil(lo / ys) * ys; v <= hi; v += ys)
    g += '<line class="g" x1="' + L + '" x2="' + (W - R) + '" y1="' + Y(v).toFixed(1) + '" y2="' + Y(v).toFixed(1) + '"/><text class="ax" x="' + (L - 6) + '" y="' + (Y(v) + 4).toFixed(1) + '" text-anchor="end">' + v + "°</text>";
  var ticks = [];
  if (span <= 86400) for (var k = 0; k <= 4; k++) ticks.push([t0 + k * span / 4, hm(t0 + k * span / 4, off)]);
  else {                                         // local midnights, labelled with the day (7 days) or the date
    var per = span <= 8 * 86400 ? 1 : Math.ceil(span / 86400 / 6), m0 = wall(Math.floor((t0 + O(t0, off)) / 86400) * 86400 + 86400, off);
    for (var tm = m0, n = 0; tm < t1; tm = wall(Math.round((tm + O(tm, off)) / 86400) * 86400 + 86400, off), n++) {
      if (n % per) continue;
      var dd = local(tm, off);
      ticks.push([tm, span <= 8 * 86400 ? DN[dd.getUTCDay()] : dd.getUTCDate() + " " + MON[dd.getUTCMonth()]]);
    }
  }
  ticks.forEach(function (k, i) {
    var x = X(k[0]), a = span <= 86400 ? (i === 0 ? "start" : i === ticks.length - 1 ? "end" : "middle") : "start";
    if (span > 86400) g += '<line class="g" x1="' + x.toFixed(1) + '" x2="' + x.toFixed(1) + '" y1="' + T + '" y2="' + (T + ht) + '"/>';
    g += '<text class="ax" x="' + (span > 86400 ? x + 3 : x).toFixed(1) + '" y="' + (H - 6) + '" text-anchor="' + a + '">' + k[1] + "</text>";
  });
  var bw = Math.max(0.6, w * step / span + 0.3);   // heating: 5-minute points darker the longer it heated; longer steps by the share of the step
  var bands = pts.map(function (p) { return p.m ? '<rect class="hb" x="' + X(p.t - step).toFixed(1) + '" width="' + bw.toFixed(1) + '" y="' + T + '" height="' + ht + '" opacity="' + (step <= 300 ? 0.25 + 0.55 * Math.min(1, p.m / mmax) : 0.06 + 0.8 * Math.min(1, p.m / mmax)).toFixed(2) + '"/>' : ""; }).join("");
  function path(key, stepped) {
    var dd = "", pen = false, last = null;
    pts.forEach(function (p) {
      if (p[key] === null || (last !== null && p.t - last > step * 1.5)) pen = false;   // gap: lift the pen
      if (p[key] === null) return;
      var x = X(p.t).toFixed(1), y = Y(p[key]).toFixed(1);
      if (!pen) dd += "M" + x + " " + y; else dd += stepped ? "H" + x + "V" + y : "L" + x + " " + y;
      pen = true; last = p.t;
    });
    return dd;
  }
  var what = span <= 86400 ? "the last 24 hours" : span <= 8 * 86400 ? "the last 7 days" : "the last " + Math.round(span / 86400) + " days";
  el.innerHTML = '<svg viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="Pool temperature and set-point over ' + what + '">' + g + bands +
    '<path class="ls" d="' + path("sp", true) + '"/><path class="lt" d="' + path("v", false) + '"/>' +
    '<line id="thx" class="cx" y1="' + T + '" y2="' + (T + ht) + '" x1="0" x2="0" visibility="hidden"/><circle id="thdot" class="dot" r="4" visibility="hidden"/>' +
    '<rect class="hit" x="' + L + '" y="' + T + '" width="' + w + '" height="' + ht + '" onmousemove="thHover(event)" ontouchmove="thHover(event)" onmouseleave="thHover(null)"/></svg>' +
    '<div id="thtip" class="thtip" hidden></div>';
  THG = { pts: pts, X: X, Y: Y, L: L, w: w, t0: t0, span: span, W: W, off: off, ts: s && s.ts, step: step };
}
function thHeat(m, of) {                          // the heating in one point of the graph, in words
  if (!m) return "Not heating";
  if (m >= of) return "Heating";
  return of <= 5 ? "Heating for " + thMins(m) : "Heating " + Math.round(m / of * 100) + "% of the time";
}
function thMins(m) { return m < 60 ? m + " min" : Math.floor(m / 60) + " h" + (m % 60 ? " " + m % 60 + " min" : ""); }
function thHover(ev) {
  var x = $("thx"), dot = $("thdot"), tip = $("thtip");
  if (!THG || !ev) { if (x) { x.setAttribute("visibility", "hidden"); dot.setAttribute("visibility", "hidden"); tip.hidden = true; } return; }
  var svg = ev.currentTarget.ownerSVGElement, box = svg.getBoundingClientRect(), cx = (ev.touches ? ev.touches[0].clientX : ev.clientX) - box.left;
  var t = THG.t0 + ((cx / box.width * THG.W) - THG.L) / THG.w * THG.span, best = null;
  THG.pts.forEach(function (p) { if (!best || Math.abs(p.t - t) < Math.abs(best.t - t)) best = p; });
  if (!best) return;
  var px = THG.X(best.t), st = THG.step, from = best.t - st;
  x.setAttribute("x1", px); x.setAttribute("x2", px); x.setAttribute("visibility", "visible");
  if (best.v !== null) { dot.setAttribute("cx", px); dot.setAttribute("cy", THG.Y(best.v)); dot.setAttribute("visibility", "visible"); } else dot.setAttribute("visibility", "hidden");
  var when = st <= 300 ? dayLabel(best.t, THG.ts, THG.off) + " " + hm(best.t, THG.off) : dmy(from, THG.off) + " " + hm(from, THG.off) + "–" + hm(best.t, THG.off);
  tip.innerHTML = "<b>" + esc(when) + "</b><br>Pool " + (best.v === null ? "–" : best.v.toFixed(1) + " °C" + (st > 300 ? " (average)" : "")) +
    "<br>Set-point " + (best.sp === null ? "–" : best.sp.toFixed(1) + " °C") + "<br>" + thHeat(best.m, st / 60);
  tip.hidden = false;
  var left = px / THG.W * box.width; tip.style.left = Math.max(0, Math.min(box.width - 170, left + 10)) + "px";
}
// Google Sheet settings (for the whole Shelly: every pool on it)
function thGsForm() {
  var g = OT.st.gs, ok = OT.st.st !== false;
  $("thgu").value = g ? g.u : ""; $("thgt").value = g ? g.k : ""; $("thgk").value = String(g ? g.r : 62);
  $("thgoff").hidden = !g; $("thgform").hidden = !ok;
  thGsStatus();
}
function thGsStatus() {
  var g = OT.st.gs, s = OT.d.sum, el = $("thghst");
  if (OT.st.st === false) { el.textContent = "Update the Shelly's firmware (1.5 or later) to keep history in a Google Sheet."; return; }
  if (!g) { el.textContent = "Off. The graph shows up to 7 days from the Shelly itself."; return; }
  el.textContent = g.err ? "Not sending: " + g.err + ". The Shelly keeps the readings (up to 12 hours) and tries again every 5 minutes." :
    g.ok ? "Sending to the Google Sheet every 5 minutes. Last sent " + dayLabel(g.ok, s ? s.ts : g.ok, s && s.off).toLowerCase() + " at " + hm(g.ok, s && s.off) + ". Keeps " + thKeep(g.r) + "." :
    "Starting: the first readings go within 5 minutes.";
}
function thKeep(k) { var o = $("thgk").querySelector('option[value="' + k + '"]'); return o ? o.textContent.toLowerCase() : k + " days"; }
function thGsSave() {
  var u = $("thgu").value.trim(), k = $("thgt").value.trim(), r = +$("thgk").value;
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(u)) { $("thgmsg").textContent = "The Web app URL starts https://script.google.com/macros/s/ and ends /exec (not /u/1/, not /dev)"; return; }
  if (!/^[\w-]{8,}$/.test(k)) { $("thgmsg").textContent = "The token is the word set as TOKEN in the Apps Script (at least 8 letters or digits)"; return; }
  $("thgmsg").textContent = "Checking the sheet";
  shGet({ u: u, k: k }, "a=day&d=test&c=0&s=0").then(function () {
    $("thgmsg").textContent = "Saving";
    return thCmd(OT.d, "gs=" + JSON.stringify({ u: u, k: k, r: r }));
  }).then(function (st) {
    if (st.err) throw new Error(st.err);
    OT.st = st; thGsForm(); THG = null; if (TH && TH.d.base === OT.d.base) TH.st = st;
    $("thgmsg").textContent = "Saved. The Shelly sends its readings every 5 minutes; the line above shows how it goes.";
  }).catch(function (e) { $("thgmsg").textContent = "Not saved: " + e.message; });
}
function thGsOff() {
  thCmd(OT.d, 'gs={"u":""}').then(function (st) { OT.st = st; thGsForm(); if (TH && TH.d.base === OT.d.base) TH.st = st; $("thgmsg").textContent = "Stopped. The rows already in the sheet stay there."; })
    .catch(function (e) { $("thgmsg").textContent = "Failed: " + e.message; });
}
function thOpts(sel, list, none, cur, unit) {
  $(sel).innerHTML = (none ? '<option value="-1">' + none + "</option>" : "") + list.map(function (x) {
    return '<option value="' + x[0] + '">' + (unit ? "Probe " + (x[0] - 99) + (x[1] !== null ? " (" + x[1].toFixed(1) + " °C now)" : " (no reading)") : "Input " + (x[0] >= 100 ? "DIN" + (x[0] - 100) + " on the add-on" : x[0] + " on the device") + (x[1] ? " (on)" : " (off)")) + "</option>";
  }).join("");
  $(sel).value = String(cur);
}
function thForm() {
  var c = OT.cfg, st = OT.st;
  thOpts("thp", st.sen, null, c.p, true);
  $("thh").value = c.h / 10; $("thmh").value = c.mh; $("thm").value = String(c.m);
  $("thlo").value = thLim(c).lo / 10; $("thhi").value = thLim(c).hi / 10;
}
function thSave(key, val) {
  var d = OT.d, v = JSON.stringify(val);
  if (v.length > 250) return Promise.reject(new Error("too many set-points for the device's storage"));
  $("thmsg").textContent = "Saving";
  return rpcAt(d.base, "KVS.Set", { key: key, value: v }).then(function () { return thCmd(d, "reload"); })
    .then(function () { $("thmsg").textContent = "Saved"; if (TH && TH.d === d) setTimeout(thRender, 600); })
    .catch(function (e) { $("thmsg").textContent = "Not saved: " + e.message; });
}
function thLim(c) { return { lo: c && typeof c.lo === "number" ? c.lo : 50, hi: c && typeof c.hi === "number" ? c.hi : 450 }; }   // x10; 5-45 °C before v1.5.2
function thSaveCfg() {
  var h = Math.round(+$("thh").value * 10), mh = Math.round(+$("thmh").value), lo = Math.round(+$("thlo").value * 10), hi = Math.round(+$("thhi").value * 10);
  if (!($("thlo").value !== "" && $("thhi").value !== "" && lo >= 0 && hi <= 600 && lo < hi)) { $("thmsg").textContent = "Lowest and highest set-point: 0 to 60 °C, lowest below highest"; return; }
  if (!(h >= 1 && h <= 50)) { $("thmsg").textContent = "Band must be 0.1 to 5 °C"; return; }
  if (!(mh >= 0 && mh <= 48)) { $("thmsg").textContent = "Hours must be 0 to 48"; return; }
  if (+$("thp").value < 0 || $("thp").value === "") { $("thmsg").textContent = "Choose the pool probe"; return; }
  var d = OT.d, cfg = { p: +$("thp").value, o: -1, f: -1, h: h, mx: 900, mh: mh, m: +$("thm").value, lo: lo, hi: hi };
  OT.cfg = cfg;
  thSave("thermo_z" + d.sw, cfg).then(function () { d.thz = true; d.thc = cfg; delete THS[d.base || ""]; if (SEL === d) sform(); });
}
function thReset() { thCmd(TH.d, "reset=" + TH.d.sw).then(function () { thRender(); }); }
setInterval(function () { if (SEL && TAB === "tmp" && !document.hidden) thRender(); }, 10000);

// ---- add / edit form
function sform() {
  var tg = +$("stg").value, tz = !!(SEL && SEL.thz);         // an output with temperature control: schedules set the temperature
  Array.prototype.forEach.call($("sac").options, function (o) { o.hidden = tz ? o.value !== "sp" : o.value === "sp"; });
  if (tz) $("sac").value = "sp"; else if ($("sac").value === "sp") $("sac").value = "on";
  $("sact").hidden = $("sacu").hidden = $("sac").value !== "sp";
  $("smf").hidden = $("sac").value !== "sp";
  if (SEL && $("sac").value === "sp") {           // only when THERMO on this Shelly is v1.7 or later: older ones would read 10400 as 1040 °C
    var ok = smOk(SEL); $("ssm").disabled = !ok && !$("ssm").checked;
    $("smh").textContent = ok ? "The heating changes only every 10 minutes on the clock: it comes on, one reading is taken, and it goes off if the pool is at set-point + band. A reading never turns it on, so nobody in the pool can make it come on."
      : "Needs THERMO v1.7 or later on this Shelly (open the Temperature tab once so the page can check).";
  }
  if (SEL && SEL.thz) { var lm = thLim(SEL.thc); $("sact").min = lm.lo / 10; $("sact").max = lm.hi / 10; }
  ishow();
  $("sskt").textContent = ytOnly(SEL) ? "Skip on Yom Tov" : "Skip on Shabbos and Yom Tov"; yform(); if (!ytOk(SEL)) $("sskh").hidden = !ytOnly(SEL);
  $("fx").hidden = tg > 0; $("zm").hidden = tg === 0;
  $("smn").hidden = $("sof").value === "0";
  var opts = tg === 2 ? FL.slice(0, 3) : FL, cur = $("sfl").value;
  $("sfl").innerHTML = opts.map(function (t, i) { return '<option value="' + i + '">' + t + "</option>"; }).join("");
  if (cur && +cur < opts.length) $("sfl").value = cur;
  setTimeout(spv, 0);                             // after an edit has filled in the rest of the form
}
// under "Applies to": on which coming dates this schedule runs and which it skips, the next Yom Tov included
function spv() {
  var el = $("sprev"), tg = +$("stg").value, s = DEVS[0].sum;
  if (!el) return;
  if (!tg || !s) { el.innerHTML = ""; if (s && SEL) ypv(); return; }
  if (!HYEAR) { el.innerHTML = '<p class="hint">Working out the coming dates</p>'; hyear(); return; }
  var fl = +$("sfl").value || 0, off = $("sof").value === "0" ? 0 : +$("sof").value * Math.round(+$("smn").value || 0);
  var ev = HYEAR.filter(function (e) { return e.r.type === tg; }), show = ev.slice(0, 3), y = -1;
  ev.some(function (e, i) { if (e.r.yt) { y = i; return true; } });
  if (y >= 0) ev.forEach(function (e) { if (e.t >= ev[y].t && e.t < ev[y].t + 9 * 86400 && show.indexOf(e) < 0) show.push(e); });
  show.sort(function (a, b) { return a.t - b.t; });
  el.innerHTML = '<p class="sprev-h">' + (tg === 1 ? "Candle lighting" : "Motzei Shabbos / YT") + ", coming dates and the next Yom Tov:</p>" +
    '<table class="sprev-t"><tbody>' + show.map(function (e, i) {
      var r = e.r, runs = fl === 0 || (fl === 1 && r.shab) || (fl === 2 && r.yt) || (fl === 3 && r.first), dd = local(e.t, s.off);
      var he = heb(e.t, s.off, tg === 1), gap = i && show[i - 1].t < e.t - 12 * 86400 ? ' class="gap"' : "";
      return "<tr" + gap + (runs ? "" : ' class="skip"') + "><td>" + DN[dd.getUTCDay()] + " " + dd.getUTCDate() + " " + MONL[dd.getUTCMonth()].slice(0, 3) + "</td>" +
        '<td class="sprev-tm">' + (runs ? hm(e.t + off * 60, s.off) : "") + "</td>" +
        '<td><span lang="he" dir="rtl">' + esc(he || (r.memo || "").replace("Shabbat", "Shabbos")) + "</span></td>" +
        '<td class="sprev-r">' + (runs ? "&check; runs" : "&ndash; skipped") + "</td></tr>";
    }).join("") + "</tbody></table>";
}
function dsty() { for (var i = 0; i < 7; i++) $("dl" + i).classList.toggle("on", $("d" + i).checked); }
function sreset() {
  ED = null; YKIND = 0; YPART = 0; YMASK = YALL; $("sft").textContent = "New schedule"; $("sedact").hidden = true; $("stg").value = "0"; $("sof").value = "0"; $("ssk").checked = false; $("ssm").checked = false; ifill("");
  for (var k = 0; k < 7; k++) $("d" + k).checked = false;
  dsty(); sform();
}
function sedit(i) {
  var j = SEL.sj[i], skp = SEL.sk.indexOf(j.id) >= 0; ED = j.id; YKIND = 0; YPART = 0; YMASK = YALL;
  $("yos").innerHTML = '<option value="old">' + (skp ? "As before, skips Yom Tov" : "As before, also on Yom Tov") + '</option><option value="wd">Weekdays only</option>'; $("sft").textContent = "Edit schedule"; sopen();
  $("stg").value = "0"; sform(); $("stm").value = j.t;
  for (var k = 0; k < 7; k++) $("d" + k).checked = j.d.indexOf(k) >= 0;
  dsty(); $("sac").value = j.a === "sp" ? "sp" : j.a ? "on" : "off"; if (j.a === "sp") $("sact").value = j.sp / 10; $("ssm").checked = !!j.sm; sform();
  $("ssk").checked = SEL.sk.indexOf(j.id) >= 0; ifill(j.ia || ""); msg("");
  $("sform").scrollIntoView({ behavior: "smooth", block: "center" });
}
function yedit(i) {
  var r = SEL.yj[i]; ED = "y" + i; $("sft").textContent = "Edit schedule"; sopen();
  YKIND = 1; YPART = r[1]; YMASK = r[2];
  $("stg").value = "0"; $("stm").value = mhm(r[0]); for (var k = 0; k < 7; k++) $("d" + k).checked = false;
  dsty(); $("sac").value = typeof r[6] === "number" ? "sp" : r[3] ? "on" : "off"; if (typeof r[6] === "number") $("sact").value = r[6] / 10; $("ssm").checked = !!r[7];
  sform(); ifill(r[5] || ""); msg("");
  $("sform").scrollIntoView({ behavior: "smooth", block: "center" });
}
function redit(i) {
  var r = SEL.rj[i]; ED = "r" + i; $("sft").textContent = "Edit schedule"; sopen();
  $("stg").value = r[0]; $("sof").value = r[1] < 0 ? "-1" : (r[1] > 0 ? "1" : "0"); $("smn").value = Math.abs(r[1]) || 10;
  $("sac").value = typeof r[6] === "number" ? "sp" : r[2] ? "on" : "off"; if (typeof r[6] === "number") $("sact").value = r[6] / 10; $("ssm").checked = !!r[7];
  sform(); $("sfl").value = r[3]; ifill(r[5] || ""); msg("");
  $("sform").scrollIntoView({ behavior: "smooth", block: "center" });
}
function sopen() { $("sform").hidden = false; $("sadd").hidden = true; $("sedact").hidden = false; }
function done() { sclose(); msg("Saved"); }
function ssave() {
  var d = SEL, tg = +$("stg").value, on = $("sac").value === "on", ia = iread(), spa = $("sac").value === "sp", spv = Math.round(+$("sact").value * 10), smv = spa && $("ssm").checked;
  if (ia === false) return;
  var lim = thLim(d.thc);
  if (spa && !(spv >= lim.lo && spv <= lim.hi)) { msg("Temperature must be " + lim.lo / 10 + " to " + lim.hi / 10 + " °C (change the limits in Temperature, Probe and settings)"); return; }
  if (tg > 0) {
    var sg = +$("sof").value, mn = Math.round(+$("smn").value);
    if (sg !== 0 && !(mn >= 1 && mn <= 180)) { msg("Minutes must be between 1 and 180"); return; }
    var r = [tg, sg ? sg * mn : 0, on ? 1 : 0, +$("sfl").value, 1];
    if (spa) { r = [tg, r[1], 0, r[3], 1, "", spv]; if (smv) r[7] = 1; }
    else if (ion(d)) r.push(ia);
    sput("r", r, 4); return;
  }
  var days = [], t = $("stm").value, yt = ytOk(d) && YKIND === 1; for (var k = 0; k < 7; k++) if ($("d" + k).checked) days.push(k);
  if (!/^\d\d:\d\d$/.test(t)) { msg("Enter a time"); return; }
  if (yt) {
    var hols = YN.reduce(function (m, x, i) { return x[YPART] && (YMASK & (1 << i)) ? m | (1 << i) : m; }, 0);
    if (!YPART) { msg("Choose Erev, 1st day or 2nd day"); return; }
    if (!hols) { msg("Choose at least one Yom Tov"); return; }
    var y = [+t.slice(0, 2) * 60 + +t.slice(3), YPART, YMASK === YALL ? YALL : hols, on ? 1 : 0, 1];
    if (spa) { y.push("", spv); if (smv) y[7] = 1; } else if (ion(d) && ia) y.push(ia);
    sput("y", y, 4); return;
  }
  if (!days.length) { msg("Pick at least one day"); return; }
  var ts = "0 " + (+t.slice(3)) + " " + (+t.slice(0, 2)) + " * * " + (days.length === 7 ? "*" : days.map(function (x) { return SD[x]; }).join(","));
  var p = { timespec: ts, calls: spa ? jcalls(d, "sp", null, spv, smv) : jcalls(d, on, ion(d) ? ia && ia + "," + (+t.slice(0, 2) * 60 + +t.slice(3)) : null) };
  var keep = ytOk(d) && !$("yold").hidden && $("yos").value === "old", wd = ytOk(d) && !keep, sk = keep ? d.sk.indexOf(ED) >= 0 : !wd && $("ssk").checked;
  var eid = typeof ED === "number" ? ED : null, was = ED; if (eid !== null) p.id = eid;
  if (eid === null || (d.sum.paused || []).indexOf(eid) < 0) p.enable = true;   // one that's paused for Yom Tov stays paused
  after(rpcAt(d.base, eid === null ? "Schedule.Create" : "Schedule.Update", p).then(function (c) { var id = eid === null ? c.id : eid; return skset(d, id, sk).then(function () { return wdset(d, id, wd); }); }))
    .then(function () { return eid === null ? sgone(was) : null; }).then(done);
}
function sput(k, r, en) {                         // a candle lighting / Motzei ("r") or Yom Tov ("y") schedule: in its own place, or new and the old one goes
  var ch = k === "y" ? ychange : rchange, was = ED, i = typeof was === "string" && was.charAt(0) === k ? +was.slice(1) : -1;
  ch(function (l) { if (i >= 0) { r[en] = l[i][en]; l[i] = r; } else l.push(r); }).then(function () { return i >= 0 ? null : sgone(was); }).then(done);
}
function sgone(was) {                             // a schedule that was changed into another kind: remove the old one
  var d = SEL; if (was === null) return null;
  if (typeof was === "string") return (was.charAt(0) === "y" ? ychange : rchange)(function (l) { l.splice(+was.slice(1), 1); });
  return after(rpcAt(d.base, "Schedule.Delete", { id: was }).then(function () { return skset(d, was, false); }).then(function () { return wdset(d, was, false); }));
}

// ------------------------------------------------------------------ zmanim settings (the same on every device)
// Each Shelly keeps its own copy (it must run without this page); Save writes the same values to all of them.
var GH = (function () {                         // "user/repo" this page was loaded from
  var src = (document.currentScript && document.currentScript.src) || "", m = /^https:\/\/([^.\/]+)\.github\.io\/([^\/?#]+)\//.exec(src);
  return m ? m[1] + "/" + m[2] : "cgr210/zmanim-ui";
})();
var RAW = "https://raw.githubusercontent.com/" + GH + "/main/";
var GEO = { 0: "nightfall 8.5°", 1: "nightfall 7.08°", 2: "nightfall 6°", 42: "42 min after sunset", 50: "50 min after sunset", 60: "60 min after sunset" };
// Two choices, as on the PLC (Dec 2026): hm 0 = Geonim (8.5 deg), hm 2 = Rabbeinu Tam (72), by the Kedassia rules.
// A device can still hold an older setting (hm 1, or another Geonim time): it keeps it until the next Save.
function havOld(c) { return c.hm === 1 || (c.hm === 0 && c.g !== 0); }
function havText(c) {
  return c.hm === 2 ? "Rabbeinu Tam (72)" : c.hm === 1 ? "Rabbeinu Tam, " + c.rt + " min (older setting)" :
    c.g === 0 ? "Geonim (8.5\u00b0)" : "Geonim, " + (GEO[c.g] || c.g) + " (older setting)";
}
var LOCS = [], NEWLOC = null, ZFILLED = false, ZDIRTY = false, ZPOLL = null;

// Removed locations: tools/make-times.mjs gives these ids the times of the one that stayed, so a Shelly still set to one is right
function locId(l) { return !l || l === "london" || l === "new-london-test" ? "london_precise" : l; }
// a device's zmanim settings. Script v8.2 has only h (minutes after sunset, 0 = 8.5 deg) and no rounding rules.
function cfgOf(d) {
  var c = d.sum && d.sum.cfg; if (!c) return null;
  if (typeof c.hm === "number") return { c: c.c, hm: c.hm, g: c.g, rt: c.rt, l: locId(c.l), old: false };
  return { c: c.c, hm: c.h >= 72 ? 1 : 0, g: c.h >= 72 ? 0 : c.h, rt: c.h >= 72 ? c.h : 72, l: locId(c.l), old: true };
}
function sameCfg(a, b) { return a.c === b.c && a.hm === b.hm && (a.hm === 2 || a.g === b.g) && (a.hm !== 1 || a.rt === b.rt) && a.l === b.l; }
function zform() { return { c: Math.round(+$("zc").value), hm: +$("zhm").value, g: 0, rt: 72 }; }
function locById(id) {
  if (NEWLOC && NEWLOC.id === id) return NEWLOC;
  for (var i = 0; i < LOCS.length; i++) if (LOCS[i].id === id) return LOCS[i];
  return null;
}
function locName(id) { var L = locById(id); return L ? (L.name || L.id) : id; }
function zloc() {                               // the location chosen in the form
  return locById($("zl").value) || LOCS[0] || { id: "london_precise", name: "London", lat: 51.6, lon: -0.1, tz: "Europe/London" };
}
function fetchLocs() {
  // GitHub's API first: it isn't cached, so a location added a minute ago is there. Then the plain file (cached up to ~5 min).
  var t = tokGet(), h = { "Accept": "application/vnd.github+json" };
  if (t) h.Authorization = "Bearer " + t;
  return fetch("https://api.github.com/repos/" + GH + "/contents/locations.json?ref=main", { cache: "no-store", headers: h })
    .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
    .then(function (f) { return JSON.parse(b64dec(f.content)); })
    .catch(function () {
      return fetch(RAW + "locations.json?t=" + Date.now(), { cache: "no-store" })
        .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); });
    });
}
function loadLocs() {
  return fetchLocs()
    .then(function (a) {
      LOCS = a;
      if (NEWLOC && LOCS.some(function (x) { return x.id === NEWLOC.id; })) NEWLOC = null;
      zlocs(); $("zlmsg").textContent = ""; zshow();
    })
    .catch(function (e) { $("zlmsg").textContent = "Couldn't load the list of locations from GitHub (" + e.message + ")"; });
}
function zlocs() {                              // fill the Location list, keeping the current choice
  var cur = $("zl").value || ((DEVS[0] && cfgOf(DEVS[0])) || {}).l || "london_precise", list = LOCS.slice();
  if (NEWLOC) list.push(NEWLOC);
  if (!locById(cur)) list.push({ id: cur, name: cur + " (not in locations.json)" });
  $("zl").innerHTML = list.map(function (L) {
    var where = L.lat !== undefined ? " (" + (+L.lat).toFixed(4) + ", " + (+L.lon).toFixed(4) + ")" : "";
    return '<option value="' + esc(L.id) + '">' + esc((L.name || L.id) + where + (L === NEWLOC ? ", not on GitHub yet" : "")) + "</option>";
  }).join("");
  $("zl").value = cur;
  if ($("zdl")) $("zdl").innerHTML = LOCS.map(function (L) { return '<option value="' + esc(L.id) + '">' + esc((L.name || L.id) + " (" + L.id + ")") + "</option>"; }).join("");
}
function zfill(c) { $("zc").value = c.c; $("zhm").value = c.hm === 0 ? 0 : 2; if (locById(c.l)) $("zl").value = c.l; else { zlocs(); $("zl").value = c.l; } }
function zchanged() { ZDIRTY = true; $("zmsg").textContent = ""; if ($("zweek").open) wk(0); if ($("zdayf") && $("zdayf").open) zday(); }

// summary line + warnings; called whenever a device's status comes in
function zshow() {
  var c0 = DEVS[0] && cfgOf(DEVS[0]);
  if (!c0) return;
  if (!ZFILLED && !ZDIRTY) { zfill(c0); ZFILLED = true; }
  $("zsum").textContent = locName(c0.l) + ", candles " + c0.c + " min before sunset, Motzei " + havText(c0);
  var diff = [], old = [];
  DEVS.forEach(function (d) {
    var c = cfgOf(d); if (!c || d.dead || d.sub) return;
    if (!sameCfg(c, c0)) diff.push((d.devName || d.name) + " (" + locName(c.l) + ", " + c.c + " min, Motzei " + havText(c) + ")");
    if (c.old) old.push(d.devName || d.name);
  });
  var w = [], ho = DEVS.filter(function (d) { var c = cfgOf(d); return c && !d.dead && !d.sub && havOld(c); });
  if (ho.length) w.push("Older Motzei setting on " + ho.map(function (d) { return (d.devName || d.name) + " (" + havText(cfgOf(d)) + ")"; }).join(", ") + ". Choose above and save to change it.");
  if (diff.length) w.push("Not the same on every device: " + diff.join("; ") + ". Save to make them match.");
  if (old.length) w.push(old.join(", ") + (old.length > 1 ? " have" : " has") + " the older script (v8.2): London only, Hebcal's rounding instead of yours, no 8-minute rule and no 7.08° / 6°. Update to the latest script.");
  $("zwarn").textContent = w.join(" ");
  $("zwarn").hidden = !w.length;
}

function zsave() {
  var F = zform(), c = F.c, L = zloc(), m = $("zmsg");
  if (!($("zc").value !== "" && c >= 0 && c <= 60)) { m.textContent = "Candle lighting must be 0 to 60 minutes"; return; }
  if (L === NEWLOC) { m.textContent = "Finish adding " + L.name + " on GitHub first (steps under Add a location)."; return; }
  if (!/^[a-z0-9_-]{1,30}$/.test(L.id)) { m.textContent = "The id \"" + L.id + "\" in locations.json can't be used: it must be lower-case letters, digits or - (e.g. \"" + String(L.id).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") + "\"). Change the id on GitHub; the name can stay as it is."; return; }
  m.textContent = "Checking the times file for " + (L.name || L.id);
  fetch(RAW + "times/" + L.id + ".v2.csv?t=" + Date.now(), { cache: "no-store" })
    .then(function (r) { return r.ok ? r.text() : ""; }, function () { return null; })
    .then(function (b) {
      if (b === "" || (b && b.indexOf("#zmanim v2") !== 0)) throw new Error("There's no times file for " + (L.name || L.id) + " on GitHub yet. If you've just added it, wait a minute and try again.");
      var errs = [], ok = 0;
      m.textContent = GROUPS.length > 1 ? "Finding every device on this site" : "Saving";
      return gall().then(function (devs) {
      m.textContent = "Saving";
      return devs.reduce(function (p, d) {
        return p.then(function () {
          var cf = cfgOf(d);
          if (cf && cf.old && L.id !== "london_precise") { errs.push(d.name + ": needs the latest script (v8.4) for another location"); return; }
          if (cf && cf.old && F.hm === 2) { errs.push(d.name + ": needs the latest script for Rabbeinu Tam (72)"); return; }
          var q = cf && cf.old ? "&h=0"                 // v8.2: 0 = 8.5 deg
                               : "&hm=" + F.hm + "&g=" + F.g + "&rt=" + F.rt + "&l=" + encodeURIComponent(L.id);
          if (d.core === undefined) { errs.push(d.name + ": zmanim script not found"); return; }
          return core(d, "set=1&c=" + c + q + "&il=0&ps=1")
            .then(function (s) { if (s.msg && !/^Saved/.test(s.msg)) errs.push((d.devName || d.name) + ": " + s.msg); else ok++; if (DEVS.indexOf(d) >= 0) d.sum = s; },
                  function (e) { errs.push((d.devName || d.name) + ": " + e.message); });
        });
      }, Promise.resolve());
      }).then(function () {
        ZDIRTY = false;
        m.textContent = (ok ? "Saved on " + ok + (ok === 1 ? " device" : " devices") + ". Times are being recalculated." : "") + (errs.length ? " Not saved on " + errs.join("; ") : "");
        zshow(); render(DEVS[0]);
        setTimeout(function () { DEVS.reduce(function (p, d) { return p.then(function () { return d.dead ? null : refreshDev(d); }); }, Promise.resolve()); }, 3000);
      });
    })
    .catch(function (e) { m.textContent = e.message; });
}

// ---- add a location: the page writes the new locations.json, you commit it on GitHub, the job makes the times file
// GitHub token (optional): lets the page commit locations.json itself. Kept only in this browser.
var TOKKEY = "zmanim-github-token";
function tokGet() { try { return localStorage.getItem(TOKKEY) || ""; } catch (e) { return ""; } }
function tokSave() {
  var v = $("ztok").value.trim();
  if (!/^(github_pat_|ghp_)[A-Za-z0-9_]{20,}$/.test(v)) { $("ztmsg").textContent = "That doesn't look like a GitHub token (it starts with github_pat_)"; return; }
  $("ztmsg").textContent = "Checking the token";
  gh("GET", "", null, v).then(function (r) {
    if (r.permissions && r.permissions.push === false) throw new Error("this token can't change " + GH);
    try { localStorage.setItem(TOKKEY, v); } catch (e) { throw new Error("this browser won't store it (private window?)"); }
    $("ztok").value = ""; tokShow(); $("ztmsg").textContent = "Saved. Add a location and the page commits it for you.";
  }).catch(function (e) { $("ztmsg").textContent = "Not saved: " + e.message; });
}
function tokForget() { try { localStorage.removeItem(TOKKEY); } catch (e) { } tokShow(); $("ztmsg").textContent = "Forgotten in this browser."; }
function tokShow() {
  if (!$("zgo")) return;                         // Add a location isn't on this page
  var t = tokGet();
  $("ztok-set").hidden = !t; $("ztok-new").hidden = !!t;
  $("zgo").textContent = t ? "Add location" : "Next";
}
// GitHub API call for this repo; path "" = the repo itself
function gh(method, path, body, tok) {
  tok = tok || tokGet() || $("ztok").value.trim();
  return fetch("https://api.github.com/repos/" + GH + (path ? "/contents/" + path : ""), {
    method: method, cache: "no-store",
    headers: { "Authorization": "Bearer " + tok, "Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
    body: body ? JSON.stringify(body) : undefined
  }).then(function (r) {
    return r.json().catch(function () { return {}; }).then(function (j) {
      if (r.ok) return j;
      if (r.status === 401) throw new Error("GitHub didn't accept the token (wrong, or expired)");
      if (r.status === 403 || r.status === 404) throw new Error("the token doesn't have access to " + GH + " (needs Contents: Read and write)");
      if (r.status === 409) throw new Error("locations.json changed at the same moment; press Add location again");
      throw new Error("GitHub said " + r.status + (j.message ? ": " + j.message : ""));
    });
  });
}
function b64dec(s) { return decodeURIComponent(escape(atob(String(s).replace(/\s/g, "")))); }
function b64enc(s) { return btoa(unescape(encodeURIComponent(s))); }
function locText(list) {
  return "[\n" + list.map(function (x) { return "  " + JSON.stringify(x).replace(/,"/g, ', "').replace(/":/g, '": ').replace(/^\{/, "{ ").replace(/\}$/, " }"); }).join(",\n") + "\n]\n";
}

function zprep() {
  var nm = $("zn").value.trim(), co = $("zco").value.trim().match(/^(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)$/), m = $("zamsg"), tok = tokGet();
  if (!nm || nm.length > 40) { m.textContent = "Enter a name (up to 40 characters)"; return; }
  if (!co) { m.textContent = "Enter the coordinates as latitude, longitude, e.g. 51.5484, 0.1716"; return; }
  var lat = +co[1], lon = +co[2];
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) { m.textContent = "Latitude must be -90 to 90 and longitude -180 to 180"; return; }
  function entry(list) {
    var base = nm.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24) || "site", id = base, n = 2;
    while (list.some(function (x) { return x.id === id; })) id = base + "-" + n++;
    return { id: id, lat: Math.round(lat * 1e5) / 1e5, lon: Math.round(lon * 1e5) / 1e5, tz: TZ || "Europe/London", name: nm };
  }
  function pending(L) { NEWLOC = L; zlocs(); $("zl").value = L.id; zchanged(); zwatch(L.id); }
  m.textContent = "Getting the current list from GitHub";
  if (tok) {                                     // automatic: commit locations.json through the GitHub API
    var sha;
    gh("GET", "locations.json").then(function (f) {
      sha = f.sha;
      var list = JSON.parse(b64dec(f.content)), L = entry(list);
      LOCS = list;
      m.textContent = "Adding " + nm + " to locations.json on GitHub";
      return gh("PUT", "locations.json", { message: "Add location " + nm, content: b64enc(locText(list.concat([L]))), sha: sha }).then(function () { return L; });
    }).then(function (L) {
      $("zsteps").hidden = true; m.textContent = "Added to GitHub.";
      pending(L);
    }).catch(function (e) { m.textContent = "Couldn't add it: " + e.message; });
    return;
  }
  fetchLocs()
    .then(function (list) {
      LOCS = list;
      var L = entry(list);
      $("zjson").value = locText(list.concat([L]));
      $("zstep3").innerHTML = "Come back here. GitHub makes the times file in about a minute; this page checks, then selects the new location. Press <b>Save for all devices</b>.";
      $("zgh").href = "https://github.com/" + GH + "/edit/main/locations.json";
      $("zsteps").hidden = false; m.textContent = "";
      pending(L);
    })
    .catch(function (e) { m.textContent = "Couldn't get locations.json from GitHub (" + e.message + ")"; });
}
// ---- remove a location (demo page only, like adding). Refused while any device uses it.
function zdel() {
  var id = $("zdl").value, m = $("zdmsg"), L = locById(id), tok = tokGet();
  if (!id || !L) return;
  var users = DEVS.filter(function (d) { var c = cfgOf(d); return main(d) && !d.dead && c && c.l === id; })
    .map(function (d) { return d.devName || d.name; });
  if (users.length) { m.textContent = (L.name || id) + " is in use by " + users.join(", ") + ". Choose another location for all devices and save first."; return; }
  if (LOCS.length < 2) { m.textContent = "This is the only location; add another one before removing it."; return; }
  if (!confirm("Remove " + (L.name || id) + " from locations.json on GitHub?" + (window.SIM ? "\n\nThis changes the real list. Check that none of your real Shellys use this location: their times would stop updating." : ""))) return;
  m.textContent = "Getting the current list from GitHub";
  if (tok) {
    gh("GET", "locations.json").then(function (f) {
      var list = JSON.parse(b64dec(f.content)).filter(function (x) { return x.id !== id; });
      if (!list.length) throw new Error("that would leave no locations");
      return gh("PUT", "locations.json", { message: "Remove location " + (L.name || id), content: b64enc(locText(list)), sha: f.sha }).then(function () { return list; });
    }).then(function (list) {
      LOCS = list; zlocs(); $("zsteps").hidden = true;
      m.textContent = "Removed " + (L.name || id) + " from locations.json. Its old times files stay in the times folder but are no longer updated.";
    }).catch(function (e) { m.textContent = "Couldn't remove it: " + e.message; });
    return;
  }
  fetchLocs().then(function (list) {
    list = list.filter(function (x) { return x.id !== id; });
    $("zjson").value = locText(list);
    $("zgh").href = "https://github.com/" + GH + "/edit/main/locations.json";
    $("zstep3").innerHTML = "Done: " + esc(L.name || id) + " disappears from the Location list within a few minutes (reload the page).";
    $("zsteps").hidden = false; $("zpoll").textContent = "";
    m.textContent = "Follow the steps under Add a location (Copy, then paste on GitHub) to remove it.";
  }).catch(function (e) { m.textContent = "Couldn't get locations.json from GitHub (" + e.message + ")"; });
}
function zcopy() {
  var ta = $("zjson"), done = function () { $("zpoll").textContent = "Copied. Now open locations.json on GitHub (step 2)."; };
  function byHand() {
    ta.focus(); ta.select();
    try { if (document.execCommand("copy")) { done(); return; } } catch (e) { }
    $("zpoll").textContent = "Select the text above and copy it (Ctrl+C, or press and hold on a phone).";
  }
  if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(ta.value).then(done, byHand); else byHand();
}
function zwatch(id) {                            // wait for GitHub to make times/<id>.csv
  if (ZPOLL) clearInterval(ZPOLL);
  var tries = 0, el = $("zpoll");
  el.textContent = tokGet() ? "Waiting for GitHub to make the times file. This usually takes about a minute." : "Waiting for the times file. Once you've committed on GitHub it usually takes about a minute.";
  ZPOLL = setInterval(function () {
    if (++tries > 60) { clearInterval(ZPOLL); ZPOLL = null; el.textContent = "Still no times file after 20 minutes. Check the Actions tab on GitHub for a failed run."; return; }
    fetch(RAW + "times/" + id + ".v2.csv?t=" + Date.now(), { cache: "no-store" }).then(function (r) { return r.ok ? r.text() : ""; })
      .then(function (b) {
        if (b.indexOf("#zmanim v2") !== 0) return;
        clearInterval(ZPOLL); ZPOLL = null;
        return loadLocs().then(function () {
          $("zl").value = id; zchanged();
          el.textContent = "Ready. " + locName(id) + " is selected: press Save for all devices to use it.";
        });
      }).catch(function () { });
  }, 20000);
}

// ------------------------------------------------------------------ check a week (worked out in this browser with Hebcal's library)
var HC = null;
function hebcalLib() {
  if (window.hebcal) return Promise.resolve(window.hebcal);
  if (HC) return HC;
  HC = new Promise(function (ok, no) {
    var sc = document.createElement("script");
    sc.src = "https://cdn.jsdelivr.net/npm/@hebcal/core@6.14.1/dist/bundle.min.js";   // same version as the GitHub job
    sc.onload = function () { if (window.hebcal) ok(window.hebcal); else { HC = null; no(new Error("the Hebcal library didn't load")); } };
    sc.onerror = function () { HC = null; no(new Error("couldn't load the Hebcal library (needs internet)")); };
    document.head.appendChild(sc);
  });
  return HC;
}
function ymdL(g) { return g.getFullYear() + "-" + p2(g.getMonth() + 1) + "-" + p2(g.getDate()); }
// the same rows the GitHub job writes (see tools/make-times.mjs), for dates start..end
function zrows(hc, L, start, end) {
  var loc = new hc.Location(L.lat, L.lon, false, L.tz, L.name || L.id, "XX");
  var evs = hc.HebrewCalendar.calendar({ start: start, end: end, location: loc, il: false, candlelighting: true,
    candleLightingMins: 18, havdalahDeg: 8.5, noMinorFast: true, noModern: true, noRoshChodesh: true, noSpecialShabbat: true });
  var yt = {}, name = {}, rows = [];
  evs.forEach(function (e) {
    var ds = e.getDesc();
    if (ds === "Candle lighting" || ds === "Havdalah" || !(e.getFlags() & hc.flags.CHAG)) return;
    var d = ymdL(e.getDate().greg()); yt[d] = 1; name[d] = e.render("en");
  });
  evs.forEach(function (e) {
    var ds = e.getDesc(); if (ds !== "Candle lighting" && ds !== "Havdalah") return;
    var g = e.getDate().greg(), d = ymdL(g), z = new hc.Zmanim(loc, g, false);
    var ex = function (x) { return x instanceof Date && !isNaN(x.getTime()) ? Math.floor(x.getTime() / 1000) : 0; };   // exact, as the GitHub job writes
    var sunset = ex(z.sunset()), tz = [ex(z.tzeit(8.5)), ex(z.tzeit(7.083)), ex(z.tzeit(6))];
    var nx = new Date(g.getFullYear(), g.getMonth(), g.getDate() + 1), nd = ymdL(nx), wd = g.getDay();
    if (ds === "Candle lighting") {
      var mode = e.eventTime.getTime() > z.sunset().getTime() ? 1 : 0, shab = nx.getDay() === 6;
      rows.push({ date: d, type: 1, sunset: sunset, tz: tz, mode: mode, shab: shab, yt: !!yt[nd], first: mode === 0 && wd !== 6 && !yt[d], memo: name[nd] || (shab ? "Shabbat" : "") });
    } else rows.push({ date: d, type: 2, sunset: sunset, tz: tz, mode: 1, shab: wd === 6, yt: !!yt[d], first: false, memo: name[d] || (wd === 6 ? "Shabbat" : "") });
  });
  return rows;
}
// The same rules as the script (v8.3): Motzei up to 24 seconds past the minute -> that minute, otherwise the next;
// Rabbeinu Tam never less than 8 minutes after the Geonim. $S/$G/$R in "how" = sunset / Geonim / Rabbeinu Tam times.
function r24(t) { var x = t % 60; return x <= 24 ? t - x : t - x + 60; }
function up60(t) { return t % 60 ? t - t % 60 + 60 : t; }
// Geonim (8.5 deg): always the next full minute, as on the PLC. Scripts before v9.0 use the 24-second rule.
function geoUp() { var s = DEVS[0] && DEVS[0].sum; return !s || s.v >= 90; }
function havCalc(r, F) {
  if (F.hm === 2) {                               // Rabbeinu Tam (72): the Kedassia rules
    if (!r.tz[0]) return { t: 0, how: "" };
    var a = r24(r.sunset + 73 * 60), b = up60(r.tz[0] + 480);
    if (b > a) return { t: b, g: b, r: a, how: "Rabbeinu Tam: 8.5\u00b0 + 8 min = $G, later than 73 min after sunset $S ($R), rounded up" };
    return { t: a, g: b, r: a, how: "Rabbeinu Tam: 73 min after sunset $S, 24-second rule (8.5\u00b0 + 8 min = $G)" };
  }
  var gt = F.g >= 42 ? r.sunset + F.g * 60 : r.tz[F.g];
  if (!gt) return { t: 0, how: "" };
  gt = F.hm === 0 && F.g === 0 && geoUp() ? up60(gt) : r24(gt);
  var gtxt = "Geonim, " + GEO[F.g] + " = $G";
  if (F.hm !== 1) return { t: gt, g: gt, how: gtxt + " (sunset $S)" };
  var rt = r24(r.sunset + F.rt * 60);
  if (rt < gt + 480) return { t: gt + 480, g: gt, r: rt, how: "Rabbeinu Tam: " + F.rt + " min after sunset $S would be $R, less than 8 min after the Geonim ($G), so Geonim + 8" };
  return { t: rt, g: gt, r: rt, how: "Rabbeinu Tam, " + F.rt + " min after sunset $S (Geonim $G)" };
}
function hmIn(t, tz) { var d = new Date((t + tzOff(t, tz)) * 1000); return p2(d.getUTCHours()) + ":" + p2(d.getUTCMinutes()); }
function wallIn(w, tz) { var t = w - tzOff(w, tz); return w - tzOff(t, tz); }

function wkToday() { var L = zloc(), t = Math.floor(Date.now() / 1000), d = new Date((t + tzOff(t, L.tz)) * 1000); $("zwd").value = d.toISOString().slice(0, 10); wk(0); }
function wk(n) {
  var out = $("zwk"), L = zloc();
  if (!$("zwd").value) { var t0 = Math.floor(Date.now() / 1000); $("zwd").value = new Date((t0 + tzOff(t0, L.tz)) * 1000).toISOString().slice(0, 10); }
  var p = $("zwd").value.split("-"), sel = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2] + n));
  $("zwd").value = sel.toISOString().slice(0, 10);
  var sun = Date.UTC(sel.getUTCFullYear(), sel.getUTCMonth(), sel.getUTCDate() - sel.getUTCDay()) / 1000;   // Sunday 00:00 as "wall" seconds
  var F = zform(), c = F.c || 0;
  out.innerHTML = '<p class="empty">Working it out</p>';
  hebcalLib().then(function (hc) {
    var s0 = new Date(sun * 1000);
    var rows = zrows(hc, L, new Date(s0.getUTCFullYear(), s0.getUTCMonth(), s0.getUTCDate() - 7), new Date(s0.getUTCFullYear(), s0.getUTCMonth(), s0.getUTCDate() + 8));
    // the zmanim, as the Shellys work them out from the times file and these settings
    var z = rows.map(function (r) {
      if (r.type === 1 && r.mode === 0) return { r: r, kind: 1, t: r.sunset - r.sunset % 60 - c * 60 };
      var hv = havCalc(r, F); return { r: r, kind: r.type, t: hv.t, hv: hv };
    }).filter(function (e) { return e.t; }).sort(function (a, b) { return a.t - b.t; });
    var win = [], st = null;                       // Shabbos / Yom Tov: from candle lighting to Motzei
    z.forEach(function (e) { if (e.kind === 1 && st === null) st = e.t; else if (e.kind === 2 && st !== null) { win.push([st, e.t]); st = null; } });
    if (st !== null) win.push([st, Infinity]);
    var ytw = []; st = null;                       // Yom Tov only
    z.forEach(function (e) { if (e.kind === 1 && e.r.yt) { if (st === null) st = e.t; } else if (st !== null) { ytw.push([st, e.t]); st = null; } });
    if (st !== null) ytw.push([st, Infinity]);
    var a = wallIn(sun, L.tz), b = wallIn(sun + 7 * 86400, L.tz), items = [];
    z.forEach(function (e) {
      if (e.t < a || e.t >= b) return;
      var r = e.r, nm = e.kind === 2 ? "Motzei" : r.mode === 0 ? "Candle lighting" : "Yom Tov night";
      var how = e.hv ? (r.type === 1 ? "no candle lighting time, Motzei time used: " : "") + e.hv.how.replace(/\$S/g, hmIn(r.sunset, L.tz)).replace(/\$G/g, hmIn(e.hv.g, L.tz)).replace(/\$R/g, e.hv.r ? hmIn(e.hv.r, L.tz) : "")
                     : c + " min before sunset (sunset " + hmIn(r.sunset, L.tz) + ")";
      items.push({ t: e.t, info: true, why: nm + (r.memo ? ", " + r.memo : "") + ": " + how });
      DEVS.forEach(function (d) {
        if (d.core === undefined || d.dead) return;
        (d.rj || []).forEach(function (q) {
          if (q[0] !== e.kind || !q[4]) return;
          if ((q[3] === 1 && !r.shab) || (q[3] === 2 && !r.yt) || (q[3] === 3 && !r.first)) return;
          items.push({ t: e.t + q[1] * 60, on: !!q[2], why: d.name + ": " + rtxt(q) + (r.type === 1 && r.mode === 1 ? " (Yom Tov night)" : "") + (q[3] ? ", " + FL[q[3]] : "") });
        });
      });
    });
    var ytd = {};                                  // Erev and Yom Tov days of this week: [part, holiday]
    for (var q = 0; q < 7; q++) { var g = new Date((sun + q * 86400) * 1000), h = new hc.HDate(new Date(g.getUTCFullYear(), g.getUTCMonth(), g.getUTCDate(), 12)), y = YH[h.getMonth() + "-" + h.getDate()]; if (y) ytd[sun / 86400 + q] = y; }
    // fixed-time schedules that fall on Shabbos / Yom Tov
    DEVS.forEach(function (d) {
      if (d.core === undefined || d.dead) return;
      var paused = (d.sum && d.sum.paused) || [];
      (d.sj || []).forEach(function (j) {
        if (!j.fx || j.a === null || !(j.en || paused.indexOf(j.id) >= 0)) return;
        var sec = +j.t.slice(0, 2) * 3600 + +j.t.slice(3) * 60;
        for (var k = 0; k < 7; k++) {
          if (j.d.indexOf(k) < 0) continue;
          var t = wallIn(sun + k * 86400 + sec, L.tz);
          if (!win.some(function (w) { return t >= w[0] && t < w[1]; })) continue;
          if (isWd(d, j) && ytd[sun / 86400 + k]) continue;            // a weekday schedule: not on Erev Yom Tov or Yom Tov
          var tick = (d.sk || []).indexOf(j.id) >= 0, isYt = ytw.some(function (w) { return t >= w[0] && t < w[1]; }), skip = tick && (isYt || !ytOnly(d));
          items.push({ t: t, on: j.a, skip: skip, warn: !skip, why: d.name + ": " + j.t + " schedule" + (skip ? ", skipped for " + skDays(d) : isYt ? ", runs on Yom Tov (not set to skip)" : tick ? ", runs on Shabbos (Skip is for Yom Tov only)" : ", runs on Shabbos") });
        }
      });
    });
    DEVS.forEach(function (d) {                    // Yom Tov schedules
      (d.yj || []).forEach(function (r) { for (var k = 0; k < 7; k++) { var y = ytd[sun / 86400 + k]; if (r[4] && y && y[0] === r[1] && (r[2] & (1 << (y[1] - 1)))) items.push({ t: wallIn(sun + k * 86400 + r[0] * 60, L.tz), on: typeof r[6] === "number" || !!r[3], why: d.name + ": " + mhm(r[0]) + " schedule, " + yName(y[0], y[1]) + (typeof r[6] === "number" ? ", " + yAct(r) : "") }); } });
    });
    items.sort(function (x, y) { return x.t - y.t || (y.info ? 1 : 0) - (x.info ? 1 : 0); });
    var html = '<p class="wk-head">' + esc(dayTitle(sun) + " to " + dayTitle(sun + 6 * 86400)) + ", " + esc(L.name || L.id) + "</p>", day = null;
    if (!items.length) html += '<p class="empty">No candle lighting or Motzei this week</p>';
    items.forEach(function (e) {
      var dd = Math.floor((e.t + tzOff(e.t, L.tz)) / 86400);
      if (dd !== day) { if (day !== null) html += "</ul>"; day = dd; html += '<h4 class="wk-day">' + esc(dayTitle(dd * 86400)) + '</h4><ul class="evs">'; }
      html += '<li class="ev' + (e.info ? " info" : "") + (e.skip ? " skip" : "") + (e.warn ? " warn" : "") + '">' +
        '<span class="ev-when"><b>' + hmIn(e.t, L.tz) + "</b></span>" +
        '<span class="ev-act ' + (e.info ? "" : e.on ? "on" : "off") + '">' + (e.info ? "" : e.on ? "On" : "Off") + "</span>" +
        '<span class="ev-why">' + esc(e.why) + "</span></li>";
    });
    if (day !== null) html += "</ul>";
    html += '<p class="hint">Fixed-time schedules are listed only when they fall on Shabbos or Yom Tov.</p>';
    out.innerHTML = html;
  }).catch(function (e) { out.innerHTML = '<p class="empty">' + esc(e.message) + "</p>"; });
}
// ------------------------------------------------------------------ zmanim for one day (demo page only)
// Rounding: sunset and candle lighting drop the seconds, Motzei uses the 24-second rule (as on the Shellys).
// The other zmanim are rounded the cautious way: deadlines down, earliest times up.
function zdayShift(n) {
  var v = $("zdd").value || new Date().toISOString().slice(0, 10), p = v.split("-");
  $("zdd").value = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2] + n)).toISOString().slice(0, 10);
  zday();
}
function hm12(t, tz) { var d = new Date((t + tzOff(t, tz)) * 1000), h = d.getUTCHours() % 12 || 12; return h + ":" + p2(d.getUTCMinutes()); }   // luach style: 2:00, not 14:00
function solarNoon(hc, date, lon) {             // true midday (sun crossing the meridian), Hebcal's NOAA calculator, unix seconds
  var N = hc.NOAACalculator, u = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  return u / 1000 + Math.round(N.getSolarNoonUTC(N.getJulianCenturiesFromJulianDay(u / 86400000 + 2440587.5), -lon) * 60);
}
function zLondon(hc, z, L, date, hol, sec, down, up) {   // the Kedassia London luach rules (their list of zmanim)
  function near(t) { return t % 60 >= 30 ? t - t % 60 + 60 : t - t % 60; }
  var sr = sec(z.sunrise()), ss = sec(z.sunset()); if (!sr || !ss) return [];
  var a = sr - 4320, hM = (ss + 4320 - a) / 12, hG = (ss - sr) / 12, noon = solarNoon(hc, date, L.lon);
  var rows = [
    ["Dawn (Alos, 72 min)", near(a)],
    ["Sunrise", near(sr)],
    ["Latest Shema (Magen Avraham)", down(Math.floor(a + 3 * hM))],
    ["Latest Shema (Gra)", down(Math.floor(sr + 3 * hG))],
    ["Latest Shacharis (Magen Avraham)", down(Math.floor(a + 4 * hM))],
    ["Latest Shacharis (Gra)", down(Math.floor(sr + 4 * hG))],
    ["Midday (Chatzos)", near(noon)],
    ["Earliest Mincha (Mincha Gedola)", up(Math.ceil(Math.max(a + 6.5 * hM, noon + 1800)))],
    ["Sunset (Shkiah)", down(ss)]
  ];
  var plag = up(Math.ceil(a + 10.75 * hM));
  if (plag <= down(ss) - 180) rows.push(["Plag HaMincha (Magen Avraham)", plag]);
  return rows;
}
function zday() {
  var out = $("zdo"), L = zloc(), F = zform();
  if (!$("zdd").value) { var t0 = Math.floor(Date.now() / 1000); $("zdd").value = new Date((t0 + tzOff(t0, L.tz)) * 1000).toISOString().slice(0, 10); }
  var p = $("zdd").value.split("-"), y = +p[0], mo = +p[1], dd = +p[2];
  out.innerHTML = '<p class="empty">Working it out</p>';
  hebcalLib().then(function (hc) {
    var date = new Date(y, mo - 1, dd), loc = new hc.Location(L.lat, L.lon, false, L.tz, L.name || L.id, "XX");
    var z = new hc.Zmanim(loc, date, false), hd = new hc.HDate(date), wd = date.getDay();
    function sec(x) { return x instanceof Date && !isNaN(x.getTime()) ? Math.floor(x.getTime() / 1000) : 0; }
    function down(t) { return t - t % 60; }
    function up(t) { return t % 60 ? t - t % 60 + 60 : t; }
    // what kind of day: Shabbos, Yom Tov, holidays, fasts, Rosh Chodesh ...
    var hol = (hc.HebrewCalendar.getHolidaysOnDate(hd, false) || []).filter(function (e) { return !(e.getFlags() & hc.flags.DAF_YOMI); });
    var chag = hol.some(function (e) { return e.getFlags() & hc.flags.CHAG; });
    var parsha = "";
    try { var sd = hc.getSedra(hd.getFullYear(), false).lookup(wd === 6 ? hd : hd.onOrAfter(6)); if (sd && sd.parsha && !sd.chag) parsha = sd.parsha.map(function (n) { return hc.Locale.gettext(n, "ashkenazi"); }).join("-"); } catch (e) { }
    var tags = [];
    if (wd === 6) tags.push({ k: "holy", t: "Shabbos" + (parsha ? ", Parshas " + parsha : "") });
    if (chag) tags.push({ k: "holy", t: "Yom Tov" });
    if (wd === 5 && !chag) tags.push({ k: "erev", t: "Erev Shabbos" });
    hol.forEach(function (e) { var g = e.getFlags(); tags.push({ k: g & hc.flags.CHAG ? "holy" : g & (hc.flags.EREV | hc.flags.MINOR_FAST | hc.flags.MAJOR_FAST) ? "erev" : "info", t: e.render("ashkenazi") }); });
    if (!tags.length) tags.push({ k: "info", t: "Weekday" + (parsha ? " (this week: Parshas " + parsha + ")" : "") });
    // the day's zmanim
    var lon = F.hm === 2, rows;
    if (lon) rows = zLondon(hc, z, L, date, hol, sec, down, up);
    else rows = [
      ["Dawn (Alos HaShachar)", up(sec(z.alotHaShachar()))],
      ["Earliest tallis and tefillin (Misheyakir)", up(sec(z.misheyakir()))],
      ["Sunrise", up(sec(z.sunrise()))],
      ["Latest Shema (Magen Avraham)", down(sec(z.sofZmanShmaMGA()))],
      ["Latest Shema (Gra)", down(sec(z.sofZmanShma()))],
      ["Latest Shacharis (Magen Avraham)", down(sec(z.sofZmanTfillaMGA()))],
      ["Latest Shacharis (Gra)", down(sec(z.sofZmanTfilla()))],
      ["Midday (Chatzos)", down(sec(z.chatzot()))],
      ["Earliest Mincha (Mincha Gedola)", up(sec(z.minchaGedola()))],
      ["Mincha Ketana", up(sec(z.minchaKetana()))],
      ["Plag HaMincha", up(sec(z.plagHaMincha()))],
      ["Sunset (Shkiah)", down(sec(z.sunset()))]
    ];
    var motzei = false;
    // candle lighting / Motzei that evening, with your settings (same rows the GitHub job writes)
    var ev = zrows(hc, L, date, date).filter(function (r) { return r.date === ymdL(date); });
    ev.forEach(function (r) {
      if (r.type === 1 && r.mode === 0) rows.push(["Candle lighting (" + F.c + " min before sunset)", r.sunset - r.sunset % 60 - F.c * 60, "zm"]);
      else { motzei = true; var hv = havCalc(r, F); if (hv.t) rows.push([(r.type === 2 ? "Motzei" : "Yom Tov night (no candle lighting time)") + (F.hm === 0 ? ", Geonim" : ", Rabbeinu Tam"), hv.t, "zm"]); }
    });
    if (lon) {                                    // weekday nightfall per the luach (on Motzei Shabbos/Yom Tov the time above)
      if (!motzei) {
        var fast = hol.some(function (e) { var g = e.getFlags(); return (g & (hc.flags.MINOR_FAST | hc.flags.MAJOR_FAST)) && !(g & hc.flags.YOM_KIPPUR_KATAN); });
        var tn = sec(z.tzeit(fast ? 7.0833 : 8.05)); if (tn) rows.push([fast ? "End of fast (7.0833\u00b0)" : "Nightfall (Tzeis, 8.05\u00b0)", up(tn)]);
        var ssx = sec(z.sunset()); if (ssx) rows.push(["Nightfall, Rabbeinu Tam (72 min)", up(ssx + 4320)]);
      }
    } else { var tg = sec(z.tzeit(8.5)); if (tg) rows.push(["Nightfall (Tzeis, 8.5\u00b0)", r24(tg)]); }
    rows.sort(function (a, b) { return a[1] - b[1]; });
    out.innerHTML = '<p class="wk-head">' + esc(DL[wd] + " " + dd + " " + ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][mo - 1] + " " + y + ", " + hd.render("en")) + ", " + esc(L.name || L.id) + "</p>" +
      '<div class="zd-tags">' + tags.map(function (x) { return '<span class="zd-tag ' + x.k + '">' + esc(x.t) + "</span>"; }).join("") + "</div>" +
      '<ul class="evs zd-list">' + rows.filter(function (r) { return r[1]; }).map(function (r) {
        return '<li class="ev' + (r[2] ? "" : " info") + '"><span class="ev-when"><b>' + (lon ? hm12(r[1], L.tz) : hmIn(r[1], L.tz)) + '</b></span><span class="ev-why">' + esc(r[0]) + "</span></li>";
      }).join("") + "</ul>" +
      (lon ? '<p class="hint">As the Kedassia London luach: sunrise and sunset at 50\u2032 below the horizon; Magen Avraham with 72 fixed minutes; Shema and Shacharis rounded down, Alos, sunrise and Chatzos to the nearest minute, Mincha Gedola and Plag up; Plag left out when it is less than 3 minutes before sunset. Nightfall on weekdays 8.05\u00b0 (fast days 7.0833\u00b0) and Rabbeinu Tam 72 fixed minutes, both rounded up.</p>'
           : '<p class="hint">Sunset and candle lighting drop the seconds; Motzei is rounded up to the next minute. Other times are rounded the cautious way: deadlines down, earliest times up.</p>');
  }).catch(function (e) { out.innerHTML = '<p class="empty">' + esc(e.message) + "</p>"; });
}
function dayTitle(w) { var d = new Date(w * 1000); return DL[d.getUTCDay()] + " " + d.getUTCDate() + " " + ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][d.getUTCMonth()]; }

// ------------------------------------------------------------------ settings of one output (Manage devices): input, temperature, Google Sheet
var OD = null, OT = null;                         // the output being set up, and its thermo status and settings
function oeditAt(i, sw) {                         // from a row of the device list
  var e = DE[i], base = e.self ? "" : "http://" + e.oip;
  var d = DEVS.filter(function (x) { return (x.base || "") === base && (sw < 0 || x.sw === sw); })[0];
  if (!d) { $("dmsg").textContent = "Save the devices first, then open its settings."; return; }
  if (isSens(d)) { location.hash = ""; setTimeout(function () { if (SEL !== d) pick(DEVS.indexOf(d)); }, 60); return; }
  oedit(d);
}
function oedit(d) {
  OD = d; OT = null;
  $("oset").hidden = false; $("oset-t").textContent = "Settings for " + d.name;
  $("os-th").hidden = $("os-gs").hidden = true; $("thmsg").textContent = $("thgmsg").textContent = $("imsg").textContent = "";
  ipShow();
  thFind(d).then(function (id) {
    if (OD !== d || id === null) return;
    return Promise.all([thCmd(d, ""), rpcAt(d.base, "KVS.Get", { key: "thermo_z" + d.sw }).then(function (r) { return JSON.parse(r.value); }).catch(function () { return null; })])
      .then(function (a) {
        if (OD !== d) return;
        OT = { d: d, st: a[0], cfg: a[1] || { p: a[0].sen.length ? a[0].sen[0][0] : -1, o: -1, f: -1, h: 5, mx: 900, mh: 6, m: 1 } };
        $("os-th").hidden = $("os-gs").hidden = false;
        thForm(); thGsForm();
        if (!a[1]) $("thmsg").textContent = "Temperature control isn't set up on this output yet: choose the probe and press Save.";
      });
  }).catch(function (e) { $("thmsg").textContent = "Not reachable just now (" + e.message + ")"; });
  setTimeout(function () { $("oset").scrollIntoView({ block: "start", behavior: "smooth" }); }, 50);
}
function oclose() { OD = OT = null; $("oset").hidden = true; }
function osettings() {                            // from an output's window: its settings in Manage devices
  var d = SEL;
  if (d) pick(DEVS.indexOf(d));                   // closes the window
  location.hash = "#settings";
  setTimeout(function () { $("manage").open = true; oedit(d); }, 60);
}

// ------------------------------------------------------------------ device list editor
var DE = null;
// ---- what each output is: lights, heating, air con, showers, pump, a sensor or something else. Kept on its own device as zmanim_kinds {"0":"light"}
var KINDS = [["light", "Lights"], ["heat", "Heating"], ["mikvah", "Mikvah heating"], ["ac", "Air con"], ["shower", "Showers"], ["pump", "Pump"], ["sensor", "Occupancy sensor"], ["other", "Something else"]];
function kLoad(e) {                               // fills e.outs [{sw, name}], e.kinds and e.th (outputs that a temperature controls)
  if (e.kl) return e.kl;
  var base = e.self ? "" : "http://" + (e.oip || e.ip), outs = [];
  function next(n) {
    return n > 3 ? null : rpcAt(base, "Switch.GetConfig", { id: n }).then(function (c) { outs.push({ sw: n, name: c.name || "" }); return next(n + 1); }, function (x) { if (!outs.length && n === 0) throw x; });
  }
  e.kl = Promise.resolve(next(0)).then(function () { return rpcAt(base, "KVS.Get", { key: "zmanim_kinds" }).then(function (r) { return JSON.parse(r.value) || {}; }).catch(function () { return {}; }); })
    .then(function (k) { e.kinds = k; return rpcAt(base, "KVS.Get", { key: "zmanim_rooms" }).then(function (r) { return JSON.parse(r.value) || {}; }).catch(function () { return {}; }); })
    .then(function (k) { e.rooms = k; e.rnew = {}; e.was = JSON.parse(JSON.stringify(e.kinds)); return rpcAt(base, "KVS.GetMany", { match: "thermo_z*" }).catch(function () { return null; }); })
    .then(function (r) {
      var it = r && r.items || [], keys = Array.isArray(it) ? it.map(function (x) { return x.key; }) : Object.keys(it);
      e.th = keys.map(function (k) { return +k.slice(8); });
      if (e.fresh && outs.length > 1) e.chs = outs.map(function (o) { return { sw: o.sw, name: o.name, orig: o.name }; });
      e.outs = outs; return e;
    });
  e.kl.catch(function () { e.kl = null; });
  return e.kl;
}
function kTodo(e) { return (e.outs || []).filter(function (o) { return !e.kinds[o.sw] && e.th.indexOf(o.sw) < 0; }); }
function kSel(i, sw) {                            // the choice for one output of device i
  var e = DE[i], v; if (!e.outs) return "";
  if (e.th.indexOf(sw) >= 0) return '<span class="dv-k">Heating</span>' + rSel(i, sw, "heat");
  v = e.kinds[sw] || "";
  return '<select class="dv-k' + (v ? "" : " todo") + '" aria-label="What is ' + esc(((e.chs || []).filter(function (c) { return c.sw === sw; })[0] || e).name || "it") + '?" onchange="kSet(' + i + "," + sw + ',this)">' +
    (v ? "" : '<option value="">What is it?</option>') + KINDS.map(function (k) { return '<option value="' + k[0] + '"' + (k[0] === v ? " selected" : "") + ">" + k[1] + "</option>"; }).join("") + "</select>" + rSel(i, sw, v);
}
function rAll() {                                 // the names of the rooms so far
  var o = {}; function add(n) { n = String(n || "").trim(); if (n && !(rkeyOf(n) in o)) o[rkeyOf(n)] = n; }
  DEVS.forEach(function (d) { add(d.room); }); (DE || []).forEach(function (e) { for (var k in e.rooms || {}) add(e.rooms[k]); });
  return Object.keys(o).sort().map(function (k) { return o[k]; });
}
function rAsk(e, sw) { return e.kinds[sw] === "sensor" ? !String(e.rooms[sw] || "").trim() : e.rnew[sw] ? !String(e.rooms[sw] || "").trim() : !!e.fresh && e.rooms[sw] === undefined; }   // must still be chosen
function rSel(i, sw, kind) {                      // the room of one output: asked for every new one ("No room" is an answer), a sensor must have one
  var e = DE[i], v = e.rooms[sw], need = rAsk(e, sw), sen = kind === "sensor";
  if (e.rnew[sw]) return '<input class="dv-k dv-r' + (need ? " todo" : "") + '" id="rn' + i + "-" + sw + '" maxlength="40" aria-label="Name of the new room" placeholder="Name of the new room" value="' + esc(v || "") + '" oninput="rType(' + i + "," + sw + ',this)">';
  return '<select class="dv-k dv-r' + (need ? " todo" : "") + '" aria-label="Which room is it in?" onchange="rSet(' + i + "," + sw + ',this)">' +
    (need ? '<option value="?" selected>Which room?</option>' : "") + rAll().map(function (n) { return '<option' + (rkeyOf(n) === rkeyOf(v) ? " selected" : "") + ">" + esc(n) + "</option>"; }).join("") + '<option value="+">New room…</option>' +
    (sen ? "" : '<option value=""' + (!need && !v ? " selected" : "") + ">No room</option>") + "</select>";
}
function rSet(i, sw, el) {
  var e = DE[i]; if (el.value === "?") return; e.rch = true;
  if (el.value === "+") { e.rnew[sw] = true; e.rooms[sw] = ""; dlist(); $("rn" + i + "-" + sw).focus(); return; }
  e.rooms[sw] = el.value; dlist();
}
function rType(i, sw, el) { DE[i].rooms[sw] = el.value.slice(0, 40); DE[i].rch = true; el.classList.toggle("todo", rAsk(DE[i], sw)); }
function rBad() {                                 // what is missing or double, or ""
  var seen = {}, bad = "", L = [];
  DEVS.forEach(function (d) { if (d.kind === "sensor" && d.room && !(DE || []).some(function (e) { return e.outs && (e.self ? !d.base : d.base === "http://" + e.oip); }) && (DE || []).some(function (e) { return e.self ? !d.base : d.base === "http://" + e.oip; })) L.push([d.room, d.name]); });
  DE.forEach(function (e) { (e.outs || []).forEach(function (o) { if (e.kinds[o.sw] === "sensor" && e.th.indexOf(o.sw) < 0) L.push([String(e.rooms[o.sw] || "").trim(), (e.outs.length > 1 && (((e.chs || []).filter(function (c) { return c.sw === o.sw; })[0] || {}).name || "output " + (o.sw + 1))) || e.name || e.ip]); }); });
  DE.forEach(function (e) { (e.outs || []).forEach(function (o) { if (!bad && e.kinds[o.sw] !== "sensor" && rAsk(e, o.sw)) bad = (e.rnew[o.sw] ? "Type the name of the new room for " : "Choose which room ") + ((e.outs.length > 1 && ((e.chs || []).filter(function (c) { return c.sw === o.sw; })[0] || {}).name) || (e.outs.length > 1 ? "output " + (o.sw + 1) : "") || e.name || e.ip) + (e.rnew[o.sw] ? "" : " is in, or No room") + ", then press Save devices."; }); });
  L.forEach(function (x) { if (bad) return; if (!x[0]) bad = "Choose which room " + (x[1] || "the sensor") + " is in, then press Save devices."; else if (rkeyOf(x[0]) in seen) bad = x[0] + " has a sensor already: " + seen[rkeyOf(x[0])] + "."; else seen[rkeyOf(x[0])] = x[1] || "the sensor"; });
  return bad;
}
function kSet(i, sw, el) { if (!el.value) return; DE[i].kinds[sw] = el.value; DE[i].kch = true; dlist(); }
function kAll() {                                 // reads them all, then shows the list again
  if (!DE) return; var L = DE;
  L.filter(function (e) { return !e.outs && (e.self || e.oip); }).reduce(function (p, e) { return p.then(function () { return kLoad(e).catch(function () {}); }); }, Promise.resolve())
    .then(function () { if (DE === L) dlist(); });
}
function vNum(v) { var p = String(v || "").replace("v", "").split("."); return +p[0] * 100 + (+p[1] || 0); }
function verTxt(d) { var v = d.sum && d.sum.v; return v ? "v" + Math.floor(v / 10) + "." + v % 10 : ""; }   // 89 -> v8.9
function dlist() {
  if (DE === null) DE = DEVS.filter(main).map(function (d) {
    var nm = d.base ? (d.dname || "") : (DEVS[0].dname || "");
    var chs = d.multi && d.sum && d.sum.chs ? d.sum.chs.map(function (c) { return { sw: c[0], name: c[1] || "", orig: c[1] || "" }; }) : [];
    return { ip: d.ip || "", oip: d.ip || "", mac: d.mac || "", name: nm, orig: nm, self: !d.base, chs: chs, v: verTxt(d) };
  });
  $("dvl").innerHTML = DE.map(function (e, i) {
    return '<li class="dv"><input aria-label="Name" placeholder="Name" value="' + esc(e.name) + '" oninput="DE[' + i + '].name=this.value">' +
      (!e.v ? "" : window.WEB_UP && !e.fresh ? '<button title="Script version" onclick="WEB_UP(\'' + (e.self ? "" : esc(e.oip)) + '\')">' + e.v + (vNum(e.v) < vNum(window.WEB_NEW) ? ", update to v" + esc(window.WEB_NEW) : "") + "</button>" :      // the website, the owner's login: a new script can be loaded
        '<span class="dv-v" title="Script version">' + e.v + "</span>") +
      (e.self ? '<span class="dv-self">This device</span>' + (!(e.chs || []).length ? kSel(i, (e.outs || [{ sw: 0 }])[0].sw) + '<button onclick="oeditAt(' + i + ',-1)">Settings</button>' : "") :
        '<input aria-label="IP address" placeholder="IP address" inputmode="decimal" value="' + esc(e.ip) + '" oninput="DE[' + i + '].ip=this.value.trim()"' + (e.fresh ? ' onchange="dip(' + i + ')"' : "") + ">" +
        (!(e.chs || []).length && e.outs ? kSel(i, e.outs[0].sw) : "") +
        '<button onclick="ddel(' + i + ')">Remove</button>' +
        (!(e.chs || []).length && e.oip && !e.fresh ? '<button onclick="oeditAt(' + i + ',-1)">Settings</button>' : "") +
        (GROUPS.length > 1 && e.ip === e.oip && e.oip ? '<select class="dv-mv" aria-label="Move to another main device" onchange="dmove(' + i + ',+this.value)"><option value="">Move to…</option>' +
          GROUPS.map(function (g, gi) { return g[1] === MYIP ? "" : '<option value="' + gi + '">' + esc(g[0]) + "</option>"; }).join("") + "</select>" : "")) + "</li>" +
      (e.chs || []).map(function (c, k) {                 // outputs of a multi-relay device
        return '<li class="dv dv-ch"><span class="dv-out">Output ' + (c.sw + 1) + '</span><input aria-label="Name of output ' + (c.sw + 1) + '" placeholder="Name of output ' + (c.sw + 1) + '" value="' + esc(c.name) + '" oninput="DE[' + i + '].chs[' + k + '].name=this.value">' + kSel(i, c.sw) +
          ((e.self || e.oip) && !e.fresh ? '<button onclick="oeditAt(' + i + ',' + c.sw + ')">Settings</button>' : "") + "</li>";
      }).join("");
  }).join("");
  var R = rAll(); $("rvb").hidden = !R.length;
  $("rvl").innerHTML = R.map(function (n) { return '<li class="dv"><input maxlength="40" aria-label="Name of the room ' + esc(n) + '" value="' + esc(n) + '" onchange="rRen(this)" data-n="' + esc(n) + '"></li>'; }).join("");
}
function rRen(el) {                               // another name for a room: on every output that is in it
  var old = el.dataset.n, n = el.value.trim(), no = DE.filter(function (e) { return !e.outs && (e.self || e.oip); })[0];
  if (!n) { el.value = old; return; }
  if (no) { el.value = old; $("dmsg").textContent = (no.name || no.ip) + " doesn't answer, so its rooms can't be changed now. Try again when it does."; return; }
  DE.forEach(function (e) { for (var k in e.rooms || {}) if (rkeyOf(e.rooms[k]) === rkeyOf(old)) { e.rooms[k] = n; e.rch = true; } });
  DEVS.forEach(function (d) { if (rkeyOf(d.room) === rkeyOf(old)) d.room = n; });
  dlist(); $("dmsg").textContent = old + " becomes " + n + " when you press Save devices.";
}
function dadd() { if (DE === null) dlist(); DE.push({ ip: "", oip: "", mac: "", name: "", orig: "", self: false, fresh: true }); dlist(); }
function dip(i) {                                 // a new device's address is typed: read its outputs, so type and room are asked at once
  var e = DE[i]; if (!e || !e.fresh || !/^\d+\.\d+\.\d+\.\d+$/.test(e.ip) || (e.outs && e.oip === e.ip)) return;
  var ip = e.oip = e.ip; e.outs = e.kl = null; e.chs = []; e.mac = ""; $("dmsg").textContent = "Reading its outputs";
  rpcAt("http://" + ip, "Shelly.GetDeviceInfo").then(function (d) { e.mac = String(d.mac || "").toLowerCase(); if (!e.name) e.name = e.orig = d.name || ""; return kLoad(e); })
    .then(function () { if (e.ip !== ip) return; $("dmsg").textContent = "Choose what each output is and its room, then press Save devices."; dlist(); }, function (x) { e.kl = null; $("dmsg").textContent = ip + " doesn't answer (" + x.message + ")"; });
}
function ddel(i) { DE.splice(i, 1); dlist(); }

// Asks when some output has no kind yet, on the website and on the local IP address
function kAsk() {
  var seen = {}, todo = 0;
  DEVS.reduce(function (p, d) {
    return p.then(function () {
      var b = d.base || ""; if (seen[b] || d.err) return null; seen[b] = 1;
      var e = { self: !b, ip: b.slice(7), oip: b.slice(7) };
      return kLoad(e).then(function () { todo += kTodo(e).length; }).catch(function () {});
    });
  }, Promise.resolve()).then(function () { $("kask").hidden = !todo; if (location.hash === "#settings" && (window.WEB || todo) && !$("manage").open) kOpen(); });
}
// load the page again. Inside the website it is in a frame, which only the page around it can load again
function again() { if (window.WEB_GO && parent !== window) parent.postMessage({ go: location.hash === "#settings" ? "set" : "zm", again: 1 }, "*"); else location.reload(); }
function kOpen() { location.hash = "#settings"; $("manage").open = true; setTimeout(function () { $("manage").scrollIntoView(); }, 50); }

// ---- find devices: scan this network for Shellys running the zmanim script
var FIND = null;                                 // { run, list: [{ip, mac, name, model, zm}] }
function outName(x) {                            // no name of its own: a Shelly with one output goes by the name of that output
  if (x.name) return Promise.resolve(x);
  var b = "http://" + x.ip, n = "";
  return rpcAt(b, "Switch.GetConfig", { id: 0 }).then(function (c) { n = (c && c.name) || ""; return n && rpcAt(b, "Switch.GetConfig", { id: 1 }).then(function () { n = ""; }, function () {}); })
    .catch(function () {}).then(function () { if (n) { x.name = n; x.out = true; } return x; });
}
function dfind() {
  if (FIND && FIND.run) { FIND.run = false; return; }   // second press stops the scan
  if (DE === null) dlist();
  var known = {};
  DE.forEach(function (e) { if (e.ip) known[e.ip] = 1; if (e.mac) known[e.mac.toLowerCase()] = 1; });
  DEVS.forEach(function (d) { if (d.mac) known[d.mac.toLowerCase()] = 1; });
  GROUPS.forEach(function (g) { known[g[1]] = 1; });          // other groups' main devices
  FIND = { run: true, list: [], done: 0, total: 0 };
  $("dfbtn").textContent = "Stop search"; frender("Finding this device's network");
  webNear().then(function (l) {                   // on the website: those with their own connection are known already, also in another network
    l.forEach(function (x) { if (known[x.mac]) return; known[x.mac] = known[x.ip] = 1; FIND.list.push(x); }); return Promise.all(l.map(outName)); }).then(function () { return myIps();
  }).then(function (me) {
    if (!me.length) throw new Error("couldn't find this device's own IP address");
    var next = 0, list = myNet(me.concat(DE.map(function (e) { return e.ip; }).filter(function (x) { return /^\d+\.\d+\.\d+\.\d+$/.test(x || ""); })))          // also around the devices in the list
      .filter(function (x) { return !known[x]; });
    FIND.total = list.length;
    function ask(ip, method, params) {             // RPC to another device, relayed through this Shelly
      return rpcLocal("HTTP.Request", { method: "POST", url: "http://" + ip + "/rpc", timeout: 2,
          body: JSON.stringify({ id: 1, method: method, params: params || {} }) })
        .then(function (r) { var j = JSON.parse(r.body); if (j.error) throw new Error(j.error.message); return j.result; });
    }
    function check(ip) {                           // a Shelly? running the zmanim script?
      return ask(ip, "Shelly.GetDeviceInfo").then(function (i) {
        if (!i || !i.mac) return;
        var mac = String(i.mac).toLowerCase();
        if (known[mac]) return;
        var dev = { ip: ip, mac: mac, name: i.name || "", id: i.id || "", model: i.model || i.app || "", zm: false };
        return ask(ip, "Script.List").then(function (r) {
          var run = (r.scripts || []).filter(function (x) { return x.running; });
          return run.reduce(function (p, x) {
            return p.then(function () {
              if (dev.zm) return;
              return ask(ip, "Script.Eval", { id: x.id, code: "typeof webCmd" }).then(function (t) { if (t && t.result === "function") dev.zm = true; }).catch(function () {});
            });
          }, Promise.resolve());
        }).catch(function () {}).then(function () { return outName(dev); }).then(function () { FIND.list.push(dev); });
      }).catch(function () {});
    }
    function worker() {
      if (!FIND.run || next >= list.length) return Promise.resolve();
      var ip = list[next++];
      return check(ip).then(function () { FIND.done++; frender(); return worker(); });
    }
    return Promise.all([worker(), worker(), worker(), worker()]);
  }).then(function () {
    var stopped = !FIND.run; FIND.run = false;
    frender(stopped ? "Search stopped." : "Search finished.");
  }).catch(function (e) { FIND.run = false; frender("Search failed: " + e.message); });
}
function frender(msg) {
  var F = FIND; if (!F) return;
  $("dfbtn").textContent = F.run ? "Stop search" : "Find devices";
  var zm = F.list.filter(function (x) { return x.zm; }), other = F.list.filter(function (x) { return !x.zm; });
  var h = '<p class="note">' + esc(msg || (F.run ? "Searching " + F.done + " of " + F.total + " addresses" : "")) + "</p>";
  if (zm.length) h += '<ul class="dvl">' + zm.map(function (x) {
    var i = F.list.indexOf(x);
    return '<li class="dv"><span class="df-name">' + esc(x.name || x.id || x.ip) + '<small>' + esc(x.ip + (x.model ? ", " + x.model : "")) + '</small></span><button onclick="dfadd(' + i + ')"' + (x.added ? " disabled" : "") + ">" + (x.added ? "Added" : "Add") + "</button></li>";
  }).join("") + "</ul>";
  else if (!F.run) h += '<p class="hint">No new devices with the zmanim script found.</p>';
  if (other.length) h += '<p class="hint">Also found, without the zmanim script: ' + other.map(function (x) { return esc((x.name || x.id) + " (" + x.ip + ")") + (window.WEB_UP && x.web ? ' <button onclick="WEB_UP(\'' + esc(x.ip) + '\')">Load the script</button>' : ""); }).join(", ") + (window.WEB_UP ? "" : ". Install the script on them to add them.") + "</p>";
  $("dfind").innerHTML = h;
}
function dfadd(i) {
  var x = FIND.list[i]; if (!x || x.added) return;
  x.added = true;
  DE.push({ ip: x.ip, oip: x.ip, mac: x.mac, name: x.name, orig: x.out ? "" : x.name, self: false, fresh: true, chs: [] });          // x.out: saved on the Shelly as its own name
  dlist(); frender(); $("dmsg").textContent = "Added " + (x.name || x.ip) + ". Choose what each output is and its room, then press Save devices.";
  kAll();
}
function dsave() {
  var ips = [], bad = null;
  DE = DE.filter(function (e) { return e.self || e.ip || e.name; });        // an empty new row is just ignored
  DE.forEach(function (e) { if (e.self) return; if (!/^[A-Za-z0-9.\-]+(:\d+)?$/.test(e.ip)) bad = e.ip || "(empty)"; else {
    var k = e.mac && e.ip === e.oip ? DEVS.filter(function (x) { return !x.sub && x.base && x.mac === e.mac; })[0] : null;
    ips.push(k ? peerStr(e.ip, e.mac, k.core, k.sw) : e.ip + (e.mac && e.ip === e.oip ? "#" + e.mac : ""));
  } });
  if (bad) { $("dmsg").textContent = "Not a valid IP address: " + bad; return; }
  if (DE.some(function (e) { return e.name.length > 40 || (e.chs || []).some(function (c) { return c.name.length > 40; }); })) { $("dmsg").textContent = "Names can be up to 40 characters"; return; }
  // a new device: what is each output?
  var ask = DE.filter(function (e) { return e.fresh && !e.outs; });
  if (ask.length) {
    $("dmsg").textContent = "Reading the outputs";
    ask.reduce(function (p, e) { return p.then(function () { return kLoad(e).catch(function (x) { throw new Error(e.ip + " doesn't answer (" + x.message + ")"); }); }); }, Promise.resolve())
      .then(function () { dlist(); dsave(); }).catch(function (x) { dlist(); $("dmsg").textContent = x.message; });
    return;
  }
  var un = DE.filter(function (e) { return e.fresh && kTodo(e).length; })[0];
  if (un) { $("dmsg").textContent = "Choose what each output of " + (un.name || un.ip) + " is, then press Save devices."; var f = $("dvl").querySelector("select.todo"); if (f) f.focus(); return; }
  var rb = rBad(); if (rb) { $("dmsg").textContent = rb; var rf = $("dvl").querySelector(".dv-r.todo"); if (rf) rf.focus(); return; }
  $("dmsg").textContent = "Saving";
  var errs = [], p = Promise.resolve();
  DE.forEach(function (e) {
    if (!e.kch && !e.rch) return;
    var b = e.self ? "" : "http://" + e.ip, ro = {}; function bad(x) { errs.push((e.name || e.ip) + ": " + x.message); }
    Object.keys(e.rooms).forEach(function (k) { var n = String(e.rooms[k] || "").trim(), a = rAll().filter(function (x) { return rkeyOf(x) === rkeyOf(n); })[0]; if (n) ro[k] = a || n; });
    p = p.then(function () { return rpcAt(b, "KVS.Set", { key: "zmanim_rooms", value: JSON.stringify(ro) }).catch(bad); });
    e.outs.forEach(function (o) {
      var sen = e.kinds[o.sw] === "sensor"; if (sen === (e.was[o.sw] === "sensor")) return;
      // a new sensor: its own schedules off, its input only read by the script, and no power after a power cut until the script knows it isn't Shabbos
      p = p.then(function () { return rpcAt(b, "Switch.SetConfig", { id: o.sw, config: sen ? { in_mode: "detached", initial_state: "off" } : { initial_state: "restore_last" } }); })
        .then(function () { return sen ? rpcAt(b, "Input.SetConfig", { id: o.sw, config: { type: "switch", enable: true } }) : null; })
        .then(function () { return sen ? rpcAt(b, "Schedule.List") : null; })
        .then(function (r) {
          return (r && r.jobs || []).filter(function (j) { var c = j.calls && j.calls[0]; return j.enable && c && /^switch\./i.test(c.method) && c.params && (c.params.id || 0) === o.sw; })
            .reduce(function (q, j) { return q.then(function () { return rpcAt(b, "Schedule.Update", { id: j.id, enable: false }); }); }, Promise.resolve());
        }).catch(bad);
    });
    if (e.kch) p = p.then(function () {
      return rpcAt(e.self ? "" : "http://" + e.ip, "KVS.Set", { key: "zmanim_kinds", value: JSON.stringify(e.kinds) }).catch(function (x) { errs.push((e.name || e.ip) + ": " + x.message); });
    });
  });
  p = p.then(function () { return listWrite("", "zmanim_peers", ips); });
  DE.forEach(function (e) {
    if (e.name === e.orig) return;
    p = p.then(function () {
      return rpcAt(e.self ? "" : "http://" + e.ip, "Sys.SetConfig", { config: { device: { name: e.name || null } } })
        .catch(function (x) { errs.push((e.name || e.ip) + ": " + x.message); });
    });
  });
  DE.forEach(function (e) {                         // output names are stored on the device (Switch.SetConfig)
    (e.chs || []).forEach(function (c) {
      if (c.name.trim() === c.orig) return;
      p = p.then(function () {
        return rpcAt(e.self ? "" : "http://" + e.ip, "Switch.SetConfig", { id: c.sw, config: { name: c.name.trim() || null } })
          .catch(function (x) { errs.push("output " + (c.sw + 1) + " of " + (e.name || e.ip) + ": " + x.message); });
      });
    });
  });
  p.then(function () {
    if (errs.length) $("dmsg").textContent = "Saved the list, but couldn't rename " + errs.join("; ");
    else again();
  }).catch(function (x) { $("dmsg").textContent = "Failed: " + x.message; });
}

var BUSY0 = false;
// ------------------------------------------------------------------ page
document.getElementById("app").outerHTML =
'<main>' +
  '<div class="topbar" id="mainbar"><span class="tb-title" id="tbt">Zmanim Controller</span><a class="tb-btn" href="#settings">Settings</a></div>' +
  '<p class="now" id="now">&nbsp;</p>' +
  '<section class="hero" id="hero" aria-live="polite"><p class="hero-wait">Loading zmanim</p></section>' +
  '<section class="kask" id="kask" hidden><p>Choose what each output is: lights, heating, mikvah heating, air con, showers, a pump, an occupancy sensor or something else.</p><button class="primary" onclick="kOpen()">Choose</button></section>' +
  '<section aria-label="Devices"><div id="cards"></div></section>' +
  '<dialog class="smsd" id="smsd"><div id="smsd-in"></div><div class="row">' + (window.WEB && window.WEB_GO ? '<button class="primary" onclick="WEB_GO(\'sms\')">Change in SMS options</button>' : "") + '<button onclick="$(\'smsd\').close()">Close</button></div></dialog>' +
  '<section class="sheet" id="detail" hidden role="dialog" aria-modal="true" aria-labelledby="det-name">' +
    '<div class="sheet-bg" onclick="pick(DEVS.indexOf(SEL))"></div>' +
    '<div class="sheet-in" id="sheet-in">' +
    '<div class="det-bar" id="det-bar"><span class="lamp"></span><h2 id="det-name"></h2><span id="det-state"></span>' +
      '<button class="det-close" id="det-close" onclick="pick(DEVS.indexOf(SEL))" aria-label="Close">&times;</button></div>' +
    '<div class="tabs" role="tablist">' +
      '<button role="tab" id="tb-sch" onclick="tab(\'sch\')">Schedules</button><button role="tab" id="tb-up" onclick="tab(\'up\')">Coming up</button>' +
      '<button role="tab" id="tb-hist" onclick="tab(\'hist\')">History</button><button role="tab" id="tb-tmp" onclick="tab(\'tmp\')" hidden>Temperature</button><button role="tab" id="tb-oc" onclick="tab(\'oc\')" hidden>Sensor</button></div>' +
    '<div class="tabp" id="t-sch" role="tabpanel"><div class="ph"><p class="hint">Tap a schedule to change it. The switch turns it on or off.</p><button class="ph-btn" id="cpall" onclick="cpopen(\'all\')">Copy all to…</button></div>' +
      '<ul id="sl" class="schs"></ul>' +
      '<div class="cpbox" id="cpbox" hidden><span id="cplabel"></span><select id="cpto" aria-label="Copy to"></select>' +
        '<div class="row"><button class="primary" onclick="cpgo()">Copy</button><button onclick="cpclose()">Cancel</button></div></div>' +
      '<button class="add" id="sadd" onclick="sadd()">+ Add a schedule</button>' +
      '<div class="form" id="sform" hidden><h4 id="sft">New schedule</h4>' +
        '<label>When<select id="stg" onchange="sform()"><option value="0">At a fixed time</option><option value="1">At candle lighting</option><option value="2">At Motzei Shabbos / YT</option></select></label>' +
        '<div id="fx"><label>Time<input type="time" id="stm" value="07:00" oninput="spv()"></label>' +
          '<div class="seg yseg" id="ykinds" role="group" aria-label="Days" hidden><button type="button" id="yk0" aria-pressed="true" onclick="ykind(0)">Weekdays</button><button type="button" id="yk1" aria-pressed="false" onclick="ykind(1)">Yom Tov</button></div>' +
          '<div id="yt" hidden><div class="ychips" id="yparts" role="group" aria-label="Which day"></div><div class="ychips" id="yhols" role="group" aria-label="Which Yom Tov"></div><div id="yprev" class="sprev" aria-live="polite"></div></div>' +
          '<div id="wk"><div class="days" id="days" role="group" aria-label="Days"></div>' +
          '<label id="yold" hidden>This schedule is from before the Yom Tov schedules<select id="yos" onchange="yform()"></select></label><p class="hint" id="wprev" hidden></p>' +
          '<label class="check" id="sskl"><input type="checkbox" id="ssk"><span id="sskt">Skip on Yom Tov</span></label>' +
          '<p class="hint isub" id="sskh">From candle lighting until Motzei on Yom Tov. It still runs on an ordinary Shabbos. To stop that, leave out Sat (and Fri for evening times) and use schedules at candle lighting and Motzei.</p></div></div>' +
        '<div id="zm" hidden><label>Timing<span class="pair"><select id="sof" onchange="sform()"><option value="0">At the time</option><option value="-1">Minutes before</option><option value="1">Minutes after</option></select>' +
          '<input type="number" id="smn" min="1" max="180" value="10" aria-label="Minutes" oninput="spv()"></span></label>' +
          '<label>Applies to<select id="sfl" onchange="spv()"></select></label><div id="sprev" class="sprev" aria-live="polite"></div></div>' +
        '<label>Action<span class="pair"><select id="sac" onchange="sform()"><option value="on">Turn on</option><option value="off">Turn off</option><option value="sp">Set temperature</option></select>' +
          '<input type="number" id="sact" min="5" max="45" step="0.5" value="37" aria-label="Set-point in degrees" hidden><span id="sacu" class="th-u" hidden>&deg;C</span></span></label>' +
        '<div id="smf" hidden><label class="check"><input type="checkbox" id="ssm">Shabbos mode</label><p class="hint" id="smh">The heating changes only every 10 minutes on the clock: it comes on, one reading is taken, and it goes off if the pool is at set-point + band. A reading never turns it on, so nobody in the pool can make it come on.</p></div>' +
        '<div id="ifm" class="ifm" hidden><h5>Input, from this schedule until the next</h5>' +
          '<label>A press<select id="iac" onchange="ishow()"><option value="0">Does nothing</option><option value="1">Switches the output</option></select></label>' +
          '<div id="ifirst"><label>First press<span class="pair"><select id="ia1"><option value="on">Turn on</option><option value="off">Turn off</option></select>' +
            '<select id="im1" onchange="ishow()"><option value="0">Until the next schedule</option><option value="1">For minutes</option><option value="2">Until room empty</option></select>' +
            '<input type="number" id="in1" min="1" max="720" value="20" aria-label="Minutes"></span></label>' +
          '<div id="isec"><label>Second press, before the first has ended<span class="pair"><select id="is2" onchange="ishow()"><option value="0">Does nothing</option><option value="on">Turn on</option><option value="off">Turn off</option></select>' +
            '<span id="im2l"><select id="im2" onchange="ishow()"><option value="0">Until the next schedule</option><option value="1">For minutes</option><option value="2">Until room empty</option></select></span>' +
            '<input type="number" id="in2" min="1" max="720" value="20" aria-label="Minutes"></span></label>' +
            '<p class="hint">When it ends it switches back to how it was before the first press. After that the next press is a first press again.</p></div></div>' +
        '<p class="hint" id="ioc" hidden></p></div>' +
        '<div class="row"><button class="primary" onclick="ssave()">Save schedule</button><button onclick="sclose()">Cancel</button>' +
          '<span class="row-end" id="sedact" hidden><button onclick="scopy()">Copy to…</button><button class="danger" onclick="sdelEd()">Delete</button></span></div>' +
      '</div>' +
      '<p class="note" id="smsg" aria-live="polite"></p></div>' +
    '<div class="tabp" id="t-oc" role="tabpanel" hidden><p class="oc-big" id="oc-now" aria-live="polite"></p><p id="oc-room"></p>' +
      '<div class="form"><label>Room empty for this many minutes, then the lights go off<input type="number" id="oc1" min="1" max="240"></label>' +
      '<label>If the sensor doesn\'t answer, lights go off after this many minutes<input type="number" id="oc2" min="5" max="720"></label>' +
      '<div class="row"><button class="primary" onclick="ocSave()">Save</button></div><p class="note" id="ocmsg" aria-live="polite"></p></div>' +
      '<p class="hint">The sensor has power all the time, also when no light is using it. Before candle lighting its power is cut, until Motzei. It never turns a light on.</p></div>' +
    '<div class="tabp" id="t-up" role="tabpanel" hidden><ul id="up" class="evs"></ul></div>' +
    '<div class="tabp" id="t-hist" role="tabpanel" hidden><div class="ph"><p class="hint">Last switching on this output.</p><button class="ph-btn" onclick="hclear()">Clear</button></div><ul id="hist" class="evs"></ul></div>' +
    '<div class="tabp" id="t-tmp" role="tabpanel" hidden>' +
      '<div id="thst" class="thst" aria-live="polite"></div>' +
      '<div class="thch-wrap"><div class="thch-head"><div class="seg" id="thrg" role="group" aria-label="Period">' +
          '<button data-r="d" aria-pressed="true" onclick="thRange(\'d\')">24 h</button><button data-r="w" aria-pressed="false" onclick="thRange(\'w\')">7 days</button>' +
          '<button data-r="m" id="thrg-m" aria-pressed="false" onclick="thRange(\'m\')" hidden>30 days</button><button data-r="a" id="thrg-a" aria-pressed="false" onclick="thRange(\'a\')" hidden>All kept</button></div>' +
          '<span class="thch-key"><i class="k-t"></i>Pool <i class="k-sp"></i>Set-point <i class="k-h"></i>Heating</span></div>' +
        '<div id="thch" class="thch"></div><p class="hint" id="thhint"></p></div>' +
      '<div id="thbody"><p class="hint">Set-points are made in <b>Schedules</b>: Action &rarr; Set temperature, at a fixed time or at candle lighting / Motzei Shabbos / YT, like any schedule.</p>' +
        '<div class="row"><button class="th-set" onclick="osettings()">&#9881; Probe, limits and Google Sheet settings</button></div>' +
      '</div></div>' +
    '</div>' +
  '</section>' +
  '<section id="setv" class="setv" hidden aria-label="Settings">' +
  '<div class="topbar"><a class="tb-btn tb-back" href="#">&larr; Back</a><span class="tb-title">Settings</span></div>' +
  '<details class="manage fold" id="zset"><summary>Zmanim settings <span class="sum-note" id="zsum"></span></summary>' +
    '<p class="hint">For all devices on this site. What each device does at candle lighting and Motzei Shabbos / YT is set in its own Schedules.</p>' +
    '<label>Location<select id="zl" onchange="zchanged()"></select></label><p class="note" id="zlmsg"></p>' +
    '<label>Candle lighting, minutes before sunset<input type="number" id="zc" min="0" max="60" oninput="zchanged()"></label>' +
    '<label>Motzei Shabbos / YT<select id="zhm" onchange="zchanged()"><option value="0">Geonim (8.5&deg;)</option><option value="2">Rabbeinu Tam (72)</option></select></label>' +
    '<p class="warn" id="zwarn" hidden></p>' +
    '<div class="row"><button class="primary" onclick="zsave()">Save for all devices</button></div><p class="note" id="zmsg" aria-live="polite"></p>' +
    '<details class="sub" id="zadd"><summary>Add or remove a location</summary>' +
      '<h4>Add a location</h4>' +
      '<p class="hint">In Google Maps, right-click the spot (on a phone, press and hold). The numbers that appear are the coordinates; click them to copy.</p>' +
      '<label>Name<input id="zn" maxlength="40" placeholder="Site office"></label>' +
      '<label>Coordinates<input id="zco" placeholder="51.5484, 0.1716" inputmode="decimal"></label>' +
      '<div class="row"><button class="primary" id="zgo" onclick="zprep()">Next</button></div><p class="note" id="zamsg" aria-live="polite"></p>' +
      '<div id="zsteps" hidden><ol class="steps">' +
        '<li>Copy the updated list of locations.<textarea id="zjson" rows="4" readonly aria-label="Updated locations.json"></textarea><div class="row"><button onclick="zcopy()">Copy</button></div></li>' +
        '<li><a id="zgh" target="_blank" rel="noopener">Open locations.json on GitHub</a>, select everything in it, paste, and press <b>Commit changes</b>.</li>' +
        '<li id="zstep3">Come back here. GitHub makes the times file in about a minute; this page checks, then selects the new location. Press <b>Save for all devices</b>.</li>' +
      '</ol></div><p class="note" id="zpoll" aria-live="polite"></p>' +
      '<div class="zrem"><h4>Remove a location</h4>' +
        '<label>Location<select id="zdl"></select></label>' +
        '<div class="row"><button onclick="zdel()">Remove location</button></div><p class="note" id="zdmsg" aria-live="polite"></p></div>' +
      '<div class="tok"><h4>Change locations automatically</h4>' +
        '<div id="ztok-new"><p class="hint">With a GitHub token this page changes locations.json on GitHub itself; without one you paste the new list on GitHub by hand. The token is kept only in this browser.</p>' +
          '<label>GitHub token<input type="password" id="ztok" autocomplete="off" spellcheck="false" placeholder="github_pat_..."></label>' +
          '<div class="row"><button onclick="tokSave()">Save token</button></div></div>' +
        '<div id="ztok-set" hidden><p class="hint">This browser has a GitHub token, so location changes are committed automatically.</p><div class="row"><button onclick="tokForget()">Forget token</button></div></div>' +
        '<p class="note" id="ztmsg" aria-live="polite"></p></div>' +
    '</details>' +
  '</details>' +
  '<details class="manage fold" id="zdayf" ontoggle="if(this.open)zday()"><summary>Zmanim for a day</summary>' +
    '<p class="hint">All the zmanim for one date, and whether it\'s Shabbos or a Yom Tov, with the settings above.</p>' +
    '<div class="wk-bar"><button onclick="zdayShift(-1)">&minus; day</button><input type="date" id="zdd" onchange="zday()" aria-label="Date"><button onclick="zdayShift(1)">+ day</button><button onclick="$(\'zdd\').value=\'\';zday()">Today</button></div>' +
    '<div id="zdo" aria-live="polite"></div>' +
  '</details>' +
  '<details class="manage fold" id="zweek" ontoggle="if(this.open)wk(0)"><summary>Check a week</summary>' +
    '<p class="hint">The zmanim for any week with the settings above, saved or not, and what each device will do.</p>' +
    '<div class="wk-bar"><button onclick="wk(-7)">&minus; week</button><input type="date" id="zwd" onchange="wk(0)" aria-label="Date in the week"><button onclick="wk(7)">+ week</button><button onclick="wkToday()">This week</button></div>' +
    '<div id="zwk" aria-live="polite"></div>' +
  '</details>' +
  '<details class="manage" id="manage" ontoggle="if(this.open){DE=null;dlist();kAll();GE=null;glist();}"><summary>Manage devices</summary>' +
    '<p class="hint">The devices shown on this page. Names are saved on each device; a device with several outputs (Pro 4PM) also lists its outputs to name. For each one, choose what it is and which room it is in. An occupancy sensor works for the outputs in its room.</p>' +
    '<ul id="dvl" class="dvl"></ul>' +
    '<div id="rvb" class="rvb" hidden><h4>Names of the rooms</h4><p class="hint">Change a name here, and it changes for everything in that room.</p><ul id="rvl" class="dvl"></ul></div>' +
    '<div class="row"><button onclick="dadd()">Add device</button><button id="dfbtn" onclick="dfind()">Find devices</button><button class="primary" onclick="dsave()">Save devices</button></div>' +
    '<div id="dfind" class="dfind" aria-live="polite"></div>' +
    '<p class="note" id="dmsg" aria-live="polite"></p>' +
    '<div id="oset" class="oset" hidden><div class="oset-head"><h4 id="oset-t"></h4><button onclick="oclose()">Close</button></div>' +
      '<div class="oset-sec"><h5>Push button / wall switch</h5>' +
    '<div id="ipanel">' +
      '<p class="hint" id="iold" hidden>Update this device\'s script to v8.5 to use its input (push button or wall switch) from this page.</p>' +
      '<div id="iset"><label class="check"><input type="checkbox" id="ien" onchange="isave()">Use the push button / wall switch on this output</label>' +
        '<p class="hint isub">Off: pressing it does nothing. On: each schedule decides what a press does, from that schedule until the next one. You set this when you add or edit a schedule.</p>' +
        '<label class="check"><input type="checkbox" id="ish" onchange="isave()">Ignore it on Shabbos and Yom Tov</label>' +
        '<p class="hint isub">From candle lighting until Motzei Shabbos / YT, pressing it does nothing.</p>' +
        '<p class="inow" id="inow" hidden></p>' +
        '<p class="hint">If you made an action for this input in the Shelly app, delete it, or both will react to a press.</p>' +
        '<p class="note" id="imsg" aria-live="polite"></p></div></div>' +
      '</div>' +
      '<div class="oset-sec" id="os-th" hidden><h5>Temperature control</h5>' +
        '<div id="thset">' +
          '<label>Pool probe<select id="thp"></select></label>' +
          '<label>Band &plusmn; &deg;C (heats below set-point minus this, stops at set-point plus this)<input type="number" id="thh" min="0.1" max="5" step="0.1"></label>' +
          '<label>Lowest set-point allowed, &deg;C<input type="number" id="thlo" min="0" max="60" step="0.5"></label>' +
          '<label>Highest set-point allowed, &deg;C<input type="number" id="thhi" min="0" max="60" step="0.5"></label>' +
          '<label>Heating too long after, hours (0 = no limit)<input type="number" id="thmh" min="0" max="48" step="1"></label>' +
          '<label>Mode<select id="thm"><option value="1">Automatic</option><option value="0">Off</option></select></label>' +
          '<div class="row"><button class="primary" onclick="thSaveCfg()">Save</button></div>' +
          '<p class="hint">The relay only calls for heat. Keep an independent hard-wired high-limit thermostat on the heat exchanger.</p>' +
          '<p class="note" id="thmsg" aria-live="polite"></p></div>' +
      '</div>' +
      '<div class="oset-sec" id="os-gs" hidden><h5>Long-term history (Google Sheet)</h5>' +
        '<div id="thgh">' +
          '<p class="hint" id="thghst" aria-live="polite"></p>' +
          '<div id="thgform"><p class="hint">For this whole Shelly (every pool on it). It sends a reading every 5 minutes to a Google Sheet of yours: a tab per pool, a row per reading. Rows older than you keep are deleted every day. Here you see 30 days and more.</p>' +
          '<label>Web app URL<input id="thgu" placeholder="https://script.google.com/macros/s/.../exec" autocomplete="off" spellcheck="false"></label>' +
          '<label>Token<input type="password" id="thgt" autocomplete="off" spellcheck="false"></label>' +
          '<label>Keep<select id="thgk"><option value="31">1 month</option><option value="62">2 months</option><option value="92">3 months</option><option value="183">6 months</option><option value="366">1 year</option><option value="731">2 years</option></select></label>' +
          '<div class="row"><button class="primary" onclick="thGsSave()">Save</button><button id="thgoff" onclick="thGsOff()">Stop sending</button></div>' +
          '<details class="howto"><summary>Setting up the Google Sheet</summary><ol>' +
            '<li>In Google Sheets make a new sheet, e.g. <b>Mikvah temperatures</b>. If you are signed in to several Google accounts, do this in a private window with only the one account.</li>' +
            '<li><b>Extensions, Apps Script</b>. Replace everything in Code.gs with <a href="https://github.com/cgr210/zmanim-ui/blob/main/tools/zmanim_temperature_log.gs" target="_blank" rel="noopener">zmanim_temperature_log.gs</a>. Change <b>TOKEN</b> to a long random word of letters and digits. Save.</li>' +
            '<li><b>Deploy, New deployment</b>, gear, <b>Web app</b>. Execute as: <b>Me</b>. Who has access: <b>Anyone</b>. Deploy and allow access (Advanced, Go to ... (unsafe): it is your own script).</li>' +
            '<li>Copy the <b>Web app URL</b> and paste it above with the token. Save.</li></ol></details></div>' +
          '<p class="note" id="thgmsg" aria-live="polite"></p></div>' +
      '</div>' +
    '</div>' +

    '<div class="grps"><h4>Main devices</h4>' +
      '<p class="hint">For a bigger site: several main devices, each showing its own list of devices. Switch between them at the top of the page. Zmanim settings are saved on all of them.</p>' +
      '<ul id="gvl" class="dvl"></ul>' +
      '<div class="row"><button onclick="gadd()">Add main device</button><button class="primary" id="gsave" onclick="gsave()">Save main devices</button></div>' +
      '<p class="note" id="gmsg" aria-live="polite"></p></div>' +
    '</details>' +
  '</section>' +
'</main>';
// two pages in one: the devices (start) and #settings (zmanim settings, checks, manage devices)
function view() {
  var set = location.hash === "#settings";
  document.body.classList.toggle("v-set", set);
  $("setv").hidden = !set;
  if (set && SEL) pick(DEVS.indexOf(SEL));       // close an open device first
  window.scrollTo(0, 0);
}
window.addEventListener("hashchange", view);
(function () {
  var h = ""; for (var i = 0; i < 7; i++) h += '<label id="dl' + i + '"><input type="checkbox" id="d' + i + '" onchange="dsty()">' + DN[i] + "</label>";
  $("days").innerHTML = h;
  sform();
})();

document.title = "Zmanim Controller";
view();
cards();
setTZ((function () { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (e) { return null; } })());   // until the device says
rpcLocal("Sys.GetConfig").then(function (c) { if (c && c.location && c.location.tz) { setTZ(c.location.tz); DEVS.forEach(function (d) { if (d.sum) render(d); }); } }).catch(function () {});
// Adding locations is only offered on the demo page; on the devices the Location list just shows what's on GitHub.
if (!window.SIM && $("zadd")) $("zadd").parentNode.removeChild($("zadd"));
if (!window.SIM && $("zdayf")) $("zdayf").parentNode.removeChild($("zdayf"));     // Zmanim for a day: demo page only
zlocs(); loadLocs(); tokShow();
BUSY0 = true;                                     // first load: no refresh rounds until it's done
rpcLocal("Shelly.GetDeviceInfo").then(function (i) { DEVS[0].dname = i.name || ""; DEVS[0].name = i.name || i.id || DEVS[0].name; cards(); }).catch(function () {})
  .then(function () {                             // this device, and at the same time its lists: groups on this site (none on most sites) and devices
    var g = myIp().then(function (ip) { MYIP = ip; }).then(function () { return listRead("", "zmanim_groups"); }).then(function (l) { return Array.isArray(l) ? l : []; }, function () { return []; });
    var ps = listRead("", "zmanim_peers").catch(function () { return window.PEERS || []; }), me = refreshDev(DEVS[0], true);
    return Promise.all([ps, me.then(function () { return g; }).then(function (l) { GROUPS = l; return gshow(); })]);
  })
  .then(function (r) { var p = loadPeers(r[0]); if (!$("manage").open) { DE = null; dlist(); } return p; })
  .then(function (late) { LATE = late; if (!$("manage").open) { DE = null; dlist(); } })
  .then(ocSync).then(function () { BUSY0 = false; kAsk(); if (LATE.length) return latePeers(LATE).then(function () { if (!$("manage").open) { DE = null; dlist(); } return ocSync(); }); }).catch(function () { BUSY0 = false; });
// keep status current: one device at a time, every 15 s
// a device that didn't answer is tried again after 2 minutes, not every 15 s, so it doesn't hold up the others
var BUSY = false;
setInterval(function () {
  if (BUSY || BUSY0) return;                              // the last round (over a slow link) hasn't finished yet
  BUSY = true;
  DEVS.reduce(function (p, d) {
    return p.then(function () {
      if (d.dead || (d.err && d.retryAt > Date.now())) return null;
      return refreshDev(d).then(function () { d.retryAt = d.err ? Date.now() + 120000 : 0; });
    });
  }, Promise.resolve()).then(function () { BUSY = false; }, function () { BUSY = false; });
}, 15000);
