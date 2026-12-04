import { emit } from "@tauri-apps/api/event";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it, vi } from "vitest";

import { getNotchStatus, NOTCH_MENU_REQUEST_HEADER, notchShowMenu, onNotchMenuClosed } from "@/lib/api";

// R5: each native menu request is numbered, in a header, and the backend sends
// the number back with `notch://menu-closed`. The number is optional in both
// directions, so an older backend or an older UI still works.

type Internals = {
  invoke: (command: string, args?: unknown, options?: { headers?: Record<string, string> }) => Promise<unknown>;
};

/** Every invoke with the options it was given: `mockIPC` hides them from its callback. */
function recordInvokes() {
  const internals = (window as unknown as { __TAURI_INTERNALS__: Internals }).__TAURI_INTERNALS__;
  const original = internals.invoke;
  const seen: Array<{ command: string; args: unknown; options: { headers?: Record<string, string> } | undefined }> = [];
  internals.invoke = (command, args, options) => {
    seen.push({ command, args, options });
    return original(command, args, options);
  };
  return seen;
}

function menuIds(seen: ReturnType<typeof recordInvokes>): number[] {
  return seen
    .filter((call) => call.command === "notch_show_menu")
    .map((call) => Number(call.options?.headers?.[NOTCH_MENU_REQUEST_HEADER]));
}

describe("the notch menu's request id (R5)", () => {
  afterEach(() => clearMocks());

  it("sends the id in the x-notch-menu-request header and the arguments as they were", async () => {
    mockIPC(() => undefined, { shouldMockEvents: true });
    const seen = recordInvokes();

    await notchShowMenu(12, 34);
    await notchShowMenu();

    expect(NOTCH_MENU_REQUEST_HEADER).toBe("x-notch-menu-request");
    const calls = seen.filter((call) => call.command === "notch_show_menu");
    expect(calls.map((call) => call.args)).toEqual([
      { x: 12, y: 34 },
      { x: undefined, y: undefined },
    ]);
    const [first, second] = menuIds(seen);
    expect(Number.isInteger(first)).toBe(true);
    expect(second).toBe(first! + 1);
  });

  it("sends no options at all with the calls that carry no id", async () => {
    mockIPC(() => ({ supported: true }), { shouldMockEvents: true });
    const seen = recordInvokes();

    await getNotchStatus();

    expect(seen.find((call) => call.command === "notch_status")?.options).toBeUndefined();
  });

  it("counts the end of the latest menu, and calls the handler with no argument", async () => {
    mockIPC(() => undefined, { shouldMockEvents: true });
    const seen = recordInvokes();
    const closed = vi.fn();
    const off = await onNotchMenuClosed(closed);

    await notchShowMenu();
    await emit("notch://menu-closed", menuIds(seen)[0]);

    expect(closed).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledWith();
    off();
  });

  it("drops the late end of an earlier menu, so it cannot end the current one's hold", async () => {
    mockIPC(() => undefined, { shouldMockEvents: true });
    const seen = recordInvokes();
    const closed = vi.fn();
    const off = await onNotchMenuClosed(closed);
    await notchShowMenu();
    await notchShowMenu();
    const [first, second] = menuIds(seen);

    await emit("notch://menu-closed", first);
    expect(closed).not.toHaveBeenCalled();

    await emit("notch://menu-closed", second);
    expect(closed).toHaveBeenCalledTimes(1);
    off();
  });

  it("counts an untagged end, as it did before ids", async () => {
    mockIPC(() => undefined, { shouldMockEvents: true });
    const closed = vi.fn();
    const off = await onNotchMenuClosed(closed);
    await notchShowMenu();

    await emit("notch://menu-closed", null);

    expect(closed).toHaveBeenCalledTimes(1);
    off();
  });

  it("stops listening when it is unlistened", async () => {
    mockIPC(() => undefined, { shouldMockEvents: true });
    const closed = vi.fn();
    const off = await onNotchMenuClosed(closed);
    off();

    await emit("notch://menu-closed", null);

    expect(closed).not.toHaveBeenCalled();
  });
});
