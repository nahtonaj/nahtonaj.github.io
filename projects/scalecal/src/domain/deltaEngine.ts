import type { SessionMode, WeightDeltaEvent, WeightSample } from './types';

export type EngineState = 'IDLE' | 'CHANGING' | 'SETTLING' | 'LIFT_SUSPENDED' | 'DISCONNECTED';

export interface DeltaEngineConfig {
  windowMs: number;
  stableHoldMs: number;
  stabilityBandG: number;
  minDeltaG: number;
  minDipHoldMs: number;
  zeroThresholdG: number;
  liftGraceMs: number;
  putBackToleranceG: number;
}

export const DEFAULT_DELTA_CONFIG: DeltaEngineConfig = {
  windowMs: 700,
  stableHoldMs: 30000,
  stabilityBandG: 1.0,
  minDeltaG: 2.0,
  minDipHoldMs: 250,
  zeroThresholdG: 3.0,
  liftGraceMs: 600000,
  putBackToleranceG: 3.0,
};

export interface DeltaStepResult {
  state: EngineState;
  baselineG: number | null;
  currentPlateauG: number | null;
  settleProgress: number;
  resolvedMode?: 'additive' | 'inverse' | null;
  baselineCaptured?: boolean;
  emittedDelta?: Omit<
    WeightDeltaEvent,
    'id' | 'kind' | 'label' | 'kcal' | 'proteinG' | 'carbsG' | 'fatG'
  >;
  cancelledLastRemoveDelta?: boolean;
  resumedFromLift?: boolean;
  reanchoredAfterDisconnect?: boolean;
  tared?: boolean;
  convertedInitialToInverseStack?: boolean;
}

interface BufferedSample {
  ts: number;
  g: number;
}

interface DipCandidate {
  fromG: number;
  troughG: number;
  startMs: number;
  lastMs: number;
  sampleCount: number;
  qualified: boolean;
}

/**
 * Converts continuous scale readings into discrete plateau-to-plateau weight deltas
 * without requiring the user to press Tare.
 */
export class DeltaEngine {
  private mode: SessionMode;
  private config: DeltaEngineConfig;
  private state: EngineState = 'IDLE';
  private window: BufferedSample[] = [];
  private settleStartMs: number | null = null;
  private settleTargetG: number | null = null;
  private baselineG: number | null = null;
  private currentPlateauG: number | null = null;
  private liftSuspendedAtMs: number | null = null;
  private preLiftPlateauG: number | null = null;
  private autoLockedMode: 'additive' | 'inverse' | null = null;
  private dipTracker: DipCandidate | null = null;
  private disconnected = false;
  private hasInitialPlacement = false;
  private hasTaredAnchor = false;
  private anchoredAfterReset = false;
  private lastSample: { ts: number; g: number; scaleId: string; isStable: boolean } | null = null;

  constructor(mode: SessionMode = 'additive', config: Partial<DeltaEngineConfig> = {}) {
    this.mode = mode;
    this.config = { ...DEFAULT_DELTA_CONFIG, ...config };
  }

  public setConfig(partial: Partial<DeltaEngineConfig>): void {
    this.config = { ...this.config, ...partial };
  }

  public getConfig(): DeltaEngineConfig {
    return { ...this.config };
  }

  public setMode(mode: SessionMode): void {
    this.mode = mode;
    this.autoLockedMode = null;
    this.dipTracker = null;
  }

  public getMode(): SessionMode {
    return this.mode;
  }

  public getEffectiveMode(): SessionMode {
    return this.mode === 'auto' ? (this.autoLockedMode ?? 'auto') : this.mode;
  }

  public getResolvedAutoMode(): 'additive' | 'inverse' | null {
    return this.mode === 'auto' ? this.autoLockedMode : null;
  }

  public getState(): EngineState {
    return this.state;
  }

  public getBaselineG(): number | null {
    return this.baselineG;
  }

  public getCurrentPlateauG(): number | null {
    return this.currentPlateauG;
  }

  private clearSettle(): void {
    this.settleStartMs = null;
    this.settleTargetG = null;
  }

