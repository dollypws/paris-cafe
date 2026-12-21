import { auth, db } from "./firebase-config.js";
import {
  GoogleAuthProvider,
  browserSessionPersistence,
  onAuthStateChanged,
  setPersistence,
  signInWithPopup,
  signOut
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  arrayUnion,
  collection,
  deleteDoc,
  doc,
  getDoc,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { photoForCategory } from "./data/photo-urls.js";
import { STOREFRONT_CONFIG } from "./data/storefront-config.js";
import {
  MENU_ALLERGENS,
  MENU_CATEGORIES,
  MENU_IMAGE_TYPES,
  MENU_LABELS,
  createMenuItem,
  editDistanceAtMostTwo,
  normalizeMenuName,
  validateMenuItem
} from "./data/menu-schema.js";

const staffRef = collection(db, "staff");
const menuRef = collection(db, "menu_items");
const ordersRef = collection(db, "orders");
const storefrontSettingsRef = doc(db, "config", "storefront");
const adminAccessRef = doc(db, "settings", "adminAccess");
const MAX_SOURCE_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_EMBEDDED_IMAGE_BYTES = 450 * 1024;
const MAX_EMBEDDED_IMAGE_DATA_URL_LENGTH = 620_000;
const IMAGE_PROCESS_TIMEOUT_MS = 10_000;
const MENU_SAVE_TIMEOUT_MS = 15_000;
const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: "select_account" });

let currentUser = null;
let currentRole = "";
let menuItems = [];
let orders = [];
let collapsedOrderIds = new Set();
let selectedIds = new Set();
let unsubscribeMenu = null;
let unsubscribeOrders = null;
let unsubscribeStaff = null;
let unsubscribeOwnRole = null;
let unsubscribeStorefrontSettings = null;
let unsubscribePublicMenu = null;
let inactivityTimer = 0;
let pendingDuplicate = null;
let editingItem = null;
let imagePreviewUrl = "";
let preparedItemImageFile = null;
let itemImageProcessToken = 0;
let isPreparingItemImage = false;
let clearImageRequested = false;
let isSavingMenuItem = false;
let isSavingStoreBrand = false;
let storeBrandFormDirty = false;
let clearStoreLogoRequested = false;
let storeLogoPreviewUrl = "";
let preparedStoreLogoFile = null;
let storeLogoProcessToken = 0;
let isPreparingStoreLogo = false;
let storeBrandDialogSession = 0;
let itemDialogSession = 0;
let deniedAfterSignOut = false;
let adminAccessMode = "private";
let adminAccessReady = false;
let adminAccessLoadError = "";
let isSavingAdminAccess = false;
let storeBrand = {
  name: STOREFRONT_CONFIG.name,
  logoUrl: STOREFRONT_CONFIG.logoUrl || ""
};

const byId = (id) => document.getElementById(id);
const authPanel = byId("authPanel");
const deniedPanel = byId("deniedPanel");
const publicAdminPanel = byId("publicAdminPanel");
const adminApp = byId("adminApp");
const menuTable = byId("adminMenuTable");
const itemDialog = byId("itemDialog");
const storeBrandDialog = byId("storeBrandDialog");
const duplicateDialog = byId("duplicateDialog");

byId("allowedMenuTags").textContent = `Nhãn được phép: ${MENU_LABELS.join(", ")}`;

document.querySelectorAll(".admin-sidebar-nav a").forEach((link) => {
  link.addEventListener("click", () => {
    document.querySelectorAll(".admin-sidebar-nav a").forEach((item) => item.classList.remove("is-active"));
    link.classList.add("is-active");
  });
});

function showMessage(message, type = "success") {
  const toast = byId("adminToast");
  toast.textContent = message;
  toast.className = type === "error"
    ? "mb-5 rounded-xl border border-rose-300 bg-rose-50 p-3 text-sm text-rose-900"
    : "mb-5 rounded-xl border border-[#6B7A5E]/30 bg-[#6B7A5E]/10 p-3 text-sm text-[#3E4B34]";
  window.setTimeout(() => toast.classList.add("hidden"), 4000);
}

function showError(message) {
  const error = byId("adminError");
  error.textContent = message;
  error.classList.remove("hidden");
}

function clearError() {
  byId("adminError").classList.add("hidden");
  byId("itemFormError").classList.add("hidden");
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[character]));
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

