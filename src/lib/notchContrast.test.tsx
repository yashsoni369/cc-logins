import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import UsageRing from "@/components/UsageRing";

/**
 * R6: the number of a held-out account's ring is drawn at 0.62 opacity. This
 * computes what it looks like there (WCAG 2.x relative luminance, after
 * converting the OKLCH tokens to 8-bit sRGB and blending in sRGB, which is
 * what the screen shows) and holds every colour the number can have to 4.5:1.
 */

interface NodeFs {
  readFileSync(path: URL, encoding: "utf8"): string;
}
const nodeFs = (globalThis as unknown as { process: { getBuiltinModule(id: "node:fs"): NodeFs } }).process.getBuiltinModule(
  "node:fs",
);
const read = (relative: string) => nodeFs.readFileSync(new URL(relative, import.meta.url), "utf8");

const notchCss = read("../styles/notch.css");
const tokens = read("../styles/tokens.css");

const OFF_OPACITY = 0.62;
const AA = 4.5;

type Rgb = [number, number, number];

function oklchToRgb(value: string): Rgb {
  const match = /oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)/.exec(value);
  if (!match) throw new Error(`not an oklch colour: ${value}`);
  const [lightness, chroma, hue] = [Number(match[1]), Number(match[2]), Number(match[3])] as const;
  const a = chroma * Math.cos((hue * Math.PI) / 180);
  const b = chroma * Math.sin((hue * Math.PI) / 180);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  const encode = (x: number) => {
    const c = Math.max(0, Math.min(1, x));
    return Math.round((c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055) * 255);
  };
  return [encode(linear[0]!), encode(linear[1]!), encode(linear[2]!)];
}

function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a: Rgb, b: Rgb): number {
  const [hi, lo] = [Math.max(luminance(a), luminance(b)), Math.min(luminance(a), luminance(b))];
  return (hi + 0.05) / (lo + 0.05);
}

/** `fg` at `opacity` over `bg`: the colour on screen. */
function over(fg: Rgb, bg: Rgb, opacity: number): Rgb {
  return fg.map((channel, i) => Math.round(opacity * channel + (1 - opacity) * bg[i]!)) as Rgb;
}

/** The declarations of every top-level rule with exactly this selector, joined. */
function declarations(source: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const found = Array.from(source.matchAll(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`, "g")));
  if (found.length === 0) throw new Error(`no rule for ${selector}`);
  return found.map((match) => match[1]).join("\n");
}

function tokenIn(block: string, name: string): string {
  const match = new RegExp(`${name}:\\s*(oklch\\([^)]*\\))`).exec(block);
  if (!match) throw new Error(`no ${name}`);
  return match[1]!;
}

const themes = {
  dark: {
    tokens: declarations(tokens, ':root[data-theme="dark"]'),
    notch: declarations(notchCss, ':root[data-theme="dark"] .notch'),
  },
  light: {
    tokens: declarations(tokens, ':root[data-theme="light"]'),
    notch: declarations(notchCss, ':root[data-theme="light"] .notch'),
  },
} as const;

describe("a held-out account's ring number, at 0.62 opacity (R6)", () => {
  it("keeps the 0.62 the number is measured at", () => {
    expect(declarations(notchCss, ".notch .nrow.is-off")).toMatch(/opacity:\s*0\.62\b/);
  });

  for (const [name, theme] of Object.entries(themes)) {
    const backgrounds = { "--bg": oklchToRgb(tokenIn(theme.tokens, "--bg")), "--surface": oklchToRgb(tokenIn(theme.tokens, "--surface")) };

    const numbers = [
      ["ok (--ink)", tokenIn(theme.tokens, "--ink")],
      ["caution", tokenIn(theme.notch, "--off-caution")],
      ["danger", tokenIn(theme.notch, "--off-danger")],
      ["stale or unread (--muted)", tokenIn(theme.notch, "--off-muted")],
    ] as const;

    for (const [label, colour] of numbers) {
      for (const [bgName, bg] of Object.entries(backgrounds)) {
        it(`reaches 4.5:1 in the ${name} theme: ${label} on ${bgName}`, () => {
          const shown = over(oklchToRgb(colour), bg, OFF_OPACITY);

          expect(ratio(shown, bg)).toBeGreaterThanOrEqual(AA);
        });
      }
    }

    it(`shows that the state colours as they were failed in the ${name} theme`, () => {
      // If this stops being true the override is no longer needed.
      const bg = backgrounds["--bg"];
      const old = ["--caution", "--danger"].map((token) =>
        ratio(over(oklchToRgb(tokenIn(theme.tokens, token)), bg, OFF_OPACITY), bg),
      );

      expect(Math.min(...old)).toBeLessThan(AA);
    });
  }

  it("sets the same colours on every one of the three theme paths", () => {
    const media = /@media \(prefers-color-scheme: light\) \{\s*\.notch \{([^}]*--off-danger[^}]*)\}/.exec(notchCss)?.[1] ?? "";
    const base = declarations(notchCss, ".notch");

    for (const token of ["--off-caution", "--off-danger", "--off-muted"]) {
      expect(tokenIn(media, token)).toBe(tokenIn(themes.light.notch, token));
      expect(tokenIn(base, token)).toBe(tokenIn(themes.dark.notch, token));
    }
  });

  it("applies them to the number and the pips of a held-out ring, by state", () => {
    expect(notchCss).toMatch(
      /\.notch \.nrow\.is-off \.usage-ring\[data-state="caution"\] \.usage-ring-num,\s*\.notch \.nrow\.is-off \.usage-ring\[data-state="caution"\] \.usage-ring-pip \{\s*fill: var\(--off-caution\);/,
    );
    expect(notchCss).toMatch(
      /\.notch \.nrow\.is-off \.usage-ring\[data-state="danger"\] \.usage-ring-num,\s*\.notch \.nrow\.is-off \.usage-ring\[data-state="danger"\] \.usage-ring-pip \{\s*fill: var\(--off-danger\);/,
    );
    expect(notchCss).toMatch(
      /\.usage-ring\[data-state="stale"\] \.usage-ring-num,\s*\.notch \.nrow\.is-off \.usage-ring\[data-reading="none"\] \.usage-ring-num \{\s*fill: var\(--off-muted\);/,
    );
  });

  it("leaves the global colours and the main window's rings alone", () => {
    expect(tokens).not.toContain("--off-");
    expect(read("../styles/app.css")).not.toContain("--off-");
  });

  it("marks a ring that has no number reading, so the stylesheet can find it", () => {
    const read1 = render(<UsageRing pct={40} label="a" />).container.querySelector(".usage-ring");
    const none = render(<UsageRing pct={null} label="b" />).container.querySelector(".usage-ring");
    const loading = render(<UsageRing pct={40} loading label="c" />).container.querySelector(".usage-ring");
    const stale = render(<UsageRing pct={40} stale label="d" />).container.querySelector(".usage-ring");

    expect(read1).toHaveAttribute("data-reading", "read");
    expect(none).toHaveAttribute("data-reading", "none");
    expect(loading).toHaveAttribute("data-reading", "none");
    expect(stale).toHaveAttribute("data-state", "stale");
  });
});
