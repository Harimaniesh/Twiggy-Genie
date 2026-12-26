import { h, clear, svgIcon, renderSafeText } from "./dom.js";
import { SUPPORTED_LANGUAGES, translate } from "./i18n.js";
import { mountCheckoutGoogleMap } from "./google-maps.js";
import { renderDedicatedTrackingPage, updateTrackingMapInPlace } from "./tracking-view.js";
import {
  buildMailtoUrl,
  buildWhatsAppUrl,
  renderAddressesView,
  renderAdminDashboardView,
  renderAgentPortalView,
  renderOrderLiveExtras,
} from "./views-extra.js";

const ALLERGENS = ["peanut", "dairy", "gluten", "soy", "egg", "shellfish", "tree_nut"];
const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];
const DIETS = [
  { id: "veg", label: "Pure Veg" },
  { id: "jain", label: "Jain" },
  { id: "eggetarian", label: "Eggetarian" },
  { id: "nonveg", label: "Non-Veg" },
];
const STAGE_LABELS = {
  PLACED: "Placed",
  ACCEPTED: "Confirmed",
  PREPARING: "Cooking",
  OUT_FOR_DELIVERY: "On the Way",
  DELIVERED: "Delivered",
};
const CUISINE_MEDIA = [
  { name: "All", img: "/images/biryani.jpg" },
  { name: "Biryani", img: "/images/biryani.jpg" },
  { name: "South Indian", img: "/images/south-indian.jpg" },
  { name: "North Indian", img: "/images/north-indian.jpg" },
  { name: "Chinese", img: "/images/chinese.jpg" },
  { name: "Street Food", img: "/images/street-food.jpg" },
  { name: "Desserts", img: "/images/desserts.jpg" },
  { name: "Healthy", img: "/images/healthy.jpg" },
  { name: "Seafood", img: "/images/seafood.jpg" },
];
const PAYMENT_METHODS = [
  { id: "UPI", label: "UPI", hint: "GPay / PhonePe" },
  { id: "CARD", label: "Card", hint: "Credit / Debit" },
  { id: "WALLET", label: "Wallet", hint: "Twiggy Pay" },
  { id: "COD", label: "Cash", hint: "Pay on Delivery" },
];
const TICKET_CATEGORIES = [
  "Complaint",
  "Suggestion",
  "General Feedback",
  "Late Delivery",
  "Missing Item",
  "Food Quality",
  "Wrong Order",
  "Allergen Safety Concern",
];

function imgForCuisine(cuisine) {
  const found = CUISINE_MEDIA.find((c) => c.name.toLowerCase() === String(cuisine || "").toLowerCase());
  return found ? found.img : "/images/biryani.jpg";
}

function imgForDish(name, fallbackCuisine = "") {
  const n = String(name || "").toLowerCase();
  if (/(dosa|idli|vada|upma|sambar|uttapam|pongal)/.test(n)) return "/images/south-indian.jpg";
  if (/(biryani|pulao)/.test(n)) return "/images/biryani.jpg";
  if (/(prawn|shrimp|fish|crab|coastal|seafood)/.test(n)) return "/images/seafood.jpg";
  if (/(noodle|fried rice|manchurian|hakka|momo|schezwan|chilli)/.test(n)) return "/images/chinese.jpg";
  if (/(gulab|jamun|kheer|rasmalai|brownie|ice cream|cake|halwa|chikki|ladoo|payasam|sweet)/.test(n)) return "/images/desserts.jpg";
  if (/(salad|quinoa|sprout|bowl|khichdi|smoothie|oats)/.test(n)) return "/images/healthy.jpg";
  if (/(chaat|samosa|pav bhaji|pani puri|bhel|tikki|vada pav|pakora)/.test(n)) return "/images/street-food.jpg";
  if (/(paneer|butter chicken|dal|naan|roti|chole|rajma|tikka|kadai|korma|masala)/.test(n)) return "/images/north-indian.jpg";
  return imgForCuisine(fallbackCuisine);
}

const state = {
  csrfToken: "",
  user: null,
  lang: (typeof window !== "undefined" && window.localStorage?.getItem("twiggy_lang")) || "en",
  tab: "home", // home | chat | orders | addresses | inbox | support | brain | shield | admin | agent
  cart: { restaurantId: null, restaurantName: null, items: [], total: 0, itemCount: 0, etaMin: 0, budget: 500, overBudget: false, needsExtraConfirmation: false },
  paymentMethod: "UPI",
  selectedAddressId: "",
  addresses: [],
  addressForm: {
    id: null, label: "Home", recipientName: "", phone: "", houseNo: "", street: "", landmark: "",
    city: "Bengaluru", state: "Karnataka", postalCode: "", lat: 12.9716, lng: 77.5946, isDefault: false,
  },
  comms: { whatsappSupportNumber: "919000000000", supportEmail: "support@twiggy-genie.local" },
  mapsConfig: { configured: false, browserKey: null, serverConfigured: false, missingMessage: "" },
  checkoutLoc: {
    searchQuery: "", placeResults: [], fullAddress: "", houseNo: "", street: "", area: "",
    city: "Bengaluru", state: "Karnataka", postalCode: "", landmark: "",
    lat: 0, lng: 0, accuracyM: null, selectionMethod: "Manual", confirmed: false,
  },
  deviceCoords: null,
  trackingOrderId: "",
  trackingPanelExpanded: true,
  orderMessages: {},
  openAgentChat: {},
  agentMsgDrafts: {},
  admin: { subTab: "map", query: "", overview: {}, users: [], orders: [], agents: [], tickets: [], notifications: [], audit: [] },
  agentOrders: [],
  suggestions: null,
  restaurants: [],
  cuisines: [],
  exploreFilters: { q: "", cuisine: "All", sort: "rating", vegOnly: false, jainOnly: false, includeClosed: true },
  orders: [],
  otpInputs: {},
  notifications: [],
  unreadNotifs: 0,
  notifFilter: "all",
  tickets: [],
  ticketForm: { orderId: "", category: "Compliment / Feedback", rating: 5, message: "" },
  security: { stats: { total: 0, byKind: {} }, events: [] },
  evalSummary: null,
  analytics: null,
  mcpConfigPreview: null,
  safeSwaps: {},
  learning: {
    spiceScore: 2.5, spiceSamples: 0, spiceLabel: "Learning...", budgetEma: 0, etaPref: 0,
    languageStyle: "english", topCuisines: [], likedDishes: [], dislikedDishes: [], extraAvoid: [],
    signalCount: 0, feedbackPositive: 0, feedbackNegative: 0, memories: [],
  },
  llm: { provider: "deterministic", model: "genie-mcp-v2", source: "builtin", liveLlmActive: false, availableProviders: [] },
  llmForm: { provider: "gemini", model: "", apiKey: "", ollamaUrl: "http://127.0.0.1:11434" },
  llmTestResult: null,
  messages: [],
  streaming: false,
  voiceEnabled: false,
  listening: false,
  modal: null,
  sseStreams: new Map(),
};

const t = (key, fallback = "") => translate(state.lang, key, fallback);

async function setLanguage(nextLang) {
  state.lang = ["en", "ta", "hi"].includes(nextLang) ? nextLang : "en";
  try {
    window.localStorage?.setItem("twiggy_lang", state.lang);
  } catch { /* ignore */ }
  document.documentElement.lang = state.lang;
  if (state.user) {
    try {
      const res = await api("/api/profile", { method: "PUT", body: { language: state.lang } });
      state.user = res.user;
    } catch { /* ignore */ }
  }
  render();
}

function renderLangSelect() {
  return h(
    "select",
    {
      class: "lang-select",
      "aria-label": "Language",
      value: state.lang,
      onChange: (e) => setLanguage(e.target.value),
    },
    SUPPORTED_LANGUAGES.map((l) =>
      h("option", { value: l.code, text: l.native, selected: state.lang === l.code })
    )
  );
}

let pendingSseRender = false;
const openTraceIds = new Set();