function isSafeEmbeddedImage(value) {
  const candidate = String(value || "");
  return candidate.length <= MAX_EMBEDDED_IMAGE_DATA_URL_LENGTH &&
    /^data:image\/(?:png|webp|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(candidate);
}

function safeImageUrl(value) {
  const candidate = String(value || "").trim();
  if (!candidate) return "";
  if (isSafeEmbeddedImage(candidate) || isSafeAssetPath(candidate)) return candidate;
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

function renderBrandLogo(image, value) {
  const url = safeImageUrl(value);
  if (!url) {
    image.removeAttribute("src");
    image.classList.add("hidden");
    return;
  }
  image.onerror = () => image.classList.add("hidden");
  image.onload = () => image.classList.remove("hidden");
  image.src = url;
  image.classList.remove("hidden");
}

function renderStoreLogoPreview(value) {
  const preview = byId("storeLogoPreview");
  const placeholder = byId("storeLogoPlaceholder");
  if (!preview || !placeholder) return;
  const imageSource = safeImageUrl(value);
  if (!imageSource) {
    preview.removeAttribute("src");
    preview.classList.add("hidden");
    placeholder.textContent = value ? "Đường dẫn logo không hợp lệ." : "Chưa chọn logo";
    placeholder.classList.remove("hidden");
    return;
  }
  preview.onerror = () => {
    preview.classList.add("hidden");
    placeholder.textContent = "Không thể tải bản xem trước logo.";
    placeholder.classList.remove("hidden");
  };
  preview.onload = () => {
    preview.classList.remove("hidden");
    placeholder.classList.add("hidden");
  };
  preview.src = imageSource;
  preview.classList.remove("hidden");
  placeholder.classList.add("hidden");
}

function renderStoreBrand(data = {}, forceForm = false) {
  const name = typeof data.name === "string" && data.name.trim()
    ? data.name.trim()
    : STOREFRONT_CONFIG.name;
  const configuredLogo = typeof data.logoUrl === "string" ? data.logoUrl : STOREFRONT_CONFIG.logoUrl;
  const logoUrl = safeImageUrl(configuredLogo);
  storeBrand = { name, logoUrl };
  document.querySelectorAll("[data-store-name]").forEach((element) => {
    element.textContent = name;
  });
  document.querySelectorAll("[data-store-logo]").forEach((image) => {
    renderBrandLogo(image, logoUrl);
  });
  document.title = `Quản trị — ${name}`;

  if (forceForm || !storeBrandFormDirty) {
    const nameInput = byId("storeNameInput");
    const pathInput = byId("storeLogoPath");
    if (nameInput) nameInput.value = name;
    if (pathInput) pathInput.value = isSafeEmbeddedImage(logoUrl) ? "" : logoUrl;
    renderStoreLogoPreview(logoUrl);
  }
}

function openStoreBrandDialog() {
  if (isSavingStoreBrand) return;
  if (isPreparingStoreLogo) {
    storeLogoProcessToken += 1;
    isPreparingStoreLogo = false;
    preparedStoreLogoFile = null;
    storeLogoPreviewUrl = "";
    byId("storeLogoFile").value = "";
    byId("saveStoreBrandBtn").disabled = false;
    byId("saveStoreBrandBtn").textContent = "Lưu nhận diện cửa hàng";
  }
  storeBrandDialogSession += 1;
  storeBrandFormDirty = false;
  clearStoreLogoRequested = false;
  storeLogoPreviewUrl = "";
  preparedStoreLogoFile = null;
  byId("storeLogoFile").value = "";
  setStoreBrandMessage("");
  renderStoreBrand(storeBrand, true);
  if (!storeBrandDialog.open) storeBrandDialog.showModal();
}

function closeStoreBrandDialog() {
  storeBrandDialogSession += 1;
  storeLogoProcessToken += 1;
  isPreparingStoreLogo = false;
  preparedStoreLogoFile = null;
  storeLogoPreviewUrl = "";
  clearStoreLogoRequested = false;
  storeBrandFormDirty = false;
  byId("storeLogoFile").value = "";
  if (!isSavingStoreBrand) {
    byId("saveStoreBrandBtn").disabled = false;
    byId("saveStoreBrandBtn").textContent = "Lưu nhận diện cửa hàng";
  }
  if (storeBrandDialog.open) storeBrandDialog.close();
  renderStoreBrand(storeBrand, true);
  setStoreBrandMessage("");
}

function setStoreBrandMessage(message, isError = false) {
  const element = byId("storeBrandMessage");
  element.textContent = message;
  element.classList.toggle("hidden", !message);
  element.classList.toggle("is-error", isError);
  element.classList.toggle("is-success", Boolean(message) && !isError);
}

function roleLabel(role) {
  return ({ owner: "Chủ tiệm", manager: "Quản lý", staff: "Nhân viên", shipper: "Shipper" })[role] || "Không rõ";
}

function updateAdminAccessToggle() {
  const button = byId("adminAccessToggle");
  const isOwner = currentRole === "owner";
  const currentLabel = adminAccessMode === "public" ? "Công khai" : "Riêng tư";
  const nextLabel = adminAccessMode === "public" ? "Riêng tư" : "Công khai";
  button.classList.toggle("hidden", !isOwner);
  button.textContent = currentLabel;
  button.setAttribute("aria-label", `Chế độ truy cập: ${currentLabel}. Nhấn để chuyển sang ${nextLabel}.`);
  button.setAttribute("aria-pressed", String(adminAccessMode === "public"));
  button.title = adminAccessReady ? `Chuyển sang chế độ ${nextLabel}` : "Không thể đọc chế độ truy cập quản trị.";
  button.disabled = !adminAccessReady || isSavingAdminAccess;
}

function setAuthView(view) {
  authPanel.classList.toggle("hidden", view !== "auth");
  deniedPanel.classList.toggle("hidden", view !== "denied");
  byId("publicAdminPanel").classList.toggle("hidden", view !== "public");
  adminApp.classList.toggle("hidden", view !== "app");
}

function renderPublicMenu(items) {
  byId("publicMenuList").innerHTML = items.length
    ? items.map((item) => {
      const image = safeImageUrl(item.anh) || photoForCategory(item.danh_muc);
      const price = item.gia_khuyen_mai ?? item.gia;
      return `<article class="admin-public-menu-card">
        <img src="${escapeHtml(image)}" alt="" />
        <div class="admin-public-menu-copy">
          <h3>${escapeHtml(item.ten)}</h3>
          <p>${escapeHtml(MENU_CATEGORIES[item.danh_muc] || item.danh_muc)} · ${item.con_hang ? "Còn hàng" : "Hết hàng"}</p>
          ${item.mo_ta ? `<p>${escapeHtml(item.mo_ta)}</p>` : ""}
          <strong>${formatOrderAmount(price)}</strong>
        </div>
      </article>`;
    }).join("")
    : "";
}

function stopPublicMenuListener() {
  if (unsubscribePublicMenu) unsubscribePublicMenu();
  unsubscribePublicMenu = null;
  byId("publicMenuList").innerHTML = "";
}

function startPublicMenuListener() {
  if (unsubscribePublicMenu) return;
  byId("publicMenuStatus").textContent = "Đang tải thực đơn…";
  unsubscribePublicMenu = onSnapshot(
    query(menuRef, where("hien_thi", "==", true)),
    (snapshot) => {
      const items = snapshot.docs
        .map((itemDoc) => ({ ...createMenuItem(itemDoc.data()), id: itemDoc.id }))
        .filter((item) => item.hien_thi && !item.da_xoa)
        .sort((left, right) => left.thu_tu - right.thu_tu || left.ten.localeCompare(right.ten, "vi"));
      renderPublicMenu(items);
      byId("publicMenuStatus").textContent = items.length
        ? `${items.length} món đang được hiển thị.`
        : "Hiện chưa có món nào được hiển thị.";
    },
    (error) => {
      console.error("Không thể tải thực đơn công khai:", error);
      byId("publicMenuStatus").textContent = "Không thể tải thực đơn. Vui lòng thử lại sau.";
    }
  );
}

function syncUnauthenticatedView() {
  if (currentUser) return;
  if (adminAccessReady && adminAccessMode === "public") {
    setAuthView("public");
    startPublicMenuListener();
    return;
  }
  stopPublicMenuListener();
  setAuthView(deniedAfterSignOut ? "denied" : "auth");
  if (!deniedAfterSignOut) byId("authMessage").textContent = "";
}

function showDeniedView(message) {
  if (adminAccessReady && adminAccessMode === "public") {
    deniedAfterSignOut = false;
    setAuthView("public");
    startPublicMenuListener();
    return;
  }
  setAuthView("denied");
  byId("deniedMessage").textContent = message;
}

async function toggleAdminAccess() {
  if (!currentUser || currentRole !== "owner" || !adminAccessReady || isSavingAdminAccess) return;
  isSavingAdminAccess = true;
  updateAdminAccessToggle();
  const nextMode = adminAccessMode === "public" ? "private" : "public";
  try {
    await setDoc(adminAccessRef, { mode: nextMode, updatedAt: serverTimestamp() });
    showMessage(`Chế độ truy cập đã chuyển sang ${nextMode === "public" ? "Công khai" : "Riêng tư"}.`);
  } catch (error) {
    console.error("Không thể cập nhật chế độ truy cập:", error);
    showError(`Không thể cập nhật chế độ truy cập: ${error.message}`);
  } finally {
    isSavingAdminAccess = false;
    updateAdminAccessToggle();
  }
}

function setInactivityTimer() {
  window.clearTimeout(inactivityTimer);
  inactivityTimer = window.setTimeout(async () => {
    await signOut(auth);
    byId("authMessage").textContent = "Đã tự đăng xuất sau 30 phút không hoạt động.";
  }, 30 * 60 * 1000);
}

["pointerdown", "keydown", "touchstart", "mousemove"].forEach((eventName) => {
  window.addEventListener(eventName, () => {
    if (currentUser) setInactivityTimer();
  }, { passive: true });
});

async function provisionFirstOwner(user) {
  const email = user.email?.trim().toLowerCase();
  if (!email || !user.emailVerified) return false;

  const ownerRef = doc(db, "system", "owner");
  const securityRef = doc(db, "config", "security");
  const ownStaffRef = doc(db, "staff", email);

  return runTransaction(db, async (transaction) => {
    const [ownerSnapshot, securitySnapshot, staffSnapshot] = await Promise.all([
      transaction.get(ownerRef),
      transaction.get(securityRef),
      transaction.get(ownStaffRef)
    ]);

    if (ownerSnapshot.exists() || !securitySnapshot.exists()) return false;
    const configuredEmail = String(securitySnapshot.data().ownerEmail || "").trim().toLowerCase();
    if (configuredEmail !== email || staffSnapshot.exists()) return false;

    transaction.set(ownStaffRef, {
      email,
      displayName: user.displayName || "",
      role: "owner",
      active: true,
      createdAt: serverTimestamp()
    });
    transaction.set(ownerRef, {
      uid: user.uid,
      email,
      claimedAt: serverTimestamp()
    });
    return true;
  });
}

async function resolveRole(user) {
  const email = user.email?.trim().toLowerCase();
  if (!email) return null;
  let staffSnapshot = await getDoc(doc(db, "staff", email));

  if (!staffSnapshot.exists()) {
    const claimed = await provisionFirstOwner(user);
    if (claimed) staffSnapshot = await getDoc(doc(db, "staff", email));
  }

  if (!staffSnapshot.exists()) return null;
  const staff = staffSnapshot.data();
  if (!staff.active || staff.email?.toLowerCase() !== email) return null;
  return staff.role;
}

function stopAdminListeners() {
  if (unsubscribeMenu) unsubscribeMenu();
  if (unsubscribeOrders) unsubscribeOrders();
  if (unsubscribeStaff) unsubscribeStaff();
  if (unsubscribeOwnRole) unsubscribeOwnRole();
  if (unsubscribeStorefrontSettings) unsubscribeStorefrontSettings();
  stopPublicMenuListener();
  unsubscribeMenu = null;
  unsubscribeOrders = null;
  unsubscribeStaff = null;
  unsubscribeOwnRole = null;
  unsubscribeStorefrontSettings = null;
  menuItems = [];
  orders = [];
  selectedIds.clear();
}

function startAdminListeners() {
  if (currentRole === "owner" || currentRole === "manager") {
    unsubscribeMenu = onSnapshot(menuRef, (snapshot) => {
      menuItems = snapshot.docs
        .map((itemDoc) => ({ ...createMenuItem(itemDoc.data()), id: itemDoc.id }))
        .sort((left, right) => left.thu_tu - right.thu_tu || left.ten.localeCompare(right.ten, "vi"));
      selectedIds = new Set([...selectedIds].filter((id) => menuItems.some((item) => item.id === id)));
      renderMenu();
    }, (error) => showError(`Không thể tải thực đơn: ${error.message}`));

    unsubscribeOrders = onSnapshot(ordersRef, (snapshot) => {
      orders = snapshot.docs
        .map((orderDoc) => ({ ...orderDoc.data(), id: orderDoc.id }))
        .sort((left, right) => orderTimestamp(right.createdAt) - orderTimestamp(left.createdAt));
      renderOrders();
    }, (error) => {
      byId("ordersLiveStatus").textContent = "Không thể đồng bộ đơn hàng";
      showError(`Không thể tải đơn đặt hàng: ${error.message}`);
    });
  }

  unsubscribeStorefrontSettings = onSnapshot(storefrontSettingsRef, (snapshot) => {
    renderStoreBrand(snapshot.exists() ? snapshot.data() : STOREFRONT_CONFIG);
  }, (error) => {
    showError(`Không thể tải nhận diện cửa hàng: ${error.message}`);
    setStoreBrandMessage(`Không thể tải nhận diện cửa hàng: ${error.message}`, true);
  });

  if (currentRole === "owner") {
    unsubscribeStaff = onSnapshot(staffRef, (snapshot) => {
      renderStaff(snapshot.docs.map((staffDoc) => ({ ...staffDoc.data(), email: staffDoc.id })));
    }, (error) => showError(`Không thể tải tài khoản nhân viên: ${error.message}`));
  }

  const ownEmail = currentUser.email.toLowerCase();
  unsubscribeOwnRole = onSnapshot(doc(db, "staff", ownEmail), async (snapshot) => {
    if (!snapshot.exists() || !snapshot.data().active || snapshot.data().role !== currentRole) {
      stopAdminListeners();
      currentRole = "";
      updateAdminAccessToggle();
      await signOut(auth);
      showDeniedView("Quyền truy cập đã bị thu hồi hoặc thay đổi. Đăng nhập lại để tiếp tục.");
    }
  }, (error) => showError(`Không thể kiểm tra quyền hiện tại: ${error.message}`));
}

renderStoreBrand(STOREFRONT_CONFIG, true);

onSnapshot(adminAccessRef, (snapshot) => {
  adminAccessMode = snapshot.exists() && snapshot.data().mode === "public" ? "public" : "private";
  adminAccessReady = true;
  adminAccessLoadError = "";
  updateAdminAccessToggle();
  if (!currentUser) {
    if (adminAccessMode === "private") byId("publicAuthMessage").textContent = "";
    syncUnauthenticatedView();
  }
}, (error) => {
  console.error("Không thể đọc chế độ truy cập quản trị:", error);
  adminAccessMode = "private";
  adminAccessReady = false;
  adminAccessLoadError = error.message;
  updateAdminAccessToggle();
  if (!currentUser) {
    syncUnauthenticatedView();
    byId("authMessage").textContent = "Không thể kiểm tra chế độ truy cập. Hãy đăng nhập hoặc thử tải lại trang.";
  } else {
    showError(`Không thể đọc chế độ truy cập quản trị: ${error.message}`);
  }
});

onAuthStateChanged(auth, async (user) => {
  stopAdminListeners();
  storeBrandFormDirty = false;
  clearStoreLogoRequested = false;
  byId("storeLogoFile").value = "";
  storeLogoPreviewUrl = "";
  preparedStoreLogoFile = null;
  isPreparingStoreLogo = false;
  storeLogoProcessToken += 1;
  window.clearTimeout(inactivityTimer);
  currentUser = user;
  currentRole = "";
  updateAdminAccessToggle();
  if (!user) {
    syncUnauthenticatedView();
    deniedAfterSignOut = false;
    return;
  }

  byId("publicAuthMessage").textContent = "";
  setAuthView("auth");
  byId("authMessage").textContent = "Đang kiểm tra quyền truy cập...";
  try {
    const role = await resolveRole(user);
    if (!role) {
      deniedAfterSignOut = true;
      await signOut(auth);
      showDeniedView("Tài khoản này chưa được cấp quyền. Nếu đây là lần thiết lập đầu tiên, Chủ tiệm cần cấu hình config/security trong Firestore với ownerEmail đúng email Google của mình.");
      return;
    }
    currentRole = role;
    updateAdminAccessToggle();
    setAuthView("app");
    byId("currentUserBadge").textContent = `${user.displayName || user.email} · ${roleLabel(role)}`;
    if (adminAccessLoadError) {
      showError(`Không thể đọc chế độ truy cập quản trị: ${adminAccessLoadError}`);
    }
    const canManageMenu = role === "owner" || role === "manager";
    const canManageStaff = role === "owner";
    byId("menuSection").classList.toggle("hidden", !canManageMenu);
    byId("ordersSection").classList.toggle("hidden", !canManageMenu);
    byId("adminMenuNav").classList.toggle("hidden", !canManageMenu);
    byId("adminOrdersNav").classList.toggle("hidden", !canManageMenu);
    byId("adminMenuStats").classList.toggle("hidden", !canManageMenu);
    byId("adminMenuQuickLink").classList.toggle("hidden", !canManageMenu);
    byId("storeBrandSettings").classList.toggle("hidden", !canManageMenu);
    byId("staffSection").classList.toggle("hidden", !canManageStaff);
    byId("adminStaffNav").classList.toggle("hidden", !canManageStaff);
    byId("adminStaffQuickLink").classList.toggle("hidden", !canManageStaff);
    byId("limitedRoleNotice").classList.toggle("hidden", role === "owner" || role === "manager");
    startAdminListeners();
    setInactivityTimer();
  } catch (error) {
    if (error.code === "permission-denied") {
      deniedAfterSignOut = true;
      await signOut(auth);
      showDeniedView("Tài khoản này chưa được cấp quyền. Nếu đây là lần thiết lập đầu tiên, Chủ tiệm cần cấu hình config/security trong Firestore với ownerEmail đúng email Google của mình.");
    } else {
      setAuthView("auth");
      byId("authMessage").textContent = `Không thể xác thực quyền: ${error.message}`;
    }
  }
});

async function signInWithGoogle() {
  byId("authMessage").textContent = "Đang kết nối với Google...";
  byId("publicAuthMessage").textContent = publicAdminPanel.classList.contains("hidden")
    ? ""
    : "Đang kết nối với Google...";
  try {
    await setPersistence(auth, browserSessionPersistence);
    await signInWithPopup(auth, googleProvider);
  } catch (error) {
    const message = error.code === "auth/configuration-not-found"
      ? "Google Sign-In chưa được bật trong Firebase Authentication của dự án."
      : `Đăng nhập thất bại: ${error.message}`;
    byId("authMessage").textContent = message;
    byId("publicAuthMessage").textContent = publicAdminPanel.classList.contains("hidden") ? "" : message;
  }
}

byId("googleSignInBtn").addEventListener("click", signInWithGoogle);
byId("publicAdminSignInBtn").addEventListener("click", signInWithGoogle);

byId("signOutBtn").addEventListener("click", () => signOut(auth));
byId("adminAccessToggle").addEventListener("click", toggleAdminAccess);
byId("deniedSignOutBtn").addEventListener("click", () => {
  deniedAfterSignOut = false;
  setAuthView("auth");
});

function fillSelect(select, entries, includeBlank = false) {
  select.innerHTML = `${includeBlank ? '<option value="">Tất cả</option>' : ""}${entries
    .map(([value, label]) => `<option value="${escapeHtml(value)}">${escapeHtml(label)}</option>`)
    .join("")}`;
}

fillSelect(byId("categoryFilter"), Object.entries(MENU_CATEGORIES), true);
fillSelect(byId("bulkCategory"), [["", "Đổi danh mục..."], ...Object.entries(MENU_CATEGORIES)]);
fillSelect(byId("itemCategory"), Object.entries(MENU_CATEGORIES));
fillSelect(byId("bulkLabel"), [["", "Nhãn..."], ...MENU_LABELS.map((label) => [label, label])]);
byId("allergenOptions").innerHTML = MENU_ALLERGENS.map((allergen) =>
  `<label class="inline-flex items-center gap-2 text-xs"><input type="checkbox" name="allergen" value="${escapeHtml(allergen)}" /> ${escapeHtml(allergen)}</label>`
).join("");

function getVisibleItems() {
  const search = normalizeMenuName(byId("menuSearch").value);
  const category = byId("categoryFilter").value;
  const source = byId("sourceFilter").value;
  const mode = byId("visibilityFilter").value;
  return menuItems.filter((item) => {
    const inMode = mode === "all" || (mode === "deleted" ? item.da_xoa : !item.da_xoa);
    const searchable = normalizeMenuName([
      item.ten, item.ten_phu, item.mo_ta, item.mo_ta_chi_tiet, ...(item.nguyen_lieu || [])
    ].join(" "));
    return inMode &&
      (!category || item.danh_muc === category) &&
      (!source || item.nguon === source) &&
      (!search || searchable.includes(search));
  });
}

function renderMenu() {
  const visible = getVisibleItems();
  byId("menuCount").textContent = "";
  byId("adminMenuStat").textContent = String(menuItems.filter((item) => !item.da_xoa).length);
  byId("adminPublishedStat").textContent = String(menuItems.filter((item) => !item.da_xoa && item.hien_thi).length);
  byId("adminStockStat").textContent = String(menuItems.filter((item) => !item.da_xoa && item.con_hang).length);
  const isTrash = byId("visibilityFilter").value === "deleted";
  byId("adminMenuTable").innerHTML = visible.length
    ? visible.map((item) => {
      const selected = selectedIds.has(item.id);
      const image = safeImageUrl(item.anh) || photoForCategory(item.danh_muc);
      const imageFallback = photoForCategory(item.danh_muc);
      return `<tr class="admin-menu-row hover:bg-[#FAF7F2]/70">
        <td class="px-4 py-3"><input type="checkbox" data-select-id="${escapeHtml(item.id)}" ${selected ? "checked" : ""} aria-label="Chọn ${escapeHtml(item.ten)}" /></td>
        <td class="admin-menu-name-cell px-3 py-3"><div class="flex items-center gap-3">
          <img src="${escapeHtml(image)}" data-fallback-src="${escapeHtml(imageFallback)}" alt="" class="h-12 w-12 rounded-lg bg-[#F2ECE1] object-cover" />
          <div><strong class="text-[#2C1E16]">${escapeHtml(item.ten)}</strong>
            ${item.ten_phu ? `<div class="text-[11px] text-stone-500">${escapeHtml(item.ten_phu)}</div>` : ""}
            <div class="text-[11px] text-stone-500">${(item.nhan || []).map(escapeHtml).join(" · ")}</div></div></div></td>
        <td class="admin-menu-cell px-3 py-3">${escapeHtml(MENU_CATEGORIES[item.danh_muc] || item.danh_muc)}</td>
        <td class="admin-menu-cell px-3 py-3">${escapeHtml(item.nguon)}</td>
        <td class="admin-menu-cell px-3 py-3">${item.gia === null ? "Chưa nhập" : `$${Number(item.gia).toFixed(2)}`}</td>
        <td class="admin-menu-cell px-3 py-3">${item.da_xoa ? '<span class="text-rose-700">Thùng rác</span>' : `${item.hien_thi ? "Đang hiện" : "Đang ẩn"} · ${item.con_hang ? "Còn hàng" : "Hết hàng"}`}</td>
        <td class="px-3 py-3 text-right whitespace-nowrap">
          ${isTrash
            ? `<button type="button" data-action="restore" data-id="${escapeHtml(item.id)}" class="text-[#46533B] underline">Khôi phục</button>`
            : `<button type="button" data-action="stock" data-id="${escapeHtml(item.id)}" class="mr-3 underline">${item.con_hang ? "Đánh dấu hết" : "Còn hàng"}</button>
               <button type="button" data-action="edit" data-id="${escapeHtml(item.id)}" class="mr-3 underline">Sửa</button>
               <button type="button" data-action="delete" data-id="${escapeHtml(item.id)}" class="text-rose-700 underline">Xóa</button>`}
        </td>
      </tr>`;
    }).join("")
    : `<tr><td colspan="7" class="admin-menu-empty px-4 py-10 text-center text-stone-500">${menuItems.length ? "Không tìm thấy món phù hợp." : "Chưa có món nào. Hãy thêm món mới."}</td></tr>`;

  const selectedVisible = visible.filter((item) => selectedIds.has(item.id)).length;
  const selectAll = byId("selectAllItems");
  selectAll.checked = visible.length > 0 && selectedVisible === visible.length;
  selectAll.indeterminate = selectedVisible > 0 && selectedVisible < visible.length;
  byId("bulkToolbar").classList.toggle("hidden", selectedIds.size === 0);
  byId("bulkToolbar").classList.toggle("flex", selectedIds.size > 0);
  byId("selectedCount").textContent = `Đã chọn ${selectedIds.size} món`;
  byId("bulkToolbar").querySelector('[data-bulk="restore"]').classList.toggle("hidden", !isTrash);
}

function orderTimestamp(value) {
  const date = value && typeof value.toDate === "function"
    ? value.toDate()
    : value instanceof Date
      ? value
      : value
        ? new Date(value)
        : null;
  return date && Number.isFinite(date.getTime()) ? date.getTime() : 0;
}

function orderStatus(value) {
  const status = String(value || "");
  const aliases = {
    "Chờ xác nhận": "pending",
    "Đang chuẩn bị": "preparing",
    "Hoàn tất": "completed",
    "Đã xong": "completed",
    "Đã hủy": "cancelled"
  };
  const normalized = aliases[status] || status;
  return ["pending", "preparing", "completed", "cancelled"].includes(normalized)
    ? normalized
    : "pending";
}

function orderStatusLabel(status) {
  return ({
    pending: "Chờ xử lý",
    preparing: "Đang chuẩn bị",
    completed: "Đã xong",
    cancelled: "Đã hủy"
  })[status];
}

function formatOrderDate(value) {
  const timestamp = orderTimestamp(value);
  return timestamp ? new Date(timestamp).toLocaleString("vi-VN") : "Đang cập nhật thời gian";
}

function formatOrderAmount(value) {
  const amount = Number(value);
  return Number.isFinite(amount)
    ? new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(amount)
    : "Đang cập nhật";
}

function orderDeliveryAddress(order) {
  const customer = order.customer || {};
  if (typeof customer.address === "string" && customer.address.trim()) return customer.address.trim();
  if (typeof customer.emailOrAddress === "string" && customer.emailOrAddress.trim()) return customer.emailOrAddress.trim();
  if (order.dia_chi_giao && typeof order.dia_chi_giao === "object") {
    return Object.values(order.dia_chi_giao).filter((part) => typeof part === "string" && part.trim()).join(", ");
  }
  return customer.email || "Chưa cung cấp";
}

function renderOrders() {
  const pendingCount = orders.filter((order) => orderStatus(order.status) === "pending").length;
  const newCount = byId("ordersNewCount");
  newCount.textContent = pendingCount > 99 ? "99+" : String(pendingCount);
  newCount.setAttribute("aria-label", `${pendingCount} đơn chờ xử lý`);
  newCount.classList.toggle("hidden", pendingCount === 0);
  byId("ordersLiveStatus").textContent = `Đang trực tuyến · ${orders.length} đơn`;

  const currentOrderIds = new Set(orders.map((order) => order.id));
  collapsedOrderIds = new Set([...collapsedOrderIds].filter((id) => currentOrderIds.has(id)));

  byId("ordersList").innerHTML = orders.length
    ? orders.map((order) => {
      const status = orderStatus(order.status);
      const customer = order.customer || {};
      const items = Array.isArray(order.items)
        ? order.items.filter((item) => item && typeof item === "object" && !Array.isArray(item))
        : [];
      const note = customer.note || order.ghi_chu || "";
      const emailOrAddress = orderDeliveryAddress(order);
      const amount = order.totalAmount ?? order.tong_tien ?? order.tam_tinh;
      const nextStatuses = status === "pending"
        ? ["pending", "preparing", "cancelled"]
        : status === "preparing"
          ? ["preparing", "completed", "cancelled"]
          : [status];
      const detailsId = `order-details-${order.id}`;
      const isCollapsed = collapsedOrderIds.has(order.id);
      return `<article class="admin-order-card">
        <div class="admin-order-topline">
          <div>
            <h3>Đơn #${escapeHtml(order.id)}</h3>
            <time>${escapeHtml(formatOrderDate(order.createdAt))}</time>
          </div>
          <div class="admin-order-header-actions">
            <span class="admin-order-status is-${status}">${escapeHtml(orderStatusLabel(status))}</span>
            <button class="admin-order-toggle" type="button" data-order-toggle="${escapeHtml(order.id)}" aria-expanded="${!isCollapsed}" aria-controls="${escapeHtml(detailsId)}" aria-label="${isCollapsed ? "Mở" : "Thu gọn"} đơn ${escapeHtml(order.id)}">
              <svg class="admin-order-toggle-icon" aria-hidden="true" viewBox="0 0 20 20" fill="none"><path d="m5 7.5 5 5 5-5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>
            </button>
          </div>
        </div>
        <div id="${escapeHtml(detailsId)}" class="admin-order-content"${isCollapsed ? " hidden" : ""}>
          <div class="admin-order-details">
            <section>
              <h4>Khách hàng</h4>
              <p><strong>${escapeHtml(customer.name || "Chưa cung cấp tên")}</strong></p>
              <p>Điện thoại: ${escapeHtml(customer.phone || "Chưa cung cấp")}</p>
              <p>Email / địa chỉ: ${escapeHtml(emailOrAddress)}</p>
              ${customer.email && customer.email !== emailOrAddress ? `<p>Email: ${escapeHtml(customer.email)}</p>` : ""}
              ${note ? `<p>Ghi chú: ${escapeHtml(note)}</p>` : ""}
            </section>
            <section>
              <h4>Món đã đặt</h4>
              ${items.length ? `<ul>${items.map((item) => {
                const name = item.name || item.ten || "Món";
                const quantity = Number(item.quantity ?? item.so_luong) || 0;
                const unitPrice = item.unitPrice ?? item.gia_don_vi;
                const options = Array.isArray(item.tuy_chon) && item.tuy_chon.length
                  ? ` · ${item.tuy_chon.join(", ")}`
                  : "";
                return `<li>${escapeHtml(name)}${escapeHtml(options)} × ${quantity} <span>${escapeHtml(formatOrderAmount(unitPrice))}</span></li>`;
              }).join("")}</ul>` : '<p>Không có thông tin món.</p>'}
            </section>
          </div>
          <div class="admin-order-footer">
            <strong>Tổng cộng <span>${escapeHtml(formatOrderAmount(amount))}</span></strong>
            <label>Trạng thái
              <select class="admin-input" data-order-status="${escapeHtml(order.id)}" data-current-status="${status}" aria-label="Trạng thái đơn ${escapeHtml(order.id)}" ${status === "completed" || status === "cancelled" ? "disabled" : ""}>
                ${nextStatuses.map((nextStatus) => `<option value="${nextStatus}" ${nextStatus === status ? "selected" : ""}>${orderStatusLabel(nextStatus)}</option>`).join("")}
              </select>
            </label>
          </div>
        </div>
      </article>`;
    }).join("")
    : '<div class="admin-orders-empty">Chưa có đơn đặt hàng nào.</div>';
}

byId("ordersList").addEventListener("click", (event) => {
  const button = event.target.closest("[data-order-toggle]");
  if (!button) return;

  const orderId = button.dataset.orderToggle;
  const content = byId(button.getAttribute("aria-controls"));
  const isExpanded = button.getAttribute("aria-expanded") === "true";
  button.setAttribute("aria-expanded", String(!isExpanded));
  button.setAttribute("aria-label", `${isExpanded ? "Mở" : "Thu gọn"} đơn ${orderId}`);
  content.hidden = isExpanded;
  if (isExpanded) collapsedOrderIds.add(orderId);
  else collapsedOrderIds.delete(orderId);
});

byId("ordersList").addEventListener("change", async (event) => {
  const select = event.target.closest("[data-order-status]");
  if (!select) return;
  const orderId = select.dataset.orderStatus;
  const previousStatus = select.dataset.currentStatus;
  const nextStatus = select.value;
  const validTransition = previousStatus === "pending"
    ? ["preparing", "cancelled"].includes(nextStatus)
    : previousStatus === "preparing" && ["completed", "cancelled"].includes(nextStatus);
  if (!validTransition || !["owner", "manager"].includes(currentRole)) {
    select.value = previousStatus;
    return;
  }

  select.disabled = true;
  try {
    await updateDoc(doc(db, "orders", orderId), {
      status: nextStatus,
      updatedAt: serverTimestamp()
    });
    showMessage(`Đã cập nhật đơn #${orderId}: ${orderStatusLabel(nextStatus)}.`);
  } catch (error) {
    select.value = previousStatus;
    showError(`Không thể cập nhật đơn hàng: ${error.message}`);
  } finally {
    if (select.isConnected) select.disabled = false;
  }
});

["menuSearch", "categoryFilter", "sourceFilter", "visibilityFilter"].forEach((id) =>
  byId(id).addEventListener(id === "menuSearch" ? "input" : "change", renderMenu)
);

byId("selectAllItems").addEventListener("change", (event) => {
  const visible = getVisibleItems();
  visible.forEach((item) => {
    if (event.target.checked) selectedIds.add(item.id);
    else selectedIds.delete(item.id);
  });
  renderMenu();
});

menuTable.addEventListener("change", (event) => {
  const checkbox = event.target.closest("[data-select-id]");
  if (!checkbox) return;
  if (checkbox.checked) selectedIds.add(checkbox.dataset.selectId);
  else selectedIds.delete(checkbox.dataset.selectId);
  renderMenu();
});

function closeItemDialog() {
  itemDialogSession += 1;
  itemImageProcessToken += 1;
  isPreparingItemImage = false;
  preparedItemImageFile = null;
  imagePreviewUrl = "";
  itemDialog.close();
  editingItem = null;
  byId("menuItemForm").reset();
  byId("editItemId").value = "";
  byId("itemFormError").classList.add("hidden");
  if (!isSavingMenuItem) {
    byId("saveItemBtn").disabled = false;
    byId("saveItemBtn").textContent = "Lưu món";
  }
  renderItemLabelValidation();
  byId("imgPreviewBox").innerHTML = "<span>Chưa có ảnh</span>";
  byId("imageWarning").classList.add("hidden");
  clearImageRequested = false;
}

function openItemDialog(item = null) {
  if (isSavingMenuItem) return;
  itemDialogSession += 1;
  itemImageProcessToken += 1;
  isPreparingItemImage = false;
  preparedItemImageFile = null;
  imagePreviewUrl = "";
  editingItem = item;
  clearImageRequested = false;
  byId("menuItemForm").reset();
  byId("itemFormError").textContent = "";
  byId("itemFormError").classList.add("hidden");
  byId("saveItemBtn").disabled = false;
  byId("editItemId").value = item?.id || "";
  byId("itemDialogTitle").textContent = item ? "Sửa món" : "Thêm món";
  byId("itemName").value = item?.ten || "";
  byId("itemSubtitle").value = item?.ten_phu || "";
  byId("itemCategory").value = item?.danh_muc || "pains";
  byId("itemSource").value = item?.nguon || "Pháp";
  byId("itemPrice").value = item?.gia ?? "";
  byId("itemSalePrice").value = item?.gia_khuyen_mai ?? "";
  byId("itemDescription").value = item?.mo_ta || "";
  byId("itemLongDescription").value = item?.mo_ta_chi_tiet || "";
  byId("itemIngredients").value = (item?.nguyen_lieu || []).join(", ");
  byId("itemLabels").value = (item?.nhan || []).join(", ");
  renderItemLabelValidation();
  byId("itemOptions").value = (item?.tuy_chon || []).join(", ");
  byId("itemSuggestions").value = (item?.mon_goi_y || []).join(", ");
  byId("itemOrder").value = item?.thu_tu ?? menuItems.length + 1;
  byId("itemStorage").value = item?.bao_quan || "";
  byId("itemExtraImages").value = (item?.anh_phu || []).join(", ");
  byId("itemImage").value = item?.anh_nguon === "link" ? item.anh : "";
  byId("itemInStock").checked = item?.con_hang ?? true;
  byId("itemVisible").checked = item?.hien_thi ?? false;
  byId("itemDeliverable").checked = item?.giao_duoc ?? true;
  byId("allergensConfirmed").checked = item?.di_ung_da_xac_nhan ?? false;
  byId("allergenOptions").querySelectorAll('input[name="allergen"]').forEach((input) => {
    input.checked = (item?.di_ung || []).includes(input.value);
  });
  const image = safeImageUrl(item?.anh);
  byId("imgPreviewBox").innerHTML = image
    ? `<img src="${escapeHtml(image)}" data-fallback-src="${escapeHtml(photoForCategory(byId("itemCategory").value))}" alt="Xem trước ảnh món" />`
    : "<span>Chưa có ảnh</span>";
  byId("imageWarning").classList.toggle("hidden", !item || item.anh_nguon !== "link");
  if (item?.anh_nguon === "link") {
    byId("imageWarning").textContent = "Ảnh đang dùng URL bên ngoài; ảnh có thể biến mất nếu nguồn thay đổi.";
  }
  itemDialog.showModal();
}

byId("addItemBtn").addEventListener("click", () => openItemDialog());
byId("closeItemDialog").addEventListener("click", closeItemDialog);
byId("cancelItemBtn").addEventListener("click", closeItemDialog);
byId("itemLabels").addEventListener("input", renderItemLabelValidation);
byId("clearImageBtn").addEventListener("click", () => {
  itemImageProcessToken += 1;
  isPreparingItemImage = false;
  preparedItemImageFile = null;
  clearImageRequested = true;
  byId("itemFile").value = "";
  byId("itemImage").value = "";
  byId("imgPreviewBox").innerHTML = "<span>Chưa có ảnh</span>";
  byId("imageWarning").classList.add("hidden");
  imagePreviewUrl = "";
  byId("saveItemBtn").disabled = false;
  byId("saveItemBtn").textContent = "Lưu món";
});
itemDialog.addEventListener("click", (event) => {
  if (event.target === itemDialog) closeItemDialog();
});
itemDialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  closeItemDialog();
});

