import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseFlights, orderFlights, checkFlights, inRange, validDate, rangeLabel, shortDate, buildPrompt } from "../js/flights.js";
import { audioMeta } from "../js/export.js";
import { stamped } from "../tools/stamp.js";
import { buildTimeline, camera, projector, atArc, progress, currentIndex, inPicture, toVec, distanceKm, BEAT, near } from "../js/timeline.js";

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

/** Walk through a video: the globe must turn smoothly, and the plane must stay in the picture. */
function watch(tl, name, visible = 1) {
  let prev = null, frames = 0, seen = 0;
  for (let t = 0; t < tl.duration; t += 1 / 30) {
    const c = camera(tl, t);
    assert.ok(c.every(Number.isFinite), `${name} t=${t}`);
    if (prev) {
      const moved = Math.hypot((near(c[0], prev[0]) - prev[0]) * Math.cos((c[1] * Math.PI) / 180), c[1] - prev[1]) * (Math.PI / 180) * c[2];
      assert.ok(Math.abs(near(c[0], prev[0]) - prev[0]) < 9, `${name} t=${t.toFixed(2)} spins: ${prev} -> ${c}`);
      assert.ok(moved < 190 && Math.abs(Math.log(c[2] / prev[2])) < 0.2, `${name} t=${t.toFixed(2)} jumps: ${prev} -> ${c}`);
    }
    prev = c;
    const f = tl.flights[currentIndex(tl, t)];
    if (!f || t < f.t0) continue;
    frames++;
    seen += inPicture(projector(c)(atArc(f.arc, progress(f, t))));
  }
  assert.ok(seen / frames >= visible, `${name}: plane in view in ${seen} of ${frames} frames`);
}
const trip = (codes) => codes.split(" ").slice(1).map((to, i) => ({ date: "2026-01-01", from: codes.split(" ")[i], to }));

test("the globe turns smoothly for any number of flights", () => {
  for (const [n, target] of [[1, 60], [15, 60], [40, 60], [200, 60], [600, 30], [200, 180]]) {
    const tl = buildTimeline(many(n), airports, { title: "x", target });
    watch(tl, `n=${n}`, tl.quick ? 0 : 1);
    for (const f of tl.flights) assert.ok(f.t1 > f.t0);
    if (n <= 200) assert.ok(tl.duration <= target + 6, `n=${n} lasts ${tl.duration}`);
    assert.ok(Math.abs(tl.end / BEAT - Math.round(tl.end / BEAT)) < 1e-6);
  }
});

test("the plane stays in view around the world, over the poles and on short hops", () => {
  for (const codes of ["SGN SFO BOS SGN", "SGN BOS SFO SGN", "JFK HKG JFK HKG JFK", "LHR LAX LHR ANC HEL", "SCL SYD JNB GRU", "LYR TOS OSL LYR",
    "DAD SGN DAD", "SYD LHR SYD", "AKL MAD AKL", "SFO SFO", "LHR SIN SYD AKL SCL GRU LHR"]) watch(buildTimeline(trip(codes), airports), codes);
});

test("a trip around the world keeps turning one way, and the ending shows all of it", () => {
  const tl = buildTimeline(trip("SGN SFO BOS SGN"), airports);
  const lon = (t) => camera(tl, t)[0], [a, b, c] = tl.flights;
  assert.ok(near(lon(a.t1), lon(a.t0) + 120) > lon(a.t0) && c.pts.at(-1)[0] - a.pts[0][0] === 360, `${a.pts[0][0]} ${b.pts[0][0]} ${c.pts[0][0]} ${c.pts.at(-1)[0]}`);
  for (const codes of ["SGN SFO BOS SGN", "LHR SIN SYD AKL SCL GRU LHR", "SGN HKG SFO BOS SFO DFW", "LHR CDG"]) {
    const tl = buildTimeline(trip(codes), airports), shown = new Set();
    for (let t = tl.end; t < tl.duration - 0.3; t += 0.05) {
      for (const f of tl.flights) if (projector(camera(tl, t))(toVec(f.a.lon, f.a.lat))[2] > 0.1) shown.add(f.from);
    }
    assert.equal(shown.size, new Set(tl.flights.map((f) => f.from)).size, codes);
  }
});

test("speed changes the length, and every speed has a calm camera", () => {
  const length = (speed) => buildTimeline(many(15), airports, { speed }).duration, all = [0.5, 0.75, 1, 1.5, 2, 3, 5].map(length);
  for (let i = 1; i < all.length; i++) assert.ok(all[i] < all[i - 1] - 1, `lengths ${all}`);
  for (const speed of [0.5, 0.75, 1.5, 2, 3, 5]) watch(buildTimeline(many(15), airports, { speed }), `speed ${speed}`, speed < 2 ? 1 : 0);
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

test("AAC sound is described correctly, whatever the browser says", () => {
  const safari = { decoderConfig: { codec: "mp4a.40.2", sampleRate: 48000, numberOfChannels: 2, description: new Uint8Array([3, 25, 0, 0, 0, 4, 17]).buffer } };
  assert.deepEqual([...audioMeta("aac", safari).decoderConfig.description], [0x11, 0x90]);
  assert.equal(audioMeta("opus", safari), safari);
  assert.equal(audioMeta("aac", undefined), undefined);
});

test("index.html names the current version of every file", () => {
  assert.equal(readFileSync(new URL("../index.html", import.meta.url), "utf8"), stamped(), "run: npm run stamp");
});
