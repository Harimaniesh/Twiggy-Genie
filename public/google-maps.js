/**
 * Advanced Real Google Maps Platform Module.
 * Supports:
 *   - Google Maps JavaScript API (roadmap, satellite, terrain, traffic, street view)
 *   - Google Places Autocomplete
 *   - Google Geocoding API (via /api/maps/geocode)
 *   - Google Routes API v2 (via /api/maps/route) with >75m smart recalculation
 *   - Persistent live tracking controller (never recreates the map on GPS ticks!)
 *   - Real device GPS accuracy circle
 *
 * ZERO dummy maps, ZERO fake GPS coordinates, ZERO simulated agent movement.
 */

let sdkPromise = null;

export function loadGoogleMapsSdk(browserKey) {
  if (!browserKey) return Promise.reject(new Error("GOOGLE_MAPS_API_KEY is not configured."));
  if (window.google?.maps?.places) return Promise.resolve(window.google.maps);
  if (sdkPromise) return sdkPromise;

  sdkPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(browserKey)}&libraries=places&v=weekly`;
    script.async = true;
    script.defer = true;
    script.onload = () => {
      if (window.google?.maps) resolve(window.google.maps);
      else reject(new Error("Google Maps SDK failed to initialize."));
    };
    script.onerror = () => {
      sdkPromise = null;
      reject(new Error("Failed to load Google Maps JavaScript API. Check key restrictions & billing."));
    };
    document.head.appendChild(script);
  });
  return sdkPromise;
}

function decodePolyline(encoded) {
  const pts = [];
  let index = 0, lat = 0, lng = 0;
  while (index < encoded.length) {
    let b, shift = 0, result = 0;
    do { b = encoded.charCodeAt(index++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
    lat += result & 1 ? ~(result >> 1) : result >> 1;
    shift = 0; result = 0;
    do { b = encoded.charCodeAt(index++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
    lng += result & 1 ? ~(result >> 1) : result >> 1;
    pts.push({ lat: lat / 1e5, lng: lng / 1e5 });
  }
  return pts;
}

function haversineMeters(lat1, lng1, lat2, lng2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function buildConfigNotice(container, message, coords) {
  container.replaceChildren();
  const box = document.createElement("div");
  box.className = "gmaps-notice";
  const title = document.createElement("strong");
  title.textContent = "Google Maps API Key Required";
  const body = document.createElement("div");
  body.className = "muted";
  body.style.marginTop = "4px";
  body.textContent = message;
  box.appendChild(title);
  box.appendChild(body);
  if (coords && Number.isFinite(coords.lat) && Number.isFinite(coords.lng) && coords.lat !== 0) {
    const link = document.createElement("a");
    link.href = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${coords.lat},${coords.lng}`)}`;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.className = "btn btn-ghost btn-sm";
    link.style.marginTop = "8px";
    link.style.textDecoration = "none";
    link.textContent = `Open (${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)}) in Google Maps ↗`;
    box.appendChild(link);
  }
  container.appendChild(box);
}

/**
 * Adds authentic Google Maps-style layer selector:
 * Default Map (roadmap), Satellite, Terrain, Traffic overlay, and Street View.
 * Switching layers NEVER loses markers, destination, or route.
 */
export function attachGoogleMapsLayerControls(map, gmaps, hostWrap, getFocusCoords, toastFn) {
  const trafficLayer = new gmaps.TrafficLayer();
  let trafficOn = false;
  let streetViewOn = false;
  const svService = new gmaps.StreetViewService();

  const bar = document.createElement("div");
  bar.className = "gmaps-layer-bar";

  const makeBtn = (label, onClick, active = false) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `gmaps-layer-btn${active ? " active" : ""}`;
    btn.textContent = label;
    btn.addEventListener("click", onClick);
    return btn;
  };

  const baseBtns = {};
  const setBase = (typeId) => {
    map.setMapTypeId(typeId);
    map.getStreetView()?.setVisible(false);
    streetViewOn = false;
    Object.entries(baseBtns).forEach(([k, b]) => b.classList.toggle("active", k === typeId));
    svBtn.classList.remove("active");
  };

  baseBtns.roadmap = makeBtn("Map", () => setBase("roadmap"), true);
  baseBtns.satellite = makeBtn("Satellite", () => setBase("satellite"));
  baseBtns.terrain = makeBtn("Terrain", () => setBase("terrain"));

  const trafficBtn = makeBtn("Traffic", () => {
    trafficOn = !trafficOn;
    trafficLayer.setMap(trafficOn ? map : null);
    trafficBtn.classList.toggle("active", trafficOn);
  });

  const svBtn = makeBtn("Street View", () => {
    const pano = map.getStreetView();
    if (streetViewOn) {
      pano.setVisible(false);
      streetViewOn = false;
      svBtn.classList.remove("active");
      return;
    }
    const coords = getFocusCoords() || { lat: map.getCenter().lat(), lng: map.getCenter().lng() };
    svService.getPanorama({ location: coords, radius: 120 }, (data, status) => {
      if (status === "OK" && data?.location?.latLng) {
        pano.setPosition(data.location.latLng);
        pano.setVisible(true);
        streetViewOn = true;
        svBtn.classList.add("active");
      } else {
        toastFn?.("Street View imagery is not available at this exact spot.", "warn");
      }
    });
  });

  const myLocBtn = makeBtn("◎ My Location", () => {
    if (!navigator.geolocation) {
      toastFn?.("GPS is not supported in this browser.", "warn");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const pt = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        map.panTo(pt);
        map.setZoom(17);
      },
      (err) => toastFn?.(err.code === 1 ? "Location permission denied." : "Unable to read GPS.", "warn"),
      { enableHighAccuracy: true, timeout: 10000 }
    );
  });

  bar.append(baseBtns.roadmap, baseBtns.satellite, baseBtns.terrain, trafficBtn, svBtn, myLocBtn);
  hostWrap.appendChild(bar);
}

/**
 * Mounts Checkout Google Map with Places Autocomplete, Draggable Marker,
 * Accuracy Circle, Layer Selector, and NO hardcoded customer default location.
 */
export async function mountCheckoutGoogleMap({
  mapEl,
  searchInputEl,
  mapsConfig,
  initialLat,
  initialLng,
  initialAccuracyM,
  onLocationPicked,
  toastFn,
}) {
  if (!mapsConfig?.configured || !mapsConfig?.browserKey) {
    buildConfigNotice(
      mapEl,
      mapsConfig?.missingMessage ||
        "Add GOOGLE_MAPS_API_KEY in .env (enable Maps JS API, Places API (New), Geocoding API, and Routes API) and restart. Real device GPS and address confirmation remain active.",
      initialLat && initialLng ? { lat: initialLat, lng: initialLng } : null
    );
    return null;
  }

  try {
    const gmaps = await loadGoogleMapsSdk(mapsConfig.browserKey);
    const hasInitial = Number.isFinite(initialLat) && Number.isFinite(initialLng) && initialLat !== 0;
    const center = hasInitial ? { lat: initialLat, lng: initialLng } : { lat: 20.5937, lng: 78.9629 }; // India overview only until real GPS/search

    mapEl.replaceChildren();
    const mapCanvas = document.createElement("div");
    mapCanvas.style.width = "100%";
    mapCanvas.style.height = "100%";
    mapEl.appendChild(mapCanvas);

    const map = new gmaps.Map(mapCanvas, {
      center,
      zoom: hasInitial ? 16 : 5,
      mapTypeId: "roadmap",
      zoomControl: true,
      fullscreenControl: true,
      streetViewControl: true,
      mapTypeControl: false,
      scaleControl: true,
    });

    const marker = new gmaps.Marker({
      position: hasInitial ? center : null,
      map: hasInitial ? map : null,
      draggable: true,
      title: "Drag to adjust delivery location",
    });

    let accCircle = null;
    const updateAccuracyCircle = (lat, lng, accM) => {
      if (accCircle) accCircle.setMap(null);
      if (Number.isFinite(accM) && accM > 0) {
        accCircle = new gmaps.Circle({
          map,
          center: { lat, lng },
          radius: Math.min(accM, 2500),
          fillColor: "#1d4ed8",
          fillOpacity: 0.12,
          strokeColor: "#1d4ed8",
          strokeOpacity: 0.45,
          strokeWeight: 1.5,
        });
      }
    };
    if (hasInitial && initialAccuracyM) updateAccuracyCircle(initialLat, initialLng, initialAccuracyM);

    attachGoogleMapsLayerControls(
      map,
      gmaps,
      mapEl,
      () => (marker.getPosition() ? { lat: marker.getPosition().lat(), lng: marker.getPosition().lng() } : null),
      toastFn
    );

    const emit = (lat, lng, method, place = null) => {
      onLocationPicked({ lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)), method, place });
    };

    marker.addListener("dragend", () => {
      const p = marker.getPosition();
      if (p) emit(p.lat(), p.lng(), "Manual");
    });

    map.addListener("click", (ev) => {
      if (!ev.latLng) return;
      marker.setPosition(ev.latLng);
      marker.setMap(map);
      map.panTo(ev.latLng);
      emit(ev.latLng.lat(), ev.latLng.lng(), "Manual");
    });

    if (searchInputEl && gmaps.places?.Autocomplete) {
      const ac = new gmaps.places.Autocomplete(searchInputEl, {
        componentRestrictions: { country: "in" },
        fields: ["geometry", "formatted_address", "address_components", "name"],
      });
      ac.addListener("place_changed", () => {
        const place = ac.getPlace();
        if (!place?.geometry?.location) return;
        const lat = place.geometry.location.lat();
        const lng = place.geometry.location.lng();
        marker.setPosition({ lat, lng });
        marker.setMap(map);
        map.panTo({ lat, lng });
        map.setZoom(17);
        emit(lat, lng, "Search", place);
      });
    }

    return {
      setMarker(lat, lng, zoom = 17, accM = null) {
        marker.setPosition({ lat, lng });
        marker.setMap(map);
        map.panTo({ lat, lng });
        map.setZoom(zoom);
        updateAccuracyCircle(lat, lng, accM);
      },
    };
  } catch (err) {
    buildConfigNotice(mapEl, err.message, null);
    return null;
  }
}

/**
 * Persistent Live Order Tracking Controller.
 * Creates the Google Map ONCE and updates markers + Routes API polyline efficiently in place
 * whenever new real GPS coordinates arrive (only recalculates route if agent moved > 75m).
 */
export async function createLiveTrackingMapController({
  mapEl,
  initialOrder,
  mapsConfig,
  api,
  onRouteInfo,
  toastFn,
}) {
  const destLat = initialOrder.deliveryLocation?.lat ?? initialOrder.destLat ?? 0;
  const destLng = initialOrder.deliveryLocation?.lng ?? initialOrder.destLng ?? 0;

  if (!mapsConfig?.configured || !mapsConfig?.browserKey) {
    buildConfigNotice(
      mapEl,
      "Set GOOGLE_MAPS_API_KEY in .env (enable Maps JavaScript API, Places API (New), Geocoding API, and Routes API) for live Google Maps tracking, layers, Street View & real-time Routes.",
      initialOrder.hasLiveAgentGps
        ? { lat: initialOrder.agentLat, lng: initialOrder.agentLng }
        : { lat: destLat, lng: destLng }
    );
    return { update: () => {}, destroy: () => {} };
  }

  const gmaps = await loadGoogleMapsSdk(mapsConfig.browserKey);
  mapEl.replaceChildren();
  const canvas = document.createElement("div");
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  mapEl.appendChild(canvas);

  const center =
    initialOrder.hasLiveAgentGps && initialOrder.agentLat && initialOrder.agentLng
      ? { lat: initialOrder.agentLat, lng: initialOrder.agentLng }
      : { lat: destLat || 20.5937, lng: destLng || 78.9629 };

  const map = new gmaps.Map(canvas, {
    center,
    zoom: destLat ? 15 : 5,
    mapTypeId: "roadmap",
    zoomControl: true,
    fullscreenControl: true,
    streetViewControl: true,
    mapTypeControl: false,
    scaleControl: true,
  });

  const destMarker = destLat && destLng
    ? new gmaps.Marker({ position: { lat: destLat, lng: destLng }, map, label: "D", title: "Confirmed Delivery Destination" })
    : null;
  const kitchenMarker = initialOrder.restLat && initialOrder.restLng
    ? new gmaps.Marker({ position: { lat: initialOrder.restLat, lng: initialOrder.restLng }, map, label: "K", title: initialOrder.restaurantName })
    : null;
  const agentMarker = new gmaps.Marker({ map: null, label: "A", title: initialOrder.agent?.name || "Delivery Partner" });
  const routeLine = new gmaps.Polyline({ map, strokeColor: "#0c831f", strokeWeight: 5, strokeOpacity: 0.9 });

  attachGoogleMapsLayerControls(
    map,
    gmaps,
    mapEl,
    () => (agentMarker.getMap() && agentMarker.getPosition() ? { lat: agentMarker.getPosition().lat(), lng: agentMarker.getPosition().lng() } : { lat: destLat, lng: destLng }),
    toastFn
  );

  let lastRouteLat = null;
  let lastRouteLng = null;

  const update = async (order) => {
    const dLat = order.deliveryLocation?.lat ?? order.destLat ?? 0;
    const dLng = order.deliveryLocation?.lng ?? order.destLng ?? 0;
    if (!order.trackingActive) {
      routeLine.setPath([]);
    }
    if (order.hasLiveAgentGps && order.agentLat && order.agentLng) {
      const pos = { lat: order.agentLat, lng: order.agentLng };
      agentMarker.setPosition(pos);
      if (!agentMarker.getMap()) agentMarker.setMap(map);

      const movedEnough =
        lastRouteLat === null ||
        haversineMeters(lastRouteLat, lastRouteLng, pos.lat, pos.lng) >= 75;

      if (order.trackingActive && dLat && dLng && movedEnough) {
        lastRouteLat = pos.lat;
        lastRouteLng = pos.lng;
        try {
          const r = await api("/api/maps/route", {
            method: "POST",
            body: { originLat: pos.lat, originLng: pos.lng, destLat: dLat, destLng: dLng },
          });
          if (r.ok && r.encodedPolyline) {
            routeLine.setPath(decodePolyline(r.encodedPolyline));
            onRouteInfo?.({ distanceKm: r.distanceKm, etaMin: r.etaMin });
          }
        } catch {
          // ignore transient route error
        }
      }
    }
  };

  const bounds = new gmaps.LatLngBounds();
  if (destMarker?.getPosition()) bounds.extend(destMarker.getPosition());
  if (kitchenMarker?.getPosition()) bounds.extend(kitchenMarker.getPosition());
  if (!bounds.isEmpty()) map.fitBounds(bounds, 56);
  await update(initialOrder);

  return {
    update,
    destroy: () => {
      routeLine.setMap(null);
      agentMarker.setMap(null);
    },
  };
}

export async function mountLiveOrderGoogleMap({ mapEl, order, mapsConfig, api, onRouteInfo }) {
  return createLiveTrackingMapController({ mapEl, initialOrder: order, mapsConfig, api, onRouteInfo });
}

export async function mountAdminOrderGoogleMap({ mapEl, lat, lng, label, mapsConfig }) {
  if (!mapsConfig?.configured || !mapsConfig?.browserKey) {
    buildConfigNotice(mapEl, "Configure GOOGLE_MAPS_API_KEY in .env to view order pins on embedded Google Maps.", { lat, lng });
    return null;
  }
  try {
    const gmaps = await loadGoogleMapsSdk(mapsConfig.browserKey);
    const pos = { lat, lng };
    const map = new gmaps.Map(mapEl, { center: pos, zoom: 16, streetViewControl: true, fullscreenControl: true, mapTypeControl: false });
    new gmaps.Marker({ position: pos, map, title: label || "Confirmed Delivery Location" });
    attachGoogleMapsLayerControls(map, gmaps, mapEl, () => pos);
    return map;
  } catch (err) {
    buildConfigNotice(mapEl, err.message, { lat, lng });
    return null;
  }
}
