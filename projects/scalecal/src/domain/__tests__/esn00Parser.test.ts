import { describe, expect, it } from 'vitest';
import {
  bytesToHex,
  chunkBlePacket,
  deltaToEsn00Nutrition,
  encodeEsn00Packet,
  encodeEsn00SetNutritionPacket,
  encodeEsn00SetTarePacket,
  encodeMockEsn00Packet,
  foodItemToEsn00Nutrition,
  parseEsn00ControlPacket,
  parseEsn00Packet,
} from '../esn00Parser';
import type { FoodItem, WeightDeltaEvent } from '../types';

function hexToDataView(hex: string): DataView {
  const bytes = hex
    .trim()
    .split(/\s+/)
    .map((h) => parseInt(h, 16));
  return new DataView(new Uint8Array(bytes).buffer);
}

describe('esn00Parser', () => {
  it('decodes positive gram packets', () => {
    const dv = encodeMockEsn00Packet(312.5, 'g', true);
    const parsed = parseEsn00Packet(dv);
    expect(parsed).not.toBeNull();
    expect(parsed?.weightGrams).toBe(312.5);
    expect(parsed?.rawUnit).toBe('g');
    expect(parsed?.isStable).toBe(true);
    expect(parsed?.isNegative).toBe(false);
  });

  it('decodes negative tare values', () => {
    const dv = encodeMockEsn00Packet(-42.3, 'g', false);
    const parsed = parseEsn00Packet(dv);
    expect(parsed?.weightGrams).toBe(-42.3);
    expect(parsed?.isNegative).toBe(true);
    expect(parsed?.isStable).toBe(false);
  });

  it('converts oz readings into grams', () => {
    const dv = encodeMockEsn00Packet(10, 'oz', true);
    const parsed = parseEsn00Packet(dv);
    expect(parsed?.rawUnit).toBe('oz');
    expect(parsed?.weightGrams).toBeCloseTo(283.5, 1);
  });

  it('parses real metekcity 0xD0 big-endian MEASUREMENT frames and validates checksums', () => {
    // 312.5g = 3125 = 0x0c35 (big-endian), sign=0x00, unit=0x00 (g), stable=0x01
    // checksum = (0xd0 + 0x05 + 0x00 + 0x0c + 0x35 + 0x00 + 0x01) & 0xff = 0x17
    const dv = hexToDataView('fe ef c0 a2 d0 05 00 0c 35 00 01 17');
    const parsed = parseEsn00Packet(dv);
    expect(parsed).not.toBeNull();
    expect(parsed?.weightGrams).toBe(312.5);
    expect(parsed?.rawUnit).toBe('g');
    expect(parsed?.isStable).toBe(true);

    // 150.0 ml water: 1500 = 0x05dc, unit=0x02 (ml)
    // checksum = (0xd0 + 0x05 + 0x00 + 0x05 + 0xdc + 0x02 + 0x01) & 0xff = 0xb9
    const mlDv = hexToDataView('fe ef c0 a2 d0 05 00 05 dc 02 01 b9');
    const mlParsed = parseEsn00Packet(mlDv);
    expect(mlParsed?.rawUnit).toBe('ml');
    expect(mlParsed?.weightGrams).toBe(150);

    // Bad checksum must return null
    const badChecksum = hexToDataView('fe ef c0 a2 d0 05 00 0c 35 00 01 ff');
    expect(parseEsn00Packet(badChecksum)).toBeNull();
  });

  it('parses control notifications (TARE_STATE, ITEM_STATE, UNIT_STATE) via parseEsn00ControlPacket', () => {
    const unitState = encodeEsn00Packet(0xd1, new Uint8Array([0x02]));
    expect(parseEsn00Packet(new DataView(unitState.buffer))).toBeNull();
    expect(parseEsn00ControlPacket(new DataView(unitState.buffer))).toEqual({
      type: 'unit_state',
      unit: 'ml',
      rawHex: 'fe ef c0 a2 d1 01 02 d4',
    });

    const tareOn = encodeEsn00Packet(0xd3, new Uint8Array([0x00]));
    expect(parseEsn00Packet(new DataView(tareOn.buffer))).toBeNull();
    expect(parseEsn00ControlPacket(new DataView(tareOn.buffer))).toEqual({
      type: 'tare_state',
      isTared: true,
      rawHex: 'fe ef c0 a2 d3 01 00 d4',
    });

    const tareOff = encodeEsn00Packet(0xd3, new Uint8Array([0x01]));
    expect(parseEsn00ControlPacket(new DataView(tareOff.buffer))).toEqual({
      type: 'tare_state',
      isTared: false,
      rawHex: 'fe ef c0 a2 d3 01 01 d5',
    });

    const itemPresent = encodeEsn00Packet(0xe4, new Uint8Array([0x00]));
    expect(parseEsn00ControlPacket(new DataView(itemPresent.buffer))).toEqual({
      type: 'item_state',
      hasItem: true,
      rawHex: 'fe ef c0 a2 e4 01 00 e5',
    });
  });

  it('returns null for unrecognized frames', () => {
    const buf = new ArrayBuffer(12);
    const dv = new DataView(buf);
    dv.setUint8(0, 0xaa);
    expect(parseEsn00Packet(dv)).toBeNull();
  });

  it('encodes exact 43-byte SET_NUTRITION (0xC2) packet matching hardware spec', () => {
    const maxPacket = encodeEsn00SetNutritionPacket({
      calories: 99999.8,
      caloriesFromFat: 99999.8,
      totalFat: 9999.8,
      saturatedFat: 9999.8,
      transFat: 9999.8,
      cholesterol: 9999.8,
      sodium: 9999.8,
      potassium: 9999.8,
      totalCarbs: 9999.8,
      dietaryFiber: 9999.8,
      sugars: 9999.8,
      protein: 9999.8,
    });

    expect(maxPacket.length).toBe(43);
    expect(bytesToHex(maxPacket)).toBe(
      'fe ef c0 a2 c2 24 0f 42 3e 0f 42 3e 01 86 9e 01 86 9e 01 86 9e 01 86 9e 01 86 9e 01 86 9e 01 86 9e 01 86 9e 01 86 9e 01 86 9e 76',
    );
  });

  it('encodes FoodItem per-100g nutrition and null clear packets accurately', () => {
    const chicken: FoodItem = {
      id: 'chicken',
      name: 'Chicken Breast',
      category: 'Meat',
      kcalPer100g: 165,
      protein100g: 31,
      carbs100g: 0,
      fat100g: 3.6,
      details: {
        saturatedFatG: 1.0,
        transFatG: 0,
        cholesterolMg: 85,
        sodiumMg: 74,
        potassiumMg: 256,
        fiberG: 0,
        sugarG: 0,
      },
      source: 'usda',
    };

    const pkt = encodeEsn00SetNutritionPacket(chicken);
    expect(pkt.length).toBe(43);
    expect(pkt[4]).toBe(0xc2);
    expect(pkt[5]).toBe(0x24);

    // calories = 165 * 10 = 1650 = 0x000672 at payload [0..2] => packet [6..8]
    expect([pkt[6], pkt[7], pkt[8]]).toEqual([0x00, 0x06, 0x72]);
    // caloriesFromFat = 3.6 * 9 * 10 = 324 = 0x000144 at packet [9..11]
    expect([pkt[9], pkt[10], pkt[11]]).toEqual([0x00, 0x01, 0x44]);
    // totalFat = 3.6 * 10 = 36 = 0x000024 at packet [12..14]
    expect([pkt[12], pkt[13], pkt[14]]).toEqual([0x00, 0x00, 0x24]);
    // sodium = 74 * 10 = 740 = 0x0002e4 at packet [24..26]
    expect([pkt[24], pkt[25], pkt[26]]).toEqual([0x00, 0x02, 0xe4]);
    // protein = 31 * 10 = 310 = 0x000136 at packet [39..41]
    expect([pkt[39], pkt[40], pkt[41]]).toEqual([0x00, 0x01, 0x36]);

    // Check scaled 200g nutrition -> 330 kcal (0x0ce4), 62g P (0x026c)
    const scaled200 = foodItemToEsn00Nutrition(chicken, 200);
    expect(scaled200.calories).toBe(330);
    expect(scaled200.protein).toBe(62);
    expect(scaled200.totalFat).toBeCloseTo(7.2, 4);
    expect(foodItemToEsn00Nutrition(chicken, 0).calories).toBe(0);

    const pkt250 = encodeEsn00SetNutritionPacket(chicken, 250);
    // 250g -> 165 * 2.5 = 412.5 kcal -> 4125 = 0x00101d
    expect([pkt250[6], pkt250[7], pkt250[8]]).toEqual([0x00, 0x10, 0x1d]);

    const delta: WeightDeltaEvent = {
      id: 'd1',
      scaleId: 's1',
      timestampMs: 1000,
      fromPlateauG: 0,
      toPlateauG: 150,
      deltaG: 150,
      consumedGrams: 150,
      direction: 'add',
      kind: 'food',
      label: 'Chicken Breast',
      kcal: 248,
      proteinG: 46.5,
      carbsG: 0,
      fatG: 5.4,
    };
    const deltaPayload = deltaToEsn00Nutrition(delta);
    expect(deltaPayload.calories).toBe(248);
    expect(deltaPayload.protein).toBe(46.5);

    // Check clear packet: all 36 payload bytes 0, checksum = (0xc2 + 0x24) & 0xff = 0xe6
    const clearPkt = encodeEsn00SetNutritionPacket(null);
    expect(clearPkt.length).toBe(43);
    expect(Array.from(clearPkt.slice(6, 42)).every((b) => b === 0)).toBe(true);
    expect(clearPkt[42]).toBe(0xe6);
  });

  it('encodes SET_TARE (0xC1) packet with hardware-verified inverted polarity (0x00 = TARE ON)', () => {
    expect(bytesToHex(encodeEsn00SetTarePacket(true))).toBe('fe ef c0 a2 c1 01 00 c2');
    expect(bytesToHex(encodeEsn00SetTarePacket(false))).toBe('fe ef c0 a2 c1 01 01 c3');
  });

  it('chunks 43-byte SET_NUTRITION packets into <=20-byte BLE MTU frames and leaves short packets whole', () => {
    const pkt = encodeEsn00SetNutritionPacket(null);
    const chunks = chunkBlePacket(pkt, 20);
    expect(chunks.map((c) => c.length)).toEqual([20, 20, 3]);

    const reassembled = new Uint8Array(43);
    let offset = 0;
    for (const c of chunks) {
      reassembled.set(c, offset);
      offset += c.length;
    }
    expect(bytesToHex(reassembled)).toBe(bytesToHex(pkt));

    const shortPkt = encodeEsn00SetTarePacket(true);
    expect(chunkBlePacket(shortPkt, 20)).toHaveLength(1);
    expect(chunkBlePacket(shortPkt, 20)[0].length).toBe(8);
  });
});
