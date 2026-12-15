// What the compact bar under the player shows. Pure, tested.
import { OVER_INFLATED_TEXT, overInflated } from "../devices/sensor.ts";
import type { DeviceEntry } from "../devices/manager.ts";
import type { ChannelMapping, DeviceStatus } from "../devices/types.ts";
import { STROKE_CHANNEL } from "../mapping/channels.ts";
import { OFF_TARGET } from "../mapping/targets.ts";
import type { ScriptState } from "../sync/scene.ts";

export type { ScriptState };

const live = (s: DeviceStatus) => s.connection === "connected" || s.connection === "connecting";

/** the bar shows for interactive scenes, and on any scene while a device is connected or connecting */
export function shouldRender(interactive: boolean, entries: readonly DeviceEntry[]): boolean {
  return interactive || entries.some((e) => live(e.status));
}

/** devices connected or connecting, for the bar */
export function liveEntries(entries: readonly DeviceEntry[]): DeviceEntry[] {
  return entries.filter((e) => live(e.status));
}

/**
 * The script tracks that drive a device in the open scene, for the bar:
 * every channel its mapping doesn't switch off, in the script's order
 * ("stroke" for the main stroke). Undefined while the scene has no script
 * (nothing to link yet).
 */
export function linkedTracks(mapping: Record<string, ChannelMapping>, channelIds: readonly string[]): string[] | undefined {
  if (channelIds.length === 0) return undefined;
  return channelIds.filter((id) => {
    const m = mapping[id];
    return m !== undefined && m.target !== OFF_TARGET;
  });
}

/** "stroke, twist" / "no track" */
export function tracksText(tracks: readonly string[]): string {
  return tracks.length ? tracks.map((t) => (t === STROKE_CHANNEL ? "stroke" : t)).join(", ") : "no track";
}

/** the line under an interactive scene while no device is connected */
export const NO_DEVICE_TEXT = "No device connected. Connect one in the Toy Sync menu in the navbar.";

/** the first connected device that needs calibration, if any */
export function needingCalibration(entries: readonly DeviceEntry[]): DeviceEntry | undefined {
  return entries.find((e) => e.status.connection === "connected" && e.status.needsCalibration === true);
}

/** a connected device at or below this battery level gets a warning */
export const LOW_BATTERY_PERCENT = 20;

export function batteryLow(s: DeviceStatus): boolean {
  return s.connection === "connected" && s.battery !== undefined && s.battery <= LOW_BATTERY_PERCENT;
}

/** one warning per connected device whose battery is low, to see before pressing play */
export function batteryWarnings(entries: readonly DeviceEntry[], label: (e: DeviceEntry) => string): string[] {
  return entries.filter((e) => batteryLow(e.status)).map((e) => `${label(e)}: battery at ${e.status.battery} %. Charge it before a long session.`);
}

/** one warning per connected sensor that reads more than the recommended inflation pressure */
export function pressureWarnings(entries: readonly DeviceEntry[], label: (e: DeviceEntry) => string): string[] {
  return entries.filter((e) => overInflated(e.status)).map((e) => `${label(e)}: ${OVER_INFLATED_TEXT}`);
}

/** meter width 0..100 for an output 0..1 */
export function meterPercent(v: number | undefined): number {
  if (v === undefined || !Number.isFinite(v)) return 0;
  return Math.round(Math.max(0, Math.min(1, v)) * 100);
}

/** the muted note about the script, if any */
export function scriptNote(interactive: boolean, state: ScriptState): string | undefined {
  if (!interactive || state === "missing") return "No funscript for this scene: the devices stay off.";
  if (state === "loading") return "Loading the funscript…";
  if (state === "error") return "Couldn't load the funscript: the devices stay off.";
  return undefined;
}

/** "gain 50 %" while other plugins turn it down */
export function gainNote(gain: number): string | undefined {
  if (!(gain < 1)) return undefined;
  return `gain ${Math.round(gain * 100)} %`;
}

/** messages worth showing under the bar: errors always, other messages of live devices */
export function deviceMessages(entries: readonly DeviceEntry[], label: (e: DeviceEntry) => string): { text: string; error: boolean }[] {
  const out: { text: string; error: boolean }[] = [];
  for (const e of entries) {
    const m = e.status.message;
    if (!m) continue;
    if (e.status.connection === "error" || live(e.status)) out.push({ text: `${label(e)}: ${m}`, error: e.status.connection === "error" });
  }
  return out;
}
