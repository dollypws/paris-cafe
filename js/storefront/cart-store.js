export const CART_STORAGE_KEY = "paris-cafe-cart-v1";
export const CART_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function isValidCartItem(item) {
  return Boolean(
    item &&
    typeof item.key === "string" &&
    typeof item.id === "string" &&
    typeof item.ten === "string" &&
    Number.isFinite(item.gia_don_vi) &&
    item.gia_don_vi >= 0 &&
    Number.isInteger(item.so_luong) &&
    item.so_luong > 0 &&
    Array.isArray(item.tuy_chon)
  );
}

export function readCart(storage, now = Date.now()) {
  const raw = storage.getItem(CART_STORAGE_KEY);
  if (!raw) return [];

  try {
    const saved = JSON.parse(raw);
    if (!saved || !Number.isFinite(saved.expiresAt) || saved.expiresAt <= now || !Array.isArray(saved.items)) {
      storage.removeItem(CART_STORAGE_KEY);
      return [];
    }
    return saved.items.filter(isValidCartItem);
  } catch {
    storage.removeItem(CART_STORAGE_KEY);
    return [];
  }
}

export function writeCart(items, storage, now = Date.now()) {
  storage.setItem(CART_STORAGE_KEY, JSON.stringify({
    items: items.filter(isValidCartItem),
    expiresAt: now + CART_TTL_MS
  }));
}

export function makeCartItem(product, options = [], note = "") {
  const normalizedOptions = [...new Set(options.map((option) => String(option).trim()).filter(Boolean))].sort();
  const itemNote = String(note).trim().slice(0, 200);
  const key = JSON.stringify([product.id, normalizedOptions, itemNote]);
  return {
    key,
    id: product.id,
    ten: product.ten,
    gia_don_vi: Number(product.gia),
    anh: product.anh || "",
    danh_muc: product.danh_muc || "",
    tuy_chon: normalizedOptions,
    so_luong: 1,
    ghi_chu: itemNote,
    giao_duoc: product.giao_duoc !== false
  };
}

export function addCartItem(items, newItem) {
  const existing = items.find((item) => item.key === newItem.key);
  if (existing) {
    return items.map((item) => item.key === newItem.key
      ? { ...item, so_luong: item.so_luong + 1 }
      : item);
  }
  return [...items, newItem];
}

export function cartSubtotal(items) {
  return items.reduce((sum, item) => sum + item.gia_don_vi * item.so_luong, 0);
}
