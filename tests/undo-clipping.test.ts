// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as THREE from 'three';
import { HistoryManager } from '../src/core/history/HistoryManager';
import { ClippingTool } from '../src/tools/ClippingTool';
import { HistoryShortcuts } from '../src/ui/HistoryShortcuts';

/**
 * Issue #64: the section plane joins the shared undo history. Placing it,
 * removing it and one handle drag (pointer-down to pointer-up) are a step
 * each, and undo / redo put the handle back with the plane.
 */

let mockHit: THREE.Intersection | null = null;
vi.mock('../src/utils/raycast', () => ({
  raycastVisible: () => mockHit,
}));

function hitWithNormal(normal: THREE.Vector3, point = new THREE.Vector3()): THREE.Intersection {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
  mesh.updateMatrixWorld(true);
  return {
    distance: 1,
    point,
    object: mesh,
    face: { a: 0, b: 1, c: 2, normal: normal.clone(), materialIndex: 0 },
  } as THREE.Intersection;
}

describe('section plane undo / redo (#64)', () => {
  let canvas: HTMLCanvasElement;
  let scene: THREE.Scene;
  let renderer: THREE.WebGLRenderer;
  let history: HistoryManager;
  let tool: ClippingTool;

  beforeEach(() => {
    // Looking down -z at a floor-like plane: its normal (y) is vertical on
    // screen, so dragging up and down moves it.
    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
    camera.position.set(0, 0, 5);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld(true);
    canvas = document.createElement('canvas');
    canvas.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0 }) as DOMRect;
    canvas.setPointerCapture = () => {};
    canvas.releasePointerCapture = () => {};
    document.body.appendChild(canvas);
    scene = new THREE.Scene();
    renderer = { clippingPlanes: [] as THREE.Plane[], localClippingEnabled: false } as unknown as THREE.WebGLRenderer;
    history = new HistoryManager();
    tool = new ClippingTool({ renderer, scene, camera, canvas, history });
    tool.activate(); // enters placing mode
  });

  afterEach(() => {
    tool.dispose();
    canvas.remove();
    mockHit = null;
  });

  function place(normal = new THREE.Vector3(0, 1, 0), point = new THREE.Vector3()): void {
    mockHit = hitWithNormal(normal, point);
    canvas.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
    mockHit = null;
  }

  const pointer = (type: string, x: number, y: number) =>
    canvas.dispatchEvent(new PointerEvent(type, { button: 0, pointerId: 1, clientX: x, clientY: y, bubbles: true }));

  /** Grab the handle at the centre, move through `ys`, let go at the last. */
  function drag(...ys: number[]): void {
    pointer('pointerdown', 50, 50);
    for (const y of ys) pointer('pointermove', 50, y);
    pointer('pointerup', 50, ys[ys.length - 1] ?? 50);
  }

  const constant = () => tool.getClipPlane()!.constant;
  const handles = () => scene.children.filter((c) => c.userData.isClipHelper);
  /** Where the handle is drawn, as a signed distance from the plane. */
  const handleOffPlane = () => tool.getClipPlane()!.distanceToPoint(handles()[0].position);

  it('placing a plane is one step; undo removes plane and handle, redo puts both back', () => {
    place();
    const placed = tool.getPlaneState();
    expect(history.canUndo()).toBe(true);

    history.undo();
    expect(tool.hasClipPlane()).toBe(false);
    expect(renderer.clippingPlanes).toEqual([]);
    expect(handles()).toHaveLength(0);

    history.redo();
    expect(tool.getPlaneState()).toEqual(placed);
    expect(renderer.clippingPlanes).toHaveLength(1);
    expect(handles()).toHaveLength(1);
  });

  it('removing the plane is one step, and undo brings back where it had been dragged to', () => {
    place();
    drag(40, 30);
    const dragged = tool.getPlaneState();

    tool.clearClipPlane();
    expect(tool.hasClipPlane()).toBe(false);

    history.undo();
    expect(tool.getPlaneState()).toEqual(dragged);
    expect(handles()).toHaveLength(1);
    expect(handleOffPlane()).toBeCloseTo(0);

    history.redo();
    expect(tool.hasClipPlane()).toBe(false);
    expect(handles()).toHaveLength(0);
  });

  it('one drag is one step holding the positions before and after, however many moves it took', () => {
    place();
    const start = constant();
    const push = vi.spyOn(history, 'push');

    pointer('pointerdown', 50, 50);
    for (let y = 49; y >= 30; y--) pointer('pointermove', 50, y);
    // Nothing is recorded while the handle is held.
    expect(push).not.toHaveBeenCalled();
    pointer('pointerup', 50, 30);
    expect(push).toHaveBeenCalledTimes(1);

    const end = constant();
    expect(end).not.toBeCloseTo(start);

    history.undo();
    expect(constant()).toBe(start);
    expect(handleOffPlane()).toBeCloseTo(0);

    history.redo();
    expect(constant()).toBe(end);
    expect(handleOffPlane()).toBeCloseTo(0);

    // The drag's undo leaves the placement itself in the history.
    history.undo();
    history.undo();
    expect(tool.hasClipPlane()).toBe(false);
  });

  it('a drag that ends where it started records nothing', () => {
    place();
    const push = vi.spyOn(history, 'push');
    drag(); // press and release without moving
    drag(40, 50); // out and back
    expect(push).not.toHaveBeenCalled();
  });

  it('a drag after an undo clears the redo future', () => {
    place();
    drag(40);
    history.undo();
    expect(history.canRedo()).toBe(true);
    drag(60);
    expect(history.canRedo()).toBe(false);
  });

  it('the handle still drags after an undo or redo has rebuilt it', () => {
    place();
    tool.clearClipPlane();
    history.undo();
    tool.update();
    const restored = constant();
    drag(40);
    expect(constant()).not.toBeCloseTo(restored);
  });

  it('re-placing replaces the old plane in one step', () => {
    place(new THREE.Vector3(0, 1, 0));
    const first = tool.getPlaneState();
    tool.enterPlacingMode();
    place(new THREE.Vector3(1, 0, 0), new THREE.Vector3(2, 0, 0));
    const second = tool.getPlaneState();

    history.undo();
    expect(tool.getPlaneState()).toEqual(first);
    expect(handles()).toHaveLength(1);

    history.redo();
    expect(tool.getPlaneState()).toEqual(second);
    expect(handles()).toHaveLength(1);
  });

  it('undo and redo tell the observers, so counts and the tray follow', () => {
    place();
    drag(40);
    const state = vi.fn();
    const moved = vi.fn();
    tool.onStateChange(state);
    tool.onPlaneMoved(moved);

    history.undo(); // the drag
    expect(moved).toHaveBeenCalledTimes(1);
    history.undo(); // the placement
    expect(state).toHaveBeenCalledTimes(1);
  });
});

