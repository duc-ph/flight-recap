// Reading, checking and ordering the flights that people paste. No DOM here.

const DATE = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?$/;
const LINE = /\b(\d{4})(?:[-/.](\d{1,2}))?(?:[-/.](\d{1,2}))?\b[^A-Za-z0-9]+([A-Za-z]{3})\b[^A-Za-z0-9]+(?:to\b[^A-Za-z0-9]+)?([A-Za-z]{3})\b/;
export const MONTHS = "JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC".split(" ");

export function validDate(text) {
  const m = DATE.exec(text);
  if (!m || +m[1] < 1910 || +m[1] > 2100) return false;
  if (m[2] && (+m[2] < 1 || +m[2] > 12)) return false;
  return !m[3] || (+m[3] >= 1 && +m[3] <= new Date(Date.UTC(+m[1], +m[2], 0)).getUTCDate());
}

function toFlight(y, m, d, from, to) {
  const date = [y, m && String(m).padStart(2, "0"), m && d && String(d).padStart(2, "0")].filter(Boolean).join("-");
  return { date, from: from.toUpperCase(), to: to.toUpperCase() };
}

function fromJson(text) {
  const a = text.search(/[[{]/), b = Math.max(text.lastIndexOf("]"), text.lastIndexOf("}"));
  if (a < 0 || b < a) return null;
  try {
    const data = JSON.parse(text.slice(a, b + 1));
    const list = Array.isArray(data) ? data : data.flights;
    if (!Array.isArray(list)) return null;
    return list.filter((f) => f && f.date && f.from && f.to)
      .map((f) => ({ date: String(f.date).slice(0, 10), from: String(f.from).toUpperCase(), to: String(f.to).toUpperCase() }));
  } catch {
    return null;
  }
}

/** Accepts "2026-01-04, DAD, SGN" lines, tables, JSON, and any chat text around them. */
export function parseFlights(text) {
  const json = fromJson(text);
  if (json?.length) return { flights: orderFlights(json), skipped: [] };
  const flights = [], skipped = [];
  for (const line of text.split(/\r?\n/)) {
    const m = LINE.exec(line);
    if (m) flights.push(toFlight(...m.slice(1)));
    else if (/^\W*\d{4}-\d/.test(line)) skipped.push(line.trim());
  }
  return { flights: orderFlights(flights), skipped };
}

/** Sort by date. A flight without a full date keeps its place after the flight it was listed with. */
export function orderFlights(flights) {
  let last = "";
  const keyed = flights.map((f, i) => {
    const key = f.date.length < 10 && last.startsWith(f.date) ? last : f.date;
    last = key;
    return { f, key, i };
  });
  return keyed.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.i - b.i)).map((k) => k.f);
}

export function inRange(flights, range) {
  if (!range) return flights;
  return flights.filter((f) => +f.date.slice(0, 4) >= range[0] && +f.date.slice(0, 4) <= range[1]);
}

/** One problem or null per flight. `error` stops the video; `gap` is a question. */
export function checkFlights(flights, airports) {
  const seen = new Set();
  return flights.map((f, i) => {
    if (!validDate(f.date)) return { error: "Write the date as 2026-01-31, 2026-01 or 2026." };
    for (const code of [f.from, f.to]) {
      if (!airports.has(code)) return { error: code ? `${code} is not an airport code I know.` : "Add an airport code." };
    }
    if (f.from === f.to) return { error: "This flight starts and ends at the same airport." };
    const key = `${f.date} ${f.from} ${f.to}`;
    if (f.date.length === 10 && seen.has(key)) return { warning: "This flight is listed twice." };
    seen.add(key);
    const prev = flights[i - 1];
    if (prev && prev.to !== f.from && airports.has(prev.to) && airports.get(prev.to).city !== airports.get(f.from).city) {
      return { gap: { from: prev.to, to: f.from, date: f.date.slice(0, 7) === prev.date.slice(0, 7) ? f.date.slice(0, 7) : f.date.slice(0, 4) } };
    }
    return null;
  });
}

export function rangeLabel(range, flights) {
  const years = flights.map((f) => +f.date.slice(0, 4));
  const [a, b] = range || [Math.min(...years), Math.max(...years)];
  return a === b ? String(a) : `${a}–${b}`;
}

export function shortDate(date, withYear) {
  const [y, m, d] = date.split("-");
  if (!m) return y;
  const day = d ? `${MONTHS[m - 1]} ${+d}` : MONTHS[m - 1];
  return withYear ? `${day}${d ? "," : ""} ${y}` : day;
}

/** The request that people paste into their own AI assistant. */
export function buildPrompt(range, today) {
  const span = !range ? "in my whole life, as far back as you can find"
    : range[0] === range[1] ? `in ${range[0]}` : `from January ${range[0]} to December ${range[1]}`;
  return `Please make a list of every flight I took ${span}. I will use it to make an animated map of my travels. Today is ${today}.

Where to look
- Search all of my connected calendars, not only the main one. Look for events such as "Flight to ...", airline names, flight numbers and airport codes.
- If you can also read my email, search it for flight confirmations, e-tickets, boarding passes and check-in messages. They often fill gaps in the calendar.
- If you cannot see my calendar or email, tell me how to connect it, or ask me to describe my trips.

How to build the list
- Write each leg separately. A trip with a connection is two flights.
- Use the local date of departure, and three-letter IATA airport codes.
- Leave out flights that were cancelled, changed to another flight, or are still in the future.
- Check that the legs join up. Each flight should leave from the city where the previous one landed. If one does not, a flight may be missing, or I may have gone by land. Also look for trips with no flight home, and for connections that leave before the flight before them has landed.

Ask me before you finish
- Do not guess. Put everything that is missing, unclear or contradictory into one numbered list of short questions, and wait for my answers. Ask again if something is still unclear.
- If I do not remember the day, use only the month (2026-09) or only the year (2026).

Final answer
When everything is settled, reply with one code block and nothing else. Put one flight on each line, oldest first, as date, from, to:

2026-03-14, LIS, CDG
2026-03-14, CDG, NRT
2026-09, NRT, LIS

Do not include names, booking references or ticket numbers.`;
}
