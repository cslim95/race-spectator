const MIN_PER_TURN = 30;
const PALETTE = ["#0d7f8f","#7b3fa0","#c8781a","#c0246b","#2f7d32","#1f5fbf","#8a5a2b","#b4243c"];
const PACE_MIN = 150, PACE_MAX = 900;            /* sane goal paces, seconds per km: 2:30 to 15:00 */
const CROSS_M = 30;                              /* two routes within this many metres share a spot */

const $ = s => document.querySelector(s);
const clamp = (v,a,b) => v<a?a:v>b?b:v;
const pad2 = n => String(n).padStart(2,"0");

/* ---------- time helpers (minutes since midnight, float) ---------- */
function hhmm(min){
  min = ((min % 1440) + 1440) % 1440;
  const h = Math.floor(min/60), m = Math.floor(min%60);
  return pad2(h) + ":" + pad2(m);
}
function dur(sec){
  const h = Math.floor(sec/3600), m = Math.floor(sec%3600/60), s = Math.floor(sec%60);
  return h + ":" + pad2(m) + ":" + pad2(s);
}
function paceStr(secPerKm){
  const m = Math.floor(secPerKm/60), s = Math.round(secPerKm%60);
  return (s===60 ? m+1+":00" : m + ":" + pad2(s));
}
function parseClock(v){                      // "6:30" | "06:30" -> minutes
  const m = /^(\d{1,2}):(\d{2})$/.exec((v||"").trim());
  return m ? (+m[1])*60 + (+m[2]) : null;
}
function parseDur(v){                        // "3:45" | "3:45:30" -> seconds
  const p = (v||"").trim().split(":").map(Number);
  if (p.some(isNaN) || !p.length) return null;
  if (p.length === 2) return p[0]*3600 + p[1]*60;
  if (p.length === 3) return p[0]*3600 + p[1]*60 + p[2];
  return null;
}
function parsePace(v){                       // "5:20" -> sec per km
  const m = /^(\d{1,2}):(\d{2})$/.exec((v||"").trim());
  return m ? (+m[1])*60 + (+m[2]) : null;
}
/* the race clock is the phone's own clock - spectators are standing in the race's time zone */
function nowParts(){
  const n = new Date();
  return { min: n.getHours()*60 + n.getMinutes() + n.getSeconds()/60,
           ymd: n.getFullYear() + "-" + pad2(n.getMonth()+1) + "-" + pad2(n.getDate()) };
}
const nowMin = () => nowParts().min;
/* time-of-day alone is not enough: on any other day "now" is a clock reading
   that has nothing to do with the race */
const isRaceDay = () => !!(course && course.date && nowParts().ymd === course.date);
function dateLabel(ymd){
  if (!ymd) return "";
  return new Date(ymd + "T12:00:00").toLocaleDateString(undefined, {weekday:"short", day:"numeric", month:"short", year:"numeric"});
}

/* ---------- course geometry ----------
   ROUTES are the course's routes with their running distances worked out.
   Every distance in the app is metres along one route, so it always travels with that route's id. */
let course = null, ROUTES = [], focusId = null;
const NO_ROUTE = {id:"", name:"", dist:42195, pts:[], cum:[], ele:null, i:0};
const crossCache = new Map();
function setCourse(c){
  course = c;
  ROUTES = c ? c.routes.map((r, i) => Object.assign({}, r, {i, cum: courseCum(r), frac: effortTable(r)})) : [];
  if (!ROUTES.some(r => r.id === focusId)) focusId = ROUTES.length ? ROUTES[0].id : null;
  crossCache.clear();
}
const routeById = id => ROUTES.find(r => r.id === id) || ROUTES[0] || NO_ROUTE;
const routeOf = r => routeById(r.route);
const focusRoute = () => routeById(focusId);
const multi = () => ROUTES.length > 1;
const routeColour = rt => cssVar("--route" + ((rt.i || 0) % MAX_ROUTES + 1));

/* [lon, lat] at a distance along a route */
function posAt(rt, d){
  const P = rt.pts, C = rt.cum;
  d = clamp(d, 0, rt.dist);
  let lo = 0, hi = C.length - 1;
  while (lo < hi - 1){ const mid = (lo+hi) >> 1; if (C[mid] <= d) lo = mid; else hi = mid; }
  const seg = C[hi] - C[lo], t = seg > 0 ? (d - C[lo]) / seg : 0;
  return [P[lo][0] + (P[hi][0]-P[lo][0])*t, P[lo][1] + (P[hi][1]-P[lo][1])*t];
}
/* nearest point on a route to a projected point -> distance along, and the miss (same units as proj) */
function nearestOn(rt, P, px, py){
  let best = Infinity, bd = 0;
  for (let i = 0; i < P.length - 1; i++){
    const ax = P[i].x, ay = P[i].y, bx = P[i+1].x, by = P[i+1].y;
    const dx = bx-ax, dy = by-ay, n2 = dx*dx + dy*dy;
    const t = n2 ? clamp(((px-ax)*dx + (py-ay)*dy)/n2, 0, 1) : 0;
    const qx = ax + t*dx, qy = ay + t*dy;
    const dd = (px-qx)*(px-qx) + (py-qy)*(py-qy);
    if (dd < best){ best = dd; bd = rt.cum[i] + (rt.cum[i+1]-rt.cum[i])*t; }
  }
  return { d: bd, err: Math.sqrt(best) };
}
/* in screen pixels, for taps */
const nearestOnScreen = (rt, px, py) => nearestOn(rt, rt.pts.map(p => map.project(p)), px, py);
/* in metres, on a flat projection around the point */
function nearestMetres(rt, ll){
  const kx = 111320*Math.cos(ll[1]*Math.PI/180), ky = 110540;
  return nearestOn(rt, rt.pts.map(p => ({x:(p[0]-ll[0])*kx, y:(p[1]-ll[1])*ky})), 0, 0);
}
/* every route that runs through a point, and how far along it that point is */
function crossings(ll){
  const key = ll[0].toFixed(6) + "," + ll[1].toFixed(6);
  if (!crossCache.has(key)) crossCache.set(key, ROUTES.map(rt => {
    const h = nearestMetres(rt, ll);
    return h.err <= CROSS_M ? {rt, d: h.d} : null;
  }).filter(Boolean));
  return crossCache.get(key);
}
/* a point given as {route, d}, seen from every route that passes it - its own route first */
function hitsAt(rt, d){
  return [{rt, d}].concat(crossings(posAt(rt, d)).filter(h => h.rt.id !== rt.id));
}
/* "12.3 km", or "10K 7.3 km, 5K 2.3 km" where routes share the spot */
function whereLabel(rt, d){
  const hits = hitsAt(rt, d);
  if (!multi()) return (d/1000).toFixed(1) + " km";
  return hits.map(h => h.rt.name + " " + (h.d/1000).toFixed(1) + " km").join(", ");
}

/* ---------- runner model ---------- */
const effStart = r => r.aStart != null ? r.aStart : r.start;
const effGoal  = r => r.aGoal  != null ? r.aGoal  : r.goal;
const kmOf     = r => routeOf(r).dist / 1000;
/* Pacing allows for hills (see effortTable): slower up climbs, quicker down descents,
   with the finish time unchanged. A route without heights is paced evenly. */
function distAt(r, tMin){
  return distAtShare(routeOf(r), (tMin - effStart(r)) * 60 / effGoal(r));
}
function statusOf(r, tMin){
  if (tMin < effStart(r)) return "wait";
  if (distAt(r, tMin) >= routeOf(r).dist - 0.5) return "done";
  return "run";
}
const finishMin = r => effStart(r) + effGoal(r)/60;
/* clock time at which runner r reaches distance d along their own route */
const timeAtDist = (r, d) => effStart(r) + effGoal(r) * timeShare(routeOf(r), d) / 60;
/* seconds per km at distance d - the runner's average, adjusted for the gradient there */
const paceAt = (r, d) => effGoal(r) / kmOf(r) * paceFactor(routeOf(r), d);
const goalOk = (g, rt) => g >= rt.dist/1000*PACE_MIN && g <= rt.dist/1000*PACE_MAX;
function initials(name){
  const p = name.trim().split(/\s+/).filter(Boolean);
  if (!p.length) return "?";
  return (p.length === 1 ? p[0].slice(0,2) : p[0][0] + p[p.length-1][0]).toUpperCase();
}

/* ---------- state ---------- */
const KEY = "rs.runners.v1", CKEY = "rs.course.v1";
let runners = [], t = 6*60 + 30, live = false, selected = null, pin = null;   /* pin: {route, d} */

