import assert from "node:assert/strict";
import test from "node:test";
import { parseCoordinates } from "./coordinates.ts";

const point = (input: string) => {
  const result = parseCoordinates(input);
  assert.ok(result.ok, `${input} should be read: ${result.ok ? "" : result.reason}`);
  return result;
};

test("plain coordinates, with a comma, spaces or brackets", () => {
  for (const input of ["-1.0956, 37.0144", "-1.0956,37.0144", "-1.0956 37.0144", "(-1.0956, 37.0144)", "  -1.0956 ,  37.0144  "]) {
    assert.deepEqual(point(input).point, { latitude: -1.0956, longitude: 37.0144 }, input);
  }
});

test("coordinates typed longitude first are put back the right way round", () => {
  const result = point("37.0144, -1.0956");
  assert.deepEqual(result.point, { latitude: -1.0956, longitude: 37.0144 });
  assert.equal(result.swapped, true);
  assert.equal(point("-1.0956, 37.0144").swapped, false);
});

test("Google Maps links: a place, a shared point and the map centre", () => {
  assert.deepEqual(point("https://www.google.com/maps/place/Juja+City+Mall/@-1.1,37.0,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d-1.1045217!4d37.0137402").point, { latitude: -1.1045217, longitude: 37.0137402 }, "the place itself wins over the map centre");
  assert.deepEqual(point("https://maps.google.com/?q=-1.0956,37.0144").point, { latitude: -1.0956, longitude: 37.0144 });
  assert.deepEqual(point("https://www.google.com/maps/search/?api=1&query=-1.0956%2C37.0144").point, { latitude: -1.0956, longitude: 37.0144 });
  assert.deepEqual(point("https://www.google.com/maps/@-1.0956,37.0144,15z").point, { latitude: -1.0956, longitude: 37.0144 });
});

test("degrees, minutes and seconds as Google Maps shows a dropped pin", () => {
  const result = point(`1°05'44.2"S 37°00'51.8"E`);
  assert.ok(Math.abs(result.point.latitude - -1.0956111) < 0.000001);
  assert.ok(Math.abs(result.point.longitude - 37.0143889) < 0.000001);
});

test("a short share link and nonsense are explained, never guessed", () => {
  const short = parseCoordinates("https://maps.app.goo.gl/AbCdEf123");
  assert.equal(short.ok, false);
  assert.match(!short.ok ? short.reason : "", /short Google Maps link/);
  for (const input of ["", "Juja near the stage", "200, 300", "1.2.3, 4"]) assert.equal(parseCoordinates(input).ok, false, input);
});

test("points outside Kenya are still accepted when they are valid", () => {
  // A customer abroad or a test point: valid coordinates are not rejected for being far away.
  assert.deepEqual(point("51.5072, -0.1276").point, { latitude: 51.5072, longitude: -0.1276 });
});
