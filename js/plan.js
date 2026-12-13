/* ---------- my plan ----------
   Spots on the course where the spectator means to be, and when. A spot is
   stored like a runner position - a route and metres along it - so who passes and
   when is always worked out live from the runners' current goals and actuals.
   Runners on other routes count too wherever their route comes through the spot.
   Loaded before app.js; everything here runs only once app.js is up. */

const PKEY = "rs.plan.v1";
let plan = [], selectedSpot = null, tab = "runners";

function loadPlan(){
  try{
    const d = JSON.parse(localStorage.getItem(PKEY) || "null");
    if (d && Array.isArray(d.spots)) return d.spots.map(normaliseSpot).filter(Boolean);
  }catch(e){}
  return [];
}
function savePlan(){
  try{ localStorage.setItem(PKEY, JSON.stringify({spots: plan})); }catch(e){}
}
/* stored spots are untrusted input - rebuild them field by field */
function normaliseSpot(s){
  const d = Number(s && s.d), time = Number(s && s.time);
  if (!isFinite(d) || d < 0 || d > 400000 || !isFinite(time) || time < 0 || time >= 1440) return null;
  return { id: String(s.id || ("p" + Math.round(d))).slice(0, 24), d, time,
           route: /^[\w-]{1,24}$/.test(s.route) ? s.route : "",
           name: String(s.name || "").slice(0, 60) || (d/1000).toFixed(1) + " km",
           note: String(s.note || "").slice(0, 120) };
}
const sortedPlan = () => plan.slice().sort((a,b) => a.time - b.time || a.d - b.d);

/* every runner whose route comes through a point, with their pass time, earliest first */
function passesAt(rt, d){
  const along = new Map(hitsAt(rt, d).map(h => [h.rt.id, h.d]));
  return runners.filter(r => along.has(routeOf(r).id))
    .map(r => ({r, at: timeAtDist(r, along.get(routeOf(r).id))})).sort((a,b) => a.at - b.at);
}
const spotRoute = s => routeById(s.route);
const spotLL = s => posAt(spotRoute(s), s.d);
const spotPasses = s => passesAt(spotRoute(s), s.d);
function listNames(rows){
  const n = rows.map(o => o.r.name.split(/\s+/)[0]);
  return n.length < 3 ? n.join(" and ") : n.slice(0, -1).join(", ") + " and " + n[n.length-1];
}

/* nearest street name, read from the map's own vector tiles - nothing is sent anywhere */
function nearestStreet(ll){
  const kx = 111320*Math.cos(ll[1]*Math.PI/180), ky = 110540;
  let feats = [];
  try{ feats = map.querySourceFeatures("openmaptiles", {sourceLayer:"transportation_name"}); }catch(e){}
  let best = null, bd = 60*60;                  /* within 60 m */
  const NOT_STREETS = ["ferry", "rail", "transit", "aerialway"];
  for (const f of feats){
    const name = f.properties && f.properties.name;
    if (!name || NOT_STREETS.includes(f.properties.class)) continue;
    const g = f.geometry;
    const lines = g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates : [];
    for (const line of lines){
      for (let i = 0; i < line.length - 1; i++){
        const ax = (line[i][0]-ll[0])*kx, ay = (line[i][1]-ll[1])*ky;
        const bx = (line[i+1][0]-ll[0])*kx, by = (line[i+1][1]-ll[1])*ky;
        const dx = bx-ax, dy = by-ay, n2 = dx*dx + dy*dy;
        const u = n2 ? clamp(-(ax*dx + ay*dy)/n2, 0, 1) : 0;
        const ex = ax + u*dx, ey = ay + u*dy, dd = ex*ex + ey*ey;
        if (dd < bd){ bd = dd; best = name; }
      }
    }
  }
  return best;
}

/* ---------- add / edit a spot ---------- */
function passRows(rt, d, arrive){
  const rows = passesAt(rt, d);
  if (!rows.length) return '<div class="empty" style="padding:10px">'+(runners.length ? "None of your runners’ routes come through here." : "Add runners to see who passes here.")+'</div>';
  return '<div class="splits">' + rows.map(o => {
    const miss = arrive != null && o.at < arrive;
    return '<div class="split'+(miss?" past":"")+'">'
      + '<span class="chip" style="width:24px;height:24px;font-size:9.5px;background:'+o.r.colour+'">'+o.r.ini+'</span>'
      + '<span>'+esc(o.r.name)+(miss?' <span class="lbl warn">before you arrive</span>':'')+'</span>'
      + '<b>'+hhmm(o.at)+'</b></div>';
  }).join("") + '</div>';
}
function openSpot(id, hit){
  const s = plan.find(x => x.id === id);
  const isNew = !s;
  const cur = s || { route: hit.route, d: hit.d, time: Math.round(t), note: "",
                     name: nearestStreet(posAt(routeById(hit.route), hit.d)) || (hit.d/1000).toFixed(1) + " km" };
  const rt = spotRoute(cur);
  openModal(
    '<h3>'+(isNew ? "Save this spot" : "Edit spot")+'</h3>'
  + '<p class="sub">'+(multi() ? esc(whereLabel(rt, cur.d)) : (cur.d/1000).toFixed(2)+' km along the course')+'.</p>'
  + '<div class="field"><label for="s-name">Name</label><input id="s-name" value="'+esc(cur.name)+'" autocomplete="off"></div>'
  + '<div class="two">'
    + '<div class="field"><label for="s-time">Be here by</label><input id="s-time" type="time" value="'+hhmm(cur.time)+'"></div>'
    + '<div class="field"><label for="s-note">Note</label><input id="s-note" value="'+esc(cur.note)+'" placeholder="e.g. north side" autocomplete="off"></div>'
  + '</div>'
  + '<div class="field"><label>Who passes, and when</label><div id="s-pass">'+passRows(rt, cur.d, cur.time)+'</div></div>'
  + '<div class="actions"><button class="tbtn" id="s-cancel" style="flex:0 0 auto">Cancel</button>'
    + '<button class="tbtn primary" id="s-save">'+(isNew ? "Save spot" : "Save")+'</button></div>'
  + (isNew ? "" : '<button class="danger" id="s-del">Remove this spot</button>')
  );
  $("#s-time").addEventListener("input", () => {
    const v = parseClock($("#s-time").value);
    $("#s-pass").innerHTML = passRows(rt, cur.d, v);
  });
  $("#s-cancel").addEventListener("click", closeModal);
  if (!isNew) $("#s-del").addEventListener("click", () => {
    plan = plan.filter(x => x.id !== id);
    if (selectedSpot === id) selectedSpot = null;
    savePlan(); closeModal(); setTime(t, live);
  });
  $("#s-save").addEventListener("click", () => {
    const time = parseClock($("#s-time").value);
    if (time == null){ flag("#s-time", "Needs a time"); return; }
    const next = normaliseSpot({ id: isNew ? "p" + Date.now().toString(36) : id, route: cur.route, d: cur.d, time,
                                 name: $("#s-name").value.trim(), note: $("#s-note").value.trim() });
    if (isNew) plan.push(next); else Object.assign(s, next);
    selectedSpot = next.id; pin = null;
    savePlan(); closeModal(); showTab("plan"); setTime(t, live);
  });
}

