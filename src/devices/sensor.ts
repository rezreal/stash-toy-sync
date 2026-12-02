// Input devices (sensors): the runtime check for the SensorDevice contract
// (src/devices/types.ts) and how a reading is shown. Pure.
import type { DeviceStatus, SensorDevice, ToyDevice } from "./types.ts";

export function isSensor(d: ToyDevice | undefined): d is SensorDevice {
  return !!d && (d as { sensor?: unknown }).sensor === true;
}

/** "7.9 kPa", or "– kPa" while there is no reading */
export function pressureText(pressure: number | null | undefined): string {
  if (pressure === null || pressure === undefined || !Number.isFinite(pressure)) return "– kPa";
  // + 0: a small negative reading is "0.0", not "-0.0"
  return `${(Math.round(pressure * 10) / 10 + 0).toFixed(1)} kPa`;
}

/** a connected sensor's reading for the pages; undefined for devices that aren't sensors */
export function sensorText(status: DeviceStatus): string | undefined {
  return status.sensor ? pressureText(status.sensor.pressure) : undefined;
}

/**
 * The most a plug on a pressure sensor should be inflated to, in kPa above
 * the surrounding air (DG-Lab's manual for the Civet: "below 60 kPa").
 */
export const MAX_INFLATION_KPA = 60;

/** a connected sensor reads more than the recommended inflation pressure */
export function overInflated(status: DeviceStatus): boolean {
  const p = status.sensor?.pressure;
  return status.connection === "connected" && typeof p === "number" && p > MAX_INFLATION_KPA;
}

export const OVER_INFLATED_TEXT = `pressure above ${MAX_INFLATION_KPA} kPa, the most the sensor's maker recommends. Let some air out.`;
