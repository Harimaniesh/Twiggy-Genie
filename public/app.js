import { h, clear, svgIcon, renderSafeText } from "./dom.js";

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
  "Late Delivery",
  "Missing Item",
  "Food Quality",
  "Wrong Order",
  "Allergen Safety Concern",
  "Compliment / Feedback",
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
  tab: "home", // home | chat | orders | inbox | support | brain | shield
  cart: { restaurantId: null, restaurantName: null, items: [], total: 0, itemCount: 0, etaMin: 0, budget: 500, overBudget: false, needsExtraConfirmation: false },
  paymentMethod: "UPI",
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
      render();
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
  const [cart, suggestions, ordersData, secData, learnData, notifData, ticketData] = await Promise.all([
    api("/api/cart"),
    api("/api/suggestions"),
    api("/api/orders"),
    api("/api/security/events"),
    api("/api/learning"),
    api("/api/notifications"),
    api("/api/tickets"),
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

  for (const o of state.orders) {
    if (o.status !== "DELIVERED" && o.status !== "CANCELLED") subscribeOrderStream(o.orderId);
  }
  await loadRestaurants();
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
  const [cart, ordersData, notifData, ticketData, secData, learnData] = await Promise.all([
    api("/api/cart"),
    api("/api/orders"),
    api("/api/notifications"),
    api("/api/tickets"),
    api("/api/security/events"),
    api("/api/learning"),
  ]);
  state.cart = cart;
  state.orders = ordersData.orders || [];
  state.notifications = notifData.notifications || [];
  state.unreadNotifs = notifData.unread || 0;
  state.tickets = ticketData.tickets || [];
  state.security = secData;
  state.learning = learnData.learned || state.learning;
  state.llm = learnData.llm || state.llm;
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
    state.modal = { type: "checkout", data: prev, highValueInput: "" };
    render();
  } catch (err) {
    toast(err.message, "error");
  }
}

