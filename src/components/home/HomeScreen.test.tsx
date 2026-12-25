import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import AccountSheet from "@/components/home/AccountSheet";
import HomeScreen, { type HomeActions } from "@/components/home/HomeScreen";
import type { Forecast, ForecastSegment } from "@/lib/forecast";
import { refillTime } from "@/lib/words";
import { emptyOutlook } from "@/test/outlook";
import type { Account } from "@/types";

const T0 = Date.parse("2026-07-20T09:00:00Z");
const HOUR = 3_600_000;
const at = (hours: number) => new Date(T0 + hours * HOUR).toISOString();
const DAY = 24;

const alpha: Account = {
  number: 1,
  email: "one@example.com",
  alias: "Alpha",
  active: true,
  usageStatus: "ok",
  usageAgeSeconds: 10,
  usage: { fiveHour: { pct: 62, resetsAt: at(1.5), countdown: "9h 9m", clock: "20:39" }, sevenDay: { pct: 44, resetsAt: at(3 * DAY) } },
};
const beta: Account = {
  number: 2,
  email: "two@example.com",
  alias: "Beta",
  active: false,
  usageStatus: "ok",
  usageAgeSeconds: 10,
  usage: { fiveHour: { pct: 8, resetsAt: at(2), countdown: "8h 8m", clock: "20:40" }, sevenDay: { pct: 12, resetsAt: at(4 * DAY) } },
};
const gamma: Account = {
  number: 3,
  email: "three@example.com",
  alias: "Gamma",
  active: false,
  usageStatus: "disabled",
  usageAgeSeconds: 10,
  usage: { fiveHour: { pct: 0 }, sevenDay: { pct: 3, resetsAt: at(5 * DAY) } },
};

const segment = (account: number | null, from: number, to: number, over: Partial<ForecastSegment> = {}): ForecastSegment => ({
  account,
  from: T0 + from * HOUR,
  to: T0 + to * HOUR,
  sure: true,
  credits: false,
  ...over,
});
const forecastOf = (segments: ForecastSegment[], over: Partial<Forecast> = {}): Forecast => ({
  segments,
  gapAt: null,
  unsure: null,
  average: false,
  ...over,
});

function homeActions(): HomeActions {
  return {
    add: vi.fn(),
    open: vi.fn(),
    switchTo: vi.fn(),
    signIn: vi.fn(),
    restart: vi.fn(),
    retry: vi.fn(),
    stay: vi.fn(),
    autoOn: vi.fn(),
    resume: vi.fn(),
  };
}

type Props = ComponentProps<typeof HomeScreen>;

function props(over: Partial<Props> = {}) {
  const actions = homeActions();
  return {
    accounts: [alpha, beta, gamma],
    outlook: emptyOutlook({ ready: true, forecast: forecastOf([segment(1, 0, 1), segment(2, 1, 12)]), next: beta }),
    phase: { kind: "monitoring" },
    auto: true,
    countFable: false,
    now: T0,
    offline: false,
    locked: false,
    switching: null,
    signingIn: null,
    errors: [],
    ...over,
    actions,
  } satisfies Props;
}

const others = () => screen.getByRole("heading", { name: "Your other accounts" }).closest("section")!;
const row = (name: string) => within(others()).getByText(name).closest<HTMLElement>(".ac")!;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(T0);
});
afterEach(() => vi.useRealTimers());

