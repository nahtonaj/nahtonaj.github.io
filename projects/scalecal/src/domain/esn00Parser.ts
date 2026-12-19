import type { FoodItem, ScaleUnit, WeightDeltaEvent } from './types';

export const ESN00_SERVICE_UUID = '00001910-0000-1000-8000-00805f9b34fb';
export const ESN00_READ_CHAR_UUID = '00002c10-0000-1000-8000-00805f9b34fb';
export const ESN00_WRITE_CHAR_UUID = '00002c11-0000-1000-8000-00805f9b34fb';
export const ESN00_NOTIFY_CHAR_UUID = '00002c12-0000-1000-8000-00805f9b34fb';
export const DIS_SERVICE_UUID = '0000180a-0000-1000-8000-00805f9b34fb';

export const ESN00_HEADER = [0xfe, 0xef, 0xc0, 0xa2] as const;

export const ESN00_PACKET_TYPE = {
  SET_UNIT: 0xc0,
  SET_TARE: 0xc1,
  SET_NUTRITION: 0xc2,
  SET_AUTO_OFF: 0xc4,
  MEASUREMENT: 0xd0,
  UNIT_STATE: 0xd1,
  TARE_STATE: 0xd3,
  AUTO_OFF_STATE: 0xd5,
  ERROR_STATE: 0xe0,
  ITEM_STATE: 0xe4,
} as const;

export interface ParsedEsn00Packet {
  weightGrams: number;
  rawUnit: ScaleUnit;
  rawValue: number;
  isStable: boolean;
  isNegative: boolean;
  rawHex: string;
}

export type ParsedEsn00ControlPacket =
  | { type: 'tare_state'; isTared: boolean; rawHex: string }
  | { type: 'item_state'; hasItem: boolean; rawHex: string }
  | { type: 'unit_state'; unit: ScaleUnit; rawHex: string };

export interface Esn00NutritionPayload {
  calories: number;
  caloriesFromFat: number;
  totalFat: number;
  saturatedFat: number;
  transFat: number;
  cholesterol: number;
  sodium: number;
  potassium: number;
  totalCarbs: number;
  dietaryFiber: number;
  sugars: number;
  protein: number;
}

const EMPTY_NUTRITION: Esn00NutritionPayload = {
  calories: 0,
  caloriesFromFat: 0,
  totalFat: 0,
  saturatedFat: 0,
  transFat: 0,
  cholesterol: 0,
  sodium: 0,
  potassium: 0,
  totalCarbs: 0,
  dietaryFiber: 0,
  sugars: 0,
  protein: 0,
};

export function dataViewToHex(dv: DataView): string {
  const bytes: string[] = [];
  for (let i = 0; i < dv.byteLength; i++) {
    bytes.push(dv.getUint8(i).toString(16).padStart(2, '0'));
  }
  return bytes.join(' ');
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(' ');
}

/**
 * Splits a packet into sequential chunks bounded by Web Bluetooth's default 20-byte ATT MTU
 * so multi-chunk commands like 43-byte `SET_NUTRITION` (`0xC2`) transmit reliably.
 */
export function chunkBlePacket(packet: Uint8Array, maxChunkBytes = 20): Uint8Array[] {
  const safeMax = Math.max(1, Math.floor(maxChunkBytes));
  if (packet.length <= safeMax) {
    return [packet];
  }
  const chunks: Uint8Array[] = [];
  for (let offset = 0; offset < packet.length; offset += safeMax) {
    chunks.push(packet.slice(offset, Math.min(packet.length, offset + safeMax)));
  }
  return chunks;
}

export function calculateEsn00Checksum(type: number, payload: Uint8Array): number {
  let sum = (type & 0xff) + (payload.length & 0xff);
  for (let i = 0; i < payload.length; i++) {
    sum += payload[i];
  }
  return sum & 0xff;
}

