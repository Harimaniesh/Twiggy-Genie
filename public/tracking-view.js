import { h } from "./dom.js";
import { createLiveTrackingMapController } from "./google-maps.js";
import { buildMailtoUrl, buildWhatsAppUrl } from "./views-extra.js";

/**
 * Dedicated Google Maps-style Live Order Tracking Page.
 * Desktop: Large persistent interactive map + Order details & 9-stage timeline panel.
 * Mobile: Full-width map + compact expandable details panel.
 */

let mountedOrderId = null;
let trackingCtrl = null;
let cachedMapWrap = null;
let cachedRouteMetaEl = null;

export function destroyTrackingPageController() {
  if (trackingCtrl?.destroy) trackingCtrl.destroy();
  trackingCtrl = null;
  mountedOrderId = null;
  cachedMapWrap = null;
  cachedRouteMetaEl = null;
}

export function updateTrackingMapInPlace(order) {
  if (trackingCtrl && mountedOrderId === order.orderId) {
    void trackingCtrl.update(order);
  }
}

export function renderDedicatedTrackingPage(ctx) {
  const { state, t, api, toast, render, verifyOtpForOrder, resendOtp } = ctx;
  const order =
    state.orders.find((o) => o.orderId === state.trackingOrderId) ||
    state.orders.find((o) => o.trackingActive) ||
    state.orders[0];

  if (!order) {
    return h("div", { class: "page-scroll" }, [
      h("div", { class: "card-surface empty-state" }, [
        h("h2", { text: "No Orders to Track Yet" }),
        h("div", { class: "muted", text: "Place an order to open live Google Maps tracking with real-time route & ETA." }),
        h("button", { class: "btn btn-primary mt-12", onClick: () => { state.tab = "home"; render(); }, text: t("nav_home") }),
      ]),
    ]);
  }

  state.trackingOrderId = order.orderId;
  const isActive = order.status !== "DELIVERED" && order.status !== "CANCELLED";
  const loc = order.deliveryLocation;
  const destLat = loc?.lat ?? order.destLat ?? 0;
  const destLng = loc?.lng ?? order.destLng ?? 0;

  // Reuse persistent map DOM node when updating the same order so map NEVER recreates!
  if (!cachedMapWrap || mountedOrderId !== order.orderId) {
    destroyTrackingPageController();
    mountedOrderId = order.orderId;
    cachedMapWrap = h("div", { class: "tracking-map-host" });
    cachedRouteMetaEl = h("div", { class: "pill pill-green" });
    setTimeout(() => {
      void createLiveTrackingMapController({
        mapEl: cachedMapWrap,
        initialOrder: order,
        mapsConfig: state.mapsConfig,
        api,
        toastFn: toast,
        onRouteInfo: (info) => {
          if (cachedRouteMetaEl) {
            cachedRouteMetaEl.textContent = `${info.distanceKm} km away • ETA ${info.etaMin} mins (Google Routes)`;
          }
        },
      }).then((ctrl) => {
        trackingCtrl = ctrl;
      });
    }, 0);
  }

  if (cachedRouteMetaEl) {
    cachedRouteMetaEl.textContent = !isActive
      ? "Tracking stopped (order ended)"
      : order.hasLiveAgentGps
        ? `Live GPS active • ETA ${order.etaMin} mins${order.lastAgentAccuracyM ? ` (±${Math.round(order.lastAgentAccuracyM)}m)` : ""}`
        : "Waiting for delivery partner to share live GPS";
  }

  const timeline = order.detailedTimeline || [];
  const waNumber = state.comms?.whatsappSupportNumber || "919000000000";
  const supportEmail = state.comms?.supportEmail || "support@twiggy-genie.local";
  const shareText = `Track my Twiggy Order #${order.orderId.slice(0, 8)} from ${order.restaurantName} (${order.detailedStatus || order.status})`;

  const panel = h("aside", { class: `tracking-side-panel ${state.trackingPanelExpanded ? "expanded" : ""}` }, [
    h("button", {
      type: "button",
      class: "btn btn-ghost btn-sm mobile-expand-btn",
      onClick: () => { state.trackingPanelExpanded = !state.trackingPanelExpanded; render(); },
      text: state.trackingPanelExpanded ? "▼ Hide Details" : "▲ Show Order Details",
    }),
    h("div", { class: "row-between" }, [
      h("div", {}, [
        h("strong", { style: "font-size:1.05rem;", text: `${order.restaurantName} • #${order.orderId.slice(0, 8)}` }),
        h("div", { class: "muted", text: `₹${order.total} • ${order.paymentMethod || "UPI"}` }),
      ]),
      h("span", { class: `pill ${isActive ? "pill-amber" : order.status === "DELIVERED" ? "pill-green" : "pill-brand"}`, text: order.detailedStatus || order.status }),
    ]),
    cachedRouteMetaEl,
    h("div", { class: "muted" }, [
      `📍 ${loc?.fullAddress || order.deliveryAddress}`,
      destLat && destLng ? ` (${destLat.toFixed(5)}, ${destLng.toFixed(5)})` : "",
    ]),

    // 9-Stage Delivery Timeline
    h("div", { class: "rail-card" }, [
      h("h3", { text: "Live Delivery Progress (9 Stages)" }),
      h("div", { class: "timeline-9" },
        timeline.map((step, idx) =>
          h("div", { class: `t9-row ${step.reached ? (idx === order.detailedStageIndex ? "current" : "done") : ""}` }, [
            h("span", { class: "t9-dot" }),
            h("span", { text: step.label }),
          ])
        )
      ),
    ]),

    // Delivery Partner Contact Card
    order.agent && h("div", { class: "agent-card" }, [
      h("div", { class: "row-between" }, [
        h("div", {}, [
          h("strong", { text: `${order.agent.name} (${order.agent.rating} ★)` }),
          h("div", { class: "muted", text: `${order.agent.vehicleNo} • ${order.agent.maskedPhone}` }),
        ]),
        isActive && order.agent.phone
          ? h("a", {
              href: `tel:+91${order.agent.phone.replace(/\D/g, "").slice(-10)}`,
              class: "btn btn-green btn-sm",
              style: "text-decoration:none;",
              text: `📞 ${t("agent_call")}`,
            })
          : h("span", { class: "pill", text: "Closed" }),
      ]),
      h("div", { class: "row-gap mt-8" }, [
        h("button", {
          type: "button",
          class: "btn btn-ghost btn-sm",
          onClick: () => { state.tab = "orders"; state.openAgentChat[order.orderId] = true; render(); },
          text: `💬 ${t("agent_message")}`,
        }),
        h("a", { href: buildWhatsAppUrl("", shareText), target: "_blank", rel: "noopener noreferrer", class: "btn wa-btn btn-sm", text: t("whatsapp_share") }),
        h("a", { href: buildMailtoUrl(supportEmail, `Help #${order.orderId.slice(0, 8)}`, shareText), class: "btn mail-btn btn-sm", text: t("email_support") }),
      ]),
    ]),

    order.deliveryOtpRequired && h("div", { class: "otp-box" }, [
      h("div", { class: "row-between" }, [
        h("strong", { style: "font-size:0.84rem;color:var(--amber);", text: t("otp_title") }),
        h("button", { type: "button", class: "btn btn-ghost btn-sm", onClick: () => resendOtp(order.orderId), text: t("otp_resend") }),
      ]),
      h("div", { class: "otp-input-row" }, [
        h("input", {
          class: "input mono",
          maxlength: 6,
          placeholder: "6-digit OTP",
          value: state.otpInputs[order.orderId] || "",
          onInput: (e) => { state.otpInputs[order.orderId] = e.target.value; },
        }),
        h("button", { type: "button", class: "btn btn-green btn-sm", onClick: () => verifyOtpForOrder(order.orderId), text: "Verify" }),
      ]),
    ]),

    h("div", { class: "row-gap" }, [
      h("button", { type: "button", class: "btn btn-ghost btn-sm", onClick: () => { state.tab = "orders"; render(); }, text: "← All Orders" }),
      h("a", { href: buildWhatsAppUrl(waNumber, shareText), target: "_blank", rel: "noopener noreferrer", class: "btn btn-ghost btn-sm", text: t("whatsapp_support") }),
    ]),
  ]);

  return h("div", { class: "tracking-page" }, [
    h("div", { class: "tracking-map-col" }, [cachedMapWrap]),
    panel,
  ]);
}
