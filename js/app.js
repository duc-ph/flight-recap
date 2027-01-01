import { parseFlights, orderFlights, inRange, checkFlights, rangeLabel, buildPrompt } from "./flights.js";
import { buildTimeline, planTiming, camera } from "./timeline.js";
import { prepareMap, drawFrame } from "./draw.js";
import { Globe } from "./globe.js";
import { compose, RATE } from "./music.js";
import { exportVideo, canExport } from "./export.js";

const $ = (id) => document.getElementById(id);
if (location.search === "?home") history.replaceState(null, "", location.pathname);   // set by docs/index.html
const base = new URL("..", import.meta.url);
const thisYear = new Date().getFullYear();
// A real year of flights, shown until the visitor adds their own.
const SAMPLE = parseFlights(`2026-01-04, DAD, SGN
2026-01-17, SGN, HKG
2026-01-18, HKG, SFO
2026-02-16, SFO, HKG
2026-02-17, HKG, SGN
2026-03-07, SGN, HKG
2026-03-08, HKG, SFO
2026-06-13, SFO, BOS
2026-06-23, BOS, SFO
2026-09-09, SFO, DFW
2026-09, DFW, SFO
2026-12-07, SFO, HKG
2026-12-08, HKG, SGN
2026-12-25, SGN, NRT
2026-12-25, NRT, SFO`).flights;

const store = (() => {
  try {
    return JSON.parse(localStorage.getItem("flight-reel")) || {};
  } catch {
    return {};
  }
})();
const state = { flights: Array.isArray(store.flights) ? store.flights : [], mode: store.mode || "year", from: store.from || thisYear, to: store.to || thisYear,
  speed: store.speed || "auto", unit: store.unit || "km", music: store.music !== false };
const save = () => {
  try {
    localStorage.setItem("flight-reel", JSON.stringify(state));
  } catch { /* private window: nothing is kept */ }
};

let airports = new Map(), scene, tl, sound = null, soundFor = null;
const player = { t: 0, playing: false, started: 0, audible: false, ctx: null, node: null };

// ---------- time frame and prompt ----------

const range = () => (state.mode === "life" ? null : state.mode === "year" ? [state.from, state.from] : [Math.min(state.from, state.to), Math.max(state.from, state.to)]);

function showRange() {
  document.querySelector(`[name=mode][value=${state.mode}]`).checked = true;
  $("years").hidden = state.mode === "life";
  $("to-label").hidden = state.mode !== "years";
  $("from-label").firstElementChild.textContent = state.mode === "years" ? "From" : "Year";
  $("year-from").value = state.from;
  $("year-to").value = state.to;
  const today = new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
  $("prompt").textContent = buildPrompt(range(), today);
}

for (const id of ["year-from", "year-to"]) {
  for (let y = thisYear; y >= 1950; y--) $(id).add(new Option(y, y));
  $(id).addEventListener("change", (e) => {
    state[id === "year-from" ? "from" : "to"] = +e.target.value;
    refresh();
  });
}
document.querySelectorAll("[name=mode]").forEach((r) => r.addEventListener("change", () => {
  if (r.value === "years" && state.mode === "year" && state.from === state.to) state.from = state.to - 4;
  if (r.value === "year" && state.mode === "years") state.from = Math.max(state.from, state.to);
  state.mode = r.value;
  refresh();
}));

$("copy").addEventListener("click", async () => {
  const button = $("copy"), text = $("prompt").textContent;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = "Copied";
  } catch {
    getSelection().selectAllChildren($("prompt"));
    button.textContent = "Selected. Press Ctrl or Cmd and C";
  }
  setTimeout(() => (button.textContent = "Copy prompt"), 2500);
});

// ---------- flights ----------

