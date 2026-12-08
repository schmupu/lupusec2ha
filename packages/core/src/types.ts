/** Raw JSON row as returned by the Lupusec web interface. */
export type RawRow = Record<string, unknown>;

export type Scalar = string | number | boolean;

/** A device after normalisation of the raw Lupusec fields. */
export interface Device {
  /** Id as reported by the panel, e.g. `RF:025b2510` or `ZS:ba0e01`. */
  id: string;
  type: number;
  typeName: string;
  family: string;
  name: string;
  area?: number;
  zone?: number;
  /** Normalised values. Booleans are real booleans, numbers are numbers. */
  values: Record<string, Scalar | undefined>;
}

/** Normalised state of the control panel. */
export interface Panel {
  /** Arm mode per area: 0 disarm, 1 arm, 2 home1, 3 home2, 4 home3. */
  modes: { 1?: number; 2?: number };
  /** 0 no alarm, 1 alarm in area 1, 2 alarm in area 2. */
  alarmEx?: number;
  /** true if all door contacts are closed. */
  doorContactsClosed?: boolean;
  batteryOk?: boolean;
  tamperOk?: boolean;
  interferenceOk?: boolean;
  acOk?: boolean;
  gsmOk?: boolean;
  rssi?: number;
  reachable?: boolean;
}

export interface Snapshot {
  panel: Panel;
  devices: Map<string, Device>;
  timestamp: number;
}
