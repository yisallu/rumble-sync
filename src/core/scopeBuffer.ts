export const STROKE_NONE = 0;
export const STROKE_REVERSAL = 1;
export const STROKE_ONSET = 2;
export const STROKE_PREDICTED = 3;

/**
 * Fixed-size ring buffer holding the recent motion/output history for the
 * oscilloscope. The UI reads it directly on its own rAF loop, bypassing React
 * state entirely.
 */
export class ScopeBuffer {
  readonly capacity: number;
  readonly time: Float64Array;
  readonly signal: Float32Array;
  readonly output: Float32Array;
  readonly stroke: Uint8Array;
  private head = 0;
  private count = 0;

  constructor(capacity = 480) {
    this.capacity = capacity;
    this.time = new Float64Array(capacity);
    this.signal = new Float32Array(capacity);
    this.output = new Float32Array(capacity);
    this.stroke = new Uint8Array(capacity);
  }

  clear() {
    this.head = 0;
    this.count = 0;
  }

  push(time: number, signal: number, output: number, stroke: number) {
    this.time[this.head] = time;
    this.signal[this.head] = signal;
    this.output[this.head] = output;
    this.stroke[this.head] = stroke;
    this.head = (this.head + 1) % this.capacity;
    if (this.count < this.capacity) this.count += 1;
  }

  get size() {
    return this.count;
  }

  /** Iterate samples oldest → newest. */
  forEach(callback: (time: number, signal: number, output: number, stroke: number) => void) {
    const start = (this.head - this.count + this.capacity) % this.capacity;
    for (let offset = 0; offset < this.count; offset += 1) {
      const index = (start + offset) % this.capacity;
      callback(this.time[index], this.signal[index], this.output[index], this.stroke[index]);
    }
  }
}
