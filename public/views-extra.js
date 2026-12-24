import { h } from "./dom.js";
import { mountAdminOrderGoogleMap, mountLiveOrderGoogleMap } from "./google-maps.js";
import { createAddressPickerMap } from "./map.js";

const STATES_IN = ["Karnataka", "Maharashtra", "Delhi", "Telangana", "Tamil Nadu", "Other"];

/**
 * Builds a safe WhatsApp Click-to-Chat URL (zero API tokens in frontend!).
 */
export function buildWhatsAppUrl(phoneDigits, message) {
  const digits = String(phoneDigits || "919000000000").replace(/\D/g, "") || "919000000000";
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}

/**
 * Builds a safe mailto: Support link with pre-filled Order ID subject.
 */
export function buildMailtoUrl(email, subject, body) {
  return `mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

/**
 * Renders Live Map + WhatsApp/Email Share + Call/Message Assigned Delivery Agent
 * right inside every Order card.
 */
export function renderOrderLiveExtras(ctx, order) {
  const { state, t, api, toast, render } = ctx;
  const waNumber = state.comms?.whatsappSupportNumber || "919000000000";
  const supportEmail = state.comms?.supportEmail || "support@twiggy-genie.local";
  const isActive = order.status !== "DELIVERED" && order.status !== "CANCELLED";

  const shareText = `Twiggy Order #${order.orderId.slice(0, 8)} from ${order.restaurantName} | Total: ₹${order.total} | Status: ${order.status}${isActive ? ` | ETA: ${order.etaMin} mins` : ""}`;
  const supportText = `Hi Twiggy Support, I need help with Order #${order.orderId.slice(0, 8)} (${order.restaurantName}, ₹${order.total}).`;

  const msgs = state.orderMessages[order.orderId] || [];
  const chatOpen = Boolean(state.openAgentChat[order.orderId]);
  const msgDraft = state.agentMsgDrafts[order.orderId] || "";

  const sendMsg = async (e) => {
    e.preventDefault();
    const body = String(state.agentMsgDrafts[order.orderId] || "").trim();
    if (!body) return;
    try {
      const res = await api(`/api/orders/${encodeURIComponent(order.orderId)}/messages`, {
        method: "POST",
        body: { body },
      });
      state.orderMessages[order.orderId] = res.messages || [];
      state.agentMsgDrafts[order.orderId] = "";
      render();
    } catch (err) {
      toast(err.message, "error");
    }
  };

  const toggleChat = async () => {
    state.openAgentChat[order.orderId] = !chatOpen;
    if (state.openAgentChat[order.orderId]) {
      try {
        const res = await api(`/api/orders/${encodeURIComponent(order.orderId)}/messages`);
        state.orderMessages[order.orderId] = res.messages || [];
      } catch (err) {
        toast(err.message, "error");
      }
    }
    render();
  };

  const requestDeviceGps = () => {
    if (!navigator.geolocation) {
      toast(t("gps_unavailable"), "warn");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        state.deviceCoords = {
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6)),
        };
        toast("Device GPS pinned on live map!");
        render();
      },
      (err) => {
        toast(err.code === 1 ? t("gps_denied") : t("gps_unavailable"), "warn");
      },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  };

  const mapContainer = h("div", { class: "gmaps-canvas" });
  const routeBadge = h("span", {
    class: "pill pill-green",
    text: order.hasLiveAgentGps
      ? `Live Agent GPS: ${order.agentLat?.toFixed(4)}, ${order.agentLng?.toFixed(4)}`
      : isActive
        ? "Waiting for delivery partner to share live GPS..."
        : "Tracking stopped (order ended)",
  });
  setTimeout(() => {
    void mountLiveOrderGoogleMap({
      mapEl: mapContainer,
      order,
      mapsConfig: state.mapsConfig,
      api,
      onRouteInfo: (info) => {
        routeBadge.textContent = `Live Route: ${info.distanceKm} km away • ETA ${info.etaMin} mins`;
      },
    });
  }, 0);

  const loc = order.deliveryLocation;
  const destLat = loc?.lat ?? order.destLat ?? 0;
  const destLng = loc?.lng ?? order.destLng ?? 0;

  return h("div", {}, [
    // Real Google Maps Live Tracking Card (no fake movement!)
    h("div", { class: "live-map-card" }, [
      h("div", { class: "row-between" }, [
        routeBadge,
        destLat !== 0 && h("a", {
          href: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${destLat},${destLng}`)}`,
          target: "_blank",
          rel: "noopener noreferrer",
          class: "btn btn-ghost btn-sm",
          style: "text-decoration:none;",
          text: t("map_open_google"),
        }),
        h("button", {
          type: "button",
          class: "btn btn-primary btn-sm",
          text: "Full Tracking View",
          onClick: () => {
            state.trackingOrderId = order.orderId;
            state.tab = "tracking";
            render();
          },
        }),
      ]),
      mapContainer,
      loc && h("div", { class: "muted mt-8", text: `Confirmed (${loc.selectionMethod}): ${loc.fullAddress} (${loc.lat.toFixed(5)}, ${loc.lng.toFixed(5)})` }),
    ]),

    // Action row: GPS + WhatsApp Share + WhatsApp Support + Email Support
    h("div", { class: "row-gap mt-8" }, [
      h("button", { type: "button", class: "btn btn-ghost btn-sm", onClick: requestDeviceGps, text: `📍 ${t("gps_use_my_location")}` }),
      h("a", {
        href: buildWhatsAppUrl("", shareText),
        target: "_blank",
        rel: "noopener noreferrer",
        class: "btn wa-btn btn-sm",
        text: `💬 ${t("whatsapp_share")}`,
      }),
      h("a", {
        href: buildWhatsAppUrl(waNumber, supportText),
        target: "_blank",
        rel: "noopener noreferrer",
        class: "btn btn-ghost btn-sm",
        text: t("whatsapp_support"),
      }),
      h("a", {
        href: buildMailtoUrl(supportEmail, `Support for Order #${order.orderId.slice(0, 8)}`, supportText),
        class: "btn mail-btn btn-sm",
        text: `✉ ${t("email_support")}`,
      }),
    ]),

    // Assigned Delivery Partner + Call & Real-Time In-App Chat
    order.agent && h("div", { class: "agent-card" }, [
      h("div", { class: "row-between" }, [
        h("div", {}, [
          h("strong", { style: "font-size:0.9rem;", text: `Delivery Partner: ${order.agent.name} (${order.agent.rating} ★)` }),
          h("div", { class: "muted", text: `${order.agent.vehicleNo} • ${order.agent.maskedPhone}` }),
        ]),
        h("div", { class: "row-gap" }, [
          isActive && order.agent.phone
            ? h("a", {
                href: `tel:+91${order.agent.phone.replace(/\D/g, "").slice(-10)}`,
                class: "btn btn-green btn-sm",
                style: "text-decoration:none;",
                text: `📞 ${t("agent_call")}`,
              })
            : h("span", { class: "pill", text: "Call Disabled" }),
          h("button", {
            type: "button",
            class: "btn btn-ghost btn-sm",
            onClick: toggleChat,
            text: chatOpen ? "Hide Chat" : `💬 ${t("agent_message")}${msgs.length ? ` (${msgs.length})` : ""}`,
          }),
        ]),
      ]),
      chatOpen && h("div", { class: "agent-chat-box" }, [
        h("div", { class: "agent-msg-list" },
          msgs.length === 0
            ? [h("div", { class: "muted", text: "No messages yet. Say hello or share gate/floor instructions!" })]
            : msgs.map((m) =>
                h("div", { class: `agent-msg ${m.senderRole === state.user.role ? "mine" : ""}` }, [
                  h("div", { text: m.body }),
                  h("div", {
                    class: "agent-msg-meta",
                    text: `${m.senderName} • ${new Date(m.createdAt).toLocaleTimeString()} • ${m.status}`,
                  }),
                ])
              )
        ),
        isActive
          ? h("form", { class: "otp-input-row", onSubmit: sendMsg }, [
              h("input", {
                class: "input",
                placeholder: "Message your delivery partner...",
                value: msgDraft,
                onInput: (e) => { state.agentMsgDrafts[order.orderId] = e.target.value; },
              }),
              h("button", { type: "submit", class: "btn btn-primary btn-sm", text: "Send" }),
            ])
          : h("div", { class: "muted mt-8", text: t("agent_chat_closed") }),
      ]),
    ]),
  ]);
}

