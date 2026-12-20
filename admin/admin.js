// admin.js — admin UI. This is only a convenience layer: every action is enforced by
// database.rules.json (admins/<uid> must exist), so editing this file grants nothing.
import { db } from "../firebase.js";
import { onUser, login, logout, isAdmin, seedCategories, verifyProduct, setAdminStatus, setProductApproval, getProductImages, notify, createCoupon, setCouponActive, deleteCoupon } from "../amdmart-db.js?v=20";
import { ref, onValue, remove, set, get, update } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
// Same category order as the main website (shoes & clothes first ... IoT last). Electronics is no longer used on the site.
const CAT_ORDER = ["shoes-clothes", "projects", "hostel", "traditional", "accessories", "books", "iot"];
const catRank = (id) => { const i = CAT_ORDER.indexOf(id); return i < 0 ? 99 : i; };
const D = { products: [], requests: [], users: [], categories: [], coupons: [], deals: [], priv: {}, orders: [] };
let tab = "products", started = false;
const imgCache = {};   // full photos of listings waiting for approval

const list = (snap) => { const a = []; snap.forEach((c) => { a.push({ id: c.key, ...c.val() }); }); return a; };
const run = (fn) => async (...a) => { try { await fn(...a); } catch (e) { alert(e.message); } };

// Fallback lookup: if someone isn't in the bulk users list, fetch their profile directly (users/<uid> + userPrivate/<uid>).
const person = {};
async function loadPerson(id) {
  person[id] = { id, loading: true };
  const u = { id };
  try { Object.assign(u, (await get(ref(db, `users/${id}`))).val() || {}); } catch (e) { u.err = e.message; }
  try { u.email = (await get(ref(db, `userPrivate/${id}/email`))).val(); } catch (_) {}
  try { u.phone = (await get(ref(db, `userPrivate/${id}/phone`))).val(); } catch (_) {}
  try { u.loc = (await get(ref(db, `userPrivate/${id}/location`))).val(); } catch (_) {}
  person[id] = u; draw();
}
function userOf(id) {
  if (!id) return {};
  const base = D.users.find((x) => x.id === id), p = person[id];
  if (!p) loadPerson(id);
  return { id, ...(base || {}), ...(p || {}) };
}
const nameOf = (id, fallback) => { const u = userOf(id); return u.name || fallback || (u.loading ? "Loading…" : "No profile (" + id.slice(0, 6) + ")"); };

/* ---------- WhatsApp click-to-chat (admin reviews and presses Send in WhatsApp) ---------- */
// Returns digits with country code (default 91 for India), or "" if the stored number is unusable.
function waNumber(raw) {
  let d = String(raw ?? "").replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  if (d.length === 10) d = "91" + d;
  return d.length >= 11 && d.length <= 15 ? d : "";
}
const WA_MSG = {
  seller: (product) => `Hello! We are contacting you from AMD Mart.
Someone is interested in purchasing your product: ${product}.
Before proceeding, please:

1. Send us a recent photo or short video of the product.
2. Confirm that the product is available.
3. Tell us a suitable time when the buyer can visit your location and collect it.

Our admin team will verify the product and coordinate with the buyer.
Thank you!
AMD Mart Team`,
  buyer: (product) => `Hello! We are contacting you from AMD Mart.
Good news! The seller has confirmed the availability of ${product}, and our admin team has completed the initial product verification.
Would you still like to purchase this product?
If yes, we will share the seller's contact details and pickup location so you can collect it directly.
Please remember that AMD Mart does not provide home delivery.
Thank you!
AMD Mart Team`
};
const WA_ICON = '<svg viewBox="0 0 32 32" width="16" height="16" aria-hidden="true"><path fill="#fff" d="M16.04 5.33A10.6 10.6 0 0 0 6.9 21.2L5.33 26.67l5.6-1.47a10.6 10.6 0 1 0 5.1-19.87zm0 19.4a8.8 8.8 0 0 1-4.5-1.23l-.32-.19-3.32.87.89-3.24-.21-.33a8.8 8.8 0 1 1 7.46 4.12zm4.83-6.6c-.27-.13-1.57-.78-1.81-.87-.24-.09-.42-.13-.6.13-.17.27-.69.87-.84 1.05-.16.18-.31.2-.58.07-.26-.13-1.12-.41-2.13-1.31-.79-.7-1.32-1.57-1.47-1.83-.15-.27-.02-.41.12-.54.12-.12.27-.31.4-.47.13-.16.18-.27.27-.45.09-.18.04-.33-.02-.47-.07-.13-.6-1.45-.82-1.98-.21-.52-.43-.45-.6-.46h-.51c-.18 0-.47.07-.71.33-.24.27-.93.91-.93 2.22s.95 2.57 1.09 2.75c.13.18 1.87 2.86 4.54 4.01.63.27 1.13.44 1.52.56.64.2 1.22.17 1.68.1.51-.08 1.57-.64 1.79-1.26.22-.62.22-1.15.15-1.26-.06-.11-.24-.18-.51-.31z"/></svg>';
// Messages for the WhatsApp icons on an order card (short, bold labels use WhatsApp's *text* style).
const WA_ORDER = {
  buyer: (name, product, type) => `Hello ${name}! 👋
We're contacting you from *AMD Mart*.

You ordered: *${product}*
Delivery option: *${type === "home" ? "Uber Parcel (home delivery)" : "Manual take-away (collect from seller)"}*

Should we confirm your order? And when should we arrange the ${type === "home" ? "delivery" : "pickup"}?`,
  seller: (name, product, type) => `Hello ${name}! 👋
We're contacting you from *AMD Mart*.

Your product *${product}* has received an order.

Can you confirm that it's available, and when should we arrange the ${type === "home" ? "delivery" : "pickup"}?`
};
// role: "seller" | "buyer". Always renders something so the layout stays consistent.
function waButton(phone, role, product) {
  const label = role === "seller" ? "seller" : "buyer";
  const num = waNumber(phone);
  if (!num) return `<span class="wa wa-off" title="No valid phone number on file" aria-disabled="true">${WA_ICON}<span>No valid number</span></span>`;
  const title = product && String(product).trim() ? String(product).trim() : "the product";
  const url = `https://wa.me/${num}?text=${encodeURIComponent(WA_MSG[role](title))}`;
  return `<a class="wa" href="${esc(url)}" target="_blank" rel="noopener noreferrer" title="Contact on WhatsApp" aria-label="Contact ${label} on WhatsApp">${WA_ICON}<span>Contact on WhatsApp</span></a>`;
}