  private startSettle(ts: number, targetG: number): number {
    this.settleStartMs = ts;
    this.settleTargetG = targetG;
    return ts;
  }

  public reset(keepBaseline = false): void {
    this.window = [];
    this.clearSettle();
    this.liftSuspendedAtMs = null;
    this.preLiftPlateauG = null;
    this.autoLockedMode = null;
    this.dipTracker = null;
    this.disconnected = false;
    this.hasInitialPlacement = false;
    this.hasTaredAnchor = false;
    this.anchoredAfterReset = false;
    this.lastSample = null;
    this.state = 'IDLE';
    if (!keepBaseline) {
      this.baselineG = null;
      this.currentPlateauG = null;
    }
  }

  /**
   * Resets session rungs and unlocks Auto direction while keeping the engine synchronized
   * with the physical weight currently resting on the scale (or 0g when empty).
   */
  public resetSynced(currentWeightG: number | null): DeltaStepResult {
    this.reset(false);
    if (currentWeightG !== null && Number.isFinite(currentWeightG)) {
      if (currentWeightG > this.config.zeroThresholdG) {
        const rounded = Math.round(currentWeightG * 10) / 10;
        this.baselineG = rounded;
        this.currentPlateauG = rounded;
        this.anchoredAfterReset = true;
      } else {
        this.baselineG = 0;
        this.currentPlateauG = 0;
        this.anchoredAfterReset = false;
      }
    }
    return this.buildResult({
      state: 'IDLE',
      baselineG: this.baselineG,
      currentPlateauG: this.currentPlateauG,
      settleProgress: 0,
    });
  }

  /**
   * Re-anchors the active plateau to 0g after a manual or app-triggered scale Tare,
   * unlocking Auto direction so subsequent measurements run independently.
   */
  public handleTare(): DeltaStepResult {
    this.window = [];
    this.clearSettle();
    this.liftSuspendedAtMs = null;
    this.preLiftPlateauG = null;
    this.autoLockedMode = null;
    this.dipTracker = null;
    this.disconnected = false;
    this.hasInitialPlacement = false;
    this.hasTaredAnchor = true;
    this.anchoredAfterReset = false;
    this.lastSample = null;
    this.baselineG = 0;
    this.currentPlateauG = 0;
    this.state = 'IDLE';
    return this.buildResult({
      state: this.state,
      baselineG: this.baselineG,
      currentPlateauG: this.currentPlateauG,
      settleProgress: 0,
      tared: true,
    });
  }

  /**
   * Pre-anchors a 0g empty-pan baseline when a food is chosen before anything is weighed,
   * so the very first placed food immediately locks as Rung 1 instead of becoming a bowl baseline.
   */
  public seedZeroBaselineIfEmpty(): boolean {
    if (this.currentPlateauG !== null || this.disconnected) {
      return false;
    }
    this.baselineG = 0;
    this.currentPlateauG = 0;
    this.hasInitialPlacement = false;
    this.hasTaredAnchor = true;
    this.anchoredAfterReset = false;
    this.state = 'IDLE';
    this.clearSettle();
    return true;
  }

  public forceReanchor(
    weightGrams: number,
    lockDirection?: 'add' | 'remove',
    asInitialPlacement = false,
  ): void {
    const rounded = Math.round(weightGrams * 10) / 10;
    this.currentPlateauG = rounded;
    if (asInitialPlacement) {
      this.baselineG = 0;
      this.hasInitialPlacement = true;
    } else {
      if (this.baselineG === null) {
        this.baselineG = rounded;
      }
      this.hasInitialPlacement = false;
      if (this.mode === 'auto' && this.autoLockedMode === null && lockDirection) {
        this.autoLockedMode = lockDirection === 'add' ? 'additive' : 'inverse';
      }
    }
    this.disconnected = false;
    this.anchoredAfterReset = false;
    this.liftSuspendedAtMs = null;
    this.preLiftPlateauG = null;
    this.dipTracker = null;
    this.clearSettle();
    this.window = [];
    this.lastSample = null;
    this.state = 'IDLE';
  }

  private buildResult(partial: Omit<DeltaStepResult, 'resolvedMode'>): DeltaStepResult {
    return {
      ...partial,
      resolvedMode: this.getResolvedAutoMode(),
    };
  }

