import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { stableKey, type Account, type DayStat, type Sample } from "@/types";

const mocks = vi.hoisted(() => ({ historySamples: vi.fn(), historySeries: vi.fn() }));

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  historySamples: mocks.historySamples,
  historySeries: mocks.historySeries,
}));

import UsageScreen from "@/components/usage/UsageScreen";

const T0 = Date.parse("2026-07-20T09:00:00Z");

const sample = (minutes: number, pct: number): Sample => ({
  accountKey: "k",
  timestamp: new Date(T0 - minutes * 60_000).toISOString(),
  fiveHourPct: pct,
  sevenDayPct: pct / 2,
  bindingPct: pct,
  scoped: [],
});
const day = (d: string, max: number): DayStat => ({ day: d, minPct: 0, maxPct: max, avgPct: max / 2, sampleCount: 10 });

const account = (number: number, alias: string, over: Partial<Account> = {}): Account => ({
  number,
  email: `${alias.toLowerCase()}@example.com`,
  alias,
  active: number === 1,
  usageStatus: "ok",
  usage: { fiveHour: { pct: 62, resetsAt: new Date(T0 + 7_200_000).toISOString() }, sevenDay: { pct: 44 } },
  ...over,
});
const alpha = account(1, "Alpha");
const beta = account(2, "Beta");

function show(over: Partial<ComponentProps<typeof UsageScreen>> = {}) {
  const p = {
    accounts: [alpha, beta],
    focus: null,
    refreshKey: 1,
    threshold: 85,
    onOpen: vi.fn(),
    onSetEnabled: vi.fn(),
    locked: false,
    ...over,
  };
  return { ...p, ...render(<UsageScreen {...p} />) };
}
const row = (name: string) => screen.findByRole("button", { name: new RegExp(`^.?${name}`) });

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(T0);
  mocks.historySamples.mockResolvedValue({ data: [sample(120, 20), sample(60, 55), sample(5, 62)], live: true });
  mocks.historySeries.mockResolvedValue({ data: [day("2026-07-19", 100), day("2026-07-20", 62)], live: true });
});
afterEach(() => vi.useRealTimers());

describe("the Usage screen", () => {
  it("opens an account below the chart and keeps the others in view", async () => {
    show();
    const alphaRow = await row("Alpha");
    expect(alphaRow).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(alphaRow);
    expect(alphaRow).toHaveAttribute("aria-expanded", "true");
    expect(await row("Beta")).toBeInTheDocument();
    const detail = within(screen.getByRole("region", { name: "Alpha in detail" }));
    expect(detail.getByText("5-hour")).toBeInTheDocument();
    expect(detail.getByText(/The dotted line is 85%/)).toBeInTheDocument();

    fireEvent.click(alphaRow);
    expect(screen.queryByRole("region", { name: "Alpha in detail" })).not.toBeInTheDocument();
  });

  it("opens the account it was sent to", async () => {
    show({ focus: { accountNumber: 2, nonce: 1 } });
    expect(await screen.findByRole("region", { name: "Beta in detail" })).toBeInTheDocument();
    expect(await row("Alpha")).toHaveAttribute("aria-expanded", "false");
  });

  it("compares with every other account, never with itself", async () => {
    show();
    fireEvent.click(await row("Alpha"));

    const select = screen.getByRole("combobox", { name: /Compare with/ });
    expect(within(select).getAllByRole("option").map((o) => o.textContent)).toEqual(["nobody", "Beta"]);
    fireEvent.change(select, { target: { value: "2" } });
    expect(screen.getByText("Beside Beta")).toBeInTheDocument();
  });

  it("reads each account's history once, however the screen is used", async () => {
    show();
    const alphaRow = await row("Alpha");
    const keys = await Promise.all([alpha, beta].map((a) => stableKey(a)));
    expect(mocks.historySamples.mock.calls.map(([key]) => key)).toEqual(keys);

    fireEvent.click(alphaRow);
    fireEvent.click(screen.getByRole("radio", { name: "30 days" }));
    fireEvent.click(alphaRow);
    expect(mocks.historySamples).toHaveBeenCalledTimes(2);
    expect(mocks.historySeries).toHaveBeenCalledTimes(2);
  });

  // Detailed readings are deleted as they age, so the long ranges read the daily ones.
  it("draws the long ranges from the days, which reach further back", async () => {
    show();
    expect(await row("Alpha")).toHaveTextContent("Highest 62%");

    fireEvent.click(screen.getByRole("radio", { name: "30 days" }));
    expect(await row("Alpha")).toHaveTextContent("Highest 100%");
    fireEvent.click(await row("Alpha"));
    expect(screen.getByText(/Pick 24 hours or 7 days to see them/)).toBeInTheDocument();
  });

  it("shows the same numbers as a table", async () => {
    show();
    await row("Alpha");
    fireEvent.click(screen.getByRole("button", { name: "Show as a table" }));

    const cells = within(screen.getByRole("row", { name: /Alpha/ })).getAllByRole("cell");
    expect(cells.map((cell) => cell.textContent)).toEqual(["Alpha", "62%", "62%", "0"]);
    fireEvent.click(screen.getByRole("button", { name: "Show the chart" }));
    expect(await row("Alpha")).toBeInTheDocument();
  });

  it("says it is reading before it says anything is missing", async () => {
    let release: (value: { data: Sample[]; live: boolean }) => void = () => {};
    mocks.historySamples.mockReturnValue(new Promise((resolve) => (release = resolve)));
    mocks.historySeries.mockResolvedValue({ data: [], live: true });
    show();

    expect(screen.getByText("Reading your history")).toBeInTheDocument();
    expect(screen.queryByText(/Nothing recorded/)).not.toBeInTheDocument();
    release({ data: [], live: true });
    expect(await screen.findByRole("heading", { level: 1, name: "Nothing recorded yet" })).toBeInTheDocument();
    expect(screen.getAllByText("Nothing recorded in this time")).toHaveLength(2);
  });

  it("keeps the readable accounts when one can't be read", async () => {
    const lost = await stableKey(beta);
    mocks.historySamples.mockImplementation(async (key: string) => {
      if (key === lost) throw new Error("store locked");
      return { data: [sample(5, 62)], live: true };
    });
    show();

    expect(await row("Alpha")).toHaveTextContent("Highest 62%");
    expect(await row("Beta")).toHaveTextContent("Nothing recorded in this time");
  });

  it("points out a paused account nothing moves to, and resumes it", async () => {
    mocks.historySamples.mockResolvedValue({ data: [sample(5, 4)], live: true });
    const p = show({ accounts: [alpha, { ...beta, usageStatus: "disabled" }] });

    expect(await screen.findByText("Beta is hardly used.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Resume it" }));
    await waitFor(() => expect(p.onSetEnabled).toHaveBeenCalledWith(2, true));
  });

  it("goes to the account's details from its history", async () => {
    const p = show();
    fireEvent.click(await row("Alpha"));
    fireEvent.click(screen.getByRole("button", { name: "Open its details" }));
    expect(p.onOpen).toHaveBeenCalledWith(1);
  });
});
