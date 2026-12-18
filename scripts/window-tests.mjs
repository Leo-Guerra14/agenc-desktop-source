// The test files that open an Electron window, by themselves or through a helper they import. They share one screen, one
// keyboard focus and one frame budget, so vitest.config.ts runs them one at a time. Every other file can run beside others.
//
// Found by reading the files, so a new window test needs no list to be kept. One that starts Electron in a way this does
// not know runs with the others, without a screen on a build server, and fails there at once.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

const STARTS_ELECTRON = new RegExp([
  String.raw`createRequire\([^)]*\)\(\s*["']electron["']\s*\)`,
  String.raw`require\(\s*["']electron["']\s*\)\s*as\s+(?:unknown\s+as\s+)?string`,
  String.raw`electron/dist`,
  String.raw`node_modules/\.bin/electron`,
  String.raw`\belectronPath\b`,
  String.raw`\bELECTRON_EXEC_PATH\b`,
  String.raw`\b_electron\b`,
  String.raw`\bxvfb\b`,
].join("|"));
const IMPORTS = /(?:\bfrom|\bimport|\brequire)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g;

/** Test code only: the app's own files name Electron everywhere and start nothing. */
const isTestCode = (path) => /^(?:tests|scripts)\/|\.test\.|\/testing\/|\/fixtures\/|testRoom/.test(path);

function testFiles(root, folder) {
  return readdirSync(join(root, folder), { withFileTypes: true }).flatMap((entry) => {
    const path = `${folder}/${entry.name}`;
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : testFiles(root, path);
    return entry.name.endsWith(".test.ts") ? [path] : [];
  });
}

/** The file an import names: TypeScript sources are imported by the name their build gives them. */
function imported(from, name) {
  const path = resolve(dirname(from), name);
  const base = path.replace(/\.[cm]?js$/, "");
  return [path, `${base}.ts`, `${base}.tsx`, `${base}.mts`, `${path}.ts`, `${path}.tsx`, `${path}.mjs`, join(path, "index.ts")]
    .find((candidate) => statSync(candidate, { throwIfNoEntry: false })?.isFile());
}

/** Paths relative to `root`, sorted, with "/" on every system. */
export function windowTests(root) {
  const known = new Map();
  const opens = (path) => {
    const seen = known.get(path);
    if (seen !== undefined) return seen;
    known.set(path, false); // Also the answer for a file that imports itself through others.
    if (!isTestCode(relative(root, path).split(sep).join("/"))) return false;
    const text = readFileSync(path, "utf8");
    const answer = STARTS_ELECTRON.test(text)
      || [...text.matchAll(IMPORTS)].some(([, name]) => {
        const next = imported(path, name);
        return next !== undefined && opens(next);
      });
    known.set(path, answer);
    return answer;
  };
  return ["tests", "src"].flatMap((folder) => testFiles(root, folder)).filter((path) => opens(join(root, path))).sort();
}