/**
 * Complete Delivery Address Management View (Add / Edit / Delete / Set Default / GPS Map Picker).
 */
export function renderAddressesView(ctx) {
  const { state, t, api, toast, render, CITIES } = ctx;
  const f = state.addressForm;

  const resetForm = () => {
    state.addressForm = {
      id: null,
      label: "Home",
      recipientName: state.user?.name || "",
      phone: "",
      houseNo: "",
      street: "",
      landmark: "",
      city: state.user?.profile?.city || "Bengaluru",
      state: "Karnataka",
      postalCode: "",
      lat: state.user?.profile?.lat || 12.9716,
      lng: state.user?.profile?.lng || 77.5946,
      isDefault: false,
    };
  };

  const useGps = () => {
    if (!navigator.geolocation) {
      toast(t("gps_unavailable"), "warn");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        f.lat = Number(pos.coords.latitude.toFixed(6));
        f.lng = Number(pos.coords.longitude.toFixed(6));
        toast(`GPS captured: ${f.lat}, ${f.lng}`);
        render();
      },
      (err) => toast(err.code === 1 ? t("gps_denied") : t("gps_unavailable"), "warn"),
      { enableHighAccuracy: true, timeout: 8000 }
    );
  };

  const saveAddress = async (e) => {
    e.preventDefault();
    try {
      const payload = {
        label: f.label,
        recipientName: f.recipientName,
        phone: f.phone,
        houseNo: f.houseNo,
        street: f.street,
        landmark: f.landmark,
        city: f.city,
        state: f.state,
        postalCode: f.postalCode,
        lat: Number(f.lat),
        lng: Number(f.lng),
        isDefault: Boolean(f.isDefault),
      };
      if (f.id) {
        await api(`/api/addresses/${encodeURIComponent(f.id)}`, { method: "PUT", body: payload });
        toast("Address updated!");
      } else {
        await api("/api/addresses", { method: "POST", body: payload });
        toast("New address saved!");
      }
      resetForm();
      const data = await api("/api/addresses");
      state.addresses = data.addresses || [];
      const sess = await api("/api/auth/session");
      if (sess.user) state.user = sess.user;
      render();
    } catch (err) {
      toast(err.message, "error");
    }
  };

  return h("div", { class: "page-scroll" }, [
    h("div", {}, [
      h("h2", { style: "margin:0;", text: t("addr_title") }),
      h("div", { class: "muted", text: t("addr_subtitle") }),
    ]),
    h("div", { class: "address-grid" },
      state.addresses.length === 0
        ? [h("div", { class: "card-surface muted", text: "No saved addresses yet — add your Home or Office address below!" })]
        : state.addresses.map((a) =>
            h("div", { class: `address-card ${a.isDefault ? "default" : ""}` }, [
              h("div", { class: "row-between" }, [
                h("div", { class: "row-gap" }, [
                  h("span", { class: "pill pill-brand", text: a.label }),
                  h("strong", { text: a.recipientName }),
                ]),
                a.isDefault && h("span", { class: "pill pill-green", text: t("addr_default") }),
              ]),
              h("div", { style: "margin-top:6px;font-size:0.86rem;color:var(--ink-1);", text: a.formatted }),
              h("div", { class: "muted mono mt-8", text: `GPS: ${a.lat.toFixed(4)}, ${a.lng.toFixed(4)} • Tel: ******${a.phone.slice(-4)}` }),
              h("div", { class: "row-gap mt-8" }, [
                !a.isDefault && h("button", {
                  type: "button",
                  class: "btn btn-green btn-sm",
                  text: t("addr_set_default"),
                  onClick: async () => {
                    await api(`/api/addresses/${encodeURIComponent(a.id)}/default`, { method: "POST" });
                    state.addresses = (await api("/api/addresses")).addresses || [];
                    toast("Default address updated!");
                    render();
                  },
                }),
                h("button", {
                  type: "button",
                  class: "btn btn-ghost btn-sm",
                  text: t("addr_edit"),
                  onClick: () => {
                    state.addressForm = { ...a };
                    render();
                  },
                }),
                h("button", {
                  type: "button",
                  class: "btn btn-danger btn-sm",
                  text: t("addr_delete"),
                  onClick: async () => {
                    await api(`/api/addresses/${encodeURIComponent(a.id)}`, { method: "DELETE" });
                    state.addresses = (await api("/api/addresses")).addresses || [];
                    toast(t("msg_deleted"));
                    render();
                  },
                }),
              ]),
            ])
          )
    ),
    h("form", { class: "card-surface", onSubmit: saveAddress }, [
      h("div", { class: "row-between" }, [
        h("h3", { style: "margin:0;", text: f.id ? t("addr_edit") : t("addr_add") }),
        h("div", { class: "row-gap" }, [
          h("button", { type: "button", class: "btn btn-ghost btn-sm", onClick: useGps, text: `📍 ${t("gps_use_my_location")}` }),
          f.id && h("button", { type: "button", class: "btn btn-ghost btn-sm", onClick: () => { resetForm(); render(); }, text: "Cancel Edit" }),
        ]),
      ]),
      h("div", { class: "chip-group mt-8" }, ["Home", "Office", "Other"].map((lbl) =>
        h("button", { type: "button", class: `chip-toggle green ${f.label === lbl ? "active" : ""}`, text: lbl, onClick: () => { f.label = lbl; render(); } })
      )),
      h("div", { class: "field-row mt-8" }, [
        h("div", { class: "field" }, [
          h("label", { text: "Recipient Name *" }),
          h("input", { class: "input", required: true, value: f.recipientName, onInput: (e) => { f.recipientName = e.target.value; } }),
        ]),
        h("div", { class: "field" }, [
          h("label", { text: "Phone Number (10–12 digits) *" }),
          h("input", { class: "input", required: true, placeholder: "9876543210", value: f.phone, onInput: (e) => { f.phone = e.target.value; } }),
        ]),
      ]),
      h("div", { class: "field-row" }, [
        h("div", { class: "field" }, [
          h("label", { text: "House / Flat No *" }),
          h("input", { class: "input", required: true, placeholder: "12B, Green Residency", value: f.houseNo, onInput: (e) => { f.houseNo = e.target.value; } }),
        ]),
        h("div", { class: "field" }, [
          h("label", { text: "Street / Area *" }),
          h("input", { class: "input", required: true, placeholder: "100 Feet Road, Indiranagar", value: f.street, onInput: (e) => { f.street = e.target.value; } }),
        ]),
      ]),
      h("div", { class: "field-row" }, [
        h("div", { class: "field" }, [
          h("label", { text: "Landmark" }),
          h("input", { class: "input", placeholder: "Near Metro Station", value: f.landmark || "", onInput: (e) => { f.landmark = e.target.value; } }),
        ]),
        h("div", { class: "field" }, [
          h("label", { text: "City *" }),
          h("select", { class: "select", value: f.city, onChange: (e) => { f.city = e.target.value; } },
            CITIES.map((c) => h("option", { value: c, text: c, selected: f.city === c }))
          ),
        ]),
      ]),
      h("div", { class: "field-row" }, [
        h("div", { class: "field" }, [
          h("label", { text: "State *" }),
          h("select", { class: "select", value: f.state, onChange: (e) => { f.state = e.target.value; } },
            STATES_IN.map((st) => h("option", { value: st, text: st, selected: f.state === st }))
          ),
        ]),
        h("div", { class: "field" }, [
          h("label", { text: "Postal PIN Code (6 digits) *" }),
          h("input", { class: "input mono", required: true, maxlength: 6, placeholder: "560038", value: f.postalCode, onInput: (e) => { f.postalCode = e.target.value; } }),
        ]),
      ]),
      h("div", { class: "field" }, [
        h("label", { text: `Click Map to Pin Exact GPS (${Number(f.lat).toFixed(4)}, ${Number(f.lng).toFixed(4)})` }),
        createAddressPickerMap(Number(f.lat) || 12.9716, Number(f.lng) || 77.5946, (coords) => {
          f.lat = coords.lat;
          f.lng = coords.lng;
          toast(`Pin dropped at ${coords.lat}, ${coords.lng}`);
          render();
        }),
      ]),
      h("label", { class: "row-gap", style: "font-size:0.84rem;font-weight:600;margin-bottom:10px;" }, [
        h("input", { type: "checkbox", checked: Boolean(f.isDefault), onChange: (e) => { f.isDefault = e.target.checked; } }),
        "Set as default delivery address",
      ]),
      h("button", { type: "submit", class: "btn btn-primary", text: t("addr_save") }),
    ]),
  ]);
}

