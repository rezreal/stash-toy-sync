// One connection to a Buttplug server (Intiface Central), shared by every
// Intiface device instance in the page that uses the same address. While at
// least one instance holds it (acquire / release) it stays connected: it
// opens the WebSocket, does the handshake, lists the devices, keeps
// scanning for new ones, pings when the server asks for it, and reconnects
// after a drop. Requests resolve on the server's Ok (or reply) and reject on
// its Error. The WebSocket constructor and timers are injectable.
import { createListeners, GLOBAL_TIMERS, type Timers } from "../util/timers.ts";
import { DEFAULT_URL, msg, parseDevice, parseFrame, requestServerInfo, type IntifaceDevice, type Message } from "./protocol.ts";

export type ClientConnection = "disconnected" | "connecting" | "connected" | "error";

export interface ClientStatus {
  connection: ClientConnection;
  /** the server's name, once connected */
  server?: string;
  message?: string;
}

/** the parts of a browser WebSocket the client uses */
export interface SocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  onopen: ((e: unknown) => void) | null;
  onclose: ((e: unknown) => void) | null;
  onerror: ((e: unknown) => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
}
export type SocketFactory = (url: string) => SocketLike;

export interface ButtplugClient {
  readonly url: string;
  /** one more user: connects when it is the first */
  acquire(): void;
  /** one user less: disconnects when it was the last */
  release(): void;
  status(): ClientStatus;
  onStatus(cb: (s: ClientStatus) => void): () => void;
  devices(): readonly IntifaceDevice[];
  /** the device list changed (added, removed, reconnected) */
  onDevices(cb: (list: readonly IntifaceDevice[]) => void): () => void;
  /** sends one request; resolves with the reply's fields */
  request(type: string, fields?: Record<string, unknown>): Promise<Record<string, unknown>>;
  /** sends a request built with its id; resolves on the reply */
  send(build: (id: number) => Message | undefined): Promise<Record<string, unknown>> | undefined;
}

export interface ClientOptions {
  socket?: SocketFactory;
  timers?: Timers;
  reconnectDelaysMs?: number[];
  requestTimeoutMs?: number;
}

export const DEFAULT_RECONNECT_DELAYS_MS = [1000, 2000, 5000, 10000];
export const REQUEST_TIMEOUT_MS = 5000;
const OPEN = 1;

export function msgUnreachable(url: string): string {
  const insecure = /^ws:/i.test(url) && !/^ws:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/i.test(url);
  return (
    `Can't reach Intiface Central at ${url}. Start Intiface Central and press Start Server` +
    (insecure
      ? "; a ws:// address other than localhost is blocked on https pages, use wss:// or run Intiface on this computer."
      : ", or check the server address (Settings › Plugins › Toy Sync).")
  );
}

function defaultSocket(): SocketFactory | undefined {
  const WS = (globalThis as { WebSocket?: new (url: string) => SocketLike }).WebSocket;
  return WS ? (url) => new WS(url) : undefined;
}