function load(){
  try{
    const raw = localStorage.getItem(KEY);
    if (raw){
      const d = JSON.parse(raw);
      if (Array.isArray(d.runners)) return d.runners.map(normalise).filter(Boolean);
    }
  }catch(e){}
  return null;
}
function save(){
  try{ localStorage.setItem(KEY, JSON.stringify({runners})); }catch(e){}
}
function loadCourse(){
  try{ return normaliseCourse(JSON.parse(localStorage.getItem(CKEY) || "null")); }catch(e){ return null; }
}
function saveCourse(){
  try{ localStorage.setItem(CKEY, JSON.stringify(course)); }catch(e){}
}
/* a runner from storage or a pasted code is untrusted input - rebuild it field by field */
function normalise(a, i){
  const name = String(a && a.name || "Runner").slice(0, 40);
  const goal = Number(a && a.goal), start = Number(a && a.start);
  if (!isFinite(goal) || goal < 60 || goal > 48*3600 || !isFinite(start) || start < 0 || start >= 1440) return null;
  /* Number(null) is 0 and isFinite(0) is true, so "no actual time recorded" must be
     tested for explicitly - coercing it would read as a midnight start and an
     infinite pace, and every runner would render as already finished. */
  const opt = (v, lo, hi) => {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(v);
    return (isFinite(n) && n >= lo && n <= hi) ? n : null;
  };
  return {
    id: String(a.id || ("s"+i)), name, ini: initials(name),
    colour: /^#[0-9a-f]{6}$/i.test(a.colour) ? a.colour : PALETTE[i % PALETTE.length],
    route: /^[\w-]{1,24}$/.test(a.route) ? a.route : "",
    start, goal,
    aStart: opt(a.aStart, 1, 1439),          /* a real crossing time, never midnight */
    aGoal:  opt(a.aGoal, 60, 48*3600)
  };
}
/* runners on a route that no longer exists move to the first route; spots on one go */
function fixRefs(){
  if (!ROUTES.length) return;
  const ids = new Set(ROUTES.map(r => r.id));
  runners.forEach(r => { if (!ids.has(r.route)) r.route = ROUTES[0].id; });
  plan.forEach(s => { if (!s.route) s.route = ROUTES[0].id; });    /* spots saved before routes existed */
  plan = plan.filter(s => ids.has(s.route));
  if (selectedSpot && !plan.some(s => s.id === selectedSpot)) selectedSpot = null;
  save(); savePlan();
}

/* ---------- map styles & view preferences ---------- */
const DARK = matchMedia("(prefers-color-scheme: dark)");
const cssVar = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const OFM = "https://tiles.openfreemap.org/styles/";
const OSM = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
const rasterStyle = (tiles, attribution, maxzoom) => ({ version:8,
  sources:{ base:{ type:"raster", tiles, tileSize:256, attribution, maxzoom } },
  layers:[{ id:"base", type:"raster", source:"base" }] });
const MAP_STYLES = [
  { id:"auto",  label:"Auto",  note:"Light or dark, following your phone" },
  { id:"streets", label:"Streets", note:"Colour, parks and buildings", url: OFM + "liberty" },
  { id:"light", label:"Light", note:"Quiet grey, so the course stands out", url: OFM + "positron" },
  { id:"dark",  label:"Dark",  note:"For night races", url: OFM + "dark", dark:true },
  { id:"topo",  label:"Topographic", note:"Contours, tracks and trails. Best out of town",
    raster: () => rasterStyle(["a","b","c"].map(s => "https://" + s + ".tile.opentopomap.org/{z}/{x}/{y}.png"),
      'Map data: ' + OSM + ', SRTM. Style: &copy; <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA)', 17) },
  { id:"satellite", label:"Satellite", note:"Aerial photos of fields, tracks and trees",
    raster: () => rasterStyle(["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"],
      'Imagery &copy; Esri, Maxar, Earthstar Geographics', 18) },
];
const UKEY = "rs.ui.v1";
const ui = { style:"auto", dial:true, profile:null, sheet:true };    /* profile null: open on wide screens; sheet: the phone list is open */
try{
  const u = JSON.parse(localStorage.getItem(UKEY) || "null");
  if (u){
    if (MAP_STYLES.some(s => s.id === u.style)) ui.style = u.style;
    if (typeof u.dial === "boolean") ui.dial = u.dial;
    if (typeof u.profile === "boolean") ui.profile = u.profile;
    if (typeof u.sheet === "boolean") ui.sheet = u.sheet;
  }
}catch(e){}
const saveUi = () => { try{ localStorage.setItem(UKEY, JSON.stringify(ui)); }catch(e){} };
const curStyle = () => MAP_STYLES.find(s => s.id === ui.style) || MAP_STYLES[0];
function styleUrl(){
  const s = curStyle();
  if (s.id === "auto") return OFM + (DARK.matches ? "dark" : "positron");
  return s.raster ? s.raster() : s.url;
}
const mapIsDark = () => curStyle().id === "auto" ? DARK.matches : !!curStyle().dark;
const profileOpen = () => ui.profile == null ? innerWidth >= 900 : ui.profile;

/* ---------- map ---------- */
const FIT_PAD = 36;
function courseBounds(){
  const p0 = ROUTES[0].pts[0], b = new maplibregl.LngLatBounds(p0, p0);
  ROUTES.forEach(rt => rt.pts.forEach(p => b.extend(p)));
  return b;
}

let restored = null;
try{ restored = JSON.parse(sessionStorage.getItem("rs.view") || "null"); }catch(e){}
setCourse(loadCourse());

const mapOpts = {
  container:"map", style:styleUrl(), attributionControl:{compact:true},
  dragRotate:false, pitchWithRotate:false, touchPitch:false,
};
const restoredView = !!(restored && restored.center && isFinite(restored.zoom));
if (restoredView){ mapOpts.center = restored.center; mapOpts.zoom = restored.zoom; }
else { mapOpts.center = [10, 25]; mapOpts.zoom = 1.3; }      /* the course is fitted once the panel has its height */
const map = new maplibregl.Map(mapOpts);
map.touchZoomRotate.disableRotation();
/* start the attribution folded to its (i) button - expanded it covers the bottom of a phone screen */
function foldAttribution(){
  const a = document.querySelector(".maplibregl-ctrl-attrib");
  if (a) a.classList.remove("maplibregl-compact-show");
}
map.once("idle", foldAttribution);

/* the routes sit under the map's labels so street names stay readable.
   isStyleLoaded() is still false while style.load fires, so track readiness ourselves. */
let styleReady = false;
function drawCourse(){
  if (!styleReady) return;
  const n = ROUTES.length;
  /* routes that share a street run side by side, like lines on a transit map; the focused one on top */
  const data = {type:"FeatureCollection", features: ROUTES.map(rt => ({type:"Feature",
    properties:{ c: routeColour(rt), o: n > 1 ? rt.i - (n-1)/2 : 0, k: rt.id === focusId ? 1 : 0 },
    geometry:{type:"LineString", coordinates: rt.pts}}))};
  const src = map.getSource("course");
  if (src){ src.setData(data); return; }
  /* above every road, water and building layer, below the labels that follow them -
     some styles slip a label in early, so "before the first label" is not enough */
  const layers = map.getStyle().layers;
  let lastShape = -1;
  layers.forEach((l, i) => { if (l.type !== "symbol") lastShape = i; });
  const before = layers[lastShape + 1] ? layers[lastShape + 1].id : undefined;
  const offset = ["interpolate",["linear"],["zoom"], 10,["*",["get","o"],3], 15,["*",["get","o"],6]];
  const layout = {"line-join":"round", "line-cap":"round", "line-sort-key":["get","k"]};
  map.addSource("course", {type:"geojson", data});
  map.addLayer({id:"course-halo", type:"line", source:"course", layout,
    paint:{"line-color": mapIsDark() ? "#121b21" : "#f4f7f9", "line-opacity":.85, "line-offset":offset,
           "line-width":["interpolate",["linear"],["zoom"],10,6,15,12]}}, before);
  map.addLayer({id:"course-line", type:"line", source:"course", layout,
    paint:{"line-color":["get","c"], "line-offset":offset, "line-width":["interpolate",["linear"],["zoom"],10,3,15,6]}}, before);
}
map.on("style.load", () => { styleReady = true; drawCourse(); });
function setMapStyle(id){
  if (id === ui.style) return;
  ui.style = id; saveUi();
  styleReady = false; map.setStyle(styleUrl(), {diff:false});    /* style.load re-adds the course */
  map.once("idle", foldAttribution);
  renderStyleMenu();
}
DARK.addEventListener("change", () => {
  if (ui.style === "auto"){ styleReady = false; map.setStyle(styleUrl(), {diff:false}); }
  else drawCourse();                                   /* route colours follow the theme */
  renderAll(); renderProfile();
});
map.on("move", () => { renderOverlay(); saveView(); });
map.on("resize", renderOverlay);

function fitCourse(animate){
  if (course) map.fitBounds(courseBounds(), {padding:FIT_PAD, duration: animate ? 600 : 0});
}
/* the route the km markers and the elevation profile follow */
function setFocus(id){
  if (!id || id === focusId || !ROUTES.some(r => r.id === id)) return;
  focusId = id;
  drawCourse(); renderRouteKey(); renderProfile(); renderOverlay();
}

