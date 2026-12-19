export const MENU_CATEGORIES = {
  pains: "Pains",
  viennoiserie: "Viennoiseries",
  patisserie: "Pâtisseries",
  boissons: "Boissons"
};

export const MENU_SOURCES = ["Pháp", "Anh"];
export const MENU_LABELS = ["Mới", "Best-seller", "Theo mùa", "Set"];
export const MENU_ALLERGENS = ["gluten", "sữa", "trứng", "hạt", "rượu"];
export const MENU_IMAGE_MAX_BYTES = 2 * 1024 * 1024;
export const MENU_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];

export function createMenuItem(values = {}) {
  return {
    id: values.id || "",
    ten: values.ten || "",
    ten_phu: values.ten_phu || "",
    nguon: values.nguon || "Pháp",
    danh_muc: values.danh_muc === "sale" ? "patisserie" : (values.danh_muc || "pains"),
    mo_ta: values.mo_ta || "",
    mo_ta_chi_tiet: values.mo_ta_chi_tiet || "",
    nguyen_lieu: values.nguyen_lieu || [],
    gia: values.gia ?? null,
    gia_khuyen_mai: values.gia_khuyen_mai ?? null,
    anh: values.anh || "",
    anh_phu: values.anh_phu || [],
    nhan: values.nhan || [],
    con_hang: values.con_hang ?? false,
    hien_thi: values.hien_thi ?? false,
    giao_duoc: values.giao_duoc ?? true,
    di_ung: values.di_ung || [],
    di_ung_da_xac_nhan: values.di_ung_da_xac_nhan ?? false,
    tuy_chon: values.tuy_chon || [],
    bao_quan: values.bao_quan || "",
    thu_tu: values.thu_tu ?? 0,
    mon_goi_y: values.mon_goi_y || [],
    ngay_tao: values.ngay_tao || null,
    ngay_sua: values.ngay_sua || null,
    anh_nguon: values.anh_nguon || "",
    trung_lap_bo_qua: values.trung_lap_bo_qua || [],
    da_xoa: values.da_xoa ?? false,
    ngay_xoa: values.ngay_xoa || null
  };
}

export function validateMenuItem(item) {
  const errors = [];
  if (!item.ten.trim()) errors.push("Vui lòng nhập tên món.");
  if (!item.mo_ta.trim()) errors.push("Vui lòng nhập mô tả ngắn.");
  if (!Object.hasOwn(MENU_CATEGORIES, item.danh_muc)) errors.push("Danh mục không hợp lệ.");
  if (!MENU_SOURCES.includes(item.nguon)) errors.push("Nguồn gốc không hợp lệ.");
  if (item.gia !== null && (!Number.isFinite(item.gia) || item.gia < 0 || Math.round(item.gia * 100) !== item.gia * 100)) {
    errors.push("Giá phải là số USD không âm, tối đa hai chữ số thập phân.");
  }
  if (item.gia_khuyen_mai !== null &&
      (!Number.isFinite(item.gia_khuyen_mai) || item.gia_khuyen_mai < 0 ||
       Math.round(item.gia_khuyen_mai * 100) !== item.gia_khuyen_mai * 100)) {
    errors.push("Giá khuyến mãi phải là số USD không âm, tối đa hai chữ số thập phân.");
  }
  if (item.gia !== null && item.gia_khuyen_mai !== null && item.gia_khuyen_mai > item.gia) {
    errors.push("Giá khuyến mãi không thể cao hơn giá gốc.");
  }
  const invalidLabels = [...new Set(item.nhan.filter((label) => !MENU_LABELS.includes(label)))];
  if (invalidLabels.length) {
    errors.push(`Nhãn không hợp lệ: ${invalidLabels.join(", ")}. Các nhãn được phép: ${MENU_LABELS.join(", ")}.`);
  }
  if (item.di_ung.some((allergen) => !MENU_ALLERGENS.includes(allergen))) errors.push("Có chất gây dị ứng không hợp lệ.");
  if (item.anh_phu.length > 3) errors.push("Mỗi món chỉ được có tối đa ba ảnh phụ.");
  if (item.hien_thi && item.gia === null) errors.push("Cần nhập giá trước khi hiển thị món.");
  if (item.hien_thi && !item.di_ung_da_xac_nhan) errors.push("Cần xác nhận thông tin dị ứng trước khi hiển thị món.");
  return errors;
}

export function normalizeMenuName(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("vi")
    .replace(/[^a-z0-9]/g, "");
}

export function editDistanceAtMostTwo(left, right) {
  if (left === right) return true;
  if (Math.abs(left.length - right.length) > 2) return false;
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    const current = [i];
    let rowMin = i;
    for (let j = 1; j <= right.length; j += 1) {
      current[j] = Math.min(
        current[j - 1] + 1,
        previous[j] + 1,
        previous[j - 1] + (left[i - 1] === right[j - 1] ? 0 : 1)
      );
      rowMin = Math.min(rowMin, current[j]);
    }
    if (rowMin > 2) return false;
    previous = current;
  }
  return previous[right.length] <= 2;
}
