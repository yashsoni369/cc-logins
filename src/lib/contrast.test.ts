import { describe, expect, it } from "vitest";

/** Every text colour on every ground it is drawn on, by WCAG 2.x: 4.5:1 for words, 3:1 for rings and lines. */

interface NodeFs {
  readFileSync(path: URL, encoding: "utf8"): string;
}
const nodeFs = (globalThis as unknown as { process: { getBuiltinModule(id: "node:fs"): NodeFs } }).process.getBuiltinModule(
  "node:fs",
);
const read = (relative: string) => nodeFs.readFileSync(new URL(relative, import.meta.url), "utf8");

const widget = read("../styles/notch.css");
const tokens = read("../styles/tokens.css");
const KEYS = [1, 2, 3, 4, 5];

function luminance(hex: string): number {
  const full = hex.length === 4 ? hex.replace(/[^#]/g, "$&$&") : hex;
  const [r, g, b] = [1, 3, 5].map((at) => {
    const c = parseInt(full.slice(at, at + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** A colour from the first rule with exactly this selector. */
function colour(css: string, selector: string, name: string): string {
  const rule = new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";
  const value = new RegExp(`${name}:\\s*(#[0-9a-f]+)`).exec(rule)?.[1];
  if (!value) throw new Error(`no ${name} in ${selector}`);
  return value;
}

describe("the widget's colours", () => {
  const root = (name: string) => colour(widget, ":root", name);

  it.each(["--ink", "--mute", "--warn", "--bad"])("%s reads on the widget's grounds", (name) => {
    for (const ground of ["--ground", "--panel"]) expect(ratio(root(name), root(ground))).toBeGreaterThanOrEqual(4.5);
  });

  it("amber and red read on their own notices", () => {
    expect(ratio(root("--warn"), root("--warnbg"))).toBeGreaterThanOrEqual(4.5);
    expect(ratio(root("--bad"), root("--badbg"))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(KEYS)("account colour %s carries white words, its rings show, and its row stays readable", (key) => {
    const own = (name: string) => colour(widget, `.k${key}`, name);
    expect(ratio("#ffffff", own("--a"))).toBeGreaterThanOrEqual(4.5);
    for (const ring of ["--r1", "--r2", "--r3"]) expect(ratio(own(ring), root("--ground"))).toBeGreaterThanOrEqual(3);
    expect(ratio(root("--ink"), own("--tint"))).toBeGreaterThanOrEqual(4.5);
    expect(ratio(root("--mute"), own("--tint"))).toBeGreaterThanOrEqual(4.5);
  });
});

describe.each([
  ["light", ":root"],
  ["dark", ':root[data-theme="dark"]'],
])("the main window's %s colours", (_name, selector) => {
  const own = (name: string) => colour(tokens, selector, name);

  it.each(["--ink", "--mute", "--warn", "--bad"])("%s reads on both grounds", (name) => {
    for (const ground of ["--ground", "--panel"]) expect(ratio(own(name), own(ground))).toBeGreaterThanOrEqual(4.5);
  });

  it("amber and red read on their own notices", () => {
    expect(ratio(own("--warn"), own("--warnbg"))).toBeGreaterThanOrEqual(4.5);
    expect(ratio(own("--bad"), own("--badbg"))).toBeGreaterThanOrEqual(4.5);
  });
});

it("every account colour carries white words in the main window too", () => {
  for (const key of KEYS) expect(ratio("#ffffff", colour(tokens, ":root", `--c${key}`))).toBeGreaterThanOrEqual(4.5);
});

it("a system-dark computer and a chosen dark theme get the same colours", () => {
  const block = (from: string) => tokens.slice(tokens.indexOf(from)).match(/\{([^}]*)\}/)?.[1]?.replace(/\s+/g, " ").trim();
  expect(block(':root:not([data-theme="light"])')).toBe(block(':root[data-theme="dark"]'));
});
