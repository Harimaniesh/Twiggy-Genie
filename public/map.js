/**
 * Zero-dependency, strict-CSP-safe Interactive SVG City Map.
 * Uses document.createElementNS only (never innerHTML) so it is 100% XSS-immune
 * and works offline with no external API key or third-party tile CDN required.
 */

const SVG_NS = "http://www.w3.org/2000/svg";

function svgEl(tag, attrs = {}, parent = null) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== null && v !== undefined) el.setAttribute(k, String(v));
  }
  if (parent) parent.appendChild(el);
  return el;
}

function makeProjector(points, width, height, pad = 54) {
  const lats = points.map((p) => Number(p.lat)).filter((n) => Number.isFinite(n) && n !== 0);
  const lngs = points.map((p) => Number(p.lng)).filter((n) => Number.isFinite(n) && n !== 0);
  let minLat = lats.length ? Math.min(...lats) : 12.95;
  let maxLat = lats.length ? Math.max(...lats) : 12.99;
  let minLng = lngs.length ? Math.min(...lngs) : 77.57;
  let maxLng = lngs.length ? Math.max(...lngs) : 77.62;

  const latSpan = Math.max(0.025, maxLat - minLat);
  const lngSpan = Math.max(0.025, maxLng - minLng);
  const latMid = (minLat + maxLat) / 2;
  const lngMid = (minLng + maxLng) / 2;
  minLat = latMid - latSpan * 0.72;
  maxLat = latMid + latSpan * 0.72;
  minLng = lngMid - lngSpan * 0.72;
  maxLng = lngMid + lngSpan * 0.72;

  const innerW = width - pad * 2;
  const innerH = height - pad * 2;

  const project = (lat, lng) => ({
    x: pad + ((lng - minLng) / (maxLng - minLng)) * innerW,
    y: pad + (1 - (lat - minLat) / (maxLat - minLat)) * innerH,
  });

  const unproject = (x, y) => ({
    lng: Number((minLng + ((x - pad) / innerW) * (maxLng - minLng)).toFixed(6)),
    lat: Number((maxLat - ((y - pad) / innerH) * (maxLat - minLat)).toFixed(6)),
  });

  return { project, unproject };
}

function drawCityBackdrop(svg, width, height) {
  svgEl("rect", { x: 0, y: 0, width, height, rx: 14, fill: "#eef2ee" }, svg);

  // Subtle green park patches & water body
  svgEl("rect", { x: width * 0.06, y: height * 0.1, width: width * 0.19, height: height * 0.25, rx: 18, fill: "#d9ebd7" }, svg);
  svgEl("rect", { x: width * 0.72, y: height * 0.58, width: width * 0.21, height: height * 0.28, rx: 22, fill: "#d9ebd7" }, svg);
  svgEl("path", { d: `M 0 ${height * 0.82} Q ${width * 0.3} ${height * 0.72} ${width * 0.52} ${height * 0.88} T ${width} ${height * 0.76} L ${width} ${height} L 0 ${height} Z`, fill: "#d9eaf7", opacity: "0.75" }, svg);

  // Street grid
  for (let i = 1; i < 8; i++) {
    const x = (width / 8) * i;
    svgEl("line", { x1: x, y1: 0, x2: x, y2: height, stroke: "#ffffff", "stroke-width": i % 2 === 0 ? 5 : 2.5 }, svg);
  }
  for (let j = 1; j < 6; j++) {
    const y = (height / 6) * j;
    svgEl("line", { x1: 0, y1: y, x2: width, y2: y, stroke: "#ffffff", "stroke-width": j % 2 === 0 ? 5 : 2.5 }, svg);
  }
  // Diagonal arterial road
  svgEl("line", { x1: 0, y1: height * 0.65, x2: width, y2: height * 0.22, stroke: "#fdf8e6", "stroke-width": 7 }, svg);
  svgEl("line", { x1: 0, y1: height * 0.65, x2: width, y2: height * 0.22, stroke: "#e5dec8", "stroke-width": 1, "stroke-dasharray": "6 6" }, svg);
}