/* ---------- the plan timeline ---------- */
function spotCard(s, i){
  const rows = spotPasses(s), missed = rows.filter(o => o.at < s.time);
  const km = (s.d/1000).toFixed(1) + " km", rt = spotRoute(s);
  const where = multi() ? '<span class="rtag"><i style="background:'+routeColour(rt)+'"></i>'+esc(rt.name)+'</span> ' + km : km;
  const meta = [s.name === km && !multi() ? "" : where, esc(s.note)].filter(Boolean).join("<br>");     /* the note on a line of its own */
  return '<div class="scard'+(selectedSpot === s.id ? " sel" : "")+'" data-id="'+s.id+'">'
    + '<div class="snum">'+(i+1)+'</div>'
    + '<div><div class="rname">'+esc(s.name)+'</div>'
      + (meta ? '<div class="rmeta">'+meta+'</div>' : '')+'</div>'
    + '<div class="rdist">'+hhmm(s.time)+'<small>be here</small></div>'
    + (rows.length ? '<div class="spass">' + rows.map(o => {
        const miss = o.at < s.time;
        return '<span class="pp'+(miss ? " miss" : "")+'" title="'+esc(o.r.name)+'">'
          + '<i style="background:'+o.r.colour+'">'+o.r.ini+'</i>'+hhmm(o.at)+'</span>';
      }).join("") + '</div>' : '')
    + (missed.length ? '<div class="swarn">You’ll miss '+esc(listNames(missed))+' here</div>' : '')
    + '<button class="sedit" data-edit="'+s.id+'">Edit</button>'
    + '</div>';
}
function renderPlan(){
  const list = $("#plist"), spots = sortedPlan();
  $("#planCount").textContent = spots.length || "";
  if (!spots.length){
    list.innerHTML = '<div class="empty">No spots yet.<br>Tap the course where you want to watch, then <b>Save this spot</b>.</div>';
    return;
  }
  list.innerHTML = spots.map(spotCard).join("");
}

/* numbered pins with the arrival time, in time order */
function renderSpots(){
  if (!course){ $("#gSpots").innerHTML = ""; return; }
  $("#gSpots").innerHTML = sortedPlan().map((s, i) => {
    const p = map.project(spotLL(s));
    if (!inView(p, 40)) return "";
    return '<g class="spot'+(selectedSpot === s.id ? " sel" : "")+'" data-id="'+s.id+'" transform="translate('+p.x.toFixed(1)+','+p.y.toFixed(1)+')">'
      + '<rect class="stag" x="6" y="-9" width="50" height="18" rx="9"></rect>'
      + '<circle class="sdot" r="11"></circle>'
      + '<text class="snumt">'+(i+1)+'</text>'
      + '<text class="stimet" x="33">'+hhmm(s.time)+'</text></g>';
  }).join("");
}

/* pick a spot: turn the dial to it and bring it into view */
function focusSpot(id){
  const s = plan.find(x => x.id === id); if (!s) return;
  selectedSpot = id;
  if (course){
    setFocus(s.route);
    const ll = spotLL(s), p = map.project(ll);
    const w = svgOverlay.clientWidth, h = svgOverlay.clientHeight;
    if (p.x < w*.15 || p.x > w*.85 || p.y < h*.15 || p.y > h*.85) map.easeTo({center: ll, duration: 500});
  }
  timeTouched = true; setTime(s.time);
}

/* ---------- panel tabs ---------- */
function showTab(name){
  tab = name;
  document.querySelectorAll(".tabs button").forEach(b => b.setAttribute("aria-selected", String(b.dataset.tab === name)));
  $("#rlist").hidden = name !== "runners";
  $("#plist").hidden = name !== "plan";
  $("#clearBtn").textContent = name === "plan" ? "Clear plan" : "Reset";
}