export function encodeEsn00Packet(type: number, payload: Uint8Array): Uint8Array {
  const packet = new Uint8Array(4 + 1 + 1 + payload.length + 1);
  packet[0] = ESN00_HEADER[0];
  packet[1] = ESN00_HEADER[1];
  packet[2] = ESN00_HEADER[2];
  packet[3] = ESN00_HEADER[3];
  packet[4] = type & 0xff;
  packet[5] = payload.length & 0xff;
  packet.set(payload, 6);
  packet[6 + payload.length] = calculateEsn00Checksum(type, payload);
  return packet;
}

export function foodItemToEsn00Nutrition(
  food: FoodItem | null,
  weightGrams = 100,
): Esn00NutritionPayload {
  if (!food || !Number.isFinite(weightGrams) || weightGrams <= 0) {
    return { ...EMPTY_NUTRITION };
  }
  const factor = weightGrams / 100;
  return {
    calories: food.kcalPer100g * factor,
    caloriesFromFat: food.fat100g * 9 * factor,
    totalFat: food.fat100g * factor,
    saturatedFat: (food.details?.saturatedFatG ?? 0) * factor,
    transFat: (food.details?.transFatG ?? 0) * factor,
    cholesterol: (food.details?.cholesterolMg ?? 0) * factor,
    sodium: (food.details?.sodiumMg ?? 0) * factor,
    potassium: (food.details?.potassiumMg ?? 0) * factor,
    totalCarbs: food.carbs100g * factor,
    dietaryFiber: (food.details?.fiberG ?? 0) * factor,
    sugars: (food.details?.sugarG ?? 0) * factor,
    protein: food.protein100g * factor,
  };
}

export function deltaToEsn00Nutrition(delta: WeightDeltaEvent | null): Esn00NutritionPayload {
  if (!delta || delta.cancelled || delta.kind !== 'food' || delta.consumedGrams <= 0) {
    return { ...EMPTY_NUTRITION };
  }
  return {
    calories: delta.kcal,
    caloriesFromFat: delta.fatG * 9,
    totalFat: delta.fatG,
    saturatedFat: delta.details?.saturatedFatG ?? 0,
    transFat: delta.details?.transFatG ?? 0,
    cholesterol: delta.details?.cholesterolMg ?? 0,
    sodium: delta.details?.sodiumMg ?? 0,
    potassium: delta.details?.potassiumMg ?? 0,
    totalCarbs: delta.carbsG,
    dietaryFiber: delta.details?.fiberG ?? 0,
    sugars: delta.details?.sugarG ?? 0,
    protein: delta.proteinG,
  };
}

function encodeScaledUint24(value: number, maxScaledInt: number): [number, number, number] {
  const safe = Number.isFinite(value) && value > 0 ? value : 0;
  const scaled = Math.min(maxScaledInt, Math.max(0, Math.round(safe * 10)));
  return [(scaled >> 16) & 0xff, (scaled >> 8) & 0xff, scaled & 0xff];
}

/**
 * Encodes a 43-byte `SET_NUTRITION` (`0xC2`) packet for the Etekcity ESN00 LCD.
 * Sends absolute display values (scaled ×10 as 3-byte big-endian uint24); the ESN00
 * displays each field directly as `value / 10`, so callers must pass weight-scaled nutrition.
 */