function drawPin(svg, x, y, color, label, sub = "") {
  const g = svgEl("g", {}, svg);
  svgEl("circle", { cx: x, cy: y, r: 16, fill: color, opacity: "0.18" }, g);
  svgEl("circle", { cx: x, cy: y, r: 9, fill: color, stroke: "#ffffff", "stroke-width": 2.5 }, g);
  const pillW = Math.max(66, label.length * 6.5 + 14);
  svgEl("rect", {
    x: Math.max(4, Math.min(x - pillW / 2, Number(svg.getAttribute("data-w")) - pillW - 4)),
    y: y - 34,
    width: pillW,
    height: 19,
    rx: 9,
    fill: "#1c1917",
    opacity: "0.88",
  }, g);
  const t = svgEl("text", {
    x: Math.max(4, Math.min(x - pillW / 2, Number(svg.getAttribute("data-w")) - pillW - 4)) + pillW / 2,
    y: y - 21,
    "text-anchor": "middle",
    fill: "#ffffff",
    "font-size": "10",
    "font-weight": "700",
  }, g);
  t.textContent = label;
  if (sub) {
    const s = svgEl("text", { x, y: y + 23, "text-anchor": "middle", fill: "#4b4640", "font-size": "9", "font-weight": "700" }, g);
    s.textContent = sub;
  }
}

/**
 * Interactive Live Order Tracking Map (Restaurant -> Animated Agent -> Customer Destination).
 */
export function createLiveOrderMap(order, userDeviceCoords = null, openLabel = "Open in Google Maps ↗") {
  const wrap = document.createElement("div");
  wrap.className = "live-map-card";

  const width = 620;
  const height = 220;
  const restPt = { lat: order.restLat || 12.9716, lng: order.restLng || 77.5946 };
  const destPt = { lat: order.destLat || restPt.lat + 0.015, lng: order.destLng || restPt.lng + 0.018 };
  const agentPt = { lat: order.agentLat || restPt.lat, lng: order.agentLng || restPt.lng };

  const allPts = [restPt, destPt, agentPt];
  if (userDeviceCoords) allPts.push(userDeviceCoords);
  const { project } = makeProjector(allPts, width, height);

  const svg = svgEl("svg", {
    viewBox: `0 0 ${width} ${height}`,
    width: "100%",
    preserveAspectRatio: "xMidYMid meet",
    class: "live-map-svg",
    "data-w": width,
  });

  drawCityBackdrop(svg, width, height);

  const rXY = project(restPt.lat, restPt.lng);
  const dXY = project(destPt.lat, destPt.lng);
  const aXY = project(agentPt.lat, agentPt.lng);

  // Full route line (restaurant -> destination)
  svgEl("line", {
    x1: rXY.x, y1: rXY.y, x2: dXY.x, y2: dXY.y,
    stroke: "#94a3b8", "stroke-width": 4, "stroke-dasharray": "7 6",
  }, svg);

  // Completed segment (restaurant -> delivery agent)
  svgEl("line", {
    x1: rXY.x, y1: rXY.y, x2: aXY.x, y2: aXY.y,
    stroke: "#0c831f", "stroke-width": 4.5, "stroke-linecap": "round",
  }, svg);

  drawPin(svg, rXY.x, rXY.y, "#e23744", "Kitchen");
  drawPin(svg, dXY.x, dXY.y, "#1d4ed8", "Delivery", `${destPt.lat.toFixed(3)}, ${destPt.lng.toFixed(3)}`);

  if (userDeviceCoords) {
    const uXY = project(userDeviceCoords.lat, userDeviceCoords.lng);
    drawPin(svg, uXY.x, uXY.y, "#6d28d9", "Your GPS");
  }

  if (order.status !== "CANCELLED") {
    drawPin(
      svg,
      aXY.x,
      aXY.y,
      "#0c831f",
      order.status === "DELIVERED" ? "Arrived ✓" : (order.agent?.name || "Partner"),
      order.trackingActive ? `ETA ${order.etaMin}m` : ""
    );
  }

  wrap.appendChild(svg);

  const footer = document.createElement("div");
  footer.className = "row-between mt-8";
  const coordsText = document.createElement("span");
  coordsText.className = "muted mono";
  coordsText.textContent = order.trackingActive
    ? `Live GPS: ${agentPt.lat.toFixed(4)}, ${agentPt.lng.toFixed(4)} • ETA ${order.etaMin} mins`
    : `Final GPS: ${destPt.lat.toFixed(4)}, ${destPt.lng.toFixed(4)} • Tracking ended`;

  const gmLink = document.createElement("a");
  gmLink.href = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${agentPt.lat},${agentPt.lng}`)}`;
  gmLink.target = "_blank";
  gmLink.rel = "noopener noreferrer";
  gmLink.className = "btn btn-ghost btn-sm";
  gmLink.style.textDecoration = "none";
  gmLink.textContent = openLabel;

  footer.appendChild(coordsText);
  footer.appendChild(gmLink);
  wrap.appendChild(footer);
  return wrap;
}