function splitList(value) {
  return value.split(",").map((part) => part.trim()).filter(Boolean);
}

function renderItemLabelValidation() {
  const invalidLabels = [...new Set(splitList(byId("itemLabels").value).filter((label) => !MENU_LABELS.includes(label)))];
  const message = byId("itemLabelsError");
  message.textContent = invalidLabels.length
    ? `Nhãn không hợp lệ: ${invalidLabels.join(", ")}. Chỉ chấp nhận: ${MENU_LABELS.join(", ")}.`
    : "";
  message.classList.toggle("hidden", invalidLabels.length === 0);
  return invalidLabels;
}

function readFormItem() {
  const id = byId("editItemId").value || crypto.randomUUID();
  byId("editItemId").value = id;
  const previous = editingItem || {};
  const priceValue = byId("itemPrice").value.trim();
  const saleValue = byId("itemSalePrice").value.trim();
  const allergens = [...byId("allergenOptions").querySelectorAll('input[name="allergen"]:checked')]
    .map((input) => input.value);
  const item = createMenuItem({
    ...previous,
    id,
    ten: byId("itemName").value.trim(),
    ten_phu: byId("itemSubtitle").value.trim(),
    danh_muc: byId("itemCategory").value,
    nguon: byId("itemSource").value,
    gia: priceValue === "" ? null : Number(priceValue),
    gia_khuyen_mai: saleValue === "" ? null : Number(saleValue),
    mo_ta: byId("itemDescription").value.trim(),
    mo_ta_chi_tiet: byId("itemLongDescription").value.trim(),
    nguyen_lieu: splitList(byId("itemIngredients").value),
    nhan: splitList(byId("itemLabels").value),
    tuy_chon: splitList(byId("itemOptions").value),
    mon_goi_y: splitList(byId("itemSuggestions").value),
    thu_tu: Number(byId("itemOrder").value) || 0,
    bao_quan: byId("itemStorage").value.trim(),
    anh_phu: splitList(byId("itemExtraImages").value),
    con_hang: byId("itemInStock").checked,
    hien_thi: byId("itemVisible").checked,
    giao_duoc: byId("itemDeliverable").checked,
    di_ung: allergens,
    di_ung_da_xac_nhan: byId("allergensConfirmed").checked,
    trung_lap_bo_qua: previous.trung_lap_bo_qua || [],
    da_xoa: false
  });
  return item;
}

