import { BAKERY_PHOTOS } from "./data/photo-urls.js";

// Thực đơn mẫu phong cách tiệm bánh & cà phê.
export const SAMPLE_MENU = [
  {
    id: "sample-1",
    name: "Sourdough ngũ cốc (Plain)",
    subtitle: "Multigrain Sourdough",
    category: "bakery",
    price: 85000,
    badge: "Bestseller",
    image: BAKERY_PHOTOS.bread,
    description: "Bột ngũ cốc kraftkorn 40%, lên men tự nhiên, vỏ giòn rụm và ruột bánh mềm ẩm.",
    inStock: true
  },
  {
    id: "sample-2",
    name: "Sourdough hạt óc chó & Nam việt quất",
    subtitle: "Walnut & Cranberry Sourdough",
    category: "bakery",
    price: 115000,
    badge: "Signature",
    image: BAKERY_PHOTOS.bread,
    description: "Hạt óc chó rang thơm bùi kết hợp mứt nam việt quất chua ngọt hài hòa.",
    inStock: true
  },
  {
    id: "sample-3",
    name: "Danish phô mai nướng",
    subtitle: "Morning Pastry",
    category: "bakery",
    price: 58000,
    badge: "Morning Batch",
    image: BAKERY_PHOTOS.pastry,
    description: "Lớp ngàn lớp bơ thơm vàng ươm cùng phô mai béo ngậy, hợp ăn kèm cà phê sáng.",
    inStock: true
  },
  {
    id: "sample-4",
    name: "Croissant bơ Pháp",
    subtitle: "Classic French Croissant",
    category: "bakery",
    price: 49000,
    badge: "Fresh Baked",
    image: BAKERY_PHOTOS.croissant,
    description: "Cán bơ nhiều lớp chuẩn vị tiệm bánh, thơm ngậy, xốp nhẹ bên trong.",
    inStock: true
  },
  {
    id: "sample-5",
    name: "Iced Latte sữa tươi",
    subtitle: "Velvet Espresso Latte",
    category: "coffee",
    price: 55000,
    badge: "Popular",
    image: BAKERY_PHOTOS.coffee,
    description: "Espresso rang vừa hòa quyện sữa tươi mát lạnh, cân bằng vị cà phê và độ béo.",
    inStock: true
  },
  {
    id: "sample-6",
    name: "Matcha Latte đá",
    subtitle: "Ceremonial Green Tea Latte",
    category: "coffee",
    price: 62000,
    badge: "Olive Pick",
    image: BAKERY_PHOTOS.coffeeAndPastry,
    description: "Trà xanh thanh mát, hậu vị umami nhẹ nhàng, rất hợp dùng kèm bánh ngọt hoặc sourdough.",
    inStock: true
  },
  {
    id: "sample-7",
    name: "Cold Brew ủ lạnh 18 giờ",
    subtitle: "Slow Steeped Black Coffee",
    category: "coffee",
    price: 52000,
    badge: "Refreshing",
    image: BAKERY_PHOTOS.coffeeAndPastry,
    description: "Chiết xuất lạnh chậm 18 tiếng, ít đắng gắt, hương cacao và trái cây dịu nhẹ.",
    inStock: true
  }
];