describe('section plane undo — gestures in progress and placing again (#64 review)', () => {
  let canvas: HTMLCanvasElement;
  let history: HistoryManager;
  let tool: ClippingTool;
  let shortcuts: HistoryShortcuts;

  beforeEach(() => {
    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
    camera.position.set(0, 0, 5);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld(true);
    canvas = document.createElement('canvas');
    canvas.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0 }) as DOMRect;
    canvas.setPointerCapture = () => {};
    canvas.releasePointerCapture = () => {};
    document.body.appendChild(canvas);
    const renderer = { clippingPlanes: [] as THREE.Plane[], localClippingEnabled: false } as unknown as THREE.WebGLRenderer;
    history = new HistoryManager();
    tool = new ClippingTool({ renderer, scene: new THREE.Scene(), camera, canvas, history });
    // The same chain App wires: a pending measurement first, then the handle.
    const noPendingMeasurement = () => false;
    shortcuts = new HistoryShortcuts(history, {
      interceptUndo: () => noPendingMeasurement() || tool.cancelDrag(),
    });
    tool.activate();
  });

  afterEach(() => {
    shortcuts.dispose();
    tool.dispose();
    canvas.remove();
    mockHit = null;
  });

  const place = () => {
    mockHit = hitWithNormal(new THREE.Vector3(0, 1, 0));
    canvas.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
    mockHit = null;
  };
  const pointer = (type: string, y: number) =>
    canvas.dispatchEvent(new PointerEvent(type, { button: 0, pointerId: 1, clientX: 50, clientY: y, bubbles: true }));
  const ctrl = (key: string) =>
    document.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true, cancelable: true }));
  const constant = () => tool.getClipPlane()!.constant;

  it('Ctrl+Z mid-drag puts the plane back where the drag began and undoes nothing else', () => {
    place();
    pointer('pointerdown', 50);
    pointer('pointermove', 40);
    pointer('pointerup', 40); // first drag: one step
    const afterFirst = constant();
    const push = vi.spyOn(history, 'push');

    pointer('pointerdown', 40); // grab the handle where the first drag left it
    expect(tool.isDragging()).toBe(true);
    pointer('pointermove', 25);
    expect(constant()).not.toBeCloseTo(afterFirst);

    ctrl('z');
    expect(tool.isDragging()).toBe(false);
    expect(constant()).toBe(afterFirst);
    expect(push).not.toHaveBeenCalled();
    expect(history.canRedo()).toBe(false);

    // Letting go afterwards records nothing either, and the first drag is
    // still the next thing to undo.
    pointer('pointerup', 25);
    expect(push).not.toHaveBeenCalled();
    ctrl('z');
    expect(constant()).not.toBe(afterFirst);
    expect(tool.hasClipPlane()).toBe(true);
  });

  it('Ctrl+Z mid-drag leaves an existing redo future alone', () => {
    place();
    pointer('pointerdown', 50);
    pointer('pointermove', 40);
    pointer('pointerup', 40);
    history.undo();
    expect(history.canRedo()).toBe(true);
    pointer('pointerdown', 50);
    expect(tool.isDragging()).toBe(true);
    pointer('pointermove', 45);
    ctrl('z');
    expect(history.canRedo()).toBe(true);
  });

  it('after undoing the plane with the tool on, a click places a new one', () => {
    place();
    history.undo();
    expect(tool.hasClipPlane()).toBe(false);
    place();
    expect(tool.hasClipPlane()).toBe(true);
  });

  it('after "Remove clipping" with the tool on, a click places a new one', () => {
    place();
    tool.clearClipPlane();
    place();
    expect(tool.hasClipPlane()).toBe(true);
  });

  it('redo of a placement leaves the tool as a click would: handle drags, clicks do not re-place', () => {
    place();
    const placed = tool.getPlaneState();
    history.undo();
    history.redo();
    mockHit = hitWithNormal(new THREE.Vector3(1, 0, 0));
    canvas.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
    mockHit = null;
    expect(tool.getPlaneState()).toEqual(placed);
    tool.update();
    pointer('pointerdown', 50);
    expect(tool.isDragging()).toBe(true);
    pointer('pointerup', 50);
  });

  it('with the tool off, removing the plane does not start placing', () => {
    place();
    tool.deactivate();
    tool.clearClipPlane();
    place();
    expect(tool.hasClipPlane()).toBe(false);
  });
});