$("paste").addEventListener("input", () => {
  const text = $("paste").value;
  const { flights, skipped } = parseFlights(text);
  const note = $("paste-note");
  note.className = flights.length && !skipped.length ? "" : "bad";
  if (!text.trim()) return void (note.textContent = "");
  if (!flights.length) return void (note.textContent = "No flights found yet. Each line needs a date and two airport codes, such as 2026-03-14, LIS, CDG.");
  state.flights = flights;
  note.textContent = skipped.length ? `I could not read ${skipped.length === 1 ? "this line" : `${skipped.length} lines`}: ${skipped.slice(0, 3).join(" | ")}` : "";
  // Show what was pasted, even when it lies outside the chosen years.
  if (!inRange(flights, range()).length) {
    const years = flights.map((f) => +f.date.slice(0, 4)).filter(Boolean);
    [state.from, state.to] = [Math.min(...years), Math.max(...years)];
    state.mode = state.from === state.to ? "year" : "years";
  }
  refresh();
});

const place = (code) => {
  const a = airports.get(code);
  return a ? `${a.city}, ${a.country}` : "";
};

function row(f, problem) {
  const li = document.createElement("li");
  const field = (key, label, cls) => {
    const box = document.createElement("div"), input = document.createElement("input");
    box.className = cls;
    input.value = f[key];
    input.setAttribute("aria-label", label);
    input.spellcheck = false;
    if (key !== "date") {
      input.setAttribute("list", "airports");
      input.placeholder = "City or code";
      input.addEventListener("input", () => suggest(input.value));
      const city = document.createElement("span");
      city.className = "city";
      city.textContent = place(f[key]);
      box.append(input, city);
      if (problem?.error && !airports.has(f[key])) input.setAttribute("aria-invalid", "true");
    } else {
      input.placeholder = "2026-01-31";
      box.append(input);
    }
    input.addEventListener("change", () => {
      const v = input.value.trim();
      f[key] = key === "date" ? v : resolve(v);
      if (key === "date") state.flights = orderFlights(state.flights);
      refresh();
    });
    return box;
  };
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "remove";
  remove.textContent = "×";
  remove.setAttribute("aria-label", `Remove ${f.date} ${f.from} to ${f.to}`);
  remove.addEventListener("click", () => {
    state.flights = state.flights.filter((g) => g !== f);
    refresh();
  });
  li.append(field("date", "Date", "date"), field("from", "From", "from"), field("to", "To", "to"), remove);
  if (problem) {
    const note = document.createElement("div");
    note.className = `note${problem.error ? " bad" : ""}`;
    note.append(problem.error || problem.warning || `The flight before this landed in ${airports.get(problem.gap.from).city}. That is fine if you went by land.`);
    if (problem.gap) {
      const fix = document.createElement("button");
      fix.type = "button";
      fix.className = "link";
      fix.textContent = `Add ${problem.gap.from} to ${problem.gap.to}`;
      fix.addEventListener("click", () => {
        state.flights.splice(state.flights.indexOf(f), 0, problem.gap);
        refresh();
      });
      note.append(fix);
    }
    li.append(note);
  }
  return li;
}

const ALIASES = { saigon: "ho chi minh city", nyc: "new york", ny: "new york", la: "los angeles", sf: "san francisco", dc: "washington", bombay: "mumbai",
  bangalore: "bengaluru", madras: "chennai", calcutta: "kolkata", "new delhi": "delhi", peking: "beijing", canton: "guangzhou", kiev: "kyiv", vegas: "las vegas",
  "sao paulo": "são paulo", denpasar: "bali", rio: "rio de janeiro" };
// The airport to prefer when a city has several.
const MAIN = new Set("SGN JFK LHR CDG NRT KIX ICN PVG PEK CAN TPE TFU CGK KUL BKK DXB IST MXP FCO BER FRA ARN OSL BRU SVO KBP IAD ORD IAH DFW MIA YYZ MEX GRU GIG EZE MEL TFS REP".split(" "));

function search(text) {
  const typed = text.trim().toLowerCase(), q = ALIASES[typed] || typed;
  if (q.length < 2) return [];
  const score = (a) => (a.code.toLowerCase() === q ? 9 : a.city.toLowerCase() === q ? 6 : a.city.toLowerCase().startsWith(q) ? 3 : -9) + a.size + (MAIN.has(a.code) ? 1 : 0);
  return [...airports.values()].map((a) => [score(a), a]).filter(([s]) => s > 0).sort((x, y) => y[0] - x[0]).slice(0, 8).map(([, a]) => a);
}