function findDuplicates(item) {
  return menuItems.filter((other) => {
    if (other.da_xoa || other.id === item.id) return false;
    if ((item.trung_lap_bo_qua || []).includes(other.id) ||
        (other.trung_lap_bo_qua || []).includes(item.id)) return false;
    return menuNamesMatch(item, other);
  });
}

function menuNamesMatch(first, second) {
  const firstNames = [first.ten, first.ten_phu].map(normalizeMenuName).filter(Boolean);
  const secondNames = [second.ten, second.ten_phu].map(normalizeMenuName).filter(Boolean);
  return firstNames.some((left) => secondNames.some((right) => editDistanceAtMostTwo(left, right)));
}

function renderDuplicateCandidates(candidates, title) {
  byId("duplicateIntro").textContent = title;
  byId("cancelDuplicateSave").textContent = "Hủy lưu món mới";
  byId("duplicateCandidates").innerHTML = candidates.map((item) => {
    const image = safeImageUrl(item.anh) || photoForCategory(item.danh_muc);
    return `<article class="rounded-xl border border-[#2C1E16]/15 p-3">
      <div class="flex items-center gap-3">
        <img src="${escapeHtml(image)}" data-fallback-src="${escapeHtml(photoForCategory(item.danh_muc))}" alt="" class="h-12 w-12 rounded-lg object-cover" />
        <div><strong>${escapeHtml(item.ten)}</strong>
          <p class="text-xs text-stone-600">${escapeHtml(MENU_CATEGORIES[item.danh_muc] || item.danh_muc)} · ${item.gia === null ? "Chưa nhập giá" : `$${Number(item.gia).toFixed(2)}`} · ${item.con_hang ? "Còn hàng" : "Hết hàng"}</p>
        </div>
      </div>
      <div class="mt-3 flex gap-2">
        <button type="button" data-duplicate-choice="delete" data-id="${escapeHtml(item.id)}" class="btn-outline px-3 py-1.5 text-xs text-rose-700">Xóa món trùng</button>
        <button type="button" data-duplicate-choice="keep" data-id="${escapeHtml(item.id)}" class="btn-primary px-3 py-1.5 text-xs">Giữ cả hai</button>
      </div>
    </article>`;
  }).join("");
  duplicateDialog.showModal();
}

