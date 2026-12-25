import { Command } from "cmdk";
import { useEffect, useRef } from "react";

import Icon, { type IconName } from "./Icon";
import Dialog from "./ui/Dialog";

export interface PaletteCommand {
  id: string;
  group: "Switch to" | "Go to" | "Actions";
  icon: IconName;
  label: string;
  /** Right-aligned detail, e.g. "23% left". */
  meta?: string;
  /** Extra words that should match, e.g. the masked email of an aliased account. */
  keywords?: string[];
  run: () => void;
}

const GROUPS: PaletteCommand["group"][] = ["Switch to", "Go to", "Actions"];

/** Every typed word has to start a word of the command. Scattered letters would let "paste" switch accounts. */
function matches(value: string, search: string, keywords: string[] = []): number {
  const words = [value, ...keywords].join(" ").toLowerCase().split(/\s+/);
  return search.toLowerCase().trim().split(/\s+/).every((typed) => words.some((word) => word.startsWith(typed))) ? 1 : 0;
}

/**
 * ⌘K / Ctrl+K: switch accounts, move between screens and run the common
 * actions without the mouse — the audience lives on the keyboard.
 *
 * Filtering, keyboard navigation and the combobox semantics come from `cmdk`
 * (a combobox with active-descendant is the pattern most often hand-rolled
 * wrong); the modal shell is the app's native `<dialog>`. Every command is an
 * explicit choice confirmed with Enter or a click — nothing runs on open.
 *
 * Default-exported for `React.lazy`, so `cmdk` loads the first time the
 * palette opens rather than with the app.
 */
export default function CommandPalette({ open, commands, onClose }: { open: boolean; commands: PaletteCommand[]; onClose: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  // Opening the dialog focuses its first focusable part, which is not the box you type in.
  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);

  return (
    <Dialog open={open} onClose={onClose} label="Search" className="cmd">
      <Command label="Search or do something" loop filter={matches}>
        <Command.Input ref={input} placeholder="Search or do something" />
        <Command.List>
          <Command.Empty>Nothing matches. Try an account name.</Command.Empty>
          {GROUPS.map((group) => {
            const items = commands.filter((c) => c.group === group);
            if (items.length === 0) return null;
            return (
              <Command.Group key={group} heading={group}>
                {items.map((command) => (
                  <Command.Item
                    key={command.id}
                    value={`${group} ${command.label}`}
                    keywords={command.keywords}
                    onSelect={() => {
                      onClose();
                      command.run();
                    }}
                  >
                    <Icon name={command.icon} />
                    <span>{command.label}</span>
                    {command.meta ? <span className="meta">{command.meta}</span> : null}
                  </Command.Item>
                ))}
              </Command.Group>
            );
          })}
        </Command.List>
      </Command>
    </Dialog>
  );
}