/* ---------- overlay: km markers, pin and runners, drawn in screen pixels ---------- */
const svgOverlay = $("#overlay");
function inView(p, m){
  const w = svgOverlay.clientWidth, h = svgOverlay.clientHeight;
  return p.x > -m && p.y > -m && p.x < w+m && p.y < h+m;
}
function renderKm(){
  if (!course){ $("#gKm").innerHTML = ""; return; }
  const rt = focusRoute(), c = routeColour(rt);
  /* show every km once they are far enough apart on screen to read */
  const lat = rt.pts[0][1]*Math.PI/180;
  const kmPx = 1000 / (40075016.686*Math.cos(lat) / (512*Math.pow(2, map.getZoom())));
  const step = kmPx >= 30 ? 1000 : kmPx*5 >= 30 ? 5000 : 10000;
  const out = [];
  for (let d = step; d < rt.dist - 1; d += step){
    const p = map.project(posAt(rt, d));
    if (!inView(p, 20)) continue;
    const minor = d % 5000 !== 0;
    out.push('<g transform="translate('+p.x.toFixed(1)+','+p.y.toFixed(1)+')" opacity="'+(minor?0.75:1)+'">'
      + '<circle class="kmdot" style="stroke:'+c+'" r="'+(minor?6:8)+'"></circle>'
      + '<text class="kmtxt" style="fill:'+c+'" y="0.5" font-size="'+(minor?7:8.5)+'">'+(d/1000)+'</text></g>');
  }
  $("#gKm").innerHTML = out.join("");
}
function renderRunners(){
  if (!course){ $("#gRunners").innerHTML = ""; return; }
  const items = runners.map(r => {
    const d = distAt(r, t), p = map.project(posAt(routeOf(r), d));
    return { r, d, x: p.x, y: p.y, sx: p.x, sy: p.y, st: statusOf(r, t) };
  });
  /* nudge overlapping markers apart so bunched runners stay readable */
  for (let pass = 0; pass < 6; pass++){
    for (let i = 0; i < items.length; i++)
      for (let j = i+1; j < items.length; j++){
        const a = items[i], b = items[j];
        let dx = b.sx-a.sx, dy = b.sy-a.sy;
        let dist = Math.hypot(dx, dy);
        if (dist < 0.001){ dx = 0; dy = 1; dist = 1; }
        const need = 31;
        if (dist < need){
          const push = (need-dist)/2/dist;
          a.sx -= dx*push; a.sy -= dy*push;
          b.sx += dx*push; b.sy += dy*push;
        }
      }
  }
  $("#gRunners").innerHTML = items.map(o => {
    const cls = "rm " + o.st + (selected === o.r.id ? " sel" : "");
    return '<g class="'+cls+'" data-id="'+o.r.id+'" transform="translate('+o.sx.toFixed(1)+','+o.sy.toFixed(1)+')">'
      + '<line stroke="'+o.r.colour+'" stroke-width="1.4" opacity=".5" x1="0" y1="0" x2="'
        + (o.x-o.sx).toFixed(1)+'" y2="'+(o.y-o.sy).toFixed(1)+'"></line>'
      + '<circle class="halo" r="19"></circle>'
      + '<circle class="ring" r="13" fill="'+o.r.colour+'"></circle>'
      + '<text class="ini">'+o.r.ini+'</text></g>';
  }).join("");
}
function renderPin(){
  if (pin == null || !course){ $("#gPin").innerHTML = ""; return; }
  const p = map.project(posAt(routeById(pin.route), pin.d));
  $("#gPin").innerHTML = '<g transform="translate('+p.x.toFixed(1)+','+p.y.toFixed(1)+')">'
    + '<circle class="pin" r="6"></circle><circle class="pin" r="13" fill="none" opacity=".45"></circle></g>';
}
function renderOverlay(){ renderKm(); renderSpots(); renderPin(); renderHover(); renderMe(); renderRunners(); }

/* ---------- panel ---------- */
const routeTag = rt => multi() ? ' <span class="rtag"><i style="background:'+routeColour(rt)+'"></i>'+esc(rt.name)+'</span>' : "";
function renderPanel(){
  const list = $("#rlist");
  if (!runners.length){
    list.innerHTML = '<div class="empty">No runners yet.<br>Add one with their start time and goal finish.</div>';
    return;
  }
  list.innerHTML = runners.slice().sort((a,b)=>distAt(b,t)-distAt(a,t)).map(r => {
    const rt = routeOf(r), d = distAt(r,t), st = statusOf(r,t), pct = d/rt.dist*100;
    const meta = st === "wait" ? "Starts " + hhmm(effStart(r))
      : st === "done" ? "Finished " + hhmm(finishMin(r))
      : "Current pace: " + paceStr(paceAt(r, d)) + "/km";
    return '<div class="rcard'+(selected===r.id?" sel":"")+'" data-id="'+r.id+'">'
      + '<div class="chip" style="background:'+r.colour+'">'+r.ini+'</div>'
      + '<div><div class="rname">'+esc(r.name)+routeTag(rt)+'</div><div class="rmeta">'+meta+'</div></div>'
      + '<div class="rdist">'+(d/1000).toFixed(1)+'<small>km</small></div>'
      + '<div class="bar"><i style="width:'+pct.toFixed(1)+'%;background:'+r.colour+'"></i></div>'
      + '</div>';
  }).join("");
}
function esc(s){ return String(s).replace(/[&<>"']/g, c =>
  ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }

/* ---------- clock: the dial's readout, and the small bar that stands in for it when the dial is hidden ---------- */
function renderClock(){
  const running = runners.filter(r => statusOf(r,t) === "run").length;
  const waiting = runners.filter(r => statusOf(r,t) === "wait").length;
  const sub = !runners.length ? "Add your runners"
    : running ? running + " on course" + (waiting ? ", " + waiting + " to start" : "")
    : waiting ? waiting + " still to start" : "all finished";
  $("#clock").textContent = $("#mClock").textContent = hhmm(t);
  $("#clocksub").textContent = $("#mSub").textContent = sub;
  $("#nowBtn").dataset.live = $("#mNow").dataset.live = live ? "1" : "0";
  keepAwake();
}
function renderAll(){ renderOverlay(); renderPanel(); renderPlan(); renderClock(); renderProfileLive(); }

/* ---------- race header, upload prompt, Now button, which map furniture shows ---------- */
function renderRace(){
  $("#raceLine").textContent = course
    ? [course.name, dateLabel(course.date), multi() ? ROUTES.map(r => r.name).join(" and ") : distLabel(ROUTES[0].dist)].filter(Boolean).join(", ")
    : "Upload a course to start";
  document.title = course ? course.name : "Race Spectator";
  const raceDay = isRaceDay();
  const title = raceDay ? "Follow the live race clock"
    : course && course.date ? "The live clock starts on race day, " + dateLabel(course.date)
    : "Set the race date to use the live clock";
  [$("#nowBtn"), $("#mNow")].forEach(b => { b.disabled = !raceDay; b.title = title; });
  if (!raceDay) live = false;
  renderChrome();
}
function renderChrome(){
  $("#emptyCourse").hidden = !!course;
  $("#dialwrap").hidden = !course || !ui.dial;
  $("#miniClock").hidden = !course || ui.dial;
  $("#hint").hidden = !course || !ui.dial;
  const profWas = !$("#profile").hidden;
  $("#profile").hidden = !course || !profileOpen();
  ["#dialBtn", "#profBtn"].forEach(s => $(s).disabled = !course);
  $("#dialBtn").setAttribute("aria-pressed", String(!!course && ui.dial));
  $("#profBtn").setAttribute("aria-pressed", String(!$("#profile").hidden));
  stage.classList.toggle("multi", multi());
  $("#app").classList.toggle("has-course", !!course);
  const sheetWas = !$("#panel").classList.contains("collapsed");
  $("#panel").classList.toggle("collapsed", !ui.sheet);
  $("#sheetBtn").setAttribute("aria-expanded", String(ui.sheet));
  renderRouteKey();
  if (profWas !== !$("#profile").hidden || sheetWas !== ui.sheet) relayout();
}
/* the map's box changed size - let MapLibre and the chart measure it again */
function relayout(){
  requestAnimationFrame(() => {
    map.resize(); renderProfile(); renderOverlay();
    if (typeof positionTour === "function") positionTour();    /* tour.js may not have loaded yet on first paint */
  });
}
/* the route switcher, top left, when the race has more than one route */
function renderRouteKey(){
  const k = $("#routeKey");
  k.hidden = !multi();
  if (!multi()){ k.innerHTML = ""; return; }
  k.innerHTML = ROUTES.map(rt => '<button data-rt="'+rt.id+'" aria-pressed="'+(rt.id === focusId)+'" title="Show km markers and elevation for '+esc(rt.name)+'">'
    + '<i style="background:'+routeColour(rt)+'"></i>'+esc(rt.name)+'</button>').join("");
}

/* ---------- map tools: style, dial, elevation ---------- */
function renderStyleMenu(){
  $("#styleMenu").innerHTML = '<div class="smhead">Map style</div>' + MAP_STYLES.map(s =>
    '<button role="menuitemradio" data-style="'+s.id+'" aria-checked="'+(s.id === ui.style)+'">'
    + '<i class="sw sw-'+s.id+'"></i><span><b>'+s.label+'</b><small>'+s.note+'</small></span></button>').join("");
}
function toggleStyleMenu(open){
  const m = $("#styleMenu");
  open = open == null ? m.hidden : open;
  m.hidden = !open;
  $("#styleBtn").setAttribute("aria-expanded", String(open));
  if (open){ renderStyleMenu(); const c = m.querySelector('[aria-checked="true"]'); if (c) c.focus(); }
}
$("#styleBtn").addEventListener("click", e => { e.stopPropagation(); toggleStyleMenu(); });
$("#styleMenu").addEventListener("click", e => {
  const b = e.target.closest("[data-style]");
  if (b){ setMapStyle(b.dataset.style); toggleStyleMenu(false); $("#styleBtn").focus(); }
});
document.addEventListener("click", e => { if (!$("#styleMenu").hidden && !e.target.closest("#styleMenu")) toggleStyleMenu(false); });
document.addEventListener("keydown", e => { if (e.key === "Escape" && !$("#styleMenu").hidden){ toggleStyleMenu(false); $("#styleBtn").focus(); } });
/* dial or small clock. The two clocks share a view-transition name, so where the browser
   supports it the big time shrinks into the pill and grows back out of it */
function setDial(on, focus){
  const go = () => { ui.dial = on; saveUi(); renderChrome(); if (focus) $(focus).focus({preventScroll: true}); };
  if (document.startViewTransition && !matchMedia("(prefers-reduced-motion: reduce)").matches) document.startViewTransition(go);
  else go();
}
$("#dialBtn").addEventListener("click", () => setDial(!ui.dial));
$("#clock").addEventListener("click", () => setDial(false, "#mClock"));
$("#mClock").addEventListener("click", () => setDial(true, "#clock"));
$("#profBtn").addEventListener("click", () => { ui.profile = !profileOpen(); saveUi(); renderChrome(); });
$("#routeKey").addEventListener("click", e => { const b = e.target.closest("[data-rt]"); if (b) setFocus(b.dataset.rt); });

/* ---------- phones: the list sheet, and the menu that holds Course, Crew and help ---------- */
function setSheet(open){
  if (open === ui.sheet) return;
  ui.sheet = open; saveUi(); renderChrome();
}
(function sheetGestures(){
  /* tap the handle to toggle; swipe the handle or the tab row down to fold, up to open */
  let y0 = null, moved = false;
  const down = e => { y0 = e.clientY; moved = false; };
  const move = e => { if (y0 != null && Math.abs(e.clientY - y0) > 8) moved = true; };
  const up = (e, isHandle) => {
    if (y0 == null) return;
    const dy = e.clientY - y0; y0 = null;
    if (dy > 25) setSheet(false);
    else if (dy < -25) setSheet(true);
    else if (isHandle && !moved) setSheet(!ui.sheet);
  };
  const h = $("#sheetBtn"), head = $("#panel h2");
  h.addEventListener("pointerdown", down); h.addEventListener("pointermove", move);
  h.addEventListener("pointerup", e => up(e, true));
  h.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " "){ e.preventDefault(); setSheet(!ui.sheet); } });
  head.addEventListener("pointerdown", down); head.addEventListener("pointermove", move);
  head.addEventListener("pointerup", e => up(e, false));
})();
function openMenu(){
  openModal('<h3>'+esc(course ? course.name : "Race Spectator")+'</h3>'
    + '<div class="menu-list">'
    + '<button id="m-course"><b>Course</b><small>'+(course ? "Race details, routes and distances" : "Load your race’s GPX")+'</small></button>'
    + '<button id="m-crew"><b>Crew</b><small>Share your runners, or load someone else’s</small></button>'
    + '<button id="m-help"><b>How it works</b><small>A quick tour of the app</small></button>'
    + '</div>');
  $("#m-course").addEventListener("click", () => { closeModal(); $("#courseBtn").click(); });
  $("#m-crew").addEventListener("click", () => { closeModal(); openCrew(); });
  $("#m-help").addEventListener("click", () => { closeModal(); startTour(); });
}
$("#moreBtn").addEventListener("click", openMenu);

