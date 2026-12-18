// One Modbus RTU conversation over an open Web Serial port: a request goes
// out, its reply is read back byte by byte until it is complete (or times
// out), and only then the next request goes out. Requests run one at a time
// in call order; a failed one (timeout, CRC, broken reply) is sent again up
// to `retries` times. No DOM; time and timers are injected.
//
// Between two frames the line stays quiet for at least GAP_MS (Modbus RTU
// needs 3.5 character times, ~2 ms at 19200 baud).
import type { SerialPortLike } from "../tcode/serial.d.ts";
import type { Timers } from "../util/timers.ts";
import { BAUD_RATE, expectedReplyLength, ModbusError, parseReply, type Request } from "./modbus.ts";

export const GAP_MS = 3;
export const REPLY_TIMEOUT_MS = 150;
export const RETRIES = 2;

export interface ModbusLink {
  /** sends one request and resolves with its register values (empty for writes); rejects when every try failed or the link closed */
  request(req: Request, opts?: { retries?: number; timeoutMs?: number }): Promise<number[]>;
  /** false once closed or the port's streams ended */
  open(): boolean;
  /** ends the conversation: pending requests reject, the port closes */
  close(): Promise<void>;
  /** called once when the port's input ends by itself (unplugged) */
  onLost(cb: () => void): void;
}

export class LinkClosedError extends Error {
  constructor() {
    super("the serial link is closed");
    this.name = "LinkClosedError";
  }
}

/** opens the port at the controller's baud rate and starts reading */
export async function openModbusLink(port: SerialPortLike, timers: Timers): Promise<ModbusLink> {
  await port.open({ baudRate: BAUD_RATE });
  const writer = port.writable!.getWriter();
  const reader = port.readable!.getReader();
  let alive = true;
  let lost: (() => void) | undefined;
  let buffer = new Uint8Array(0);
  let wake: (() => void) | undefined;
  let tail: Promise<unknown> = Promise.resolve();

  const sleep = (ms: number) => new Promise<void>((r) => timers.setTimeout(r, ms));

  void (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value?.length) continue;
        const next = new Uint8Array(buffer.length + value.length);
        next.set(buffer);
        next.set(value, buffer.length);
        buffer = next;
        wake?.();
      }
    } catch {
      // cancelled on close, or the device went away
    }
    if (alive) {
      alive = false;
      wake?.();
      lost?.();
    }
  })();

  /** waits until a whole reply to req is in the buffer; undefined on timeout */
  async function readReply(req: Request, timeoutMs: number): Promise<Uint8Array | undefined> {
    let timedOut = false;
    const timer = timers.setTimeout(() => {
      timedOut = true;
      wake?.();
    }, timeoutMs);
    try {
      for (;;) {
        if (!alive) throw new LinkClosedError();
        const want = expectedReplyLength(req, buffer);
        if (want !== undefined && buffer.length >= want) {
          const reply = buffer.slice(0, want);
          buffer = buffer.slice(want);
          return reply;
        }
        if (timedOut) return undefined;
        await new Promise<void>((r) => (wake = r));
        wake = undefined;
      }
    } finally {
      timers.clearTimeout(timer);
    }
  }

  async function once(req: Request, timeoutMs: number): Promise<number[]> {
    buffer = new Uint8Array(0); // anything left over belongs to an earlier, failed exchange
    await writer.write(req.bytes);
    const reply = await readReply(req, timeoutMs);
    if (!reply) throw new ModbusError("no reply");
    return parseReply(req, reply);
  }

  async function run(req: Request, retries: number, timeoutMs: number): Promise<number[]> {
    let last: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (!alive) throw new LinkClosedError();
      try {
        const out = await once(req, timeoutMs);
        await sleep(GAP_MS);
        return out;
      } catch (e) {
        last = e;
        if (e instanceof LinkClosedError) throw e;
        // an exception reply is an answer: asking again won't change it
        if (e instanceof ModbusError && e.exception !== undefined) throw e;
        await sleep(GAP_MS * 4);
      }
    }
    throw last;
  }

  return {
    request(req, opts = {}) {
      const p = tail.then(() => run(req, opts.retries ?? RETRIES, opts.timeoutMs ?? REPLY_TIMEOUT_MS));
      tail = p.catch(() => undefined);
      return p;
    },
    open: () => alive,
    onLost(cb) {
      lost = cb;
    },
    async close() {
      if (!alive) {
        try {
          await port.close();
        } catch {
          // already closed
        }
        return;
      }
      alive = false;
      wake?.();
      try {
        await reader.cancel();
      } catch {
        // already gone
      }
      try {
        reader.releaseLock();
      } catch {
        // ignore
      }
      try {
        writer.releaseLock();
      } catch {
        // ignore
      }
      try {
        await port.close();
      } catch {
        // already closed
      }
    },
  };
}
