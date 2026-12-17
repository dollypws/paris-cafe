import { db } from "./firebase-config.js";
import {
  MENU_ALLERGENS,
  MENU_CATEGORIES,
  MENU_LABELS,
  createMenuItem,
  normalizeMenuName
} from "./data/menu-schema.js";
import { STOREFRONT_CONFIG } from "./data/storefront-config.js";
import { FALLBACK_PHOTO, MENU_CATEGORY_PHOTOS } from "./data/photo-urls.js";
import {
  addCartItem,
  cartSubtotal,
  makeCartItem,
  readCart,
  writeCart
} from "./storefront/cart-store.js";
import { getStoreMapLinks } from "./storefront/map-links.js";
import {
  collection,
  doc,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  where,
  addDoc
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const menuRef = collection(db, "menu_items");
const ordersRef = collection(db, "orders");
const reservationsRef = collection(db, "reservations");
const fallbackImage = FALLBACK_PHOTO;
const categoryImages = MENU_CATEGORY_PHOTOS;
const currencyFormatter = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const MAX_EMBEDDED_IMAGE_DATA_URL_LENGTH = 620_000;

let menuItems = [];
let hasLiveMenu = false;
let cart = [];
let selectedCategory = "";
let selectedAllergens = new Set();
let selectedCareerCategory = "";
let activeDetailItem = null;
let toastTimer = 0;
let storeName = STOREFRONT_CONFIG.name;

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[character]));
}

function formatPrice(value) {
  return Number.isFinite(value) ? currencyFormatter.format(value) : "Giá đang cập nhật";
}

function effectivePrice(item) {
  return item.gia_khuyen_mai ?? item.gia;
}

function resolveImageSrc(value, category = "") {
  const source = String(value || "").trim();
  if (!source) return categoryImages[category] || fallbackImage;
  if (isSafeEmbeddedImage(source)) return source;
  if (isSafeAssetPath(source)) {
    const assetUrl = new URL(source, window.location.href);
    if (assetUrl.origin === window.location.origin && assetUrl.pathname.includes("/assets/")) return assetUrl.href;
    return categoryImages[category] || fallbackImage;
  }
  try {
    const url = new URL(source, window.location.href);
    if (url.protocol === "https:" && source) return url.href;
  } catch {
    return categoryImages[category] || fallbackImage;
  }
  return categoryImages[category] || fallbackImage;
}

function isSafeEmbeddedImage(value) {
  const candidate = String(value || "");
  return candidate.length <= MAX_EMBEDDED_IMAGE_DATA_URL_LENGTH &&
    /^data:image\/(?:png|webp|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(candidate);
}

function isSafeAssetPath(value) {
  const candidate = String(value || "").trim();
  const path = candidate.startsWith("../")
    ? candidate.slice(3)
    : candidate.startsWith("./")
      ? candidate.slice(2)
      : candidate;
  if (!path.startsWith("assets/")) return false;
  const segments = path.split("/");
  return segments.length > 1 &&
    segments.every((segment) => segment && segment !== "." && segment !== ".." && /^[A-Za-z0-9._-]+$/.test(segment));
}

function safeBrandLogo(value) {
  const candidate = String(value || "").trim();
  if (!candidate) return "";
  if (isSafeEmbeddedImage(candidate)) return candidate;
  if (isSafeAssetPath(candidate)) {
    const assetUrl = new URL(candidate, window.location.href);
    return assetUrl.origin === window.location.origin && assetUrl.pathname.includes("/assets/")
      ? assetUrl.href
      : "";
  }
  try {
    const url = new URL(candidate);
    const host = url.hostname.toLowerCase();
    const isIpLiteral = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.startsWith("[");
    const isLocalHost = host === "localhost" || host.endsWith(".localhost") ||
      host.endsWith(".local") || host.endsWith(".internal");
    return url.protocol === "https:" && !url.username && !url.password && !isIpLiteral && !isLocalHost
      ? url.href
      : "";
  } catch {
    return "";
  }
}

function renderStoreBrand(data = {}) {
  storeName = typeof data.name === "string" && data.name.trim()
    ? data.name.trim()
    : STOREFRONT_CONFIG.name;
  const configuredLogo = typeof data.logoUrl === "string" ? data.logoUrl : STOREFRONT_CONFIG.logoUrl;
  const logoUrl = safeBrandLogo(configuredLogo);
  $$("[data-store-name]").forEach((element) => {
    element.textContent = storeName;
  });
  $$("[data-store-logo]").forEach((image) => {
    if (!logoUrl) {
      image.removeAttribute("src");
      image.classList.add("hidden");
      return;
    }
    image.onerror = () => image.classList.add("hidden");
    image.onload = () => image.classList.remove("hidden");
    image.src = logoUrl;
    image.classList.remove("hidden");
  });
  const brandLink = $(".site-header .store-brand");
  brandLink?.setAttribute("aria-label", `${storeName}, về đầu trang`);
  const mapFrame = $("#storeMapFrame");
  if (mapFrame) mapFrame.title = `Bản đồ vị trí ${storeName}`;
  const zaloImage = $("#zaloQrImage");
  if (zaloImage) zaloImage.alt = `Mã QR Zalo của ${storeName}`;
  const zaloDownload = $("#zaloQrDownload");
  if (zaloDownload) zaloDownload.download = `${storeName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-zalo-qr.jpg`;
  const description = document.querySelector('meta[name="description"]');
  if (description) description.content = `Bánh thủ công kiểu Pháp, pâtisserie và cà phê tại ${storeName}. Xem thực đơn, đặt món và đặt bàn trực tuyến.`;
  document.title = `${storeName} — Boulangerie, Pâtisserie & Coffee House`;
}

function listenToStoreBrand() {
  onSnapshot(doc(db, "config", "storefront"), (snapshot) => {
    renderStoreBrand(snapshot.exists() ? snapshot.data() : STOREFRONT_CONFIG);
  }, (error) => {
    console.error("Không thể tải nhận diện cửa hàng:", error);
  });
}

function imageFallbackFor(category) {
  return categoryImages[category] || fallbackImage;
}

function setLiveStatus(text, isLive) {
  const badge = $("#syncStatus");
  if (!badge) return;
  badge.textContent = text;
  badge.classList.toggle("is-live", Boolean(isLive));
  badge.classList.toggle("is-preview", !isLive);
}

function setMessage(element, message, isError = false) {
  if (!element) return;
  element.textContent = message;
  element.classList.toggle("hidden", !message);
  element.classList.toggle("is-error", isError);
  element.classList.toggle("is-success", Boolean(message) && !isError);
}

function showToast(message) {
  const toast = $("#storeToast");
  if (!toast) return;
  toast.textContent = message;
  toast.classList.remove("hidden");
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.add("hidden"), 3200);
}

function initializeCart() {
  try {
    cart = readCart(window.localStorage);
  } catch (error) {
    cart = [];
    console.error("Không thể đọc giỏ hàng đã lưu:", error);
    showToast("Không thể khôi phục giỏ hàng trên thiết bị này.");
  }
  renderCart();
}