/* ---------- where am I: your own position on the map, kept on this phone ---------- */
let me = null, watchId = null, meCentred = false;      /* me: {ll:[lon,lat], acc metres} */
function renderMe(){
  const g = $("#gMe");
  if (!me){ g.innerHTML = ""; return; }
  const p = map.project(me.ll);
  const mPerPx = 40075016.686*Math.cos(me.ll[1]*Math.PI/180) / (512*Math.pow(2, map.getZoom()));
  g.innerHTML = '<circle class="me-acc" cx="'+p.x.toFixed(1)+'" cy="'+p.y.toFixed(1)+'" r="'+Math.max(8, me.acc/mPerPx).toFixed(1)+'"></circle>'
    + '<circle class="me-dot" cx="'+p.x.toFixed(1)+'" cy="'+p.y.toFixed(1)+'" r="7"></circle>';
}
function locate(on){
  if (on && !navigator.geolocation){ showErr("This browser can’t share your location."); return; }
  if (!on){
    if (watchId != null) navigator.geolocation.clearWatch(watchId);
    watchId = null; me = null; meCentred = false;
  } else {
    watchId = navigator.geolocation.watchPosition(pos => {
      me = {ll: [pos.coords.longitude, pos.coords.latitude], acc: pos.coords.accuracy || 30};
      if (!meCentred){ meCentred = true; map.easeTo({center: me.ll, zoom: Math.max(map.getZoom(), 14), duration: 600}); }
      renderMe(); renderPlan();
    }, err => {
      locate(false);
      showErr(err.code === 1 ? "Location is turned off for this site. Allow it in your browser’s settings to see where you are."
                             : "Couldn’t find where you are just now. Try again in a moment.");
    }, {enableHighAccuracy: true, maximumAge: 10000, timeout: 30000});
  }
  $("#locBtn").setAttribute("aria-pressed", String(on));
  renderMe(); renderPlan(); keepAwake();
}
$("#locBtn").addEventListener("click", () => {
  /* first tap finds you; tap again while you're off-screen to come back; tap while in view to stop */
  if (watchId == null) return locate(true);
  if (me && !inView(map.project(me.ll), -20)){ map.easeTo({center: me.ll, duration: 500}); return; }
  locate(false);
});

/* ---------- keep the screen on while following the live race or your position ---------- */
let wake = null, wakeBusy = false, wakeRefused = false;   /* refused: don't ask again until the page is shown again */
async function keepAwake(){
  const want = (live || watchId != null) && document.visibilityState === "visible";
  if (!("wakeLock" in navigator) || wakeBusy || want === !!wake || (want && wakeRefused)) return;
  wakeBusy = true;
  try{
    if (want){ wake = await navigator.wakeLock.request("screen"); wake.addEventListener("release", () => { wake = null; }); }
    else { await wake.release(); wake = null; }
  }catch(e){ wake = null; wakeRefused = true; }
  wakeBusy = false;
}
document.addEventListener("visibilitychange", () => { wakeRefused = false; keepAwake(); });

/* ---------- bezel ---------- */
(function buildTicks(){
  /* 12 ticks, one every 2.5 minutes; the quarters are a touch heavier */
  let s = "";
  for (let i = 0; i < 12; i++){
    const a = i*Math.PI/6, r1 = 84.5, r2 = 91;
    s += '<line class="tick" stroke-width="'+(i % 3 ? 1.2 : 1.8)+'"'
      + ' x1="'+(100+Math.sin(a)*r1).toFixed(2)+'" y1="'+(100-Math.cos(a)*r1).toFixed(2)+'"'
      + ' x2="'+(100+Math.sin(a)*r2).toFixed(2)+'" y2="'+(100-Math.cos(a)*r2).toFixed(2)+'"></line>';
  }
  $("#ticks").innerHTML = s;
})();

const dial = $("#dialwrap"), ticksG = $("#ticks"), grab = $("#grab"), stage = $("#stage");
let vel = 0, coasting = null, lastWhole = Math.floor(t), timeTouched = false;
/* the bezel turns from half an hour before the first start (or planned spot) to half an hour after the last finish */
function timeWindow(){
  const times = plan.map(s => s.time);
  if (!runners.length && !times.length) return [5*60, 15*60];
  const s = Math.min(...runners.map(effStart), ...times), f = Math.max(...runners.map(finishMin), ...times);
  return [Math.max(0, Math.floor(s/30)*30 - 30), Math.min(1439, Math.ceil(f/30)*30 + 30)];
}
/* where to sit when we are not tracking live: just as the first wave goes */
function defaultTime(){
  return runners.length ? Math.min(...runners.map(effStart)) : 6*60 + 30;
}

