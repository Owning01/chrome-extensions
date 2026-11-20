import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(root, "x-periodico.user.js"), "utf8");

const match = source.match(/const CSS = `([\s\S]*?)`;/);
if (!match) throw new Error("no encontré el bloque CSS");

let css = match[1].replaceAll("${ACTIVE_CLASS}", "x-pf-deck");
const vars = `:root {
  --x-pf-card: #16181c;
  --x-pf-border: #2f3336;
  --x-pf-muted: #71767b;
  --x-pf-deck: #000000;
  --x-pf-text: #e7e9ea;
}
html[style*="color-scheme: light"] {
  --x-pf-card: #ffffff;
  --x-pf-border: #eff3f4;
  --x-pf-muted: #536471;
  --x-pf-deck: #f7f9f9;
  --x-pf-text: #0f1419;
}

`;
const dedent = (text) =>
  text
    .split("\n")
    .map((line) => (line.startsWith("    ") ? line.slice(4) : line))
    .join("\n");

css = vars + dedent(css.trim()) + "\n";
writeFileSync(join(root, "x-periodico.css"), css);

let js = source
  .replace(/  const CSS = `[\s\S]*?`;\n\n/, "")
  .replace(
    /    const style = document\.createElement\("style"\);\n    style\.id = "x-periodico-style";\n    style\.textContent = CSS;\n    document\.documentElement\.appendChild\(style\);\n\n/,
    "",
  );
writeFileSync(join(root, "x-periodico.js"), js);

console.log("css", css.length, "js", js.length);
