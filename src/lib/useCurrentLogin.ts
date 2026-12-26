import { useEffect, useState } from "react";

import { getCurrentLogin } from "@/lib/api";
import type { CurrentLogin } from "@/types";

/** Who Claude Code is signed in as. Read again when `when` changes and when the window comes back to the front. */
export function useCurrentLogin(...when: unknown[]): CurrentLogin | null {
  const [login, setLogin] = useState<CurrentLogin | null>(null);

  useEffect(() => {
    let current = true;
    const look = () => {
      getCurrentLogin()
        .then((found) => current && setLogin(found))
        .catch(() => current && setLogin(null));
    };
    look();
    window.addEventListener("focus", look);
    return () => {
      current = false;
      window.removeEventListener("focus", look);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, when);

  return login;
}