function start() {
  if (started) return; started = true;
  onValue(ref(db, "products"), (s) => { D.products = list(s); draw(); });
  onValue(ref(db, "productPrivate"), (s) => { D.priv = s.val() || {}; draw(); }, () => {});   // sellers' private pickup addresses
  onValue(ref(db, "requests"), (s) => { D.requests = list(s); draw(); });
  onValue(ref(db, "orders"), (s) => { D.orders = list(s); draw(); });
  onValue(ref(db, "categories"), (s) => { D.categories = list(s).sort((a, b) => catRank(a.id) - catRank(b.id) || (a.order ?? 0) - (b.order ?? 0)); draw(); });
  onValue(ref(db, "deals"), (s) => { D.deals = list(s).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)); draw(); });
  onValue(ref(db, "coupons"), (s) => { D.coupons = list(s).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)); draw(); });
  onValue(ref(db, "users"), (s) => { D.users = list(s); draw(); });   // phone / email / location are fetched only for people actually shown
}

// If the seller's own price wasn't saved, work it back from the listed price (same tiers as the storefront).
const sellerOf = (p) => {
  if (p.sellerPrice != null) return Number(p.sellerPrice);
  if (p.price == null) return null;
  const L = Number(p.price), low = Math.round(L / 1.2);
  return low < 500 ? low : Math.round(L / 1.15);
};
const money = (n) => "₹" + (Math.round(Number(n) * 100) / 100).toLocaleString("en-IN");
/* ---------- delivery estimate ---------- */
const AREAS = [
  ["Vaishnodevi", 23.107, 72.541], ["Chandkheda", 23.106, 72.585], ["Gota", 23.0975, 72.5495],
  ["Vastrapur", 23.0396, 72.5285], ["Navrangpura", 23.0366, 72.5624], ["Satellite", 23.0286, 72.5156],
  ["Bopal", 23.0334, 72.466], ["South Bopal", 23.0245, 72.462], ["Thaltej", 23.0509, 72.5106],
  ["SG Highway", 23.031, 72.507], ["Naranpura", 23.0565, 72.556], ["Maninagar", 22.9968, 72.603],
  ["Bodakdev", 23.04, 72.51], ["Prahlad Nagar", 23.013, 72.509], ["Ambawadi", 23.028, 72.55],
  ["Paldi", 23.0105, 72.56], ["Ellisbridge", 23.0225, 72.56], ["Memnagar", 23.048, 72.537],
  ["Drive In Road", 23.044, 72.53], ["Ghatlodia", 23.067, 72.55], ["Ranip", 23.085, 72.565],
  ["Vadaj", 23.072, 72.56], ["Sabarmati", 23.075, 72.58], ["Shahibaug", 23.054, 72.589],
  ["Sola", 23.078, 72.51], ["Science City", 23.075, 72.49], ["Motera", 23.1, 72.597],
  ["Naroda", 23.068, 72.654], ["Nikol", 23.043, 72.668], ["Vastral", 22.993, 72.656],
  ["Isanpur", 22.977, 72.596], ["Ghuma", 23.003, 72.485], ["Sarkhej", 22.989, 72.493], ["Iscon", 23.0302, 72.5073]
].map(([name, lat, lng]) => ({ name, lat, lng }));
const toRad = (d) => (d * Math.PI) / 180;
function haversine(lat1, lng1, lat2, lng2) {
  const R = 6371000, dLat = toRad(lat2 - lat1), dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
const validCoords = (lat, lng) => typeof lat === "number" && typeof lng === "number" && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);
const deliveryFee = (km) => (km <= 4 ? 50 : Math.max(50, Math.round(10.5 * km + 1e-9)));
function sellerPoint(p) {
  if (validCoords(p.lat, p.lng)) return { lat: p.lat, lng: p.lng };
  const a = AREAS.find((x) => x.name === (p.area || p.location));
  return a ? { lat: a.lat, lng: a.lng } : null;
}
// Returns { km, fee } or null when the buyer's saved location or the seller's area isn't known.
function deliveryEst(buyer, p) {
  const sp = sellerPoint(p || {}), l = buyer && buyer.loc;
  if (!sp || !l || !validCoords(l.lat, l.lng)) return null;
  const km = Math.round(haversine(sp.lat, sp.lng, l.lat, l.lng) / 100) / 10;
  return { km, fee: deliveryFee(km) };
}

// The prices of an order: what seller gets, website (listed) price, what the buyer pays after coupon, and the final with delivery.
function reqPrices(r, p) {
  const web = Number(r.listedPrice ?? p.price);
  const buyer = r.couponCode && r.finalPrice != null ? Number(r.finalPrice) : web;
  // seller price = what the seller typed when listing. Saved as sellerPrice once admin changes the listed price; until then products.price is still the seller's own price.
  const sv = sellerOf(p), seller = sv != null && !isNaN(sv) ? sv : null, est = p.sellerPrice == null;
  const del = deliveryEst(userOf(r.buyerId), p), b = isNaN(buyer) ? null : buyer;
  return { web: isNaN(web) ? null : web, buyer: b, seller, est, del, final: b != null && del ? b + del.fee : null };
}


