// The Buttplug protocol (message spec v3) as far as Toy Sync needs it, for
// talking to Intiface Central (or any Buttplug server) over a WebSocket.
// Pure and DOM-free; the connection is client.ts.
//
// Every frame is a JSON array of messages, each an object with one key, the
// message type: [{ "ScalarCmd": { "Id": 7, "DeviceIndex": 0, … } }]. Requests
// carry an Id > 0 and are answered by Ok, Error or their own reply with the
// same Id; the server's own events (DeviceAdded, DeviceRemoved,
// ScanningFinished) carry Id 0. Spec: https://buttplug-spec.docs.buttplug.io

export const MESSAGE_VERSION = 3;
export const CLIENT_NAME = "Toy Sync";
export const DEFAULT_URL = "ws://127.0.0.1:12345";

export type Message = Record<string, Record<string, unknown>>;

/** the actuator types driven as vibration; pumps (Constrict, Inflate) and Position are left alone */
export const VIBE_ACTUATORS: readonly string[] = ["Vibrate", "Oscillate"];

export interface Scalar {
  /** feature index within the device's ScalarCmd list */
  index: number;
  type: string;
  /** levels the feature has (1..StepCount) */
  steps: number;
  descriptor?: string;
}

export interface Linear {
  index: number;
  steps: number;
}

export interface IntifaceDevice {
  index: number;
  name: string;
  displayName?: string;
  scalars: Scalar[];
  linears: Linear[];
  /** the sensor index of a Battery sensor, when it has one */
  batterySensor?: number;
  /** the server's minimum ms between commands to this device */
  timingGap?: number;
}

export const msg = (type: string, fields: Record<string, unknown>): Message => ({ [type]: fields });

export const requestServerInfo = (id: number): Message =>
  msg("RequestServerInfo", { Id: id, ClientName: CLIENT_NAME, MessageVersion: MESSAGE_VERSION });

/** the device name for display: the user's name for it in Intiface, else the server's */
export const deviceLabel = (d: IntifaceDevice) => d.displayName || d.name;

/** quantizes 0..1 to a feature's steps (a value above 0 stays above 0) */
export function quantize(value: number, steps: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  const s = Math.max(1, Math.round(steps) || 1);
  const v = Math.min(1, value);
  return Math.max(1, Math.round(v * s)) / s;
}

/** ScalarCmd setting every vibration actuator of the device to `value` (0..1) */
export function vibrateCmd(id: number, d: IntifaceDevice, value: number): Message | undefined {
  const scalars = d.scalars
    .filter((s) => VIBE_ACTUATORS.includes(s.type))
    .map((s) => ({ Index: s.index, Scalar: quantize(value, s.steps), ActuatorType: s.type }));
  if (!scalars.length) return undefined;
  return msg("ScalarCmd", { Id: id, DeviceIndex: d.index, Scalars: scalars });
}

/** LinearCmd moving every linear feature of the device to `position` (0..1) within `ms` */
export function linearCmd(id: number, d: IntifaceDevice, position: number, ms: number): Message | undefined {
  if (!d.linears.length) return undefined;
  const p = Math.min(1, Math.max(0, Number.isFinite(position) ? position : 0));
  const vectors = d.linears.map((l) => ({ Index: l.index, Duration: Math.max(1, Math.round(ms)), Position: p }));
  return msg("LinearCmd", { Id: id, DeviceIndex: d.index, Vectors: vectors });
}

export const canVibrate = (d: IntifaceDevice) => d.scalars.some((s) => VIBE_ACTUATORS.includes(s.type));
export const canStroke = (d: IntifaceDevice) => d.linears.length > 0;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const int = (v: unknown, d = 0) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : d);

/** one device of DeviceList / DeviceAdded; undefined when it lacks an index or a name */
export function parseDevice(raw: unknown): IntifaceDevice | undefined {
  if (!isObj(raw) || typeof raw.DeviceIndex !== "number" || typeof raw.DeviceName !== "string") return undefined;
  const msgs = isObj(raw.DeviceMessages) ? raw.DeviceMessages : {};
  const list = (k: string) => (Array.isArray(msgs[k]) ? (msgs[k] as unknown[]) : []);
  const scalars: Scalar[] = list("ScalarCmd").map((f, index) => {
    const o = isObj(f) ? f : {};
    const out: Scalar = { index, type: String(o.ActuatorType ?? ""), steps: int(o.StepCount, 1) };
    if (typeof o.FeatureDescriptor === "string" && o.FeatureDescriptor) out.descriptor = o.FeatureDescriptor;
    return out;
  });
  const linears: Linear[] = list("LinearCmd").map((f, index) => ({ index, steps: int(isObj(f) ? f.StepCount : undefined, 100) }));
  const out: IntifaceDevice = { index: raw.DeviceIndex, name: raw.DeviceName, scalars, linears };
  if (typeof raw.DeviceDisplayName === "string" && raw.DeviceDisplayName) out.displayName = raw.DeviceDisplayName;
  if (typeof raw.DeviceMessageTimingGap === "number" && raw.DeviceMessageTimingGap > 0) out.timingGap = raw.DeviceMessageTimingGap;
  const battery = list("SensorReadCmd").findIndex((f) => isObj(f) && f.SensorType === "Battery");
  if (battery >= 0) out.batterySensor = battery;
  return out;
}

/** a frame's messages as [type, fields] pairs; malformed entries are skipped */
export function parseFrame(text: string): [string, Record<string, unknown>][] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  const out: [string, Record<string, unknown>][] = [];
  for (const m of data) {
    if (!isObj(m)) continue;
    const keys = Object.keys(m);
    if (keys.length !== 1) continue;
    const body = m[keys[0]!];
    if (isObj(body)) out.push([keys[0]!, body]);
  }
  return out;
}
