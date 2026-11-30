import * as THREE from 'three';
// Shared vocabulary, not a dependency on the inspector: measurement clicks use
// the SAME modifier semantics as element clicks (see `applySelection`).
import type { SelectionMode } from '../inspector/types';
import type { SnapTarget } from './snapCandidates';

/**
 * The bookkeeping half of the measurement tool: what measurements exist, which
 * models they belong to, which one is selected, and which are visible.
 *
 * Split out of `MeasurementTool` because that class needs a WebGLRenderer and
 * a 2D canvas context (for the label sprite) and so cannot be constructed in
 * jsdom — the same reason `orbitMath.ts` and `PivotState.ts` sit beside
 * `Viewer.ts`. Everything that decides *what should happen* lives here and is
 * unit-tested; `MeasurementTool` only draws the consequences.
 *
 * Records are an ordered array with stable ids, which is all a Solibri-style
 * measurements list panel would need if it is ever wanted (D5 left that open).
 */

/** How a measurement's distance was arrived at. */
export type MeasurementMode = 'direct' | 'orthogonal';

/**
 * What one end of a measurement caught, and what the glyph there should show.
 *
 * `direction` is carried only for an edge, and only because it is the one
 * thing the two endpoints cannot imply: for an orthogonal measurement the
 * drawn segment *is* the surface normal, so a face's orientation is
 * recoverable, and a vertex or a plain point has no orientation at all.
 */
export interface MeasurementEnd {
  target: SnapTarget;
  direction?: THREE.Vector3;
}

export interface MeasurementRecord {
  /** Stable for the lifetime of the measurement, including across a reload. */
  id: string;
  start: THREE.Vector3;
  end: THREE.Vector3;
  /**
   * The models the two endpoints were picked from — one id when both ends are
   * on the same model, two when the measurement spans models. Drives D15
   * (follow the model) and the D6 restore filter. Empty only for a record
   * built without model attribution, which stays permanently visible.
   */
  modelIds: string[];
  mode: MeasurementMode;
  startSnap: MeasurementEnd;
  endSnap: MeasurementEnd;
  /**
   * Where the reference surface was clicked, when that is not where the
   * measurement lands on it. Present only for a measurement taken
   * perpendicular to a surface.
   */
  anchor?: THREE.Vector3;
  /**
   * Which end `anchor` belongs to: the start when the surface was picked
   * first, the end when it was picked second (issue #93). Present exactly
   * when `anchor` is; sessions from before #93 only had start plates.
   */
  anchorAt?: 'start' | 'end';
}

/** What `add` needs beyond the two points. All optional; a bare call is a plain point-to-point. */
export interface MeasurementOptions {
  mode?: MeasurementMode;
  startSnap?: MeasurementEnd;
  endSnap?: MeasurementEnd;
  anchor?: THREE.Vector3;
  /** Which end `anchor` belongs to. Defaults to the start. */
  anchorAt?: 'start' | 'end';
}

/** The wire form persisted in the session (D6). Plain JSON, no THREE types. */
export interface SerializedMeasurement {
  id: string;
  start: [number, number, number];
  end: [number, number, number];
  modelIds: string[];
  /** Absent in sessions written before snapping existed. */
  mode?: MeasurementMode;
  startSnap?: SerializedEnd;
  endSnap?: SerializedEnd;
  anchor?: [number, number, number];
  /** Absent in sessions written before #93, whose plates were all at the start. */
  anchorAt?: 'start' | 'end';
}

export interface SerializedEnd {
  target: SnapTarget;
  direction?: [number, number, number];
}

/** What an end looks like when nothing was snapped — and what a legacy record becomes. */
const PLAIN_END: MeasurementEnd = { target: 'point' };

export class MeasurementStore {
  private records: MeasurementRecord[] = [];
  /**
   * Selected measurement ids, in click order. A Set rather than a single id so
   * Ctrl/Cmd+click can build a multi-selection and one `Delete` takes the lot
   * — BIMcollab does the same, and the alternative (delete them one at a time)
   * is the same "now redo all six" annoyance per-item delete exists to fix.
   */
  private selectedIds = new Set<string>();
  /** Models the user has switched off in the model tree (D15). */
  private hiddenModels = new Set<string>();
  private listeners: Array<() => void> = [];

  // ── Reads ──────────────────────────────────────────────────

  list(): readonly MeasurementRecord[] {
    return this.records;
  }

  size(): number {
    return this.records.length;
  }

  get(id: string): MeasurementRecord | undefined {
    return this.records.find((r) => r.id === id);
  }

  /** Selected ids in click order. Empty when nothing is selected. */
  getSelectedIds(): string[] {
    return [...this.selectedIds];
  }

