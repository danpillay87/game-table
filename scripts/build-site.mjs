// Builds the static site into dist/site: web/ plus the shared rules modules.
import { cpSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
const out = "dist/site";
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync("web", out, { recursive: true });
cpSync("shared", `${out}/shared`, { recursive: true });
writeFileSync(`${out}/.nojekyll`, "");
console.log("Built", out);