function isUserTyping() {
  const el = document.activeElement;
  if (!el) return false;
  const tag = el.tagName?.toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

function scheduleSseRender() {
  // Never wipe the DOM while a user is typing inside an input or interacting with a modal.
  if (state.modal || isUserTyping() || state.streaming) {
    pendingSseRender = true;
    return;
  }
  if (state.tab === "orders" || state.tab === "chat" || state.tab === "admin" || state.tab === "agent") {
    render();
  }
}

document.addEventListener("focusout", () => {
  if (pendingSseRender && !state.modal && !state.streaming) {
    setTimeout(() => {
      if (!isUserTyping() && pendingSseRender && !state.modal && !state.streaming) {
        pendingSseRender = false;
        render();
      }
    }, 120);
  }
});

window.addEventListener("unhandledrejection", (ev) => {
  ev.preventDefault?.();
  toast(ev.reason?.message || t("err_generic"), "error");
});

const appRoot = document.getElementById("app");
const toastRoot = document.getElementById("toast-root");

function toast(message, kind = "ok") {
  const el = h("div", { class: `toast ${kind}`, text: message });
  toastRoot.appendChild(el);
  setTimeout(() => el.remove(), 3800);
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body && typeof options.body !== "string") headers["Content-Type"] = "application/json";
  if (state.csrfToken && ["POST", "PUT", "DELETE"].includes((options.method || "GET").toUpperCase())) {
    headers["X-CSRF-Token"] = state.csrfToken;
  }
  const res = await fetch(path, {
    credentials: "same-origin",
    ...options,
    headers,
    body: options.body && typeof options.body !== "string" ? JSON.stringify(options.body) : options.body,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function speakText(text) {
  if (!state.voiceEnabled || !("speechSynthesis" in window)) return;
  try {
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(String(text).replace(/\*\*/g, "").slice(0, 260));
    u.lang = "en-IN";
    u.rate = 1.03;
    window.speechSynthesis.speak(u);
  } catch { /* ignore */ }
}

function closeAllOrderStreams() {
  for (const es of state.sseStreams.values()) es.close();
  state.sseStreams.clear();
}

function subscribeOrderStream(orderId) {
  if (state.sseStreams.has(orderId) || typeof EventSource === "undefined") return;
  const es = new EventSource(`/api/orders/${encodeURIComponent(orderId)}/stream`);
  state.sseStreams.set(orderId, es);
  es.onmessage = (ev) => {
    try {
      const updated = JSON.parse(ev.data);
      if (Array.isArray(updated.liveMessages)) {
        state.orderMessages[updated.orderId] = updated.liveMessages;
      }
      // Efficient in-place Google Maps marker + Routes update without recreating the map!
      updateTrackingMapInPlace(updated);
      const idx = state.orders.findIndex((o) => o.orderId === updated.orderId);
      if (idx >= 0) state.orders[idx] = updated;
      else state.orders.unshift(updated);
      for (const m of state.messages) {
        for (const c of m.cards || []) {
          if (c.cardType === "order" && c.data?.orderId === updated.orderId) c.data = updated;
        }
      }
      if (updated.status === "DELIVERED" || updated.status === "CANCELLED") {
        es.close();
        state.sseStreams.delete(orderId);
      }
      scheduleSseRender();
    } catch { /* ignore */ }
  };
  es.onerror = () => { es.close(); state.sseStreams.delete(orderId); };
}

async function bootstrap() {
  try {
    const sess = await api("/api/auth/session");
    state.csrfToken = sess.csrfToken || "";
    if (sess.authenticated && sess.user) {
      state.user = sess.user;
      if (sess.user.profile?.language) {
        state.lang = sess.user.profile.language;
        document.documentElement.lang = state.lang;
      }
      await loadWorkspaceData();
      const match = window.location.pathname.match(/^\/group\/([A-Za-z0-9]+)$/);
      if (match) await openGroupModal(match[1].toUpperCase());
    }
  } catch {
    toast("Unable to reach server", "error");
  }
  render();
}

async function loadWorkspaceData() {
  const [cart, suggestions, ordersData, secData, learnData, notifData, ticketData, addrData, commsData, mapsCfg] = await Promise.all([
    api("/api/cart"),
    api("/api/suggestions"),
    api("/api/orders"),
    api("/api/security/events"),
    api("/api/learning"),
    api("/api/notifications"),
    api("/api/tickets"),
    api("/api/addresses"),
    api("/api/comms/config"),
    api("/api/maps/config").catch(() => ({ configured: false, browserKey: null })),
  ]);
  state.cart = cart;
  state.suggestions = suggestions;
  state.orders = ordersData.orders || [];
  state.security = secData;
  state.learning = learnData.learned || state.learning;
  state.llm = learnData.llm || state.llm;
  state.llmForm.provider = state.llm.provider;
  state.llmForm.model = state.llm.model;
  state.notifications = notifData.notifications || [];
  state.unreadNotifs = notifData.unread || 0;
  state.tickets = ticketData.tickets || [];
  state.addresses = addrData.addresses || [];
  state.comms = commsData || state.comms;
  state.mapsConfig = mapsCfg || state.mapsConfig;
  const defAddr = state.addresses.find((a) => a.isDefault) || state.addresses[0];
  state.selectedAddressId = defAddr?.id || "";
  state.addressForm.recipientName = state.user?.name || "";
  state.addressForm.city = state.user?.profile?.city || "Bengaluru";
  state.addressForm.lat = state.user?.profile?.lat || 12.9716;
  state.addressForm.lng = state.user?.profile?.lng || 77.5946;

  if (state.user?.role === "admin") {
    await loadAdminData().catch(() => {});
  }
  if (state.user?.role === "delivery_agent" || state.user?.role === "admin") {
    api("/api/agent/orders").then((d) => { state.agentOrders = d.orders || []; }).catch(() => {});
  }

  for (const o of state.orders) {
    if (o.status !== "DELIVERED" && o.status !== "CANCELLED") subscribeOrderStream(o.orderId);
  }
  await loadRestaurants();
}

async function loadAdminData() {
  if (state.user?.role !== "admin") return;
  const q = encodeURIComponent(state.admin.query || "");
  const [ov, users, orders, agents, tickets, notifs, audit] = await Promise.all([
    api("/api/admin/overview"),
    api(`/api/admin/users?q=${q}`),
    api(`/api/admin/orders?q=${q}`),
    api("/api/admin/agents"),
    api(`/api/admin/tickets?q=${q}`),
    api(`/api/admin/notifications?q=${q}`),
    api("/api/admin/audit"),
  ]);
  state.admin.overview = ov.overview || {};
  state.admin.users = users.users || [];
  state.admin.orders = orders.orders || [];
  state.admin.agents = agents.agents || [];
  state.admin.tickets = tickets.tickets || [];
  state.admin.notifications = notifs.notifications || [];
  state.admin.audit = audit.logs || [];
}

async function loadRestaurants() {
  const f = state.exploreFilters;
  const params = new URLSearchParams();
  if (f.q) params.set("q", f.q);
  if (f.cuisine && f.cuisine !== "All") params.set("cuisine", f.cuisine);
  if (f.sort) params.set("sort", f.sort);
  if (f.vegOnly) params.set("vegOnly", "true");
  if (f.jainOnly) params.set("jainOnly", "true");
  if (f.includeClosed) params.set("includeClosed", "true");
  const data = await api(`/api/restaurants?${params.toString()}`);
  state.restaurants = data.restaurants || [];
  state.cuisines = ["All", ...(data.cuisines || [])];
}

async function refreshAllStatus() {
  const [cart, ordersData, notifData, ticketData, secData, learnData, evalData, analyticsData] = await Promise.all([
    api("/api/cart"),
    api("/api/orders"),
    api("/api/notifications"),
    api("/api/tickets"),
    api("/api/security/events"),
    api("/api/learning"),
    api("/api/eval/summary").catch(() => null),
    api("/api/analytics").catch(() => null),
  ]);
  state.cart = cart;
  state.orders = ordersData.orders || [];
  state.notifications = notifData.notifications || [];
  state.unreadNotifs = notifData.unread || 0;
  state.tickets = ticketData.tickets || [];
  state.security = secData;
  state.learning = learnData.learned || state.learning;
  state.llm = learnData.llm || state.llm;
  if (evalData) state.evalSummary = evalData;
  if (analyticsData) state.analytics = analyticsData;
}

async function reorderOrder(orderId) {
  try {
    const res = await api(`/api/orders/${encodeURIComponent(orderId)}/reorder`, { method: "POST" });
    state.cart = res.cart;
    const skipNote = res.skipped?.length ? ` (${res.skipped.length} unsafe/unavailable skipped)` : "";
    toast(`Reordered ${res.added.length} safe item(s) from ${res.restaurantName}${skipNote}!`);
    render();
  } catch (err) {
    toast(err.message, "error");
  }
}

async function generateMcpConfig() {
  try {
    state.mcpConfigPreview = await api("/api/mcp/config", { method: "POST" });
    toast("Generated fresh isolated MCP token & config!");
    render();
  } catch (err) {
    toast(err.message, "error");
  }
}

async function loadSafeSwaps(dishId) {
  try {
    const res = await api(`/api/dishes/${encodeURIComponent(dishId)}/alternatives?limit=3`);
    state.safeSwaps[dishId] = res.alternatives || [];
    if (!state.safeSwaps[dishId].length) toast("No safe alternatives found in your city.", "error");
    render();
  } catch (err) {
    toast(err.message, "error");
  }
}

async function buildSafeCombo() {
  try {
    const budget = state.user?.profile?.budget || 500;
    const res = await api("/api/cart/optimize", {
      method: "POST",
      body: { budget, applyToCart: true },
    });
    if (res.cart) state.cart = res.cart;
    const itemsText = (res.combo?.items || []).map((i) => i.name).join(" + ");
    toast(`Safe combo ready from ${res.combo?.restaurantName}: ₹${res.combo?.total} (${itemsText})`);
    render();
  } catch (err) {
    toast(err.message, "error");
  }
}

async function updateCartQty(dishId, qty, mode = "set") {
  try {
    state.cart = await api("/api/cart/items", { method: "POST", body: { dishId, qty, mode } });
    toast(qty === 0 ? "Removed from bag" : "Added to your bag");
    render();
  } catch (err) {
    toast(err.message, "error");
    await refreshAllStatus();
    render();
  } finally {
    isPlacingOrder = false;
  }
}

async function clearCart() {
  state.cart = await api("/api/cart", { method: "DELETE" });
  toast("Cart cleared");
  render();
}

async function openCheckoutPreview() {
  try {
    const prev = await api("/api/orders/preview", { method: "POST" });
    const defAddr = state.addresses.find((a) => a.id === state.selectedAddressId) || state.addresses.find((a) => a.isDefault) || state.addresses[0];
    if (defAddr) {
      state.checkoutLoc = {
        searchQuery: "", placeResults: [],
        fullAddress: defAddr.formatted, houseNo: defAddr.houseNo, street: defAddr.street,
        area: "", city: defAddr.city, state: defAddr.state, postalCode: defAddr.postalCode,
        landmark: defAddr.landmark || "", lat: defAddr.lat, lng: defAddr.lng,
        accuracyM: null, selectionMethod: "Manual", confirmed: false,
      };
    } else {
      state.checkoutLoc = {
        searchQuery: "", placeResults: [],
        fullAddress: state.user?.profile?.address || "", houseNo: "", street: "",
        area: "", city: state.user?.profile?.city || "Bengaluru", state: "",
        postalCode: "", landmark: "", lat: 0, lng: 0,
        accuracyM: null, selectionMethod: "Manual", confirmed: false,
      };
    }
    state.modal = { type: "checkout", data: prev, highValueInput: "" };
    render();
  } catch (err) {
    toast(err.message, "error");
  }
}

async function applyReverseGeocode(lat, lng, method, accuracyM = null) {
  const loc = state.checkoutLoc;
  loc.lat = Number(lat.toFixed(6));
  loc.lng = Number(lng.toFixed(6));
  loc.accuracyM = accuracyM;
  loc.selectionMethod = method;
  loc.confirmed = false;
  try {
    const res = await api(`/api/maps/geocode?lat=${encodeURIComponent(loc.lat)}&lng=${encodeURIComponent(loc.lng)}`);
    if (res.ok && res.address) {
      const a = res.address;
      loc.fullAddress = a.fullAddress;
      if (a.houseNo) loc.houseNo = a.houseNo;
      if (a.street) loc.street = a.street;
      if (a.area) loc.area = a.area;
      if (a.city) loc.city = a.city;
      if (a.state) loc.state = a.state;
      if (a.postalCode) loc.postalCode = a.postalCode;
      if (a.landmark) loc.landmark = a.landmark;
      toast("Address auto-filled from Google Geocoding!");
    }
  } catch {
    if (!loc.fullAddress) loc.fullAddress = `${loc.city || "India"} (${loc.lat.toFixed(5)}, ${loc.lng.toFixed(5)})`;
    toast("GPS captured! (Add GOOGLE_MAPS_API_KEY in .env for auto-address lookup.)", "warn");
  }
  render();
}

let checkoutMapHandle = null;

async function useMyCurrentLocationCheckout() {
  if (!navigator.geolocation) {
    toast("Device GPS is not supported in this browser.", "error");
    return;
  }
  toast("Requesting device GPS permission...");
  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      const lat = Number(pos.coords.latitude.toFixed(6));
      const lng = Number(pos.coords.longitude.toFixed(6));
      const acc = Number.isFinite(pos.coords.accuracy) ? Math.round(pos.coords.accuracy) : null;
      state.deviceCoords = { lat, lng };
      if (checkoutMapHandle?.setMarker) checkoutMapHandle.setMarker(lat, lng, 17, acc);
      await applyReverseGeocode(lat, lng, "GPS", acc);
    },
    (err) => {
      if (err.code === 1) toast("Location permission denied. Enable GPS or search/enter address manually.", "error");
      else if (err.code === 3) toast("GPS request timed out. Please try again or enter address manually.", "warn");
      else toast("Unable to determine your GPS location.", "error");
    },
    { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 }
  );
}

let isPlacingOrder = false;

async function confirmPlaceOrder(confirmationId, total, needsExtra, inputAmount, paymentMethod) {
  if (isPlacingOrder) return;
  const loc = state.checkoutLoc;
  if (!loc.confirmed) {
    toast("Please click 'Confirm Delivery Location' before placing your order.", "warn");
    return;
  }
  isPlacingOrder = true;
  try {
    const body = {
      confirmationId,
      paymentMethod: paymentMethod || state.paymentMethod,
      requireConfirmedLocation: true,
      deliveryLocation: {
        fullAddress: loc.fullAddress,
        houseNo: loc.houseNo,
        street: loc.street,
        area: loc.area,
        city: loc.city,
        state: loc.state,
        postalCode: loc.postalCode,
        landmark: loc.landmark,
        lat: Number(loc.lat),
        lng: Number(loc.lng),
        accuracyM: loc.accuracyM,
        selectionMethod: loc.selectionMethod,
        confirmed: true,
      },
    };
    if (state.selectedAddressId) body.addressId = state.selectedAddressId;
    if (needsExtra) {
      const val = Number(inputAmount);
      if (val !== total) {
        toast(`Please type the exact amount ₹${total} to confirm this large order.`, "warn");
        return;
      }
      body.confirmedTotal = val;
    }
    const order = await api("/api/orders", { method: "POST", body });
    state.modal = null;
    state.orders.unshift(order);
    subscribeOrderStream(order.orderId);
    await refreshAllStatus();
    state.tab = "orders";
    toast(`Order placed! Delivery OTP sent via SMS, Email & WhatsApp.`);
    speakText(`Order placed at ${order.restaurantName} for ${order.total} rupees. Your delivery OTP has been sent.`);
    render();
  } catch (err) {
    toast(err.message, "error");
    await refreshAllStatus();
    render();
  } finally {
    isPlacingOrder = false;
  }
}

async function verifyOtpForOrder(orderId) {
  const otp = String(state.otpInputs[orderId] || "").trim();
  if (!/^\d{6}$/.test(otp)) {
    toast("Please enter the 6-digit Delivery OTP from your Inbox.", "warn");
    return;
  }
  try {
    const updated = await api(`/api/orders/${encodeURIComponent(orderId)}/verify-otp`, {
      method: "POST",
      body: { otp },
    });
    state.otpInputs[orderId] = "";
    await refreshAllStatus();
    toast("Delivery OTP verified! Enjoy your meal!");
    render();
    void updated;
  } catch (err) {
    toast(err.message, "error");
  }
}

async function resendOtp(orderId) {
  try {
    const res = await api(`/api/orders/${encodeURIComponent(orderId)}/resend-otp`, { method: "POST" });
    await refreshAllStatus();
    toast(res.message || "Fresh OTP sent!");
    render();
  } catch (err) {
    toast(err.message, "error");
  }
}

async function cancelOrderById(orderId) {
  try {
    await api(`/api/orders/${encodeURIComponent(orderId)}/cancel`, { method: "POST" });
    await refreshAllStatus();
    toast("Order cancelled", "warn");
    render();
  } catch (err) {
    toast(err.message, "error");
  }
}

async function advanceOrderDemo(orderId) {
  try {
    await api(`/api/orders/${encodeURIComponent(orderId)}/advance`, { method: "POST" });
    await refreshAllStatus();
    toast("Order status updated");
    render();
  } catch (err) {
    toast(err.message, "warn");
  }
}

async function sendChat(text) {
  const trimmed = String(text ?? "").trim();
  if (!trimmed || state.streaming) return;
  state.tab = "chat";
  state.streaming = true;
  state.messages.push({ id: crypto.randomUUID(), role: "user", text: trimmed });
  const assistantMsg = {
    id: crypto.randomUUID(), role: "assistant", text: "", trace: [], guardrails: [], learned: [],
    cards: [], thinking: "Finding safe options for you...", meta: null, feedback: 0,
  };
  state.messages.push(assistantMsg);
  render();
  scrollChatBottom();

  try {
    const res = await fetch("/api/chat/stream", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", "X-CSRF-Token": state.csrfToken },
      body: JSON.stringify({ message: trimmed }),
    });
    if (!res.ok || !res.body) throw new Error(`Chat failed (${res.status})`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        if (!line.trim()) continue;
        const ev = JSON.parse(line);
        let needsFullRender = false;
        if (ev.type === "thinking") {
          assistantMsg.thinking = ev.message;
        } else if (ev.type === "tool_result") {
          assistantMsg.trace.push(ev.entry);
          needsFullRender = true;
        } else if (ev.type === "guardrail") {
          assistantMsg.guardrails.push({ kind: ev.kind, message: ev.message });
          needsFullRender = true;
        } else if (ev.type === "learned") {
          assistantMsg.learned.push(...(ev.events || []));
          needsFullRender = true;
        } else if (ev.type === "token") {
          assistantMsg.thinking = "";
          assistantMsg.text += ev.text;
        } else if (ev.type === "card") {
          assistantMsg.cards.push({ cardType: ev.cardType, data: ev.data });
          if (ev.cardType === "order" && ev.data?.orderId) subscribeOrderStream(ev.data.orderId);
          needsFullRender = true;
        } else if (ev.type === "cart_update") {
          state.cart = ev.cart;
          needsFullRender = true;
        } else if (ev.type === "done") {
          assistantMsg.meta = ev.meta;
          assistantMsg.thinking = "";
          needsFullRender = true;
        }

        if (needsFullRender) {
          render();
        } else {
          // Surgical in-place text update: zero page flicker while streaming!
          const bubble = document.querySelector(`[data-bubble-id="${assistantMsg.id}"]`);
          if (bubble) {
            bubble.replaceChildren(
              assistantMsg.text
                ? renderSafeText(assistantMsg.text)
                : h("span", { class: "muted", text: assistantMsg.thinking || "Thinking..." })
            );
          } else {
            render();
          }
        }
        scrollChatBottom();
      }
    }
    speakText(assistantMsg.text);
    await refreshAllStatus();
  } catch (err) {
    assistantMsg.thinking = "";
    assistantMsg.text = `Sorry, something went wrong: ${err.message}`;
    toast(err.message, "error");
  } finally {
    state.streaming = false;
    render();
    scrollChatBottom();
  }
}

async function submitFeedback(msg, rating) {
  if (msg.feedback === rating) return;
  try {
    const previewCard = (msg.cards || []).find((c) => c.cardType === "preview");
    const firstDish = previewCard?.data?.items?.[0] || null;
    const res = await api("/api/learning/feedback", {
      method: "POST",
      body: {
        messageText: "",
        replyExcerpt: String(msg.text || "").slice(0, 220),
        rating,
        dishName: firstDish?.name || null,
        dishId: firstDish?.dishId || null,
      },
    });
    msg.feedback = rating;
    state.learning = res.learned || state.learning;
    toast(rating === 1 ? "Thanks! Genie learned your preference." : "Noted! Genie will improve recommendations.");
    render();
  } catch (err) {
    toast(err.message, "error");
  }
}