async function confirmPlaceOrder(confirmationId, total, needsExtra, inputAmount, paymentMethod) {
  try {
    const body = { confirmationId, paymentMethod: paymentMethod || state.paymentMethod };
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
        if (ev.type === "thinking") assistantMsg.thinking = ev.message;
        else if (ev.type === "tool_result") assistantMsg.trace.push(ev.entry);
        else if (ev.type === "guardrail") assistantMsg.guardrails.push({ kind: ev.kind, message: ev.message });
        else if (ev.type === "learned") assistantMsg.learned.push(...(ev.events || []));
        else if (ev.type === "token") { assistantMsg.thinking = ""; assistantMsg.text += ev.text; }
        else if (ev.type === "card") {
          assistantMsg.cards.push({ cardType: ev.cardType, data: ev.data });
          if (ev.cardType === "order" && ev.data?.orderId) subscribeOrderStream(ev.data.orderId);
        } else if (ev.type === "cart_update") state.cart = ev.cart;
        else if (ev.type === "done") { assistantMsg.meta = ev.meta; assistantMsg.thinking = ""; }
        render();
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
  name: "", email: "", password: "", phone: "", otp: "", otpHint: "",
  city: "Bengaluru", diet: "veg", allergens: ["peanut"], budget: 500, address: "",
  notifyChannels: ["sms", "email", "whatsapp"],
};

function renderAuthScreen() {
  const toggleArr = (arr, item) => arr.includes(item) ? arr.filter((x) => x !== item) : [...arr, item];

  const requestLoginOtp = async () => {
    try {
      const res = await api("/api/auth/otp/request", { method: "POST", body: { email: authForm.email } });
      authForm.otpHint = res.demoOtp ? `Sandbox OTP: ${res.demoOtp}` : "Check your email/SMS!";
      toast(res.demoOtp ? `Demo OTP generated: ${res.demoOtp}` : "OTP sent!");
      render();
    } catch (err) {
      toast(err.message, "error");
    }
  };

  const onSubmit = async (e) => {
    e.preventDefault();
    try {
      let data;
      if (authMode === "demo") {
        data = await api("/api/auth/demo", {
          method: "POST",
          body: { diet: authForm.diet, allergens: authForm.allergens, city: authForm.city, budget: Number(authForm.budget) || 500 },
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
        h("div", { class: "auth-brand" }, [
          h("div", { class: "brand-mark" }, [svgIcon("sparkles", 22)]),
          h("strong", { style: "font-size:1.35rem;color:var(--brand);", text: "twiggy" }),
          h("span", { class: "pill pill-green", text: "Safe AI Ordering" }),
        ]),
        h("h1", {}, [
          "Order delicious food ",
          h("span", { class: "accent-word", text: "safely" }),
          " in minutes.",
        ]),
        h("p", {
          text: "Inspired by the simplicity of Zomato, Swiggy & Blinkit — browse 120 restaurants with real photos, chat with Genie AI, pay simply, get instant SMS/Email/WhatsApp updates, and verify delivery with a secure 6-digit OTP.",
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
            h("button", { type: "button", class: "btn btn-ghost btn-sm", text: "Send OTP", onClick: requestLoginOtp }),
          ]),
          h("input", { class: "input mono", required: true, maxlength: 6, placeholder: "123456", value: authForm.otp, onInput: (e) => { authForm.otp = e.target.value; } }),
          authForm.otpHint && h("div", { class: "pill pill-amber mt-8", text: authForm.otpHint }),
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
      h("div", { class: "brand-mark" }, [svgIcon("sparkles", 20)]),
      h("div", {}, [
        h("div", { class: "brand-title", text: "twiggy" }),
        h("div", { class: "brand-sub", text: `📍 ${state.user.profile.city} • ${state.user.profile.diet.toUpperCase()}` }),
      ]),
    ]),
    h("nav", { class: "topbar-nav" }, [
      navTab("home", "Order Food", "store"),
      navTab("chat", "Genie AI", "chat"),
      navTab("orders", "Orders", "package"),
      navTab("support", "Help & Token", "shield"),
      navTab("brain", "AI Brain", "sparkles"),
      navTab("shield", "Safety", "shield-alert"),
    ]),
    h("div", { class: "topbar-actions" }, [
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

// ---------------- Home / Discover (Zomato + Swiggy + Blinkit Style) ----------------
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
        h("h2", { text: `Hi ${state.user.name.split(" ")[0]}, hungry right now?` }),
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
          m.role === "assistant" && m.trace?.length > 0 && h("details", { class: "trace-box" }, [
            h("summary", { class: "trace-header", text: `See AI steps (${m.trace.length} MCP tool calls)` }),
            h("div", { class: "trace-body" }, m.trace.map((s) =>
              h("div", { class: `trace-step ${s.ok ? "" : "err"}` }, [
                h("strong", { text: `${s.ok ? "✓" : "✕"} ${s.tool} (${s.latencyMs}ms)` }),
                h("div", { class: "trace-code", text: `→ ${JSON.stringify(s.resultPreview)}` }),
              ])
            )),
          ]),
          h("div", { class: "msg-bubble" }, [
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
  return h("div", { class: "page-scroll" }, [
    h("div", { class: "row-between" }, [
      h("div", {}, [
        h("h2", { style: "margin:0;", text: "Your Orders & Delivery OTP" }),
        h("div", { class: "muted", text: "Track every order live and verify handover with your secure 6-digit OTP." }),
      ]),
      h("button", { class: "btn btn-ghost btn-sm", onClick: () => { state.tab = "inbox"; render(); }, text: "Open OTP Inbox" }),
    ]),
    state.orders.length === 0
      ? h("div", { class: "card-surface empty-state", text: "No orders yet — browse restaurants or ask Genie AI!" })
      : state.orders.map(renderOrderCard),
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
      h("h2", { style: "margin:0;", text: "Raise Feedback & Support Token" }),
      h("div", { class: "muted", text: "Have an issue or compliment? Raise a ticket and get a tracking token ID sent via SMS, Email & WhatsApp." }),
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
            h("div", { class: "row-between muted" }, [h("span", { text: "Budget meter" }), h("span", { text: `₹${c.total} / ₹${c.budget}` })]),
            h("div", { class: "budget-bar" }, [h("div", { class: `budget-fill ${c.overBudget ? "over" : ""}`, style: `width:${pct}%` })]),
          ]),
          h("div", { class: "total-row" }, [h("span", { text: "To Pay" }), h("span", { text: `₹${c.total}` })]),
          h("button", { class: "btn btn-green btn-block", onClick: openCheckoutPreview, text: `Proceed to Pay • ₹${c.total}` }),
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

  if (state.modal.type === "checkout") {
    const prev = state.modal.data;
    const isHigh = Boolean(prev.needsExtraConfirmation);
    return h("div", { class: "modal-backdrop", onClick: (e) => { if (e.target === e.currentTarget) close(); } }, [
      h("div", { class: "modal-card" }, [
        h("div", { class: "row-between" }, [
          h("h2", { style: "margin:0;", text: "Confirm & Pay" }),
          h("button", { class: "icon-btn", onClick: close }, [svgIcon("x", 16)]),
        ]),
        h("div", { class: "muted mt-8", text: `${prev.restaurantName} • ETA ${prev.etaMin} mins • Deliver to ${prev.deliveryAddress}` }),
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
          h("strong", { style: "font-size:0.84rem;", text: "Select Payment Method (Demo Safe Checkout)" }),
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
        h("div", { class: "muted mt-8", text: "After placing your order, we'll immediately send a 6-digit Delivery OTP via SMS, Email & WhatsApp." }),
        h("button", {
          class: "btn btn-green btn-block mt-12",
          onClick: () => confirmPlaceOrder(prev.confirmationId, prev.total, isHigh, state.modal.highValueInput, state.paymentMethod),
          text: `Pay ₹${prev.total} via ${state.paymentMethod} & Place Order`,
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
                h("button", { class: `btn ${d.safe ? "btn-green" : "btn-danger"} btn-sm`, text: d.safe ? "+ ADD" : "Blocked", onClick: () => updateCartQty(d.id, 1, "add") }),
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

function render() {
  clear(appRoot);
  if (!state.user) {
    appRoot.appendChild(renderAuthScreen());
    return;
  }
  appRoot.appendChild(renderTopBar());
  const main =
    state.tab === "home"
      ? renderHomeView()
      : state.tab === "chat"
        ? renderChatView()
        : state.tab === "orders"
          ? renderOrdersView()
          : state.tab === "inbox"
            ? renderInboxView()
            : state.tab === "support"
              ? renderSupportView()
              : state.tab === "brain"
                ? renderBrainView()
                : renderShieldView();
  appRoot.appendChild(h("main", { class: "shell" }, [main, renderRightCart()]));
  const m = renderModal();
  if (m) appRoot.appendChild(m);
}

bootstrap();
