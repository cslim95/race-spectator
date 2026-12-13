/* ---------- elevation profile ----------
   Height against distance for the focused route, under the map. Runners, saved
   spots and the pin ride along it; pointing at it marks the same place on the
   map, and tapping it works like tapping the course.
   Loaded before app.js; everything here runs only once app.js is up. */

let profScale = null;                 /* the drawn chart's scales, for the live layer and the pointer */
let hover = null;                     /* {route, d} under the pointer, mirrored on the map */
const PROF_PAD = {l:40, r:14, t:12, b:20};
const MIN_SPAN = 30;                  /* metres - flat courses shouldn't be drawn as mountains */
const svgNS = "http://www.w3.org/2000/svg";

function niceStep(span, target){
  const raw = span / target, p = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
}
/* % grade over 100 m centred on d */
function gradeAt(rt, d){
  const a = clamp(d - 50, 0, rt.dist), b = clamp(d + 50, 0, rt.dist);
  return b > a ? (eleAt(rt, b) - eleAt(rt, a)) / (b - a) * 100 : 0;
}
/* where a {route, d} point falls on another route, if that route passes it */
function alongRoute(rt, route, d){
  if (route === rt.id) return d;
  const h = crossings(posAt(routeById(route), d)).find(x => x.rt.id === rt.id);
  return h ? h.d : null;
}

/* ---------- the static layer: axes, grid, the profile itself ---------- */
function renderProfile(){
  const box = document.getElementById("profile");
  if (!course || box.hidden){ profScale = null; return; }
  const rt = focusRoute(), st = eleStats(rt.ele), c = routeColour(rt);
  const svg = document.getElementById("profSvg"), empty = document.getElementById("profEmpty");

  document.getElementById("profName").innerHTML = multi()
    ? '<i class="lkey" style="background:'+c+'"></i>' + esc(rt.name) : "";
  document.getElementById("profStats").innerHTML = st
    ? '<span title="Total climb">↑ <b>'+st.up+'</b> m</span><span title="Total descent">↓ <b>'+st.down+'</b> m</span>'
      + '<span title="Lowest and highest points">'+Math.round(st.min)+'–'+Math.round(st.max)+' m</span>'
    : "";

  if (!rt.ele){
    svg.hidden = true; empty.hidden = false; profScale = null;
    empty.innerHTML = '<span>This route’s GPX has no heights.</span>'
      + '<button class="linkbtn" id="profLookup">Look them up online</button>'
      + '<small>Sends the route’s points to open-meteo.com.</small>';
    document.getElementById("profLookup").addEventListener("click", e => lookupElevation(rt, e.currentTarget));
    return;
  }
  svg.hidden = false; empty.hidden = true;
  const W = svg.clientWidth, H = svg.clientHeight;
  if (!W || !H) return;
  const P = PROF_PAD, iw = W - P.l - P.r, ih = H - P.t - P.b;

  const step = niceStep(Math.max(st.max - st.min, MIN_SPAN), 3);
  const lo = Math.floor(st.min / step) * step;
  let hi = Math.ceil(st.max / step) * step;
  while (hi - lo < MIN_SPAN) hi += step;
  const x = d => P.l + d / rt.dist * iw;
  const y = e => P.t + (hi - e) / (hi - lo) * ih;

  const out = [];
  /* recessive hairline grid with whole-metre labels */
  for (let v = lo; v <= hi + 0.01; v += step){
    out.push('<line class="pgrid" x1="'+P.l+'" x2="'+(W - P.r)+'" y1="'+y(v).toFixed(1)+'" y2="'+y(v).toFixed(1)+'"></line>'
      + '<text class="paxis" x="'+(P.l - 6)+'" y="'+y(v).toFixed(1)+'" text-anchor="end" dominant-baseline="central">'+Math.round(v)+' m</text>');
  }
  /* km along the bottom, spaced so the labels never touch */
  const kmStep = [1, 2, 5, 10, 20, 50].find(k => iw / (rt.dist / 1000 / k) >= 42) || 50;
  for (let k = 0; k * 1000 <= rt.dist + 1; k += kmStep){
    const px = x(k * 1000);
    out.push('<text class="paxis" x="'+px.toFixed(1)+'" y="'+(H - 4)+'" text-anchor="'+(k ? "middle" : "start")+'">'+k+(k ? "" : " km")+'</text>');
  }
  /* a wash under a 2px line */
  const n = rt.ele.length;
  const line = rt.ele.map((e, i) => (i ? "L" : "M") + x(i / (n-1) * rt.dist).toFixed(1) + " " + y(e).toFixed(1)).join("");
  out.push('<path d="'+line+'L'+x(rt.dist).toFixed(1)+' '+y(lo).toFixed(1)+'L'+x(0).toFixed(1)+' '+y(lo).toFixed(1)+'Z" fill="'+c+'" fill-opacity=".1"></path>'
    + '<path d="'+line+'" fill="none" stroke="'+c+'" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"></path>');

  svg.setAttribute("viewBox", "0 0 " + W + " " + H);
  svg.setAttribute("aria-label", "Elevation profile" + (multi() ? " for " + rt.name : "") + ": " + Math.round(st.min) + " to "
    + Math.round(st.max) + " metres, " + st.up + " m of climbing over " + (rt.dist/1000).toFixed(1) + " km. Use the arrow keys to move along it.");
  svg.innerHTML = '<g>'+out.join("")+'</g><g id="profLive"></g><g id="profCursor"></g>';
  profScale = { rt, x, y, W, H, iw, P };
  renderProfileLive();
  if (hover) drawCursor(hover.d);
}

