import { describe, expect, it } from "vitest";

import { EDGE_MARGIN_PX, NOTCH_WIDTH, notchMaxHeight } from "@/lib/notchLayout";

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
    expect(rustConst("GRIP_HEIGHT")).toBe(px(rule(".ngrip"), "height"));
  });

  it("has the same shoulder under the curved shell, and the same overlap", () => {
    expect(rustConst("CURVED_SHOULDER")).toBe(px(rule(".notch"), "--sh"));
    expect(rule(".notch-shoulder")).toMatch(/height:\s*var\(--sh\)/);
    expect(rustConst("CURVED_SHOULDER_OVERLAP")).toBe(-px(rule(".notch-shoulder.is-bottom"), "margin-top"));
  });

  it("has the same border under the square shell's grip", () => {
    expect(rustConst("SQUARE_BORDER")).toBe(px(rule('.notch[data-shape="square"] .notch-shell'), "border"));
  });

  it("keeps that shoulder in every size", () => {
    expect(css.match(/--sh:/g)).toHaveLength(1);
  });

  it("has the same width in every size", () => {
    expect(px(rule(".notch"), "--w")).toBe(NOTCH_WIDTH.collapsed);
    expect(px(rule('.notch[data-mode="peek"]'), "--w")).toBe(NOTCH_WIDTH.peek);
    expect(px(rule('.notch[data-mode="expanded"]'), "--w")).toBe(NOTCH_WIDTH.expanded);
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
    // The size being prepared holds the grip's place with an empty one.
    expect(source.slice(grip, shellEnd).replace('<div className="ngrip" />', "")).not.toMatch(/<(div|span|button)\b/);
  });
});

describe("the collapsed notch on a short work area (M3)", () => {
  it("is capped at the work area less the margins: 224 px for 240", () => {
    expect(notchMaxHeight(240)).toBe(224);
  });

  it.each([".ntab", ".nlook", ".npanel"])("lets %s shrink and scroll while the grip keeps its row", (selector) => {
    const hit = rule(selector);

    expect(hit).toMatch(/min-height:\s*0/);
    expect(hit).toMatch(/overflow-y:\s*auto/);
    expect(hit).toMatch(/flex:\s*0 1 auto/);
    expect(rule(".ngrip")).toMatch(/flex:\s*none/);
    expect(rule(".notch-shell")).toMatch(/min-height:\s*0/);
    expect(rule(".notch-shell")).toMatch(/overflow:\s*hidden/);
  });
});
