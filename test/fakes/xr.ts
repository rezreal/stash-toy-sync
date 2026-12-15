// Fakes for stash-webxr's side of window.stashXR and the elements it hands
// over: a <video> outside the page, the contract (sessions, playback, HUDs)
// and a window that holds it.
import type { StashXRLike, XRHudHandle, XRPalette, XRPlaybackInfo } from "../../src/xr/contract.ts";
import type { CanvasLike } from "../../src/xr/hudView.ts";

/** an HTMLVideoElement as the in-VR player's: not in the DOM, its own media events */
export class FakeMediaElement {
  readonly tagName = "VIDEO";
  paused = true;
  ended = false;
  seeking = false;
  readyState = 4;
  currentTime = 0;
  playbackRate = 1;
  calls: string[] = [];
  private listeners = new Map<string, Set<(e: Event) => void>>();

  querySelector(): null {
    return null;
  }
  addEventListener(type: string, cb: (e: Event) => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(cb);
  }
  removeEventListener(type: string, cb: (e: Event) => void): void {
    this.listeners.get(type)?.delete(cb);
  }
  get listenerCount(): number {
    let n = 0;
    for (const s of this.listeners.values()) n += s.size;
    return n;
  }
  emit(type: string): void {
    for (const cb of [...(this.listeners.get(type) ?? [])]) cb({ type, target: this } as unknown as Event);
  }
  play(): Promise<void> {
    this.calls.push("play");
    this.paused = false;
    this.emit("play");
    return Promise.resolve();
  }
  pause(): void {
    this.calls.push("pause");
    this.paused = true;
    this.emit("pause");
  }
  asVideo(): HTMLVideoElement {
    return this as unknown as HTMLVideoElement;
  }
}

export class FakeHud implements XRHudHandle {
  removed = false;
  updates = 0;
  private selects = new Set<(x: number, y: number) => void>();
  readonly canvas: HTMLCanvasElement;
  readonly opts: { placement?: "below"; widthM?: number } | undefined;
  constructor(canvas: HTMLCanvasElement, opts: { placement?: "below"; widthM?: number } | undefined) {
    this.canvas = canvas;
    this.opts = opts;
  }
  update(): void {
    this.updates++;
  }
  onSelect(cb: (x: number, y: number) => void): () => void {
    this.selects.add(cb);
    return () => this.selects.delete(cb);
  }
  remove(): void {
    this.removed = true;
  }
  select(x: number, y: number): void {
    for (const cb of [...this.selects]) cb(x, y);
  }
}

/** stash-webxr's contract, driven by the test; members can be left out */
export class FakeStashXR implements StashXRLike {
  version = 1;
  session: unknown = null;
  current: XRPlaybackInfo | null = null;
  huds: FakeHud[] = [];
  /** stash-webxr 0.8.0's palette(); left out unless a test sets it */
  palette?: () => XRPalette | null;
  private sessions = new Set<(s: unknown) => void>();
  private playbacks = new Set<(p: XRPlaybackInfo | null) => void>();

  onSession(cb: (s: unknown) => void): () => void {
    this.sessions.add(cb);
    cb(this.session);
    return () => this.sessions.delete(cb);
  }
  playback(): XRPlaybackInfo | null {
    return this.current;
  }
  onPlayback(cb: (p: XRPlaybackInfo | null) => void): () => void {
    this.playbacks.add(cb);
    cb(this.current);
    return () => this.playbacks.delete(cb);
  }
  hud(canvas: HTMLCanvasElement, opts?: { placement?: "below"; widthM?: number }): XRHudHandle {
    const h = new FakeHud(canvas, opts);
    this.huds.push(h);
    return h;
  }
  get liveHuds(): FakeHud[] {
    return this.huds.filter((h) => !h.removed);
  }
  get subscribers(): number {
    return this.sessions.size + this.playbacks.size;
  }

  setSession(s: unknown): void {
    if (!s) this.setPlayback(null);
    this.session = s;
    for (const cb of [...this.sessions]) cb(s);
  }
  setPlayback(p: XRPlaybackInfo | null): void {
    this.current = p;
    for (const cb of [...this.playbacks]) cb(p);
  }
}

/** a window that may hold window.stashXR and dispatches stashxr:ready */
export class FakeXRWindow {
  stashXR?: unknown;
  private listeners = new Map<string, Set<(e: Event) => void>>();
  addEventListener(type: string, cb: (e: Event) => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(cb);
  }
  removeEventListener(type: string, cb: (e: Event) => void): void {
    this.listeners.get(type)?.delete(cb);
  }
  install(api: unknown): void {
    this.stashXR = api;
    for (const cb of [...(this.listeners.get("stashxr:ready") ?? [])]) cb({ type: "stashxr:ready", detail: api } as unknown as Event);
  }
  get listenerCount(): number {
    let n = 0;
    for (const s of this.listeners.values()) n += s.size;
    return n;
  }
}

/** a 2D context that records what is drawn; text is ~0.5 em per character */
export class FakeCanvasContext implements CanvasLike {
  fillStyle: unknown = "";
  strokeStyle: unknown = "";
  lineWidth = 1;
  font = "10px sans-serif";
  textAlign = "left";
  textBaseline = "alphabetic";
  texts: string[] = [];
  /** every fillStyle a rect or text was filled with */
  fills: string[] = [];
  rects = 0;
  clears = 0;
  clearRect(): void {
    this.clears++;
  }
  fillRect(): void {
    this.rects++;
    this.fills.push(String(this.fillStyle));
  }
  strokeRect(): void {
    this.rects++;
  }
  fillText(text: string): void {
    this.texts.push(text);
    this.fills.push(String(this.fillStyle));
  }
  measureText(text: string): { width: number } {
    const px = Number(/(\d+)px/.exec(this.font)?.[1] ?? 10);
    return { width: text.length * px * 0.5 };
  }
}