  private getHoldMsForCurrentTransition(candidateG: number): number {
    if (this.disconnected) {
      return Math.min(this.config.stableHoldMs, 800);
    }
    // Fast-capture non-rung transitions (0g empty-pan baseline or explicit inverse stack start)
    if (
      this.currentPlateauG === null &&
      (candidateG <= this.config.zeroThresholdG || this.mode === 'inverse')
    ) {
      return Math.min(this.config.stableHoldMs, 800);
    }
    if (
      this.getEffectiveMode() === 'inverse' &&
      this.currentPlateauG !== null &&
      candidateG >= this.currentPlateauG + this.config.minDeltaG
    ) {
      return Math.min(this.config.stableHoldMs, 800);
    }
    if (
      this.state === 'LIFT_SUSPENDED' &&
      (candidateG <= this.config.zeroThresholdG ||
        (this.preLiftPlateauG !== null &&
          Math.abs(candidateG - this.preLiftPlateauG) < this.config.minDeltaG))
    ) {
      return Math.min(this.config.stableHoldMs, 800);
    }
    return this.config.stableHoldMs;
  }

  private tryConsumeQualifiedDip(
    scaleId: string,
    ts: number,
    returnPlateauG: number,
  ): DeltaStepResult | null {
    const dip = this.dipTracker;
    if (!dip || !dip.qualified) {
      return null;
    }
    if (ts - dip.lastMs > this.config.liftGraceMs) {
      this.dipTracker = null;
      return null;
    }
    if (returnPlateauG < dip.troughG + this.config.minDeltaG) {
      return null;
    }
    const dipG = Math.round((dip.fromG - dip.troughG) * 10) / 10;
    this.dipTracker = null;
    if (dipG < this.config.minDeltaG) {
      return null;
    }
    let converted = false;
    if (this.mode === 'auto' && this.autoLockedMode === null) {
      this.autoLockedMode = 'inverse';
      converted = this.hasInitialPlacement;
      this.hasInitialPlacement = false;
      if (converted) {
        this.baselineG = dip.fromG;
      }
    }
    this.anchoredAfterReset = false;
    this.currentPlateauG = returnPlateauG;
    this.state = 'IDLE';
    this.clearSettle();
    return this.buildResult({
      state: this.state,
      baselineG: this.baselineG,
      currentPlateauG: this.currentPlateauG,
      settleProgress: 1,
      convertedInitialToInverseStack: converted || undefined,
      emittedDelta: {
        scaleId,
        timestampMs: ts,
        fromPlateauG: dip.fromG,
        toPlateauG: returnPlateauG,
        deltaG: -dipG,
        consumedGrams: dipG,
        direction: 'remove',
      },
    });
  }