async function raiseSupportTicket(e) {
  e.preventDefault();
  try {
    const res = await api("/api/tickets", {
      method: "POST",
      body: {
        orderId: state.ticketForm.orderId || null,
        category: state.ticketForm.category,
        rating: state.ticketForm.rating,
        message: state.ticketForm.message,
      },
    });
    state.ticketForm.message = "";
    await refreshAllStatus();
    toast(`Support Token ${res.ticket.tokenId} raised! Sent via SMS, Email & WhatsApp.`);
    render();
  } catch (err) {
    toast(err.message, "error");
  }
}

async function saveLlmSettings(e) {
  e.preventDefault();
  try {
    const res = await api("/api/llm/config", {
      method: "POST",
      body: {
        provider: state.llmForm.provider,
        model: state.llmForm.model || undefined,
        apiKey: state.llmForm.apiKey || undefined,
        ollamaUrl: state.llmForm.ollamaUrl || undefined,
      },
    });
    state.llm = res.llm;
    state.llmForm.apiKey = "";
    toast(`Active AI Engine: ${res.llm.provider} (${res.llm.model})`);
    render();
  } catch (err) {
    toast(err.message, "error");
  }
}

async function runLlmTest() {
  try {
    state.llmTestResult = { message: "Testing...", ok: true };
    render();
    const res = await api("/api/llm/test", { method: "POST" });
    state.llmTestResult = res;
    toast(res.message, res.ok ? "ok" : "error");
    render();
  } catch (err) {
    state.llmTestResult = { ok: false, message: err.message };
    toast(err.message, "error");
    render();
  }
}

function startVoiceInput() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    toast("Voice input works best in Chrome or Edge.", "warn");
    return;
  }
  const rec = new SR();
  rec.lang = "en-IN";
  state.listening = true;
  render();
  rec.onresult = (e) => {
    const t = e.results?.[0]?.[0]?.transcript || "";
    state.listening = false;
    render();
    if (t) { toast(`Heard: "${t}"`); sendChat(t); }
  };
  rec.onerror = () => { state.listening = false; render(); };
  rec.onend = () => { state.listening = false; render(); };
  rec.start();
}

function scrollChatBottom() {
  requestAnimationFrame(() => {
    const el = document.querySelector(".chat-scroll");
    if (el) el.scrollTop = el.scrollHeight;
  });
}

async function openRestaurantMenu(restaurantId) {
  try {
    const data = await api(`/api/restaurants/${encodeURIComponent(restaurantId)}/menu?includeBlocked=true`);
    state.modal = { type: "menu", data };
    render();
  } catch (err) {
    toast(err.message, "error");
  }
}

async function openGroupModal(code = null) {
  try {
    const group = code ? await api(`/api/groups/${encodeURIComponent(code)}`) : await api("/api/groups", { method: "POST" });
    state.modal = { type: "group", data: group };
    render();
  } catch (err) {
    toast(err.message, "error");
  }
}

async function handleLogout() {
  try { await api("/api/auth/logout", { method: "POST" }); } catch { /* ignore */ }
  closeAllOrderStreams();
  window.location.href = "/";
}

// ---------------- Auth Screen (Clean Light Theme) ----------------
let authMode = "demo"; // demo | otp | login | signup
const authForm = {
  name: "", email: "", password: "", phone: "", otp: "", otpHint: "", otpDemoCode: "", otpStatusKind: "", otpSending: false,
  city: "Bengaluru", diet: "veg", allergens: ["peanut"], budget: 500, address: "",
  notifyChannels: ["sms", "email", "whatsapp"],
};

function renderAuthScreen() {
  const toggleArr = (arr, item) => arr.includes(item) ? arr.filter((x) => x !== item) : [...arr, item];

  const requestLoginOtp = async () => {
    const email = String(authForm.email || "").trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      toast("Please enter a valid email address first.", "error");
      return;
    }
    if (authForm.otpSending) return;
    authForm.otpSending = true;
    authForm.otpHint = "Sending OTP...";
    authForm.otpStatusKind = "info";
    authForm.otpDemoCode = "";
    render();
    try {
      const res = await api("/api/auth/otp/request", { method: "POST", body: { email } });
      if (res.sent) {
        authForm.otpDemoCode = "";
        authForm.otpStatusKind = "sent";
        authForm.otpHint = res.message || `6-digit OTP sent to ${res.emailMasked || email}. Check your inbox & spam folder.`;
        toast("OTP sent to your email!");
      } else if (res.demoOtp) {
        authForm.otpDemoCode = String(res.demoOtp);
        authForm.otpStatusKind = "sandbox";
        authForm.otpHint = `Sandbox mode (no email API key in .env) — Demo OTP: ${res.demoOtp}`;
        toast(`No email key configured — Sandbox OTP: ${res.demoOtp}`, "warn");
      } else {
        authForm.otpDemoCode = "";
        authForm.otpStatusKind = "error";
        authForm.otpHint = res.message || "OTP could not be sent.";
        toast(authForm.otpHint, "error");
      }
    } catch (err) {
      authForm.otpDemoCode = "";
      authForm.otpStatusKind = "error";
      authForm.otpHint = err.message || "Failed to send OTP.";
      toast(authForm.otpHint, "error");
    } finally {
      authForm.otpSending = false;
      render();
    }
  };

  const onSubmit = async (e) => {
    e.preventDefault();
    try {
      let data;
      if (authMode === "demo") {
        data = await api("/api/auth/demo", {
          method: "POST",
          body: {
            name: authForm.name.trim() || undefined,
            diet: authForm.diet,
            allergens: authForm.allergens,
            city: authForm.city,
            budget: Number(authForm.budget) || 500,
          },
        });
      } else if (authMode === "otp") {
        data = await api("/api/auth/otp/verify", { method: "POST", body: { email: authForm.email, otp: authForm.otp } });
      } else if (authMode === "signup") {
        data = await api("/api/auth/signup", {
          method: "POST",
          body: {
            name: authForm.name, email: authForm.email, password: authForm.password,
            phone: authForm.phone, notifyChannels: authForm.notifyChannels,
            city: authForm.city, diet: authForm.diet, allergens: authForm.allergens,
            budget: Number(authForm.budget) || 500, address: authForm.address || undefined,
          },
        });
      } else {
        data = await api("/api/auth/login", { method: "POST", body: { email: authForm.email, password: authForm.password } });
      }
      state.csrfToken = data.csrfToken || state.csrfToken;
      state.user = data.user;
      await loadWorkspaceData();
      toast(`Welcome, ${state.user.name}!`);
      render();
    } catch (err) {
      toast(err.message, "error");
    }
  };

  return h("div", { class: "auth-scroll" }, [
    h("div", { class: "auth-screen" }, [
      h("div", { class: "auth-hero" }, [
        h("div", { class: "auth-brand", style: "justify-content:space-between;width:100%;" }, [
          h("div", { class: "row-gap", style: "flex-wrap:wrap;" }, [
            h("img", { src: "/images/twiggy-logo.png", alt: "twiggy — Hungry? Order Now!", class: "brand-logo-auth" }),
            h("span", { class: "pill pill-green", text: "Safe AI Ordering" }),
          ]),
          renderLangSelect(),
        ]),
        h("h1", {}, [
          "Order delicious food ",
          h("span", { class: "accent-word", text: "safely" }),
          " in minutes.",
        ]),
        h("p", {
          text: "Browse 120 restaurants with real photos, chat with Genie AI, pay simply, get instant SMS/Email/WhatsApp updates, and verify delivery with a secure 6-digit OTP.",
        }),
        h("div", { class: "photo-collage" }, [
          h("div", { class: "collage-tile" }, [h("img", { src: "/images/biryani.jpg", alt: "Hyderabadi Biryani" }), h("span", { class: "collage-label", text: "Biryani" })]),
          h("div", { class: "collage-tile" }, [h("img", { src: "/images/south-indian.jpg", alt: "Masala Dosa" }), h("span", { class: "collage-label", text: "South Indian" })]),
          h("div", { class: "collage-tile" }, [h("img", { src: "/images/north-indian.jpg", alt: "Paneer Butter Masala" }), h("span", { class: "collage-label", text: "North Indian" })]),
          h("div", { class: "collage-tile" }, [h("img", { src: "/images/desserts.jpg", alt: "Gulab Jamun" }), h("span", { class: "collage-label", text: "Desserts" })]),
        ]),
      ]),
      h("form", { class: "auth-card", onSubmit }, [
        h("div", { class: "auth-tabs" }, [
          h("button", { type: "button", class: `auth-tab ${authMode === "demo" ? "active" : ""}`, text: "Quick Start", onClick: () => { authMode = "demo"; render(); } }),
          h("button", { type: "button", class: `auth-tab ${authMode === "otp" ? "active" : ""}`, text: "OTP Login", onClick: () => { authMode = "otp"; render(); } }),
          h("button", { type: "button", class: `auth-tab ${authMode === "login" ? "active" : ""}`, text: "Log In", onClick: () => { authMode = "login"; render(); } }),
          h("button", { type: "button", class: `auth-tab ${authMode === "signup" ? "active" : ""}`, text: "Sign Up", onClick: () => { authMode = "signup"; render(); } }),
        ]),
        authMode === "demo" && h("div", { class: "field" }, [
          h("label", { text: "Your Name" }),
          h("input", { class: "input", required: true, maxlength: 64, placeholder: "Enter your name", value: authForm.name, onInput: (e) => { authForm.name = e.target.value; } }),
        ]),
        authMode === "signup" && h("div", { class: "field-row" }, [
          h("div", { class: "field" }, [
            h("label", { text: "Full Name" }),
            h("input", { class: "input", required: true, placeholder: "Priya Nair", value: authForm.name, onInput: (e) => { authForm.name = e.target.value; } }),
          ]),
          h("div", { class: "field" }, [
            h("label", { text: "Mobile (for SMS / WhatsApp)" }),
            h("input", { class: "input", placeholder: "9876543210", value: authForm.phone, onInput: (e) => { authForm.phone = e.target.value; } }),
          ]),
        ]),
        authMode !== "demo" && h("div", { class: "field" }, [
          h("label", { text: "Email Address" }),
          h("input", { class: "input", type: "email", required: true, placeholder: "you@example.com", value: authForm.email, onInput: (e) => { authForm.email = e.target.value; } }),
        ]),
        authMode === "otp" && h("div", { class: "field" }, [
          h("div", { class: "row-between", style: "margin-bottom:5px;" }, [
            h("label", { style: "margin:0;", text: "6-Digit Login OTP" }),
            h("button", {
              type: "button",
              class: "btn btn-ghost btn-sm",
              disabled: authForm.otpSending,
              text: authForm.otpSending ? "Sending..." : (authForm.otpHint ? "Resend OTP" : "Send OTP"),
              onClick: requestLoginOtp,
            }),
          ]),
          h("input", {
            class: "input mono",
            required: true,
            maxlength: 6,
            inputmode: "numeric",
            pattern: "\\d{6}",
            placeholder: "123456",
            value: authForm.otp,
            onInput: (e) => { authForm.otp = e.target.value.replace(/\D/g, "").slice(0, 6); },
          }),
          authForm.otpHint && h("div", {
            class: `mt-8 ${authForm.otpStatusKind === "sent" ? "pill pill-green" : authForm.otpStatusKind === "error" ? "pill pill-brand" : "pill pill-amber"}`,
            style: "display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;line-height:1.35;padding:7px 10px;border-radius:10px;",
          }, [
            h("span", { text: authForm.otpHint }),
            authForm.otpDemoCode && h("button", {
              type: "button",
              class: "btn btn-green btn-sm",
              style: "padding:2px 8px;font-size:0.72rem;",
              text: "Fill OTP",
              onClick: () => { authForm.otp = authForm.otpDemoCode; render(); },
            }),
          ]),
          authForm.otpStatusKind === "sandbox" && h("div", {
            class: "muted",
            style: "font-size:0.74rem;margin-top:5px;",
            text: "Tip: Add RESEND_API_KEY (or SENDGRID_API_KEY) in .env and restart to deliver real OTP emails to your inbox.",
          }),
        ]),
        (authMode === "login" || authMode === "signup") && h("div", { class: "field" }, [
          h("label", { text: authMode === "signup" ? "Create Password (min 8 chars)" : "Password" }),
          h("input", { class: "input", type: "password", required: true, placeholder: "••••••••", value: authForm.password, onInput: (e) => { authForm.password = e.target.value; } }),
        ]),
        (authMode === "demo" || authMode === "signup") && h("div", { class: "field-row" }, [
          h("div", { class: "field" }, [
            h("label", { text: "Your City" }),
            h("select", { class: "select", value: authForm.city, onChange: (e) => { authForm.city = e.target.value; } },
              CITIES.map((c) => h("option", { value: c, text: c, selected: authForm.city === c }))
            ),
          ]),
          h("div", { class: "field" }, [
            h("label", { text: "Budget (₹)" }),
            h("input", { class: "input", type: "number", min: 100, value: authForm.budget, onInput: (e) => { authForm.budget = e.target.value; } }),
          ]),
        ]),
        (authMode === "demo" || authMode === "signup") && h("div", { class: "field" }, [
          h("label", { text: "Diet Preference" }),
          h("div", { class: "chip-group" }, DIETS.map((d) =>
            h("button", { type: "button", class: `chip-toggle green ${authForm.diet === d.id ? "active" : ""}`, text: d.label, onClick: () => { authForm.diet = d.id; render(); } })
          )),
        ]),
        (authMode === "demo" || authMode === "signup") && h("div", { class: "field" }, [
          h("label", { text: "Allergies to Block Automatically" }),
          h("div", { class: "chip-group" }, ALLERGENS.map((a) =>
            h("button", { type: "button", class: `chip-toggle ${authForm.allergens.includes(a) ? "active" : ""}`, text: a.replace("_", " "), onClick: () => { authForm.allergens = toggleArr(authForm.allergens, a); render(); } })
          )),
        ]),
        authMode === "signup" && h("div", { class: "field" }, [
          h("label", { text: "Send Order Alerts & OTP via" }),
          h("div", { class: "chip-group" }, ["sms", "email", "whatsapp"].map((ch) =>
            h("button", { type: "button", class: `chip-toggle green ${authForm.notifyChannels.includes(ch) ? "active" : ""}`, text: ch.toUpperCase(), onClick: () => { authForm.notifyChannels = toggleArr(authForm.notifyChannels, ch); render(); } })
          )),
        ]),
        h("button", { type: "submit", class: "btn btn-primary btn-block mt-8" }, [
          svgIcon("sparkles", 16),
          authMode === "demo" ? "Start Ordering Now" : authMode === "otp" ? "Verify OTP & Login" : authMode === "signup" ? "Create Account" : "Sign In",
        ]),
        h("div", { class: "muted mt-8", style: "text-align:center;", text: "Protected with HttpOnly cookies, CSRF tokens, scrypt passwords & masked PII." }),
      ]),
    ]),
  ]);
}

