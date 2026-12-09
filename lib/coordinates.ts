/**
 * Reads an exact delivery location from what a cashier is sent or copies: plain coordinates, a Google
 * Maps link, or degrees-minutes-seconds as Google Maps sometimes shows them. Kept pure so it can be
 * tested.
 *
 * Kenya sits around 5°S–5°N and 34°E–42°E, so coordinates typed longitude first ("37.01, -1.09") are
 * easy to recognise and are put back the right way round. A short maps.app.goo.gl link carries no
 * coordinates until it is opened, so it is reported as such instead of being guessed at.
 */
export type Coordinates = { latitude: number; longitude: number };
export type CoordinateResult = { ok: true; point: Coordinates; swapped: boolean } | { ok: false; reason: string };

const NUMBER = "[-+]?\\d{1,3}(?:\\.\\d+)?";

function inKenya(latitude: number, longitude: number) {
  return latitude >= -5.5 && latitude <= 5.5 && longitude >= 33.5 && longitude <= 42.5;
}

function valid(latitude: number, longitude: number) {
  return Number.isFinite(latitude) && Number.isFinite(longitude) && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180;
}

function settle(first: number, second: number): CoordinateResult {
  if (!valid(first, second) && !valid(second, first)) return { ok: false, reason: "Those numbers are not a location. Use latitude, longitude, for example -1.0956, 37.0144." };
  // Typed longitude first: the other way round lands in Kenya, so that is what was meant.
  if (!inKenya(first, second) && inKenya(second, first)) return { ok: true, point: round(second, first), swapped: true };
  if (!valid(first, second)) return { ok: false, reason: "Those numbers are not a location. Use latitude, longitude, for example -1.0956, 37.0144." };
  return { ok: true, point: round(first, second), swapped: false };
}

/** Seven decimal places, about a centimetre: what the order stores. */
function round(latitude: number, longitude: number): Coordinates {
  return { latitude: Number(latitude.toFixed(7)), longitude: Number(longitude.toFixed(7)) };
}

/** 1°05'44.2"S 37°00'51.8"E, as Google Maps shows a dropped pin. */
function degreesMinutesSeconds(text: string): CoordinateResult | null {
  const part = String.raw`(\d{1,3})\s*°\s*(\d{1,2})\s*['′]\s*(\d{1,2}(?:\.\d+)?)\s*(?:["″]|'')?\s*([NSEW])`;
  const match = new RegExp(`${part}[\\s,]+${part}`, "i").exec(text);
  if (!match) return null;
  const toDecimal = (degrees: string, minutes: string, seconds: string, hemisphere: string) => {
    const value = Number(degrees) + Number(minutes) / 60 + Number(seconds) / 3600;
    return /[SW]/i.test(hemisphere) ? -value : value;
  };
  const first = { value: toDecimal(match[1], match[2], match[3], match[4]), latitudeLike: /[NS]/i.test(match[4]) };
  const second = { value: toDecimal(match[5], match[6], match[7], match[8]), latitudeLike: /[NS]/i.test(match[8]) };
  // The letters say which is which, whatever the order.
  const [latitude, longitude] = first.latitudeLike ? [first.value, second.value] : [second.value, first.value];
  if (!valid(latitude, longitude)) return { ok: false, reason: "Those degrees are not a location." };
  return { ok: true, point: round(latitude, longitude), swapped: false };
}

export function parseCoordinates(input: string): CoordinateResult {
  const text = input.trim();
  if (!text) return { ok: false, reason: "Paste coordinates or a Google Maps link." };

  if (/maps\.app\.goo\.gl|goo\.gl\/maps/i.test(text)) {
    return { ok: false, reason: "A short Google Maps link does not include the coordinates. Open it, then copy the numbers shown for the pin (or the full link from the browser)." };
  }

  const dms = degreesMinutesSeconds(text);
  if (dms) return dms;

  // Google Maps links, most exact first: the place itself (!3d…!4d…), then a searched or shared point,
  // then the map's centre (@…).
  const patterns = [
    new RegExp(`!3d(${NUMBER})!4d(${NUMBER})`),
    new RegExp(`[?&](?:q|query|ll|destination|daddr)=(${NUMBER})(?:,|%2C)\\s*(${NUMBER})`, "i"),
    new RegExp(`@(${NUMBER}),(${NUMBER})`),
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match) return settle(Number(match[1]), Number(match[2]));
  }

  // Plain coordinates: two numbers separated by a comma or spaces, and nothing else.
  const plain = new RegExp(`^\\(?\\s*(${NUMBER})\\s*[,;\\s]\\s*(${NUMBER})\\s*\\)?$`).exec(text);
  if (plain) return settle(Number(plain[1]), Number(plain[2]));

  return { ok: false, reason: "That is not a location we can read. Paste numbers like -1.0956, 37.0144 or a full Google Maps link." };
}