describe("Home's headline and strip", () => {
  it("says how long you are covered and draws who carries it", () => {
    const p = props();
    render(<HomeScreen {...p} />);

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("You're covered for the next 12 hours");
    expect(screen.getByText(/^Alpha carries you until about .*, then Beta takes over\.$/)).toBeInTheDocument();
    const strip = within(screen.getByRole("group", { name: "Your next 12 hours" }));
    fireEvent.click(strip.getByRole("button", { name: /^Beta, from/ }));
    expect(p.actions.open).toHaveBeenCalledWith(2);
  });

  it("makes no promise before the recorded readings have loaded", () => {
    render(<HomeScreen {...props({ outlook: emptyOutlook() })} />);

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("You're on Alpha");
    expect(screen.getByText("Reading your recent use…")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add account" })).not.toBeInTheDocument();
  });

  it("only lets the safe answers through while another change is running", () => {
    const phase = { kind: "warning" as const, from: 1, to: 2, deadline: new Date(T0 + 40_000).toISOString() };
    const p = props({ phase, locked: true });
    render(<HomeScreen {...p} />);

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Moving you to Beta in 40 seconds");
    expect(screen.getByRole("button", { name: "Switch now" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Stay for 1 hour" }));
    expect(p.actions.stay).toHaveBeenCalledOnce();
  });

  it("offers a second account to someone who has one", () => {
    const p = props({ accounts: [alpha] });
    render(<HomeScreen {...p} />);

    fireEvent.click(screen.getByRole("button", { name: "Add another account" }));
    expect(p.actions.add).toHaveBeenCalledOnce();
  });
});

describe("Home's other accounts", () => {
  it("shows when each limit resets from its instant, not the backend's cached words", () => {
    render(<HomeScreen {...props()} />);

    const when = refillTime(at(2), "system", T0)!.replace(/\u00a0/g, " ");
    expect(within(row("Beta")).getByText(`5-hour 8%, ${when}`)).toBeInTheDocument();
    expect(screen.queryByText(/20:40|8h 8m/)).not.toBeInTheDocument();
  });

  it("marks who is next and who is paused", () => {
    render(<HomeScreen {...props()} />);

    expect(within(row("Beta")).getByText("Next")).toBeInTheDocument();
    expect(within(row("Gamma")).getByText("Paused")).toBeInTheDocument();
    expect(within(row("Gamma")).getByText("Auto-switch skips this one")).toBeInTheDocument();
  });

  it("never shows an account without a reading as zero", () => {
    render(<HomeScreen {...props({ accounts: [alpha, { ...beta, usage: undefined }] })} />);

    expect(within(row("Beta")).getByText("No usage data yet")).toBeInTheDocument();
    expect(row("Beta")).not.toHaveTextContent("0%");
  });

  it("switches from the row, and opens the details from the rest of it", () => {
    const p = props();
    render(<HomeScreen {...p} />);

    fireEvent.click(screen.getByRole("button", { name: "Switch to Beta" }));
    expect(p.actions.switchTo).toHaveBeenCalledWith(2);
    expect(p.actions.open).not.toHaveBeenCalled();

    fireEvent.click(within(row("Beta")).getByRole("button", { name: /details/ }));
    expect(p.actions.open).toHaveBeenCalledWith(2);
    expect(p.actions.switchTo).toHaveBeenCalledOnce();
  });

  it("offers a sign-in instead of a switch when the sign-in has ended", () => {
    const p = props({ accounts: [alpha, { ...beta, usageStatus: "reloginrequired" }] });
    render(<HomeScreen {...p} />);

    expect(within(row("Beta")).getByText("Signed out")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Switch to Beta" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sign in to Beta" }));
    expect(p.actions.signIn).toHaveBeenCalledWith(2);
  });

  it("offers to renew a sign-in that is about to end", () => {
    const p = props({ accounts: [alpha, { ...beta, loginExpiresAt: at(2 * DAY + 1) }] });
    render(<HomeScreen {...p} />);

    expect(within(row("Beta")).getByText("Renew", { selector: ".pill" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Renew sign-in for Beta" }));
    expect(p.actions.signIn).toHaveBeenCalledWith(2);
  });

  it("puts a failure on the row it belongs to", () => {
    render(<HomeScreen {...props({ errors: [{ accountNumber: 2, message: "That didn't work." }] })} />);

    expect(within(row("Beta")).getByRole("alert")).toHaveTextContent("That didn't work.");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });
});

describe("one account's details", () => {
  function sheet(account: Account, over: Partial<ComponentProps<typeof AccountSheet>> = {}) {
    const p = {
      account,
      accounts: [alpha, beta, gamma],
      now: T0,
      countFable: false,
      locked: false,
      error: null,
      onClose: vi.fn(),
      onSwitch: vi.fn(),
      onSignIn: vi.fn(),
      onSetEnabled: vi.fn(),
      onRename: vi.fn().mockResolvedValue(undefined),
      onColour: vi.fn().mockResolvedValue(undefined),
      onRemove: vi.fn().mockResolvedValue(undefined),
      onMove: vi.fn(),
      onHistory: vi.fn(),
      ...over,
    };
    render(<AccountSheet {...p} />);
    return p;
  }
  const name = () => screen.getByLabelText("Name and colour");

  it("saves a new name on Enter, trimmed", () => {
    const p = sheet(beta);
    name().focus();
    fireEvent.change(name(), { target: { value: "  Personal  " } });
    fireEvent.keyDown(name(), { key: "Enter" });

    expect(p.onRename).toHaveBeenCalledWith("Personal");
  });

  it("puts the old name back on Escape and saves nothing", () => {
    const p = sheet(beta);
    name().focus();
    fireEvent.change(name(), { target: { value: "Oops" } });
    fireEvent.keyDown(name(), { key: "Escape" });

    expect(name()).toHaveValue("Beta");
    expect(p.onRename).not.toHaveBeenCalled();
    expect(p.onClose).not.toHaveBeenCalled();
  });

  it("says why when a name could not be saved", async () => {
    sheet(beta, { onRename: vi.fn().mockRejectedValue(new Error("Another account has that name.")) });
    name().focus();
    fireEvent.change(name(), { target: { value: "Alpha" } });
    fireEvent.blur(name());

    expect(await screen.findByText("Another account has that name.")).toBeInTheDocument();
  });

  it("resumes a paused account", () => {
    const p = sheet(gamma);
    fireEvent.click(screen.getByRole("switch", { name: "Let auto-switch use this account" }));
    expect(p.onSetEnabled).toHaveBeenCalledWith(true);
  });

  it("never offers to pause or remove the account in use", () => {
    const p = sheet(alpha);
    const toggle = screen.getByRole("switch", { name: "Let auto-switch use this account" });
    fireEvent.click(toggle);

    expect(p.onSetEnabled).not.toHaveBeenCalled();
    expect(screen.getByText("Switch to another account before removing it.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove" })).not.toBeInTheDocument();
  });

  it("moves an account, and stops at the end of the list", () => {
    const p = sheet(alpha);
    expect(screen.getByRole("button", { name: "Move up" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Move down" }));
    expect(p.onMove).toHaveBeenCalledWith(1);
  });

  it("asks before removing, with the safe choice focused", async () => {
    const p = sheet(beta);
    fireEvent.click(screen.getByRole("button", { name: /^Remove/ }));
    expect(p.onRemove).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Keep it" })).toHaveFocus();

    fireEvent.click(screen.getByRole("button", { name: "Remove for good" }));
    await waitFor(() => expect(p.onRemove).toHaveBeenCalledOnce());
  });
});
