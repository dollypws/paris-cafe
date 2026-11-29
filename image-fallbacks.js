const FALLBACK_PHOTO =
  "https://images.unsplash.com/photo-1509440159596-0249088772ff?auto=format&fit=crop&w=1400&q=85";

document.addEventListener("error", (event) => {
  const image = event.target;
  if (!(image instanceof HTMLImageElement)) return;

  const currentSource = image.currentSrc || image.src;
  const categoryFallback = image.dataset.fallbackSrc;
  const level = Number(image.dataset.fallbackLevel || 0);

  if (level === 0 && categoryFallback && currentSource !== categoryFallback) {
    image.dataset.fallbackLevel = "1";
    image.src = categoryFallback;
    return;
  }

  if (level < 2 && currentSource !== FALLBACK_PHOTO) {
    image.dataset.fallbackLevel = "2";
    image.src = FALLBACK_PHOTO;
    return;
  }

  image.hidden = true;
}, true);
