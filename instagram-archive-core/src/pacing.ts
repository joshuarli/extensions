import type { SafetyGate } from "./safety.ts";

export class RequestScheduler {
  readonly #gate: SafetyGate;
  #tail: Promise<void> = Promise.resolve();
  #lastStart: number | null = null;

  constructor(gate: SafetyGate) { this.#gate = gate; }

  idle(): Promise<void> { return this.#tail; }

  async run<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.#tail;
    let release: () => void = () => {};
    this.#tail = new Promise<void>((resolve) => { release = resolve; });
    try {
      await this.#gate.guard(previous);
      this.#gate.check();
      const wait = this.#lastStart === null ? 0 : Math.max(0, 2050 - (performance.now() - this.#lastStart));
      if (wait) await this.#gate.guard(new Promise<void>((resolve) => setTimeout(resolve, wait)));
      this.#gate.check();
      this.#lastStart = performance.now();
      return await this.#gate.guard(operation());
    } finally {
      release();
    }
  }
}
