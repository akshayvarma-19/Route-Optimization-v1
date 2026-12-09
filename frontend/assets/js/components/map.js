/* ============================================================================
   map.js — one reusable OpenStreetMap component, used by three views:
     · Branch Admin → Overview        (branch delivery locations + runs)
     · Branch Admin → Live Tracking   (driver positions, destinations, routes)
     · Driver       → My Route        (own stops, in the backend's sequence)

   Leaflet 1.9.4 + OpenStreetMap raster tiles. No Google, no API key, no token.
   React Leaflet is not used: this project is plain ES5-style JavaScript with no
   build step, so the vanilla Leaflet API is the compatible choice.

   It draws what it is given and nothing else: no sequencing, no distance maths,
   no optimisation. Stop order, coordinates and driver positions all come from
   the payload. Route lines join the stops in the order supplied — they are not
   road geometry; real driving geometry comes from the backend (OSRM / ORS) and
   can be handed in as `geometry` on a route without touching this file.

   RouteMap(container, opts).render({ depot, routes, drivers, focus })
     routes  [{ id, stops:[{order_id, lat, lng, seq, status, area}], geometry? }]
     drivers [{ id, name, lat, lng, at, source }]
   ========================================================================== */
window.RouteMap = function (container, opts) {
  "use strict";
  opts = opts || {};

  /* Leaflet is loaded from a CDN. If it did not arrive — offline laptop, blocked
     network, a proxy in the way — say so in the map's own box instead of
     leaving an empty rectangle, and hand back a no-op so the rest of the page
     keeps working. To remove the dependency entirely, drop leaflet.js and
     leaflet.css into assets/vendor/leaflet/ and point the two tags at them. */
  if (!window.L) {
    container.innerHTML =
      '<div class="empty" style="padding:28px 18px"><b>The map could not load</b>' +
      'Leaflet did not download. Check the connection, or host leaflet.js and leaflet.css ' +
      'in assets/vendor/leaflet/ and update the two tags on this page. Everything else on ' +
      'this screen still works.</div>';
    const noop = function () { return api; };
    const api = { render: noop, fit: noop, centreOn: noop, zoom: noop, openStop: noop,
                  leaflet: null, get model() { return null; } };
    return api;
  }

  const DONE = ["delivered", "failed"];
  const css = n => getComputedStyle(document.body).getPropertyValue(n).trim();

  const map = L.map(container, {
    zoomControl: true,
    scrollWheelZoom: opts.interactive !== false,
    dragging: opts.interactive !== false,
    attributionControl: true,
    minZoom: 3,
    maxZoom: 19
  }).setView([13.0827, 80.2707], 11);   /* replaced by fitBounds on first render */

  /* OpenStreetMap's standard tiles. Attribution is required by the licence and
     by the tile usage policy; do not remove it. Heavy or automated tile use
     belongs on your own tile server or a commercial provider. */
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
    crossOrigin: true
  }).addTo(map);

  const layers = {
    routes: L.layerGroup().addTo(map),
    stops: L.layerGroup().addTo(map),
    drivers: L.layerGroup().addTo(map),
    depot: L.layerGroup().addTo(map)
  };

  let last = null, fitted = false, touched = false;
  map.on("zoomstart dragstart", () => { touched = true; });

  /* ------------------------------------------------------------- icons -- */
  function stopIcon(stop, dim) {
    const state = DONE.includes(stop.status) ? "done" : (stop.status === "in_transit" ? "now" : "");
    return L.divIcon({
      className: "",
      html: '<span class="mk-stop ' + state + (dim ? " dim" : "") + '">' + (stop.seq || "") + '</span>',
      iconSize: [22, 22], iconAnchor: [11, 11]
    });
  }
  function driverIcon(d, selected) {
    return L.divIcon({
      className: "",
      html: '<span class="mk-driver' + (selected ? " sel" : "") + '">' +
            UI.esc((d.name || "D").charAt(0)) + '</span>',
      iconSize: [30, 30], iconAnchor: [15, 15]
    });
  }
  const depotIcon = L.divIcon({
    className: "", html: '<span class="mk-depot" title="Depot"></span>',
    iconSize: [18, 18], iconAnchor: [9, 9]
  });

  /* -------------------------------------------------------------- draw -- */
  function render(model) {
    last = model || {};
    Object.keys(layers).forEach(k => layers[k].clearLayers());
    const bounds = [];
    const focus = last.focus || null;

    (last.routes || []).forEach(r => {
      const pts = (r.geometry || [])
        .concat(r.geometry ? [] : (last.depot ? [[last.depot.lat, last.depot.lng]] : [])
          .concat(r.stops.filter(s => s.lat && s.lng).map(s => [s.lat, s.lng]))
          .concat(last.depot ? [[last.depot.lat, last.depot.lng]] : []));
      if (pts.length < 2) return;
      const dim = focus && focus !== r.id;
      L.polyline(pts, {
        color: focus === r.id ? css("--accent") : css("--blue"),
        weight: focus === r.id ? 5 : 3,
        opacity: dim ? 0.18 : (focus === r.id ? 0.95 : 0.55),
        lineJoin: "round", lineCap: "round"
      }).addTo(layers.routes);
    });

    (last.routes || []).forEach(r => {
      const dim = focus && focus !== r.id;
      r.stops.forEach(s => {
        if (!s.lat || !s.lng) return;
        bounds.push([s.lat, s.lng]);
        const mk = L.marker([s.lat, s.lng], {
          icon: stopIcon(s, dim), keyboard: true,
          title: (s.area || s.order_id || "") + (s.seq ? " · stop " + s.seq : "")
        }).addTo(layers.stops);
        const html = opts.stopPopup ? opts.stopPopup(s, r) : defaultStopPopup(s);
        if (html) mk.bindPopup(html, { closeButton: true });
        mk.on("click", () => { if (opts.onStop) opts.onStop(s.order_id, r.id); });
      });
    });

    (last.drivers || []).forEach(d => {
      if (!d.lat || !d.lng) return;
      bounds.push([d.lat, d.lng]);
      const mk = L.marker([d.lat, d.lng], {
        icon: driverIcon(d, focus === d.id), zIndexOffset: 500, title: d.name || d.id
      }).addTo(layers.drivers);
      const html = opts.driverPopup ? opts.driverPopup(d) : defaultDriverPopup(d);
      if (html) mk.bindPopup(html);
      mk.on("click", () => { if (opts.onDriver) opts.onDriver(d.id); });
    });

    if (last.depot && last.depot.lat) {
      bounds.push([last.depot.lat, last.depot.lng]);
      L.marker([last.depot.lat, last.depot.lng], { icon: depotIcon, zIndexOffset: 400 })
        .bindPopup('<b>' + UI.esc(last.depot.name || "Depot") + '</b>' +
                   (last.depot.address ? '<br><span class="pop-sub">' + UI.esc(last.depot.address) + '</span>' : ''))
        .addTo(layers.depot);
    }

    /* A branch with no orders and no positioned driver still has a depot: show
       it, and say plainly that there is nothing else to plot. */
    if (container._hint) { container._hint.remove(); container._hint = null; }
    const plotted = (last.routes || []).reduce((n, r) => n + r.stops.filter(s => s.lat).length, 0) +
                    (last.drivers || []).filter(d => d.lat).length;
    if (!plotted) {
      const hint = document.createElement("div");
      hint.className = "maphint";
      hint.textContent = last.emptyNote || "Nothing to plot here yet";
      container.appendChild(hint);
      container._hint = hint;
    }

    if (bounds.length && (!fitted || !touched)) {
      map.fitBounds(bounds, { padding: [28, 28], maxZoom: plotted ? 15 : 12 });
      fitted = true;
    }
    setTimeout(() => map.invalidateSize(), 60);
  }

  function defaultStopPopup(s) {
    return '<b>' + UI.esc(s.area || s.order_id || "Stop") + '</b>' +
      '<br><span class="pop-sub">' + UI.esc(s.order_id || "") +
      (s.seq ? " · stop " + s.seq : "") + '</span>' +
      (s.status ? '<br>' + UI.chip(s.status) : "") +
      (s.eta ? '<br><span class="pop-sub">ETA ' + UI.esc(s.eta) + '</span>' : "");
  }
  function defaultDriverPopup(d) {
    return '<b>' + UI.esc(d.name || d.id) + '</b><span class="pop-sub"><br>' + UI.esc(d.id) + '</span>' +
      (d.at ? '<br><span class="pop-sub">position recorded ' + UI.esc(d.at) +
              (d.source === "mock" ? ' · mock, not GPS' : '') + '</span>'
            : '<br><span class="pop-sub">no position reported</span>');
  }

  /* -------------------------------------------------------- navigation -- */
  function fit() {
    touched = false;
    if (last) render(last);
  }
  function centreOn(p, zoom) {
    if (!p || !p.lat) return;
    map.setView([p.lat, p.lng], zoom || 14, { animate: true });
    touched = true;
  }
  function openStop(orderId) {
    layers.stops.eachLayer(m => {
      if (m.options.title && m.options.title.indexOf(orderId) >= 0) m.openPopup();
    });
  }
  const zoomBy = f => map.setZoom(map.getZoom() + (f > 1 ? 1 : -1));

  window.addEventListener("resize", () => map.invalidateSize());

  return { render, fit, centreOn, zoom: zoomBy, openStop, leaflet: map,
           get model() { return last; } };
};