  isSelected(id: string): boolean {
    return this.selectedIds.has(id);
  }

  selectedCount(): number {
    return this.selectedIds.size;
  }

  /**
   * D15, stricter rule: a measurement spanning two models is hidden while
   * EITHER model is hidden. A number on screen that refers to something the
   * user cannot see is worse than no number.
   */
  isVisible(record: MeasurementRecord): boolean {
    return record.modelIds.every((id) => !this.hiddenModels.has(id));
  }

  // ── Mutations ──────────────────────────────────────────────

  /**
   * Record a new measurement. `modelIds` is deduplicated so a same-model
   * measurement carries one id rather than the same id twice.
   */
  add(
    start: THREE.Vector3,
    end: THREE.Vector3,
    modelIds: readonly string[],
    options: MeasurementOptions = {},
  ): MeasurementRecord {
    const record: MeasurementRecord = {
      id: newId(),
      start: start.clone(),
      end: end.clone(),
      modelIds: [...new Set(modelIds)],
      mode: options.mode ?? 'direct',
      startSnap: cloneEnd(options.startSnap) ?? { ...PLAIN_END },
      endSnap: cloneEnd(options.endSnap) ?? { ...PLAIN_END },
      anchor: options.anchor?.clone(),
      anchorAt: options.anchor ? (options.anchorAt ?? 'start') : undefined,
    };
    this.records.push(record);
    this.notify();
    return record;
  }

  /** Remove one measurement. Returns whether anything was removed. */
  remove(id: string): boolean {
    const before = this.records.length;
    this.records = this.records.filter((r) => r.id !== id);
    if (this.records.length === before) return false;
    this.selectedIds.delete(id);
    this.notify();
    return true;
  }

  /** Remove everything. No-op (and no notification) when already empty. */
  clear(): boolean {
    if (this.records.length === 0 && this.selectedIds.size === 0) return false;
    this.records = [];
    this.selectedIds.clear();
    this.notify();
    return true;
  }

  /**
   * Apply a click to the measurement selection.
   *
   * The modes are `SelectionManager`'s, deliberately: `replace` for a plain
   * click, `add` (toggle) for Ctrl/Cmd, `remove` for Shift. Ctrl+click meaning
   * one thing on an element and another on a measurement, in the same
   * viewport, would be a bug in its own right.
   *
   * `null` deselects everything. An id the store does not hold is ignored
   * rather than stored as a dangling reference — except under `replace`, where
   * it still clears, matching "click empty space to deselect".
   */
  applySelection(id: string | null, mode: SelectionMode = 'replace'): void {
    const known = id !== null && this.get(id) !== undefined;
    const before = this.selectionKey();

    if (id === null || !known) {
      if (mode === 'replace') this.selectedIds.clear();
    } else if (mode === 'replace') {
      this.selectedIds.clear();
      this.selectedIds.add(id);
    } else if (mode === 'add') {
      // Toggle, so a mis-Ctrl-click is undone by repeating it.
      if (!this.selectedIds.delete(id)) this.selectedIds.add(id);
    } else {
      this.selectedIds.delete(id);
    }

    if (this.selectionKey() !== before) this.notify();
  }

  /**
   * `Delete` / `Backspace`: drop every selected measurement in one go.
   * Returns whether anything was removed.
   */
  removeSelected(): boolean {
    if (this.selectedIds.size === 0) return false;
    const doomed = this.selectedIds;
    this.selectedIds = new Set();
    this.records = this.records.filter((r) => !doomed.has(r.id));
    this.notify();
    return true;
  }

  /**
   * D15 — a model was removed, so every measurement that referenced it goes
   * with it. A spanning measurement is dropped when either of its models goes:
   * half a measurement is not a measurement.
   */
  onModelRemoved(modelId: string): boolean {
    this.hiddenModels.delete(modelId);
    const survivors = this.records.filter((r) => !r.modelIds.includes(modelId));
    if (survivors.length === this.records.length) return false;
    this.records = survivors;
    for (const id of [...this.selectedIds]) {
      if (!this.get(id)) this.selectedIds.delete(id);
    }
    this.notify();
    return true;
  }

  /**
   * D15 — a model was hidden or shown in the model tree. Notifies whenever the
   * set changes, because `MeasurementTool` has to re-evaluate every group's
   * visibility (a measurement can span this model and another).
   */
  setModelVisible(modelId: string, visible: boolean): void {
    const had = this.hiddenModels.has(modelId);
    if (visible === !had) return;
    if (visible) this.hiddenModels.delete(modelId);
    else this.hiddenModels.add(modelId);
    this.notify();
  }

