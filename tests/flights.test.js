import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseFlights, orderFlights, checkFlights, inRange, validDate, rangeLabel, shortDate, buildPrompt } from "../js/flights.js";
import { stamped } from "../tools/stamp.js";
import { buildTimeline, camera, distanceKm, BEAT, MAP_H, FOCUS_Y, W, near } from "../js/timeline.js";

const airports = new Map(JSON.parse(readFileSync(new URL("../assets/airports.json", import.meta.url)))
  .map(([code, city, country, lat, lon, size]) => [code, { code, city, country, lat, lon, size }]));
const codes = (r) => r.flights.map((f) => `${f.date} ${f.from} ${f.to}`);

test("reads the formats that assistants reply with", () => {
  const want = ["2026-01-04 DAD SGN", "2026-09 DFW SFO"];
  for (const text of [
    "2026-01-04, DAD, SGN\n2026-09, DFW, SFO",
    "Here is your list:\n```csv\ndate,from,to\n2026-01-04,DAD,SGN\n2026-09,DFW,SFO\n```\nEnjoy!",
    "| Date | From | To |\n|---|---|---|\n| 2026-01-04 | DAD | SGN |\n| 2026-09 | DFW | SFO |",
    "- 2026-01-04: DAD → SGN\n- 2026-09: DFW to SFO",
    '{"flights":[{"date":"2026-01-04","from":"DAD","to":"SGN"},{"date":"2026-09","from":"dfw","to":"SFO"}]}',
    '"2026-1-4","dad","sgn"\r\n2026/09 DFW-SFO',
  ]) assert.deepEqual(codes(parseFlights(text)), want, text);
});

test("reports lines with a date that it cannot read", () => {
  assert.deepEqual(parseFlights("2026-01-04, Da Nang, Saigon\n2026-01-05, SGN, HKG").skipped, ["2026-01-04, Da Nang, Saigon"]);
  assert.deepEqual(parseFlights("I found 14 flights in 2026.").flights, []);
});

test("keeps a flight without a day where it was listed", () => {
  const { flights } = parseFlights("2026-09-09, SFO, DFW\n2026-09, DFW, SFO\n2026-12-07, SFO, HKG\n2026-01-04, DAD, SGN");
  assert.deepEqual(flights.map((f) => f.from), ["DAD", "SFO", "DFW", "SFO"]);
  assert.deepEqual(orderFlights(flights), flights);
});

test("checks dates, codes, repeats and gaps", () => {
  assert.ok(validDate("2024-02-29") && validDate("1998") && !validDate("2026-02-29") && !validDate("2026-13"));
  const p = checkFlights(parseFlights("2026-01-01, SFO, DFW\n2026-01-01, SFO, DFW\n2026-01-03, AUS, ZZZ\n2026-01-04, HND, NRT\n2026-01-05, NRT, SFO").flights, airports);
  assert.equal(p[0], null);
  assert.match(p[1].warning, /twice/);
  assert.match(p[2].error, /ZZZ/);
  assert.equal(p[4], null);
  const [, gap] = checkFlights(parseFlights("2026-09-09, SFO, DFW\n2026-12-07, SFO, HKG").flights, airports);
  assert.deepEqual(gap.gap, { from: "DFW", to: "SFO", date: "2026" });
  // Two airports of one city are not a gap.
  assert.equal(checkFlights(parseFlights("2026-01-01, SFO, HND\n2026-01-09, NRT, SFO").flights, airports)[1], null);
});

test("filters and labels the time frame", () => {
  const { flights } = parseFlights("2019, SFO, LAX\n2024-05, LAX, SFO\n2026-01-01, SFO, BOS");
  assert.equal(inRange(flights, [2020, 2026]).length, 2);
  assert.equal(inRange(flights, null).length, 3);
  assert.equal(rangeLabel(null, flights), "2019–2026");
  assert.equal(rangeLabel([2026, 2026], flights), "2026");
  assert.deepEqual([shortDate("2026-01-04", false), shortDate("2026-01-04", true), shortDate("2024-05", true), shortDate("2019", true)], ["JAN 4", "JAN 4, 2026", "MAY 2024", "2019"]);
  assert.match(buildPrompt(null, "x"), /whole life/);
  assert.match(buildPrompt([2020, 2024], "x"), /January 2020 to December 2024/);
  // The example in the prompt is itself readable.
  assert.equal(parseFlights(buildPrompt(null, "x")).flights.length, 3);
});