export function encodeEsn00SetNutritionPacket(
  input: FoodItem | Esn00NutritionPayload | null,
  weightGrams = 100,
): Uint8Array {
  const n: Esn00NutritionPayload =
    input === null
      ? EMPTY_NUTRITION
      : 'kcalPer100g' in input
        ? foodItemToEsn00Nutrition(input, weightGrams)
        : input;

  const fields: Array<[number, number]> = [
    [n.calories, 0x0f423e], // max 99999.8 kcal
    [n.caloriesFromFat, 0x0f423e], // max 99999.8 kcal
    [n.totalFat, 0x01869e], // max 9999.8 g
    [n.saturatedFat, 0x01869e],
    [n.transFat, 0x01869e],
    [n.cholesterol, 0x01869e], // mg
    [n.sodium, 0x01869e], // mg
    [n.potassium, 0x01869e], // mg
    [n.totalCarbs, 0x01869e],
    [n.dietaryFiber, 0x01869e],
    [n.sugars, 0x01869e],
    [n.protein, 0x01869e],
  ];

  const payload = new Uint8Array(36);
  fields.forEach(([val, maxScaled], idx) => {
    const [b0, b1, b2] = encodeScaledUint24(val, maxScaled);
    const offset = idx * 3;
    payload[offset] = b0;
    payload[offset + 1] = b1;
    payload[offset + 2] = b2;
  });

  return encodeEsn00Packet(ESN00_PACKET_TYPE.SET_NUTRITION, payload);
}

export function encodeEsn00SetTarePacket(shouldTare = true): Uint8Array {
  return encodeEsn00Packet(ESN00_PACKET_TYPE.SET_TARE, new Uint8Array([shouldTare ? 0x00 : 0x01]));
}

export function encodeEsn00SetUnitPacket(unitCode = 0x00): Uint8Array {
  return encodeEsn00Packet(ESN00_PACKET_TYPE.SET_UNIT, new Uint8Array([unitCode & 0xff]));
}

function unitCodeToScaleUnit(code: number): ScaleUnit {
  switch (code) {
    case 0x00:
      return 'g';
    case 0x01:
      return 'lb:oz';
    case 0x02:
    case 0x04:
      return 'ml';
    case 0x03:
    case 0x05:
      return 'fl_oz';
    case 0x06:
      return 'oz';
    default:
      return 'g';
  }
}

function convertToGrams(value: number, unit: ScaleUnit): number {
  switch (unit) {
    case 'g':
    case 'ml':
      return value;
    case 'oz':
    case 'lb:oz':
      return Math.round(value * 28.349523125 * 10) / 10;
    case 'fl_oz':
      return Math.round(value * 29.5735 * 10) / 10;
  }
}

/**
 * Decodes Etekcity ESN00 BLE `MEASUREMENT` (`0xD0`) notification frames (`0x2c12`).
 * Follows the hardware-verified `hertzg/metekcity` frame format:
 *   [0..3]: header `fe ef c0 a2`
 *   [4]:    packet type `0xd0` (`MEASUREMENT`)
 *   [5]:    payload length `0x05`
 *   [6]:    sign (`0x00` positive, `0x01` negative)
 *   [7..8]: 16-bit unsigned magnitude (big-endian)
 *   [9]:    unit enum (`0x00`=g, `0x01`=lb:oz, `0x02`/`0x04`=ml, `0x03`/`0x05`=fl_oz, `0x06`=oz)
 *   [10]:   settled flag (`0x01` settled, `0x00` measuring)
 *   [11]:   checksum (`sum(bytes[4..10]) & 0xff`)
 * Returns null for non-`0xD0` frames (`0xD1`, `0xD3`, etc.) or invalid frames so the
 * Packet Inspector can still log raw hex without corrupting weight deltas.
 */
export function parseEsn00Packet(dv: DataView): ParsedEsn00Packet | null {
  const rawHex = dataViewToHex(dv);
  if (dv.byteLength < 12) {
    return null;
  }

  if (
    dv.getUint8(0) !== ESN00_HEADER[0] ||
    dv.getUint8(1) !== ESN00_HEADER[1] ||
    dv.getUint8(2) !== ESN00_HEADER[2] ||
    dv.getUint8(3) !== ESN00_HEADER[3]
  ) {
    return null;
  }

  const type = dv.getUint8(4);
  const length = dv.getUint8(5);
  if (type !== ESN00_PACKET_TYPE.MEASUREMENT || length !== 0x05) {
    return null;
  }

  let checksum = 0;
  for (let i = 4; i <= 10; i++) {
    checksum += dv.getUint8(i);
  }
  if ((checksum & 0xff) !== dv.getUint8(11)) {
    return null;
  }

  const signByte = dv.getUint8(6);
  const rawMagnitude = dv.getUint16(7, false);
  const unitByte = dv.getUint8(9);
  const stableByte = dv.getUint8(10);

  const isNegative = signByte === 0x01;
  const rawUnit = unitCodeToScaleUnit(unitByte);
  const scaleFactor = rawUnit === 'g' || rawUnit === 'ml' ? 10 : 100;
  const rawValue = (isNegative ? -1 : 1) * (rawMagnitude / scaleFactor);
  const weightGrams = Math.round(convertToGrams(rawValue, rawUnit) * 10) / 10;

  return {
    weightGrams,
    rawUnit,
    rawValue,
    isStable: stableByte === 0x01,
    isNegative,
    rawHex,
  };
}

