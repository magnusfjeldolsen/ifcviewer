// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PageSelectionGuard, clearPageSelection, isEditingText } from '../src/ui/PageSelection';
import { KeyboardShortcuts } from '../src/ui/KeyboardShortcuts';

/** Highlight the text of `el`, as a drag across it would. */
function highlight(el: Element): void {
  const range = document.createRange();
  range.selectNodeContents(el);
  const sel = document.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
}

function selectedText(): string {
  return document.getSelection()?.toString() ?? '';
}

function pressEscape(target: EventTarget = document.body): KeyboardEvent {
  const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  target.dispatchEvent(e);
  return e;
}

describe('PageSelectionGuard (#127)', () => {
  let canvas: HTMLCanvasElement;
  let panel: HTMLDivElement;
  let guard: PageSelectionGuard;

  beforeEach(() => {
    document.body.innerHTML = '';
    canvas = document.createElement('canvas');
    panel = document.createElement('div');
    panel.textContent = 'Models  Snowdon  17254 objects';
    document.body.append(canvas, panel);
    guard = new PageSelectionGuard({ canvas });
  });

  afterEach(() => {
    guard.dispose();
    document.getSelection()?.removeAllRanges();
  });

  it('Esc clears highlighted page text', () => {
    highlight(panel);
    expect(selectedText()).toContain('Models');
    pressEscape();
    expect(selectedText()).toBe('');
  });

  it('Esc leaves the event alone, so the existing Esc action still runs', () => {
    const shortcuts = new KeyboardShortcuts();
    const cancel = vi.fn();
    shortcuts.register({ key: 'Escape', label: 'Cancel', action: cancel });
    highlight(panel);

    pressEscape();

    expect(cancel).toHaveBeenCalledTimes(1);
    expect(selectedText()).toBe('');
    shortcuts.dispose();
  });

  it('Esc still clears when another listener stops the event on the way', () => {
    const stopper = (e: Event) => e.stopPropagation();
    panel.addEventListener('keydown', stopper);
    highlight(panel);
    pressEscape(panel);
    expect(selectedText()).toBe('');
    panel.removeEventListener('keydown', stopper);
  });

  it('Esc does not touch the selection inside a text field being edited', () => {
    const input = document.createElement('input');
    input.type = 'search';
    input.value = 'concrete';
    document.body.append(input);
    input.focus();
    input.setSelectionRange(0, 8);
    const removeAll = vi.spyOn(document.getSelection()!, 'removeAllRanges');

    pressEscape(input);

    expect(removeAll).not.toHaveBeenCalled();
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 8]);
  });

  it('other keys leave the highlight alone', () => {
    highlight(panel);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    expect(selectedText()).toContain('Models');
  });

  it('a press in the 3D view clears highlighted page text', () => {
    highlight(panel);
    canvas.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(selectedText()).toBe('');
  });

  it('a press elsewhere on the page does not clear it', () => {
    highlight(panel);
    panel.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(selectedText()).toContain('Models');
  });

  it('a text selection never starts on the canvas', () => {
    const e = new Event('selectstart', { bubbles: true, cancelable: true });
    canvas.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
  });

  it('dispose removes the listeners', () => {
    guard.dispose();
    highlight(panel);
    pressEscape();
    canvas.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(selectedText()).toContain('Models');
  });
});

describe('clearPageSelection', () => {
  beforeEach(() => {
    document.body.innerHTML = '<p id="p">Some text</p>';
  });

  it('reports whether anything was cleared', () => {
    expect(clearPageSelection()).toBe(false);
    highlight(document.getElementById('p')!);
    expect(clearPageSelection()).toBe(true);
    expect(selectedText()).toBe('');
  });

  it('a focused checkbox does not block clearing', () => {
    const box = document.createElement('input');
    box.type = 'checkbox';
    document.body.append(box);
    box.focus();
    highlight(document.getElementById('p')!);
    expect(clearPageSelection()).toBe(true);
  });
});

describe('isEditingText', () => {
  it('is true for text fields and contenteditable, false for controls', () => {
    const text = document.createElement('input');
    const box = document.createElement('input');
    box.type = 'checkbox';
    const area = document.createElement('textarea');
    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    const inner = document.createElement('span');
    editable.append(inner);
    const button = document.createElement('button');

    expect(isEditingText(text)).toBe(true);
    expect(isEditingText(area)).toBe(true);
    expect(isEditingText(inner)).toBe(true);
    expect(isEditingText(box)).toBe(false);
    expect(isEditingText(button)).toBe(false);
    expect(isEditingText(null)).toBe(false);
  });
});