function withMenuSaveTimeout(operation, step) {
  let timeoutId;
  const timeout = new Promise((resolve, reject) => {
    timeoutId = window.setTimeout(
      () => reject(new Error(`${step} vượt quá ${MENU_SAVE_TIMEOUT_MS / 1000} giây. Kiểm tra kết nối rồi thử lại.`)),
      MENU_SAVE_TIMEOUT_MS
    );
  });
  return Promise.race([operation, timeout]).finally(() => window.clearTimeout(timeoutId));
}

async function commitMenuItem(item) {
  const errors = validateMenuItem(item);
  if (errors.length) throw new Error(errors.join(" "));

  const originalItem = editingItem;
  const imageFile = byId("itemFile").files[0] || null;
  const urlInput = byId("itemImage").value.trim();
  const shouldClearImage = clearImageRequested;
  let imageValue = item.anh;
  let imageSource = item.anh_nguon;
  const extraImages = item.anh_phu.map(safeImageUrl);
  if (extraImages.some((url) => !url)) throw new Error("Ảnh phụ chỉ nhận đường dẫn assets hợp lệ hoặc URL HTTPS.");
  await Promise.all(extraImages.filter((url) => url.startsWith("https://")).map(verifyImageUrl));

  if (imageFile) {
    if (!MENU_IMAGE_TYPES.includes(imageFile.type)) throw new Error("Ảnh chỉ nhận JPG, PNG hoặc WebP.");
    if (imageFile.size > MAX_SOURCE_IMAGE_BYTES) throw new Error("Ảnh gốc không được vượt quá 20 MB.");
    if (preparedItemImageFile !== imageFile || !isSafeEmbeddedImage(imagePreviewUrl)) {
      throw new Error("Ảnh vẫn đang được tối ưu hoặc không hợp lệ. Chờ xử lý xong rồi thử lại.");
    }
    imageValue = imagePreviewUrl;
    imageSource = "file";
  } else if (urlInput) {
    const safeUrl = safeImageUrl(urlInput);
    if (!safeUrl || isSafeEmbeddedImage(safeUrl)) {
      throw new Error("Ảnh cần là đường dẫn trong assets hoặc URL HTTPS hợp lệ.");
    }
    await verifyImageUrl(safeUrl);
    imageValue = safeUrl;
    imageSource = "link";
  } else if (shouldClearImage) {
    imageValue = "";
    imageSource = "";
  } else if (!originalItem) {
    imageValue = "";
    imageSource = "";
  }

  const saved = createMenuItem({ ...item, anh: imageValue, anh_nguon: imageSource });
  const errorsAfterImage = validateMenuItem(saved);
  if (errorsAfterImage.length) throw new Error(errorsAfterImage.join(" "));

  const itemRef = doc(db, "menu_items", saved.id);
  const payload = {
    ...saved,
    ngay_tao: originalItem?.ngay_tao || serverTimestamp(),
    ngay_sua: serverTimestamp()
  };
  const isEdit = Boolean(originalItem);
  await withMenuSaveTimeout(setDoc(itemRef, payload), "Lưu món vào Firestore");
  menuItems = [...menuItems.filter((existing) => existing.id !== saved.id), saved]
    .sort((left, right) => left.thu_tu - right.thu_tu || left.ten.localeCompare(right.ten, "vi"));
  renderMenu();
  return { isEdit };
}

async function saveMenuItem(item) {
  if (isSavingMenuItem) return;
  isSavingMenuItem = true;
  const dialogSession = itemDialogSession;
  const saveButton = byId("saveItemBtn");
  saveButton.disabled = true;
  saveButton.textContent = "Đang lưu…";
  try {
    const { isEdit } = await commitMenuItem(item);
    if (itemDialogSession === dialogSession) closeItemDialog();
    showMessage(isEdit ? "Đã cập nhật món." : "Đã thêm món.");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (itemDialogSession === dialogSession) {
      byId("itemFormError").textContent = `Không thể lưu món: ${message}`;
      byId("itemFormError").classList.remove("hidden");
      if (!itemDialog.open) itemDialog.showModal();
    } else {
      showError(`Không thể lưu món: ${message}`);
    }
  } finally {
    isSavingMenuItem = false;
    saveButton.disabled = false;
    saveButton.textContent = "Lưu món";
  }
}

async function saveStoreBrand(event) {
  event.preventDefault();
  if (isSavingStoreBrand) return;
  if (isPreparingStoreLogo) {
    setStoreBrandMessage("Đợi xử lý ảnh logo hoàn tất rồi hãy lưu.", true);
    return;
  }
  const name = byId("storeNameInput").value.trim();
  const file = byId("storeLogoFile").files[0] || null;
  const fileDataUrl = storeLogoPreviewUrl;
  const logoPath = byId("storeLogoPath").value.trim();
  if (!name || name.length > 80) {
    setStoreBrandMessage("Tên tiệm cần có từ 1 đến 80 ký tự.", true);
    byId("storeNameInput").focus();
    return;
  }
  if (file && !MENU_IMAGE_TYPES.includes(file.type)) {
    setStoreBrandMessage("Logo chỉ nhận ảnh JPG, PNG hoặc WebP.", true);
    return;
  }
  if (file && file.size > MAX_SOURCE_IMAGE_BYTES) {
    setStoreBrandMessage("Ảnh logo gốc không được vượt quá 20 MB.", true);
    return;
  }

  const saveButton = byId("saveStoreBrandBtn");
  const dialogSession = storeBrandDialogSession;
  isSavingStoreBrand = true;
  saveButton.disabled = true;
  saveButton.textContent = "Đang lưu…";
  setStoreBrandMessage("");
  try {
    let logoUrl = storeBrand.logoUrl;
    if (file) {
      if (preparedStoreLogoFile !== file || !isSafeEmbeddedImage(fileDataUrl)) {
        throw new Error("Logo vẫn đang được tối ưu hoặc không hợp lệ. Chờ xử lý xong rồi thử lại.");
      }
      logoUrl = fileDataUrl;
    } else if (logoPath) {
      logoUrl = safeImageUrl(logoPath);
      if (!logoUrl || isSafeEmbeddedImage(logoUrl)) {
        throw new Error("Logo cần là đường dẫn trong assets hoặc URL HTTPS hợp lệ.");
      }
      if (logoUrl !== storeBrand.logoUrl) await verifyImageUrl(logoUrl);
    } else if (clearStoreLogoRequested) {
      logoUrl = "";
    }

    await withMenuSaveTimeout(setDoc(storefrontSettingsRef, {
      name,
      logoUrl,
      updatedAt: serverTimestamp()
    }), "Lưu nhận diện cửa hàng");

    storeBrandFormDirty = false;
    clearStoreLogoRequested = false;
    byId("storeLogoFile").value = "";
    storeLogoPreviewUrl = "";
    preparedStoreLogoFile = null;
    renderStoreBrand({ name, logoUrl }, true);
    showMessage("Nhận diện cửa hàng đã được cập nhật.");
    if (storeBrandDialogSession === dialogSession) closeStoreBrandDialog();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    setStoreBrandMessage(`Không thể lưu nhận diện cửa hàng: ${message}`, true);
    showError(`Không thể lưu nhận diện cửa hàng: ${message}`);
  } finally {
    isSavingStoreBrand = false;
    saveButton.disabled = false;
    saveButton.textContent = "Lưu nhận diện cửa hàng";
  }
}