function suggest(text) {
  $("airports").replaceChildren(...search(text).map((a) => new Option(`${a.city}, ${a.country}`, a.code)));
}

const resolve = (text) => (airports.has(text.toUpperCase()) ? text.toUpperCase() : search(text)[0]?.code || text.toUpperCase());

function addFlight() {
  const last = inRange(state.flights, range()).at(-1), year = range()?.[1] ?? thisYear;
  const f = { date: last ? last.date : String(year), from: last?.to || "", to: "" };
  state.flights.splice(last ? state.flights.indexOf(last) + 1 : state.flights.length, 0, f);
  refresh();
  const box = $("list").children[inRange(state.flights, range()).indexOf(f)];
  box?.querySelector(last ? ".to input" : ".date input").focus();
}
$("add").addEventListener("click", addFlight);
$("manual").addEventListener("click", addFlight);
$("clear").addEventListener("click", () => {
  if (!confirm("Remove all flights from this page?")) return;
  state.flights = [];
  $("paste").value = "";
  refresh();
});

// Longer videos would use too much memory in the browser.
const LONGEST = 300;
const SPEEDS = [["auto", "Automatic"], ["0.5", "Very slow"], ["0.75", "Slow"], ["1", "Normal"], ["1.5", "Fast"], ["2", "Very fast"], ["3", "Super fast"], ["5", "Fastest"]];
for (const [value, name] of SPEEDS) $("speed").add(new Option(name, value));
const speedOf = (value) => ({ speed: value === "auto" ? null : +value });
const lasts = (s) => (s < 90 ? `${Math.round(s)} s` : `${Math.floor(Math.round(s) / 60)} min${Math.round(s) % 60 ? ` ${Math.round(s) % 60} s` : ""}`);

/** Say in the menu how long the video would be at each speed. */
function showSpeeds(list) {
  for (const option of $("speed").options) {
    const [, name] = SPEEDS.find(([v]) => v === option.value), length = planTiming(list, airports, speedOf(option.value)).duration;
    option.disabled = length > LONGEST;
    option.textContent = `${name}, ${option.disabled ? "too long" : lasts(length)}`;
  }
  if ($("speed").selectedOptions[0]?.disabled ?? true) $("speed").value = state.speed = "auto";
}

$("unit").value = state.unit;
if (SPEEDS.some(([v]) => v === state.speed)) $("speed").value = state.speed;
for (const id of ["speed", "unit"]) {
  $(id).addEventListener("change", () => {
    state[id] = $(id).value;
    refresh();
  });
}
$("music").checked = state.music;
$("music").addEventListener("change", () => {
  state.music = $("music").checked;
  refresh();
});

/** Bring the page in line with the state. */
function refresh() {
  save();
  cancelExport();
  showRange();
  const chosen = inRange(state.flights, range()), problems = checkFlights(chosen, airports), errors = problems.filter((p) => p?.error).length;
  const outside = state.flights.length - chosen.length;
  $("review").hidden = !state.flights.length;
  $("manual").hidden = !!state.flights.length;
  $("count").textContent = `${chosen.length} ${chosen.length === 1 ? "flight" : "flights"}${outside ? `, ${outside} outside the time frame` : ""}`;
  $("list").hidden = !chosen.length;
  $("list").replaceChildren(...chosen.map((f, i) => row(f, problems[i])));

  const good = chosen.filter((_, i) => !problems[i]?.error), mine = good.length > 0, shown = mine ? good : SAMPLE;
  const over = tl && ended(), share = tl ? player.t / tl.duration : 0;
  showSpeeds(shown);
  tl = buildTimeline(shown, airports, { ...speedOf(state.speed), title: rangeLabel(mine ? range() : null, shown), target: 60,
    withYear: new Set(shown.map((f) => f.date.slice(0, 4))).size > 1 });
  scene.miles = state.unit === "mi";
  closeResult();
  $("error").textContent = "";
  $("make").disabled = !mine || errors > 0 || !canExport();
  $("make-note").textContent = !canExport() ? "This browser cannot make videos. Open this page in a recent Chrome, Edge or Safari on a computer."
    : errors ? `Fix the ${errors === 1 ? "flight" : `${errors} flights`} marked in red first.`
    : !mine ? "Add your flights first. The preview shows an example."
    : tl.quick ? "At this speed the camera stays further out. Choose a slower one to see each flight closer." : "";
  $("caption").textContent = mine ? "" : `Example: one real year, ${SAMPLE.length} flights`;
  player.t = share * tl.duration;
  sound = null;
  stopSound();
  if (over) player.t = 0;
  if (over) setPlaying(true);                  // a finished preview starts again when the video changes
  else if (player.playing) start();
  else paint();
  scene.globe.preload(views(), $("view").width).then(paint, () => {});
}