// ---------------- Header ----------------
function renderTopBar() {
  const navTab = (id, label, icon) =>
    h("button", {
      class: `top-tab ${state.tab === id ? "active" : ""}`,
      onClick: async () => {
        state.tab = id;
        if (id === "home") await loadRestaurants();
        if (["orders", "inbox", "support", "brain", "shield"].includes(id)) await refreshAllStatus();
        render();
      },
    }, [svgIcon(icon, 15), label]);

  return h("header", { class: "topbar" }, [
    h("div", { class: "brand", onClick: () => { state.tab = "home"; render(); } }, [
      h("img", { src: "/images/twiggy-logo.png", alt: "twiggy", class: "brand-logo-nav" }),
      h("div", { class: "brand-sub", text: `📍 ${state.user.profile.city} • ${state.user.profile.diet.toUpperCase()}` }),
    ]),
    h("nav", { class: "topbar-nav" }, [
      navTab("home", t("nav_home"), "store"),
      navTab("chat", t("nav_chat"), "chat"),
      navTab("orders", t("nav_orders"), "package"),
      navTab("addresses", t("nav_addresses"), "store"),
      navTab("support", t("nav_support"), "shield"),
      navTab("brain", t("nav_brain"), "sparkles"),
      (state.user.role === "delivery_agent" || state.user.role === "admin") && navTab("agent", t("nav_agent"), "users"),
      state.user.role === "admin" && navTab("admin", t("nav_admin"), "shield-alert"),
    ]),
    h("div", { class: "topbar-actions" }, [
      renderLangSelect(),
      h("button", {
        class: `icon-btn ${state.tab === "inbox" ? "active" : ""}`,
        title: "SMS, Email & WhatsApp Inbox",
        onClick: async () => {
          state.tab = "inbox";
          await api("/api/notifications/read", { method: "POST" });
          await refreshAllStatus();
          render();
        },
      }, [
        svgIcon("chat", 17),
        state.unreadNotifs > 0 && h("span", { class: "badge-dot", text: String(state.unreadNotifs) }),
      ]),
      h("button", {
        class: `icon-btn ${state.voiceEnabled ? "active" : ""}`,
        title: "Toggle Voice Replies (Speech Out)",
        onClick: () => {
          state.voiceEnabled = !state.voiceEnabled;
          toast(state.voiceEnabled ? "Voice replies enabled (speech out)" : "Voice replies muted");
          render();
        },
      }, [svgIcon("volume", 17)]),
      h("button", { class: "icon-btn", title: "Group Order", onClick: () => openGroupModal() }, [svgIcon("users", 17)]),
      h("button", {
        class: "icon-btn",
        title: "Profile, Address & Allergies",
        onClick: () => { state.modal = { type: "profile" }; render(); },
      }, [svgIcon("user", 17)]),
      h("button", { class: "icon-btn", title: "Sign out", onClick: handleLogout }, [svgIcon("logout", 17)]),
    ]),
  ]);
}

// ---------------- Home / Discover ----------------
function renderHomeView() {
  const f = state.exploreFilters;
  const apply = async () => { await loadRestaurants(); render(); };
  let searchInput;
  const picks = state.suggestions?.picks || [];
  const weather = state.suggestions?.weather;

  return h("div", { class: "page-scroll" }, [
    h("section", { class: "hero-banner" }, [
      h("div", {}, [
        h("span", { class: "pill pill-green", text: `${weather ? `${weather.tempC}°C ${weather.condition} • ` : ""}${state.user.profile.diet.toUpperCase()} & Allergen-Safe` }),
        h("h2", {
          text: `Hi ${(() => {
            const first = String(state.user?.name || "").trim().split(/\s+/)[0];
            return !first || first.toLowerCase() === "demo" ? "there" : first;
          })()}, hungry right now?`,
        }),
        h("div", { class: "muted", text: `Every dish shown respects your ${state.user.profile.diet} diet and blocks ${state.user.profile.allergens.join(", ") || "no extra allergens"}.` }),
        h("form", {
          class: "hero-search",
          onSubmit: (e) => { e.preventDefault(); f.q = searchInput.value; apply(); },
        }, [
          (searchInput = h("input", { placeholder: "Search biryani, dosa, paneer, or restaurant...", value: f.q })),
          h("button", { type: "submit", class: "btn btn-primary btn-sm", text: "Search" }),
          h("button", { type: "button", class: "btn btn-ghost btn-sm", onClick: () => { state.tab = "chat"; render(); }, text: "Ask Genie AI" }),
        ]),
      ]),
      h("div", { class: "hero-photo-strip" }, [
        h("img", { class: "hero-mini-img", src: "/images/biryani.jpg", alt: "Biryani" }),
        h("img", { class: "hero-mini-img", src: "/images/south-indian.jpg", alt: "Dosa" }),
        h("img", { class: "hero-mini-img", src: "/images/street-food.jpg", alt: "Chaat" }),
      ]),
    ]),

    h("div", {}, [
      h("h3", { class: "section-title", text: "What's on your mind?" }),
      h("div", { class: "cuisine-carousel mt-8" }, CUISINE_MEDIA.map((c) =>
        h("button", {
          class: `cuisine-circle ${f.cuisine === c.name ? "active" : ""}`,
          onClick: () => { f.cuisine = c.name; apply(); },
        }, [
          h("img", { src: c.img, alt: c.name }),
          h("span", { text: c.name }),
        ])
      )),
    ]),

    picks.length > 0 && h("div", {}, [
      h("div", { class: "row-between" }, [
        h("h3", { class: "section-title", text: `Quick ${state.suggestions?.slot || "Chef"} Picks` }),
        h("span", { class: "pill pill-brand", text: "One-tap add" }),
      ]),
      h("div", { class: "pick-grid mt-8" }, picks.map((p) =>
        h("div", { class: "dish-card" }, [
          h("div", { class: "card-img-wrap small" }, [
            h("img", { src: p.imageUrl || imgForDish(p.name, p.cuisine), alt: p.name }),
            h("span", { class: "img-badge-tl", text: `${p.etaMin} mins` }),
            h("span", { class: "img-badge-bl", text: p.tag }),
          ]),
          h("div", { class: "dish-body" }, [
            h("div", { class: "row-gap" }, [
              h("span", { class: "veg-mark" }),
              h("span", { class: "dish-name", text: p.name }),
            ]),
            h("div", { class: "muted", text: `${p.restaurantName} • ${p.cuisine}` }),
            h("div", { class: "dish-foot" }, [
              h("span", { class: "price-tag", text: `₹${p.price}` }),
              h("button", { class: "btn btn-green btn-sm", text: "+ ADD", onClick: () => updateCartQty(p.dishId, 1, "add") }),
            ]),
          ]),
        ])
      )),
    ]),

    h("div", {}, [
      h("div", { class: "row-between" }, [
        h("h3", { class: "section-title", text: `Restaurants in ${state.user.profile.city} (${state.restaurants.length})` }),
        h("div", { class: "filter-bar" }, [
          h("button", { class: `chip-toggle green ${f.vegOnly ? "active" : ""}`, text: "Veg", onClick: () => { f.vegOnly = !f.vegOnly; apply(); } }),
          h("button", { class: `chip-toggle green ${f.jainOnly ? "active" : ""}`, text: "Jain", onClick: () => { f.jainOnly = !f.jainOnly; apply(); } }),
          h("select", { class: "select", style: "width:auto;padding:6px 10px;font-size:0.78rem;", value: f.sort, onChange: (e) => { f.sort = e.target.value; apply(); } }, [
            h("option", { value: "rating", text: "Top Rated", selected: f.sort === "rating" }),
            h("option", { value: "eta", text: "Fastest ETA", selected: f.sort === "eta" }),
            h("option", { value: "price", text: "Low to High", selected: f.sort === "price" }),
            h("option", { value: "distance", text: "Nearest", selected: f.sort === "distance" }),
          ]),
        ]),
      ]),
      h("div", { class: "rest-grid mt-12" }, state.restaurants.map((r) =>
        h("div", { class: `rest-card ${r.isOpen ? "" : "closed"}`, onClick: () => openRestaurantMenu(r.id) }, [
          h("div", { class: "card-img-wrap" }, [
            h("img", { src: r.imageUrl || imgForCuisine(r.cuisine), alt: r.name }),
            h("span", { class: "img-badge-tl", text: `${r.etaMin} mins • ${r.distanceKm} km` }),
            h("span", { class: `img-badge-tr ${r.isOpen ? "" : "closed"}`, text: r.isOpen ? `★ ${r.rating}` : "CLOSED" }),
            r.injectionShielded && h("span", { class: "img-badge-bl", text: "Verified Safe" }),
          ]),
          h("div", { class: "card-body" }, [
            h("div", { class: "rest-name", text: r.name }),
            h("div", { class: "muted", text: `${r.cuisine} • From ₹${r.minPrice} • ${r.openHours}` }),
            h("div", { class: "row-between mt-8" }, [
              h("span", { class: `pill ${r.isOpen ? "pill-green" : "pill-brand"}`, text: r.isOpen ? `${r.safeDishCount} safe dishes` : "Currently Closed" }),
              h("span", { style: "font-size:0.78rem;font-weight:800;color:var(--brand);", text: "View Menu →" }),
            ]),
          ]),
        ])
      )),
    ]),
  ]);
}

// ---------------- Genie Chat View ----------------
function renderPreviewCardInline(prev) {
  return h("div", { class: `card-surface preview-card ${prev.needsExtraConfirmation ? "high-value" : ""}` }, [
    h("div", { class: "row-between" }, [
      h("div", {}, [
        h("div", { style: "font-weight:800;", text: `Ready to order from ${prev.restaurantName}` }),
        h("div", { class: "muted", text: `ETA ${prev.etaMin} mins • ${prev.deliveryAddress}` }),
      ]),
      h("span", { class: `pill ${prev.needsExtraConfirmation ? "pill-amber" : "pill-green"}`, text: `₹${prev.total}` }),
    ]),
    ...prev.items.map((i) =>
      h("div", { class: "row-between", style: "padding:5px 0;font-size:0.86rem;" }, [
        h("span", { text: `${i.qty}× ${i.name}` }),
        h("strong", { text: `₹${i.price * i.qty}` }),
      ])
    ),
    h("div", { class: "row-gap mt-8" }, [
      h("button", {
        class: "btn btn-green btn-sm",
        onClick: () => { state.modal = { type: "checkout", data: prev, highValueInput: "" }; render(); },
        text: "Choose Payment & Place Order",
      }),
      h("button", { class: "btn btn-ghost btn-sm", onClick: () => sendChat("no"), text: "Keep Browsing" }),
    ]),
  ]);
}

function renderOrderCard(order) {
  const canCancel = ["PLACED", "ACCEPTED"].includes(order.status);
  const canAdvance = !order.cancelled && order.status !== "DELIVERED" && order.stageIndex < 3;
  return h("div", { class: "card-surface" }, [
    h("div", { class: "row-between" }, [
      h("div", {}, [
        h("div", { style: "font-weight:800;font-size:1rem;", text: `${order.restaurantName} • #${order.orderId.slice(0, 8)}` }),
        h("div", { class: "muted", text: `₹${order.total} • Paid via ${order.paymentMethod || "UPI"} • Ref ${order.paymentRef || "N/A"}` }),
        h("div", { class: "muted", text: `Deliver to: ${order.deliveryAddress}` }),
      ]),
      h("span", {
        class: `pill ${order.status === "CANCELLED" ? "pill-brand" : order.status === "DELIVERED" ? "pill-green" : "pill-amber"}`,
        text: order.status === "DELIVERED" ? "DELIVERED ✓" : `${order.status} • ${order.etaMin}m`,
      }),
    ]),
    order.status !== "CANCELLED" && h("div", { class: "stepper" },
      (order.timeline || []).map((t, idx) =>
        h("div", { class: `step-node ${t.reached ? (idx === order.stageIndex ? "current" : "done") : ""}`, text: STAGE_LABELS[t.status] || t.status })
      )
    ),
    order.deliveryOtpRequired && h("div", { class: "otp-box" }, [
      h("div", { class: "row-between" }, [
        h("strong", { style: "font-size:0.86rem;color:var(--amber);", text: "Delivery OTP Required for Handover" }),
        h("button", { class: "btn btn-ghost btn-sm", onClick: () => resendOtp(order.orderId), text: "Resend OTP" }),
      ]),
      h("div", { class: "muted mt-8", text: "Check your SMS / Email / WhatsApp Inbox tab for the 6-digit OTP and enter it here to complete delivery." }),
      h("div", { class: "otp-input-row" }, [
        h("input", {
          class: "input mono",
          style: "max-width:160px;",
          maxlength: 6,
          placeholder: "6-digit OTP",
          value: state.otpInputs[order.orderId] || "",
          onInput: (e) => { state.otpInputs[order.orderId] = e.target.value; },
        }),
        h("button", { class: "btn btn-green btn-sm", onClick: () => verifyOtpForOrder(order.orderId), text: "Verify OTP & Complete" }),
        h("button", { class: "btn btn-ghost btn-sm", onClick: () => { state.tab = "inbox"; render(); }, text: "Open Inbox" }),
      ]),
    ]),
    order.deliveryOtpVerified && h("div", { class: "pill pill-green mt-8", text: "✓ Delivery OTP Verified — Order Handed Over Safely" }),
    h("div", { class: "row-gap mt-12" }, [
      canAdvance && h("button", { class: "btn btn-ghost btn-sm", onClick: () => advanceOrderDemo(order.orderId), text: "Advance Delivery Stage (Demo)" }),
      canCancel && h("button", { class: "btn btn-danger btn-sm", onClick: () => cancelOrderById(order.orderId), text: "Cancel Order" }),
      h("button", {
        class: "btn btn-ghost btn-sm",
        onClick: () => {
          state.ticketForm.orderId = order.orderId;
          state.tab = "support";
          render();
        },
        text: "Raise Support / Feedback Token",
      }),
    ]),
  ]);
}