byId("storeBrandSettings").addEventListener("click", (event) => {
  event.preventDefault();
  openStoreBrandDialog();
});
byId("closeStoreBrandDialog").addEventListener("click", closeStoreBrandDialog);
byId("cancelStoreBrandBtn").addEventListener("click", closeStoreBrandDialog);
storeBrandDialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  closeStoreBrandDialog();
});
storeBrandDialog.addEventListener("click", (event) => {
  if (event.target === storeBrandDialog) closeStoreBrandDialog();
});
byId("storeBrandForm").addEventListener("submit", saveStoreBrand);
byId("storeNameInput").addEventListener("input", () => {
  storeBrandFormDirty = true;
  setStoreBrandMessage("");
});
byId("storeLogoPath").addEventListener("input", (event) => {
  const source = event.target.value.trim();
  storeBrandFormDirty = true;
  clearStoreLogoRequested = !source;
  storeLogoProcessToken += 1;
  isPreparingStoreLogo = false;
  preparedStoreLogoFile = null;
  storeLogoPreviewUrl = "";
  byId("storeLogoFile").value = "";
  if (!source) renderStoreLogoPreview("");
  const saveButton = byId("saveStoreBrandBtn");
  saveButton.disabled = false;
  saveButton.textContent = "Lưu nhận diện cửa hàng";
  setStoreBrandMessage("");
});
byId("storeLogoPath").addEventListener("change", async (event) => {
  const source = event.target.value.trim();
  if (!source) return;
  const safeSource = safeImageUrl(source);
  if (!safeSource || isSafeEmbeddedImage(safeSource)) {
    setStoreBrandMessage("Logo cần là đường dẫn trong assets hoặc URL HTTPS hợp lệ.", true);
    return;
  }
  try {
    await verifyImageUrl(safeSource);
    if (byId("storeLogoPath").value.trim() === source) renderStoreLogoPreview(safeSource);
  } catch (error) {
    setStoreBrandMessage(`Không thể xem trước logo: ${error.message}`, true);
  }
});
byId("storeLogoFile").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  if (!MENU_IMAGE_TYPES.includes(file.type)) {
    event.target.value = "";
    setStoreBrandMessage("Logo chỉ nhận ảnh JPG, PNG hoặc WebP.", true);
    return;
  }
  if (file.size > MAX_SOURCE_IMAGE_BYTES) {
    event.target.value = "";
    setStoreBrandMessage("Ảnh logo gốc không được vượt quá 20 MB.", true);
    return;
  }
  const processToken = ++storeLogoProcessToken;
  isPreparingStoreLogo = true;
  preparedStoreLogoFile = null;
  storeLogoPreviewUrl = "";
  storeBrandFormDirty = true;
  clearStoreLogoRequested = false;
  byId("storeLogoPath").value = "";
  const saveButton = byId("saveStoreBrandBtn");
  saveButton.disabled = true;
  saveButton.textContent = "Đang tối ưu logo…";
  setStoreBrandMessage("Đang thu nhỏ logo và giữ độ trong suốt nếu có.");
  try {
    const dataUrl = await compressImage(file);
    if (processToken !== storeLogoProcessToken || byId("storeLogoFile").files[0] !== file) return;
    storeLogoPreviewUrl = dataUrl;
    preparedStoreLogoFile = file;
    renderStoreLogoPreview(dataUrl);
    setStoreBrandMessage("Logo đã được tối ưu và sẵn sàng lưu.");
  } catch (error) {
    if (processToken !== storeLogoProcessToken) return;
    event.target.value = "";
    renderStoreLogoPreview("");
    setStoreBrandMessage(`Không thể tối ưu logo: ${error.message}`, true);
  } finally {
    if (processToken === storeLogoProcessToken) {
      isPreparingStoreLogo = false;
      saveButton.disabled = false;
      saveButton.textContent = "Lưu nhận diện cửa hàng";
    }
  }
});
byId("clearStoreLogoBtn").addEventListener("click", () => {
  storeLogoProcessToken += 1;
  isPreparingStoreLogo = false;
  byId("storeLogoFile").value = "";
  byId("storeLogoPath").value = "";
  storeLogoPreviewUrl = "";
  preparedStoreLogoFile = null;
  clearStoreLogoRequested = true;
  storeBrandFormDirty = true;
  renderStoreLogoPreview("");
  const saveButton = byId("saveStoreBrandBtn");
  saveButton.disabled = false;
  saveButton.textContent = "Lưu nhận diện cửa hàng";
  setStoreBrandMessage("");
});

byId("menuItemForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (isSavingMenuItem) return;
  if (isPreparingItemImage) {
    byId("itemFormError").textContent = "Đợi tối ưu ảnh hoàn tất rồi hãy lưu món.";
    byId("itemFormError").classList.remove("hidden");
    return;
  }
  clearError();
  const form = byId("menuItemForm");
  const firstInvalidField = form.querySelector(":invalid");
  if (!form.reportValidity()) {
    byId("itemFormError").textContent = firstInvalidField?.validationMessage || "Vui lòng kiểm tra các trường bắt buộc.";
    byId("itemFormError").classList.remove("hidden");
    firstInvalidField?.focus();
    return;
  }
  if (renderItemLabelValidation().length) {
    byId("itemFormError").textContent = "Hãy sửa các nhãn không hợp lệ trước khi lưu.";
    byId("itemFormError").classList.remove("hidden");
    byId("itemLabels").focus();
    return;
  }
  const item = readFormItem();
  const errors = validateMenuItem(item);
  if (errors.length) {
    byId("itemFormError").textContent = errors.join(" ");
    byId("itemFormError").classList.remove("hidden");
    return;
  }

  const duplicates = findDuplicates(item);
  if (duplicates.length) {
    pendingDuplicate = { item, remaining: new Set(duplicates.map((candidate) => candidate.id)) };
    itemDialog.close();
    renderDuplicateCandidates(duplicates, `“${item.ten}” có tên giống hoặc gần giống món đã có. Hãy chọn cách xử lý từng kết quả.`);
    return;
  }
  await saveMenuItem(item);
});

function getCanvasBlob(canvas, quality, type = "image/webp") {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timeoutId = window.setTimeout(() => {
      settled = true;
      reject(new Error("Tối ưu ảnh vượt quá thời gian chờ. Hãy thử ảnh nhỏ hơn."));
    }, IMAGE_PROCESS_TIMEOUT_MS);
    try {
      canvas.toBlob((blob) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeoutId);
        if (!blob) {
          reject(new Error("Không thể xử lý ảnh trong trình duyệt."));
        } else if (!MENU_IMAGE_TYPES.includes(blob.type)) {
          reject(new Error("Trình duyệt tạo ra định dạng ảnh không được hỗ trợ."));
        } else {
          resolve(blob);
        }
      }, type, quality);
    } catch (error) {
      window.clearTimeout(timeoutId);
      reject(error);
    }
  });
}

function createImageBitmapWithTimeout(file) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timeoutId = window.setTimeout(() => {
      settled = true;
      reject(new Error("Đọc ảnh vượt quá thời gian chờ. Hãy thử một ảnh nhỏ hơn."));
    }, IMAGE_PROCESS_TIMEOUT_MS);
    let bitmapPromise;
    try {
      bitmapPromise = createImageBitmap(file);
    } catch (error) {
      settled = true;
      window.clearTimeout(timeoutId);
      reject(error);
      return;
    }
    bitmapPromise.then((bitmap) => {
      if (settled) {
        bitmap.close();
        return;
      }
      settled = true;
      window.clearTimeout(timeoutId);
      resolve(bitmap);
    }, (error) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      reject(new Error(`Không thể đọc ảnh: ${error.message || error}`));
    });
  });
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const timeoutId = window.setTimeout(() => {
      reader.abort();
      reject(new Error("Chuyển ảnh sang định dạng lưu trữ vượt quá thời gian chờ."));
    }, IMAGE_PROCESS_TIMEOUT_MS);
    reader.onload = () => {
      window.clearTimeout(timeoutId);
      resolve(typeof reader.result === "string" ? reader.result : "");
    };
    reader.onerror = () => {
      window.clearTimeout(timeoutId);
      reject(new Error("Không thể đọc ảnh đã tối ưu."));
    };
    reader.onabort = () => {
      window.clearTimeout(timeoutId);
      reject(new Error("Đã dừng xử lý ảnh."));
    };
    reader.readAsDataURL(blob);
  });
}

function withImageProcessingTimeout(operation) {
  let timeoutId;
  const timeout = new Promise((resolve, reject) => {
    timeoutId = window.setTimeout(
      () => reject(new Error("Tối ưu ảnh vượt quá thời gian chờ. Hãy thử ảnh nhỏ hơn.")),
      IMAGE_PROCESS_TIMEOUT_MS
    );
  });
  return Promise.race([operation, timeout]).finally(() => window.clearTimeout(timeoutId));
}

function compressImage(file) {
  return withImageProcessingTimeout(compressImageInBrowser(file));
}