const hubs = "SFO HKG SGN NRT LHR JFK GRU SYD DXB SIN LAX CDG AKL SCL ANC HEL".split(" ");
const many = (n) => Array.from({ length: n }, (_, i) => ({ date: `${2000 + Math.floor(i / 12)}-01-01`, from: hubs[(i * 7) % 16], to: hubs[((i + 1) * 7) % 16] }));

test("camera is smooth, finite and inside the map for any number of flights", () => {
  for (const [n, target] of [[1, 60], [15, 60], [40, 60], [200, 60], [600, 30], [200, 180]]) {
    const tl = buildTimeline(many(n), airports, { title: "x", target });
    let prev = null;
    for (let t = 0; t < tl.duration; t += 1 / 30) {
      const c = camera(tl, t);
      assert.ok(c.every(Number.isFinite), `n=${n} t=${t}`);
      assert.ok(c[1] + (FOCUS_Y / W) * c[2] <= 180.01 && c[1] - ((MAP_H - FOCUS_Y) / W) * c[2] >= -180.01, `n=${n} t=${t} leaves the map: ${c}`);
      if (prev) prev[0] = near(prev[0], c[0]);    // a jump to another copy of the world does not show
      if (prev) assert.ok(Math.abs(c[0] - prev[0]) / prev[2] < 0.2 && Math.abs(c[1] - prev[1]) / prev[2] < 0.2, `n=${n} t=${t.toFixed(2)} jumps: ${prev} -> ${c}`);
      prev = c;
    }
    for (const f of tl.flights) assert.ok(f.t1 > f.t0);
    if (n <= 200) assert.ok(tl.duration <= target + 6, `n=${n} lasts ${tl.duration}`);
    assert.ok(Math.abs(tl.end / BEAT - Math.round(tl.end / BEAT)) < 1e-6);
  }
});

test("speed changes the length, and every speed has a sane camera", () => {
  const list = many(15), length = (speed) => buildTimeline(list, airports, { speed }).duration;
  const all = [0.5, 0.75, 1, 1.5, 2, 3, 5].map(length);
  for (let i = 1; i < all.length; i++) assert.ok(all[i] < all[i - 1] - 1, `lengths ${all}`);
  for (const speed of [0.5, 0.75, 1.5, 2, 3, 5]) {
    const tl = buildTimeline(list, airports, { speed });
    assert.equal(tl.flights.at(-1).t1 <= tl.end + BEAT, true);
    let prev = null;
    for (let t = 0; t < tl.duration; t += 1 / 30) {
      const c = camera(tl, t);
      if (prev) prev[0] = near(prev[0], c[0]);
      if (prev) assert.ok(Math.abs(c[0] - prev[0]) / prev[2] < 0.2, `speed ${speed} jumps at ${t}`);
      prev = c;
    }
  }
});

test("distances match known great circles", () => {
  const d = (a, b) => distanceKm(airports.get(a), airports.get(b));
  assert.ok(Math.abs(d("SFO", "HKG") - 11128) < 15 && Math.abs(d("DAD", "SGN") - 605) < 5 && Math.abs(d("LHR", "JFK") - 5540) < 15);
});

test("the overview map is cut where no route crosses", () => {
  const cut = (text) => buildTimeline(parseFlights(text).flights, airports).cut;
  assert.equal(cut("2026-01-01, LHR, JFK\n2026-01-02, JFK, LHR"), -170);
  assert.equal(cut("2026-01-01, SFO, HKG\n2026-01-02, HKG, SFO"), -30);
});

test("index.html names the current version of every file", () => {
  assert.equal(readFileSync(new URL("../index.html", import.meta.url), "utf8"), stamped(), "run: npm run stamp");
});
