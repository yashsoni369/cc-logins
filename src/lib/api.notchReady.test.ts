import { emit } from "@tauri-apps/api/event";
import { mockIPC } from "@tauri-apps/api/mocks";
import { describe, expect, it, vi } from "vitest";

import { notchReady, onNotchMenuClosed, onNotchPointer } from "@/lib/api";

describe("notch readiness and menu events", () => {
  it("tells the backend the notch is ready, with no arguments", async () => {
    const calls: Array<[string, unknown]> = [];
    mockIPC((command, args) => {
      calls.push([command, args]);
      return undefined;
    });

    await expect(notchReady()).resolves.toBeUndefined();

    expect(calls).toEqual([["notch_ready", {}]]);
  });

  it("rejects when the backend refuses, so the caller can see it", async () => {
    mockIPC(() => {
      throw { kind: "internal", detail: "no" };
    });

    await expect(notchReady()).rejects.toMatchObject({ kind: "internal" });
  });

  it("does nothing without a backend", async () => {
    Reflect.deleteProperty(window, "__TAURI_INTERNALS__");

    await expect(notchReady()).resolves.toBeUndefined();
    const off = await onNotchMenuClosed(vi.fn());
    expect(off).toBeTypeOf("function");
    off();
  });

  it("calls the handler when the native menu closes, until it unlistens", async () => {
    mockIPC(() => undefined, { shouldMockEvents: true });
    const closed = vi.fn();
    const off = await onNotchMenuClosed(closed);

    await emit("notch://menu-closed");
    expect(closed).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledWith();

    off();
    await emit("notch://menu-closed");
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("passes the grip flag of a pointer event through", async () => {
    mockIPC(() => undefined, { shouldMockEvents: true });
    const pointer = vi.fn();
    const off = await onNotchPointer(pointer);

    await emit("notch://pointer", { inside: true, overGrip: true });

    expect(pointer).toHaveBeenCalledWith({ inside: true, overGrip: true });
    off();
  });
});