async function compressImageInBrowser(file) {
  if (typeof createImageBitmap !== "function") {
    throw new Error("Trình duyệt này không hỗ trợ xử lý ảnh. Hãy thử trình duyệt mới hơn.");
  }
  const bitmap = await createImageBitmapWithTimeout(file);
  try {
    const maxDimensionScale = Math.min(1, 800 / Math.max(bitmap.width, bitmap.height));
    const preserveTransparency = file.type === "image/png" || file.type === "image/webp";
    for (const dimensionScale of [1, 0.84, 0.68, 0.52, 0.4, 0.3]) {
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * maxDimensionScale * dimensionScale));
      canvas.height = Math.max(1, Math.round(bitmap.height * maxDimensionScale * dimensionScale));
      const context = canvas.getContext("2d", { alpha: true });
      if (!context) throw new Error("Không thể khởi tạo bộ xử lý ảnh trong trình duyệt.");
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = "high";
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.82, 0.68, 0.54, 0.42, 0.32]) {
        let blob = await getCanvasBlob(canvas, quality, "image/webp");
        if (blob.type !== "image/webp") {
          const fallbackType = file.type === "image/webp" ? "image/png" : file.type;
          blob = await getCanvasBlob(canvas, quality, fallbackType);
        }
        if (preserveTransparency && blob.type === "image/jpeg") {
          throw new Error("Không thể giữ độ trong suốt của logo trong trình duyệt này.");
        }
        if (blob.size <= MAX_EMBEDDED_IMAGE_BYTES) {
          const dataUrl = await blobToDataUrl(blob);
          if (dataUrl && dataUrl.length <= MAX_EMBEDDED_IMAGE_DATA_URL_LENGTH) return dataUrl;
        }
        if (blob.type !== "image/webp") break;
      }
    }
  } finally {
    bitmap.close();
  }
  throw new Error("Ảnh vẫn quá lớn sau khi tối ưu. Hãy chọn ảnh đơn giản hơn hoặc có độ phân giải thấp hơn.");
}

function verifyImageUrl(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    const timeout = window.setTimeout(() => {
      image.src = "";
      reject(new Error("Quá thời gian chờ tải ảnh từ URL."));
    }, 10_000);
    image.onload = () => {
      window.clearTimeout(timeout);
      image.naturalWidth > 0 ? resolve() : reject(new Error("Đường dẫn không phải ảnh hợp lệ."));
    };
    image.onerror = () => {
      window.clearTimeout(timeout);
      reject(new Error("Không tải được ảnh từ URL; kiểm tra địa chỉ và quyền truy cập."));
    };
    image.src = url;
  });
}

byId("itemFile").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  const processToken = ++itemImageProcessToken;
  isPreparingItemImage = true;
  preparedItemImageFile = null;
  imagePreviewUrl = "";
  clearImageRequested = false;
  byId("itemImage").value = "";
  const saveButton = byId("saveItemBtn");
  saveButton.disabled = true;
  saveButton.textContent = "Đang tối ưu ảnh…";
  byId("imageWarning").textContent = "Đang thu nhỏ ảnh và chuẩn bị xem trước.";
  byId("imageWarning").classList.remove("hidden");
  byId("itemFormError").classList.add("hidden");
  try {
    if (!MENU_IMAGE_TYPES.includes(file.type)) throw new Error("Ảnh chỉ nhận JPG, PNG hoặc WebP.");
    if (file.size > MAX_SOURCE_IMAGE_BYTES) throw new Error("Ảnh gốc không được vượt quá 20 MB.");
    const dataUrl = await compressImage(file);
    if (processToken !== itemImageProcessToken || byId("itemFile").files[0] !== file) return;
    imagePreviewUrl = dataUrl;
    preparedItemImageFile = file;
    byId("imgPreviewBox").innerHTML = `<img src="${dataUrl}" alt="Xem trước ảnh món đã tối ưu" />`;
    byId("imageWarning").textContent = "Ảnh đã được thu nhỏ tối đa 800 px và tối ưu trong trình duyệt.";
    byId("imageWarning").classList.remove("hidden");
  } catch (error) {
    if (processToken !== itemImageProcessToken) return;
    event.target.value = "";
    preparedItemImageFile = null;
    imagePreviewUrl = "";
    byId("imgPreviewBox").innerHTML = "<span>Không thể sử dụng ảnh này</span>";
    byId("imageWarning").classList.add("hidden");
    byId("itemFormError").textContent = `Không thể tối ưu ảnh: ${error.message}`;
    byId("itemFormError").classList.remove("hidden");
  } finally {
    if (processToken === itemImageProcessToken) {
      isPreparingItemImage = false;
      saveButton.disabled = false;
      saveButton.textContent = "Lưu món";
    }
  }
});

byId("itemImage").addEventListener("change", async (event) => {
  const url = event.target.value.trim();
  if (!url) return;
  const safeUrl = safeImageUrl(url);
  if (!safeUrl || isSafeEmbeddedImage(safeUrl)) {
    byId("itemFormError").textContent = "Ảnh cần là đường dẫn trong assets hoặc URL HTTPS hợp lệ.";
    byId("itemFormError").classList.remove("hidden");
    return;
  }
  try {
    await verifyImageUrl(safeUrl);
    if (byId("itemImage").value.trim() !== url) return;
    byId("imgPreviewBox").innerHTML = `<img src="${escapeHtml(safeUrl)}" data-fallback-src="${escapeHtml(photoForCategory(byId("itemCategory").value))}" alt="Xem trước ảnh món" />`;
    byId("imageWarning").textContent = safeUrl.startsWith("https://")
      ? "Đang dùng URL trực tiếp; ảnh có thể biến mất nếu trang gốc thay đổi."
      : "Đang dùng ảnh từ đường dẫn assets cục bộ.";
    byId("imageWarning").classList.remove("hidden");
  } catch (error) {
    byId("itemFormError").textContent = error.message;
    byId("itemFormError").classList.remove("hidden");
  }
});

async function markDuplicatePairKept(item, other) {
  await updateDoc(doc(db, "menu_items", other.id), { trung_lap_bo_qua: arrayUnion(item.id) });
  item.trung_lap_bo_qua = [...new Set([...(item.trung_lap_bo_qua || []), other.id])];
}

async function handleDuplicateChoice(choice, otherId) {
  const other = menuItems.find((item) => item.id === otherId);
  if (!other) throw new Error("Món trùng không còn trong danh sách.");

  if (choice === "delete") {
    if (!window.confirm(`Đưa “${other.ten}” vào thùng rác? Món mới sẽ được giữ.`)) return false;
    await updateDoc(doc(db, "menu_items", otherId), {
      da_xoa: true,
      hien_thi: false,
      ngay_xoa: serverTimestamp(),
      ngay_sua: serverTimestamp()
    });
  } else if (pendingDuplicate) {
    await markDuplicatePairKept(pendingDuplicate.item, other);
  }

  if (!pendingDuplicate) {
    duplicateDialog.close();
    showMessage(choice === "keep" ? "Đã ghi nhớ cặp món được giữ." : "Đã chuyển món vào thùng rác.");
    return true;
  }

  pendingDuplicate.remaining.delete(otherId);
  if (pendingDuplicate.remaining.size === 0) {
    const item = pendingDuplicate.item;
    pendingDuplicate = null;
    duplicateDialog.close();
    await saveMenuItem(item);
    return;
  }
  const rest = [...pendingDuplicate.remaining].map((id) => menuItems.find((item) => item.id === id)).filter(Boolean);
  renderDuplicateCandidates(rest, "Còn món cần xử lý. Chọn Xóa món trùng hoặc Giữ cả hai cho từng kết quả.");
  return true;
}

byId("duplicateCandidates").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-duplicate-choice]");
  if (!button) return;
  button.disabled = true;
  try {
    const handled = await handleDuplicateChoice(button.dataset.duplicateChoice, button.dataset.id);
    if (!handled) button.disabled = false;
  } catch (error) {
    showError(`Không thể xử lý món trùng: ${error.message}`);
    button.disabled = false;
  }
});

byId("closeDuplicateDialog").addEventListener("click", () => {
  pendingDuplicate = null;
  byId("cancelDuplicateSave").textContent = "Hủy lưu món mới";
  duplicateDialog.close();
});
byId("cancelDuplicateSave").addEventListener("click", () => {
  pendingDuplicate = null;
  byId("cancelDuplicateSave").textContent = "Hủy lưu món mới";
  duplicateDialog.close();
});

function findAllDuplicatePairs() {
  const active = menuItems.filter((item) => !item.da_xoa);
  const pairs = [];
  for (let firstIndex = 0; firstIndex < active.length; firstIndex += 1) {
    for (let secondIndex = firstIndex + 1; secondIndex < active.length; secondIndex += 1) {
      const first = active[firstIndex];
      const second = active[secondIndex];
      if ((first.trung_lap_bo_qua || []).includes(second.id) ||
          (second.trung_lap_bo_qua || []).includes(first.id)) continue;
      if (menuNamesMatch(first, second)) {
        pairs.push([first, second]);
      }
    }
  }
  return pairs;
}

byId("checkDuplicatesBtn").addEventListener("click", () => {
  const pairs = findAllDuplicatePairs();
  if (!pairs.length) {
    showMessage("Không tìm thấy cặp món trùng hoặc gần giống.");
    return;
  }
  pendingDuplicate = null;
  byId("duplicateCandidates").innerHTML = pairs.map(([first, second]) => `
    <article class="rounded-xl border border-[#2C1E16]/15 p-3">
      <p class="font-semibold">${escapeHtml(first.ten)} <span class="text-amber-800">↔</span> ${escapeHtml(second.ten)}</p>
      <p class="text-xs text-stone-600">${escapeHtml(MENU_CATEGORIES[first.danh_muc] || first.danh_muc)} · ${escapeHtml(MENU_CATEGORIES[second.danh_muc] || second.danh_muc)}</p>
      <div class="mt-3 flex gap-2">
        <button type="button" data-global-duplicate="delete" data-first="${escapeHtml(first.id)}" data-second="${escapeHtml(second.id)}" class="btn-outline px-3 py-1.5 text-xs text-rose-700">Xóa món...</button>
        <button type="button" data-global-duplicate="keep" data-first="${escapeHtml(first.id)}" data-second="${escapeHtml(second.id)}" class="btn-primary px-3 py-1.5 text-xs">Giữ cả hai</button>
      </div>
    </article>`).join("");
  byId("duplicateIntro").textContent = `Tìm thấy ${pairs.length} cặp cần kiểm tra.`;
  duplicateDialog.showModal();
});

byId("duplicateCandidates").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-global-duplicate]");
  if (!button) return;
  const first = menuItems.find((item) => item.id === button.dataset.first);
  const second = menuItems.find((item) => item.id === button.dataset.second);
  if (!first || !second) return;
  try {
    if (button.dataset.globalDuplicate === "keep") {
      await updateDoc(doc(db, "menu_items", first.id), { trung_lap_bo_qua: arrayUnion(second.id) });
      await updateDoc(doc(db, "menu_items", second.id), { trung_lap_bo_qua: arrayUnion(first.id) });
      showMessage("Đã ghi nhớ cặp món được giữ.");
    } else {
      const remove = window.prompt(`Nhập 1 để đưa “${first.ten}” vào thùng rác hoặc 2 để đưa “${second.ten}” vào thùng rác.`);
      const target = remove === "1" ? first : remove === "2" ? second : null;
      if (!target) return;
      if (!window.confirm(`Đưa “${target.ten}” vào thùng rác?`)) return;
      await updateDoc(doc(db, "menu_items", target.id), {
        da_xoa: true,
        hien_thi: false,
        ngay_xoa: serverTimestamp(),
        ngay_sua: serverTimestamp()
      });
      showMessage("Đã chuyển món vào thùng rác.");
    }
    button.closest("article").remove();
    if (!byId("duplicateCandidates").children.length) duplicateDialog.close();
  } catch (error) {
    showError(`Không thể xử lý món trùng: ${error.message}`);
  }
});