/**
 * Protected Developer & Admin Dashboard View.
 */
export function renderAdminDashboardView(ctx) {
  const { state, t, api, toast, render, loadAdminData } = ctx;
  const ov = state.admin.overview || {};
  const sub = state.admin.subTab || "map";
  const q = state.admin.query || "";

  const switchSub = async (next) => {
    state.admin.subTab = next;
    await loadAdminData();
    render();
  };

  return h("div", { class: "page-scroll" }, [
    h("div", { class: "row-between" }, [
      h("div", {}, [
        h("h2", { style: "margin:0;", text: t("admin_title") }),
        h("div", { class: "muted", text: t("admin_subtitle") }),
      ]),
      h("button", { class: "btn btn-ghost btn-sm", onClick: async () => { await loadAdminData(); render(); }, text: "Refresh" }),
    ]),
    h("div", { class: "kpi-grid" }, [
      h("div", { class: "kpi-card" }, [h("strong", { text: String(ov.totalUsers ?? 0) }), h("span", { text: "Registered Users" })]),
      h("div", { class: "kpi-card" }, [h("strong", { text: String(ov.totalOrders ?? 0) }), h("span", { text: "Total Orders" })]),
      h("div", { class: "kpi-card" }, [h("strong", { text: String(ov.activeDeliveries ?? 0) }), h("span", { text: "Active Deliveries" })]),
      h("div", { class: "kpi-card" }, [h("strong", { text: String(ov.completedDeliveries ?? 0) }), h("span", { text: "Completed" })]),
      h("div", { class: "kpi-card" }, [h("strong", { text: String(ov.cancelledOrders ?? 0) }), h("span", { text: "Cancelled" })]),
      h("div", { class: "kpi-card" }, [h("strong", { text: String(ov.totalFeedback ?? 0) }), h("span", { text: "Feedback Tokens" })]),
      h("div", { class: "kpi-card" }, [h("strong", { text: `₹${ov.totalRevenue ?? 0}` }), h("span", { text: "Gross Volume" })]),
      h("div", { class: "kpi-card" }, [h("strong", { text: String(ov.totalAgents ?? 0) }), h("span", { text: "Active Agents" })]),
    ]),
    h("div", { class: "row-between" }, [
      h("div", { class: "chip-group" }, [
        ["map", "Live Fleet Map"],
        ["orders", "Orders"],
        ["users", "Users"],
        ["agents", "Delivery Agents"],
        ["tickets", "Feedback"],
        ["notifications", "Notification Logs"],
        ["audit", "Audit Log"],
      ].map(([id, label]) =>
        h("button", { class: `chip-toggle green ${sub === id ? "active" : ""}`, text: label, onClick: () => switchSub(id) })
      )),
      ["orders", "users", "tickets", "notifications"].includes(sub) && h("form", {
        class: "row-gap",
        onSubmit: async (e) => { e.preventDefault(); await loadAdminData(); render(); },
      }, [
        h("input", {
          class: "input",
          style: "max-width:220px;padding:6px 10px;",
          placeholder: "Search records...",
          value: q,
          onInput: (e) => { state.admin.query = e.target.value; },
        }),
        h("button", { type: "submit", class: "btn btn-primary btn-sm", text: "Filter" }),
      ]),
    ]),
    sub === "map" && h("div", { class: "card-surface" }, [
      h("h3", { style: "margin:0 0 8px;", text: "Active Deliveries & Confirmed Locations" }),
      (state.admin.orders || []).filter((o) => o.trackingActive).length === 0
        ? h("div", { class: "muted", text: "No active deliveries right now." })
        : h("div", { style: "display:flex;flex-direction:column;gap:8px;" },
            (state.admin.orders || []).filter((o) => o.trackingActive).map((o) => {
              const loc = o.deliveryLocation;
              const lat = loc?.lat ?? o.destLat;
              const lng = loc?.lng ?? o.destLng;
              return h("div", { class: "event-row" }, [
                h("div", { class: "row-between" }, [
                  h("strong", { text: `#${o.orderId.slice(0, 8)} • ${o.restaurantName} → ${o.customerName}` }),
                  h("div", { class: "row-gap" }, [
                    loc && h("span", { class: "pill pill-violet", text: loc.selectionMethod }),
                    h("span", { class: `pill ${o.hasLiveAgentGps ? "pill-green" : "pill-amber"}`, text: o.hasLiveAgentGps ? "Live GPS Active" : "Awaiting Agent GPS" }),
                  ]),
                ]),
                h("div", { class: "muted mt-8", text: `${loc?.fullAddress || o.deliveryAddress} (${lat?.toFixed?.(5)}, ${lng?.toFixed?.(5)})` }),
                h("div", { class: "row-gap mt-8" }, [
                  h("button", {
                    type: "button",
                    class: "btn btn-ghost btn-sm",
                    text: "View on Google Map",
                    onClick: () => {
                      state.modal = { type: "admin_map", order: o };
                      render();
                      setTimeout(() => {
                        const el = document.getElementById("admin-order-gmap");
                        if (el) void mountAdminOrderGoogleMap({ mapEl: el, lat, lng, label: o.deliveryAddress, mapsConfig: state.mapsConfig });
                      }, 0);
                    },
                  }),
                  lat && lng && h("a", {
                    href: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${lat},${lng}`)}`,
                    target: "_blank",
                    rel: "noopener noreferrer",
                    class: "btn btn-green btn-sm",
                    style: "text-decoration:none;",
                    text: "Open in Google Maps ↗",
                  }),
                ]),
              ]);
            })
          ),
    ]),
    sub === "users" && h("div", { class: "admin-table-wrap" }, [
      h("table", { class: "admin-table" }, [
        h("thead", {}, [h("tr", {}, ["Name", "Email (Masked)", "Phone (Masked)", "Role", "City", "Diet", "Lang"].map((c) => h("th", { text: c })))]),
        h("tbody", {}, (state.admin.users || []).map((u) =>
          h("tr", {}, [
            h("td", { text: u.name }),
            h("td", { class: "mono", text: u.maskedEmail }),
            h("td", { class: "mono", text: u.maskedPhone }),
            h("td", {}, [h("span", { class: "pill pill-violet", text: u.role })]),
            h("td", { text: u.city }),
            h("td", { text: u.diet }),
            h("td", { text: u.language }),
          ])
        )),
      ]),
    ]),
    sub === "agents" && h("div", { class: "admin-table-wrap" }, [
      h("table", { class: "admin-table" }, [
        h("thead", {}, [h("tr", {}, ["ID", "Name", "City", "Vehicle", "Phone", "Rating", "Current GPS"].map((c) => h("th", { text: c })))]),
        h("tbody", {}, (state.admin.agents || []).map((a) =>
          h("tr", {}, [
            h("td", { class: "mono", text: a.id }),
            h("td", { text: a.name }),
            h("td", { text: a.city }),
            h("td", { class: "mono", text: a.vehicleNo }),
            h("td", { class: "mono", text: a.maskedPhone }),
            h("td", { text: `${a.rating} ★` }),
            h("td", { class: "mono", text: `${a.currentLat.toFixed(4)}, ${a.currentLng.toFixed(4)}` }),
          ])
        )),
      ]),
    ]),
    sub === "orders" && h("div", { class: "admin-table-wrap" }, [
      h("table", { class: "admin-table" }, [
        h("thead", {}, [h("tr", {}, ["Order", "Customer", "Delivery Location", "Total", "Status", "Agent", "Actions"].map((c) => h("th", { text: c })))]),
        h("tbody", {}, (state.admin.orders || []).map((o) => {
          const loc = o.deliveryLocation;
          const lat = loc?.lat ?? o.destLat;
          const lng = loc?.lng ?? o.destLng;
          return h("tr", {}, [
            h("td", { class: "mono", text: `#${o.orderId.slice(0, 8)}` }),
            h("td", { text: o.customerName }),
            h("td", {}, [
              h("div", { style: "font-size:0.79rem;max-width:240px;", text: loc?.fullAddress || o.deliveryAddress }),
              h("div", { class: "muted mono", text: `${lat?.toFixed?.(5) ?? "—"}, ${lng?.toFixed?.(5) ?? "—"}` }),
              loc && h("span", { class: "pill pill-violet", text: `via ${loc.selectionMethod}` }),
              lat && lng && h("div", { class: "mt-8" }, [
                h("button", {
                  type: "button",
                  class: "btn btn-ghost btn-sm",
                  text: "Map",
                  onClick: () => {
                    state.modal = { type: "admin_map", order: o };
                    render();
                    setTimeout(() => {
                      const el = document.getElementById("admin-order-gmap");
                      if (el) void mountAdminOrderGoogleMap({ mapEl: el, lat, lng, label: loc?.fullAddress || o.deliveryAddress, mapsConfig: state.mapsConfig });
                    }, 0);
                  },
                }),
              ]),
            ]),
            h("td", { text: `₹${o.total}` }),
            h("td", {}, [h("span", { class: `pill ${o.status === "CANCELLED" ? "pill-brand" : o.status === "DELIVERED" ? "pill-green" : "pill-amber"}`, text: o.status })]),
            h("td", { text: o.agent ? `${o.agent.name} (${o.agent.id})` : "Unassigned" }),
            h("td", {}, [
              h("div", { class: "row-gap" }, [
                o.trackingActive && h("button", {
                  class: "btn btn-ghost btn-sm",
                  text: "Advance",
                  onClick: async () => {
                    await api(`/api/admin/orders/${encodeURIComponent(o.orderId)}`, { method: "PUT", body: { advanceStage: true } });
                    await loadAdminData();
                    toast("Order stage advanced");
                    render();
                  },
                }),
                o.trackingActive && h("button", {
                  class: "btn btn-danger btn-sm",
                  text: "Cancel & Refund",
                  onClick: async () => {
                    await api(`/api/admin/orders/${encodeURIComponent(o.orderId)}`, { method: "PUT", body: { cancel: true } });
                    await loadAdminData();
                    toast("Order cancelled & refund initiated", "warn");
                    render();
                  },
                }),
              ]),
            ]),
          ]);
        })),
      ]),
    ]),
    sub === "tickets" && h("div", { style: "display:flex;flex-direction:column;gap:10px;" },
      (state.admin.tickets || []).map((tk) => {
        let replyText = tk.adminReply || "";
        let nextStatus = tk.status;
        return h("div", { class: "ticket-card" }, [
          h("div", { class: "row-between" }, [
            h("div", { class: "row-gap" }, [
              h("span", { class: "pill pill-brand mono", text: tk.tokenId }),
              h("strong", { text: tk.category }),
              h("span", { class: "pill pill-amber", text: `${tk.rating}/5 ★` }),
            ]),
            h("span", { class: "pill pill-green", text: tk.status }),
          ]),
          h("div", { style: "margin-top:6px;font-size:0.88rem;", text: tk.message }),
          h("div", { class: "row-gap mt-8" }, [
            h("select", { class: "select", style: "width:auto;", value: nextStatus, onChange: (e) => { nextStatus = e.target.value; } }, [
              h("option", { value: "OPEN", text: "OPEN", selected: nextStatus === "OPEN" }),
              h("option", { value: "IN_REVIEW", text: "IN_REVIEW", selected: nextStatus === "IN_REVIEW" }),
              h("option", { value: "RESOLVED", text: "RESOLVED", selected: nextStatus === "RESOLVED" }),
            ]),
            h("input", { class: "input", style: "flex:1;", placeholder: "Write support reply...", value: replyText, onInput: (e) => { replyText = e.target.value; } }),
            h("button", {
              class: "btn btn-primary btn-sm",
              text: "Save & Notify",
              onClick: async () => {
                try {
                  await api(`/api/admin/tickets/${encodeURIComponent(tk.tokenId)}`, {
                    method: "PUT",
                    body: { status: nextStatus, adminReply: replyText || "Reviewed by support team." },
                  });
                  await loadAdminData();
                  toast(`Reply sent for ${tk.tokenId}`);
                  render();
                } catch (err) { toast(err.message, "error"); }
              },
            }),
          ]),
        ]);
      })
    ),
    sub === "notifications" && h("div", { class: "admin-table-wrap" }, [
      h("table", { class: "admin-table" }, [
        h("thead", {}, [h("tr", {}, ["Channel", "Status", "Recipient", "Subject", "Kind", "Time"].map((c) => h("th", { text: c })))]),
        h("tbody", {}, (state.admin.notifications || []).map((n) =>
          h("tr", {}, [
            h("td", {}, [h("span", { class: "pill pill-blue", text: n.channel.toUpperCase() })]),
            h("td", {}, [h("span", { class: `pill ${n.deliveryStatus === "FAILED" ? "pill-brand" : "pill-green"}`, text: n.deliveryStatus })]),
            h("td", { class: "mono", text: n.recipientMasked }),
            h("td", { text: n.subject }),
            h("td", { text: n.kind }),
            h("td", { class: "muted", text: new Date(n.createdAt).toLocaleTimeString() }),
          ])
        )),
      ]),
    ]),
    sub === "audit" && h("div", { class: "admin-table-wrap" }, [
      h("table", { class: "admin-table" }, [
        h("thead", {}, [h("tr", {}, ["Action", "Actor Role", "Target", "Summary", "Time"].map((c) => h("th", { text: c })))]),
        h("tbody", {}, (state.admin.audit || []).map((l) =>
          h("tr", {}, [
            h("td", { class: "mono", text: l.action }),
            h("td", { text: l.actorRole }),
            h("td", { class: "mono", text: `${l.targetType}:${l.targetId.slice(0, 8)}` }),
            h("td", { text: l.summary }),
            h("td", { class: "muted", text: new Date(l.createdAt).toLocaleTimeString() }),
          ])
        )),
      ]),
    ]),
  ]);
}