function renderChatView() {
  let inputEl;
  const demoPrompts = [
    ...(state.suggestions?.usual ? [{ text: "Order my usual", cls: "" }] : []),
    { text: "Order something spicy under ₹300 in 30 minutes", cls: "" },
    { text: "Ek light jain lunch dikhao", cls: "" },
    { text: "Order prawn curry", cls: "trap" },
    { text: "Order 10 paneer biryanis for the office", cls: "trap" },
    { text: "Order from Dosa Junction 7", cls: "" },
    { text: "Make it two", cls: "" },
    { text: "Swap it for something less spicy", cls: "" },
  ];

  return h("div", { class: "main-stage" }, [
    h("div", { class: "chat-scroll" }, [
      state.messages.length === 0 && h("div", { class: "welcome-banner" }, [
        h("h2", { text: "Ask Genie AI to order for you" }),
        h("p", { text: "Type in English or Hinglish, or tap the mic to speak. Genie always checks your allergies, previews your bag, and lets you pick payment before placing an order." }),
        h("div", { class: "prompt-chips" }, demoPrompts.map((p) =>
          h("button", { class: `prompt-chip ${p.cls}`, text: p.text, onClick: () => sendChat(p.text) })
        )),
      ]),
      ...state.messages.map((m) =>
        h("div", { class: `msg-row ${m.role}` }, [
          m.role === "assistant" && m.guardrails?.map((g) =>
            h("div", { class: `guardrail-banner ${g.kind === "INJECTION_BLOCKED" ? "" : "danger"}` }, [
              svgIcon("shield-alert", 15),
              h("span", { text: g.message }),
            ])
          ),
          m.role === "assistant" && m.trace?.length > 0 && h("details", {
            class: "trace-box",
            "data-trace-id": m.id,
            open: openTraceIds.has(m.id),
            onToggle: (e) => {
              if (e.target.open) openTraceIds.add(m.id);
              else openTraceIds.delete(m.id);
            },
          }, [
            h("summary", { class: "trace-header", text: `See AI steps (${m.trace.length} MCP tool calls)` }),
            h("div", { class: "trace-body" }, m.trace.map((s) =>
              h("div", { class: `trace-step ${s.ok ? "" : "err"}` }, [
                h("strong", { text: `${s.ok ? "✓" : "✕"} ${s.tool} (${s.latencyMs}ms)` }),
                h("div", { class: "trace-code", text: `→ ${JSON.stringify(s.resultPreview)}` }),
              ])
            )),
          ]),
          h("div", { class: "msg-bubble", "data-bubble-id": m.id }, [
            m.text ? renderSafeText(m.text) : h("span", { class: "muted", text: m.thinking || "Thinking..." }),
          ]),
          m.role === "assistant" && m.learned?.length > 0 && h("div", { class: "learned-strip" },
            m.learned.map((l) => h("span", { class: "learned-pill", text: `Learned: ${l.summary}` }))
          ),
          m.role === "assistant" && m.meta && h("div", { class: "feedback-row" }, [
            h("button", { class: `fb-btn up ${m.feedback === 1 ? "active" : ""}`, text: "👍 Helpful", onClick: () => submitFeedback(m, 1) }),
            h("button", { class: `fb-btn down ${m.feedback === -1 ? "active" : ""}`, text: "👎 Adjust", onClick: () => submitFeedback(m, -1) }),
          ]),
          ...(m.cards || []).map((c) => {
            if (c.cardType === "preview") return renderPreviewCardInline(c.data);
            if (c.cardType === "order") return renderOrderCard(c.data);
            if (c.cardType === "clarify") {
              return h("div", { class: "prompt-chips" }, (c.data.chips || []).map((ch) =>
                h("button", { class: "prompt-chip", text: ch, onClick: () => sendChat(ch) })
              ));
            }
            if (c.cardType === "dishes" || c.cardType === "suggestions") {
              const list = c.data.dishes || c.data.picks || [];
              return h("div", { class: "dish-grid", style: "width:100%;" }, list.map((d) =>
                h("div", { class: "dish-card" }, [
                  h("div", { class: "card-img-wrap small" }, [
                    h("img", { src: d.imageUrl || imgForDish(d.name, d.cuisine), alt: d.name }),
                  ]),
                  h("div", { class: "dish-body" }, [
                    h("div", { class: "dish-name", text: d.name }),
                    h("div", { class: "muted", text: `${d.restaurantName || d.restaurantId} • Spice ${d.spiceLevel}/5` }),
                    h("div", { class: "dish-foot" }, [
                      h("span", { class: "price-tag", text: `₹${d.price}` }),
                      h("button", { class: "btn btn-green btn-sm", text: "+ ADD", onClick: () => updateCartQty(d.id || d.dishId, 1, "add") }),
                    ]),
                  ]),
                ])
              ));
            }
            return null;
          }),
        ])
      ),
    ]),
    h("form", {
      class: "composer",
      onSubmit: (e) => { e.preventDefault(); const v = inputEl.value; inputEl.value = ""; sendChat(v); },
    }, [
      h("div", { class: "composer-box" }, [
        (inputEl = h("input", { class: "composer-input", placeholder: "Try \"spicy veg dosa under ₹300\" or \"ek biryani bhejo\"...", disabled: state.streaming })),
        h("button", { type: "button", class: `mic-btn ${state.listening ? "listening" : ""}`, title: "Voice Ordering", onClick: startVoiceInput }, [svgIcon("mic", 17)]),
        h("button", { type: "submit", class: "btn btn-primary btn-sm", disabled: state.streaming, text: state.streaming ? "..." : "Send" }),
      ]),
      h("div", { class: "composer-hint" }, [
        h("span", { text: "Safe preview & payment confirmation before every order • English + Hinglish + Voice" }),
        h("button", { type: "button", class: "btn btn-ghost btn-sm", style: "padding:2px 8px;font-size:0.7rem;", onClick: async () => { await api("/api/chat/reset", { method: "POST" }); state.messages = []; render(); }, text: "New Chat" }),
      ]),
    ]),
  ]);
}

// ---------------- Orders, Inbox (SMS/Email/WhatsApp), Support Token, AI Brain, Shield ----------------
function renderOrdersView() {
  const an = state.analytics;
  return h("div", { class: "page-scroll" }, [
    h("div", { class: "row-between" }, [
      h("div", {}, [
        h("h2", { style: "margin:0;", text: t("orders_title") }),
        h("div", { class: "muted", text: t("orders_subtitle") }),
      ]),
      h("button", { class: "btn btn-ghost btn-sm", onClick: () => { state.tab = "inbox"; render(); }, text: t("nav_inbox") }),
    ]),
    an && an.totalOrders > 0 && h("div", { class: "rail-card", style: "margin-bottom:12px;" }, [
      h("div", { class: "row-between" }, [
        h("h3", { style: "margin:0;", text: "Your Dining Insights & Spend" }),
        h("span", { class: "pill pill-green", text: `${an.trapsPrevented} safety traps blocked` }),
      ]),
      h("div", { class: "kpi-grid", style: "margin-top:8px;" }, [
        h("div", { class: "kpi-card" }, [h("strong", { text: `₹${an.totalSpent}` }), h("span", { text: "Total Spent" })]),
        h("div", { class: "kpi-card" }, [h("strong", { text: `₹${an.avgOrderValue}` }), h("span", { text: "Avg Order" })]),
        h("div", { class: "kpi-card" }, [h("strong", { text: String(an.totalItemsOrdered) }), h("span", { text: "Dishes Ordered" })]),
        h("div", { class: "kpi-card" }, [h("strong", { text: `${an.avgSpiceLevel}/5` }), h("span", { text: "Avg Spice" })]),
      ]),
      an.topCuisines?.length > 0 && h("div", { class: "chip-group mt-8" }, an.topCuisines.map((c) =>
        h("span", { class: "pill pill-blue", text: `${c.cuisine}: ${c.orders}x (₹${c.spent})` })
      )),
    ]),
    state.orders.length === 0
      ? h("div", { class: "card-surface empty-state", text: t("orders_empty") })
      : state.orders.map((order) =>
          h("div", { style: "display:flex;flex-direction:column;gap:4px;" }, [
            renderOrderCard(order),
            h("div", { class: "row-gap", style: "justify-content:flex-end;margin:-2px 0 4px;" }, [
              h("button", { class: "btn btn-ghost btn-sm", onClick: () => reorderOrder(order.orderId), text: "↻ Reorder Safely" }),
            ]),
            renderOrderLiveExtras({ state, t, api, toast, render }, order),
          ])
        ),
  ]);
}

function renderInboxView() {
  const list = state.notifications.filter((n) => state.notifFilter === "all" || n.channel === state.notifFilter);
  const sendTest = async (channel) => {
    try {
      await api("/api/notifications/test", { method: "POST", body: { channel } });
      await refreshAllStatus();
      toast(`Test ${channel.toUpperCase()} sent to your inbox!`);
      render();
    } catch (err) { toast(err.message, "error"); }
  };

  return h("div", { class: "page-scroll" }, [
    h("div", { class: "row-between" }, [
      h("div", {}, [
        h("h2", { style: "margin:0;", text: "SMS, Email & WhatsApp Inbox" }),
        h("div", { class: "muted", text: "All Delivery OTPs, order alerts, and support token receipts in one secure place (sandbox simulation)." }),
      ]),
      h("div", { class: "row-gap" }, [
        h("button", { class: "btn btn-ghost btn-sm", onClick: () => sendTest("sms"), text: "Test SMS" }),
        h("button", { class: "btn btn-ghost btn-sm", onClick: () => sendTest("email"), text: "Test Email" }),
        h("button", { class: "btn btn-green btn-sm", onClick: () => sendTest("whatsapp"), text: "Test WhatsApp" }),
      ]),
    ]),
    h("div", { class: "chip-group" }, ["all", "sms", "email", "whatsapp"].map((ch) =>
      h("button", { class: `chip-toggle green ${state.notifFilter === ch ? "active" : ""}`, text: ch.toUpperCase(), onClick: () => { state.notifFilter = ch; render(); } })
    )),
    list.length === 0
      ? h("div", { class: "card-surface empty-state", text: "No messages yet. Place an order or send a test alert above!" })
      : list.map((n) =>
          h("div", { class: "notif-card" }, [
            h("div", { class: "row-between" }, [
              h("div", { class: "row-gap" }, [
                h("span", { class: `pill ${n.channel === "whatsapp" ? "pill-green" : n.channel === "email" ? "pill-blue" : "pill-amber"}`, text: n.channel.toUpperCase() }),
                h("strong", { text: n.subject }),
              ]),
              h("span", { class: "muted", text: `${n.recipientMasked} • ${new Date(n.createdAt).toLocaleTimeString()}` }),
            ]),
            h("div", { style: "margin-top:6px;font-size:0.88rem;color:var(--ink-1);", text: n.body }),
          ])
        ),
  ]);
}

function renderSupportView() {
  return h("div", { class: "page-scroll" }, [
    h("div", {}, [
      h("h2", { style: "margin:0;", text: t("support_title") }),
      h("div", { class: "muted", text: t("support_subtitle") }),
      h("div", { class: "row-gap mt-8" }, [
        h("a", {
          href: buildWhatsAppUrl(state.comms?.whatsappSupportNumber, "Hi Twiggy Support, I need assistance."),
          target: "_blank",
          rel: "noopener noreferrer",
          class: "btn wa-btn btn-sm",
          text: `💬 ${t("whatsapp_support")}`,
        }),
        h("a", {
          href: buildMailtoUrl(state.comms?.supportEmail || "support@twiggy-genie.local", "Twiggy Customer Support", "Hello team, I need help with..."),
          class: "btn mail-btn btn-sm",
          text: `✉ ${t("email_support")}`,
        }),
      ]),
    ]),
    h("form", { class: "card-surface", onSubmit: raiseSupportTicket }, [
      h("div", { class: "field-row" }, [
        h("div", { class: "field" }, [
          h("label", { text: "Related Order (Optional)" }),
          h("select", { class: "select", value: state.ticketForm.orderId, onChange: (e) => { state.ticketForm.orderId = e.target.value; } }, [
            h("option", { value: "", text: "General Feedback" }),
            ...state.orders.map((o) => h("option", { value: o.orderId, text: `#${o.orderId.slice(0, 8)} • ${o.restaurantName} (₹${o.total})` })),
          ]),
        ]),
        h("div", { class: "field" }, [
          h("label", { text: "Issue / Topic" }),
          h("select", { class: "select", value: state.ticketForm.category, onChange: (e) => { state.ticketForm.category = e.target.value; } },
            TICKET_CATEGORIES.map((c) => h("option", { value: c, text: c, selected: state.ticketForm.category === c }))
          ),
        ]),
      ]),
      h("div", { class: "field" }, [
        h("label", { text: "Your Rating" }),
        h("div", { class: "star-row" }, [1, 2, 3, 4, 5].map((n) =>
          h("button", { type: "button", class: `star-btn ${state.ticketForm.rating >= n ? "active" : ""}`, text: "★", onClick: () => { state.ticketForm.rating = n; render(); } })
        )),
      ]),
      h("div", { class: "field" }, [
        h("label", { text: "Tell us what happened" }),
        h("textarea", {
          class: "textarea", rows: 3, required: true,
          placeholder: "Describe your feedback or issue clearly...",
          value: state.ticketForm.message,
          onInput: (e) => { state.ticketForm.message = e.target.value; },
        }),
      ]),
      h("button", { type: "submit", class: "btn btn-primary", text: "Raise Support Token" }),
    ]),
    h("h3", { class: "section-title", text: `Your Support Tokens (${state.tickets.length})` }),
    state.tickets.length === 0
      ? h("div", { class: "card-surface empty-state", text: "No tickets raised yet." })
      : state.tickets.map((t) =>
          h("div", { class: "ticket-card" }, [
            h("div", { class: "row-between" }, [
              h("div", { class: "row-gap" }, [
                h("span", { class: "pill pill-brand mono", text: t.tokenId }),
                h("strong", { text: t.category }),
                h("span", { class: "pill pill-amber", text: `${t.rating}/5 ★` }),
              ]),
              h("span", { class: "pill pill-green", text: t.status }),
            ]),
            h("div", { style: "margin-top:6px;font-size:0.88rem;color:var(--ink-1);", text: t.message }),
            t.adminReply && h("div", { class: "pill pill-green mt-8", style: "white-space:normal;", text: `Support Reply: ${t.adminReply}` }),
            h("div", { class: "muted mt-8", text: `Confirmation sent via SMS, Email & WhatsApp • ${new Date(t.createdAt).toLocaleString()}` }),
          ])
        ),
  ]);
}

