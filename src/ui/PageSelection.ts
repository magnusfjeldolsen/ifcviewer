/**
 * Page text highlight (#127): keeps working in the 3D view from leaving the
 * page's text highlighted, and gives two easy ways to clear it — Esc, and a
 * click in the view.
 *
 * Most of the prevention is CSS (controls are `user-select: none`, the text
 * people copy opts back in). This module is the behaviour on top:
 *
 *  - Esc clears highlighted page text. It listens in the capture phase and
 *    never calls preventDefault or stops the event, so every other Esc
 *    handler (leaving a tool, flying, placement, menus) runs exactly as before.
 *  - A press on the canvas clears it. The browser does not do this by itself:
 *    the view's pointer capture keeps a canvas press from touching the page
 *    selection, so the highlight used to survive any number of clicks there.
 *  - A selection never starts on the canvas.
 *
 * A text field the user is editing keeps its own selection: when focus is in
 * one, nothing is cleared.
 */

/** Input types whose text the user edits and selects themselves. */
const TEXT_INPUT_TYPES = new Set([
  'text', 'search', 'url', 'email', 'tel', 'password', 'number',
]);

/** True when `el` is a field whose text the user is editing. */
export function isEditingText(el: Element | null): boolean {
  if (!el || typeof HTMLElement === 'undefined' || !(el instanceof HTMLElement)) return false;
  if (el instanceof HTMLTextAreaElement) return true;
  if (el instanceof HTMLInputElement) return TEXT_INPUT_TYPES.has(el.type);
  if (el.isContentEditable) return true;
  // jsdom only reports isContentEditable for laid-out elements; walk the attribute.
  for (let n: HTMLElement | null = el; n; n = n.parentElement) {
    const attr = n.getAttribute('contenteditable');
    if (attr !== null && attr !== 'false') return true;
  }
  return false;
}

/**
 * Clear any highlighted text on the page, unless focus is in a text field
 * (whose selection is the user's). Returns true when something was cleared.
 */
export function clearPageSelection(doc: Document = document): boolean {
  if (isEditingText(doc.activeElement)) return false;
  const sel = doc.getSelection();
  if (!sel || sel.rangeCount === 0) return false;
  if (sel.isCollapsed) return false;
  sel.removeAllRanges();
  return true;
}

export interface PageSelectionGuardOptions {
  /** The 3D view. A press on it clears highlighted text. */
  canvas: HTMLElement;
  doc?: Document;
}

export class PageSelectionGuard {
  private readonly doc: Document;
  private readonly canvas: HTMLElement;

  constructor(options: PageSelectionGuardOptions) {
    this.doc = options.doc ?? document;
    this.canvas = options.canvas;
    // Capture on the window: runs before, and regardless of, handlers that
    // stop propagation on the way down.
    this.doc.defaultView?.addEventListener('keydown', this.onKeyDown, { capture: true });
    this.canvas.addEventListener('pointerdown', this.onPointerDown, { capture: true });
    this.canvas.addEventListener('selectstart', this.onSelectStart);
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return;
    clearPageSelection(this.doc);
  };

  private onPointerDown = (): void => {
    clearPageSelection(this.doc);
  };

  private onSelectStart = (e: Event): void => {
    e.preventDefault();
  };

  dispose(): void {
    this.doc.defaultView?.removeEventListener('keydown', this.onKeyDown, { capture: true });
    this.canvas.removeEventListener('pointerdown', this.onPointerDown, { capture: true });
    this.canvas.removeEventListener('selectstart', this.onSelectStart);
  }
}