/**
 * Decodes non-measurement ESN00 BLE control frames (`0xD3` TARE_STATE, `0xE4` ITEM_STATE, `0xD1` UNIT_STATE).
 * ESN00 encodes boolean states (`TARE_STATE`, `ITEM_STATE`) inverted: `0x00` = true, `0x01` = false.
 */
export function parseEsn00ControlPacket(dv: DataView): ParsedEsn00ControlPacket | null {
  const rawHex = dataViewToHex(dv);
  if (dv.byteLength < 7) {
    return null;
  }

  if (
    dv.getUint8(0) !== ESN00_HEADER[0] ||
    dv.getUint8(1) !== ESN00_HEADER[1] ||
    dv.getUint8(2) !== ESN00_HEADER[2] ||
    dv.getUint8(3) !== ESN00_HEADER[3]
  ) {
    return null;
  }

  const type = dv.getUint8(4);
  const length = dv.getUint8(5);
  if (type === ESN00_PACKET_TYPE.MEASUREMENT || dv.byteLength < 7 + length) {
    return null;
  }

  let checksum = 0;
  for (let i = 4; i <= 5 + length; i++) {
    checksum += dv.getUint8(i);
  }
  if ((checksum & 0xff) !== dv.getUint8(6 + length)) {
    return null;
  }

  if (type === ESN00_PACKET_TYPE.TARE_STATE && length === 1) {
    return { type: 'tare_state', isTared: dv.getUint8(6) === 0x00, rawHex };
  }
  if (type === ESN00_PACKET_TYPE.ITEM_STATE && length === 1) {
    return { type: 'item_state', hasItem: dv.getUint8(6) === 0x00, rawHex };
  }
  if (type === ESN00_PACKET_TYPE.UNIT_STATE && length === 1) {
    return { type: 'unit_state', unit: unitCodeToScaleUnit(dv.getUint8(6)), rawHex };
  }

  return null;
}

/**
 * Builds a real `MEASUREMENT` (`0xD0`) ESN00 notification DataView for testing and replay.
 */
export function encodeMockEsn00Packet(
  weightValue: number,
  unit: ScaleUnit = 'g',
  isStable = true,
): DataView {
  const isNeg = weightValue < 0;
  const unitCode =
    unit === 'g'
      ? 0x00
      : unit === 'lb:oz'
        ? 0x01
        : unit === 'ml'
          ? 0x02
          : unit === 'fl_oz'
            ? 0x03
            : 0x06; // oz
  const scaleFactor = unit === 'g' || unit === 'ml' ? 10 : 100;
  const mag = Math.min(0xffff, Math.round(Math.abs(weightValue) * scaleFactor));

  const payload = new Uint8Array(5);
  const payloadDv = new DataView(payload.buffer);
  payloadDv.setUint8(0, isNeg ? 0x01 : 0x00);
  payloadDv.setUint16(1, mag, false);
  payloadDv.setUint8(3, unitCode);
  payloadDv.setUint8(4, isStable ? 0x01 : 0x00);

  const packet = encodeEsn00Packet(ESN00_PACKET_TYPE.MEASUREMENT, payload);
  return new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
}