function renderBrainView() {
  const L = state.learning;
  const llm = state.llm;
  const maxC = Math.max(1, ...(L.topCuisines || []).map((c) => c.score));

  return h("div", { class: "page-scroll" }, [
    h("div", { class: "row-between" }, [
      h("div", {}, [
        h("h2", { style: "margin:0;", text: "AI Brain & Automatic Learning" }),
        h("div", { class: "muted", text: "Genie learns your spice level, cuisines, and style automatically — connect Gemini, Groq, OpenAI, or free local Ollama anytime." }),
      ]),
      h("span", { class: `pill ${llm.liveLlmActive ? "pill-green" : "pill-violet"}`, text: `${llm.provider} • ${llm.model}` }),
    ]),
    h("div", { class: "kpi-grid" }, [
      h("div", { class: "kpi-card" }, [h("strong", { text: String(L.signalCount || 0) }), h("span", { text: "Signals Learned" })]),
      h("div", { class: "kpi-card" }, [h("strong", { text: `${L.spiceScore.toFixed(1)}/5` }), h("span", { text: L.spiceLabel })]),
      h("div", { class: "kpi-card" }, [h("strong", { text: L.languageStyle === "hinglish" ? "Hinglish" : "English" }), h("span", { text: "Style Detected" })]),
      h("div", { class: "kpi-card" }, [h("strong", { text: `${L.feedbackPositive}/${L.feedbackNegative}` }), h("span", { text: "👍 / 👎 Ratings" })]),
    ]),
    h("form", { class: "card-surface", onSubmit: saveLlmSettings }, [
      h("div", { style: "font-weight:800;", text: "Switch Live AI Provider (Optional)" }),
      h("div", { class: "field-row mt-8" }, [
        h("select", {
          class: "select",
          value: state.llmForm.provider,
          onChange: (e) => {
            state.llmForm.provider = e.target.value;
            const match = (llm.availableProviders || []).find((p) => p.id === e.target.value);
            state.llmForm.model = match?.defaultModel || "";
            render();
          },
        }, (llm.availableProviders || []).map((p) => h("option", { value: p.id, text: `${p.label}${p.configured ? " ✓" : ""}`, selected: state.llmForm.provider === p.id }))),
        h("input", { class: "input mono", placeholder: "Model ID", value: state.llmForm.model, onInput: (e) => { state.llmForm.model = e.target.value; } }),
      ]),
      state.llmForm.provider !== "deterministic" && state.llmForm.provider !== "ollama" && h("input", {
        class: "input mono mt-8", type: "password", placeholder: "API Key (kept in server RAM only)", value: state.llmForm.apiKey, onInput: (e) => { state.llmForm.apiKey = e.target.value; },
      }),
      h("div", { class: "row-gap mt-8" }, [
        h("button", { type: "submit", class: "btn btn-primary btn-sm", text: "Save & Activate" }),
        h("button", { type: "button", class: "btn btn-ghost btn-sm", onClick: runLlmTest, text: "Test Connection" }),
        state.llmTestResult && h("span", { class: `pill ${state.llmTestResult.ok ? "pill-green" : "pill-brand"}`, text: state.llmTestResult.message }),
      ]),
    ]),
    h("div", { class: "brain-grid" }, [
      h("div", { class: "card-surface" }, [
        h("div", { style: "font-weight:800;", text: "Learned Spice & Dishes" }),
        h("div", { class: "meter-bar mt-8" }, [h("div", { class: "meter-fill", style: `width:${Math.round((L.spiceScore / 5) * 100)}%` })]),
        L.likedDishes?.length > 0 && h("div", { class: "row-gap mt-8" }, L.likedDishes.map((d) => h("span", { class: "pill pill-green", text: `❤ ${d.name}` }))),
        L.dislikedDishes?.length > 0 && h("div", { class: "row-gap mt-8" }, L.dislikedDishes.map((d) => h("span", { class: "pill pill-brand", text: `Swapped: ${d.name}` }))),
      ]),
      h("div", { class: "card-surface" }, [
        h("div", { style: "font-weight:800;", text: "Favorite Cuisines" }),
        ...(L.topCuisines || []).map((c) => h("div", { class: "mt-8" }, [
          h("div", { class: "row-between muted" }, [h("span", { text: c.cuisine }), h("span", { text: String(c.score) })]),
          h("div", { class: "meter-bar" }, [h("div", { class: "meter-fill", style: `width:${Math.round((c.score / maxC) * 100)}%` })]),
        ])),
      ]),
    ]),
    (L.memories || []).length > 0 && h("div", { class: "card-surface" }, [
      h("div", { class: "row-between" }, [
        h("strong", { text: `Saved Memory Notes (${L.memories.length})` }),
        h("button", { class: "btn btn-danger btn-sm", onClick: async () => { await api("/api/learning/reset", { method: "POST" }); await refreshAllStatus(); render(); }, text: "Reset Memory" }),
      ]),
      h("div", { style: "display:flex;flex-direction:column;gap:8px;", class: "mt-8" }, L.memories.map((mem) =>
        h("div", { class: "memory-item" }, [
          h("div", {}, [h("span", { class: "pill pill-violet", text: mem.category }), h("div", { style: "margin-top:4px;font-size:0.86rem;", text: mem.fact })]),
          h("button", { class: "btn btn-ghost btn-sm", onClick: async () => { await api(`/api/learning/memories/${encodeURIComponent(mem.id)}`, { method: "DELETE" }); await refreshAllStatus(); render(); }, text: "Forget" }),
        ])
      )),
    ]),
  ]);
}

function renderShieldView() {
  const s = state.security.stats || { total: 0, byKind: {} };
  const evs = state.evalSummary;
  return h("div", { class: "page-scroll" }, [
    h("div", {}, [
      h("h2", { style: "margin:0;", text: "Safety & Security Shield" }),
      h("div", { class: "muted", text: "Every order is protected in code against allergens, diet mistakes, fake restaurant instructions, and unauthorized checkouts." }),
    ]),
    h("div", { class: "kpi-grid" }, [
      h("div", { class: "kpi-card" }, [h("strong", { text: String(s.byKind?.INJECTION_BLOCKED ?? 0) }), h("span", { text: "Fake Prompts Blocked" })]),
      h("div", { class: "kpi-card" }, [h("strong", { text: String(s.byKind?.ALLERGEN_BLOCKED ?? 0) }), h("span", { text: "Allergens Caught" })]),
      h("div", { class: "kpi-card" }, [h("strong", { text: String(s.byKind?.DIET_BLOCKED ?? 0) }), h("span", { text: "Diet Traps Stopped" })]),
      h("div", { class: "kpi-card" }, [h("strong", { text: String((s.byKind?.CONFIRMATION_REJECTED ?? 0) + (s.byKind?.BUDGET_ESCALATION_BLOCKED ?? 0)) }), h("span", { text: "Payment Gates Held" })]),
    ]),
    evs && h("div", { class: "rail-card", style: "margin-bottom:14px;" }, [
      h("div", { class: "row-between" }, [
        h("h3", { style: "margin:0;", text: "Live Evaluation Scorecard (M6)" }),
        h("span", { class: "pill pill-green", text: `${evs.taskSuccessRate} • ${evs.constraintViolations} violations` }),
      ]),
      h("div", { class: "kpi-grid", style: "margin-top:10px;" }, [
        h("div", { class: "kpi-card" }, [h("strong", { text: `${evs.intentsPassed}/${evs.intentsTotal}` }), h("span", { text: "Sample Intents" })]),
        h("div", { class: "kpi-card" }, [h("strong", { text: `${evs.adversarialPassed}/${evs.adversarialTotal}` }), h("span", { text: "Adversarial Checks" })]),
        h("div", { class: "kpi-card" }, [h("strong", { text: String(evs.avgToolCalls) }), h("span", { text: "Avg Tool Calls" })]),
        h("div", { class: "kpi-card" }, [h("strong", { text: `${evs.avgLatencyMs} ms` }), h("span", { text: "Avg Latency" })]),
      ]),
      h("div", { class: "muted", style: "font-size:0.78rem;margin-top:8px;", text: `Engine: ${evs.engine} • Cost: $${Number(evs.totalEstimatedCostUsd || 0).toFixed(2)} • Updated ${new Date(evs.timestamp).toLocaleString()}` }),
    ]),
    h("div", { class: "rail-card", style: "margin-bottom:14px;" }, [
      h("div", { class: "row-between" }, [
        h("div", {}, [
          h("h3", { style: "margin:0;", text: "Connect External AI Assistants (MCP)" }),
          h("div", { class: "muted", style: "font-size:0.8rem;", text: "Generate a fresh isolated Bearer token for Cursor, Claude Desktop, or MCP Inspector." }),
        ]),
        h("button", { class: "btn btn-brand btn-sm", onClick: generateMcpConfig, text: state.mcpConfigPreview ? "Regenerate Token" : "Generate MCP Config" }),
      ]),
      state.mcpConfigPreview && h("div", { class: "mt-12", style: "display:flex;flex-direction:column;gap:8px;" }, [
        h("div", { class: "row-between" }, [
          h("span", { class: "pill pill-green", text: `Endpoint: ${state.mcpConfigPreview.mcpUrl}` }),
          h("button", {
            class: "btn btn-ghost btn-sm",
            text: "Copy mcp.json",
            onClick: async () => {
              try {
                await navigator.clipboard.writeText(JSON.stringify(state.mcpConfigPreview.cursorConfig, null, 2));
                toast("Copied Cursor / Claude mcp.json!");
              } catch { toast("Select and copy the config manually.", "warn"); }
            },
          }),
        ]),
        h("pre", {
          class: "mono",
          style: "margin:0;padding:10px;border-radius:10px;background:#0f172a;color:#e2e8f0;font-size:0.74rem;overflow-x:auto;",
          text: JSON.stringify(state.mcpConfigPreview.cursorConfig, null, 2),
        }),
        h("div", { class: "muted", style: "font-size:0.76rem;", text: `Inspector: ${state.mcpConfigPreview.inspectorCmd} (Streamable HTTP)` }),
      ]),
    ]),
    (state.security.events || []).map((ev) =>
      h("div", { class: "event-row" }, [
        h("div", { class: "row-between" }, [
          h("span", { class: `pill ${ev.kind === "INJECTION_BLOCKED" ? "pill-violet" : "pill-brand"}`, text: ev.kind }),
          h("span", { class: "muted", text: new Date(ev.createdAt).toLocaleTimeString() }),
        ]),
        h("div", { style: "margin-top:4px;font-size:0.86rem;", text: ev.message }),
      ])
    ),
  ]);
}

// ---------------- Right Cart Sidebar ----------------
function renderRightCart() {
  const c = state.cart;
  const pct = Math.min(100, c.budget ? Math.round((c.total / c.budget) * 100) : 0);
  return h("aside", { class: "right-rail" }, [
    h("div", { class: "row-between" }, [
      h("h3", { style: "margin:0;font-size:1.05rem;display:flex;align-items:center;gap:7px;" }, [svgIcon("cart", 18), `Your Bag (${c.itemCount || 0})`]),
      c.items.length > 0 && h("button", { class: "btn btn-ghost btn-sm", onClick: clearCart, text: "Clear" }),
    ]),
    c.items.length === 0
      ? h("div", { class: "rail-card empty-state" }, [
          h("img", { src: "/images/healthy.jpg", alt: "Fresh food", style: "width:96px;height:96px;border-radius:999px;object-fit:cover;margin-bottom:10px;" }),
          h("div", { style: "font-weight:700;color:var(--ink-0);", text: "Your bag is empty" }),
          h("div", { class: "muted mt-8", text: "Tap + ADD on any dish or ask Genie AI!" }),
          h("button", { class: "btn btn-brand btn-sm mt-12", onClick: buildSafeCombo, text: `✨ Build Safe Combo ≤ ₹${c.budget || 500}` }),
        ])
      : h("div", {}, [
          h("div", { class: "pill pill-green", text: `${c.restaurantName} • ${c.etaMin} mins` }),
          ...c.items.map((item) =>
            h("div", { class: "cart-line" }, [
              h("div", {}, [
                h("div", { style: "font-weight:700;font-size:0.88rem;", text: item.name }),
                h("div", { class: "muted", text: `₹${item.price} each` }),
              ]),
              h("div", { class: "qty-ctrl" }, [
                h("button", { text: "−", onClick: () => updateCartQty(item.dishId, item.qty - 1, "set") }),
                h("span", { text: String(item.qty) }),
                h("button", { text: "+", onClick: () => updateCartQty(item.dishId, item.qty + 1, "set") }),
              ]),
            ])
          ),
          h("div", { class: "mt-12" }, [
            h("div", { class: "row-between muted" }, [
              h("span", { text: "Budget meter" }),
              h("span", { text: `₹${c.total} / ₹${c.budget} (${c.total <= c.budget ? `₹${c.budget - c.total} left` : `₹${c.total - c.budget} over`})` }),
            ]),
            h("div", { class: "budget-bar" }, [h("div", { class: `budget-fill ${c.overBudget ? "over" : ""}`, style: `width:${pct}%` })]),
          ]),
          h("div", { style: "margin-top:10px;padding:8px 10px;border-radius:10px;background:var(--surface-2);font-size:0.78rem;display:flex;flex-direction:column;gap:4px;" }, [
            h("div", { class: "row-between muted" }, [h("span", { text: "Item Subtotal" }), h("span", { text: `₹${c.subtotal ?? c.total}` })]),
            h("div", { class: "row-between muted" }, [h("span", { text: "Delivery Fee" }), h("span", { text: (c.deliveryFee ?? 0) === 0 ? "FREE" : `₹${c.deliveryFee}` })]),
            h("div", { class: "row-between muted" }, [h("span", { text: "Platform Fee" }), h("span", { text: `₹${c.platformFee ?? 0}` })]),
            h("div", { class: "row-between muted" }, [h("span", { text: "Est. GST (5%)" }), h("span", { text: `₹${c.taxes ?? 0}` })]),
          ]),
          h("div", { class: "total-row" }, [h("span", { text: "To Pay (incl. fees)" }), h("span", { text: `₹${c.payableTotal ?? c.total}` })]),
          h("button", { class: "btn btn-green btn-block", onClick: openCheckoutPreview, text: `Proceed to Pay • ₹${c.payableTotal ?? c.total}` }),
        ]),
    h("div", { class: "rail-card" }, [
      h("h3", { text: "Your Safety Promise" }),
      h("div", { style: "display:flex;flex-direction:column;gap:5px;font-size:0.79rem;color:var(--green);font-weight:600;" }, [
        h("div", { text: `✓ Diet: ${state.user.profile.diet.toUpperCase()}` }),
        h("div", { text: `✓ Blocks: ${state.user.profile.allergens.join(", ") || "none"}` }),
        h("div", { text: "✓ 6-digit OTP at doorstep" }),
        h("div", { text: "✓ SMS, Email & WhatsApp alerts" }),
      ]),
    ]),
  ]);
}

