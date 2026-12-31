// Puts a content hash behind every script and style address in index.html, so that browsers never
// mix cached files of an older version with new ones. Run `npm run stamp` before each commit.
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";

const root = new URL("..", import.meta.url), read = (p) => readFileSync(new URL(p, root), "utf8");
const hash = (p) => createHash("sha256").update(read(p)).digest("hex").slice(0, 8);

export function stamped() {
  const files = readdirSync(new URL("js", root)).filter((f) => f !== "app.js").sort().map((f) => `js/${f}`);
  const map = { imports: Object.fromEntries(files.map((f) => [`./${f}`, `./${f}?v=${hash(f)}`])) };
  return read("index.html")
    .replace(/<script type="importmap">.*?<\/script>/s, `<script type="importmap">${JSON.stringify(map)}</script>`)
    .replace(/href="style\.css[^"]*"/, `href="style.css?v=${hash("style.css")}"`)
    .replace(/src="js\/app\.js[^"]*"/, `src="js/app.js?v=${hash("js/app.js")}"`);
}

if (process.argv[1] === new URL(import.meta.url).pathname) writeFileSync(new URL("index.html", root), stamped());
