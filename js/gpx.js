/* ---------- GPX -> course ----------
   Everything here runs in the browser; the file never leaves the device.
   A course is one race with one or more routes (say a marathon and a half
   that share the streets):
     {v:2, name, date, routes:[{id, name, dist, measured, pts:[[lon,lat],...], ele:[m,...]|null}]}
   ele is the height in metres at evenly spaced points from the start to the
   official distance, kept apart from pts so simplifying the line never flattens a hill.
   Small enough to store locally and, later, to carry inside a share link. */

const STANDARD_DISTANCES = [
  {m:5000, label:"5 km"}, {m:10000, label:"10 km"},
  {m:21097.5, label:"Half marathon"}, {m:42195, label:"Marathon"},
];
const MAX_POINTS = 500, MAX_ROUTES = 4;
const ELE_MIN_SAMPLES = 40, ELE_MAX_SAMPLES = 600, ELE_SPACING = 25;   /* metres between height samples */

function haversine(a, b){                     // [lon,lat] pairs -> metres
  const R = 6371008.8, rad = Math.PI/180;
  const dLat = (b[1]-a[1])*rad, dLon = (b[0]-a[0])*rad;
  const s = Math.sin(dLat/2)**2 + Math.cos(a[1]*rad)*Math.cos(b[1]*rad)*Math.sin(dLon/2)**2;
  return 2*R*Math.asin(Math.min(1, Math.sqrt(s)));
}
function cumulative(pts){
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i-1] + haversine(pts[i-1], pts[i]));
  return cum;
}