export function createButtplugClient(url: string = DEFAULT_URL, opts: ClientOptions = {}): ButtplugClient {
  const timers = opts.timers ?? GLOBAL_TIMERS;
  const factory = opts.socket ?? defaultSocket();
  const delays = opts.reconnectDelaysMs?.length ? opts.reconnectDelaysMs : DEFAULT_RECONNECT_DELAYS_MS;
  const timeoutMs = opts.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
  const statuses = createListeners<ClientStatus>();
  const deviceListeners = createListeners<readonly IntifaceDevice[]>();

  let refs = 0;
  let st: ClientStatus = { connection: "disconnected" };
  let sock: SocketLike | undefined;
  let nextId = 1;
  let attempt = 0;
  let retryTimer: unknown;
  let pingTimer: unknown;
  let list: IntifaceDevice[] = [];
  const pending = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void; timer: unknown }>();

  function setStatus(next: ClientStatus): void {
    if (JSON.stringify(next) === JSON.stringify(st)) return;
    st = next;
    statuses.emit(st);
  }
  function setDevices(next: IntifaceDevice[]): void {
    list = next;
    deviceListeners.emit(list);
  }

  function rejectAll(why: string): void {
    for (const [, p] of pending) {
      timers.clearTimeout(p.timer);
      p.reject(new Error(why));
    }
    pending.clear();
  }

  function sendRaw(m: Message): void {
    if (!sock || sock.readyState !== OPEN) throw new Error("Not connected to Intiface");
    sock.send(JSON.stringify([m]));
  }

  function send(build: (id: number) => Message | undefined): Promise<Record<string, unknown>> | undefined {
    const id = nextId++;
    const m = build(id);
    if (!m) return undefined;
    return new Promise((resolve, reject) => {
      const timer = timers.setTimeout(() => {
        pending.delete(id);
        reject(new Error("Intiface didn't answer in time"));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      try {
        sendRaw(m);
      } catch (e) {
        timers.clearTimeout(timer);
        pending.delete(id);
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
  }

  const request = (type: string, fields: Record<string, unknown> = {}) => send((Id) => msg(type, { Id, ...fields }))!;

  function schedulePing(maxPingMs: number): void {
    if (maxPingMs <= 0) return;
    pingTimer = timers.setTimeout(() => {
      pingTimer = undefined;
      if (st.connection !== "connected") return;
      request("Ping").catch(() => undefined);
      schedulePing(maxPingMs);
    }, Math.max(100, maxPingMs / 2));
  }

  function onFrame(text: string): void {
    for (const [type, body] of parseFrame(text)) {
      const id = typeof body.Id === "number" ? body.Id : 0;
      if (id > 0 && pending.has(id)) {
        const p = pending.get(id)!;
        pending.delete(id);
        timers.clearTimeout(p.timer);
        if (type === "Error") p.reject(new Error(String(body.ErrorMessage ?? "Intiface reported an error")));
        else p.resolve(body);
        continue;
      }
      if (type === "DeviceAdded") {
        const d = parseDevice(body);
        if (d) setDevices([...list.filter((x) => x.index !== d.index), d]);
      } else if (type === "DeviceRemoved") {
        setDevices(list.filter((x) => x.index !== body.DeviceIndex));
      }
    }
  }

  async function handshake(): Promise<void> {
    const info = await send((id) => requestServerInfo(id))!;
    const list0 = await request("RequestDeviceList");
    const devs = Array.isArray(list0.Devices) ? list0.Devices.map(parseDevice).filter((d): d is IntifaceDevice => !!d) : [];
    attempt = 0;
    setStatus({ connection: "connected", server: String(info.ServerName ?? "Intiface") });
    setDevices(devs);
    schedulePing(typeof info.MaxPingTime === "number" ? info.MaxPingTime : 0);
    // keeps finding toys that are turned on later
    request("StartScanning").catch(() => undefined);
  }

  function cleanup(): void {
    if (pingTimer !== undefined) timers.clearTimeout(pingTimer);
    pingTimer = undefined;
    const s = sock;
    sock = undefined;
    if (s) {
      s.onopen = s.onclose = s.onerror = null;
      s.onmessage = null;
      try {
        s.close();
      } catch {
        // already closed
      }
    }
    rejectAll("The connection to Intiface closed");
    if (list.length) setDevices([]);
  }

  function scheduleRetry(message: string): void {
    cleanup();
    if (refs <= 0) {
      setStatus({ connection: "disconnected" });
      return;
    }
    const delay = delays[Math.min(attempt, delays.length - 1)]!;
    attempt++;
    setStatus({ connection: "connecting", message: `${message} Trying again in ${Math.round(delay / 1000) || 1} s…` });
    retryTimer = timers.setTimeout(() => {
      retryTimer = undefined;
      open();
    }, delay);
  }

  function open(): void {
    if (refs <= 0 || sock) return;
    if (!factory) {
      setStatus({ connection: "error", message: "This browser has no WebSocket support." });
      return;
    }
    setStatus({ connection: "connecting", message: `Connecting to Intiface Central at ${url}…` });
    let s: SocketLike;
    try {
      s = factory(url);
    } catch (e) {
      setStatus({ connection: "error", message: `${msgUnreachable(url)} (${e instanceof Error ? e.message : String(e)})` });
      return;
    }
    sock = s;
    let opened = false;
    s.onopen = () => {
      opened = true;
      handshake().catch((e: unknown) => {
        scheduleRetry(`Intiface handshake failed: ${e instanceof Error ? e.message : String(e)}.`);
      });
    };
    s.onmessage = (e) => {
      if (typeof e.data === "string") onFrame(e.data);
    };
    s.onerror = () => undefined;
    s.onclose = () => {
      if (sock !== s) return;
      scheduleRetry(opened ? "The connection to Intiface closed." : msgUnreachable(url));
    };
  }

  return {
    url,
    acquire() {
      refs++;
      if (refs === 1) {
        attempt = 0;
        open();
      }
    },
    release() {
      refs = Math.max(0, refs - 1);
      if (refs > 0) return;
      if (retryTimer !== undefined) timers.clearTimeout(retryTimer);
      retryTimer = undefined;
      if (sock && sock.readyState === OPEN) {
        try {
          sendRaw(msg("StopAllDevices", { Id: nextId++ }));
        } catch {
          // closing anyway
        }
      }
      cleanup();
      setStatus({ connection: "disconnected" });
    },
    status: () => st,
    onStatus: (cb) => statuses.add(cb),
    devices: () => list,
    onDevices: (cb) => deviceListeners.add(cb),
    request,
    send,
  };
}

const shared = new Map<string, ButtplugClient>();

/** the page-wide client for a server address */
export function sharedClient(url: string, opts?: ClientOptions): ButtplugClient {
  const key = url.trim() || DEFAULT_URL;
  let c = shared.get(key);
  if (!c) {
    c = createButtplugClient(key, opts);
    shared.set(key, c);
  }
  return c;
}
