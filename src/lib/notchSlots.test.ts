import { describe, expect, it } from "vitest";

import { NOTCH_ROWS, ringSlots, slotAccounts } from "@/lib/notchSlots";
import type { Account } from "@/types";

function account(number: number, pct: number | null, extra: Partial<Account> = {}): Account {
  return {
    number,
    email: `user${number}@example.com`,
    active: false,
    usageStatus: "ok",
    usage: pct === null ? undefined : { fiveHour: { pct } },
    ...extra,
  };
}

const numbers = (accounts: Account[]) => accounts.map((a) => a.number);

describe("slotAccounts", () => {
  it("shows every account when they fit", () => {
    const accounts = [account(1, 10), account(2, 20), account(3, 30)];
    const { visible, overflow } = slotAccounts(accounts, 1, 5);

    expect(numbers(visible)).toEqual([1, 2, 3]);
    expect(overflow).toBe(0);
  });

  it("has no rings and no overflow for no accounts", () => {
    expect(slotAccounts([], null, 5)).toEqual({ visible: [], overflow: 0 });
  });

  it("drops the highest account numbers first when everything is calm", () => {
    const accounts = Array.from({ length: 10 }, (_, i) => account(i + 1, 10));
    const { visible, overflow } = slotAccounts(accounts, 1, 5);

    expect(numbers(visible)).toEqual([1, 2, 3, 4, 5]);
    expect(overflow).toBe(5);
  });

  it("keeps the active account even when it has a high number", () => {
    const accounts = Array.from({ length: 10 }, (_, i) => account(i + 1, 10));
    const { visible, overflow } = slotAccounts(accounts, 9, 5);

    expect(numbers(visible)).toEqual([1, 2, 3, 4, 9]);
    expect(overflow).toBe(5);
  });

  it("keeps amber (75-89 %) and red (>= 90 %) accounts over calm ones", () => {
    const accounts = [
      account(1, 10),
      account(2, 20),
      account(3, 30),
      account(4, 40),
      account(5, 50),
      account(6, 75),
      account(7, 90),
      account(8, 74),
    ];
    const { visible, overflow } = slotAccounts(accounts, 1, 5);

    // Active 1, red 7, amber 6, then the lowest numbers of the calm ones.
    expect(numbers(visible)).toEqual([1, 2, 3, 6, 7]);
    expect(overflow).toBe(3);
  });

  it("keeps the active account and the lowest-numbered reds when reds outnumber the slots", () => {
    const accounts = [
      account(1, 10),
      account(2, 95),
      account(3, 96),
      account(4, 97),
      account(5, 98),
      account(6, 99),
      account(7, 100),
    ];
    const { visible, overflow } = slotAccounts(accounts, 1, 5);

    expect(numbers(visible)).toEqual([1, 2, 3, 4, 5]);
    expect(overflow).toBe(2);
  });

  it("drops held-out accounts before any other", () => {
    const accounts = [
      account(1, 10),
      account(2, 10, { usageStatus: "disabled" }),
      account(3, 10),
      account(4, 10),
      account(5, 10),
      account(6, 10),
    ];
    const { visible } = slotAccounts(accounts, 1, 5);

    expect(numbers(visible)).toEqual([1, 3, 4, 5, 6]);
  });

  it("keeps a held-out account only when there is room left over", () => {
    const accounts = [account(1, 10), account(2, 10, { usageStatus: "disabled" }), account(3, 10)];

    expect(numbers(slotAccounts(accounts, 1, 3).visible)).toEqual([1, 2, 3]);
    expect(numbers(slotAccounts(accounts, 1, 2).visible)).toEqual([1, 3]);
  });

  it("keeps a held-out active account", () => {
    const accounts = [
      account(1, 10, { usageStatus: "disabled", active: true }),
      account(2, 10),
      account(3, 10),
    ];

    expect(numbers(slotAccounts(accounts, 1, 2).visible)).toEqual([1, 2]);
  });

  it("does not treat unknown usage as red or amber", () => {
    const accounts = [account(1, 10), account(2, null), account(3, 10), account(4, 80)];
    const { visible } = slotAccounts(accounts, 1, 3);

    expect(numbers(visible)).toEqual([1, 2, 4]);
  });

  it("keeps the result in account-number order whatever order it was given", () => {
    const accounts = [account(5, 10), account(3, 95), account(1, 10), account(4, 10), account(2, 10)];

    expect(numbers(slotAccounts(accounts, 5, 3).visible)).toEqual([1, 3, 5]);
  });

  it("copes with no active account and with odd slot counts", () => {
    const accounts = [account(1, 10), account(2, 10)];

    expect(numbers(slotAccounts(accounts, null, 1).visible)).toEqual([1]);
    expect(slotAccounts(accounts, null, 0)).toEqual({ visible: [], overflow: 2 });
    expect(slotAccounts(accounts, null, -3)).toEqual({ visible: [], overflow: 2 });
    expect(numbers(slotAccounts(accounts, null, 1.9).visible)).toEqual([1]);
  });

  it("does not change the list it was given", () => {
    const accounts = [account(3, 10), account(1, 10), account(2, 10)];
    slotAccounts(accounts, 1, 2);

    expect(numbers(accounts)).toEqual([3, 1, 2]);
  });
});

describe("ringSlots", () => {
  const calm = (count: number) => Array.from({ length: count }, (_, i) => account(i + 1, 10));

  it("is five rows tall at most", () => {
    expect(NOTCH_ROWS).toBe(5);
  });

  it("gives up to five accounts a ring each and no +N", () => {
    for (const count of [0, 1, 4, 5]) {
      const { visible, overflow } = ringSlots(calm(count), 1);

      expect(visible).toHaveLength(count);
      expect(overflow).toBe(0);
    }
  });

  it("shows four rings and +N from six accounts on, so the notch stays five rows", () => {
    for (const count of [6, 7, 12]) {
      const { visible, overflow } = ringSlots(calm(count), 1);

      expect(numbers(visible)).toEqual([1, 2, 3, 4]);
      expect(overflow).toBe(count - 4);
      expect(visible.length + (overflow > 0 ? 1 : 0)).toBeLessThanOrEqual(NOTCH_ROWS);
    }
  });

  it("keeps the active account and the accounts at 75 % or more among the four", () => {
    const accounts = [
      account(1, 10),
      account(2, 20),
      account(3, 30),
      account(4, 40),
      account(5, 50),
      account(6, 75),
      account(7, 92),
    ];
    const { visible, overflow } = ringSlots(accounts, 5);

    expect(numbers(visible)).toEqual([1, 5, 6, 7]);
    expect(overflow).toBe(3);
  });

  it("counts a row the recovery alert uses: four accounts fit, five do not", () => {
    const four = ringSlots(calm(4), 1, NOTCH_ROWS - 1);
    const five = ringSlots(calm(5), 1, NOTCH_ROWS - 1);

    expect(four.visible).toHaveLength(4);
    expect(four.overflow).toBe(0);
    expect(numbers(five.visible)).toEqual([1, 2, 3]);
    expect(five.overflow).toBe(2);
  });
});