function persistCart() {
  try {
    writeCart(cart, window.localStorage);
  } catch (error) {
    console.error("Không thể lưu giỏ hàng:", error);
    showToast("Không thể lưu giỏ hàng. Hãy kiểm tra cài đặt lưu trữ của trình duyệt.");
  }
}

function getStoreTimeParts(date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: STOREFRONT_CONFIG.timeZone || "Europe/Paris",
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    weekday: WEEKDAYS[values.weekday],
    date: `${values.year}-${values.month}-${values.day}`,
    minutes: Number(values.hour) * 60 + Number(values.minute),
    hour: Number(values.hour),
    minute: Number(values.minute),
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day)
  };
}

function parseStoreDateTime(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(value || ""));
  if (!match) return null;
  const [, yearText, monthText, dayText, hourText, minuteText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const targetUtc = Date.UTC(year, month - 1, day, hour, minute);
  let candidate = new Date(targetUtc);

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const parts = getStoreTimeParts(candidate);
    const representedUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
    const difference = targetUtc - representedUtc;
    if (difference === 0) {
      return parts.date === `${yearText}-${monthText}-${dayText}` ? candidate : null;
    }
    candidate = new Date(candidate.getTime() + difference);
  }
  return null;
}

function getHoursForDate(date) {
  const day = getStoreTimeParts(date).weekday;
  return STOREFRONT_CONFIG.openingHours.find((entry) => entry.dayOfWeek === day) || null;
}

function parseClock(value) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(value || ""));
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

function isOpenAt(date) {
  const parts = getStoreTimeParts(date);
  if (STOREFRONT_CONFIG.closedDates.includes(parts.date)) return false;
  const schedule = getHoursForDate(date);
  if (!schedule) return false;
  const opening = parseClock(schedule.open);
  const closing = parseClock(schedule.close);
  return opening !== null && closing !== null && parts.minutes >= opening && parts.minutes < closing;
}

function formatHours(schedule) {
  if (!schedule) return "Đóng cửa";
  return `${schedule.open}–${schedule.close}`;
}

function renderStoreInfo() {
  renderStoreBrand(STOREFRONT_CONFIG);
  const address = $("#storeAddress");
  const hours = $("#storeHours");
  const addressText = STOREFRONT_CONFIG.address.trim() || String(STOREFRONT_CONFIG.map.addressQuery || "").trim() || "Địa chỉ đang cập nhật.";
  if (address) address.textContent = addressText;
  if ($("#footerAddress")) $("#footerAddress").textContent = addressText;

  if (hours) {
    hours.innerHTML = STOREFRONT_CONFIG.openingHours.length
      ? STOREFRONT_CONFIG.openingHours
        .slice()
        .sort((left, right) => left.dayOfWeek - right.dayOfWeek)
        .map((entry) => `<p>${escapeHtml(["Chủ nhật", "Thứ hai", "Thứ ba", "Thứ tư", "Thứ năm", "Thứ sáu", "Thứ bảy"][entry.dayOfWeek])}: ${escapeHtml(formatHours(entry))}</p>`)
        .join("")
      : "<p>Giờ hoạt động đang cập nhật.</p>";
  }

  if ($("#footerYear")) $("#footerYear").textContent = String(new Date().getFullYear());

  const phone = STOREFRONT_CONFIG.phone.trim();
  const phoneHref = validPhone(phone) ? `tel:${phone.replace(/[^\d+]/g, "")}` : "";
  $$('[data-contact="phone"]').forEach((link) => configureLink(link, phoneHref, ["tel:"]));
  $("#mobileCallBtn")?.setAttribute("href", phoneHref || "#");
  if ($("#mobileCallBtn")) setDisabledLink($("#mobileCallBtn"), !phoneHref);

  const { directionsUrl } = getStoreMapLinks(STOREFRONT_CONFIG);
  $$('[data-contact="directions"]').forEach((link) => configureLink(link, directionsUrl));
  $$('[data-contact="zalo"]').forEach((link) => {
    link.href = "#zalo-qr";
    link.removeAttribute("target");
    link.removeAttribute("rel");
    setDisabledLink(link, false);
  });
  const zaloQrImage = $("#zaloQrImage");
  const zaloQrDownload = $("#zaloQrDownload");
  if (zaloQrImage && zaloQrDownload && STOREFRONT_CONFIG.zaloQrImage) {
    zaloQrImage.src = STOREFRONT_CONFIG.zaloQrImage;
    zaloQrDownload.href = STOREFRONT_CONFIG.zaloQrImage;
  }
  $$('[data-contact="messenger"]').forEach((link) => configureLink(link, STOREFRONT_CONFIG.messengerUrl));
  $$('[data-social="facebook"]').forEach((link) => configureLink(link, STOREFRONT_CONFIG.facebookUrl));
  $$('[data-social="instagram"]').forEach((link) => configureLink(link, STOREFRONT_CONFIG.instagramUrl));

  const email = STOREFRONT_CONFIG.email.trim();
  const emailHref = email ? `mailto:${encodeURIComponent(email)}` : "";
  const emailLink = $("#footerEmail");
  if (emailLink) {
    emailLink.textContent = email || "Email đang cập nhật";
    configureLink(emailLink, emailHref, ["mailto:"]);
  }
  $$('[data-contact="email"]').forEach((link) => configureLink(link, emailHref, ["mailto:"]));
  if ($("#contactPhoneValue")) $("#contactPhoneValue").textContent = phone || "Điện thoại đang cập nhật";
  if ($("#contactEmailValue")) $("#contactEmailValue").textContent = email || "Email đang cập nhật";
  if ($("#contactSubmitBtn")) {
    $("#contactSubmitBtn").disabled = !email;
    $("#contactSubmitBtn").textContent = email ? "Mở ứng dụng email" : "Email đang cập nhật";
  }
  if ($("#footerPhone")) $("#footerPhone").textContent = phone || "Hotline đang cập nhật";

  renderStoreMap();
  renderOpenStatus();
  renderConfigurationNotices();
}

function renderOpenStatus() {
  const now = new Date();
  const todaySchedule = getHoursForDate(now);
  const openStatus = $("#openStatus");
  const todayHours = $("#todayHours");
  const statusText = STOREFRONT_CONFIG.openingHours.length
    ? (isOpenAt(now) ? "Đang mở cửa" : "Hiện đang đóng cửa")
    : "Giờ mở cửa đang cập nhật";
  if (openStatus) openStatus.textContent = statusText;
  if (todayHours) {
    todayHours.textContent = `Giờ hôm nay: ${STOREFRONT_CONFIG.openingHours.length ? formatHours(todaySchedule) : "đang cập nhật"}`;
  }
  if ($("#footerHours")) {
    $("#footerHours").textContent = STOREFRONT_CONFIG.openingHours.length
      ? "Giờ hoạt động theo lịch của tiệm"
      : "Giờ hoạt động đang cập nhật";
  }
}

function configureLink(link, value, protocols = ["https:", "http:"]) {
  if (!link) return;
  const safeUrl = safeExternalUrl(value, protocols);
  link.href = safeUrl || "#";
  setDisabledLink(link, !safeUrl);
  if (safeUrl && ["https:", "http:"].includes(new URL(safeUrl).protocol)) {
    link.target = "_blank";
    link.rel = "noopener noreferrer";
  } else {
    link.removeAttribute("target");
    link.removeAttribute("rel");
  }
}