/* ---------- the live layer: pin, spots and runners, redrawn as the dial turns ---------- */
function renderProfileLive(){
  const g = document.getElementById("profLive");
  if (!profScale || !g || profScale.rt.id !== focusId) return;
  const {rt, x, y} = profScale, out = [];
  if (pin){
    const d = alongRoute(rt, pin.route, pin.d);
    if (d != null) out.push('<line class="ppin" x1="'+x(d).toFixed(1)+'" x2="'+x(d).toFixed(1)+'" y1="'+profScale.P.t+'" y2="'+(profScale.H - profScale.P.b)+'"></line>');
  }
  sortedPlan().forEach((s, i) => {
    const d = alongRoute(rt, s.route, s.d);
    if (d == null) return;
    out.push('<g class="pspot'+(selectedSpot === s.id ? " sel" : "")+'" transform="translate('+x(d).toFixed(1)+','+y(eleAt(rt, d)).toFixed(1)+')">'
      + '<circle r="7.5"></circle><text>'+(i+1)+'</text></g>');
  });
  /* runners out on this route; bunched ones stack upwards (or down, near the top) */
  const items = runners.filter(r => routeOf(r).id === rt.id && statusOf(r, t) !== "wait")
    .map(r => { const d = distAt(r, t); return {r, d, px: x(d), py: y(eleAt(rt, d)), st: statusOf(r, t)}; })
    .sort((a, b) => a.px - b.px);
  let prev = null, level = 0;
  items.forEach(o => {
    level = prev && o.px - prev.px < 17 ? level + 1 : 0;
    o.cy = o.py - level * 17;
    if (o.cy < 9) o.cy = o.py + level * 17;
    prev = o;
  });
  items.forEach(o => {
    out.push('<g class="prm '+o.st+(selected === o.r.id ? " sel" : "")+'" transform="translate('+o.px.toFixed(1)+','+o.cy.toFixed(1)+')">'
      + '<circle r="8.5" fill="'+o.r.colour+'"></circle><text>'+o.r.ini+'</text></g>');
  });
  g.innerHTML = out.join("");
}