  // ── Undo / redo (#64) ──────────────────────────────────────

  /**
   * The current measurements, as a value an undo step can hold. The array is
   * copied (`add` pushes onto the live one), but the records themselves are
   * never mutated once added, so sharing them is safe and a restored
   * measurement keeps its id.
   */
  snapshot(): readonly MeasurementRecord[] {
    return [...this.records];
  }

  /**
   * Put the measurements back to exactly `records`. A selected id that no
   * longer exists is dropped. Notifies, so the drawing follows through the
   * same path as every other change.
   */
  restore(records: readonly MeasurementRecord[]): void {
    this.records = [...records];
    for (const id of [...this.selectedIds]) {
      if (!this.get(id)) this.selectedIds.delete(id);
    }
    this.notify();
  }

  // ── Session persistence (D6) ───────────────────────────────

  serialize(): SerializedMeasurement[] {
    return this.records.map((r) => ({
      id: r.id,
      start: [r.start.x, r.start.y, r.start.z],
      end: [r.end.x, r.end.y, r.end.z],
      modelIds: [...r.modelIds],
      mode: r.mode,
      startSnap: serializeEnd(r.startSnap),
      endSnap: serializeEnd(r.endSnap),
      ...(r.anchor
        ? {
            anchor: [r.anchor.x, r.anchor.y, r.anchor.z] as [number, number, number],
            anchorAt: r.anchorAt ?? 'start',
          }
        : {}),
    }));
  }

  /**
   * Restore measurements from a session, dropping any whose models did not
   * come back (D6). World coordinates only mean something with the same
   * geometry loaded, so a measurement without its model is not restorable —
   * and restoring it anyway would leave a number floating in space.
   *
   * Replaces the current contents. Returns the records that survived.
   */
  deserialize(
    entries: readonly SerializedMeasurement[],
    liveModelIds: ReadonlySet<string>,
  ): readonly MeasurementRecord[] {
    this.records = entries
      .filter((e) => e.modelIds.length > 0 && e.modelIds.every((id) => liveModelIds.has(id)))
      .map((e) => ({
        id: e.id,
        start: new THREE.Vector3(...e.start),
        end: new THREE.Vector3(...e.end),
        modelIds: [...e.modelIds],
        // A session written before snapping existed carries none of this, and
        // reads back as the plain point-to-point it was.
        mode: e.mode ?? 'direct',
        startSnap: deserializeEnd(e.startSnap),
        endSnap: deserializeEnd(e.endSnap),
        anchor: e.anchor ? new THREE.Vector3(...e.anchor) : undefined,
        anchorAt: e.anchor ? (e.anchorAt === 'end' ? 'end' : 'start') : undefined,
      }));
    this.selectedIds.clear();
    this.notify();
    return this.records;
  }

  // ── Notification ───────────────────────────────────────────

  /**
   * Fires on every content, selection or visibility change. Same surface as
   * `ClippingTool.onStateChange` and for the same consumer: the
   * contextual-action tray needs to know when to offer "Clear measurements".
   */
  onChange(cb: () => void): () => void {
    this.listeners.push(cb);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== cb);
    };
  }

  dispose(): void {
    this.listeners = [];
    this.records = [];
    this.selectedIds.clear();
    this.hiddenModels.clear();
  }

  private notify(): void {
    for (const cb of [...this.listeners]) cb();
  }

  /**
   * Order-sensitive fingerprint of the selection, so `applySelection` can stay
   * silent when a click changed nothing (Shift on an unselected measurement,
   * a plain click on the one already selected). A tray that re-renders on
   * every no-op click churns for no reason.
   */
  private selectionKey(): string {
    return [...this.selectedIds].join('|');
  }
}

/**
 * `crypto.randomUUID` is what the model records already use, but it is absent
 * from insecure origins and older embedded webviews, and a measurement id only
 * has to be unique within one session's store.
 */
function newId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return uuid;
  return `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function cloneEnd(end: MeasurementEnd | undefined): MeasurementEnd | undefined {
  if (!end) return undefined;
  return { target: end.target, direction: end.direction?.clone() };
}

function serializeEnd(end: MeasurementEnd): SerializedEnd {
  const out: SerializedEnd = { target: end.target };
  if (end.direction) out.direction = [end.direction.x, end.direction.y, end.direction.z];
  return out;
}

function deserializeEnd(end: SerializedEnd | undefined): MeasurementEnd {
  if (!end) return { ...PLAIN_END };
  return {
    target: end.target,
    direction: end.direction ? new THREE.Vector3(...end.direction) : undefined,
  };
}