// Orders are collapsed (header + product photos); the ones the admin opened stay open when the list refreshes.
const openOrders = new Set();
document.addEventListener("toggle", (e) => { const d = e.target; if (d && d.dataset && d.dataset.oid) { if (d.open) openOrders.add(d.dataset.oid); else openOrders.delete(d.dataset.oid); } }, true);
// Round WhatsApp button: opens the person's chat directly.
function waIcon(phone, role, product, name, type) {
  const num = waNumber(phone);
  if (!num) return `<span class="wa-i off" title="No valid phone number on file" aria-label="No WhatsApp number">${WA_ICON}</span>`;
  const title = product && String(product).trim() ? String(product).trim() : "the product";
  const url = `https://wa.me/${num}?text=${encodeURIComponent(WA_ORDER[role](String(name || "").trim() || "there", title, type))}`;
  return `<a class="wa-i" href="${esc(url)}" target="_blank" rel="noopener noreferrer" aria-label="Chat on WhatsApp" title="Chat on WhatsApp (${esc(phone)})">${WA_ICON}</a>`;
}
// One side of an order (buyer or seller): name, university, WhatsApp, area, address, map.
function party(title, name, college, phone, role, product, area, addr, map, extra, ship) {
  return `<div class="pp"><h4>${title}</h4>
    <div class="pp-n"><b>${esc(name)}</b>${waIcon(phone, role, product, name, ship)}</div>
    ${college ? `<small class="pp-u">🎓 ${esc(college)}</small>` : ""}
    <small>📍 ${esc(area || "—")}</small>
    <small>🏠 ${addr ? addr : "Address not given"}</small>
    ${extra || ""}
    ${map ? `<a class="pp-map" href="${esc(map)}" target="_blank" rel="noopener noreferrer">Open map</a>` : ""}</div>`;
}
const mapUrl = (lat, lng) => (validCoords(lat, lng) ? `https://www.google.com/maps?q=${lat},${lng}` : "");

// One cart order: product, buyer + seller side by side, then the price breakdown.
function orderCard(o) {
  const items = Object.values(o.items || {}), a = o.address || {}, buyer = userOf(o.buyerId);
  const st = o.adminStatus || "pending", stTxt = { pending: "New", approved: "Confirmed", rejected: "Rejected", done: "Deal done" }[st] || st;
  const first = items[0] ? items[0].title : "";
  let sellerSum = 0, knownAll = true;
  const bySeller = new Map();
  const rows = items.map((it) => {
    const p = D.products.find((x) => x.id === it.productId) || {};
    const sp = p.id ? sellerOf(p) : null; if (sp != null && !isNaN(sp)) sellerSum += sp; else knownAll = false;
    if (!bySeller.has(it.sellerId)) bySeller.set(it.sellerId, []);
    bySeller.get(it.sellerId).push({ it, p });
    return `<div class="o-item">${p.thumb ? `<img src="${esc(p.thumb)}" alt="" loading="lazy" decoding="async">` : '<div class="o-noimg o-thumb">No image</div>'}
      <div class="o-item-b"><b>${esc(it.title)}</b></div></div>`;
  }).join("");
  const sellers = [...bySeller].map(([sid, list], n) => {
    const u = userOf(sid), src = list.find((x) => D.priv[x.it.productId] || x.p.lat != null) || list[0];
    const pv = D.priv[src.it.productId] || {};
    const addr = [pv.houseNo, pv.address].filter(Boolean).map(esc).join(", ") + (pv.landmark ? ` <em>(Landmark: ${esc(pv.landmark)})</em>` : "");
    return party(bySeller.size > 1 ? `Seller ${n + 1}` : "Seller", nameOf(sid), u.college, u.phone, "seller", list.map((x) => x.it.title).join(", "),
      src.it.area || src.p.area || src.p.location, addr, mapUrl(src.p.lat, src.p.lng),
      bySeller.size > 1 ? `<small class="pp-u">📦 ${esc(list.map((x) => x.it.title).join(", "))}</small>` : "", o.deliveryType);
  }).join("");
  const baddr = [a.houseNo, a.address].filter(Boolean).map(esc).join(", ") + (a.landmark ? ` <em>(Landmark: ${esc(a.landmark)})</em>` : "");
  return `<details class="order ord-d" data-oid="${o.id}"${openOrders.has(o.id) ? " open" : ""}><summary>
    <div class="o-head"><div><b>Order #${esc(o.id.slice(-6).toUpperCase())}</b><br><small>${items.length} item${items.length === 1 ? "" : "s"}</small></div>
      <div><span class="tag${st === "approved" || st === "done" ? " ok" : ""}">${esc(stTxt)}</span><br><small>${new Date(o.createdAt).toLocaleString()}</small></div></div>
    <div class="o-items">${rows}</div>
    <div class="o-sum"><b>${money(o.finalTotal)}</b><span class="o-more"><span class="m-o">View full order</span><span class="m-c">Hide details</span> ▾</span></div></summary>
    <div class="o-body">
    <div class="o-people">${party("Buyer", nameOf(o.buyerId, o.buyerName), buyer.college, buyer.phone, "buyer", items.map((it) => it.title).join(", ") || first, a.area, baddr, mapUrl(a.lat, a.lng), a.label ? `<small class="pp-u">🏷 ${esc(a.label)} address</small>` : "", o.deliveryType)}${sellers}</div>
    ${o.note ? `<p class="o-msg"><small>“${esc(o.note)}”</small></p>` : ""}
    <div class="prices">
      <span><em>Seller's price${knownAll ? "" : " (some unknown)"}</em><b>${money(sellerSum)}</b></span>
      <span><em>AMD Mart price (website)</em><b>${money(o.productTotal)}</b></span>
      ${o.couponCode ? `<span><em>Coupon ${esc(o.couponCode)} (${o.couponType === "flat" ? "₹" + esc(o.couponValue) : esc(o.couponValue) + "%"} off)</em><b>−${money(o.couponDiscount)}</b></span>` : ""}
      <span><em>Price after coupon${o.couponCode ? "" : " (no coupon)"}</em><b>${money(o.amountAfter)}</b></span>
      <span><em>${o.deliveryType === "home" ? "Delivery (Uber Parcel)" : "Delivery (free pickup)"}</em><b>${money(o.deliveryFee || 0)}</b></span>
      <span class="fin"><em>Final price</em><b class="buy">${money(o.finalTotal)}</b></span>
    </div>
    <div class="o-acts"><button data-oadm="${o.id}" data-ost="approved" ${st !== "pending" ? "disabled" : ""}>Confirm</button><button class="done" data-odone="${o.id}" ${st === "done" ? "disabled" : ""}>${st === "done" ? "Deal done ✔" : "Deal done"}</button><button class="red" data-oadm="${o.id}" data-ost="rejected" ${st === "rejected" || st === "done" ? "disabled" : ""}>Reject</button><button class="gray" data-odel="${o.id}">Delete</button></div>
  </div></details>`;
}