/* Douglas-Peucker on a local flat projection - keeps the corners, drops the straight runs */
function simplify(pts, tol){
  const lat0 = pts.reduce((s,p) => s + p[1], 0) / pts.length * Math.PI/180;
  const kx = 111320*Math.cos(lat0), ky = 110540;
  const xy = pts.map(p => [p[0]*kx, p[1]*ky]);
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length-1] = 1;
  const stack = [[0, pts.length-1]];
  while (stack.length){
    const [a, b] = stack.pop();
    const [ax, ay] = xy[a], [bx, by] = xy[b];
    const dx = bx-ax, dy = by-ay, n2 = dx*dx + dy*dy;
    let worst = -1, wi = -1;
    for (let i = a+1; i < b; i++){
      const t = n2 ? Math.max(0, Math.min(1, ((xy[i][0]-ax)*dx + (xy[i][1]-ay)*dy)/n2)) : 0;
      const ex = xy[i][0] - (ax + t*dx), ey = xy[i][1] - (ay + t*dy);
      const e = ex*ex + ey*ey;
      if (e > worst){ worst = e; wi = i; }
    }
    if (wi > 0 && worst > tol*tol){ keep[wi] = 1; stack.push([a, wi], [wi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}
function simplifyTo(pts, max){
  let tol = 3, out = simplify(pts, tol);
  while (out.length > max){ tol *= 1.4; out = simplify(pts, tol); }
  return out;
}

/* nearest standard race distance when the GPX is within 4% of one, else the measured length */
function guessDistance(measured){
  const hit = STANDARD_DISTANCES.find(s => Math.abs(measured - s.m) / s.m < 0.04);
  return hit ? hit.m : Math.round(measured / 10) * 10;
}

/* ---------- elevation ---------- */
/* a moving average over about 200 m - GPS heights jitter by a few metres, and
   heights read off a terrain model step at its grid (~90 m) and catch the odd building */
const smoothHalf = spacing => Math.max(1, Math.round(100 / spacing));
function smoothEle(e, half){
  return e.map((_, i) => {
    let s = 0, n = 0;
    for (let j = Math.max(0, i-half); j <= Math.min(e.length-1, i+half); j++){ s += e[j]; n++; }
    return Math.round(s/n*10)/10;
  });
}
/* heights at even spacing along the raw track, from its own <ele> tags. Null when the file has none. */
function sampleEle(raw, cum){
  const known = raw.filter(p => isFinite(p[2])).length;
  if (known < Math.max(2, raw.length * 0.5)) return null;
  /* fill the odd missing height from its neighbours */
  const ele = raw.map(p => p[2]);
  let last = ele.findIndex(isFinite);
  for (let i = 0; i < last; i++) ele[i] = ele[last];
  for (let i = last + 1; i < ele.length; i++){
    if (isFinite(ele[i])){
      for (let k = last + 1; k < i; k++) ele[k] = ele[last] + (ele[i]-ele[last]) * (cum[k]-cum[last]) / ((cum[i]-cum[last]) || 1);
      last = i;
    }
  }
  for (let i = last + 1; i < ele.length; i++) ele[i] = ele[last];
  const total = cum[cum.length-1];
  const n = Math.max(ELE_MIN_SAMPLES, Math.min(ELE_MAX_SAMPLES, Math.round(total / ELE_SPACING)));
  const out = [];
  let j = 0;
  for (let i = 0; i <= n; i++){
    const d = total * i / n;
    while (j < cum.length - 2 && cum[j+1] < d) j++;
    const seg = cum[j+1] - cum[j], f = seg > 0 ? (d - cum[j]) / seg : 0;
    out.push(ele[j] + (ele[j+1] - ele[j]) * Math.max(0, Math.min(1, f)));
  }
  return smoothEle(out, smoothHalf(total / n));
}
/* height at a distance along a route; ele spans 0..dist evenly */
function eleAt(route, d){
  const e = route.ele;
  if (!e) return null;
  const x = Math.max(0, Math.min(1, d / route.dist)) * (e.length - 1);
  const i = Math.min(e.length - 2, Math.floor(x));
  return e[i] + (e[i+1] - e[i]) * (x - i);
}
/* ---------- hill-adjusted pacing ----------
   Minetti et al. (2002): the energy cost of running a metre on gradient i (as a fraction),
   in J/kg/m. Measured between -45% and +45%. */
const minettiCost = i => 155.4*i**5 - 30.4*i**4 - 43.3*i**3 + 46.3*i**2 + 19.5*i + 3.6;
const DESCENT_FLOOR = 0.85;      /* no stretch is run more than ~15% quicker than flat - steep trail descents are braked */
/* How hard a stretch at gradient g (%) is, relative to the flat. Runners are assumed to hold
   a steady effort, so time on a stretch is proportional to this. */
const effortAt = g => Math.max(DESCENT_FLOOR, minettiCost(Math.max(-0.45, Math.min(0.45, g/100))) / minettiCost(0));
/* The share of a runner's race time used by each height sample: F[i] at distance i/n of the way.
   Every runner on a route shares it - their own goal time just scales it - so a runner
   reaches distance d at start + goal × F(d). Null without heights: then pacing is even. */
function effortTable(route){
  const e = route.ele;
  if (!e) return null;
  const F = new Float64Array(e.length), seg = route.dist / (e.length - 1);
  for (let i = 1; i < e.length; i++) F[i] = F[i-1] + effortAt((e[i] - e[i-1]) / seg * 100);
  const total = F[e.length - 1];
  for (let i = 1; i < e.length; i++) F[i] /= total;
  return F;
}
/* share of the race time spent by distance d, and back again */
function timeShare(route, d){
  const F = route.frac, f = Math.max(0, Math.min(1, d / route.dist));
  if (!F) return f;
  const x = f * (F.length - 1), i = Math.min(F.length - 2, Math.floor(x));
  return F[i] + (F[i+1] - F[i]) * (x - i);
}
function distAtShare(route, s){
  const F = route.frac;
  s = Math.max(0, Math.min(1, s));
  if (!F) return s * route.dist;
  let lo = 0, hi = F.length - 1;
  while (lo < hi - 1){ const mid = (lo + hi) >> 1; if (F[mid] <= s) lo = mid; else hi = mid; }
  const seg = F[hi] - F[lo];
  return (lo + (seg > 0 ? (s - F[lo]) / seg : 0)) / (F.length - 1) * route.dist;
}
/* how much slower (>1) or quicker (<1) than a runner's average pace they go at d */
function paceFactor(route, d){
  const F = route.frac;
  if (!F) return 1;
  const n = F.length - 1, i = Math.min(n - 1, Math.floor(Math.max(0, Math.min(1, d / route.dist)) * n));
  return (F[i+1] - F[i]) * n;
}

/* total climb and descent - a 2 m hysteresis so leftover jitter doesn't add up */
function eleStats(e){
  if (!e) return null;
  let up = 0, down = 0, anchor = e[0];
  for (const v of e){
    if (v - anchor >= 2){ up += v - anchor; anchor = v; }
    else if (anchor - v >= 2){ down += anchor - v; anchor = v; }
  }
  return { up: Math.round(up), down: Math.round(down), min: Math.min(...e), max: Math.max(...e) };
}

/* ---------- parsing ---------- */
function parseGpx(text, fileName){
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.getElementsByTagName("parsererror").length) throw new Error("That file isn’t valid GPX.");
  const grab = tag => [...doc.getElementsByTagName(tag)]
    .map(n => {
      const e = n.getElementsByTagName("ele")[0];
      const h = e ? parseFloat(e.textContent) : NaN;
      return [parseFloat(n.getAttribute("lon")), parseFloat(n.getAttribute("lat")), h > -500 && h < 9000 ? h : NaN];
    })
    .filter(p => isFinite(p[0]) && isFinite(p[1]) && Math.abs(p[1]) <= 90 && Math.abs(p[0]) <= 180);
  let raw = grab("trkpt");
  if (raw.length < 2) raw = grab("rtept");
  if (raw.length < 2) throw new Error("No track or route found in that file.");
  raw = raw.filter((p, i) => i === 0 || p[0] !== raw[i-1][0] || p[1] !== raw[i-1][1]);

  const nameNode = doc.querySelector("metadata > name") || doc.querySelector("trk > name") || doc.querySelector("rte > name");
  const name = ((nameNode && nameNode.textContent) || (fileName || "").replace(/\.gpx$/i, "") || "My race").trim().slice(0, 60);
  const cum = cumulative(raw), measured = cum[cum.length-1];
  if (measured < 500) throw new Error("That track is under 500 m. Is it the right file?");

  const pts = simplifyTo(raw, MAX_POINTS).map(p => [+p[0].toFixed(5), +p[1].toFixed(5)]);
  const dist = guessDistance(measured);
  return { fileName: name, route: { id: newRouteId(), name: distLabel(dist), dist, measured: Math.round(measured), pts, ele: sampleEle(raw, cum) } };
}
const newRouteId = () => "rt" + Date.now().toString(36) + Math.floor(Math.random()*1e4).toString(36);

/* ---------- stored input is untrusted - rebuild it field by field ---------- */
function normaliseRoute(r, i){
  if (!r || !Array.isArray(r.pts) || r.pts.length < 2 || r.pts.length > 5000) return null;
  const pts = r.pts.map(p => [Number(p[0]), Number(p[1])])
    .filter(p => isFinite(p[0]) && isFinite(p[1]) && Math.abs(p[1]) <= 90 && Math.abs(p[0]) <= 180);
  const dist = Number(r.dist);
  if (pts.length < 2 || !isFinite(dist) || dist < 500 || dist > 400000) return null;
  const ele = Array.isArray(r.ele) && r.ele.length >= 2 && r.ele.length <= 2000
    && r.ele.every(v => typeof v === "number" && v > -500 && v < 9000) ? r.ele.slice() : null;
  const measured = Number(r.measured);
  return {
    id: /^[\w-]{1,24}$/.test(r.id) ? r.id : "rt" + i,
    name: String(r.name || distLabel(dist)).slice(0, 40),
    dist, measured: isFinite(measured) && measured > 0 ? Math.round(measured) : null, pts, ele,
  };
}
function normaliseCourse(c){
  if (!c) return null;
  /* v1 was a single route - it becomes the first route of a v2 course */
  if (c.v === 1) c = { v:2, name:c.name, date:c.date, routes:[{ id:"rt0", name:distLabel(Number(c.dist)), dist:c.dist, pts:c.pts }] };
  if (c.v !== 2 || !Array.isArray(c.routes)) return null;
  const routes = c.routes.slice(0, MAX_ROUTES).map(normaliseRoute).filter(Boolean);
  if (!routes.length) return null;
  routes.forEach((r, i) => { if (routes.findIndex(x => x.id === r.id) !== i) r.id += "_" + i; });
  return {
    v:2, routes,
    name: String(c.name || "My race").slice(0, 60),
    date: /^\d{4}-\d{2}-\d{2}$/.test(c.date) ? c.date : "",
  };
}

/* distance along the route for each point, stretched so the end lands on the official distance */
function courseCum(route){
  const cum = cumulative(route.pts), k = route.dist / cum[cum.length-1];
  return cum.map(v => v*k);
}
function distLabel(m){
  const s = STANDARD_DISTANCES.find(x => x.m === m);
  return s ? s.label : (m/1000).toFixed(m % 1000 ? 1 : 0) + " km";
}
