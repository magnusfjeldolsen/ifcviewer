// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import * as THREE from 'three';
import { HistoryManager } from '../src/core/history/HistoryManager';
import { MeasurementTool } from '../src/tools/MeasurementTool';
import { HistoryShortcuts } from '../src/ui/HistoryShortcuts';

/**
 * Issue #64: measurements join the shared undo history. One finished
 * measurement, one delete and one clear are a step each; a half-placed
 * measurement is not in the history, and Ctrl+Z cancels it instead.
 */

// Every click lands on whatever `mockHit` says, so a test places points by
// setting the world position and clicking.
let mockPoint: THREE.Vector3 | null = null;
const surface = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
vi.mock('../src/utils/raycast', () => ({
  raycastVisible: () =>
    mockPoint ? ({ distance: 1, point: mockPoint.clone(), object: surface } as THREE.Intersection) : null,
}));

// The label sprite draws text on a 2D canvas, which jsdom does not have.
const fakeContext = {
  font: '',
  fillStyle: '',
  textAlign: '',
  textBaseline: '',
  measureText: () => ({ width: 100 }),
  beginPath: () => {},
  moveTo: () => {},
  lineTo: () => {},
  quadraticCurveTo: () => {},
  closePath: () => {},
  fill: () => {},
  fillText: () => {},
};
beforeAll(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => fakeContext) as never);
});
afterAll(() => {
  vi.restoreAllMocks();
});

describe('measurement undo / redo (#64)', () => {
  let scene: THREE.Scene;
  let canvas: HTMLCanvasElement;
  let history: HistoryManager;
  let tool: MeasurementTool;
  let shortcuts: HistoryShortcuts;

  beforeEach(() => {
    scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1000);
    camera.position.set(0, 0, 20);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld(true);
    canvas = document.createElement('canvas');
    canvas.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0 }) as DOMRect;
    document.body.appendChild(canvas);
    history = new HistoryManager();
    tool = new MeasurementTool({
      renderer: {} as THREE.WebGLRenderer,
      scene,
      camera,
      canvas,
      history,
      snappingEnabled: () => false,
    });
    tool.activate();
    shortcuts = new HistoryShortcuts(history, { interceptUndo: () => tool.cancelPendingPlacement() });
  });

  afterEach(() => {
    shortcuts.dispose();
    tool.dispose();
    canvas.remove();
    mockPoint = null;
  });

  function clickAt(x: number, y: number, z = 0): void {
    mockPoint = new THREE.Vector3(x, y, z);
    canvas.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: 50, clientY: 50, bubbles: true }));
    canvas.dispatchEvent(new PointerEvent('pointerup', { button: 0, clientX: 50, clientY: 50, bubbles: true }));
    mockPoint = null;
  }

  function measure(from: [number, number], to: [number, number]): void {
    clickAt(...from);
    clickAt(...to);
  }

  const ctrlZ = () =>
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
  const ctrlY = () =>
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'y', ctrlKey: true, bubbles: true, cancelable: true }));

  const ids = () => tool.serialize().map((m) => m.id);

  /** Labels actually on screen: one per drawn measurement, plus any preview. */
  function visibleLabels(): number {
    let n = 0;
    scene.traverseVisible((o) => {
      if (o instanceof THREE.Sprite) n++;
    });
    return n;
  }

  it('a finished measurement is one step: undo removes it whole, redo brings back the same one', () => {
    measure([0, 0], [3, 4]);
    const [id] = ids();
    const before = tool.serialize();
    expect(history.canUndo()).toBe(true);
    expect(visibleLabels()).toBe(1);

    ctrlZ();
    expect(ids()).toEqual([]);
    expect(visibleLabels()).toBe(0);
    expect(history.canUndo()).toBe(false);

    ctrlY();
    expect(ids()).toEqual([id]);
    expect(tool.serialize()).toEqual(before);
    expect(visibleLabels()).toBe(1);
  });

  it('placing the first end records nothing', () => {
    clickAt(0, 0);
    expect(history.canUndo()).toBe(false);
  });

  it('Ctrl+Z mid-placement cancels the pending end and undoes nothing else', () => {
    measure([0, 0], [3, 4]);
    clickAt(10, 0); // first end of a second measurement

    ctrlZ();
    expect(ids()).toHaveLength(1); // the finished one survives
    expect(history.canUndo()).toBe(true);
    expect(history.canRedo()).toBe(false);

    // Back to waiting for a first click: the next two clicks make a fresh one.
    measure([20, 0], [20, 5]);
    expect(ids()).toHaveLength(2);
    expect(tool.serialize()[1].start).toEqual([20, 0, 0]);

    // And with nothing pending, Ctrl+Z is an ordinary undo again.
    ctrlZ();
    expect(ids()).toHaveLength(1);
  });

  it('deleting the selected measurements is one step', () => {
    measure([0, 0], [3, 4]);
    measure([10, 0], [10, 2]);
    const all = ids();
    tool.selectMeasurement(all[0]);
    tool.selectMeasurement(all[1], 'add');

    expect(tool.removeSelectedMeasurement()).toBe(true);
    expect(ids()).toEqual([]);
    expect(visibleLabels()).toBe(0);

    history.undo();
    expect(ids()).toEqual(all);
    expect(visibleLabels()).toBe(2);
    // Undo again takes the second measurement, not half of the delete.
    history.undo();
    expect(ids()).toEqual([all[0]]);

    history.redo();
    history.redo();
    expect(ids()).toEqual([]);
  });

  it('"Clear measurements" is one step', () => {
    measure([0, 0], [3, 4]);
    measure([10, 0], [10, 2]);
    const all = ids();

    tool.clearMeasurements();
    expect(ids()).toEqual([]);

    history.undo();
    expect(ids()).toEqual(all);
    expect(visibleLabels()).toBe(2);

    history.redo();
    expect(ids()).toEqual([]);
    expect(visibleLabels()).toBe(0);
  });

  it('clearing when there is nothing to clear records nothing', () => {
    tool.clearMeasurements();
    expect(history.canUndo()).toBe(false);
  });

  it('a new measurement after an undo clears the redo future', () => {
    measure([0, 0], [3, 4]);
    history.undo();
    expect(history.canRedo()).toBe(true);

    measure([10, 0], [10, 2]);
    expect(history.canRedo()).toBe(false);
    expect(ids()).toHaveLength(1);
  });

  it('undo drops a selection that pointed at the removed measurement', () => {
    measure([0, 0], [3, 4]);
    tool.selectMeasurement(ids()[0]);
    history.undo();
    expect(tool.getSelectedMeasurementIds()).toEqual([]);
  });
});
