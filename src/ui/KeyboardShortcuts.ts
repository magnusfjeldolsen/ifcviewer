export interface ShortcutEntry {
  key: string;
  label: string;
  description?: string;
  /**
   * Fire only for the bare key: not with Ctrl, Cmd or Alt held. For a mode
   * toggle, where Ctrl+G (the browser's find-next) must not flip the mode.
   */
  plainOnly?: boolean;
  action: () => void;
}

/**
 * Letters whose Ctrl/Cmd chord is the browser's and must reach it untouched,
 * whatever single-key shortcut shares the letter: Ctrl+C copies highlighted
 * text, Ctrl+P prints (#127). Without this, C started a section cut and P the
 * position marker, and the preventDefault below swallowed the copy or print.
 */
const BROWSER_CHORDS = new Set(['c', 'p']);

export class KeyboardShortcuts {
  private shortcuts = new Map<string, ShortcutEntry>();
  private listener: (e: KeyboardEvent) => void;

  constructor() {
    this.listener = (e: KeyboardEvent) => {
      // Don't fire shortcuts when typing in inputs
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      // One press, one action. A held key's auto-repeat would toggle a mode
      // (G, V, ?) on and off many times a second, and repeat a deletion.
      if (e.repeat) return;

      // Match case-insensitively for letter keys
      const entry = this.shortcuts.get(e.key) ?? this.shortcuts.get(e.key.toLowerCase());
      if (entry) {
        if (entry.plainOnly && (e.ctrlKey || e.metaKey || e.altKey)) return;
        if ((e.ctrlKey || e.metaKey) && BROWSER_CHORDS.has(e.key.toLowerCase())) return;
        e.preventDefault();
        entry.action();
      }
    };
    document.addEventListener('keydown', this.listener);
  }

  register(entry: ShortcutEntry): void {
    this.shortcuts.set(entry.key, entry);
  }

  unregister(key: string): void {
    this.shortcuts.delete(key);
  }

  getAll(): ShortcutEntry[] {
    return Array.from(this.shortcuts.values());
  }

  dispose(): void {
    document.removeEventListener('keydown', this.listener);
    this.shortcuts.clear();
  }
}
