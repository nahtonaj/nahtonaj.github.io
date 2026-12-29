import { describe, expect, it } from 'vitest';
import { DEFAULT_DELTA_CONFIG, DeltaEngine } from '../deltaEngine';
import type { SessionMode, WeightSample } from '../types';

function makeFastEngine(mode: SessionMode = 'additive') {
  return new DeltaEngine(mode, { stableHoldMs: 800 });
}

function feedPlateau(
  engine: DeltaEngine,
  grams: number,
  startTs: number,
  count = 14,
  stepMs = 100,
) {
  let lastResult = engine.ingest({
    scaleId: 's1',
    timestampMs: startTs,
    weightGrams: grams,
    rawUnit: 'g',
    isStable: true,
  });
  let emitted = lastResult.emittedDelta;
  let cancelled = lastResult.cancelledLastRemoveDelta;
  let baselineCaptured = lastResult.baselineCaptured;
  let resumedFromLift = lastResult.resumedFromLift;
  let reanchoredAfterDisconnect = lastResult.reanchoredAfterDisconnect;
  let convertedInitialToInverseStack = lastResult.convertedInitialToInverseStack;

  for (let i = 1; i < count; i++) {
    lastResult = engine.ingest({
      scaleId: 's1',
      timestampMs: startTs + i * stepMs,
      weightGrams: grams,
      rawUnit: 'g',
      isStable: true,
    });
    if (lastResult.emittedDelta) emitted = lastResult.emittedDelta;
    if (lastResult.cancelledLastRemoveDelta) cancelled = true;
    if (lastResult.baselineCaptured) baselineCaptured = true;
    if (lastResult.resumedFromLift) resumedFromLift = true;
    if (lastResult.reanchoredAfterDisconnect) reanchoredAfterDisconnect = true;
    if (lastResult.convertedInitialToInverseStack) convertedInitialToInverseStack = true;
  }
  return {
    lastResult,
    emitted,
    cancelled,
    baselineCaptured,
    resumedFromLift,
    reanchoredAfterDisconnect,
    convertedInitialToInverseStack,
  };
}