/* ---------- pointer & keyboard: crosshair, readout, and the matching point on the map ---------- */
function drawCursor(d){
  const g = document.getElementById("profCursor"), tip = document.getElementById("profTip");
  if (!profScale || !g){ return; }
  const {rt, x, y, H, P, W} = profScale, px = x(d), py = y(eleAt(rt, d));
  g.innerHTML = '<line class="pcross" x1="'+px.toFixed(1)+'" x2="'+px.toFixed(1)+'" y1="'+P.t+'" y2="'+(H - P.b)+'"></line>'
    + '<circle class="pdot" cx="'+px.toFixed(1)+'" cy="'+py.toFixed(1)+'" r="4.5" fill="'+routeColour(rt)+'"></circle>';
  const gr = gradeAt(rt, d);
  tip.textContent = "";
  const b = document.createElement("b"); b.textContent = Math.round(eleAt(rt, d)) + " m";
  tip.append(b, document.createTextNode(" at " + (d/1000).toFixed(2) + " km, "
    + (Math.abs(gr) < 0.5 ? "flat" : Math.abs(gr).toFixed(1) + "% " + (gr > 0 ? "up" : "down"))));
  tip.hidden = false;
  const tw = tip.offsetWidth;
  tip.style.left = clamp(px - tw/2, 4, W - tw - 4) + "px";
}
function setHover(d){
  if (!profScale) return;
  hover = {route: profScale.rt.id, d: clamp(d, 0, profScale.rt.dist)};
  drawCursor(hover.d); renderHover();
}
function clearHover(){
  hover = null;
  const g = document.getElementById("profCursor");
  if (g) g.innerHTML = "";
  document.getElementById("profTip").hidden = true;
  renderHover();
}
/* the map's mirror of the profile pointer */
function renderHover(){
  const g = document.getElementById("gHover");
  if (!hover || !course){ g.innerHTML = ""; return; }
  const p = map.project(posAt(routeById(hover.route), hover.d));
  g.innerHTML = '<circle class="hov" cx="'+p.x.toFixed(1)+'" cy="'+p.y.toFixed(1)+'" r="7"></circle>';
}
const distFromEvent = e => {
  const r = document.getElementById("profSvg").getBoundingClientRect();
  return (e.clientX - r.left - profScale.P.l) / profScale.iw * profScale.rt.dist;
};

function initProfile(){
  const svg = document.getElementById("profSvg");
  svg.addEventListener("pointermove", e => { if (profScale) setHover(distFromEvent(e)); });
  svg.addEventListener("pointerleave", e => { if (e.pointerType === "mouse") clearHover(); });
  svg.addEventListener("click", e => {
    if (!profScale) return;
    const d = clamp(distFromEvent(e), 0, profScale.rt.dist);
    setHover(d);
    pin = {route: profScale.rt.id, d}; renderAll(); openPasses(pin);
  });
  svg.addEventListener("keydown", e => {
    if (!profScale) return;
    const rt = profScale.rt, step = rt.dist / (e.shiftKey ? 20 : 100);
    const cur = hover ? hover.d : pin ? (alongRoute(rt, pin.route, pin.d) ?? rt.dist/2) : rt.dist/2;
    if (e.key === "ArrowRight"){ setHover(cur + step); e.preventDefault(); }
    else if (e.key === "ArrowLeft"){ setHover(cur - step); e.preventDefault(); }
    else if (e.key === "Home"){ setHover(0); e.preventDefault(); }
    else if (e.key === "End"){ setHover(rt.dist); e.preventDefault(); }
    else if (e.key === "Enter" && hover){ pin = {route: rt.id, d: hover.d}; renderAll(); openPasses(pin); }
  });
  svg.addEventListener("focus", () => { if (profScale && !hover) setHover(profScale.rt.dist/2); });
  svg.addEventListener("blur", clearHover);
  document.getElementById("profClose").addEventListener("click", () => { ui.profile = false; saveUi(); renderChrome(); });
  /* the chart is drawn at its real pixel size, so redraw when that changes */
  let rq = null;
  new ResizeObserver(() => { cancelAnimationFrame(rq); rq = requestAnimationFrame(renderProfile); })
    .observe(document.getElementById("profBody"));
}

/* ---------- heights for a GPX that has none - only when asked, since it sends the route away ---------- */
async function lookupElevation(rt, btn){
  btn.disabled = true; btn.textContent = "Looking up heights…";
  try{
    const n = clamp(Math.round(rt.dist / 50), 40, 400), pts = [];
    for (let i = 0; i <= n; i++) pts.push(posAt(rt, rt.dist * i / n));
    const out = [];
    for (let i = 0; i < pts.length; i += 100){
      const c = pts.slice(i, i + 100);
      const res = await fetch("https://api.open-meteo.com/v1/elevation?latitude=" + c.map(p => p[1].toFixed(5)).join(",")
        + "&longitude=" + c.map(p => p[0].toFixed(5)).join(","));
      if (!res.ok) throw new Error();
      const j = await res.json();
      if (!Array.isArray(j.elevation) || j.elevation.length !== c.length) throw new Error();
      out.push(...j.elevation);
    }
    updateRoute(rt.id, {ele: smoothEle(out.map(Number), smoothHalf(rt.dist / n))});
  }catch(e){
    btn.disabled = false; btn.textContent = "Couldn’t reach the height service. Try again";
  }
}