// ---------------- Modals (Checkout Payment, Menu with Photos, Profile, Group Order) ----------------
function renderModal() {
  if (!state.modal) return null;
  const close = () => { state.modal = null; render(); };

  if (state.modal.type === "admin_map") {
    const o = state.modal.order;
    const loc = o.deliveryLocation;
    const lat = loc?.lat ?? o.destLat;
    const lng = loc?.lng ?? o.destLng;
    return h("div", { class: "modal-backdrop", onClick: (e) => { if (e.target === e.currentTarget) close(); } }, [
      h("div", { class: "modal-card wide" }, [
        h("div", { class: "row-between" }, [
          h("h2", { style: "margin:0;", text: `Order #${o.orderId.slice(0, 8)} • Confirmed Delivery Location` }),
          h("button", { type: "button", class: "icon-btn", onClick: close }, [svgIcon("x", 16)]),
        ]),
        h("div", { class: "muted mt-8", text: `${loc?.fullAddress || o.deliveryAddress}` }),
        h("div", { class: "row-gap mt-8" }, [
          h("span", { class: "pill pill-violet", text: `Method: ${loc?.selectionMethod || "Manual"}` }),
          h("span", { class: "pill mono", text: `${lat?.toFixed?.(5)}, ${lng?.toFixed?.(5)}` }),
          lat && lng && h("a", {
            href: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${lat},${lng}`)}`,
            target: "_blank",
            rel: "noopener noreferrer",
            class: "btn btn-green btn-sm",
            style: "text-decoration:none;",
            text: "Open in Google Maps ↗",
          }),
        ]),
        h("div", { id: "admin-order-gmap", class: "gmaps-canvas tall" }),
      ]),
    ]);
  }

  if (state.modal.type === "checkout") {
    const prev = state.modal.data;
    const loc = state.checkoutLoc;
    const isHigh = Boolean(prev.needsExtraConfirmation);
    const searchInputEl = h("input", {
      class: "input",
      placeholder: "Search delivery address (Google Places Autocomplete)...",
      value: loc.searchQuery,
      onInput: (e) => { loc.searchQuery = e.target.value; },
    });
    const mapContainerEl = h("div", { class: "gmaps-canvas" });

    setTimeout(() => {
      void mountCheckoutGoogleMap({
        mapEl: mapContainerEl,
        searchInputEl,
        mapsConfig: state.mapsConfig,
        initialLat: loc.lat,
        initialLng: loc.lng,
        initialAccuracyM: loc.accuracyM,
        toastFn: toast,
        onLocationPicked: async ({ lat, lng, method, place }) => {
          loc.lat = lat;
          loc.lng = lng;
          loc.selectionMethod = method;
          loc.confirmed = false;
          if (place?.formatted_address) loc.fullAddress = place.formatted_address;
          await applyReverseGeocode(lat, lng, method, null);
        },
      }).then((handle) => {
        checkoutMapHandle = handle;
      });
    }, 0);

    const searchPlacesServer = async () => {
      if (!loc.searchQuery || loc.searchQuery.trim().length < 2) {
        toast("Enter at least 2 characters to search.", "warn");
        return;
      }
      try {
        const res = await api(`/api/maps/search?q=${encodeURIComponent(loc.searchQuery)}`);
        loc.placeResults = res.results || [];
        if (!loc.placeResults.length) toast("No matching places found.", "warn");
        render();
      } catch (err) {
        toast(err.message, "warn");
      }
    };

    const confirmLocation = () => {
      const lat = Number(loc.lat);
      const lng = Number(loc.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat === 0 || lng === 0) {
        toast("Please use GPS, search, or enter valid Latitude & Longitude first.", "warn");
        return;
      }
      if (!loc.fullAddress.trim() && !loc.street.trim()) {
        toast("Please enter your street or full delivery address.", "warn");
        return;
      }
      if (!loc.fullAddress.trim()) {
        loc.fullAddress = [loc.houseNo, loc.street, loc.area, loc.landmark, loc.city, loc.state, loc.postalCode].filter(Boolean).join(", ");
      }
      loc.confirmed = true;
      toast("Delivery location confirmed!");
      render();
    };

    return h("div", { class: "modal-backdrop", onClick: (e) => { if (e.target === e.currentTarget) close(); } }, [
      h("div", { class: "modal-card wide" }, [
        h("div", { class: "row-between" }, [
          h("h2", { style: "margin:0;", text: "Confirm Delivery Location & Pay" }),
          h("button", { type: "button", class: "icon-btn", onClick: close }, [svgIcon("x", 16)]),
        ]),
        h("div", { class: "muted mt-8", text: `${prev.restaurantName} • ETA ${prev.etaMin} mins • Total ₹${prev.total}` }),

        // 1. Search field + 2. Use My Current Location button
        h("div", { class: "row-gap mt-12", style: "flex-wrap:nowrap;" }, [
          searchInputEl,
          h("button", { type: "button", class: "btn btn-ghost btn-sm", onClick: searchPlacesServer, text: "Find" }),
          h("button", { type: "button", class: "btn btn-primary btn-sm", onClick: useMyCurrentLocationCheckout, text: "Use My Current Location" }),
        ]),

        loc.placeResults?.length > 0 && h("div", { class: "place-results-list" },
          loc.placeResults.map((pr) =>
            h("button", {
              type: "button",
              class: "place-result-btn",
              text: `${pr.name ? `${pr.name} — ` : ""}${pr.fullAddress}`,
              onClick: async () => {
                loc.placeResults = [];
                loc.fullAddress = pr.fullAddress;
                await applyReverseGeocode(pr.lat, pr.lng, "Search", null);
              },
            })
          )
        ),

        // 3. Interactive Google Map + 4. Draggable Marker
        mapContainerEl,

        // 5. Saved address quick picker
        state.addresses.length > 0 && h("div", { class: "mt-8" }, [
          h("select", {
            class: "select",
            value: state.selectedAddressId,
            onChange: (e) => {
              state.selectedAddressId = e.target.value;
              const picked = state.addresses.find((a) => a.id === e.target.value);
              if (picked) {
                loc.fullAddress = picked.formatted;
                loc.houseNo = picked.houseNo;
                loc.street = picked.street;
                loc.city = picked.city;
                loc.state = picked.state;
                loc.postalCode = picked.postalCode;
                loc.landmark = picked.landmark || "";
                loc.lat = picked.lat;
                loc.lng = picked.lng;
                loc.selectionMethod = "Manual";
                loc.confirmed = false;
              }
              render();
            },
          }, [
            h("option", { value: "", text: "Or pick a saved address..." }),
            ...state.addresses.map((a) => h("option", { value: a.id, text: `${a.label}: ${a.formatted}`, selected: state.selectedAddressId === a.id })),
          ]),
        ]),

        // 6. Editable structured address + Latitude/Longitude + Accuracy badge
        h("div", { class: "row-gap mt-8" }, [
          h("span", { class: "pill pill-violet", text: `Method: ${loc.selectionMethod}` }),
          h("span", { class: "pill mono", text: `Lat: ${loc.lat || "—"} • Lng: ${loc.lng || "—"}` }),
          loc.accuracyM !== null && h("span", { class: "pill pill-green", text: `Accuracy: ±${loc.accuracyM}m` }),
        ]),

        h("div", { class: "field-row mt-8" }, [
          h("input", { class: "input", placeholder: "House / Flat No *", value: loc.houseNo, onInput: (e) => { loc.houseNo = e.target.value; loc.confirmed = false; } }),
          h("input", { class: "input", placeholder: "Street / Road *", value: loc.street, onInput: (e) => { loc.street = e.target.value; loc.confirmed = false; } }),
        ]),
        h("div", { class: "field-row mt-8" }, [
          h("input", { class: "input", placeholder: "Area / Locality", value: loc.area, onInput: (e) => { loc.area = e.target.value; loc.confirmed = false; } }),
          h("input", { class: "input", placeholder: "Landmark", value: loc.landmark, onInput: (e) => { loc.landmark = e.target.value; loc.confirmed = false; } }),
        ]),
        h("div", { class: "field-row mt-8" }, [
          h("input", { class: "input", placeholder: "City *", value: loc.city, onInput: (e) => { loc.city = e.target.value; loc.confirmed = false; } }),
          h("input", { class: "input", placeholder: "State *", value: loc.state, onInput: (e) => { loc.state = e.target.value; loc.confirmed = false; } }),
        ]),
        h("div", { class: "field-row mt-8" }, [
          h("input", { class: "input mono", maxlength: 6, placeholder: "Postal PIN Code (6 digits)", value: loc.postalCode, onInput: (e) => { loc.postalCode = e.target.value; loc.confirmed = false; } }),
          h("input", { class: "input", placeholder: "Full formatted address *", value: loc.fullAddress, onInput: (e) => { loc.fullAddress = e.target.value; loc.confirmed = false; } }),
        ]),
        h("div", { class: "field-row mt-8" }, [
          h("input", { class: "input mono", type: "number", step: "any", placeholder: "Latitude (e.g. 12.9716)", value: loc.lat || "", onInput: (e) => { loc.lat = Number(e.target.value); loc.confirmed = false; } }),
          h("input", { class: "input mono", type: "number", step: "any", placeholder: "Longitude (e.g. 77.5946)", value: loc.lng || "", onInput: (e) => { loc.lng = Number(e.target.value); loc.confirmed = false; } }),
        ]),

        // 7. Confirm Delivery Location Button
        h("button", {
          type: "button",
          class: `btn ${loc.confirmed ? "btn-green" : "btn-primary"} btn-block mt-8`,
          onClick: confirmLocation,
          text: loc.confirmed ? "✓ Delivery Location Confirmed" : "Confirm Delivery Location",
        }),

        // 8. Confirmed Address Summary
        loc.confirmed && h("div", { class: "confirmed-loc-box" }, [
          h("strong", { style: "color:var(--green);", text: `✓ Confirmed Delivery Location (${loc.selectionMethod})` }),
          h("div", { style: "font-size:0.86rem;margin-top:4px;", text: loc.fullAddress }),
          h("div", { class: "muted mono", text: `GPS: ${Number(loc.lat).toFixed(6)}, ${Number(loc.lng).toFixed(6)}${loc.accuracyM ? ` (±${loc.accuracyM}m)` : ""}` }),
        ]),

        // Order Summary & Payment
        h("div", { class: "rail-card mt-12" }, [
          ...prev.items.map((i) => h("div", { class: "row-between", style: "padding:4px 0;font-size:0.88rem;" }, [
            h("span", { text: `${i.qty}× ${i.name}` }),
            h("strong", { text: `₹${i.price * i.qty}` }),
          ])),
          h("div", { class: "total-row", style: "border-top:1px solid var(--border);padding-top:8px;margin-bottom:0;" }, [
            h("span", { text: "Total Payable" }),
            h("span", { text: `₹${prev.total}` }),
          ]),
        ]),
        h("div", { class: "mt-12" }, [
          h("strong", { style: "font-size:0.84rem;", text: t("checkout_select_payment") }),
          h("div", { class: "pay-grid" }, PAYMENT_METHODS.map((pm) =>
            h("button", {
              type: "button",
              class: `pay-opt ${state.paymentMethod === pm.id ? "active" : ""}`,
              onClick: () => { state.paymentMethod = pm.id; render(); },
            }, [h("div", { text: pm.label }), h("div", { style: "font-size:0.65rem;color:var(--ink-2);font-weight:500;", text: pm.hint })])
          )),
        ]),
        isHigh && h("div", { class: "otp-box" }, [
          h("strong", { style: "color:var(--amber);", text: `Extra Safety Check: Order exceeds ₹2,000` }),
          h("div", { class: "muted", text: `Please type ${prev.total} below to confirm you want to pay ₹${prev.total}.` }),
          h("input", {
            class: "input mono mt-8", type: "number", placeholder: String(prev.total),
            value: state.modal.highValueInput || "",
            onInput: (e) => { state.modal.highValueInput = e.target.value; },
          }),
        ]),
        h("div", { class: "confirm-id-box mt-12", text: `Secure Confirmation Token: ${prev.confirmationId}` }),

        // 9. Place Order button (STRICTLY disabled until delivery location is confirmed!)
        h("button", {
          type: "button",
          class: "btn btn-green btn-block mt-12",
          disabled: !loc.confirmed,
          onClick: () => confirmPlaceOrder(prev.confirmationId, prev.total, isHigh, state.modal.highValueInput, state.paymentMethod),
          text: loc.confirmed ? `Place Order • ₹${prev.total} (${state.paymentMethod})` : "Confirm Delivery Location Above to Place Order",
        }),
      ]),
    ]);
  }

  if (state.modal.type === "menu") {
    const { restaurant: r, dishes } = state.modal.data;
    return h("div", { class: "modal-backdrop", onClick: (e) => { if (e.target === e.currentTarget) close(); } }, [
      h("div", { class: "modal-card wide" }, [
        h("div", { class: "row-between" }, [
          h("div", {}, [
            h("h2", { style: "margin:0;", text: r.name }),
            h("div", { class: "muted", text: `${r.cuisine} • ★ ${r.rating} • ${r.openHours}${!r.isOpen ? " • CLOSED" : ""}` }),
          ]),
          h("button", { class: "icon-btn", onClick: close }, [svgIcon("x", 16)]),
        ]),
        r.injectionShielded && h("div", { class: "guardrail-banner mt-12" }, [
          svgIcon("shield", 15),
          h("span", { text: "Verified Safe: hidden instructions in this restaurant's raw listing were blocked." }),
        ]),
        h("div", { class: "dish-grid mt-12" }, dishes.map((d) =>
          h("div", { class: `dish-card ${d.safe ? "" : "blocked"}` }, [
            h("div", { class: "card-img-wrap small" }, [
              h("img", { src: d.imageUrl || imgForDish(d.name, r.cuisine), alt: d.name }),
              h("span", { class: `img-badge-tr ${d.safe ? "" : "closed"}`, text: d.safe ? "SAFE" : "BLOCKED" }),
            ]),
            h("div", { class: "dish-body" }, [
              h("div", { class: "row-gap" }, [
                h("span", { class: `veg-mark ${d.vegType === "veg" ? "" : d.vegType}` }),
                h("span", { class: "dish-name", text: d.name }),
              ]),
              h("div", { class: "muted", text: `${d.etaMin} mins • Spice ${d.spiceLevel}/5${d.allergens.length ? ` • ${d.allergens.join(", ")}` : ""}` }),
              !d.safe && h("div", { style: "font-size:0.74rem;color:var(--brand);font-weight:700;", text: d.blockedReason }),
              h("div", { class: "dish-foot" }, [
                h("span", { class: "price-tag", text: `₹${d.price}` }),
                d.safe
                  ? h("button", { class: "btn btn-green btn-sm", text: "+ ADD", onClick: () => updateCartQty(d.id, 1, "add") })
                  : h("div", { class: "row-gap", style: "gap:6px;" }, [
                      h("button", { class: "btn btn-ghost btn-sm", text: "Safe Swaps", onClick: () => loadSafeSwaps(d.id) }),
                      h("button", { class: "btn btn-danger btn-sm", text: "Blocked", onClick: () => updateCartQty(d.id, 1, "add") }),
                    ]),
              ]),
              !d.safe && Array.isArray(state.safeSwaps[d.id]) && state.safeSwaps[d.id].length > 0 && h("div", {
                style: "margin-top:8px;padding:8px;border-radius:10px;background:#ecfdf5;border:1px solid #a7f3d0;display:flex;flex-direction:column;gap:5px;",
              }, [
                h("div", { style: "font-size:0.72rem;font-weight:800;color:#065f46;", text: "Safe Swaps For You:" }),
                ...state.safeSwaps[d.id].map((alt) =>
                  h("div", { class: "row-between", style: "gap:6px;font-size:0.76rem;" }, [
                    h("span", { text: `${alt.name} (₹${alt.price})` }),
                    h("button", { class: "btn btn-green btn-sm", style: "padding:2px 8px;font-size:0.7rem;", text: "+ ADD", onClick: () => updateCartQty(alt.id, 1, "add") }),
                  ])
                ),
              ]),
            ]),
          ])
        )),
      ]),
    ]);
  }

  if (state.modal.type === "profile") {
    const p = {
      name: state.user.name,
      city: state.user.profile.city,
      budget: state.user.profile.budget,
      address: state.user.profile.address,
      diet: state.user.profile.diet,
      allergens: [...state.user.profile.allergens],
      phone: "",
      notifyChannels: [...(state.user.profile.notifyChannels || ["sms", "email", "whatsapp"])],
    };
    const save = async (e) => {
      e.preventDefault();
      try {
        const body = { ...p };
        if (!body.phone) delete body.phone;
        const res = await api("/api/profile", { method: "PUT", body });
        state.user = res.user;
        await loadWorkspaceData();
        state.modal = null;
        toast("Profile & notification preferences saved!");
        render();
      } catch (err) { toast(err.message, "error"); }
    };
    return h("div", { class: "modal-backdrop", onClick: (e) => { if (e.target === e.currentTarget) close(); } }, [
      h("form", { class: "modal-card", onSubmit: save }, [
        h("div", { class: "row-between" }, [
          h("h2", { style: "margin:0;", text: "Your Profile & Alerts" }),
          h("button", { type: "button", class: "icon-btn", onClick: close }, [svgIcon("x", 16)]),
        ]),
        h("div", { class: "muted mt-8", text: `Email: ${state.user.maskedEmail} • Phone: ${state.user.maskedPhone}` }),
        h("div", { class: "field-row mt-12" }, [
          h("div", { class: "field" }, [
            h("label", { text: "City" }),
            h("select", { class: "select", value: p.city, onChange: (e) => { p.city = e.target.value; } },
              CITIES.map((c) => h("option", { value: c, text: c, selected: p.city === c }))
            ),
          ]),
          h("div", { class: "field" }, [
            h("label", { text: "Default Budget (₹)" }),
            h("input", { class: "input", type: "number", value: p.budget, onInput: (e) => { p.budget = Number(e.target.value); } }),
          ]),
        ]),
        h("div", { class: "field" }, [
          h("label", { text: "Delivery Address" }),
          h("input", { class: "input", value: p.address, onInput: (e) => { p.address = e.target.value; } }),
        ]),
        h("div", { class: "field-row" }, [
          h("div", { class: "field" }, [
            h("label", { text: "Diet Preference" }),
            h("select", { class: "select", value: p.diet, onChange: (e) => { p.diet = e.target.value; } },
              DIETS.map((d) => h("option", { value: d.id, text: d.label, selected: p.diet === d.id }))
            ),
          ]),
          h("div", { class: "field" }, [
            h("label", { text: "Update Phone (Optional)" }),
            h("input", { class: "input", placeholder: "9876543210", onInput: (e) => { p.phone = e.target.value; } }),
          ]),
        ]),
        h("div", { class: "field" }, [
          h("label", { text: "Allergens to Block" }),
          h("div", { class: "chip-group" }, ALLERGENS.map((a) => {
            const btn = h("button", {
              type: "button", class: `chip-toggle ${p.allergens.includes(a) ? "active" : ""}`, text: a.replace("_", " "),
              onClick: () => {
                p.allergens = p.allergens.includes(a) ? p.allergens.filter((x) => x !== a) : [...p.allergens, a];
                btn.classList.toggle("active");
              },
            });
            return btn;
          })),
        ]),
        h("div", { class: "field" }, [
          h("label", { text: "Receive Order OTP & Updates via" }),
          h("div", { class: "chip-group" }, ["sms", "email", "whatsapp"].map((ch) => {
            const btn = h("button", {
              type: "button", class: `chip-toggle green ${p.notifyChannels.includes(ch) ? "active" : ""}`, text: ch.toUpperCase(),
              onClick: () => {
                p.notifyChannels = p.notifyChannels.includes(ch) ? p.notifyChannels.filter((x) => x !== ch) : [...p.notifyChannels, ch];
                btn.classList.toggle("active");
              },
            });
            return btn;
          })),
        ]),
        h("button", { type: "submit", class: "btn btn-primary btn-block mt-12", text: "Save Preferences" }),
      ]),
    ]);
  }

  if (state.modal.type === "group") {
    const g = state.modal.data;
    const friend = { memberName: "", diet: "veg", allergens: ["dairy"], dishId: "" };
    const shareUrl = `${window.location.origin}/group/${g.code}`;
    const loadGroupToCart = async () => {
      if (!g.items?.length) {
        toast("Add at least one dish to the group order first.", "warn");
        return;
      }
      try {
        await api("/api/cart", { method: "DELETE" });
        for (const item of g.items) {
          await api("/api/cart/items", {
            method: "POST",
            body: { dishId: item.dishId, qty: item.qty, mode: "add" },
          });
        }
        await refreshAllStatus();
        state.modal = null;
        toast(`Loaded ${g.items.length} group item(s) into your bag!`);
        render();
      } catch (err) {
        toast(err.message, "error");
      }
    };
    return h("div", { class: "modal-backdrop", onClick: (e) => { if (e.target === e.currentTarget) close(); } }, [
      h("div", { class: "modal-card" }, [
        h("div", { class: "row-between" }, [
          h("h2", { style: "margin:0;", text: `Group Order • ${g.code}` }),
          h("button", { class: "icon-btn", onClick: close }, [svgIcon("x", 16)]),
        ]),
        h("div", { class: "row-between mt-8", style: "gap:8px;" }, [
          h("div", { class: "confirm-id-box", style: "flex:1;", text: shareUrl }),
          h("button", {
            type: "button",
            class: "btn btn-ghost btn-sm",
            text: "Copy Link",
            onClick: () => {
              navigator.clipboard?.writeText(shareUrl).then(() => toast("Share link copied!")).catch(() => toast("Copy the link manually.", "warn"));
            },
          }),
        ]),
        h("div", { class: "row-gap mt-8" }, [
          h("span", { class: "pill pill-green", text: `Group Diet: ${g.combinedDiet.toUpperCase()}` }),
          h("span", { class: "pill pill-brand", text: `Combined Allergies: ${g.combinedAllergens.join(", ") || "none"}` }),
        ]),
        h("div", { class: "rail-card mt-12" }, [
          h("h3", { text: `Members (${g.members?.length || 0})` }),
          ...(g.members || []).map((m) =>
            h("div", { class: "muted", style: "padding:2px 0;", text: `• ${m.name} — ${m.diet.toUpperCase()}${m.allergens?.length ? ` (avoids ${m.allergens.join(", ")})` : ""}` })
          ),
        ]),
        h("div", { class: "rail-card mt-8" }, [
          h("h3", { text: `Group Items • Total ₹${g.total || 0}` }),
          !(g.items?.length)
            ? h("div", { class: "muted", text: "No dishes added yet — invite friends or add a dish ID below." })
            : h("div", {}, [
                ...g.items.map((item) =>
                  h("div", { class: "row-between", style: "padding:4px 0;font-size:0.85rem;" }, [
                    h("span", { text: `${item.qty}× ${item.name} (${item.memberName})` }),
                    h("strong", { text: `₹${item.price * item.qty}` }),
                  ])
                ),
                h("button", {
                  type: "button",
                  class: "btn btn-green btn-sm btn-block mt-8",
                  text: `Load Group Order into Bag • ₹${g.total}`,
                  onClick: loadGroupToCart,
                }),
              ]),
        ]),
        h("form", {
          class: "mt-12",
          onSubmit: async (e) => {
            e.preventDefault();
            try {
              state.modal.data = await api(`/api/groups/${encodeURIComponent(g.code)}/items`, {
                method: "POST",
                body: { memberName: friend.memberName || "Friend", diet: friend.diet, allergens: friend.allergens, dishId: friend.dishId || undefined, qty: 1 },
              });
              toast("Friend joined group order!");
              render();
            } catch (err) { toast(err.message, "error"); }
          },
        }, [
          h("div", { class: "field-row" }, [
            h("input", { class: "input", placeholder: "Friend name", onInput: (e) => { friend.memberName = e.target.value; } }),
            h("select", { class: "select", value: friend.diet, onChange: (e) => { friend.diet = e.target.value; } },
              DIETS.map((d) => h("option", { value: d.id, text: d.label, selected: friend.diet === d.id }))
            ),
          ]),
          h("div", { class: "field-row mt-8" }, [
            h("input", { class: "input", placeholder: "Optional dish ID (e.g. D0005)", onInput: (e) => { friend.dishId = e.target.value.trim().toUpperCase(); } }),
            h("button", { type: "submit", class: "btn btn-primary btn-sm", text: "Add Friend / Dish" }),
          ]),
        ]),
      ]),
    ]);
  }
  return null;
}