  public ingest(sample: WeightSample): DeltaStepResult {
    if (sample.isDiscontinuity) {
      this.disconnected = true;
      this.window = [];
      this.clearSettle();
      this.liftSuspendedAtMs = null;
      this.preLiftPlateauG = null;
      this.dipTracker = null;
      this.lastSample = null;
      this.state = 'DISCONNECTED';
      return this.buildResult({
        state: this.state,
        baselineG: this.baselineG,
        currentPlateauG: this.currentPlateauG,
        settleProgress: 0,
      });
    }

    if (sample.isTareEvent) {
      return this.handleTare();
    }

    const ts = sample.timestampMs;
    const g = Math.round(sample.weightGrams * 10) / 10;
    this.lastSample = { ts, g, scaleId: sample.scaleId, isStable: sample.isStable };

    // Maintain sliding window
    this.window.push({ ts, g });
    const cutoff = ts - this.config.windowMs;
    while (this.window.length > 0 && this.window[0].ts < cutoff) {
      this.window.shift();
    }

    // If Reset occurred with an item on the pan and user removes it completely to ~0g,
    // re-anchor cleanly at 0g instead of emitting a bogus negative lift-off rung.
    if (
      this.anchoredAfterReset &&
      this.autoLockedMode === null &&
      !this.disconnected &&
      g <= this.config.zeroThresholdG
    ) {
      this.anchoredAfterReset = false;
      this.baselineG = 0;
      this.currentPlateauG = 0;
      this.hasInitialPlacement = false;
      this.dipTracker = null;
      this.clearSettle();
      this.window = g >= -this.config.zeroThresholdG ? [{ ts, g }] : [];
      this.state = 'IDLE';
      return this.buildResult({
        state: 'IDLE',
        baselineG: 0,
        currentPlateauG: 0,
        settleProgress: 0,
      });
    }

    const effectiveMode = this.getEffectiveMode();

    // Immediate lift-off detection in additive or unlocked auto mode when bowl is picked up off scale
    // so adding food away from the pan emits only the added weight when returned.
    if (
      (effectiveMode === 'additive' || effectiveMode === 'auto') &&
      this.state !== 'LIFT_SUSPENDED' &&
      !this.disconnected &&
      this.currentPlateauG !== null &&
      this.currentPlateauG > 15 &&
      g <= this.config.zeroThresholdG
    ) {
      this.preLiftPlateauG = this.currentPlateauG;
      this.liftSuspendedAtMs = ts;
      this.clearSettle();
      this.dipTracker = null;
      this.state = 'LIFT_SUSPENDED';
      return this.buildResult({
        state: this.state,
        baselineG: this.baselineG,
        currentPlateauG: this.currentPlateauG,
        settleProgress: 0,
      });
    }

    // Track lift-off dip candidates in inverse (or unlocked auto) mode (ignore negative post-tare weight)
    if (!this.disconnected && this.state !== 'LIFT_SUSPENDED' && this.currentPlateauG !== null) {
      if (effectiveMode === 'inverse' || effectiveMode === 'auto') {
        if (g <= this.currentPlateauG - this.config.minDeltaG && g >= -this.config.zeroThresholdG) {
          if (!this.dipTracker) {
            this.dipTracker = {
              fromG: this.currentPlateauG,
              troughG: g,
              startMs: ts,
              lastMs: ts,
              sampleCount: 1,
              qualified: sample.isStable,
            };
          } else if (Math.abs(g - this.dipTracker.troughG) <= this.config.stabilityBandG) {
            const count = this.dipTracker.sampleCount + 1;
            const avgTrough =
              Math.round(((this.dipTracker.troughG * this.dipTracker.sampleCount + g) / count) * 10) /
              10;
            this.dipTracker = {
              ...this.dipTracker,
              troughG: avgTrough,
              lastMs: ts,
              sampleCount: count,
              qualified:
                this.dipTracker.qualified ||
                sample.isStable ||
                ts - this.dipTracker.startMs >= this.config.minDipHoldMs,
            };
          } else if (
            this.dipTracker.qualified &&
            g > this.dipTracker.troughG + this.config.minDeltaG
          ) {
            // Weight is rising back up after a qualified trough — preserve dipTracker
          } else {
            this.dipTracker = {
              fromG: this.currentPlateauG,
              troughG: g,
              startMs: ts,
              lastMs: ts,
              sampleCount: 1,
              qualified: sample.isStable,
            };
          }
        } else if (this.dipTracker && !this.dipTracker.qualified) {
          this.dipTracker = null;
        }
      } else {
        this.dipTracker = null;
      }
    }

    // Check window spread (and honor hardware isStable packets when notifications are sparse)
    const spread = this.getWindowSpread();
    const isWindowFlat =
      (this.window.length >= 2 && spread <= this.config.stabilityBandG) ||
      (sample.isStable && this.window.length >= 1 && spread <= this.config.stabilityBandG);

    if (!isWindowFlat) {
      this.clearSettle();
      if (this.state !== 'LIFT_SUSPENDED' && !this.disconnected) {
        this.state = 'CHANGING';
      }
      return this.buildResult({
        state: this.state,
        baselineG: this.baselineG,
        currentPlateauG: this.currentPlateauG,
        settleProgress: 0,
      });
    }

    // If already sitting on the locked plateau within micro-drift deadband, consume any qualified dip or stay IDLE
    if (
      this.state !== 'LIFT_SUSPENDED' &&
      !this.disconnected &&
      this.currentPlateauG !== null &&
      Math.abs(this.getWindowAverage() - this.currentPlateauG) < this.config.minDeltaG
    ) {
      const avgG = this.getWindowAverage();
      const dipResult = this.tryConsumeQualifiedDip(sample.scaleId, ts, avgG);
      if (dipResult) {
        return dipResult;
      }
      this.dipTracker = null;
      this.state = 'IDLE';
      this.clearSettle();
      return this.buildResult({
        state: this.state,
        baselineG: this.baselineG,
        currentPlateauG: this.currentPlateauG,
        settleProgress: 0,
      });
    }

    // Window is flat -> check hold duration (reset timer if weight jumped to a new candidate across a gap)
    const plateauG = this.getWindowAverage();
    if (
      this.settleStartMs === null ||
      (this.settleTargetG !== null &&
        Math.abs(plateauG - this.settleTargetG) >= this.config.minDeltaG)
    ) {
      this.startSettle(ts, plateauG);
      if (this.state !== 'LIFT_SUSPENDED' && !this.disconnected) {
        this.state = 'SETTLING';
      }
      return this.buildResult({
        state: this.state,
        baselineG: this.baselineG,
        currentPlateauG: this.currentPlateauG,
        settleProgress: 0,
      });
    }

    const holdMs = this.getHoldMsForCurrentTransition(plateauG);
    const elapsedHold = ts - this.settleStartMs;
    if (elapsedHold < holdMs) {
      if (this.state !== 'LIFT_SUSPENDED' && !this.disconnected) {
        this.state = 'SETTLING';
      }
      const progress = Math.max(0, Math.min(1, elapsedHold / Math.max(1, holdMs)));
      const showReturnProgress =
        this.state === 'LIFT_SUSPENDED' && plateauG > this.config.zeroThresholdG;
      return this.buildResult({
        state: this.state,
        baselineG: this.baselineG,
        currentPlateauG: this.currentPlateauG,
        settleProgress: this.state === 'SETTLING' || showReturnProgress ? progress : 0,
      });
    }

    // Stable plateau reached!
    return this.finalizePlateau(sample.scaleId, ts, plateauG);
  }

