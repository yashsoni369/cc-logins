import { describe, expect, it } from "vitest";

import { EDGE_MARGIN_PX, notchMaxHeight } from "@/lib/notchLayout";

/**
 * Stylesheets read as `?raw` come back empty under Vitest, and the project has
 * no Node type package: read the files through Node's own loader, typed here.
 */
interface NodeFs {
  readFileSync(path: URL, encoding: "utf8"): string;
}
const nodeFs = (globalThis as unknown as { process: { getBuiltinModule(id: "node:fs"): NodeFs } }).process.getBuiltinModule(
  "node:fs",
);
const read = (relative: string) => nodeFs.readFileSync(new URL(relative, import.meta.url), "utf8");

const css = read("../styles/notch.css");
const rust = read("../../src-tauri/src/notch.rs");
const panel = read("../components/notch/NotchPanel.tsx");

// The macOS pointer watch (src-tauri/src/notch.rs) and the stylesheet describe
// the same shell: where the drag grip is, how far the window reaches below it,
// how tall the page may be. The native side cannot read the DOM, so it carries
// the numbers; these tests fail when one side changes and the other does not.

/** The declarations of the first rule whose selector is exactly `selector`. */
function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  if (!match) throw new Error(`no rule for ${selector}`);
  return match[1] ?? "";
}

function px(declarations: string, property: string): number {
  const match = new RegExp(`(?:^|[\\s;])${property}:\\s*(-?[\\d.]+)px`).exec(declarations);
  if (!match) throw new Error(`no ${property} in: ${declarations}`);
  return Number(match[1]);
}

function rustConst(name: string): number {
  const match = new RegExp(`const ${name}: f64 = ([\\d.]+);`).exec(rust);
  if (!match) throw new Error(`no const ${name}`);
  return Number(match[1]);
}

describe("the notch's shell geometry, native and CSS", () => {
  it("has the same grip height", () => {
    expect(rustConst("GRIP_HEIGHT")).toBe(px(rule(".notch .ngrip"), "height"));
  });

  it("has the same shoulder under the curved shell, and the same overlap", () => {
    expect(rustConst("CURVED_SHOULDER")).toBe(px(rule(".notch"), "--sh"));
    expect(rule(".notch .notch-shoulder")).toMatch(/height:\s*var\(--sh\)/);
    expect(rustConst("CURVED_SHOULDER_OVERLAP")).toBe(-px(rule(".notch .notch-shoulder.is-bottom"), "margin-top"));
  });

  it("has the same border under the square shell's grip", () => {
    expect(rustConst("SQUARE_BORDER")).toBe(px(rule('.notch[data-shape="square"] .notch-shell'), "border"));
  });

  it("uses the shoulder the collapsed and peek sizes have", () => {
    // Only the expanded size changes --sh, and the pointer watch does not run there.
    expect(rule('.notch[data-mode="peek"]')).not.toContain("--sh");
    expect(rule('.notch[data-mode="expanded"]')).toContain("--sh");
  });

  it("keeps the same margin above and below the notch", () => {
    expect(rustConst("EDGE_MARGIN")).toBe(EDGE_MARGIN_PX);
  });

  it("puts the grip last in the shell, above the bottom shoulder", () => {
    const source = panel;
    const grip = source.indexOf("<NotchGrip");
    const shellEnd = source.indexOf('<span className="notch-shoulder is-bottom"');

    expect(grip).toBeGreaterThan(0);
    expect(shellEnd).toBeGreaterThan(grip);
    expect(source.slice(grip, shellEnd)).not.toMatch(/<(div|span|button)\b/);
  });
});

describe("the collapsed notch on a short work area (M3)", () => {
  it("is capped at the work area less the margins: 224 px for 240", () => {
    expect(notchMaxHeight(240)).toBe(224);
  });

  it("lets the rings shrink and scroll while the grip keeps its row", () => {
    const hit = rule(".notch .notch-hit");

    expect(hit).toMatch(/min-height:\s*0/);
    expect(hit).toMatch(/overflow-y:\s*auto/);
    expect(hit).toMatch(/flex:\s*0 1 auto/);
    expect(rule(".notch .ngrip")).toMatch(/flex:\s*none/);
    expect(rule(".notch .notch-shell")).toMatch(/min-height:\s*0/);
    expect(rule(".notch .notch-shell")).toMatch(/overflow:\s*hidden/);
  });
});

describe("the notch's own colours (F5 follow-up)", () => {
  const light = "oklch(0.520 0.130 88)";

  /** The declarations of every rule with exactly this selector, joined. */
  function allRules(selector: string): string {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return Array.from(css.matchAll(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`, "g")))
      .map((match) => match[1])
      .join("\n");
  }

  it("darkens the plan badge in the light theme, inside the notch only", () => {
    expect(css).toContain(`@media (prefers-color-scheme: light) {\n  .notch {\n    --plan-badge: ${light};`);
    expect(allRules(':root[data-theme="light"] .notch')).toContain(`--plan-badge: ${light}`);
    // A forced dark theme beats a light system theme.
    expect(allRules(':root[data-theme="dark"] .notch')).toContain("--plan-badge: oklch(0.800 0.150 95)");
    // Every override sits under .notch: no bare :root or global rule sets it here.
    const sets = css.split("\n").filter((line) => line.includes("--plan-badge:"));
    expect(sets).toHaveLength(3);
  });

  it("leaves the global plan-badge colour alone", () => {
    const tokens = read("../styles/tokens.css");

    expect(tokens).toContain("--plan-badge: oklch(0.560 0.130 88);");
    expect(tokens).not.toContain(light);
    expect(read("../styles/app.css")).not.toContain(light);
  });

  it("raises the off accounts' rings from 0.45 to 0.62", () => {
    const off = rule(".notch .nrow.is-off");

    expect(off).toMatch(/opacity:\s*0\.62\b/);
    expect(off).not.toContain("0.45");
  });
});

describe("the collapsed notch's scroll hint on a short work area (U1)", () => {
  it("fades the edge the list continues past, with no scrollbar to take the 44 px", () => {
    const hit = rule(".notch .notch-hit");

    expect(hit).toMatch(/scrollbar-width:\s*none/);
    // Two covers that scroll with the list, two hints that stay at the edges.
    expect(hit).toMatch(/background:/);
    expect(hit.match(/no-repeat local/g)).toHaveLength(2);
    expect(hit.match(/no-repeat scroll/g)).toHaveLength(2);
    expect(hit).toContain("linear-gradient(to bottom, var(--scroll-hint), transparent)");
    expect(hit).toContain("linear-gradient(to top, var(--scroll-hint), transparent)");
  });

  it("covers the hints with the shell's own colour, so they show only where there is more", () => {
    const hit = rule(".notch .notch-hit");

    expect(hit).toContain("linear-gradient(var(--shell), var(--shell)) 0 0 / 100% 12px no-repeat local");
    expect(hit).toContain("linear-gradient(var(--shell), var(--shell)) 0 100% / 100% 12px no-repeat local");
  });

  it("has a hint that shows on both the dark and the light shell", () => {
    expect(css).toMatch(/--scroll-hint:\s*oklch\(0\.600 0 0 \/ 0\.55\)/);
  });

  it("keeps the +N tile whole at the foot of the list instead of cutting it in half", () => {
    const more = rule(".notch .nrow-more");

    expect(more).toMatch(/position:\s*sticky/);
    expect(more).toMatch(/bottom:\s*0\b/);
    expect(more).toMatch(/background:\s*var\(--shell\)/);
  });
});