// ---------- preview ----------

const view = $("view"), pen = view.getContext("2d", { alpha: false });

/** The camera at every tenth of a second, to know which parts of the map to load. */
const views = () => Array.from({ length: Math.ceil(tl.duration * 10) }, (_, i) => camera(tl, i / 10));

function paint() {
  if (tl) drawFrame(pen, tl, Math.min(player.t, tl.duration - 0.4), scene);   // without the fade to black of the video file
  $("seek").value = player.t / tl.duration;
}

const clock = () => (player.node ? player.ctx.currentTime - player.started : performance.now() / 1000 - player.started);

function loop() {
  if (!player.playing || exporting) return;
  player.t = clock();
  if (clock() >= tl.duration - 0.01) {         // play once, then rest on the closing picture
    player.t = tl.duration - 0.01;
    setPlaying(false);
  } else requestAnimationFrame(loop);
  paint();
}

function stopSound() {
  player.node?.stop();
  player.node = null;
}

async function getSound() {
  if (soundFor !== tl) {
    soundFor = tl;
    sound = compose(tl);
  }
  return (sound ||= compose(tl));
}

/** Start the picture, and the sound if it is on, from the current position. */
async function start() {
  stopSound();
  player.started = performance.now() / 1000 - player.t;
  if (!player.audible || !state.music) return;
  const now = tl, tracks = await getSound();
  if (now !== tl || !player.playing || !player.audible || player.node) return;
  const buffer = player.ctx.createBuffer(2, tracks[0].length, RATE), node = player.ctx.createBufferSource();
  tracks.forEach((c, i) => buffer.copyToChannel(c, i));
  node.buffer = buffer;
  node.connect(player.ctx.destination);
  player.t = Math.min(clock(), tl.duration - 0.01);
  node.start(0, player.t);
  player.node = node;
  player.started = player.ctx.currentTime - player.t;
}

const ended = () => player.t >= tl.duration - 0.02;

function setPlaying(on) {
  const was = player.playing;
  player.playing = on;
  $("play").classList.toggle("playing", on);
  $("play").setAttribute("aria-label", on ? "Pause" : "Play");
  if (!on) return stopSound();
  if (ended()) player.t = 0;
  start();
  if (!was) requestAnimationFrame(loop);
}

$("play").addEventListener("click", () => setPlaying(!player.playing));
$("seek").addEventListener("input", (e) => {
  player.t = Math.min(e.target.value * tl.duration, tl.duration - 0.01);
  if (player.playing) start();
  else scene.globe.ready(camera(tl, player.t), view.width).then(paint, () => {});
  paint();
});
$("sound").addEventListener("click", () => {
  player.audible = !player.audible;
  $("sound").classList.toggle("audible", player.audible);
  $("sound").title = player.audible ? "Turn sound off" : "Turn sound on";
  $("sound").setAttribute("aria-label", $("sound").title);
  player.ctx ||= new AudioContext({ sampleRate: RATE });
  player.ctx.resume();
  if (player.playing) start();
  else setPlaying(true);
});

// ---------- export ----------

let exporting = null, link = null;

