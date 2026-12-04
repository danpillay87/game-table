// Builds the static site into dist/site (or $OUT): web/ plus the shared rules modules.
//
// Cache busting. GitHub Pages sends max-age=600 on everything and our file names never change,
// so a tablet could keep an old script or stylesheet after a deploy, or mix a new page with old
// scripts. To make that impossible, every build gets a BUILD ID (a hash of all the site's
// content) and the id is stamped onto every URL the site loads:
//   - index.html: css, js, modulepreload, font and icon links get ?v=<id>
//   - every JS module: each relative `import ... from "./x.js"`, `import "./x.js"` and dynamic
//     `import("./x.js")` gets ?v=<id>, so the whole module graph is versioned consistently
//   - css: url(...) references (the font) get ?v=<id>
// index.html also carries <meta name="gt-build" content="<id>"> and the build writes
// version.json ({"build": "<id>"}); web/js/update.js compares the two and offers a refresh.
import { cpSync, rmSync, mkdirSync, writeFileSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, extname } from "node:path";

const out = process.env.OUT || "dist/site";

function walk(dir) {
  return readdirSync(dir).sort().flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync("web", out, { recursive: true });
cpSync("shared", `${out}/shared`, { recursive: true });

// The build id: a hash of every file's path and bytes, taken BEFORE stamping so it is stable.
const hash = createHash("sha256");
for (const f of walk(out)) { hash.update(f.slice(out.length).replace(/\\/g, "/")); hash.update(readFileSync(f)); }
const id = hash.digest("hex").slice(0, 10);
const stamp = (url) => (url.includes("?") ? url : `${url}?v=${id}`);

let stamped = 0;
const count = (s) => { stamped++; return s; };

for (const f of walk(out)) {
  const ext = extname(f);
  if (ext === ".js") {
    let src = readFileSync(f, "utf8");
    // from "./x.js"   import "./x.js"   import("./x.js")   (relative specifiers only)
    src = src.replace(/(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])(\.{1,2}\/[^"']+)\2/g,
      (m, pre, q, spec) => count(`${pre}${q}${stamp(spec)}${q}`));
    writeFileSync(f, src);
  } else if (ext === ".css") {
    let src = readFileSync(f, "utf8");
    src = src.replace(/url\(\s*(["']?)(\.{1,2}\/[^)"']+)\1\s*\)/g, (m, q, u) => count(`url(${q}${stamp(u)}${q})`));
    writeFileSync(f, src);
  }
}

// index.html: stamp local href/src, and carry the id for the "new version" check.
const indexPath = join(out, "index.html");
let html = readFileSync(indexPath, "utf8");
html = html.replace(/\b(href|src)="((?:css|js|shared|fonts)\/[^"]+|favicon\.svg)"/g,
  (m, attr, url) => count(`${attr}="${stamp(url)}"`));
html = html.replace('<meta charset="utf-8">', `<meta charset="utf-8">\n  <meta name="gt-build" content="${id}">`);
if (!html.includes('name="gt-build"')) throw new Error("build: could not add the gt-build meta tag");
writeFileSync(indexPath, html);

writeFileSync(join(out, "version.json"), JSON.stringify({ build: id }) + "\n");
writeFileSync(join(out, ".nojekyll"), "");
console.log(`Built ${out} (build ${id}, ${stamped} URLs stamped)`);
