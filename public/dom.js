/**
 * Safe, zero-HTML DOM helpers.
 * Guarantees XSS immunity: never uses innerHTML, outerHTML, or insertAdjacentHTML.
 */

function isSafeUrl(attr, val) {
  const s = String(val).trim();
  if (!s || s.startsWith("/") || s.startsWith("#") || s.startsWith("./")) return true;
  const lower = s.toLowerCase();
  if (attr === "src" && lower.startsWith("data:image/")) return true;
  return (
    lower.startsWith("https://") ||
    lower.startsWith("http://") ||
    (attr === "href" && (lower.startsWith("mailto:") || lower.startsWith("tel:")))
  );
}

export function h(tag, attrs = {}, children = []) {
  const el = document.createElement(tag);
  if (attrs && typeof attrs === "object") {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "class" || k === "className") {
        el.className = String(v);
      } else if (k === "text") {
        el.textContent = String(v);
      } else if (k.startsWith("on") && typeof v === "function") {
        el.addEventListener(k.slice(2).toLowerCase(), v);
      } else if (k === "dataset" && typeof v === "object") {
        for (const [dk, dv] of Object.entries(v)) {
          el.dataset[dk] = String(dv);
        }
      } else if ((k === "href" || k === "src") && !isSafeUrl(k, v)) {
        // Drop unsafe URL schemes (e.g. javascript:, data:text/html) as defense in depth
        continue;
      } else if (k === "value" && ("value" in el)) {
        el.value = String(v);
      } else if (k === "checked" && ("checked" in el)) {
        el.checked = Boolean(v);
      } else if (k === "disabled" && ("disabled" in el)) {
        el.disabled = Boolean(v);
      } else {
        el.setAttribute(k, v === true ? "" : String(v));
      }
    }
  }
  appendChildren(el, children);
  return el;
}

export function appendChildren(parent, children) {
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) {
      appendChildren(parent, child);
    } else if (child instanceof Node) {
      parent.appendChild(child);
    } else {
      parent.appendChild(document.createTextNode(String(child)));
    }
  }
}

export function clear(el) {
  el.replaceChildren();
  return el;
}

const SVG_NS = "http://www.w3.org/2000/svg";

export function svgIcon(name, size = 18, className = "") {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  if (className) svg.setAttribute("class", className);

  const add = (tag, attrs) => {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    svg.appendChild(node);
  };

  switch (name) {
    case "sparkles":
      add("path", { d: "M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" });
      add("path", { d: "M19 3v4M21 5h-4M5 17v2M6 18H4" });
      break;
    case "shield":
      add("path", { d: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" });
      add("path", { d: "M9 12l2 2 4-4" });
      break;
    case "shield-alert":
      add("path", { d: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" });
      add("path", { d: "M12 8v4M12 16h.01" });
      break;
    case "cart":
      add("circle", { cx: "9", cy: "21", r: "1" });
      add("circle", { cx: "20", cy: "21", r: "1" });
      add("path", { d: "M1 1h4l2.7 13.4a2 2 0 0 0 2 1.6h9.7a2 2 0 0 0 2-1.6L23 6H6" });
      break;
    case "mic":
      add("path", { d: "M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" });
      add("path", { d: "M19 10v2a7 7 0 0 1-14 0v-2M12 19v4M8 23h8" });
      break;
    case "send":
      add("path", { d: "M22 2L11 13" });
      add("path", { d: "M22 2l-7 20-4-9-9-4 20-7z" });
      break;
    case "search":
      add("circle", { cx: "11", cy: "11", r: "8" });
      add("path", { d: "M21 21l-4.3-4.3" });
      break;
    case "clock":
      add("circle", { cx: "12", cy: "12", r: "10" });
      add("path", { d: "M12 6v6l4 2" });
      break;
    case "users":
      add("path", { d: "M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" });
      add("circle", { cx: "9", cy: "7", r: "4" });
      add("path", { d: "M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" });
      break;
    case "flame":
      add("path", { d: "M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z" });
      break;
    case "chat":
      add("path", { d: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" });
      break;
    case "store":
      add("path", { d: "M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" });
      add("path", { d: "M9 22V12h6v10" });
      break;
    case "package":
      add("path", { d: "M16.5 9.4l-9-5.19M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" });
      add("path", { d: "M3.27 6.96L12 12.01l8.73-5.05M12 22.08V12" });
      break;
    case "user":
      add("path", { d: "M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" });
      add("circle", { cx: "12", cy: "7", r: "4" });
      break;
    case "logout":
      add("path", { d: "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" });
      break;
    case "volume":
      add("polygon", { points: "11 5 6 9 2 9 2 15 6 15 11 19 11 5" });
      add("path", { d: "M15.54 8.46a5 5 0 0 1 0 7.07M19.07 4.93a10 10 0 0 1 0 14.14" });
      break;
    case "check":
      add("path", { d: "M20 6L9 17l-5-5" });
      break;
    case "x":
      add("path", { d: "M18 6L6 18M6 6l12 12" });
      break;
    case "trash":
      add("path", { d: "M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" });
      break;
    default:
      add("circle", { cx: "12", cy: "12", r: "8" });
  }
  return svg;
}

/**
 * Safely renders limited inline bold markdown (**text**) into DOM nodes without innerHTML.
 */
export function renderSafeText(text) {
  const frag = document.createDocumentFragment();
  const lines = String(text ?? "").split("\n");
  lines.forEach((line, lineIdx) => {
    const parts = line.split(/(\*\*[^*]+\*\*)/g);
    for (const part of parts) {
      if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
        frag.appendChild(h("strong", { text: part.slice(2, -2) }));
      } else if (part) {
        frag.appendChild(document.createTextNode(part));
      }
    }
    if (lineIdx < lines.length - 1) frag.appendChild(document.createElement("br"));
  });
  return frag;
}
