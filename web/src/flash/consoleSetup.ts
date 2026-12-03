/**
 * After a flash: settings written through the device's own serial console (the workshop
 * flash, docs/design/ota.md "Workshop USB flash"). The flasher writes the ordinary
 * release images, which keep the board's saved settings (Wi-Fi, name, mesh, key state),
 * then types each step's command and waits for the line that confirms it, e.g.
 * `OTA DEBUG ON` -> `[ota] debug mode ON`.
 *
 * DOM-free: the browser's SerialPort is adapted to ConsoleIo in espFlasher.ts, and the
 * tests drive a fake.
 */

/** One console step: a command line, and the text its confirmation line contains. */
export interface ConsoleStep {
  send: string;
  expect: string;
}

/** A serial console, open: decoded text as it arrives, and a way to type. */
export interface ConsoleIo {
  /** The next text received, or null when nothing came within `timeoutMs`. */
  read(timeoutMs: number): Promise<string | null>;
  write(text: string): Promise<void>;
}

export interface ConsoleTiming {
  /** Let the device boot (and a P4 reflash its C6) before the first command. */
  bootMs: number;
  /** How long to wait for a step's confirmation after typing it. */
  expectMs: number;
  /** Typed this many times before the step fails (a console still booting drops lines). */
  tries: number;
  now: () => number;
}

export const DEFAULT_CONSOLE_TIMING: ConsoleTiming = {
  bootMs: 8000,
  expectMs: 4000,
  tries: 8,
  now: () => Date.now(),
};

export class ConsoleStepError extends Error {
  constructor(readonly step: ConsoleStep) {
    super(`The board never confirmed "${step.send}" on its console (expected "${step.expect}").`);
    this.name = "ConsoleStepError";
  }
}

/** Read and drop everything for `ms` (the boot log), keeping the tail for matching. */
async function drain(io: ConsoleIo, ms: number, now: () => number): Promise<void> {
  const end = now() + ms;
  while (now() < end) {
    await io.read(Math.max(1, Math.min(250, end - now())));
  }
}

/** Whether `expect` shows up in what arrives within `ms`. */
async function waitFor(io: ConsoleIo, expect: string, ms: number, now: () => number): Promise<boolean> {
  const end = now() + ms;
  let seen = "";
  while (now() < end) {
    const got = await io.read(Math.max(1, Math.min(250, end - now())));
    if (got === null) continue;
    seen += got;
    if (seen.includes(expect)) return true;
    // Keep only a tail long enough to hold a match split across reads.
    if (seen.length > 4096) seen = seen.slice(-Math.max(256, expect.length * 2));
  }
  return false;
}

/** Run every step in order; throws ConsoleStepError on the first one never confirmed. */
export async function runConsoleSteps(
  io: ConsoleIo,
  steps: readonly ConsoleStep[],
  log: (line: string) => void,
  timing: ConsoleTiming = DEFAULT_CONSOLE_TIMING,
): Promise<void> {
  if (steps.length === 0) return;
  log("Waiting for the board to boot…");
  await drain(io, timing.bootMs, timing.now);
  for (const step of steps) {
    let ok = false;
    for (let attempt = 1; attempt <= timing.tries && !ok; attempt++) {
      log(`Console: ${step.send}${attempt > 1 ? ` (try ${attempt})` : ""}`);
      await io.write(`${step.send}\r\n`);
      ok = await waitFor(io, step.expect, timing.expectMs, timing.now);
    }
    if (!ok) throw new ConsoleStepError(step);
    log(`Confirmed: ${step.expect}`);
  }
}