// "Deal done" on a cart order: the buyer sees it, income is recorded per product, products are marked sold.
async function finishOrder(o) {
  if (!confirm("Mark this order as Deal done?\nThis records the income and marks the products as sold.")) return;
  const items = Object.values(o.items || {}), total = Number(o.productTotal) || 0, disc = Number(o.couponDiscount) || 0, now = Date.now();
  const up = { [`orders/${o.id}/adminStatus`]: "done", [`orders/${o.id}/adminUpdatedAt`]: now };
  items.forEach((it, n) => {
    const p = D.products.find((x) => x.id === it.productId) || {};
    const share = total > 0 ? Math.round(disc * Number(it.price) / total) : 0, buyerPrice = Number(it.price) - share;
    const sv = p.id ? sellerOf(p) : null, sellerPrice = sv != null && !isNaN(sv) ? sv : buyerPrice;
    const deal = {
      requestId: `${o.id}_${n}`, productId: it.productId, productTitle: String(it.title).slice(0, 100),
      buyerId: o.buyerId, buyerName: nameOf(o.buyerId, o.buyerName).slice(0, 60),
      sellerId: it.sellerId, sellerName: nameOf(it.sellerId).slice(0, 60),
      sellerPrice, listedPrice: Number(it.price), buyerPrice, income: buyerPrice - sellerPrice, createdAt: now
    };
    if (o.couponCode && share > 0) { deal.couponCode = o.couponCode; deal.couponDiscount = share; }
    up[`deals/${o.id}_${n}`] = deal;
    if (p.id) {
      if (p.sellerPrice == null) up[`products/${p.id}/sellerPrice`] = sellerPrice;
      if (p.status !== "sold") { up[`products/${p.id}/status`] = "sold"; up[`products/${p.id}/updatedAt`] = now; }
    }
  });
  await update(ref(db), up);
  try { await notify(o.buyerId, "order", "Deal done", "Your AMD Mart order is complete. Thank you!", {}); } catch (_) {}
}
let drawQ = 0;
function draw() { if (drawQ) return; drawQ = requestAnimationFrame(() => { drawQ = 0; render(); }); }
function render() {
  $("#stats").innerHTML = ["products", "requests", "users", "categories"]
    .map((k) => `<div><b>${k === "requests" ? D.requests.length + D.orders.length : D[k].length}</b>${k === "requests" ? "orders" : k}</div>`).join("");
  const name = (id) => nameOf(id);
  const waiting = D.requests.filter((r) => (r.adminStatus || "pending") === "pending" && r.status !== "cancelled").length + D.orders.filter((o) => (o.adminStatus || "pending") === "pending").length;
  const rt = document.querySelector('.tabs [data-t="requests"]'); if (rt) rt.textContent = waiting ? `Orders (${waiting} new)` : "Orders";
  const pendingList = D.products.filter((p) => p.approval === "pending");
  const at = document.querySelector('.tabs [data-t="approvals"]'); if (at) at.textContent = pendingList.length ? `Listing requests (${pendingList.length} new)` : "Listing requests";
  let h = "";
  if (tab === "approvals") {
    const rejected = D.products.filter((p) => p.approval === "rejected");
    const mk = (p) => {
      const pv = D.priv[p.id] || {}, u = userOf(p.sellerId), pr = p.price != null ? Number(p.price) : null;
      const sv = sellerOf(p), seller = sv != null && !isNaN(sv) ? sv : null;
      const imgs = imgCache[p.id] || (p.thumb ? [p.thumb] : []);
      if (!imgCache[p.id] && !imgCache["_" + p.id]) { imgCache["_" + p.id] = 1; getProductImages(p.id).then((l) => { if (l.length) { imgCache[p.id] = l; draw(); } }).catch(() => {}); }
      const mapL = validCoords(p.lat, p.lng) ? ` <a href="https://www.google.com/maps?q=${p.lat},${p.lng}" target="_blank" rel="noopener noreferrer">📍 map</a>` : "";
      const addr = [pv.houseNo, pv.address].filter(Boolean).map(esc).join(", ");
      const cat = (D.categories.find((c) => c.id === p.category) || {}).name || p.category || "";
      return `<article class="order">
        <div class="o-head"><div><b>${esc(p.title)}</b><br><small>${esc(cat)} · ${esc(p.condition || "")}</small></div><div><span class="tag">${p.approval === "rejected" ? "Rejected" : "Waiting"}</span><br><small>${new Date(p.createdAt).toLocaleString()}</small></div></div>
        <div class="o-gal">${imgs.length ? imgs.map((s) => `<img class="o-img" src="${esc(s)}" alt="">`).join("") : '<div class="o-img o-noimg">No image</div>'}</div>
        <div class="prices">
          <span><em>Seller's price</em><b>${seller != null ? money(seller) : "—"}</b></span>
          <span><em>Website price (AMD Mart)</em><b class="buy">${pr != null ? money(pr) : "—"}</b></span>
          ${p.originalPrice && p.originalPrice !== p.price ? `<span><em>MRP</em><b>${money(p.originalPrice)}</b></span>` : ""}
        </div>
        ${p.description ? `<p class="o-msg"><small>${esc(p.description)}</small></p>` : ""}
        <div class="o-people"><div><h4>Seller</h4><b>${esc(nameOf(p.sellerId))}</b><br>${u.phone ? `<a href="tel:${esc(u.phone)}">${esc(u.phone)}</a>` : '<span class="tag">No number</span>'}
          <br><small>📍 ${esc(p.area || p.location || "—")}${mapL}</small>${addr ? `<br><small>🏠 ${addr}${pv.landmark ? `<br>Landmark: ${esc(pv.landmark)}` : ""}</small>` : ""}${u.college ? `<br><small>${esc(u.college)}</small>` : ""}</div></div>
        <div class="o-acts"><button class="done" data-appr="${p.id}" data-state="approved">Accept</button>${p.approval === "rejected" ? "" : `<button class="red" data-appr="${p.id}" data-state="rejected">Reject</button>`}<button class="edit" data-editp="${p.id}">Edit</button><button class="gray" data-delp="${p.id}">Delete</button></div>
      </article>`;
    };
    h = `<div class="orders">${[...pendingList, ...rejected].sort((x, y) => (x.approval === "rejected") - (y.approval === "rejected") || y.createdAt - x.createdAt).map(mk).join("") || "<p>No listings waiting for approval.</p>"}</div>`;
  } else if (tab === "products") {
    h = `<div class="plist">${D.products.map((p) => {
      const cat = (D.categories.find((c) => c.id === p.category) || {}).name || p.category || "";
      const ap = p.approval === "pending" ? ' <span class="tag">Waiting</span>' : p.approval === "rejected" ? ' <span class="tag">Rejected</span>' : "";
      return `<div class="prow">
        <div class="pr-img">${p.thumb ? `<img src="${esc(p.thumb)}" alt="" loading="lazy" decoding="async">` : "<span>No image</span>"}</div>
        <div class="pr-main"><b>${esc(p.title)}</b>${ap}
          <div class="pr-price">₹${esc(p.price)}${p.originalPrice && p.originalPrice !== p.price ? ` <small>MRP ₹${esc(p.originalPrice)}</small>` : ""}</div>
          <small>${esc(cat)} · ${esc(name(p.sellerId))}</small></div>
        <div class="pr-st"><span class="tag">${esc(p.status || "active")}</span>${p.verified ? ' <span class="tag ok">Verified</span>' : ""}</div>
        <div class="pr-act"><button class="edit" data-editp="${p.id}">Edit</button><button data-ver="${p.id}" data-val="${!p.verified}">${p.verified ? "Unverify" : "Verify"}</button><button class="red" data-delp="${p.id}">Delete</button></div>
      </div>`;
    }).join("") || "<p>No products yet.</p>"}</div>`;
  } else if (tab === "requests") {
    // One person's block: name, phone, address (saved area), plus the WhatsApp button
    const who = (id, fallback, role, product, extraArea, pa) => {
      const u = userOf(id), l = u.loc || {};
      const area = extraArea || l.area;
      const full = pa && (pa.houseNo || pa.address || pa.landmark)
        ? `<br><small>🏠 ${[pa.houseNo, pa.address].filter(Boolean).map(esc).join(", ")}${pa.landmark ? `<br>Landmark: ${esc(pa.landmark)}` : ""}</small>` : "";
      const map = validCoords(l.lat, l.lng) ? ` <a href="https://www.google.com/maps?q=${l.lat},${l.lng}" target="_blank" rel="noopener noreferrer">📍 map</a>` : "";
      return `<b>${esc(nameOf(id, fallback))}</b><br>${u.phone ? `<a href="tel:${esc(u.phone)}">${esc(u.phone)}</a>` : '<span class="tag">No number</span>'}`
        + `<br><small>${area ? "📍 " + esc(area) : "Address not saved"}${extraArea ? "" : map}</small>` + full
        + (u.college ? `<br><small>${esc(u.college)}</small>` : "") + (u.email ? `<br><small>${esc(u.email)}</small>` : "")
        + (role ? `<br>${waButton(u.phone, role, product)}` : "");
    };
    const adminSt = { pending: "Pending", approved: "Verified", rejected: "Rejected" };
    const reqs = [...D.requests].sort((a, b) => b.createdAt - a.createdAt);
    h = `<div class="orders">${reqs.map((r) => {
      const p = D.products.find((x) => x.id === r.productId) || {};
      const a = r.adminStatus || "pending";
      const pr = reqPrices(r, p), deal = D.deals.find((d) => d.id === r.id);
      const sellerArea = p.area || p.location || "";
      const img = p.thumb ? `<img class="o-img" src="${esc(p.thumb)}" alt="${esc(r.productTitle || p.title || "")}">` : '<div class="o-img o-noimg">No image</div>';
      const delRow = pr.del
        ? `<span><em>Delivery (Uber Parcel, ~${pr.del.km} km)</em><b>${money(pr.del.fee)}</b></span>`
        : `<span><em>Delivery (Uber Parcel)</em><b>can't estimate</b></span>`;
      const prices = `<div class="prices">
        <span><em>Seller's price (entered while listing)</em><b>${pr.seller != null ? money(pr.seller) + (pr.est ? " <small>(est.)</small>" : "") : "not set"}</b></span>
        <span><em>AMD Mart price (website)</em><b>${pr.web != null ? money(pr.web) : "—"}</b></span>
        ${r.couponCode ? `<span><em>Coupon ${esc(r.couponCode)} (${r.couponType === "flat" ? "₹" + esc(r.couponValue) : esc(r.couponValue) + "%"} off)</em><b>−${money(r.couponDiscount)}</b></span>` : ""}
        <span><em>Price after coupon${r.couponCode ? "" : " (no coupon)"}</em><b>${pr.buyer != null ? money(pr.buyer) : "—"}</b></span>
        ${delRow}
        <span class="fin"><em>Final price with delivery</em><b class="buy">${pr.final != null ? money(pr.final) : "—"}</b></span>
        ${pr.buyer != null ? `<small>Free pickup instead of delivery: ${money(pr.buyer)}</small>` : ""}
      </div>`;
      return `<article class="order">
        <div class="o-head"><div><b>${esc(r.productTitle || p.title || "Product")}</b>${sellerArea ? `<br><small>${esc(sellerArea)}</small>` : ""}</div>
          <div><span class="tag">${r.status === "cancelled" ? "Cancelled by buyer" : adminSt[a] || a}</span>${deal ? ` <span class="tag ok">Deal done ✔</span>` : ""}<br><small>${new Date(r.createdAt).toLocaleString()}</small></div></div>
        ${img}
        ${r.message ? `<p class="o-msg"><small>“${esc(r.message)}”</small></p>` : ""}
        <div class="o-people">
          <div><h4>Buyer</h4>${who(r.buyerId, r.buyerName, "buyer", r.productTitle || p.title)}</div>
          <div><h4>Seller</h4>${who(r.sellerId, undefined, "seller", r.productTitle || p.title, sellerArea, D.priv[r.productId])}</div>
        </div>
        ${prices}
        <div class="o-acts"><button data-areq="${r.id}" data-ast="approved" ${a === "approved" ? "disabled" : ""}>Verify</button><button class="red" data-areq="${r.id}" data-ast="rejected" ${a === "rejected" ? "disabled" : ""}>Reject</button><button class="done" data-deal="${r.id}" ${deal ? "disabled" : ""}>${deal ? "Deal done ✔" : "Deal done"}</button><button class="gray" data-delr="${r.id}">Delete</button></div>
      </article>`;
    }).join("") || "<p>No orders yet.</p>"}</div>`;
    const ordersH = [...D.orders].sort((x, y) => y.createdAt - x.createdAt).map(orderCard).join("");
    h = (ordersH ? `<div class="orders">${ordersH}</div>` : "") + (D.requests.length ? (ordersH ? '<h4 class="sub-h">Older single-product requests</h4>' : "") + h : "");
    if (!h) h = "<p>No orders yet.</p>";
  } else if (tab === "users") {
    h = `<table><tr><th>Name</th><th>Phone</th><th>Email</th><th>College</th><th>Joined</th></tr>${D.users.map((u0) => { const u = userOf(u0.id); return `<tr><td>${esc(u.name)}</td><td>${u.phone ? `<a href="tel:${esc(u.phone)}">${esc(u.phone)}</a>` : "—"}</td><td>${esc(u.email || "")}</td><td>${esc(u.college || "")}</td><td>${new Date(u.createdAt).toLocaleDateString()}</td></tr>`; }).join("")}</table>`;
  } else if (tab === "income") {
    const sum = (k) => D.deals.reduce((t, d) => t + (Number(d[k]) || 0), 0);
    const cls = (n) => (n < 0 ? "neg" : "pos");
    h = `<table><tr><th>Date</th><th>Product</th><th>Buyer</th><th>Seller</th><th>Seller price</th><th>Website price</th><th>Coupon</th><th>Buyer paid</th><th>Income</th><th></th></tr>${D.deals.map((d) =>
      `<tr><td>${new Date(d.createdAt).toLocaleDateString()}</td><td><b>${esc(d.productTitle || "")}</b></td><td>${esc(d.buyerName || nameOf(d.buyerId))}</td><td>${esc(d.sellerName || nameOf(d.sellerId))}</td>
      <td>${money(d.sellerPrice)}</td><td>${money(d.listedPrice)}</td><td>${d.couponCode ? `<b>${esc(d.couponCode)}</b><br><small>−${money(d.couponDiscount)}</small>` : "—"}</td><td>${money(d.buyerPrice)}</td>
      <td class="${cls(d.income)}">${money(d.income)}</td><td><button class="red" data-deld="${esc(d.id)}">Remove</button></td></tr>`).join("") || '<tr><td colspan="10">No completed deals yet. Press “Deal done” in the Orders tab.</td></tr>'}
      <tfoot><tr><td colspan="4">Total (${D.deals.length} deal${D.deals.length === 1 ? "" : "s"})</td><td>${money(sum("sellerPrice"))}</td><td>${money(sum("listedPrice"))}</td><td></td><td>${money(sum("buyerPrice"))}</td><td class="${cls(sum("income"))}">${money(sum("income"))}</td><td></td></tr></tfoot></table>
      <p style="margin-top:14px;font-size:18px"><b>Total income: <span class="${cls(sum("income"))}">${money(sum("income"))}</span></b></p>`;
  } else if (tab === "coupons") {
    const state = (c) => c.active === false ? "Disabled" : (Number(c.used) || 0) >= (Number(c.maxUses) || 0) ? "Used up" : "Active";
    h = `<form class="inline" id="cpn-f"><input name="code" placeholder="Coupon code (e.g. WELCOME10)" maxlength="20" required style="text-transform:uppercase">
      <select name="type"><option value="pct">Percentage (%) off</option><option value="flat">Flat ₹ off</option></select>
      <input name="value" type="number" min="1" step="1" placeholder="Discount (e.g. 10)" required>
      <input name="maxUses" type="number" min="1" step="1" placeholder="Can be used how many times?" required>
      <button>Create coupon</button></form>
      <table><tr><th>Code</th><th>Discount</th><th>Used</th><th>Status</th><th></th></tr>${D.coupons.map((c) =>
      `<tr><td><b>${esc(c.code || c.id)}</b></td><td>${c.type === "flat" ? "₹" + esc(c.value) : esc(c.value) + "%"} off</td><td>${Number(c.used) || 0} / ${esc(c.maxUses)}</td><td><span class="tag">${state(c)}</span></td>
      <td><button class="gray" data-tgcp="${esc(c.id)}" data-val="${c.active === false}">${c.active === false ? "Enable" : "Disable"}</button><button class="red" data-delcp="${esc(c.id)}">Delete</button></td></tr>`).join("") || '<tr><td colspan="5">No coupons yet.</td></tr>'}</table>`;
  } else {
    h = `<form class="inline" id="cat-f"><input name="name" placeholder="New category name" required><button>Add</button><button type="button" class="gray" id="seed">Add default categories</button></form>
      <table><tr><th>ID</th><th>Name</th><th></th></tr>${D.categories.map((c) =>
      `<tr><td>${esc(c.id)}</td><td>${esc(c.name)}${c.id === "electronics" ? " <small>(not shown on the website any more)</small>" : ""}</td><td><button class="red" data-delc="${c.id}">Delete</button></td></tr>`).join("")}</table>`;
  }
  $("#content").innerHTML = h;
}

/* ---------- edit product (admin) ---------- */
const CONDITIONS = ["New", "Like New", "Used"];
let editId = null, editBase = 0, editApplied = false;
const rupee = (n) => "₹" + (Math.round(n * 100) / 100).toLocaleString("en-IN");
function openEdit(id) {
  const p = D.products.find((x) => x.id === id); if (!p) return;
  const f = $("#ed-f"); editId = id; editBase = sellerOf(p) || 0; editApplied = false;
  f.elements.title.value = p.title || ""; f.price.value = p.price ?? ""; f.originalPrice.value = p.originalPrice ?? "";
  f.location.value = p.area || p.location || ""; f.description.value = p.description || "";
  f.status.value = p.status === "sold" ? "sold" : "active"; f.verified.checked = !!p.verified;
  const live = D.categories.filter((c) => c.id !== "electronics" || p.category === "electronics");
  const cats = live.some((c) => c.id === p.category) ? live : [...live, { id: p.category, name: p.category }];
  f.category.innerHTML = cats.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join(""); f.category.value = p.category;
  const conds = CONDITIONS.includes(p.condition) || !p.condition ? CONDITIONS : [...CONDITIONS, p.condition];
  f.condition.innerHTML = conds.map((c) => `<option>${esc(c)}</option>`).join(""); f.condition.value = p.condition || "Used";
  f.cval.value = ""; $("#ed-base").textContent = rupee(editBase); $("#ed-prev").textContent = "";
  $("#ed").showModal();
}
function applyCommission() {
  const f = $("#ed-f"), v = Number(f.cval.value);
  if (!(v >= 0) || f.cval.value === "") return alert("Enter the commission first.");
  const add = f.ctype.value === "pct" ? editBase * v / 100 : v;
  const price = Math.round(editBase + add);
  f.price.value = price; editApplied = true;
  $("#ed-prev").textContent = `Buyer pays ${rupee(price)} · seller gets ${rupee(editBase)} · your commission ${rupee(price - editBase)}`;
}
async function saveEdit(f) {
  const p = D.products.find((x) => x.id === editId); if (!p) throw new Error("Product not found.");
  const title = f.elements.title.value.trim(), price = Number(f.price.value);
  if (!title) throw new Error("Title is required.");
  if (f.price.value === "" || !(price >= 0) || price > 10000000) throw new Error("Enter a valid price.");
  const mrp = f.originalPrice.value === "" ? price : Number(f.originalPrice.value);
  if (!(mrp >= 0)) throw new Error("Enter a valid original price.");
  const area = f.location.value.trim().slice(0, 100);
  const upd = {
    title, price, originalPrice: mrp, category: f.category.value, condition: f.condition.value,
    description: f.description.value.trim(), location: area, area, status: f.status.value,
    verified: f.verified.checked, updatedAt: Date.now()
  };
  if (editApplied) upd.sellerPrice = editBase;   // remember what the seller gets, for income reports
  else if (p.sellerPrice == null && price !== Number(p.price)) upd.sellerPrice = sellerOf(p);   // first manual price change: keep the seller's original price
  if (area !== (p.area || p.location || "")) { upd.lat = null; upd.lng = null; }   // old coordinates no longer match the new area
  await update(ref(db, `products/${editId}`), upd);
  $("#ed").close();
}

/* ---------- deal done ---------- */
let dealId = null, dealBuyer = 0;
function openDeal(id) {
  const r = D.requests.find((x) => x.id === id); if (!r) return;
  const p = D.products.find((x) => x.id === r.productId) || {}, pr = reqPrices(r, p);
  if (pr.buyer == null) return alert("Can't work out the buyer's price for this request.");
  dealId = id; dealBuyer = pr.buyer;
  const f = $("#dl-f");
  $("#dl-title").textContent = r.productTitle || p.title || "Product";
  $("#dl-web").textContent = money(pr.web ?? pr.buyer); $("#dl-buyer").textContent = money(pr.buyer);
  $("#dl-cpn").textContent = r.couponCode ? `(coupon ${r.couponCode}, −${money(r.couponDiscount)})` : "";
  f.sellerPrice.value = pr.seller ?? ""; f.markSold.checked = p.status !== "sold"; f.markSold.disabled = !p.id;
  previewDeal(); $("#dl").showModal();
}
function previewDeal() {
  const v = $("#dl-f").sellerPrice.value, el = $("#dl-prev");
  if (v === "") { el.textContent = ""; return; }
  const inc = dealBuyer - Number(v);
  el.textContent = `Your income on this deal: ${money(inc)}`; el.style.color = inc < 0 ? "#c2453b" : "#1d6f3f";
}
async function saveDeal(f) {
  const r = D.requests.find((x) => x.id === dealId); if (!r) throw new Error("Request not found.");
  if (D.deals.some((d) => d.id === dealId)) throw new Error("This deal is already recorded.");
  const p = D.products.find((x) => x.id === r.productId) || {}, pr = reqPrices(r, p);
  const sellerPrice = Number(f.sellerPrice.value);
  if (f.sellerPrice.value === "" || !(sellerPrice >= 0) || sellerPrice > 10000000) throw new Error("Enter the seller's price.");
  const deal = {
    requestId: r.id, productId: r.productId || "", productTitle: (r.productTitle || p.title || "").slice(0, 100),
    buyerId: r.buyerId || "", buyerName: nameOf(r.buyerId, r.buyerName).slice(0, 60),
    sellerId: r.sellerId || "", sellerName: nameOf(r.sellerId).slice(0, 60),
    sellerPrice, listedPrice: pr.web ?? pr.buyer, buyerPrice: pr.buyer, income: pr.buyer - sellerPrice, createdAt: Date.now()
  };
  if (r.couponCode) { deal.couponCode = r.couponCode; deal.couponDiscount = Number(r.couponDiscount) || 0; }
  const up = { [`deals/${r.id}`]: deal };
  if (p.id) {
    if (p.sellerPrice == null) up[`products/${p.id}/sellerPrice`] = sellerPrice;
    if (f.markSold.checked && p.status !== "sold") { up[`products/${p.id}/status`] = "sold"; up[`products/${p.id}/updatedAt`] = Date.now(); }
  }
  await update(ref(db), up);
  $("#dl").close();
}

document.addEventListener("input", (e) => { if (e.target.closest("#dl-f")) previewDeal(); });
document.addEventListener("click", run(async (e) => {
  const t = e.target.closest("button"); if (!t) return;
  if (t.dataset.t) { tab = t.dataset.t; document.querySelectorAll(".tabs button").forEach((b) => b.classList.toggle("on", b === t)); draw(); }
  else if (t.dataset.appr) {
    const p = D.products.find((x) => x.id === t.dataset.appr);
    if (p) await setProductApproval(p.id, t.dataset.state, p.sellerId, p.title);
  }
  else if (t.dataset.oadm) {
    const o = D.orders.find((x) => x.id === t.dataset.oadm);
    if (o) {
      await update(ref(db, `orders/${o.id}`), { adminStatus: t.dataset.ost, adminUpdatedAt: Date.now() });
      try { await notify(o.buyerId, "order", t.dataset.ost === "approved" ? "Order confirmed" : "Order rejected", t.dataset.ost === "approved" ? "AMD Mart confirmed your order. We will contact you shortly." : "Sorry, AMD Mart could not accept your order.", {}); } catch (_) {}
    }
  }
  else if (t.dataset.odone) { const o = D.orders.find((x) => x.id === t.dataset.odone); if (o) await finishOrder(o); }
  else if (t.dataset.odel) { if (confirm("Delete this order?")) await remove(ref(db, `orders/${t.dataset.odel}`)); }
  else if (t.dataset.ver) await verifyProduct(t.dataset.ver, t.dataset.val === "true");
  else if (t.dataset.editp) openEdit(t.dataset.editp);
  else if (t.dataset.deal) openDeal(t.dataset.deal);
  else if (t.id === "dl-cancel") $("#dl").close();
  else if (t.dataset.deld) { if (confirm("Remove this deal from income?")) await remove(ref(db, `deals/${t.dataset.deld}`)); }
  else if (t.id === "ed-cancel") $("#ed").close();
  else if (t.id === "ed-apply") applyCommission();
  else if (t.dataset.delp) { if (confirm("Delete this product? This removes it and its photos for good.")) await update(ref(db), { [`products/${t.dataset.delp}`]: null, [`productImages/${t.dataset.delp}`]: null, [`productPrivate/${t.dataset.delp}`]: null }); }
  else if (t.dataset.areq) {
    const r = D.requests.find((x) => x.id === t.dataset.areq);
    if (r) await setAdminStatus(r.id, t.dataset.ast, r.buyerId, r.sellerId, r.productTitle);
  }
  else if (t.dataset.delr) { if (confirm("Delete this request?")) await remove(ref(db, `requests/${t.dataset.delr}`)); }
  else if (t.dataset.delc) { if (confirm("Delete this category?")) await remove(ref(db, `categories/${t.dataset.delc}`)); }
  else if (t.dataset.tgcp) await setCouponActive(t.dataset.tgcp, t.dataset.val === "true");
  else if (t.dataset.delcp) { if (confirm("Delete this coupon?")) await deleteCoupon(t.dataset.delcp); }
  else if (t.id === "seed") alert(`${await seedCategories()} categories added.`);
  else if (t.id === "out") await logout();
}));
document.addEventListener("submit", run(async (e) => {
  e.preventDefault();
  if (e.target.id === "login-f") { const d = Object.fromEntries(new FormData(e.target)); await login(d.email, d.password); }
  if (e.target.id === "ed-f") await saveEdit(e.target);
  if (e.target.id === "dl-f") await saveDeal(e.target);
  if (e.target.id === "cpn-f") { await createCoupon(Object.fromEntries(new FormData(e.target))); e.target.reset(); }
  if (e.target.id === "cat-f") {
    const name = e.target.name.value.trim();
    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    if ((await get(ref(db, `categories/${id}`))).exists()) throw new Error("Category already exists.");
    await set(ref(db, `categories/${id}`), { name, order: D.categories.length });
  }
}));

onUser(async (u) => {
  const ok = u && (await isAdmin());
  $("#login").classList.toggle("hidden", !!u);
  $("#out").classList.toggle("hidden", !u);
  $("#denied").classList.toggle("hidden", !u || ok);
  $("#panel").classList.toggle("hidden", !ok);
  if (ok) start();
});