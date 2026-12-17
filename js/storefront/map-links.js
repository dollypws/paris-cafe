function safeHttpsUrl(value) {
  if (!value) return "";
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.href : "";
  } catch {
    return "";
  }
}

function validCoordinates(map) {
  return Number.isFinite(map.latitude) && map.latitude >= -90 && map.latitude <= 90 &&
    Number.isFinite(map.longitude) && map.longitude >= -180 && map.longitude <= 180;
}

function safeEmbedUrl(value) {
  const safeUrl = safeHttpsUrl(value);
  if (!safeUrl) return "";
  const url = new URL(safeUrl);
  const host = url.hostname.toLowerCase();
  const isGoogleEmbed = (host === "google.com" || host.endsWith(".google.com")) &&
    (url.pathname.includes("/maps/embed") || url.searchParams.get("output") === "embed");
  const isOpenStreetMapEmbed = (host === "openstreetmap.org" || host.endsWith(".openstreetmap.org")) &&
    url.pathname.includes("/export/embed");
  return isGoogleEmbed || isOpenStreetMapEmbed ? url.href : "";
}

export function getStoreMapLinks(config) {
  const map = config.map || {};
  const address = String(map.addressQuery || config.address || "").trim();
  const hasCoordinates = validCoordinates(map);
  const destination = hasCoordinates ? `${map.latitude},${map.longitude}` : address;
  const customDirections = safeHttpsUrl(map.directionsUrl);
  const customEmbed = safeEmbedUrl(map.embedUrl);

  let directionsUrl = customDirections;
  if (!directionsUrl && destination) {
    const url = new URL("https://www.google.com/maps/dir/");
    url.searchParams.set("api", "1");
    url.searchParams.set("destination", destination);
    directionsUrl = url.href;
  }

  let embedUrl = customEmbed;
  if (!embedUrl && destination) {
    const zoom = Number.isInteger(map.zoom) && map.zoom >= 1 && map.zoom <= 21 ? map.zoom : 15;
    const url = new URL("https://www.google.com/maps");
    url.searchParams.set("q", destination);
    url.searchParams.set("z", String(zoom));
    url.searchParams.set("output", "embed");
    embedUrl = url.href;
  }

  return { embedUrl, directionsUrl };
}