/* only the ticks turn - the rim highlight stays put, like light on real glass */
function spinTicks(){
  const a = t*360/MIN_PER_TURN;
  ticksG.setAttribute("transform","rotate("+a.toFixed(2)+" 100 100)");
}
function setTime(v, fromLive){
  const [lo, hi] = timeWindow();
  t = clamp(v, lo, hi);
  if (!fromLive) live = false;
  const w = Math.floor(t);
  if (w !== lastWhole){
    lastWhole = w;
    if (dragging && navigator.vibrate){ try{ navigator.vibrate(6); }catch(e){} }   /* a tick under the finger */
  }
  spinTicks(); renderAll(); saveView();
}

let dragging = false, lastA = 0;
const angleAt = e => {
  const r = dial.getBoundingClientRect();
  return Math.atan2(e.clientY - (r.top + r.height/2), e.clientX - (r.left + r.width/2));
};
grab.addEventListener("pointerdown", e => {
  dragging = true; lastA = angleAt(e); vel = 0; timeTouched = true;
  if (coasting) cancelAnimationFrame(coasting);
  dial.classList.add("drag");
  try{ grab.setPointerCapture(e.pointerId); }catch(_){}
  $("#hint").classList.add("gone");
  e.preventDefault(); e.stopPropagation();
});
grab.addEventListener("pointermove", e => {
  if (!dragging) return;
  e.stopPropagation();
  const a = angleAt(e);
  let d = a - lastA;
  if (d >  Math.PI) d -= 2*Math.PI;
  if (d < -Math.PI) d += 2*Math.PI;
  lastA = a;
  const dm = d/(2*Math.PI)*MIN_PER_TURN;
  vel = vel*0.7 + dm*0.3;
  setTime(t + dm);
});
function endDrag(e){
  if (!dragging) return;
  dragging = false; dial.classList.remove("drag");
  if (e) e.stopPropagation();
  const coast = () => {
    if (Math.abs(vel) < 0.004) return;
    setTime(t + vel); vel *= 0.93;
    coasting = requestAnimationFrame(coast);
  };
  coast();
}
grab.addEventListener("pointerup", endDrag);
grab.addEventListener("pointercancel", endDrag);
grab.addEventListener("keydown", e => {
  const step = e.shiftKey ? 5 : 1;
  if (e.key === "ArrowRight" || e.key === "ArrowUp"){ timeTouched = true; setTime(t+step); e.preventDefault(); }
  if (e.key === "ArrowLeft"  || e.key === "ArrowDown"){ timeTouched = true; setTime(t-step); e.preventDefault(); }
});

const goLive = e => { e.stopPropagation(); timeTouched = true; live = true; setTime(nowMin(), true); };
$("#nowBtn").addEventListener("click", goLive);
$("#mNow").addEventListener("click", goLive);
setInterval(() => { if (live && !dragging && isRaceDay()) setTime(nowMin(), true); }, 1000);

/* the small clock's step buttons: a minute a tap (five with shift), and they repeat while held */
function stepper(btn, dir){
  let wait = null, rep = null;
  const step = e => { timeTouched = true; setTime(Math.round(t) + dir*(e && e.shiftKey ? 5 : 1)); };
  const stop = () => { clearTimeout(wait); clearInterval(rep); wait = rep = null; };
  btn.addEventListener("pointerdown", e => {
    if (e.button) return;
    e.preventDefault(); step(e);
    wait = setTimeout(() => { rep = setInterval(() => step(e), 90); }, 400);
  });
  ["pointerup", "pointerleave", "pointercancel"].forEach(ev => btn.addEventListener(ev, stop));
  btn.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " "){ e.preventDefault(); step(e); } });
}
stepper($("#mBack"), -1);
stepper($("#mFwd"), 1);

/* ---------- zoom buttons ---------- */
$("#zIn").addEventListener("click", () => map.zoomIn());
$("#zOut").addEventListener("click", () => map.zoomOut());
$("#zFit").addEventListener("click", () => fitCourse(true));

/* ---------- selection & course tap ---------- */
svgOverlay.addEventListener("click", e => {
  const rm = e.target.closest(".rm");
  if (rm){ selectRunner(rm.dataset.id, false); return; }
  const sp = e.target.closest(".spot");
  if (sp){ showTab("plan"); focusSpot(sp.dataset.id); }
});
map.on("click", e => {
  if (!course) return;
  /* the nearest route on screen; where lines run side by side a tie goes to the focused one */
  let best = null;
  ROUTES.forEach(rt => {
    const h = nearestOnScreen(rt, e.point.x, e.point.y);
    if (!best || h.err < best.err - 0.5 || (h.err <= best.err + 0.5 && rt.id === focusId)) best = {route: rt.id, d: h.d, err: h.err};
  });
  if (best.err > 26){ pin = null; selected = null; renderAll(); return; }
  pin = {route: best.route, d: best.d}; renderAll(); openPasses(pin);
});
function selectRunner(id, bringIntoView){
  selected = id;
  const r = runners.find(x => x.id === id);
  if (r && course){
    setFocus(routeOf(r).id);
    /* bring the runner into view if they are off to the side, without changing the zoom */
    const ll = posAt(routeOf(r), distAt(r, t)), p = map.project(ll);
    const w = svgOverlay.clientWidth, h = svgOverlay.clientHeight;
    if (bringIntoView && (p.x < w*.15 || p.x > w*.85 || p.y < h*.15 || p.y > h*.85)) map.easeTo({center: ll, duration: 500});
  }
  renderAll(); openDetail(id);
}
$("#rlist").addEventListener("click", e => {
  const c = e.target.closest(".rcard");
  if (c) selectRunner(c.dataset.id, true);
});
$("#plist").addEventListener("click", e => {
  const ed = e.target.closest(".sedit");
  if (ed){ openSpot(ed.dataset.edit); return; }
  const c = e.target.closest(".scard");
  if (c) focusSpot(c.dataset.id);
});
document.querySelector(".tabs").addEventListener("click", e => {
  const b = e.target.closest("button[data-tab]");
  if (b){ showTab(b.dataset.tab); setSheet(true); }        /* a tab on a folded sheet opens it */
});

/* ---------- modal ---------- */
const scrim = $("#scrim"), modal = $("#modal");
function openModal(html){ modal.innerHTML = html; scrim.classList.add("open"); }
function closeModal(){ scrim.classList.remove("open"); modal.innerHTML = ""; }
scrim.addEventListener("click", e => { if (e.target === scrim) closeModal(); });
document.addEventListener("keydown", e => { if (e.key === "Escape") closeModal(); });