/** Show the finished video in place of the button that made it. */
async function showResult(out, signal) {
  const file = new File([out.blob], `flights-${tl.title.replace("–", "-")}.mp4`, { type: "video/mp4" });
  player.t = tl.duration - 0.01;               // the closing picture is the cover
  await scene.globe.ready(camera(tl, player.t), view.width).catch(() => {});
  signal.throwIfAborted();
  paint();
  link = URL.createObjectURL(file);
  $("result").poster = view.toDataURL("image/jpeg", 0.9);
  $("result").src = link;
  const download = () => Object.assign(document.createElement("a"), { href: link, download: file.name }).click();
  // On phones the share sheet saves to the photo library too. A download would end up in a files folder.
  const sheet = matchMedia("(pointer: coarse)").matches && navigator.canShare?.({ files: [file] });
  $("save").textContent = sheet ? "Save or share" : "Save video";
  $("save").onclick = () => (sheet ? navigator.share({ files: [file] }).catch((e) => e.name !== "AbortError" && download()) : download());
  $("done-note").textContent = [`${lasts(tl.duration)}, ${(out.blob.size / 1e6).toFixed(0)} MB.`,
    /iPhone|iPad/.test(navigator.userAgent) && sheet && "To keep it in Photos, choose Save Video.",
    out.video !== "avc" && "This browser could not make the most common video format, so some apps may refuse it. Chrome, Edge or Safari usually can.",
    state.music && !out.audio && "This browser could not add the music."].filter(Boolean).join(" ");
  $("done").hidden = false;
  $("done").scrollIntoView({ block: "nearest", behavior: "smooth" });
}

function closeResult() {
  $("done").hidden = true;
  $("make").hidden = !!exporting;
  if (!link) return;
  $("result").pause();
  $("result").removeAttribute("src");
  $("result").load();
  URL.revokeObjectURL(link);
  link = null;
}
const cancelExport = () => exporting?.abort();
$("cancel").addEventListener("click", cancelExport);

$("make").addEventListener("click", async () => {
  const job = (exporting = new AbortController()), wasPlaying = player.playing, stage = $("stage");
  setPlaying(false);
  $("error").textContent = "";
  closeResult();
  $("working").hidden = false;
  $("bar").value = 0;
  const wake = await navigator.wakeLock?.request("screen").catch(() => null);
  try {
    stage.textContent = "Loading the map in full detail.";
    await scene.globe.preload(views(), 1080, (p) => ($("bar").value = p * 0.1));
    job.signal.throwIfAborted();
    let tracks = null;
    if (state.music) {
      stage.textContent = "Playing the music.";
      tracks = await getSound();
    }
    stage.textContent = "Making the video. Keep this tab open and in front.";
    const out = await exportVideo(tl, scene, tracks, { signal: job.signal, onProgress: (p) => ($("bar").value = 0.1 + 0.9 * p) });
    await showResult(out, job.signal);
  } catch (e) {
    if (!job.signal.aborted) {
      console.error(e);
      $("error").textContent = `The video could not be made. ${e.message}`;
    }
  } finally {
    wake?.release().catch(() => {});
    exporting = null;
    $("working").hidden = true;
    $("make").hidden = !$("done").hidden;
    if (wasPlaying && $("done").hidden) setPlaying(true);
  }
});

// ---------- start ----------

try {
  const json = async (name) => {
    const r = await fetch(new URL(`assets/${name}`, base));
    if (!r.ok) throw new Error(`${name}: ${r.status}`);
    return r.json();
  };
  showRange();
  const [ports, map] = await Promise.all([json("airports.json"), json("map.json"),
    document.fonts.load('600 40px "DM Sans"'), document.fonts.load('400 40px "Space Mono"')]);
  airports = new Map(ports.map(([code, city, country, lat, lon, size]) => [code, { code, city, country, lat, lon, size }]));
  scene = { globe: new Globe(new URL("assets/tiles", base).href), map: prepareMap(map), miles: false };
  player.t = 0;
  refresh();
  await scene.globe.ready(camera(tl, 0.5), view.width).catch(() => {});
  $("loading").hidden = true;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
    player.t = 5;
    paint();
  } else setPlaying(true);
} catch (e) {
  console.error(e);
  $("loading").textContent = /WebGL/.test(e.message) ? e.message : "The map did not load. Check your connection and reload the page.";
}