function safeExternalUrl(value, protocols = ["https:", "http:"]) {
  if (!value) return "";
  try {
    const url = new URL(value);
    return protocols.includes(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}

function renderStoreMap() {
  const iframe = $("#storeMapFrame");
  const placeholder = $("#mapPlaceholder");
  if (!iframe || !placeholder) return;
  const { embedUrl } = getStoreMapLinks(STOREFRONT_CONFIG);
  iframe.classList.toggle("hidden", !embedUrl);
  placeholder.classList.toggle("hidden", Boolean(embedUrl));
  if (embedUrl) iframe.src = embedUrl;
  else iframe.removeAttribute("src");
}

function setDisabledLink(link, disabled) {
  link.setAttribute("aria-disabled", String(disabled));
  link.classList.toggle("is-disabled", disabled);
  if (disabled) link.setAttribute("tabindex", "-1");
  else link.removeAttribute("tabindex");
}

function renderConfigurationNotices() {
  const hoursConfigured = STOREFRONT_CONFIG.openingHours.length > 0;
  const bookingNotice = $("#bookingConfigNotice");
  if (!hoursConfigured) {
    setMessage(bookingNotice, "Tiệm chưa cấu hình giờ hoạt động; hiện chưa thể nhận yêu cầu đặt bàn trực tuyến.", true);
  } else {
    setMessage(bookingNotice, "", false);
  }
  const bookingButton = $('#reservationForm button[type="submit"]');
  if (bookingButton) bookingButton.disabled = !STOREFRONT_CONFIG.booking.enabled || !hoursConfigured;
  updateCheckoutConfiguration();
}

function normalizeText(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("vi")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function matchesSearch(item, queryText) {
  const terms = normalizeText(queryText).split(/\s+/).filter(Boolean).map(normalizeMenuName);
  if (!terms.length) return true;
  const searchable = normalizeMenuName([
    item.ten,
    item.ten_phu,
    item.mo_ta,
    item.mo_ta_chi_tiet,
    ...(item.nguyen_lieu || []),
    ...(item.nhan || [])
  ].join(" "));
  return terms.every((term) => searchable.includes(term));
}

function initializeFilters() {
  const categoryFilters = $("#categoryFilters");
  categoryFilters.innerHTML = [
    `<button type="button" class="filter-pill is-active" data-category="" aria-pressed="true">Tất cả</button>`,
    ...Object.entries(MENU_CATEGORIES).map(([key, label]) =>
      `<button type="button" class="filter-pill" data-category="${escapeHtml(key)}" aria-pressed="false">${escapeHtml(label)}</button>`)
  ].join("");

  $("#allergenFilters").innerHTML = MENU_ALLERGENS.map((allergen) => `
    <label class="filter-check">
      <input type="checkbox" value="${escapeHtml(allergen)}" />
      <span>${escapeHtml(allergen)}</span>
    </label>
  `).join("");

  categoryFilters.addEventListener("click", (event) => {
    const button = event.target.closest("[data-category]");
    if (!button) return;
    selectedCategory = button.dataset.category;
    $$("#categoryFilters [data-category]").forEach((filter) => {
      const active = filter.dataset.category === selectedCategory;
      filter.classList.toggle("is-active", active);
      filter.setAttribute("aria-pressed", String(active));
    });
    renderMenu();
  });

  $("#allergenFilters").addEventListener("change", (event) => {
    const checkbox = event.target.closest('input[type="checkbox"]');
    if (!checkbox) return;
    if (checkbox.checked) selectedAllergens.add(checkbox.value);
    else selectedAllergens.delete(checkbox.value);
    renderMenu();
  });

  ["searchInput", "sourceFilter", "labelFilter", "sortFilter", "stockOnlyFilter"].forEach((id) => {
    $(`#${id}`).addEventListener("input", renderMenu);
    $(`#${id}`).addEventListener("change", renderMenu);
  });
}

function getVisibleMenuItems() {
  const search = $("#searchInput").value;
  const source = $("#sourceFilter").value;
  const label = $("#labelFilter").value;
  const stockOnly = $("#stockOnlyFilter").checked;

  const filtered = menuItems.filter((item) => {
    if (selectedCategory && item.danh_muc !== selectedCategory) return false;
    if (source && item.nguon !== source) return false;
    if (label && !item.nhan.includes(label)) return false;
    if (selectedAllergens.size && item.di_ung.some((allergen) => selectedAllergens.has(allergen))) return false;
    if (stockOnly && !item.con_hang) return false;
    if (!matchesSearch(item, search)) return false;
    return true;
  });

  const sort = $("#sortFilter").value;
  if (sort === "name") filtered.sort((left, right) => left.ten.localeCompare(right.ten, "vi"));
  if (sort === "price-asc") filtered.sort((left, right) => (effectivePrice(left) ?? Infinity) - (effectivePrice(right) ?? Infinity));
  if (sort === "price-desc") filtered.sort((left, right) => (effectivePrice(right) ?? -Infinity) - (effectivePrice(left) ?? -Infinity));
  return filtered;
}

function renderMenu() {
  const grid = $("#menuGrid");
  if (!grid) return;
  const visibleItems = getVisibleMenuItems();
  const count = $("#menuResultCount");
  if (count) {
    count.textContent = menuItems.length
      ? `${visibleItems.length} món phù hợp`
      : "Thực đơn đang được cập nhật";
  }
  if (!visibleItems.length) {
    grid.innerHTML = menuItems.length
      ? `<div class="menu-empty"><h3 class="font-editorial">Không tìm thấy món phù hợp</h3><p>Thử đổi từ khóa hoặc bỏ bớt một vài bộ lọc.</p></div>`
      : `<div class="menu-empty"><h3 class="font-editorial">Thực đơn đang được cập nhật</h3><p>Tiệm sẽ sớm đăng các món đang phục vụ.</p></div>`;
    return;
  }

  grid.innerHTML = visibleItems.map(renderMenuItem).join("");
}

function renderMenuItem(item) {
  const image = resolveImageSrc(item.anh, item.danh_muc);
  const imageFallback = imageFallbackFor(item.danh_muc);
  const price = effectivePrice(item);
  const canOrder = hasLiveMenu && item.hien_thi && item.con_hang && Number.isFinite(price);
  const badges = [
    item.nguon,
    ...item.nhan
  ].map((label) => `<span class="menu-badge">${escapeHtml(label)}</span>`).join("");
  const allergens = item.di_ung.length
    ? `<span class="menu-meta">Dị ứng: ${escapeHtml(item.di_ung.join(", "))}${item.di_ung_da_xac_nhan ? "" : " · chưa xác nhận"}</span>`
    : "";
  const stockLabel = item.con_hang ? "Còn hàng" : "Tạm hết";

  return `
    <article class="menu-card menu-grid-card">
      <button type="button" class="menu-image-button menu-grid-image" data-open-item="${escapeHtml(item.id)}" aria-label="Xem chi tiết ${escapeHtml(item.ten)}">
        <img class="menu-food-image" src="${escapeHtml(image)}" data-fallback-src="${escapeHtml(imageFallback)}" alt="${item.anh ? escapeHtml(item.ten) : ""}" loading="lazy" />
      </button>
      <div class="menu-grid-copy">
        <div class="menu-badges">${badges}<span class="menu-badge category-badge">${escapeHtml(MENU_CATEGORIES[item.danh_muc] || item.danh_muc)}</span></div>
        <div class="menu-grid-heading">
          <h3><button type="button" data-open-item="${escapeHtml(item.id)}">${escapeHtml(item.ten)}</button></h3>
          <span class="menu-grid-price">${formatPrice(price)}</span>
        </div>
        ${item.ten_phu ? `<p class="menu-subtitle">${escapeHtml(item.ten_phu)}</p>` : ""}
        <p class="menu-description">${escapeHtml(item.mo_ta)}</p>
        <div class="menu-grid-meta">
          <div class="menu-meta-group">
            <span class="menu-meta">${escapeHtml(stockLabel)}</span>
            ${allergens}
          </div>
        </div>
        <div class="menu-grid-actions">
          <button type="button" class="menu-detail-button" data-open-item="${escapeHtml(item.id)}">Chi tiết <span aria-hidden="true">→</span></button>
          <button type="button" class="btn-primary menu-add-button" data-add-item="${escapeHtml(item.id)}" ${canOrder ? "" : "disabled"}>
            ${canOrder ? "Thêm món" : !Number.isFinite(price) ? "Sắp mở bán" : "Tạm hết"}
          </button>
        </div>
      </div>
    </article>
  `;
}

function renderAllMenu() {
  renderMenu();
  renderCart();
}

function setMenuItems(items) {
  menuItems = items;
  hasLiveMenu = items.length > 0;
  renderMenu();
}

function listenToMenu() {
  const publishedMenuQuery = query(menuRef, where("hien_thi", "==", true));
  onSnapshot(publishedMenuQuery, (snapshot) => {
    const liveItems = snapshot.docs
      .map((document) => createMenuItem({ ...document.data(), id: document.id }))
      .filter((item) => !item.da_xoa)
      .sort((left, right) => left.thu_tu - right.thu_tu || left.ten.localeCompare(right.ten, "vi"));

    if (liveItems.length) {
      setMenuItems(liveItems);
      setLiveStatus(`Thực đơn trực tiếp · ${liveItems.length} món`, true);
    } else {
      setMenuItems([]);
      setLiveStatus("Chưa có món công khai", false);
    }
  }, (error) => {
    console.error("Không thể tải thực đơn từ Firestore:", error);
    setMenuItems([]);
    setLiveStatus("Không thể tải thực đơn", false);
  });
}

function findMenuItem(id) {
  return menuItems.find((item) => item.id === id);
}

function getOptionForm(item) {
  const options = item.tuy_chon.filter(Boolean);
  if (!options.length) return "";
  const temperatures = options.filter((option) => ["Nóng", "Lạnh"].includes(option));
  const genericInputs = options.filter((option) => ["Size", "Mức đường"].includes(option));
  const otherOptions = options.filter((option) => !temperatures.includes(option) && !genericInputs.includes(option));
  let html = "";

  if (temperatures.length > 1) {
    html += `<fieldset class="item-option-group"><legend>Nhiệt độ *</legend>${temperatures.map((option) => `
      <label><input type="radio" name="temperature" value="${escapeHtml(option)}" required /> ${escapeHtml(option)}</label>
    `).join("")}</fieldset>`;
  } else if (temperatures.length === 1) {
    html += `<p class="included-option">Phục vụ: ${escapeHtml(temperatures[0])}</p>`;
  }

  if (otherOptions.length > 1) {
    html += `<fieldset class="item-option-group"><legend>Tùy chọn</legend>${otherOptions.map((option) => `
      <label><input type="radio" name="itemOption" value="${escapeHtml(option)}" /> ${escapeHtml(option)}</label>
    `).join("")}</fieldset>`;
  } else if (otherOptions.length === 1) {
    html += `<label class="single-option"><input type="checkbox" name="itemOption" value="${escapeHtml(otherOptions[0])}" /> ${escapeHtml(otherOptions[0])}</label>`;
  }

  html += genericInputs.map((option) => {
    const key = option === "Size" ? "size" : "sugar";
    const label = option === "Size" ? "Kích cỡ mong muốn" : "Mức đường mong muốn";
    return `<label class="item-option-input">${label}<input type="text" name="${key}" maxlength="40" placeholder="Ghi tùy chọn" /></label>`;
  }).join("");
  return `<div class="item-options">${html}</div>`;
}

function openItemDialog(item) {
  if (!item) return;
  activeDetailItem = item;
  const price = effectivePrice(item);
  const imageFallback = imageFallbackFor(item.danh_muc);
  const canOrder = item.hien_thi && item.con_hang && Number.isFinite(price);
  const dialog = $("#itemDialog");
  $("#itemDialogContent").innerHTML = `
    <div class="item-detail-layout">
      <img class="item-detail-image" src="${escapeHtml(resolveImageSrc(item.anh, item.danh_muc))}" data-fallback-src="${escapeHtml(imageFallback)}" alt="${item.anh ? escapeHtml(item.ten) : ""}" />
      <div class="item-detail-copy">
        <div class="menu-badges"><span class="menu-badge">${escapeHtml(item.nguon)}</span><span class="menu-badge category-badge">${escapeHtml(MENU_CATEGORIES[item.danh_muc] || item.danh_muc)}</span>${item.nhan.map((label) => `<span class="menu-badge">${escapeHtml(label)}</span>`).join("")}</div>
        <h2 class="font-editorial">${escapeHtml(item.ten)}</h2>
        ${item.ten_phu ? `<p class="menu-subtitle">${escapeHtml(item.ten_phu)}</p>` : ""}
        <p class="item-detail-price">${formatPrice(price)}</p>
        <p>${escapeHtml(item.mo_ta)}</p>
        ${item.mo_ta_chi_tiet ? `<p>${escapeHtml(item.mo_ta_chi_tiet)}</p>` : ""}
        ${item.nguyen_lieu.length ? `<p><strong>Thành phần:</strong> ${escapeHtml(item.nguyen_lieu.join(", "))}</p>` : ""}
        <p><strong>Dị ứng:</strong> ${item.di_ung.length ? escapeHtml(item.di_ung.join(", ")) : "Chưa có thông tin"}${item.di_ung_da_xac_nhan ? "" : " · đang chờ xác nhận từ tiệm"}</p>
        ${item.bao_quan ? `<p><strong>Bảo quản:</strong> ${escapeHtml(item.bao_quan)}</p>` : ""}
        <form id="itemOptionForm">
          ${getOptionForm(item)}
          <label class="item-option-input">Ghi chú cho món
            <input id="itemNote" type="text" maxlength="200" placeholder="Ví dụ: ít đá, ghi lời nhắn…" />
          </label>
          <button id="addDetailItemBtn" type="submit" class="btn-primary w-full px-5 py-3 font-semibold" ${canOrder ? "" : "disabled"}>
            ${canOrder ? `Thêm vào giỏ · ${formatPrice(price)}` : "Món chưa sẵn sàng để đặt"}
          </button>
        </form>
      </div>
    </div>
  `;
  if (!dialog.open) dialog.showModal();
  $("#itemOptionForm").addEventListener("submit", (event) => {
    event.preventDefault();
    addItemFromDetail();
  });
}

function addItemFromDetail() {
  const item = activeDetailItem;
  const price = item && effectivePrice(item);
  if (!hasLiveMenu || !item || !item.hien_thi || !item.con_hang || !Number.isFinite(price)) return;

  const form = $("#itemOptionForm");
  if (!form.reportValidity()) return;
  const options = [];
  const temperature = form.querySelector('input[name="temperature"]:checked')?.value;
  if (temperature) options.push(temperature);
  else if (item.tuy_chon.includes("Nóng") || item.tuy_chon.includes("Lạnh")) {
    const temperatureOptions = item.tuy_chon.filter((option) => ["Nóng", "Lạnh"].includes(option));
    if (temperatureOptions.length === 1) options.push(temperatureOptions[0]);
  }
  form.querySelectorAll('input[name="itemOption"]:checked').forEach((input) => options.push(input.value));
  const size = form.querySelector('input[name="size"]')?.value.trim();
  const sugar = form.querySelector('input[name="sugar"]')?.value.trim();
  if (size) options.push(`Size: ${size}`);
  if (sugar) options.push(`Mức đường: ${sugar}`);

  const entry = makeCartItem(item, options, $("#itemNote").value);
  cart = addCartItem(cart, entry);
  persistCart();
  renderCart();
  $("#itemDialog").close();
  openCart();
  showToast(`Đã thêm ${item.ten} vào giỏ.`);
}

function changeCartQuantity(key, delta) {
  const item = cart.find((entry) => entry.key === key);
  if (!item) return;
  const nextQuantity = item.so_luong + delta;
  if (nextQuantity <= 0) {
    if (!window.confirm(`Xóa “${item.ten}” khỏi giỏ hàng?`)) return;
    cart = cart.filter((entry) => entry.key !== key);
  } else {
    cart = cart.map((entry) => entry.key === key ? { ...entry, so_luong: nextQuantity } : entry);
  }
  persistCart();
  renderCart();
}

function renderCart() {
  const list = $("#cartItems");
  if (!list) return;
  const count = cart.reduce((sum, item) => sum + item.so_luong, 0);
  $("#cartCount").textContent = String(count);
  $("#mobileCartCount").textContent = String(count);
  $("#cartSubtotal").textContent = formatPrice(cartSubtotal(cart));
  $("#deliveryFee").textContent = formatPrice(0);
  $("#cartTotal").textContent = formatPrice(cartSubtotal(cart));
  $("#placeOrderBtn").disabled = cart.length === 0;

  if (!cart.length) {
    list.innerHTML = `<div class="cart-empty"><p class="font-editorial">Giỏ hàng đang trống.</p><p>Chọn món trong thực đơn để bắt đầu đơn hàng.</p></div>`;
    updateCheckoutConfiguration();
    return;
  }
  list.innerHTML = cart.map((item) => `
    <article class="cart-line">
      <img src="${escapeHtml(resolveImageSrc(item.anh, item.danh_muc))}" data-fallback-src="${escapeHtml(imageFallbackFor(item.danh_muc))}" alt="" loading="lazy" />
      <div class="cart-line-copy">
        <h3>${escapeHtml(item.ten)}</h3>
        ${item.tuy_chon.length ? `<p>${escapeHtml(item.tuy_chon.join(" · "))}</p>` : ""}
        ${item.ghi_chu ? `<p>Ghi chú: ${escapeHtml(item.ghi_chu)}</p>` : ""}
        <strong>${formatPrice(item.gia_don_vi)} / món</strong>
      </div>
      <div class="cart-line-actions">
        <div class="quantity-control" aria-label="Số lượng ${escapeHtml(item.ten)}">
          <button type="button" data-cart-action="decrease" data-cart-key="${escapeHtml(item.key)}" aria-label="Giảm số lượng">−</button>
          <span>${item.so_luong}</span>
          <button type="button" data-cart-action="increase" data-cart-key="${escapeHtml(item.key)}" aria-label="Tăng số lượng">+</button>
        </div>
        <button type="button" class="cart-remove" data-cart-action="remove" data-cart-key="${escapeHtml(item.key)}">Xóa</button>
      </div>
    </article>
  `).join("");
  updateCheckoutConfiguration();
}

function openDialog(dialog) {
  if (dialog && !dialog.open) dialog.showModal();
}

function selectedFulfillment() {
  return $('input[name="fulfillment"]:checked')?.value || "pickup";
}

function updateFulfillmentFields() {
  const delivery = selectedFulfillment() === "delivery";
  $("#pickupTimeWrap").classList.toggle("hidden", false);
  $("#deliveryAddressFields").classList.toggle("hidden", !delivery);
  $("#deliveryStreet").required = delivery;
  $("#deliveryWard").required = delivery;
  $("#deliveryDistrict").required = delivery;
  $("#deliveryCity").required = delivery;
  $("#pickupTime").required = true;
  $("#pickupTimeWrap label")?.replaceChildren(document.createTextNode(delivery ? "Thời gian giao mong muốn *" : "Thời gian lấy tại tiệm *"), $("#pickupTime"));
  updateCheckoutConfiguration();
}

function updateCheckoutConfiguration() {
  const notice = $("#checkoutConfigNotice");
  const fulfillment = selectedFulfillment();
  let message = "";
  if (!STOREFRONT_CONFIG.openingHours.length) {
    message = "Tiệm chưa cấu hình giờ hoạt động; hiện chưa thể xác nhận thời gian nhận đơn.";
  } else if (fulfillment === "delivery" && !STOREFRONT_CONFIG.delivery.enabled) {
    message = "Tiệm hiện chưa bật giao hàng.";
  } else if (fulfillment === "delivery" && !STOREFRONT_CONFIG.delivery.serviceAreaLabels.length) {
    message = "Khu vực phục vụ chưa được cấu hình. Giao hàng miễn phí bằng shipper của tiệm sẽ khả dụng sau khi tiệm cập nhật khu vực.";
  }
  setMessage(notice, message, Boolean(message));
}

function findServiceArea(address) {
  const normalizedAddress = normalizeMenuName(address);
  if (!normalizedAddress) return "";
  return STOREFRONT_CONFIG.delivery.serviceAreaLabels.find((area) => {
    const normalizedArea = normalizeMenuName(area);
    return normalizedArea && normalizedAddress.includes(normalizedArea);
  }) || "";
}

function validPhone(value) {
  const compact = String(value || "").replace(/[\s().-]/g, "");
  return /^\+?\d{7,15}$/.test(compact);
}

function validateFulfillmentTime(value) {
  if (!value) return "Vui lòng chọn ngày và giờ nhận hàng.";
  const date = parseStoreDateTime(value);
  if (!date) return "Vui lòng chọn ngày và giờ hợp lệ theo múi giờ của cửa hàng.";
  if (date <= new Date()) return "Thời gian nhận hàng phải ở tương lai.";
  if (!STOREFRONT_CONFIG.openingHours.length) return "Giờ hoạt động của tiệm chưa được cấu hình.";
  if (!isOpenAt(date)) return "Thời gian đã chọn nằm ngoài giờ hoạt động của tiệm.";
  if (STOREFRONT_CONFIG.booking.maxDaysAhead) {
    const maxDate = Date.now() + STOREFRONT_CONFIG.booking.maxDaysAhead * 24 * 60 * 60 * 1000;
    if (date.getTime() > maxDate) return `Chỉ nhận đặt trước tối đa ${STOREFRONT_CONFIG.booking.maxDaysAhead} ngày.`;
  }
  return "";
}

function validateOrderForm() {
  if (!cart.length) return "Giỏ hàng đang trống.";
  if (!hasLiveMenu) return "Thực đơn hiện chưa có món công khai để đặt.";
  if (!validPhone($("#customerPhone").value)) return "Vui lòng nhập số điện thoại hợp lệ.";

  const timeError = validateFulfillmentTime($("#pickupTime").value);
  if (timeError) return timeError;
  const fulfillment = selectedFulfillment();
  if (fulfillment === "delivery") {
    if (!STOREFRONT_CONFIG.delivery.enabled) return "Tiệm hiện chưa bật giao hàng.";
    const address = [
      $("#deliveryStreet").value,
      $("#deliveryWard").value,
      $("#deliveryDistrict").value,
      $("#deliveryCity").value
    ].map((part) => part.trim()).filter(Boolean).join(", ");
    if (!address) return "Vui lòng nhập đầy đủ địa chỉ giao hàng.";
    if (address.length > 500) return "Địa chỉ giao hàng không được vượt quá 500 ký tự.";
    if (!findServiceArea(address)) return "Địa chỉ chưa nằm trong khu vực giao hàng miễn phí đã cấu hình.";
    const unavailable = cart.find((item) => !item.giao_duoc);
    if (unavailable) return `${unavailable.ten} hiện không hỗ trợ giao hàng.`;
  }
  const minimum = STOREFRONT_CONFIG.delivery.minimumOrderUsd;
  if (fulfillment === "delivery" && Number.isFinite(minimum) && cartSubtotal(cart) < minimum) {
    return `Đơn giao hàng cần tối thiểu ${formatPrice(minimum)}.`;
  }
  return "";
}

class PriceChangedError extends Error {
  constructor(changedItems) {
    super("Giá món đã thay đổi.");
    this.changedItems = changedItems;
  }
}

async function submitOrder(event) {
  event.preventDefault();
  setMessage($("#checkoutMessage"), "", false);
  const error = validateOrderForm();
  if (error) {
    setMessage($("#checkoutMessage"), error, true);
    return;
  }

  const button = $("#placeOrderBtn");
  button.disabled = true;
  button.textContent = "Đang gửi đơn…";
  const fulfillment = selectedFulfillment();
  const address = fulfillment === "delivery" ? {
    street: $("#deliveryStreet").value.trim(),
    ward: $("#deliveryWard").value.trim(),
    district: $("#deliveryDistrict").value.trim(),
    city: $("#deliveryCity").value.trim()
  } : null;
  const fulfillmentTime = parseStoreDateTime($("#pickupTime").value);
  const customer = {
    name: $("#customerName").value.trim(),
    phone: $("#customerPhone").value.trim(),
    email: $("#customerEmail").value.trim()
  };

  try {
    const orderRef = doc(ordersRef);
    await runTransaction(db, async (transaction) => {
      const productRefs = cart.map((line) => doc(db, "menu_items", line.id));
      const productSnapshots = await Promise.all(productRefs.map((reference) => transaction.get(reference)));
      const latestItems = productSnapshots.map((snapshot, index) => {
        if (!snapshot.exists()) throw new Error(`Món “${cart[index].ten}” không còn trong thực đơn.`);
        return createMenuItem({ ...snapshot.data(), id: snapshot.id });
      });

      const repricedCart = cart.map((line, index) => {
        const latest = latestItems[index];
        const price = effectivePrice(latest);
        if (!latest.hien_thi || latest.da_xoa || !latest.con_hang || !Number.isFinite(price)) {
          throw new Error(`Món “${latest.ten}” hiện không còn nhận đặt hàng.`);
        }
        if (fulfillment === "delivery" && !latest.giao_duoc) {
          throw new Error(`Món “${latest.ten}” hiện không hỗ trợ giao hàng.`);
        }
        return { ...line, ten: latest.ten, gia_don_vi: price, anh: latest.anh, giao_duoc: latest.giao_duoc };
      });

      if (repricedCart.some((line, index) => line.gia_don_vi !== cart[index].gia_don_vi || line.ten !== cart[index].ten)) {
        throw new PriceChangedError(repricedCart);
      }

      const orderItems = repricedCart.map((line) => ({
        name: line.ten,
        quantity: line.so_luong,
        unitPrice: line.gia_don_vi,
        item_id: line.id,
        ten: line.ten,
        tuy_chon: [...line.tuy_chon],
        gia_don_vi: line.gia_don_vi,
        so_luong: line.so_luong,
        ghi_chu: line.ghi_chu
      }));
      const subtotal = orderItems.reduce((sum, item) => sum + item.gia_don_vi * item.so_luong, 0);
      const deliveryAddress = address
        ? [address.street, address.ward, address.district, address.city].filter(Boolean).join(", ")
        : "";
      const orderNote = $("#orderNote").value.trim();
      const deliveryNote = $("#deliveryNote").value.trim();
      transaction.set(orderRef, {
        customer: {
          ...customer,
          emailOrAddress: deliveryAddress || customer.email,
          address: deliveryAddress,
          note: [orderNote, deliveryNote].filter(Boolean).join("\n")
        },
        hinh_thuc_nhan: fulfillment,
        thoi_gian_nhan: fulfillmentTime,
        dia_chi_giao: address,
        don_vi_giao: fulfillment === "delivery" ? `shipper của ${storeName}` : null,
        items: orderItems,
        tam_tinh: subtotal,
        phi_giao_hang: 0,
        tong_tien: subtotal,
        totalAmount: subtotal,
        currency: "USD",
        ghi_chu: orderNote,
        status: "pending",
        payment_status: "Chưa thanh toán",
        createdAt: serverTimestamp()
      });
    });

    cart = [];
    persistCart();
    renderCart();
    $("#checkoutForm").reset();
    updateFulfillmentFields();
    $("#cartDialog").close();
    showToast("Đơn hàng đã được gửi. Tiệm sẽ liên hệ để xác nhận.");
  } catch (error) {
    if (error instanceof PriceChangedError) {
      cart = error.changedItems;
      persistCart();
      renderCart();
      setMessage($("#checkoutMessage"), "Giá hoặc tên món vừa thay đổi. Giỏ hàng đã được cập nhật; vui lòng kiểm tra lại rồi gửi đơn lần nữa.", true);
    } else {
      console.error("Không thể gửi đơn hàng:", error);
      setMessage($("#checkoutMessage"), "Không thể gửi đơn hàng lúc này. Vui lòng thử lại hoặc liên hệ trực tiếp với tiệm.", true);
    }
  } finally {
    button.textContent = "Gửi đơn hàng";
    button.disabled = cart.length === 0;
  }
}

function reservationDuplicate(name, phone, datetime) {
  try {
    const saved = JSON.parse(window.sessionStorage.getItem("paris-cafe-last-reservation") || "null");
    return Boolean(saved && saved.name === name && saved.phone === phone && saved.datetime === datetime);
  } catch (error) {
    console.warn("Không thể đọc kiểm tra trùng đặt bàn:", error);
    return false;
  }
}

async function submitReservation(event) {
  event.preventDefault();
  const message = $("#bookingMessage");
  setMessage(message, "", false);
  const name = $("#resName").value.trim();
  const phone = $("#resPhone").value.trim();
  const email = $("#resEmail").value.trim();
  const datetimeValue = $("#resTime").value;
  const requestedAt = parseStoreDateTime(datetimeValue);
  const guests = Number($("#resGuests").value);
  const note = $("#resNote").value.trim();

  if (!STOREFRONT_CONFIG.booking.enabled) {
    setMessage(message, "Tiệm hiện chưa nhận đặt bàn trực tuyến.", true);
    return;
  }
  if (!STOREFRONT_CONFIG.openingHours.length) {
    setMessage(message, "Tiệm chưa cấu hình giờ hoạt động; hiện chưa thể nhận yêu cầu đặt bàn trực tuyến.", true);
    return;
  }
  if (!validPhone(phone)) {
    setMessage(message, "Vui lòng nhập số điện thoại hợp lệ.", true);
    return;
  }
  if (!requestedAt || Number.isNaN(requestedAt.getTime()) || requestedAt <= new Date()) {
    setMessage(message, "Vui lòng chọn ngày và giờ trong tương lai.", true);
    return;
  }
  if (!isOpenAt(requestedAt)) {
    setMessage(message, "Thời gian đã chọn nằm ngoài giờ hoạt động của tiệm.", true);
    return;
  }
  if (!Number.isInteger(guests) || guests < 1 || guests > STOREFRONT_CONFIG.booking.maxGuests) {
    setMessage(message, `Số người phải từ 1 đến ${STOREFRONT_CONFIG.booking.maxGuests}.`, true);
    return;
  }
  if (STOREFRONT_CONFIG.booking.maxDaysAhead) {
    const maxDate = Date.now() + STOREFRONT_CONFIG.booking.maxDaysAhead * 24 * 60 * 60 * 1000;
    if (requestedAt.getTime() > maxDate) {
      setMessage(message, `Chỉ nhận đặt trước tối đa ${STOREFRONT_CONFIG.booking.maxDaysAhead} ngày.`, true);
      return;
    }
  }
  if (STOREFRONT_CONFIG.closedDates.includes(getStoreTimeParts(requestedAt).date)) {
    setMessage(message, "Tiệm nghỉ vào ngày đã chọn.", true);
    return;
  }
  if (reservationDuplicate(name, phone, datetimeValue)) {
    setMessage(message, "Yêu cầu đặt bàn này vừa được gửi. Vui lòng chờ tiệm xác nhận.", true);
    return;
  }

  const button = $('#reservationForm button[type="submit"]');
  button.disabled = true;
  try {
    await addDoc(reservationsRef, {
      customer: { name, phone, email },
      ngay_gio: requestedAt,
      so_nguoi: guests,
      ghi_chu: note,
      status: "Chờ xác nhận",
      createdAt: serverTimestamp()
    });
    try {
      window.sessionStorage.setItem("paris-cafe-last-reservation", JSON.stringify({ name, phone, datetime: datetimeValue }));
    } catch (storageError) {
      console.warn("Không thể lưu kiểm tra trùng đặt bàn:", storageError);
    }
    $("#reservationForm").reset();
    $("#resGuests").value = "2";
    setMessage(message, "Đã nhận yêu cầu đặt bàn. Tiệm sẽ liên hệ để xác nhận.", false);
  } catch (error) {
    console.error("Không thể gửi yêu cầu đặt bàn:", error);
    setMessage(message, "Không thể gửi yêu cầu lúc này. Vui lòng thử lại hoặc liên hệ trực tiếp với tiệm.", true);
  } finally {
    button.disabled = false;
  }
}

function initializeCareerBoard() {
  const locations = [...new Set((STOREFRONT_CONFIG.careers.openings || [])
    .map((opening) => String(opening.location || "").trim())
    .filter(Boolean))].sort((left, right) => left.localeCompare(right, "vi"));
  $("#careerLocation").innerHTML = `<option value="">Tất cả địa điểm</option>${locations
    .map((location) => `<option value="${escapeHtml(location)}">${escapeHtml(location)}</option>`)
    .join("")}`;
  $("#careerSearchForm").addEventListener("submit", (event) => {
    event.preventDefault();
    renderCareers();
  });
  $("#careerKeyword").addEventListener("input", renderCareers);
  $("#careerLocation").addEventListener("change", renderCareers);
  $("#careerCategories").addEventListener("click", (event) => {
    const button = event.target.closest("[data-career-category]");
    if (!button) return;
    selectedCareerCategory = button.dataset.careerCategory;
    renderCareers();
  });
  renderCareers();
}

function renderCareers() {
  const openings = Array.isArray(STOREFRONT_CONFIG.careers.openings)
    ? STOREFRONT_CONFIG.careers.openings.filter((opening) => opening && String(opening.title || "").trim())
    : [];
  const categories = [...new Set(openings.map((opening) => String(opening.category || "").trim()).filter(Boolean))];
  if (!categories.includes(selectedCareerCategory)) selectedCareerCategory = "";
  $("#careerCategories").innerHTML = categories.map((category) => {
    const count = openings.filter((opening) => opening.category === category).length;
    const active = selectedCareerCategory === category;
    return `<button type="button" class="career-category ${active ? "is-active" : ""}" data-career-category="${escapeHtml(category)}" aria-pressed="${active}">
      <strong>${escapeHtml(category)}</strong><span>${count} vị trí</span>
    </button>`;
  }).join("");

  const keywords = [...new Set(openings.flatMap((opening) => opening.keywords || []).map((word) => String(word).trim()).filter(Boolean))];
  $("#careerKeywords").textContent = keywords.length
    ? `Đang tuyển: ${keywords.join(" · ")}`
    : "Cơ hội tuyển dụng sẽ xuất hiện tại đây khi tiệm cập nhật vị trí.";

  const search = normalizeText($("#careerKeyword").value);
  const location = $("#careerLocation").value;
  const visible = openings.filter((opening) => {
    const searchable = normalizeText([
      opening.title,
      opening.category,
      opening.location,
      opening.employmentType,
      opening.description,
      ...(opening.keywords || [])
    ].join(" "));
    return (!selectedCareerCategory || opening.category === selectedCareerCategory) &&
      (!location || opening.location === location) &&
      (!search || searchable.includes(search));
  });

  $("#careerResults").innerHTML = visible.length
    ? visible.map((opening) => {
      const email = STOREFRONT_CONFIG.email.trim();
      const subject = encodeURIComponent(`Ứng tuyển ${opening.title} — ${storeName}`);
      const body = encodeURIComponent(`Vị trí: ${opening.title}\nHọ tên:\nSố điện thoại:\n`);
      return `<article class="career-card">
        <div class="career-brand-mark" aria-hidden="true">p</div>
        <div class="career-card-copy">
          <p class="editorial-kicker">${escapeHtml(opening.category || storeName)}</p>
          <h3>${escapeHtml(opening.title)}</h3>
          <p>${escapeHtml(opening.description || "Liên hệ tiệm để biết thêm về vị trí này.")}</p>
          <div class="career-meta"><span>${escapeHtml(opening.location || "Địa điểm đang cập nhật")}</span><span>${escapeHtml(opening.employmentType || "Hình thức trao đổi khi ứng tuyển")}</span></div>
        </div>
        <a class="btn-outline career-apply ${email ? "" : "is-disabled"}" href="${email ? `mailto:${encodeURIComponent(email)}?subject=${subject}&body=${body}` : "#"}" ${email ? "" : 'aria-disabled="true" tabindex="-1"'}>Ứng tuyển qua email</a>
      </article>`;
    }).join("")
    : `<div class="career-empty"><h3 class="font-editorial">${openings.length ? "Chưa tìm thấy cơ hội phù hợp" : "Hiện chưa có vị trí tuyển dụng"}</h3><p>${openings.length ? "Thử đổi từ khóa, địa điểm hoặc danh mục." : "Tiệm sẽ đăng vị trí tại đây khi có nhu cầu tuyển dụng. Thông tin ứng tuyển sẽ được cấu hình cùng địa chỉ email của cửa hàng."}</p></div>`;
}

function submitContactMessage(event) {
  event.preventDefault();
  const email = STOREFRONT_CONFIG.email.trim();
  if (!email) {
    setMessage($("#contactFormNotice"), "Email liên hệ của tiệm chưa được cấu hình.", true);
    return;
  }
  const subject = $("#contactSubject").value.trim();
  const body = [
    `Họ tên: ${$("#contactName").value.trim()}`,
    `Email: ${$("#contactSenderEmail").value.trim()}`,
    "",
    $("#contactMessage").value.trim()
  ].join("\n");
  window.location.href = `mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  setMessage($("#contactFormNotice"), "Đã mở ứng dụng email để bạn gửi lời nhắn.", false);
}

function initializeEvents() {
  initializeFilters();
  initializeCareerBoard();
  $("#featuredCategories").addEventListener("click", (event) => {
    const button = event.target.closest("[data-category-jump]");
    if (!button) return;
    const categoryButton = [...$("#categoryFilters").querySelectorAll("[data-category]")]
      .find((filter) => filter.dataset.category === button.dataset.categoryJump);
    categoryButton?.click();
    $("#menu").scrollIntoView({ behavior: "smooth", block: "start" });
  });
  $("#menuGrid").addEventListener("click", (event) => {
    const addButton = event.target.closest("[data-add-item]");
    if (addButton) {
      const item = findMenuItem(addButton.dataset.addItem);
      if (!item || !item.con_hang || !item.hien_thi) return;
      openItemDialog(item);
      return;
    }
    const detailButton = event.target.closest("[data-open-item]");
    if (detailButton) openItemDialog(findMenuItem(detailButton.dataset.openItem));
  });

  $("#openCartBtn").addEventListener("click", () => openDialog($("#cartDialog")));
  $("#mobileCartBtn").addEventListener("click", () => openDialog($("#cartDialog")));
  $("#closeCartBtn").addEventListener("click", () => $("#cartDialog").close());
  $("#closeItemDialog").addEventListener("click", () => $("#itemDialog").close());
  $("#closeZaloQrBtn").addEventListener("click", () => $("#zaloQrDialog").close());
  $$('[data-contact="zalo"]').forEach((link) => link.addEventListener("click", (event) => {
    event.preventDefault();
    const dialog = $("#zaloQrDialog");
    if (!dialog.open) dialog.showModal();
  }));
  $("#zaloQrDialog").addEventListener("click", (event) => {
    if (event.target === $("#zaloQrDialog")) $("#zaloQrDialog").close();
  });
  $("#itemDialog").addEventListener("click", (event) => {
    if (event.target === $("#itemDialog")) $("#itemDialog").close();
  });
  $("#cartDialog").addEventListener("click", (event) => {
    if (event.target === $("#cartDialog")) $("#cartDialog").close();
  });
  $("#cartItems").addEventListener("click", (event) => {
    const button = event.target.closest("[data-cart-action]");
    if (!button) return;
    const { cartAction, cartKey } = button.dataset;
    if (cartAction === "increase") changeCartQuantity(cartKey, 1);
    if (cartAction === "decrease") changeCartQuantity(cartKey, -1);
    if (cartAction === "remove") {
      const item = cart.find((entry) => entry.key === cartKey);
      if (item && window.confirm(`Xóa “${item.ten}” khỏi giỏ hàng?`)) {
        cart = cart.filter((entry) => entry.key !== cartKey);
        persistCart();
        renderCart();
      }
    }
  });
  const toggleContacts = () => {
    const expanded = $("#contactDock").classList.toggle("is-expanded");
    $("#contactToggle").setAttribute("aria-expanded", String(expanded));
    $("#mobileContactToggle").setAttribute("aria-expanded", String(expanded));
  };
  $("#contactToggle").addEventListener("click", toggleContacts);
  $("#mobileContactToggle").addEventListener("click", toggleContacts);
  document.addEventListener("click", (event) => {
    if (!$("#contactDock").contains(event.target) && !$("#mobileContactToggle").contains(event.target)) {
      $("#contactDock").classList.remove("is-expanded");
      $("#contactToggle").setAttribute("aria-expanded", "false");
      $("#mobileContactToggle").setAttribute("aria-expanded", "false");
    }
  });
  $$("a[aria-disabled='true']").forEach((link) => {
    link.addEventListener("click", (event) => event.preventDefault());
  });
  const clearCheckoutError = () => setMessage($("#checkoutMessage"), "", false);
  $("#pickupTime").addEventListener("input", clearCheckoutError);
  $("#pickupTime").addEventListener("change", clearCheckoutError);
  $$('input[name="fulfillment"]').forEach((input) => input.addEventListener("change", () => {
    clearCheckoutError();
    updateFulfillmentFields();
  }));
  $("#checkoutForm").addEventListener("submit", submitOrder);
  $("#reservationForm").addEventListener("submit", submitReservation);
  $("#contactForm").addEventListener("submit", submitContactMessage);
}

initializeCart();
renderStoreInfo();
initializeEvents();
renderMenu();
listenToMenu();
listenToStoreBrand();
updateFulfillmentFields();
window.setInterval(renderOpenStatus, 60 * 1000);
