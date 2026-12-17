export const STOREFRONT_CONFIG = {
  name: "paris-cafe",
  logoUrl: "",
  tagline: "Boulangerie, pâtisserie & coffee house",
  address: "18 Rue de Bretagne, Paris, France",
  phone: "03667676767",
  email: "ngtquyen209@gmail.com",
  zaloUrl: "https://zalo.me/03667676767",
  zaloQrImage: "./assets/images/zalo-qr.jpg",
  // Demo social URLs; replace with the official profiles before publishing.
  messengerUrl: "https://m.me/paris-cafe-demo",
  instagramUrl: "https://www.instagram.com/paris-cafe-demo",
  facebookUrl: "https://www.facebook.com/paris-cafe-demo",
  timeZone: "Europe/Paris",
  // Coordinates/addressQuery generate a Google map; embedUrl and directionsUrl can override them.
  map: {
    addressQuery: "18 Rue de Bretagne, Paris, France",
    latitude: 48.8634,
    longitude: 2.3617,
    zoom: 15,
    embedUrl: "",
    directionsUrl: ""
  },
  openingHours: [
    { dayOfWeek: 0, open: "06:00", close: "22:00" },
    { dayOfWeek: 1, open: "06:00", close: "22:00" },
    { dayOfWeek: 2, open: "06:00", close: "22:00" },
    { dayOfWeek: 3, open: "06:00", close: "22:00" },
    { dayOfWeek: 4, open: "06:00", close: "22:00" },
    { dayOfWeek: 5, open: "06:00", close: "22:00" },
    { dayOfWeek: 6, open: "06:00", close: "22:00" }
  ],
  closedDates: [],
  careers: {
    openings: [
      {
        title: "Barista",
        category: "Coffee & Bar",
        location: "Paris, France",
        employmentType: "Trao đổi khi ứng tuyển",
        description: "Chuẩn bị cà phê và đồ uống, đồng thời chăm sóc trải nghiệm của khách tại quầy.",
        keywords: ["barista", "coffee", "espresso", "cà phê"]
      },
      {
        title: "Pastry Chef / Baker",
        category: "Boulangerie & Pâtisserie",
        location: "Paris, France",
        employmentType: "Trao đổi khi ứng tuyển",
        description: "Tham gia chuẩn bị và làm bánh mì, viennoiseries cùng các món pâtisserie của tiệm.",
        keywords: ["baker", "pastry chef", "boulanger", "pâtisserie", "bánh"]
      },
      {
        title: "Cashier",
        category: "Service",
        location: "Paris, France",
        employmentType: "Trao đổi khi ứng tuyển",
        description: "Đón khách, hỗ trợ nhận đơn và xử lý thanh toán tại cửa hàng.",
        keywords: ["cashier", "caisse", "thu ngân", "service"]
      },
      {
        title: "Server",
        category: "Service",
        location: "Paris, France",
        employmentType: "Trao đổi khi ứng tuyển",
        description: "Phục vụ khách và phối hợp với đội ngũ quầy bar, bếp bánh.",
        keywords: ["server", "service", "waiter", "waitress", "phục vụ"]
      }
    ]
  },
  delivery: {
    enabled: true,
    feeUsd: 0,
    serviceAreaLabels: [],
    minimumOrderUsd: null
  },
  booking: {
    enabled: true,
    maxDaysAhead: null,
    maxGuests: 20,
    largePartyCallThreshold: null
  }
};