describe('DeltaEngine', () => {
  it('defaults to 30s plateau auto-lock (including first placement) and 10m lift grace timeout, and supports live setConfig', () => {
    expect(DEFAULT_DELTA_CONFIG.stableHoldMs).toBe(30000);
    expect(DEFAULT_DELTA_CONFIG.liftGraceMs).toBe(600000);

    // 1) Direct initial 200g placement on a fresh engine does NOT fast-lock at 800ms
    const directEngine = new DeltaEngine('auto');
    const directStart = directEngine.ingest({
      scaleId: 's1',
      timestampMs: 0,
      weightGrams: 200,
      rawUnit: 'g',
      isStable: true,
    });
    expect(directStart.state).toBe('SETTLING');
    expect(directEngine.tick(1500)?.emittedDelta).toBeUndefined();
    expect(directEngine.tick(29000)?.emittedDelta).toBeUndefined();
    const directLocked = directEngine.tick(30100);
    expect(directLocked?.emittedDelta?.consumedGrams).toBe(200);
    expect(directLocked?.emittedDelta?.isInitialPlacement).toBe(true);

    // 2) Starting from 0g also waits the full 30s for the first rung, while 0g baseline itself captures quickly
    const engine = new DeltaEngine('auto');
    const zeroBase = feedPlateau(engine, 0, 0);
    expect(zeroBase.baselineCaptured).toBe(true);

    const firstStart = engine.ingest({
      scaleId: 's1',
      timestampMs: 2100,
      weightGrams: 200,
      rawUnit: 'g',
      isStable: true,
    });
    expect(firstStart.state).toBe('SETTLING');
    expect(engine.tick(3500)?.emittedDelta).toBeUndefined();
    expect(engine.tick(31000)?.emittedDelta).toBeUndefined();
    const first = engine.tick(32200);
    expect(first?.emittedDelta?.consumedGrams).toBe(200);
    expect(first?.emittedDelta?.isInitialPlacement).toBe(true);
    expect(engine.getBaselineG()).toBe(0);
    expect(engine.getCurrentPlateauG()).toBe(200);

    // Food delta (+100g -> 300g) settles through 29s without locking early, then locks at 30s
    const startAdd = engine.ingest({
      scaleId: 's1',
      timestampMs: 34000,
      weightGrams: 300,
      rawUnit: 'g',
      isStable: true,
    });
    expect(startAdd.state).toBe('SETTLING');
    expect(startAdd.emittedDelta).toBeUndefined();

    const at20s = engine.tick(54000);
    expect(at20s?.state).toBe('SETTLING');
    expect(at20s?.settleProgress).toBeGreaterThan(0.6);
    expect(at20s?.emittedDelta).toBeUndefined();

    const at30s = engine.tick(64100);
    expect(at30s?.emittedDelta?.direction).toBe('add');
    expect(at30s?.emittedDelta?.consumedGrams).toBe(100);

    // Bowl lifted to 0g holds through cooking prep (e.g. 5m) and resets only after 10m liftGraceMs
    const lift = feedPlateau(engine, 0, 66000, 6, 100);
    expect(lift.lastResult.state).toBe('LIFT_SUSPENDED');
    expect(engine.tick(366000)).toBeNull(); // still within 10m lift grace
    const expired = engine.tick(667000);
    expect(expired?.state).toBe('IDLE');

    // Configurable auto-lock via setConfig works live
    engine.setConfig({ stableHoldMs: 1000 });
    expect(engine.getConfig().stableHoldMs).toBe(1000);
  });

  it('detects additive tare-free plateaus and ignores micro-drift < 2g', () => {
    const engine = makeFastEngine('additive');

    // Empty pan 0g captured first, then 312g placement + food pours
    const pan = feedPlateau(engine, 0, 0);
    expect(pan.baselineCaptured).toBe(true);

    const bowl = feedPlateau(engine, 312, 2200);
    expect(bowl.emitted?.consumedGrams).toBe(312);
    expect(engine.getCurrentPlateauG()).toBe(312);

    // Micro-drift +1.2g ignored
    const drift = feedPlateau(engine, 313.2, 4200);
    expect(drift.emitted).toBeUndefined();

    // Add 160g rice -> 472g
    const rice = feedPlateau(engine, 472, 6200);
    expect(rice.emitted?.direction).toBe('add');
    expect(rice.emitted?.consumedGrams).toBe(160);

    // Add 145g chicken -> 617g
    const chicken = feedPlateau(engine, 617, 9200);
    expect(chicken.emitted?.direction).toBe('add');
    expect(chicken.emitted?.consumedGrams).toBe(145);
  });

  it('handles lifting bowl to stir in additive mode without false deltas', () => {
    const engine = makeFastEngine('additive');
    feedPlateau(engine, 400, 0);

    // Lift bowl off scale -> 0g
    const lift = feedPlateau(engine, 0, 2000, 8);
    expect(lift.lastResult.state).toBe('LIFT_SUSPENDED');
    expect(lift.emitted).toBeUndefined();

    // Return bowl with same weight -> resumes seamlessly
    const sameReturn = feedPlateau(engine, 400, 3500);
    expect(sameReturn.emitted).toBeUndefined();
    expect(sameReturn.resumedFromLift).toBe(true);

    // Lift again and return with +25g sauce added
    feedPlateau(engine, 0, 6000, 6);
    const heavierReturn = feedPlateau(engine, 425, 7000);
    expect(heavierReturn.emitted?.direction).toBe('add');
    expect(heavierReturn.emitted?.consumedGrams).toBe(25);
  });

  it('guards against BLE disconnect / auto-shutoff discontinuities', () => {
    const engine = makeFastEngine('additive');
    feedPlateau(engine, 0, 0);
    feedPlateau(engine, 500, 2200);

    const disc: WeightSample = {
      scaleId: 's1',
      timestampMs: 2500,
      weightGrams: 0,
      rawUnit: 'g',
      isStable: false,
      isDiscontinuity: true,
    };
    const discRes = engine.ingest(disc);
    expect(discRes.state).toBe('DISCONNECTED');

    // Scale wakes up at 0g -> re-anchors without bogus -500g delta
    const wake = feedPlateau(engine, 0, 4000);
    expect(wake.emitted).toBeUndefined();
    expect(wake.reanchoredAfterDisconnect).toBe(true);
  });

  it('re-anchors via tick() on a single sparse post-reconnect weight packet without staying DISCONNECTED', () => {
    const engine = makeFastEngine('auto');
    feedPlateau(engine, 200, 0);

    const disc = engine.ingest({
      scaleId: 's1',
      timestampMs: 2500,
      weightGrams: 0,
      rawUnit: 'g',
      isStable: false,
      isDiscontinuity: true,
    });
    expect(disc.state).toBe('DISCONNECTED');

    // Hardware sends a single steady packet on reconnect and stops streaming
    const singleWake = engine.ingest({
      scaleId: 's1',
      timestampMs: 4000,
      weightGrams: 85,
      rawUnit: 'g',
      isStable: true,
    });
    expect(singleWake.state).toBe('DISCONNECTED');
    expect(engine.tick(4500)).toBeNull();

    const reanchored = engine.tick(4900);
    expect(reanchored?.reanchoredAfterDisconnect).toBe(true);
    expect(reanchored?.state).toBe('IDLE');
    expect(reanchored?.emittedDelta).toBeUndefined();
    expect(engine.getState()).toBe('IDLE');
    expect(engine.getCurrentPlateauG()).toBe(85);
  });

  it('tracks inverse lift-off dips and re-anchors on put-back without cancelling', () => {
    const engine = makeFastEngine('inverse');
    feedPlateau(engine, 650, 0);

    // Pick up 140g chicken -> emits -140g
    const liftChicken = feedPlateau(engine, 510, 2000);
    expect(liftChicken.emitted?.direction).toBe('remove');
    expect(liftChicken.emitted?.consumedGrams).toBe(140);

    // Put chicken back down -> does NOT cancel -140g and does NOT emit +140g; re-anchors at 650g
    const putBack = feedPlateau(engine, 650, 5000);
    expect(putBack.cancelled).toBeFalsy();
    expect(putBack.emitted).toBeUndefined();
    expect(engine.getCurrentPlateauG()).toBe(650);

    // Lift 80g broccoli from restored 650g -> 570g
    const liftBroccoli = feedPlateau(engine, 570, 8000);
    expect(liftBroccoli.emitted?.direction).toBe('remove');
    expect(liftBroccoli.emitted?.consumedGrams).toBe(80);
  });

  it('detects a quick dip held flat for >= 250ms in inverse mode when item is put back before stableHoldMs', () => {
    const engine = makeFastEngine('inverse');
    feedPlateau(engine, 650, 0);

    // Dip to 510g for 350ms (below 800ms stableHoldMs, above 250ms minDipHoldMs)
    const dipTimestamps = [2000, 2100, 2200, 2350];
    for (const ts of dipTimestamps) {
      const res = engine.ingest({
        scaleId: 's1',
        timestampMs: ts,
        weightGrams: 510,
        rawUnit: 'g',
        isStable: false,
      });
      expect(res.emittedDelta).toBeUndefined();
    }

    // Put item back to 650g -> window reaches 650g and emits the qualified -140g dip
    const returned = feedPlateau(engine, 650, 2500, 10, 100);
    expect(returned.emitted?.direction).toBe('remove');
    expect(returned.emitted?.consumedGrams).toBe(140);
    expect(returned.emitted?.fromPlateauG).toBe(650);
    expect(returned.emitted?.toPlateauG).toBe(650);
    expect(engine.getCurrentPlateauG()).toBe(650);

    // Subsequent dip 650g -> 580g locks -70g cleanly
    const nextDip = feedPlateau(engine, 580, 5000);
    expect(nextDip.emitted?.direction).toBe('remove');
    expect(nextDip.emitted?.consumedGrams).toBe(70);
  });

  it('ignores brief unstabilized blips (< 250ms) in inverse mode', () => {
    const engine = makeFastEngine('inverse');
    feedPlateau(engine, 650, 0);

    // Brief wobble down to 510g for only 150ms (isStable: false)
    engine.ingest({ scaleId: 's1', timestampMs: 2000, weightGrams: 510, rawUnit: 'g', isStable: false });
    engine.ingest({ scaleId: 's1', timestampMs: 2150, weightGrams: 510, rawUnit: 'g', isStable: false });

    const back = feedPlateau(engine, 650, 2300, 12, 100);
    expect(back.emitted).toBeUndefined();
  });

  it('locks auto mode to additive on first positive delta after initial placement and ignores drops', () => {
    const engine = makeFastEngine('auto');
    const first = feedPlateau(engine, 200, 0);
    expect(first.emitted?.consumedGrams).toBe(200);
    expect(first.emitted?.isInitialPlacement).toBe(true);
    expect(engine.getResolvedAutoMode()).toBeNull();

    // First delta is +100g -> locks resolvedMode = 'additive'
    const add = feedPlateau(engine, 300, 2000);
    expect(add.emitted?.direction).toBe('add');
    expect(add.emitted?.consumedGrams).toBe(100);
    expect(add.lastResult.resolvedMode).toBe('additive');
    expect(engine.getEffectiveMode()).toBe('additive');

    // Subsequent negative drop (-40g -> 260g) is ignored as a rung
    const rem = feedPlateau(engine, 260, 5000);
    expect(rem.emitted).toBeUndefined();
    expect(engine.getCurrentPlateauG()).toBe(260);

    // Lifting bowl to 0g enters LIFT_SUSPENDED and returning with +60g emits add rung
    const lift = feedPlateau(engine, 0, 8000, 6);
    expect(lift.lastResult.state).toBe('LIFT_SUSPENDED');
    const returned = feedPlateau(engine, 320, 9500);
    expect(returned.emitted?.direction).toBe('add');
    expect(returned.emitted?.consumedGrams).toBe(60);

    // Resetting clears the auto direction lock
    engine.reset(false);
    expect(engine.getResolvedAutoMode()).toBeNull();
    expect(engine.getEffectiveMode()).toBe('auto');
  });

  it('converts initial auto placement into inverse stack on first negative delta and measures subsequent dips', () => {
    const engine = makeFastEngine('auto');
    const initPlate = feedPlateau(engine, 650, 0);
    expect(initPlate.emitted?.isInitialPlacement).toBe(true);
    expect(engine.getResolvedAutoMode()).toBeNull();

    // First delta is -140g -> converts 650g to stack baseline & locks resolvedMode = 'inverse'
    const liftChicken = feedPlateau(engine, 510, 2000);
    expect(liftChicken.emitted?.direction).toBe('remove');
    expect(liftChicken.emitted?.consumedGrams).toBe(140);
    expect(liftChicken.convertedInitialToInverseStack).toBe(true);
    expect(liftChicken.lastResult.resolvedMode).toBe('inverse');
    expect(engine.getBaselineG()).toBe(650);
    expect(engine.getEffectiveMode()).toBe('inverse');

    // Putting item back (+140g -> 650g) does not emit an add rung or cancel -140g
    const putBack = feedPlateau(engine, 650, 5000);
    expect(putBack.emitted).toBeUndefined();
    expect(putBack.cancelled).toBeFalsy();
    expect(engine.getCurrentPlateauG()).toBe(650);

    // Next dip (-80g -> 570g) locks cleanly
    const liftVeg = feedPlateau(engine, 570, 8000);
    expect(liftVeg.emitted?.direction).toBe('remove');
    expect(liftVeg.emitted?.consumedGrams).toBe(80);
  });

  it('re-anchors on hardware/app tare, uses full stableHoldMs before and after tare, and ignores negative container-removal weights', () => {
    const engine = new DeltaEngine('auto', { stableHoldMs: 5000 });
    const initial = feedPlateau(engine, 200, 0);
    expect(initial.emitted).toBeUndefined();
    expect(engine.tick(2000)?.emittedDelta).toBeUndefined();
    expect(engine.tick(5100)?.emittedDelta?.consumedGrams).toBe(200);

    // Hardware tare event re-anchors at 0g and unlocks Auto direction
    const tareRes = engine.ingest({
      scaleId: 's1',
      timestampMs: 6000,
      weightGrams: 0,
      rawUnit: 'g',
      isStable: true,
      isTareEvent: true,
    });
    expect(tareRes.tared).toBe(true);
    expect(engine.getCurrentPlateauG()).toBe(0);
    expect(engine.getResolvedAutoMode()).toBeNull();

    // Removing the tared 200g bowl reads -200g -> ignored without false rung
    const neg = feedPlateau(engine, -200, 6500, 14, 500);
    expect(neg.emitted).toBeUndefined();
    expect(engine.getCurrentPlateauG()).toBe(0);

    // Post-tare pour (+100g) requires full 5000ms stableHoldMs
    const early = engine.ingest({
      scaleId: 's1',
      timestampMs: 15000,
      weightGrams: 100,
      rawUnit: 'g',
      isStable: true,
    });
    expect(early.state).toBe('SETTLING');
    expect(engine.tick(17000)?.emittedDelta).toBeUndefined();
    const locked = engine.tick(20100);
    expect(locked?.emittedDelta?.direction).toBe('add');
    expect(locked?.emittedDelta?.consumedGrams).toBe(100);
    expect(locked?.emittedDelta?.isInitialPlacement).toBeUndefined();
  });

  it('reports settleProgress ramping from 0 to 1 during stableHoldMs before lock', () => {
    const engine = makeFastEngine('additive');
    feedPlateau(engine, 200, 0);

    const progressValues: number[] = [];
    for (let i = 0; i < 12; i++) {
      const res = engine.ingest({
        scaleId: 's1',
        timestampMs: 2000 + i * 100,
        weightGrams: 350,
        rawUnit: 'g',
        isStable: true,
      });
      if (res.state === 'SETTLING' || res.emittedDelta) {
        progressValues.push(res.settleProgress);
      }
    }

    expect(progressValues.some((p) => p > 0 && p < 1)).toBe(true);
    expect(progressValues[progressValues.length - 1]).toBe(1);
  });

  it('auto-locks via tick() when sparse real BLE scale stops sending packets after stabilizing', () => {
    const engine = makeFastEngine('auto');
    feedPlateau(engine, 200, 0);

    // Hardware sends a single stable packet for +140g (340g) after windowMs and stops streaming
    const first = engine.ingest({
      scaleId: 's1',
      timestampMs: 2100,
      weightGrams: 340,
      rawUnit: 'g',
      isStable: true,
    });
    expect(first.state).toBe('SETTLING');
    expect(first.emittedDelta).toBeUndefined();

    // Tick halfway through stableHoldMs (800ms) -> ramps progress cleanly
    const mid = engine.tick(2500);
    expect(mid?.state).toBe('SETTLING');
    expect(mid?.settleProgress).toBeGreaterThan(0.4);
    expect(mid?.settleProgress).toBeLessThan(1);
    expect(mid?.emittedDelta).toBeUndefined();

    // Tick after stableHoldMs -> locks Rung +140g without extra BLE packets
    const locked = engine.tick(2950);
    expect(locked?.emittedDelta?.direction).toBe('add');
    expect(locked?.emittedDelta?.consumedGrams).toBe(140);
    expect(engine.getState()).toBe('IDLE');
    expect(engine.tick(3100)).toBeNull();
  });

  it('promotes CHANGING state to SETTLING and auto-locks after 350ms quiet gap', () => {
    const engine = makeFastEngine('auto');
    feedPlateau(engine, 0, 0);

    engine.ingest({
      scaleId: 's1',
      timestampMs: 2000,
      weightGrams: 120,
      rawUnit: 'g',
      isStable: false,
    });
    const changing = engine.ingest({
      scaleId: 's1',
      timestampMs: 2150,
      weightGrams: 145,
      rawUnit: 'g',
      isStable: false,
    });
    expect(changing.state).toBe('CHANGING');

    // Too early (within 350ms of last sample): still waiting for settling
    expect(engine.tick(2400)).toBeNull();

    // At 2550ms (400ms quiet): enters SETTLING with settleStartMs = 2150
    const settling = engine.tick(2550);
    expect(settling?.state).toBe('SETTLING');

    // At 3000ms (850ms since last sample): auto-locks +145g
    const locked = engine.tick(3000);
    expect(locked?.emittedDelta?.consumedGrams).toBe(145);
  });

  it('seeds 0g base when food is picked first so the first item locks directly as Rung 1', () => {
    const engine = makeFastEngine('auto');
    expect(engine.seedZeroBaselineIfEmpty()).toBe(true);
    expect(engine.getBaselineG()).toBe(0);

    const firstFood = feedPlateau(engine, 165, 1000);
    expect(firstFood.baselineCaptured).toBeFalsy();
    expect(firstFood.emitted?.direction).toBe('add');
    expect(firstFood.emitted?.consumedGrams).toBe(165);
  });

  it('resumes from LIFT_SUSPENDED via tick() when sparse BLE packets stop right after returning bowl', () => {
    const engine = makeFastEngine('additive');
    feedPlateau(engine, 260, 0);

    // Pick bowl up to 0g -> LIFT_SUSPENDED
    const lift = feedPlateau(engine, 0, 2000, 6, 100);
    expect(lift.lastResult.state).toBe('LIFT_SUSPENDED');

    // Return bowl with +60g (320g) within windowMs of 0g and stop sending packets
    const ret = engine.ingest({
      scaleId: 's1',
      timestampMs: 2650,
      weightGrams: 320,
      rawUnit: 'g',
      isStable: true,
    });
    expect(ret.state).toBe('LIFT_SUSPENDED');
    expect(ret.emittedDelta).toBeUndefined();

    // Wait past 350ms quiet + 800ms stableHoldMs -> tick() reports progress and then locks +60g
    const mid = engine.tick(3050);
    expect(mid?.state).toBe('LIFT_SUSPENDED');
    expect(mid?.settleProgress).toBeGreaterThan(0);
    expect(mid?.emittedDelta).toBeUndefined();
    const locked = engine.tick(3500);
    expect(locked?.resumedFromLift).toBe(true);
    expect(locked?.emittedDelta?.direction).toBe('add');
    expect(locked?.emittedDelta?.consumedGrams).toBe(60);
    expect(engine.getState()).toBe('IDLE');
  });

  it('keeps physical scale weight synchronized on resetSynced() and handles pours, lifts, and empty-pan removal cleanly', () => {
    const engine = makeFastEngine('auto');
    feedPlateau(engine, 200, 0);
    feedPlateau(engine, 300, 2000);

    // Reset with 300g still on the scale
    const resetRes = engine.resetSynced(300);
    expect(resetRes.state).toBe('IDLE');
    expect(resetRes.baselineG).toBe(300);
    expect(resetRes.currentPlateauG).toBe(300);
    expect(resetRes.resolvedMode).toBeNull();

    // Feeding the unchanged 300g weight emits no phantom +300g rung
    const same = feedPlateau(engine, 300, 5000);
    expect(same.emitted).toBeUndefined();

    // Pouring +80g onto the synced 300g scale locks +80g
    const pour = feedPlateau(engine, 380, 7000);
    expect(pour.emitted?.direction).toBe('add');
    expect(pour.emitted?.consumedGrams).toBe(80);

    // Reset at 380g, then lift old item off to 0g -> smoothly re-anchors to 0g without bogus -380g rung
    engine.resetSynced(380);
    const removed = engine.ingest({
      scaleId: 's1',
      timestampMs: 9500,
      weightGrams: 0,
      rawUnit: 'g',
      isStable: true,
    });
    expect(removed.emittedDelta).toBeUndefined();
    expect(removed.currentPlateauG).toBe(0);
    expect(engine.getBaselineG()).toBe(0);

    const nextBowl = feedPlateau(engine, 200, 11000);
    expect(nextBowl.emitted?.direction).toBe('add');
    expect(nextBowl.emitted?.consumedGrams).toBe(200);

    // Reset at 650g and lift 140g off -> locks -140g in inverse mode
    engine.resetSynced(650);
    const liftOff = feedPlateau(engine, 510, 14000);
    expect(liftOff.emitted?.direction).toBe('remove');
    expect(liftOff.emitted?.consumedGrams).toBe(140);
    expect(liftOff.lastResult.resolvedMode).toBe('inverse');
  });

  it('tracks bowl lift-off to add food in unlocked auto mode and emits only the added weight', () => {
    const engine = makeFastEngine('auto');

    // Place empty 200g bowl (auto mode still unlocked)
    const bowl = feedPlateau(engine, 200, 0);
    expect(bowl.emitted?.consumedGrams).toBe(200);
    expect(bowl.emitted?.isInitialPlacement).toBe(true);
    expect(engine.getResolvedAutoMode()).toBeNull();

    // Lift bowl completely off scale (0g) and take 2 minutes adding food off the scale
    const lift = feedPlateau(engine, 0, 2000, 6, 100);
    expect(lift.lastResult.state).toBe('LIFT_SUSPENDED');
    expect(lift.emitted).toBeUndefined();
    expect(engine.tick(122000)).toBeNull(); // still suspended after 2 min (< 10m liftGraceMs)

    // Return bowl with 150g of food added (350g total) -> must emit +150g, NOT +350g!
    const returningStart = engine.ingest({
      scaleId: 's1',
      timestampMs: 123000,
      weightGrams: 350,
      rawUnit: 'g',
      isStable: true,
    });
    expect(returningStart.state).toBe('LIFT_SUSPENDED');
    const midReturn = engine.tick(123500);
    expect(midReturn?.state).toBe('LIFT_SUSPENDED');
    expect(midReturn?.settleProgress).toBeGreaterThan(0);

    const locked = engine.tick(123900);
    expect(locked?.resumedFromLift).toBe(true);
    expect(locked?.emittedDelta?.direction).toBe('add');
    expect(locked?.emittedDelta?.fromPlateauG).toBe(200);
    expect(locked?.emittedDelta?.toPlateauG).toBe(350);
    expect(locked?.emittedDelta?.consumedGrams).toBe(150);
    expect(locked?.resolvedMode).toBe('additive');
    expect(engine.getEffectiveMode()).toBe('additive');
  });

  it('handles unlocked auto lift-off returning same weight or lighter weight accurately', () => {
    // Same weight returned -> silent resume, stays unlocked
    const sameEngine = makeFastEngine('auto');
    feedPlateau(sameEngine, 200, 0);
    const lift1 = feedPlateau(sameEngine, 0, 2000, 6, 100);
    expect(lift1.lastResult.state).toBe('LIFT_SUSPENDED');
    const sameBack = feedPlateau(sameEngine, 200, 4000);
    expect(sameBack.resumedFromLift).toBe(true);
    expect(sameBack.emitted).toBeUndefined();
    expect(sameEngine.getResolvedAutoMode()).toBeNull();

    // Lighter weight returned -> converts initial placement into inverse stack (-140g)
    const lighterEngine = makeFastEngine('auto');
    const initPlate = feedPlateau(lighterEngine, 650, 0);
    expect(initPlate.emitted?.isInitialPlacement).toBe(true);
    const lift2 = feedPlateau(lighterEngine, 0, 2000, 6, 100);
    expect(lift2.lastResult.state).toBe('LIFT_SUSPENDED');
    const lighterBack = feedPlateau(lighterEngine, 510, 4000);
    expect(lighterBack.resumedFromLift).toBe(true);
    expect(lighterBack.convertedInitialToInverseStack).toBe(true);
    expect(lighterBack.emitted?.direction).toBe('remove');
    expect(lighterBack.emitted?.consumedGrams).toBe(140);
    expect(lighterBack.lastResult.resolvedMode).toBe('inverse');
    expect(lighterEngine.getBaselineG()).toBe(650);
  });

  it('preserves additive bowl weight across a 2-minute lift off the scale and clears lift state on disconnect', () => {
    const engine = makeFastEngine('additive');
    feedPlateau(engine, 200, 0);
    const lift = feedPlateau(engine, 0, 2000, 6, 100);
    expect(lift.lastResult.state).toBe('LIFT_SUSPENDED');
    expect(engine.tick(122000)).toBeNull();

    const back = feedPlateau(engine, 350, 123000);
    expect(back.emitted?.direction).toBe('add');
    expect(back.emitted?.consumedGrams).toBe(150);

    // Lift again and disconnect -> wake up at 0g does NOT carry stale lift state
    feedPlateau(engine, 0, 126000, 6, 100);
    engine.ingest({
      scaleId: 's1',
      timestampMs: 127000,
      weightGrams: 0,
      rawUnit: 'g',
      isStable: false,
      isDiscontinuity: true,
    });
    const wake = feedPlateau(engine, 0, 128000);
    expect(wake.reanchoredAfterDisconnect).toBe(true);
    expect(wake.emitted).toBeUndefined();
    expect(engine.getCurrentPlateauG()).toBe(0);
  });
});