/**
 * Click-to-pin GPS Address Picker Map.
 */
export function createAddressPickerMap(centerLat, centerLng, onPick) {
  const width = 520;
  const height = 190;
  const { project, unproject } = makeProjector(
    [
      { lat: centerLat - 0.02, lng: centerLng - 0.02 },
      { lat: centerLat + 0.02, lng: centerLng + 0.02 },
    ],
    width,
    height,
    34
  );
  const svg = svgEl("svg", {
    viewBox: `0 0 ${width} ${height}`,
    width: "100%",
    height: "190",
    class: "live-map-svg",
    style: "cursor:crosshair;",
    "data-w": width,
  });
  drawCityBackdrop(svg, width, height);
  const p = project(centerLat, centerLng);
  drawPin(svg, p.x, p.y, "#e23744", "Drop Pin", `${centerLat.toFixed(4)}, ${centerLng.toFixed(4)}`);

  svg.addEventListener("click", (ev) => {
    const rect = svg.getBoundingClientRect();
    const x = ((ev.clientX - rect.left) / rect.width) * width;
    const y = ((ev.clientY - rect.top) / rect.height) * height;
    const coords = unproject(x, y);
    onPick(coords);
  });

  return svg;
}

/**
 * Admin Fleet Overview Map showing all active delivery orders simultaneously.
 */
export function createAdminFleetMap(orders) {
  const width = 680;
  const height = 240;
  const active = orders.filter((o) => o.trackingActive);
  const pts = active.flatMap((o) => [
    { lat: o.restLat, lng: o.restLng },
    { lat: o.agentLat, lng: o.agentLng },
    { lat: o.destLat, lng: o.destLng },
  ]);
  const { project } = makeProjector(pts.length ? pts : [{ lat: 12.9716, lng: 77.5946 }], width, height);
  const svg = svgEl("svg", {
    viewBox: `0 0 ${width} ${height}`,
    width: "100%",
    height: "240",
    class: "live-map-svg",
    "data-w": width,
  });
  drawCityBackdrop(svg, width, height);
  for (const o of active) {
    const r = project(o.restLat, o.restLng);
    const a = project(o.agentLat, o.agentLng);
    const d = project(o.destLat, o.destLng);
    svgEl("line", { x1: r.x, y1: r.y, x2: d.x, y2: d.y, stroke: "#94a3b8", "stroke-width": 2.5, "stroke-dasharray": "5 5" }, svg);
    drawPin(svg, a.x, a.y, "#0c831f", `#${o.orderId.slice(0, 4)}`, `${o.etaMin}m`);
  }
  if (!active.length) {
    const t = svgEl("text", { x: width / 2, y: height / 2, "text-anchor": "middle", fill: "#6b655e", "font-size": "13", "font-weight": "700" }, svg);
    t.textContent = "No active deliveries on the road right now.";
  }
  return svg;
}