/* ---------- add / edit ---------- */
function routeOptions(selId){
  return ROUTES.map(rt => '<option value="'+rt.id+'"'+(rt.id === selId ? " selected" : "")+'>'
    + esc(rt.name)+' ('+(rt.dist/1000).toFixed(rt.dist % 1000 ? 1 : 0)+' km)</option>').join("");
}
function openEdit(id){
  const r = runners.find(x => x.id === id);
  const isNew = !r;
  const last = runners[runners.length - 1];
  let rt = r ? routeOf(r) : focusRoute();
  const cur = r || {name:"", start: last ? last.start : 7*60, goal: Math.round(rt.dist/1000*360/60)*60,
                    colour:PALETTE[runners.length % PALETTE.length], aStart:null, aGoal:null};
  let mode = "goal", colour = cur.colour;

  openModal(
    '<h3>'+(isNew?"Add a runner":"Edit runner")+'</h3>'
  + '<p class="sub">Give them a start time and either a goal finish or a pace, whichever you actually know.</p>'
  + '<div class="field"><label for="f-name">Name</label><input id="f-name" value="'+esc(cur.name)+'" placeholder="e.g. Ash Mehta" autocomplete="off"></div>'
  + (multi() ? '<div class="field"><label for="f-route">Route</label><select id="f-route">'+routeOptions(rt.id)+'</select></div>' : '')
  + '<div class="two">'
    + '<div class="field"><label for="f-start">Start time</label><input id="f-start" type="time" value="'+hhmm(cur.start)+'"></div>'
    + '<div class="field"><label>Colour</label><div class="swatches" id="f-sw">'
      + PALETTE.map(c => '<button type="button" data-c="'+c+'" style="background:'+c+'" aria-pressed="'+(c===colour)+'" aria-label="colour"></button>').join("")
      + '</div></div>'
  + '</div>'
  + '<div class="field"><label>Predict by</label><div class="seg" id="f-seg">'
    + '<button type="button" data-m="goal" aria-pressed="true">Goal finish</button>'
    + '<button type="button" data-m="pace" aria-pressed="false">Pace</button></div></div>'
  + '<div class="field" id="f-goalwrap"><label for="f-goal">Goal finish time</label>'
    + '<input id="f-goal" inputmode="numeric" placeholder="3:45" value="'+dur(cur.goal).replace(/:00$/,"")+'">'
    + '<div class="note">Hours:minutes, e.g. <b>3:45</b> or <b>0:52</b></div></div>'
  + '<div class="field" id="f-pacewrap" style="display:none"><label for="f-pace">Average pace</label>'
    + '<input id="f-pace" inputmode="numeric" placeholder="5:20" value="'+paceStr(cur.goal/(rt.dist/1000))+'">'
    + '<div class="note">Minutes per km, e.g. <b>5:20</b></div></div>'
  + (isNew ? "" :
      '<div class="field group">'
    + '<label>Actual, once you know it</label>'
    + '<div class="note" style="margin-bottom:8px">Overrides the prediction. Leave blank to keep using the plan above.</div>'
    + '<div class="two">'
      + '<div class="field" style="margin:0"><label for="f-astart">Real start</label>'
        + '<input id="f-astart" type="time" value="'+(cur.aStart!=null?hhmm(cur.aStart):"")+'"></div>'
      + '<div class="field" style="margin:0"><label for="f-apace">Real pace</label>'
        + '<input id="f-apace" inputmode="numeric" placeholder="5:20" value="'+(cur.aGoal!=null?paceStr(cur.aGoal/(rt.dist/1000)):"")+'"></div>'
    + '</div></div>')
  + '<div class="actions"><button class="tbtn" id="f-cancel" style="flex:0 0 auto">Cancel</button>'
    + '<button class="tbtn primary" id="f-save">'+(isNew?"Add runner":"Save")+'</button></div>'
  + (isNew ? "" : '<button class="danger" id="f-del">Remove '+esc(cur.name)+'</button>')
  );

  $("#f-sw").addEventListener("click", e => {
    const b = e.target.closest("button"); if (!b) return;
    colour = b.dataset.c;
    [...$("#f-sw").children].forEach(x => x.setAttribute("aria-pressed", x === b));
  });
  $("#f-seg").addEventListener("click", e => {
    const b = e.target.closest("button"); if (!b) return;
    mode = b.dataset.m;
    [...$("#f-seg").children].forEach(x => x.setAttribute("aria-pressed", x === b));
    $("#f-goalwrap").style.display = mode === "goal" ? "" : "none";
    $("#f-pacewrap").style.display = mode === "pace" ? "" : "none";
  });
  /* a different route keeps the pace and works out the finish time for the new distance */
  if (multi()) $("#f-route").addEventListener("change", () => {
    const next = routeById($("#f-route").value);
    const pace = mode === "goal" ? (parseDur($("#f-goal").value) || 0) / (rt.dist/1000) : parsePace($("#f-pace").value);
    rt = next;
    if (pace) $("#f-goal").value = dur(Math.round(pace * rt.dist/1000 / 60) * 60).replace(/:00$/,"");
  });
  $("#f-cancel").addEventListener("click", closeModal);
  if (!isNew) $("#f-del").addEventListener("click", () => {
    runners = runners.filter(x => x.id !== id);
    if (selected === id) selected = null;
    save(); closeModal(); renderAll();
  });

  $("#f-save").addEventListener("click", () => {
    const name = $("#f-name").value.trim() || "Runner";
    const start = parseClock($("#f-start").value);
    const km = rt.dist/1000;
    let goal = mode === "goal" ? parseDur($("#f-goal").value)
                               : (parsePace($("#f-pace").value) || 0) * km;
    if (start == null){ flag("#f-start", "Needs a start time"); return; }
    if (!goal || !goalOk(goal, rt)){
      flag(mode==="goal" ? "#f-goal" : "#f-pace",
           mode==="goal" ? "That’s outside a 2:30–15:00 /km pace for this distance"
                         : "Use minutes per km between 2:30 and 15:00"); return;
    }
    let aStart = null, aGoal = null;
    if (!isNew){
      aStart = parseClock($("#f-astart").value);
      const ap = parsePace($("#f-apace").value);
      if (ap && goalOk(ap * km, rt)) aGoal = ap * km;
    }
    const fields = {name, ini: initials(name), colour, route: rt.id, start, goal: Math.round(goal),
                    aStart, aGoal: aGoal != null ? Math.round(aGoal) : null};
    if (isNew) runners.push(Object.assign({id: "r"+Date.now().toString(36)+Math.floor(Math.random()*1e4).toString(36)}, fields));
    else Object.assign(r, fields);
    save(); closeModal(); setTime(t);
  });
}
function flag(sel, msg){
  const el = $(sel); el.style.boxShadow = "0 0 0 2px #c0392b"; el.focus();
  let n = el.parentNode.querySelector(".note");
  if (!n){ n = document.createElement("div"); n.className = "note"; el.parentNode.appendChild(n); }
  n.textContent = msg; n.style.color = "#c0392b";
}

/* ---------- runner detail ---------- */
function openDetail(id){
  const r = runners.find(x => x.id === id); if (!r) return;
  const rt = routeOf(r), d = distAt(r, t), st = statusOf(r, t), pace = effGoal(r)/kmOf(r);
  const label = {run:"On course", wait:"Not started", done:"Finished"}[st];
  const step = rt.dist > 15000 ? 5000 : 1000, marks = [];
  for (let m = step; m < rt.dist - 1; m += step) marks.push(m);
  marks.push(rt.dist);
  const nextIdx = marks.findIndex(m => m > d);
  const hills = !!rt.frac;
  /* on a hilly route each leg's own pace says more than the average */
  const legPace = i => (timeAtDist(r, marks[i]) - timeAtDist(r, i ? marks[i-1] : 0)) * 60 / ((marks[i] - (i ? marks[i-1] : 0)) / 1000);

  openModal(
    '<h3 style="display:flex;align-items:center;gap:9px">'
      + '<span class="chip" style="background:'+r.colour+'">'+r.ini+'</span>'+esc(r.name)+'</h3>'
  + '<p class="sub"><span class="pill '+st+'">'+label+'</span> '
      + (r.aStart!=null||r.aGoal!=null ? '&nbsp;<span class="pill done">Actual data</span>' : '')
      + (multi() ? '&nbsp;'+routeTag(rt) : '')+'</p>'
  + '<div class="statline">'
    + '<div class="stat"><span>Distance</span><b>'+(d/1000).toFixed(2)+'<small> km</small></b></div>'
    + '<div class="stat"><span>'+(hills ? "Avg pace" : "Pace")+'</span><b>'+paceStr(pace)+'</b></div>'
    + (hills && st === "run" ? '<div class="stat"><span>Pace here</span><b>'+paceStr(paceAt(r, d))+'</b></div>' : '')
    + '<div class="stat"><span>Finishes</span><b>'+hhmm(finishMin(r))+'</b></div>'
  + '</div>'
  + '<div class="field"><label>Where they should be, when</label><div class="splits">'
    + marks.map((m,i) => {
        const past = m <= d;
        const cls = past ? "past" : (i === nextIdx ? "next" : "");
        const km = m === rt.dist ? "Finish" : (m/1000)+" km";
        return '<div class="split '+cls+'"><span class="lbl">'+km+'</span>'
          + '<span>'+(past ? "passed" : (i===nextIdx ? "next" : ""))
            + (hills ? ' <span class="legp">'+paceStr(legPace(i))+'/km</span>' : '')+'</span>'
          + '<b>'+hhmm(timeAtDist(r, m))+'</b></div>';
      }).join("")
    + '</div>'
    + (hills ? '<div class="note">Times allow for the hills: slower up the climbs, quicker down, same finish.</div>' : '')
    + '</div>'
  + '<div class="actions"><button class="tbtn" id="d-close" style="flex:0 0 auto">Close</button>'
    + '<button class="tbtn primary" id="d-edit">Edit &amp; set actuals</button></div>'
  );
  $("#d-close").addEventListener("click", closeModal);
  $("#d-edit").addEventListener("click", () => openEdit(id));
}

/* ---------- who passes here ---------- */
function openPasses(hit){
  const rt = routeById(hit.route), rows = passesAt(rt, hit.d), h = eleAt(rt, hit.d);
  openModal(
    '<h3>'+(multi() ? "This point" : (hit.d/1000).toFixed(1)+' km point')+'</h3>'
  + '<p class="sub">'+(multi() ? esc(whereLabel(rt, hit.d)) + '. ' : '')
      + (h != null ? 'About '+Math.round(h)+' m above sea level. ' : '')
      + 'When each runner reaches this spot.</p>'
  + (rows.length
      ? '<div class="splits">' + rows.map(o => {
          const past = o.at < t;
          return '<div class="split'+(past?" past":"")+'">'
            + '<span class="chip" style="width:24px;height:24px;font-size:9.5px;background:'+o.r.colour+'">'+o.r.ini+'</span>'
            + '<span>'+esc(o.r.name)+(past?' <span class="lbl">gone</span>':'')+'</span>'
            + '<b>'+hhmm(o.at)+'</b></div>';
        }).join("") + '</div>'
      : '<div class="empty">'+(runners.length ? "None of your runners’ routes come through here." : "Add a runner to see pass times.")+'</div>')
  + '<div class="actions"><button class="tbtn" id="p-close" style="flex:0 0 auto">Done</button>'
    + '<button class="tbtn primary" id="p-save">Save this spot</button></div>'
  );
  /* tapping off the course clears the pin, so Done leaves it where it is */
  $("#p-close").addEventListener("click", closeModal);
  $("#p-save").addEventListener("click", () => openSpot(null, hit));
}

