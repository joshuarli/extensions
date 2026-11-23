import { afterEach, expect, it, vi } from "vitest";
import { RequestScheduler } from "../src/pacing.ts";
import { SafetyGate } from "../src/safety.ts";

afterEach(() => vi.useRealTimers());

it("waits for the preceding request and spaces request starts by two seconds", async () => {
  vi.useFakeTimers();
  const scheduler = new RequestScheduler(new SafetyGate());
  const starts: number[] = [];
  let finish = () => {};
  const first = scheduler.run(async () => { starts.push(performance.now()); await new Promise<void>((resolve) => { finish = resolve; }); });
  const second = scheduler.run(async () => { starts.push(performance.now()); });
  await vi.advanceTimersByTimeAsync(500);
  expect(starts).toHaveLength(1);
  finish();
  await vi.advanceTimersByTimeAsync(1549);
  expect(starts).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  await Promise.all([first, second]);
  expect(starts[1]! - starts[0]!).toBeGreaterThanOrEqual(2050);
});

it("refuses queued requests after a stop", async () => {
  vi.useFakeTimers();
  const gate = new SafetyGate();
  const scheduler = new RequestScheduler(gate);
  const started = vi.fn();
  await scheduler.run(async () => {});
  const queued = scheduler.run(async () => { started(); });
  const rejected = expect(queued).rejects.toThrow(/429/);
  gate.observe(429, "https://www.instagram.com/", "");
  await vi.advanceTimersByTimeAsync(2050);
  await rejected;
  expect(started).not.toHaveBeenCalled();
});