/**
 * Delivery Agent Portal View (REAL device GPS sharing via watchPosition — NO fake/simulated movement!).
 */
let activeWatchId = null;
let watchingOrderId = null;

export function renderAgentPortalView(ctx) {
  const { state, api, toast, render } = ctx;
  const orders = state.agentOrders || [];

  const stopSharing = () => {
    if (activeWatchId !== null && navigator.geolocation) {
      navigator.geolocation.clearWatch(activeWatchId);
    }
    activeWatchId = null;
    watchingOrderId = null;
    toast("Live GPS sharing stopped.");
    render();
  };

  const startSharing = (orderId) => {
    if (!navigator.geolocation) {
      toast("Device GPS is not supported in this browser.", "error");
      return;
    }
    if (activeWatchId !== null) stopSharing();
    watchingOrderId = orderId;
    activeWatchId = navigator.geolocation.watchPosition(
      async (pos) => {
        try {
          await api(`/api/orders/${encodeURIComponent(orderId)}/location`, {
            method: "POST",
            body: {
              lat: Number(pos.coords.latitude.toFixed(6)),
              lng: Number(pos.coords.longitude.toFixed(6)),
              accuracyM: Number.isFinite(pos.coords.accuracy) ? Math.round(pos.coords.accuracy) : null,
            },
          });
          state.agentOrders = (await api("/api/agent/orders")).orders || [];
          render();
        } catch (err) {
          toast(err.message, "warn");
          stopSharing();
        }
      },
      (err) => {
        toast(err.code === 1 ? "GPS permission denied." : `GPS error: ${err.message}`, "error");
        stopSharing();
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 10000 }
    );
    toast("Live device GPS sharing started!");
    render();
  };

  return h("div", { class: "page-scroll" }, [
    h("div", { class: "row-between" }, [
      h("div", {}, [
        h("h2", { style: "margin:0;", text: "Delivery Partner Portal" }),
        h("div", { class: "muted", text: "Share your real device GPS location with customers on active deliveries (auto-stops when completed or cancelled)." }),
      ]),
      h("button", {
        class: "btn btn-ghost btn-sm",
        onClick: async () => {
          state.agentOrders = (await api("/api/agent/orders")).orders || [];
          render();
        },
        text: "Refresh",
      }),
    ]),
    orders.length === 0
      ? h("div", { class: "card-surface empty-state", text: "No delivery orders available right now." })
      : orders.map((o) => {
          const isWatching = watchingOrderId === o.orderId;
          return h("div", { class: "card-surface" }, [
            h("div", { class: "row-between" }, [
              h("div", {}, [
                h("strong", { text: `#${o.orderId.slice(0, 8)} • ${o.restaurantName}` }),
                h("div", { class: "muted", text: `${o.deliveryAddress} • ₹${o.total}` }),
                o.hasLiveAgentGps && h("div", { class: "muted mono", text: `Last Real GPS: ${o.agentLat?.toFixed(5)}, ${o.agentLng?.toFixed(5)}` }),
              ]),
              h("span", { class: `pill ${isWatching ? "pill-green" : "pill-amber"}`, text: isWatching ? "Sharing Live GPS" : `${o.status}` }),
            ]),
            o.trackingActive && h("div", { class: "row-gap mt-8" }, [
              isWatching
                ? h("button", { class: "btn btn-danger btn-sm", onClick: stopSharing, text: "Stop GPS Sharing" })
                : h("button", { class: "btn btn-green btn-sm", onClick: () => startSharing(o.orderId), text: "Start Live GPS Sharing" }),
            ]),
          ]);
        }),
  ]);
}
