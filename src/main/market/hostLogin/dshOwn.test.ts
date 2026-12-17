import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { ownKeyReaders, readDshKey } from "./ownKeys.js";
import { createSellerEnv } from "./shellEnv.js";

const fake = "dsh-test-only-000000000000";
const fallback = "dsh-test-only-1111111111";
const dirs: string[] = [];
const home = () => {
  const d = mkdtempSync(join(tmpdir(), "dsh-test-"));
  dirs.push(d);
  return d;
};
const put = (dir: string, value: string) =>
  writeFileSync(join(dir, ".credentials.yaml"), value, { mode: 0o600 });
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

it("uses the managed dsh reference first and never writes a login or migrates a flat file", () => {
  const root = home(), dir = join(root, ".dsh");
  mkdirSync(dir);
  const env = { DEEPSEEK_API_KEY: fallback };
  expect(readDshKey(env, root)).toBe(fallback);
  for (const doc of [
    `version: 1\nrefs:\n  DEEPSEEK_API_KEY: '${fake}'\n  OTHER_API_KEY: wrong\n`,
    `DEEPSEEK_API_KEY: ${fake}\n`,
  ]) {
    put(dir, doc);
    expect(readDshKey(env, root)).toBe(fake);
    expect(readDshKey({ ...env, DSH_HOME: "~/.dsh" }, root)).toBe(fake);
    expect(readFileSync(join(dir, ".credentials.yaml"), "utf8")).toBe(doc);
    expect(readdirSync(dir)).toEqual([".credentials.yaml"]);
  }
  put(dir, `version: 1\nrefs: {OTHER_API_KEY: ${fake}}\n`);
  expect(readDshKey({ DSH_HOME: dir })).toBeNull();
  expect(readDshKey({ ...env, DSH_HOME: dir })).toBe(fallback);
});

it.each(["version: 2", "version: 1\nrefs: []", "refs: [", "version: 1\nrefs: {DEEPSEEK_API_KEY: bad}",
  "version: 1\nrefs: {OTHER: &other private-test-only, DEEPSEEK_API_KEY: *other}",
  "version: 1\nrefs: {base_url: https://other.test}",
  "version: 1\nrefs: {DEEPSEEK_API_KEY: a, DEEPSEEK_API_KEY: b}", "version: 1\nbaseURL: https://other.test"])(
  "does not fall back on ambiguous credentials (%s)", (doc) => {
    const dir = home();
    put(dir, doc);
    expect(readDshKey({ DSH_HOME: dir, DEEPSEEK_API_KEY: fallback })).toBeNull();
  },
);

it.skipIf(process.platform === "win32")("refuses shared files and links", () => {
  const dir = home();
  put(dir, `DEEPSEEK_API_KEY: ${fake}`);
  const other = home();
  symlinkSync(join(dir, ".credentials.yaml"), join(other, ".credentials.yaml"));
  expect(readDshKey({ DSH_HOME: other })).toBeNull();
  chmodSync(join(dir, ".credentials.yaml"), 0o644);
  expect(readDshKey({ DSH_HOME: dir, DEEPSEEK_API_KEY: fallback })).toBeNull();
});

it("refuses moved endpoints and custom key references", () => {
  const dir = home();
  const env = { DSH_HOME: dir, DEEPSEEK_API_KEY: fallback };
  expect(readDshKey({ ...env, DEEPSEEK_BASE_URL: "https://gateway.test" })).toBeNull();
  mkdirSync(join(dir, "profiles/acp"), { recursive: true });
  mkdirSync(join(dir, "profiles/web"), { recursive: true });
  for (const name of ["profiles/acp/cordis.patch.yml", "profiles/web/cordis.patch.yml", "cordis.patch.yml", "settings.yaml"]) {
    const path = join(dir, name);
    for (const field of ["baseURL: https://gateway.test", "apiKeyEnv: OTHER", "baseURL: !!js process.env.URL"]) {
      writeFileSync(path, `- id: llm-deepseek\n  config: {${field}}\n`);
      expect(readDshKey(env)).toBeNull();
    }
    writeFileSync(path, "[]");
  }
  expect(readDshKey(env)).toBe(fallback);
});

it.skipIf(process.platform === "win32")("keeps the login shell fallback private and honors Desktop and file precedence", async () => {
  const dir = home(), shell = join(dir, "sh");
  writeFileSync(shell, `#!/bin/sh\nexport DSH_HOME="${dir}" DEEPSEEK_API_KEY=${fallback}\nexec /bin/sh -c "$4"\n`, { mode: 0o700 });
  const own: NodeJS.ProcessEnv = {};
  const provider = createSellerEnv({ shell, own: () => own });
  const reader = ownKeyReaders(provider).dsh!;
  expect(reader.read()).toBeNull();
  expect(await reader.readAsync()).toBe(fallback);
  expect(provider.snapshot().env).toEqual({ DSH_HOME: dir });
  own.DEEPSEEK_API_KEY = fake;
  expect(reader.read()).toBe(fake);
  put(dir, `version: 1\nrefs: {DEEPSEEK_API_KEY: ${fallback}}`);
  expect(await reader.readAsync()).toBe(fallback);
  own.DEEPSEEK_BASE_URL = "https://other.test";
  expect(reader.read()).toBeNull();
  expect(reader.unavailable?.()).toContain("default DeepSeek");
  expect(JSON.stringify(provider.snapshot())).not.toContain(fake);
});