menuTable.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const item = menuItems.find((candidate) => candidate.id === button.dataset.id);
  if (!item) return;
  try {
    if (button.dataset.action === "edit") openItemDialog(item);
    if (button.dataset.action === "stock") {
      await updateDoc(doc(db, "menu_items", item.id), { con_hang: !item.con_hang, ngay_sua: serverTimestamp() });
    }
    if (button.dataset.action === "delete" && window.confirm(`Đưa “${item.ten}” vào thùng rác?`)) {
      await updateDoc(doc(db, "menu_items", item.id), {
        da_xoa: true, hien_thi: false, ngay_xoa: serverTimestamp(), ngay_sua: serverTimestamp()
      });
      selectedIds.delete(item.id);
      showMessage("Đã chuyển món vào thùng rác.");
    }
    if (button.dataset.action === "restore") {
      await updateDoc(doc(db, "menu_items", item.id), { da_xoa: false, ngay_xoa: null, ngay_sua: serverTimestamp() });
      showMessage("Đã khôi phục món.");
    }
  } catch (error) {
    showError(`Không thể cập nhật món: ${error.message}`);
  }
});

async function writeBulkUpdates(updates, actionName) {
  const targets = menuItems.filter((item) => selectedIds.has(item.id));
  if (!targets.length) return;
  for (let offset = 0; offset < targets.length; offset += 450) {
    const batch = writeBatch(db);
    targets.slice(offset, offset + 450).forEach((item) => {
      batch.update(doc(db, "menu_items", item.id), { ...updates(item), ngay_sua: serverTimestamp() });
    });
    await batch.commit();
  }
  selectedIds.clear();
  showMessage(actionName);
}

byId("bulkToolbar").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-bulk]");
  if (!button) return;
  const action = button.dataset.bulk;
  try {
    if (action === "clear") selectedIds.clear();
    else if (action === "show") {
      const notReady = menuItems
        .filter((item) => selectedIds.has(item.id))
        .map((item) => {
          const reasons = validateMenuItem(createMenuItem({ ...item, hien_thi: true }));
          return reasons.length ? { item, reasons } : null;
        })
        .filter(Boolean);
      if (notReady.length) {
        const details = notReady.map(({ item, reasons }) => `• ${item.ten}: ${reasons.join(" ")}`).join("\n");
        throw new Error(`Chưa thể hiển thị các món sau:\n${details}`);
      }
      await writeBulkUpdates(() => ({ hien_thi: true }), "Đã bật hiển thị cho các món được chọn.");
    }
    else if (action === "hide") await writeBulkUpdates(() => ({ hien_thi: false }), "Đã ẩn các món được chọn.");
    else if (action === "available") await writeBulkUpdates(() => ({ con_hang: true }), "Đã đánh dấu còn hàng.");
    else if (action === "unavailable") await writeBulkUpdates(() => ({ con_hang: false }), "Đã đánh dấu hết hàng.");
    else if (action === "apply-category") {
      const category = byId("bulkCategory").value;
      if (!category) return;
      await writeBulkUpdates(() => ({ danh_muc: category }), "Đã đổi danh mục.");
      byId("bulkCategory").value = "";
    } else if (action === "add-label" || action === "remove-label") {
      const label = byId("bulkLabel").value;
      if (!label) return;
      await writeBulkUpdates((item) => ({
        nhan: action === "add-label"
          ? [...new Set([...(item.nhan || []), label])]
          : (item.nhan || []).filter((entry) => entry !== label)
      }), action === "add-label" ? "Đã gán nhãn." : "Đã gỡ nhãn.");
      byId("bulkLabel").value = "";
    } else if (action === "adjust-price") {
      const raw = window.prompt("Nhập điều chỉnh giá: 10% hoặc -0.50 (USD cố định).");
      if (raw === null) return;
      const percent = raw.trim().endsWith("%");
      const amount = Number(percent ? raw.trim().slice(0, -1) : raw);
      if (!Number.isFinite(amount)) throw new Error("Giá trị điều chỉnh không hợp lệ.");
      const valued = menuItems.filter((item) => selectedIds.has(item.id) && item.gia !== null);
      if (!valued.length) throw new Error("Không có món nào trong lựa chọn đã có giá.");
      const promoConflicts = valued.filter((item) => {
        const nextPrice = Math.round(Math.max(0, percent ? item.gia * (1 + amount / 100) : item.gia + amount) * 100) / 100;
        return item.gia_khuyen_mai !== null && item.gia_khuyen_mai > nextPrice;
      });
      if (promoConflicts.length) {
        throw new Error(`Giá khuyến mãi đang cao hơn giá mới của: ${promoConflicts.map((item) => item.ten).join(", ")}. Hãy sửa giá khuyến mãi trước.`);
      }
      const preview = valued.slice(0, 3).map((item) => {
        const price = percent ? item.gia * (1 + amount / 100) : item.gia + amount;
        return `${item.ten}: $${Number(item.gia).toFixed(2)} → $${Math.max(0, price).toFixed(2)}`;
      }).join("\n");
      if (!window.confirm(`Xem trước ${Math.min(3, valued.length)} / ${valued.length} món:\n${preview}\n\nÁp dụng thay đổi cho các món có giá?`)) return;
      await writeBulkUpdates((item) => item.gia === null ? {} : ({
        gia: Math.round(Math.max(0, percent ? item.gia * (1 + amount / 100) : item.gia + amount) * 100) / 100
      }), "Đã điều chỉnh giá.");
    } else if (action === "delete") {
      const targets = menuItems.filter((item) => selectedIds.has(item.id) && !item.da_xoa);
      if (!targets.length) return;
      const list = targets.map((item) => `• ${item.ten}`).join("\n");
      if (!window.confirm(`Đưa ${targets.length} món vào thùng rác?\n\n${list}`)) return;
      await writeBulkUpdates(() => ({ da_xoa: true, hien_thi: false, ngay_xoa: serverTimestamp() }), `Đã chuyển ${targets.length} món vào thùng rác.`);
    } else if (action === "restore") {
      await writeBulkUpdates(() => ({ da_xoa: false, ngay_xoa: null }), "Đã khôi phục các món.");
    }
    renderMenu();
  } catch (error) {
    showError(`Thao tác hàng loạt thất bại: ${error.message}`);
  }
});

byId("bulkCategory").addEventListener("change", async (event) => {
  if (!event.target.value) return;
  try {
    await writeBulkUpdates(() => ({ danh_muc: event.target.value }), "Đã đổi danh mục.");
    event.target.value = "";
    renderMenu();
  } catch (error) {
    showError(`Không thể đổi danh mục: ${error.message}`);
  }
});

function renderStaff(accounts) {
  byId("staffList").innerHTML = accounts
    .sort((left, right) => left.email.localeCompare(right.email))
    .map((staff) => `<div class="flex flex-wrap items-center justify-between gap-3 py-3">
      <div><strong class="text-sm">${escapeHtml(staff.email)}</strong>
        <p class="text-xs text-stone-500">${roleLabel(staff.role)} · ${staff.active ? "Đang hoạt động" : "Đã khóa"}</p></div>
      ${staff.role === "owner" ? '<span class="text-xs font-semibold text-[#46533B]">Chủ tiệm</span>' : `<div class="flex flex-wrap gap-2">
        <select data-staff-role="${escapeHtml(staff.email)}" class="admin-input w-36 py-1 text-xs">
          ${["manager", "staff", "shipper"].map((role) => `<option value="${role}" ${staff.role === role ? "selected" : ""}>${roleLabel(role)}</option>`).join("")}
        </select>
        <button type="button" data-staff-action="toggle" data-email="${escapeHtml(staff.email)}" class="btn-outline px-3 py-1 text-xs">${staff.active ? "Khóa" : "Mở khóa"}</button>
        <button type="button" data-staff-action="delete" data-email="${escapeHtml(staff.email)}" class="btn-outline px-3 py-1 text-xs text-rose-700">Gỡ quyền</button>
      </div>`}
    </div>`).join("");
}

byId("staffForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const email = byId("staffEmail").value.trim().toLowerCase();
  const role = byId("staffRole").value;
  if (!email || !["manager", "staff", "shipper"].includes(role)) return;
  try {
    await setDoc(doc(db, "staff", email), {
      email,
      displayName: "",
      role,
      active: true,
      createdAt: serverTimestamp()
    });
    event.target.reset();
    showMessage(`Đã cấp quyền ${roleLabel(role)} cho ${email}.`);
  } catch (error) {
    showError(`Không thể cấp quyền: ${error.message}`);
  }
});

byId("staffList").addEventListener("change", async (event) => {
  const email = event.target.dataset.staffRole;
  if (!email) return;
  try {
    await updateDoc(doc(db, "staff", email), { role: event.target.value, updatedAt: serverTimestamp() });
    showMessage(`Đã cập nhật quyền cho ${email}.`);
  } catch (error) {
    showError(`Không thể cập nhật vai trò: ${error.message}`);
  }
});

byId("staffList").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-staff-action]");
  if (!button) return;
  const email = button.dataset.email;
  try {
    if (button.dataset.staffAction === "toggle") {
      const snapshot = await getDoc(doc(db, "staff", email));
      if (!snapshot.exists()) throw new Error("Không tìm thấy tài khoản.");
      await updateDoc(doc(db, "staff", email), { active: !snapshot.data().active, updatedAt: serverTimestamp() });
      showMessage(`${snapshot.data().active ? "Đã khóa" : "Đã mở khóa"} ${email}.`);
    } else if (button.dataset.staffAction === "delete" && window.confirm(`Gỡ quyền truy cập của ${email}?`)) {
      await deleteDoc(doc(db, "staff", email));
      showMessage(`Đã gỡ quyền của ${email}.`);
    }
  } catch (error) {
    showError(`Không thể cập nhật tài khoản: ${error.message}`);
  }
});

byId("itemImage").addEventListener("input", () => {
  const source = byId("itemImage").value.trim();
  if (source) {
    itemImageProcessToken += 1;
    isPreparingItemImage = false;
    preparedItemImageFile = null;
    imagePreviewUrl = "";
    clearImageRequested = false;
    byId("itemFile").value = "";
    byId("saveItemBtn").disabled = false;
    byId("saveItemBtn").textContent = "Lưu món";
  }
  const warning = byId("imageWarning");
  if (!byId("itemImage").value.trim()) warning.classList.add("hidden");
});