/* ---------- course: GPX upload, routes and race details ---------- */
const fileInput = $("#gpxFile");
let onGpx = null;                                 /* where the next chosen file goes; null: work it out */
function pickGpx(then){ onGpx = then || null; fileInput.value = ""; fileInput.click(); }
function showErr(msg){
  /* with no course yet the upload prompt is on screen, so the error goes there */
  if (!course){ $("#gpxErr").textContent = msg; return; }
  openModal('<h3>Couldn’t use that file</h3><p class="sub">'+esc(msg)+'</p>'
    + '<div class="actions"><button class="tbtn primary" id="e-ok">OK</button></div>');
  $("#e-ok").addEventListener("click", closeModal);
}
async function readGpxFiles(files){
  const ok = [], errs = [];
  for (const f of [...(files || [])].slice(0, MAX_ROUTES)){
    try{
      if (f.size > 25*1024*1024) throw new Error("That file is over 25 MB. Is it a GPX?");
      ok.push(parseGpx(await f.text(), f.name));
    }catch(e){ errs.push((files.length > 1 ? f.name + ": " : "") + (e.message || "That file couldn’t be read.")); }
  }
  return {ok, errs};
}
async function takeGpx(files, then){
  const {ok, errs} = await readGpxFiles(files);
  if (!ok.length){ if (errs.length) showErr(errs.join(" ")); return; }
  if (then) return then(ok, errs);
  if (!course) return openRace(draftFrom(ok), true, errs);
  /* a course is loaded: is this file another race on the day, or a different event? */
  openModal('<h3>Add this route?</h3>'
    + '<p class="sub">'+esc(ok.map(p => p.fileName).join(", "))+', '+ok.map(p => (p.route.measured/1000).toFixed(1)+' km').join(", ")+'. '
    + 'Add it alongside '+esc(ROUTES.map(r => r.name).join(" and "))+' (say a half marathon on the same day) or start a new course with it.</p>'
    + '<div class="actions"><button class="tbtn" id="g-replace" style="flex:0 0 auto">New course</button>'
    + '<button class="tbtn primary" id="g-add"'+(ROUTES.length >= MAX_ROUTES ? ' disabled' : '')+'>Add as another route</button></div>'
    + (ROUTES.length >= MAX_ROUTES ? '<div class="note" style="margin-top:8px">A race can have up to '+MAX_ROUTES+' routes.</div>' : ''));
  $("#g-replace").addEventListener("click", () => openRace(draftFrom(ok), true, errs));
  $("#g-add").addEventListener("click", () => openRace(draftAdd(ok), false, errs));
}
fileInput.addEventListener("change", () => takeGpx(fileInput.files, onGpx));
$("#pickGpx").addEventListener("click", () => pickGpx());

stage.addEventListener("dragover", e => { e.preventDefault(); stage.classList.add("dropping"); });
stage.addEventListener("dragleave", e => { if (e.target === stage || !stage.contains(e.relatedTarget)) stage.classList.remove("dropping"); });
stage.addEventListener("drop", e => {
  e.preventDefault(); stage.classList.remove("dropping");
  takeGpx(e.dataTransfer.files);
});

/* the race details form edits a draft: the course is only touched on Save */
const draftFrom = parsed => ({ name: parsed[0].fileName, date: "", routes: parsed.map(p => p.route) });
function draftAdd(parsed){
  const d = JSON.parse(JSON.stringify(course));
  parsed.slice(0, MAX_ROUTES - d.routes.length).forEach(p => d.routes.push(Object.assign(p.route, {fresh: true})));
  return d;
}
function openRace(draft, isNew, errs){
  const kept = () => draft.routes.filter(r => !r.removed);
  const sync = () => {
    if (!$("#r-name")) return;
    draft.name = $("#r-name").value; draft.date = $("#r-date").value;
    draft.routes.forEach((rt, i) => {
      const n = $("#rt-name-"+i), d = $("#rt-dist-"+i);
      if (n) rt.name = n.value;
      if (d) rt.dist = Number(d.value);
    });
  };
  const distOpts = rt => {
    const opts = STANDARD_DISTANCES.slice();
    if (rt.measured && !opts.some(o => Math.abs(o.m - rt.measured) < 5))
      opts.push({m: Math.round(rt.measured/10)*10, label: "As measured (" + (rt.measured/1000).toFixed(2) + " km)"});
    if (!opts.some(o => o.m === rt.dist)) opts.push({m: rt.dist, label: (rt.dist/1000).toFixed(2) + " km"});
    return opts.map(o => '<option value="'+o.m+'"'+(o.m === rt.dist ? " selected" : "")+'>'+esc(o.label)+'</option>').join("");
  };
  const render = msg => {
    const keep = kept(), first = keep[0];
    let colourIdx = 0;
    const rows = draft.routes.map((rt, i) => {
      const ci = rt.removed ? null : colourIdx++;
      const st = eleStats(rt.ele);
      const nRun = isNew ? 0 : runners.filter(r => r.route === rt.id).length;
      const nSpot = isNew ? 0 : plan.filter(s => s.route === rt.id).length;
      const meta = [rt.measured ? "GPX " + (rt.measured/1000).toFixed(2) + " km" : "",
        st ? st.up + " m of climbing" : "no heights",
        nRun ? nRun + " runner" + (nRun > 1 ? "s" : "") : ""].filter(Boolean).join(", ");
      const gone = rt.removed && (nRun || nSpot) ? '<div class="note warn">'
        + [nRun ? nRun + (nRun > 1 ? " runners move" : " runner moves") + " to " + esc(first ? first.name : "the first route") : "",
           nSpot ? nSpot + " saved spot" + (nSpot > 1 ? "s" : "") + " will be removed" : ""].filter(Boolean).join("; ") + '</div>' : '';
      return '<div class="rtrow'+(rt.removed ? " removed" : "")+'">'
        + '<i class="rtdot" style="background:'+(ci == null ? "var(--faint)" : cssVar("--route" + (ci % MAX_ROUTES + 1)))+'"></i>'
        + '<input id="rt-name-'+i+'" value="'+esc(rt.name)+'" aria-label="Route name" autocomplete="off"'+(rt.removed ? " disabled" : "")+'>'
        + '<select id="rt-dist-'+i+'" aria-label="Official distance"'+(rt.removed ? " disabled" : "")+'>'+distOpts(rt)+'</select>'
        + (keep.length > 1 || rt.removed ? '<button type="button" class="rtx" data-rm="'+i+'" aria-label="'+(rt.removed ? "Keep" : "Remove")+' this route" title="'+(rt.removed ? "Keep" : "Remove")+'">'+(rt.removed ? "↺" : "×")+'</button>' : '<span></span>')
        + '<div class="rtmeta">'+(rt.fresh ? '<b>New</b> ' : '')+meta+'</div>' + gone
        + '</div>';
    }).join("");
    openModal(
      '<h3>'+(isNew ? "Race details" : "Course")+'</h3>'
    + '<p class="sub">'+(isNew
        ? "Pick each route’s official distance so pace and splits line up with the race."
        : "Runners are spread along their route by its official distance. Add a route for each race on the day, say a marathon and a half.")+'</p>'
    + '<div class="field"><label for="r-name">Race name</label><input id="r-name" value="'+esc(draft.name)+'" autocomplete="off"></div>'
    + '<div class="field"><label for="r-date">Race date</label><input id="r-date" type="date" value="'+esc(draft.date)+'"></div>'
    + '<div class="field"><label>Routes</label><div class="rtlist" id="rtlist">'+rows+'</div>'
      + (keep.length < MAX_ROUTES ? '<button type="button" class="linkbtn" id="r-add" style="align-self:flex-start">+ Add another route from a GPX</button>' : '')
      + (msg ? '<div class="note" style="color:#c0392b">'+esc(msg)+'</div>' : '')
      + '<div class="note">The live clock uses this phone’s time zone and switches on for the race date.</div>'
      + (isNew && plan.length ? '<div class="note warn">Your '+plan.length+' saved spot'+(plan.length > 1 ? "s" : "")
          + ' belong to the old course and will be cleared.</div>' : '')
    + '</div>'
    + '<div class="actions"><button class="tbtn" id="r-cancel" style="flex:0 0 auto">Cancel</button>'
      + '<button class="tbtn primary" id="r-save">'+(isNew ? "Use this course" : "Save")+'</button></div>'
    + (isNew ? "" : '<button class="danger" id="r-new" style="color:var(--accent)">Start again with a different GPX</button>')
    );
    $("#r-cancel").addEventListener("click", closeModal);
    $("#rtlist").addEventListener("click", e => {
      const b = e.target.closest("[data-rm]"); if (!b) return;
      sync();
      const rt = draft.routes[+b.dataset.rm];
      if (rt.fresh) draft.routes.splice(+b.dataset.rm, 1);       /* never saved - just drop it */
      else rt.removed = !rt.removed;
      render();
    });
    if ($("#r-add")) $("#r-add").addEventListener("click", () => {
      sync();
      pickGpx((ok, errs) => {
        ok.slice(0, MAX_ROUTES - kept().length).forEach(p => draft.routes.push(Object.assign(p.route, {fresh: !isNew})));
        render(errs.join(" "));
      });
    });
    if (!isNew) $("#r-new").addEventListener("click", () => { closeModal(); pickGpx(ok => openRace(draftFrom(ok), true)); });
    $("#r-save").addEventListener("click", () => {
      sync();
      const next = normaliseCourse({v:2, name: draft.name.trim() || "My race", date: draft.date,
        routes: kept().map(rt => ({id: rt.id, name: rt.name.trim() || distLabel(rt.dist), dist: rt.dist,
                                   measured: rt.measured, pts: rt.pts, ele: rt.ele}))});
      if (!next) return;
      closeModal(); applyCourse(next, isNew);
    });
  };
  render(errs && errs.length ? errs.join(" ") : "");
}
/* sample runners are tagged so a real course can take them away again */
const SAMPLE_ID = "sample-";
function applyCourse(next, isNew, sample){
  setCourse(next); saveCourse();
  pin = null; selected = null; hover = null;
  if (isNew && plan.length){ plan = []; selectedSpot = null; savePlan(); }
  if (isNew && !sample && runners.some(r => r.id.startsWith(SAMPLE_ID)))
    runners = runners.filter(r => !r.id.startsWith(SAMPLE_ID));
  fixRefs();
  drawCourse(); renderRace(); renderProfile();
  if (isNew){ fitCourse(true); if (!timeTouched && !live) t = defaultTime(); }
  setTime(t, live);
  tourCourseLoaded();
}
/* a route's heights changed (looked up online) */
function updateRoute(id, patch){
  const r = course && course.routes.find(x => x.id === id);
  if (!r) return;
  Object.assign(r, patch);
  course = normaliseCourse(course); setCourse(course); saveCourse();
  renderProfile(); renderAll();
}
$("#courseBtn").addEventListener("click", () => course ? openRace(JSON.parse(JSON.stringify(course)), false) : pickGpx());

