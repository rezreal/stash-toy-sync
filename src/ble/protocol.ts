// What every Bluetooth LE toy family of src/blevibe and src/blestroker
// declares: the names and services the browser's picker looks for, which
// characteristic takes the commands, per-model variants picked by the
// advertised name, and start commands. Pure and DOM-free.

/** one write: bytes to a characteristic (default the protocol's TX) */
export interface BleWrite {
  bytes: Uint8Array<ArrayBuffer>;
  /** another characteristic of the command service (init commands) */
  char?: string;
}

export interface Variant {
  /** write with response (the toy ignores writes without); default: without when the characteristic allows it */
  response?: boolean;
}

export interface BleProtocolBase<V extends Variant = Variant> {
  /** the device kind, e.g. "wevibe" */
  kind: string;
  /** e.g. "We-Vibe" */
  label: string;
  /** one line for the devices page */
  description: string;
  /** exact advertised names the picker offers */
  names?: readonly string[];
  /** advertised name prefixes the picker offers */
  namePrefixes?: readonly string[];
  /** the command services, in order of preference (several: one per hardware generation) */
  services: readonly string[];
  /** TX characteristics to look for in those services; empty = the first writable one */
  tx?: readonly string[];
  /** the variant for an advertised name (unknown names get the family's default) */
  variant(name: string | undefined): V;
  /** writes right after connecting (wake-up, mode select, homing) */
  init?(v: V): BleWrite[];
}

export const bytes = (...b: number[]): Uint8Array<ArrayBuffer> => Uint8Array.from(b, (x) => x & 0xff);
export const one = (b: Uint8Array<ArrayBuffer>): BleWrite[] => [{ bytes: b }];
/** a 16-bit Bluetooth UUID in full */
export const short = (hex: string) => `0000${hex}-0000-1000-8000-00805f9b34fb`;

/** the standard battery service and level characteristic (read when a toy has them) */
export const BATTERY_SERVICE = short("180f");
export const BATTERY_LEVEL = short("2a19");

/** the variant for a name from a table of [names, variant] rows, else the fallback */
export function pick<V>(table: readonly [readonly string[], V][], name: string | undefined, fallback: V): V {
  if (!name) return fallback;
  for (const [names, v] of table) if (names.includes(name)) return v;
  return fallback;
}

/** the picker filters for a family: its names, its name prefixes */
export function requestOptions(p: BleProtocolBase<any>): { filters: ({ name: string } | { namePrefix: string })[]; optionalServices: string[] } {
  const filters: ({ name: string } | { namePrefix: string })[] = [
    ...(p.names ?? []).map((name) => ({ name })),
    ...(p.namePrefixes ?? []).map((namePrefix) => ({ namePrefix })),
  ];
  return { filters, optionalServices: [...p.services, BATTERY_SERVICE] };
}

/** the advertised name is one this family's picker offers */
export function matchesName(p: BleProtocolBase<any>, name: string | null | undefined): boolean {
  if (!name) return false;
  return (p.names ?? []).includes(name) || (p.namePrefixes ?? []).some((pre) => name.startsWith(pre));
}