  /**
   * Advances settle timer when real BLE hardware stops or throttles duplicate notifications
   * once weight stabilizes, ensuring auto-lock completes reliably without needing extra packets.
   */
  public tick(nowMs: number): DeltaStepResult | null {
    if (!this.lastSample || this.state === 'IDLE') {
      return null;
    }

    if (this.disconnected) {
      if (this.settleStartMs === null && nowMs - this.lastSample.ts < 350) {
        return null;
      }
      const settleStart =
        this.settleStartMs ?? this.startSettle(this.lastSample.ts, this.lastSample.g);
      if (nowMs - settleStart >= this.getHoldMsForCurrentTransition(this.lastSample.g)) {
        return this.finalizePlateau(this.lastSample.scaleId, nowMs, this.lastSample.g);
      }
      return null;
    }

    if (this.state === 'LIFT_SUSPENDED') {
      if (this.lastSample.g > this.config.zeroThresholdG) {
        if (this.settleStartMs === null && nowMs - this.lastSample.ts < 350) {
          return null;
        }
        const settleStart =
          this.settleStartMs ?? this.startSettle(this.lastSample.ts, this.lastSample.g);
        const holdMs = this.getHoldMsForCurrentTransition(this.lastSample.g);
        const elapsedHold = nowMs - settleStart;
        if (elapsedHold >= holdMs) {
          return this.finalizePlateau(this.lastSample.scaleId, nowMs, this.lastSample.g);
        }
        return this.buildResult({
          state: 'LIFT_SUSPENDED',
          baselineG: this.baselineG,
          currentPlateauG: this.currentPlateauG,
          settleProgress: Math.max(0, Math.min(1, elapsedHold / Math.max(1, holdMs))),
        });
      }
      if (
        this.liftSuspendedAtMs !== null &&
        nowMs - this.liftSuspendedAtMs > this.config.liftGraceMs &&
        this.lastSample.g <= this.config.zeroThresholdG
      ) {
        this.state = 'IDLE';
        this.liftSuspendedAtMs = null;
        this.preLiftPlateauG = null;
        this.currentPlateauG = this.lastSample.g;
        return this.buildResult({
          state: this.state,
          baselineG: this.baselineG,
          currentPlateauG: this.currentPlateauG,
          settleProgress: 0,
        });
      }
      return null;
    }

    if (this.state === 'CHANGING') {
      if (nowMs - this.lastSample.ts < 350) {
        return null;
      }
      if (
        this.currentPlateauG !== null &&
        Math.abs(this.lastSample.g - this.currentPlateauG) < this.config.minDeltaG
      ) {
        const dipResult = this.tryConsumeQualifiedDip(
          this.lastSample.scaleId,
          nowMs,
          this.lastSample.g,
        );
        if (dipResult) {
          return dipResult;
        }
        this.dipTracker = null;
        this.state = 'IDLE';
        this.clearSettle();
        return this.buildResult({
          state: this.state,
          baselineG: this.baselineG,
          currentPlateauG: this.currentPlateauG,
          settleProgress: 0,
        });
      }
      this.state = 'SETTLING';
      this.startSettle(this.lastSample.ts, this.lastSample.g);
    }

    // state === 'SETTLING'
    const settleStart =
      this.settleStartMs ?? this.startSettle(this.lastSample.ts, this.lastSample.g);
    const holdMs = this.getHoldMsForCurrentTransition(this.lastSample.g);
    const elapsedHold = nowMs - settleStart;
    if (elapsedHold < holdMs) {
      return this.buildResult({
        state: 'SETTLING',
        baselineG: this.baselineG,
        currentPlateauG: this.currentPlateauG,
        settleProgress: Math.max(0, Math.min(1, elapsedHold / Math.max(1, holdMs))),
      });
    }

    return this.finalizePlateau(this.lastSample.scaleId, nowMs, this.lastSample.g);
  }