/* the bundled Harbour 10K and 5K with four made-up runners, so the app can be explored without a GPX */
async function loadSample(){
  try{
    const [r10, r5] = await Promise.all(["harbour-10k", "harbour-5k"].map(async n => {
      const res = await fetch("samples/" + n + ".gpx");
      if (!res.ok) throw new Error();
      return parseGpx(await res.text(), n + ".gpx").route;
    }));
    Object.assign(r10, {id: "rt-10k", name: "10K"});
    Object.assign(r5,  {id: "rt-5k",  name: "5K"});
    if (!runners.length){
      runners = [
        {id:SAMPLE_ID+"a", name:"Ash Mehta",   colour:PALETTE[0], route:"rt-10k", start:7*60,    goal:48*60},
        {id:SAMPLE_ID+"b", name:"Priya Raman", colour:PALETTE[1], route:"rt-10k", start:7*60,    goal:58*60},
        {id:SAMPLE_ID+"c", name:"Tom Delaney", colour:PALETTE[2], route:"rt-10k", start:7*60+5,  goal:72*60},
        {id:SAMPLE_ID+"d", name:"Mia Chen",    colour:PALETTE[3], route:"rt-5k",  start:7*60+30, goal:27*60},
      ].map(normalise);
      save();
    }
    timeTouched = false; live = false;
    applyCourse(normaliseCourse({v:2, name:"Harbour Run (sample)", date:"", routes:[r10, r5]}), true, true);
  }catch(e){
    $("#gpxErr").textContent = "The sample race couldn’t be loaded. Try a GPX of your own.";
  }
}
$("#trySample").addEventListener("click", loadSample);

/* ---------- crew share ----------
   Copy/paste code for now - replaced by share links (crew + course in the URL) in a later step.
   A runner's route travels by name, since each phone loads its own GPX files. */
const enc = o => { const b = new TextEncoder().encode(JSON.stringify(o));
  let s = ""; b.forEach(c => s += String.fromCharCode(c)); return btoa(s); };
const dec = x => { const s = atob(x.trim());
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(s, c => c.charCodeAt(0)))); };

function openCrew(){
  const code = enc(runners.map(r => [r.name, r.colour, r.start, r.goal, r.aStart, r.aGoal, multi() ? routeOf(r).name : ""]));
  openModal(
    '<h3>Your crew</h3>'
  + '<p class="sub">Your list is kept on this device. Hand this code to someone else to give them the same runners.</p>'
  + '<div class="field"><label for="c-out">Your code</label><textarea id="c-out" readonly>'+code+'</textarea>'
    + '<button class="tbtn" id="c-copy" style="justify-content:center">Copy code</button></div>'
  + '<div class="field group">'
    + '<label for="c-in">Load someone else’s code</label><textarea id="c-in" placeholder="Paste a code here"></textarea>'
    + '<div class="note" id="c-msg">This replaces your current list.</div></div>'
  + '<div class="actions"><button class="tbtn" id="c-close" style="flex:0 0 auto">Close</button>'
    + '<button class="tbtn primary" id="c-load">Load crew</button></div>'
  );
  $("#c-close").addEventListener("click", closeModal);
  $("#c-copy").addEventListener("click", async () => {
    const ta = $("#c-out");
    try{ await navigator.clipboard.writeText(ta.value); }
    catch(e){ ta.select(); try{ document.execCommand("copy"); }catch(_){} }
    $("#c-copy").textContent = "Copied";
    setTimeout(() => { $("#c-copy").textContent = "Copy code"; }, 1600);
  });
  $("#c-load").addEventListener("click", () => {
    try{
      const arr = dec($("#c-in").value);
      if (!Array.isArray(arr) || !arr.length) throw 0;
      const byName = n => { const rt = ROUTES.find(x => x.name.toLowerCase() === String(n || "").toLowerCase()); return rt ? rt.id : ""; };
      const list = arr.map((a,i) => normalise({id:"i"+i+Date.now().toString(36), name:a[0], colour:a[1],
        start:a[2], goal:a[3], aStart:a[4], aGoal:a[5], route: byName(a[6])}, i)).filter(Boolean);
      if (!list.length) throw 0;
      runners = list; selected = null; fixRefs(); save(); closeModal(); setTime(defaultTime());
    }catch(e){
      const m = $("#c-msg"); m.textContent = "That code didn’t read properly. Copy it again in full."; m.style.color = "#c0392b";
    }
  });
}

/* ---------- per-viewer view state (survives a reload) ---------- */
let vTimer = null;
function saveView(){
  clearTimeout(vTimer);
  vTimer = setTimeout(() => {
    const c = map.getCenter();
    try{ sessionStorage.setItem("rs.view", JSON.stringify({t, live, center:[c.lng, c.lat], zoom:map.getZoom()})); }catch(e){}
  }, 400);
}

/* ---------- wiring & init ---------- */
$("#addBtn").addEventListener("click", () => openEdit(null));
$("#shareBtn").addEventListener("click", openCrew);
$("#clearBtn").addEventListener("click", () => {
  if (tab === "plan"){
    openModal('<h3>Clear your plan?</h3><p class="sub">This removes all your saved spots on this device.</p>'
      + '<div class="actions"><button class="tbtn" id="x-no" style="flex:0 0 auto">Keep them</button>'
      + '<button class="tbtn primary" id="x-yes">Clear plan</button></div>');
    $("#x-no").addEventListener("click", closeModal);
    $("#x-yes").addEventListener("click", () => { plan = []; selectedSpot = null; savePlan(); closeModal(); setTime(t, live); });
    return;
  }
  openModal('<h3>Clear all runners?</h3><p class="sub">This removes everyone from your list on this device.</p>'
    + '<div class="actions"><button class="tbtn" id="x-no" style="flex:0 0 auto">Keep them</button>'
    + '<button class="tbtn primary" id="x-yes">Clear all</button></div>');
  $("#x-no").addEventListener("click", closeModal);
  $("#x-yes").addEventListener("click", () => { runners = []; selected = null; pin = null; save(); closeModal(); renderAll(); });
});

runners = load() || [];
plan = loadPlan();
fixRefs();
initProfile();
renderRace(); renderPanel(); showTab("runners");
map.resize();
if (!restoredView) fitCourse(false);
const nowM = nowMin(), [winLo, winHi] = timeWindow();
if (restored && isFinite(restored.t) && !restored.live){ timeTouched = true; setTime(restored.t); }
else if (isRaceDay() && nowM > winLo && nowM < winHi){ live = true; setTime(nowM, true); }
else setTime(defaultTime());
renderProfile();
setTimeout(() => $("#hint").classList.add("gone"), 9000);
