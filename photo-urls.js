export const BAKERY_PHOTOS = Object.freeze({
  bread: "./sample/food-image/savory-pastry.png",
  croissant: "./sample/food-image/fruit-croissant.png",
  pastry: "./sample/food-image/chocolate-cake-slice.png",
  coffee: "./sample/drink-images/bel-drink.png",
  cafe: "./sample/food-image/cookie-bag.png",
  coffeeAndPastry: "./sample/food-image/berry-tart.png"
});

export const MENU_CATEGORY_PHOTOS = Object.freeze({
  pains: BAKERY_PHOTOS.bread,
  viennoiserie: BAKERY_PHOTOS.croissant,
  patisserie: BAKERY_PHOTOS.pastry,
  sale: BAKERY_PHOTOS.cafe,
  boissons: BAKERY_PHOTOS.coffee
});

export const FALLBACK_PHOTO = BAKERY_PHOTOS.bread;

export function photoForCategory(category) {
  return MENU_CATEGORY_PHOTOS[category] || FALLBACK_PHOTO;
}