  private finalizePlateau(scaleId: string, ts: number, plateauG: number): DeltaStepResult {
    this.clearSettle();

    // Case 1: Reconnecting after auto-shutoff / BLE disconnect
    if (this.disconnected) {
      this.disconnected = false;
      this.dipTracker = null;
      const safePlateauG =
        plateauG < -this.config.zeroThresholdG ? (this.currentPlateauG ?? 0) : plateauG;
      this.currentPlateauG = safePlateauG;
      if (this.baselineG === null) {
        this.baselineG = safePlateauG;
      }
      this.state = 'IDLE';
      return this.buildResult({
        state: this.state,
        baselineG: this.baselineG,
        currentPlateauG: this.currentPlateauG,
        settleProgress: 0,
        reanchoredAfterDisconnect: true,
      });
    }

    // Case 2: Returning from temporary bowl lift in Additive mode
    if (this.state === 'LIFT_SUSPENDED' && this.preLiftPlateauG !== null) {
      // If still sitting near 0g, remain suspended until grace expires
      if (plateauG <= this.config.zeroThresholdG) {
        if (this.liftSuspendedAtMs !== null && ts - this.liftSuspendedAtMs > this.config.liftGraceMs) {
          // User removed bowl permanently and ended lift grace -> reset baseline to 0g
          this.state = 'IDLE';
          this.liftSuspendedAtMs = null;
          this.preLiftPlateauG = null;
          this.currentPlateauG = plateauG;
        }
        return this.buildResult({
          state: this.state,
          baselineG: this.baselineG,
          currentPlateauG: this.currentPlateauG,
          settleProgress: 0,
        });
      }

      const prev = this.preLiftPlateauG;
      const netDelta = Math.round((plateauG - prev) * 10) / 10;
      this.liftSuspendedAtMs = null;
      this.preLiftPlateauG = null;
      this.currentPlateauG = plateauG;
      this.anchoredAfterReset = false;
      this.state = 'IDLE';

      if (netDelta >= this.config.minDeltaG) {
        if (this.mode === 'auto' && this.autoLockedMode === null) {
          this.autoLockedMode = 'additive';
          this.hasInitialPlacement = false;
        }
        return this.buildResult({
          state: this.state,
          baselineG: this.baselineG,
          currentPlateauG: this.currentPlateauG,
          settleProgress: 1,
          resumedFromLift: true,
          emittedDelta: {
            scaleId,
            timestampMs: ts,
            fromPlateauG: prev,
            toPlateauG: plateauG,
            deltaG: netDelta,
            consumedGrams: netDelta,
            direction: 'add',
          },
        });
      }

      if (
        netDelta <= -this.config.minDeltaG &&
        this.mode === 'auto' &&
        this.autoLockedMode === null
      ) {
        const converted = this.hasInitialPlacement;
        this.autoLockedMode = 'inverse';
        this.hasInitialPlacement = false;
        if (converted) {
          this.baselineG = prev;
        }
        const absG = Math.round(Math.abs(netDelta) * 10) / 10;
        return this.buildResult({
          state: this.state,
          baselineG: this.baselineG,
          currentPlateauG: this.currentPlateauG,
          settleProgress: 1,
          resumedFromLift: true,
          convertedInitialToInverseStack: converted || undefined,
          emittedDelta: {
            scaleId,
            timestampMs: ts,
            fromPlateauG: prev,
            toPlateauG: plateauG,
            deltaG: netDelta,
            consumedGrams: absG,
            direction: 'remove',
          },
        });
      }

      return this.buildResult({
        state: this.state,
        baselineG: this.baselineG,
        currentPlateauG: this.currentPlateauG,
        settleProgress: 0,
        resumedFromLift: true,
      });
    }

    // Case 3: First plateau capture
    if (this.currentPlateauG === null) {
      this.dipTracker = null;
      this.state = 'IDLE';
      if (plateauG <= this.config.zeroThresholdG) {
        this.baselineG = 0;
        this.currentPlateauG = 0;
        return this.buildResult({
          state: this.state,
          baselineG: this.baselineG,
          currentPlateauG: this.currentPlateauG,
          settleProgress: 1,
          baselineCaptured: true,
        });
      }
      if (this.mode === 'inverse') {
        this.baselineG = plateauG;
        this.currentPlateauG = plateauG;
        return this.buildResult({
          state: this.state,
          baselineG: this.baselineG,
          currentPlateauG: this.currentPlateauG,
          settleProgress: 1,
          baselineCaptured: true,
        });
      }
      const absFirst = Math.round(plateauG * 10) / 10;
      this.baselineG = 0;
      this.currentPlateauG = plateauG;
      if (this.mode === 'auto') {
        this.hasInitialPlacement = true;
      }
      return this.buildResult({
        state: this.state,
        baselineG: this.baselineG,
        currentPlateauG: this.currentPlateauG,
        settleProgress: 1,
        emittedDelta: {
          scaleId,
          timestampMs: ts,
          fromPlateauG: 0,
          toPlateauG: plateauG,
          deltaG: absFirst,
          consumedGrams: absFirst,
          direction: 'add',
          isInitialPlacement: this.mode === 'auto' || undefined,
        },
      });
    }

    // Ignore negative weight readings when an empty tared container is removed from the pan
    if (plateauG < -this.config.zeroThresholdG) {
      this.dipTracker = null;
      this.state = 'IDLE';
      return this.buildResult({
        state: this.state,
        baselineG: this.baselineG,
        currentPlateauG: this.currentPlateauG,
        settleProgress: 0,
      });
    }

    // Case 4: Compare against previous stable plateau
    const prevPlateau = this.currentPlateauG;
    const rawDelta = Math.round((plateauG - prevPlateau) * 10) / 10;

    if (Math.abs(rawDelta) < this.config.minDeltaG) {
      const dipResult = this.tryConsumeQualifiedDip(scaleId, ts, plateauG);
      if (dipResult) {
        return dipResult;
      }
      this.dipTracker = null;
      this.state = 'IDLE';
      return this.buildResult({
        state: this.state,
        baselineG: this.baselineG,
        currentPlateauG: this.currentPlateauG,
        settleProgress: 0,
      });
    }

    // First object placed onto a 0g pan after connecting
    if (prevPlateau <= this.config.zeroThresholdG && rawDelta >= this.config.minDeltaG) {
      if (this.mode === 'inverse') {
        this.baselineG = plateauG;
        this.currentPlateauG = plateauG;
        this.dipTracker = null;
        this.state = 'IDLE';
        return this.buildResult({
          state: this.state,
          baselineG: this.baselineG,
          currentPlateauG: this.currentPlateauG,
          settleProgress: 1,
          baselineCaptured: true,
        });
      }
      if (
        this.mode === 'auto' &&
        this.autoLockedMode === null &&
        !this.hasTaredAnchor &&
        !this.hasInitialPlacement
      ) {
        this.hasInitialPlacement = true;
        this.currentPlateauG = plateauG;
        this.dipTracker = null;
        this.state = 'IDLE';
        return this.buildResult({
          state: this.state,
          baselineG: this.baselineG,
          currentPlateauG: this.currentPlateauG,
          settleProgress: 1,
          emittedDelta: {
            scaleId,
            timestampMs: ts,
            fromPlateauG: 0,
            toPlateauG: plateauG,
            deltaG: rawDelta,
            consumedGrams: rawDelta,
            direction: 'add',
            isInitialPlacement: true,
          },
        });
      }
    }

    let effectiveMode = this.getEffectiveMode();
    if (
      effectiveMode !== 'additive' &&
      this.dipTracker?.qualified &&
      plateauG >= this.dipTracker.troughG + this.config.minDeltaG
    ) {
      const dipResult = this.tryConsumeQualifiedDip(scaleId, ts, plateauG);
      if (dipResult) {
        return dipResult;
      }
    }

    this.dipTracker = null;
    this.currentPlateauG = plateauG;
    this.anchoredAfterReset = false;
    this.state = 'IDLE';

    let converted = false;
    if (effectiveMode === 'auto') {
      this.autoLockedMode = rawDelta > 0 ? 'additive' : 'inverse';
      effectiveMode = this.autoLockedMode;
      if (effectiveMode === 'inverse') {
        converted = this.hasInitialPlacement;
        this.hasInitialPlacement = false;
        if (converted) {
          this.baselineG = prevPlateau;
        }
      } else {
        this.hasInitialPlacement = false;
      }
    }

    if (effectiveMode === 'additive') {
      if (rawDelta >= this.config.minDeltaG) {
        return this.buildResult({
          state: this.state,
          baselineG: this.baselineG,
          currentPlateauG: this.currentPlateauG,
          settleProgress: 1,
          emittedDelta: {
            scaleId,
            timestampMs: ts,
            fromPlateauG: prevPlateau,
            toPlateauG: plateauG,
            deltaG: rawDelta,
            consumedGrams: rawDelta,
            direction: 'add',
          },
        });
      }
      return this.buildResult({
        state: this.state,
        baselineG: this.baselineG,
        currentPlateauG: this.currentPlateauG,
        settleProgress: 0,
      });
    }

    // Inverse / Lift-Off mode: negative delta emits remove rung; positive put-back silently re-anchors
    if (rawDelta <= -this.config.minDeltaG) {
      const absG = Math.round(Math.abs(rawDelta) * 10) / 10;
      return this.buildResult({
        state: this.state,
        baselineG: this.baselineG,
        currentPlateauG: this.currentPlateauG,
        settleProgress: 1,
        convertedInitialToInverseStack: converted || undefined,
        emittedDelta: {
          scaleId,
          timestampMs: ts,
          fromPlateauG: prevPlateau,
          toPlateauG: plateauG,
          deltaG: rawDelta,
          consumedGrams: absG,
          direction: 'remove',
        },
      });
    }

    return this.buildResult({
      state: this.state,
      baselineG: this.baselineG,
      currentPlateauG: this.currentPlateauG,
      settleProgress: 0,
    });
  }

  private getWindowSpread(): number {
    if (this.window.length === 0) return 0;
    let min = Infinity;
    let max = -Infinity;
    for (const s of this.window) {
      if (s.g < min) min = s.g;
      if (s.g > max) max = s.g;
    }
    return max - min;
  }

  private getWindowAverage(): number {
    if (this.window.length === 0) return 0;
    let sum = 0;
    for (const s of this.window) {
      sum += s.g;
    }
    return Math.round((sum / this.window.length) * 10) / 10;
  }
}
