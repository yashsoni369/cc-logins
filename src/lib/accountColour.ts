import type { Account } from "@/types";

export type AccountColour = 1 | 2 | 3 | 4 | 5;

/** One colour per account, everywhere: the user's pick, else by slot number. */
export function accountColour(account: Pick<Account, "number" | "colour">): AccountColour {
  const picked = account.colour;
  if (picked != null && picked >= 1 && picked <= 5) return picked as AccountColour;
  return (((account.number - 1) % 5) + 1) as AccountColour;
}