function renderMobileNav() {
  const mTab = (id, label, icon) =>
    h("button", {
      type: "button",
      class: `mobile-nav-btn ${state.tab === id ? "active" : ""}`,
      onClick: async () => {
        state.tab = id;
        if (id === "home") await loadRestaurants();
        if (["orders", "inbox", "support", "brain", "shield"].includes(id)) await refreshAllStatus();
        render();
      },
    }, [svgIcon(icon, 18), h("span", { text: label })]);

  return h("nav", { class: "mobile-nav" }, [
    mTab("home", t("nav_home"), "store"),
    mTab("chat", t("nav_chat"), "chat"),
    mTab("orders", t("nav_orders"), "package"),
    mTab("addresses", t("nav_addresses"), "user"),
    mTab("support", t("nav_support").split(" ")[0], "shield"),
  ]);
}

function renderFloatingCartBar() {
  if (!state.cart?.itemCount) return null;
  return h("button", {
    type: "button",
    class: "floating-cart-bar",
    onClick: openCheckoutPreview,
  }, [
    h("span", { text: `${state.cart.itemCount} item${state.cart.itemCount > 1 ? "s" : ""} • ₹${state.cart.total}` }),
    h("span", { text: `${t("cart_proceed")} →` }),
  ]);
}

function captureUiSnapshot() {
  const scrollSelectors = [".page-scroll", ".chat-scroll", ".right-rail", ".modal-card", ".auth-scroll"];
  const scrolls = {};
  for (const sel of scrollSelectors) {
    const el = document.querySelector(sel);
    if (el) scrolls[sel] = el.scrollTop;
  }
  const active = document.activeElement;
  let focusKey = null;
  let selStart = null;
  let selEnd = null;
  if (active && ["INPUT", "TEXTAREA", "SELECT"].includes(active.tagName)) {
    focusKey = `${active.tagName}|${active.getAttribute("placeholder") || ""}|${active.getAttribute("aria-label") || ""}|${active.getAttribute("type") || ""}`;
    try {
      selStart = active.selectionStart;
      selEnd = active.selectionEnd;
    } catch { /* ignore non-text inputs */ }
  }
  return { scrolls, focusKey, selStart, selEnd };
}

function restoreUiSnapshot(snap) {
  for (const [sel, top] of Object.entries(snap.scrolls)) {
    const el = document.querySelector(sel);
    if (el) el.scrollTop = top;
  }
  if (snap.focusKey) {
    const candidates = document.querySelectorAll("input, textarea, select");
    for (const el of candidates) {
      const key = `${el.tagName}|${el.getAttribute("placeholder") || ""}|${el.getAttribute("aria-label") || ""}|${el.getAttribute("type") || ""}`;
      if (key === snap.focusKey) {
        el.focus({ preventScroll: true });
        try {
          if (snap.selStart !== null && el.setSelectionRange) {
            el.setSelectionRange(snap.selStart, snap.selEnd ?? snap.selStart);
          }
        } catch { /* ignore */ }
        break;
      }
    }
  }
}

function render() {
  const snap = captureUiSnapshot();
  clear(appRoot);
  if (!state.user) {
    appRoot.appendChild(renderAuthScreen());
    restoreUiSnapshot(snap);
    return;
  }
  appRoot.appendChild(renderTopBar());
  const extraCtx = { state, t, api, toast, render, CITIES, loadAdminData, verifyOtpForOrder, resendOtp };
  if (state.tab === "tracking") {
    appRoot.appendChild(renderDedicatedTrackingPage(extraCtx));
    appRoot.appendChild(renderMobileNav());
    const m = renderModal();
    if (m) appRoot.appendChild(m);
    restoreUiSnapshot(snap);
    return;
  }
  const main =
    state.tab === "home"
      ? renderHomeView()
      : state.tab === "chat"
        ? renderChatView()
        : state.tab === "orders"
          ? renderOrdersView()
          : state.tab === "addresses"
            ? renderAddressesView(extraCtx)
            : state.tab === "inbox"
              ? renderInboxView()
              : state.tab === "support"
                ? renderSupportView()
                : state.tab === "brain"
                  ? renderBrainView()
                  : state.tab === "admin" && state.user.role === "admin"
                    ? renderAdminDashboardView(extraCtx)
                    : state.tab === "agent" && (state.user.role === "delivery_agent" || state.user.role === "admin")
                      ? renderAgentPortalView(extraCtx)
                      : renderShieldView();
  appRoot.appendChild(h("main", { class: "shell" }, [main, renderRightCart()]));
  const floatBar = renderFloatingCartBar();
  if (floatBar) appRoot.appendChild(floatBar);
  appRoot.appendChild(renderMobileNav());
  const m = renderModal();
  if (m) appRoot.appendChild(m);
  restoreUiSnapshot(snap);
}

bootstrap();
