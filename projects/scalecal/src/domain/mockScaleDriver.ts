import { encodeMockEsn00Packet, dataViewToHex } from './esn00Parser';
import type { DisconnectListener, SampleListener, ScaleDriver } from './scaleDriver';
import type { ScaleInfo, WeightSample } from './types';

export class MockScaleDriver implements ScaleDriver {
  public info: ScaleInfo;
  private sampleListeners = new Set<SampleListener>();
  private disconnectListeners = new Set<DisconnectListener>();
  private timerId: number | null = null;
  private currentG = 0;
  private targetG = 0;
  private rampStepG = 0;
  private jitterCounter = 0;

  constructor(id: string, name: string) {
    this.info = {
      id,
      name,
      kind: 'mock',
      connected: false,
    };
  }

  public async connect(): Promise<void> {
    if (this.info.connected) return;
    this.info = { ...this.info, connected: true };
    this.timerId = window.setInterval(() => this.tick(), 100);
  }

  public async disconnect(): Promise<void> {
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
    if (!this.info.connected) return;
    this.info = { ...this.info, connected: false };
    this.emitSample({
      scaleId: this.info.id,
      timestampMs: Date.now(),
      weightGrams: this.currentG,
      rawUnit: 'g',
      isStable: false,
      isDiscontinuity: true,
    });
    for (const cb of this.disconnectListeners) {
      cb(this.info.id);
    }
  }

  public onSample(listener: SampleListener): () => void {
    this.sampleListeners.add(listener);
    return () => this.sampleListeners.delete(listener);
  }

  public onDisconnect(listener: DisconnectListener): () => void {
    this.disconnectListeners.add(listener);
    return () => this.disconnectListeners.delete(listener);
  }

  public getCurrentTargetG(): number {
    return this.targetG;
  }

  public setTargetWeight(grams: number, instant = false): void {
    const next = Math.max(0, Math.round(grams * 10) / 10);
    this.targetG = next;
    if (instant) {
      this.currentG = next;
      this.rampStepG = 0;
    } else {
      const diff = next - this.currentG;
      // Ramp over ~350 ms (3-4 ticks at 10 Hz)
      this.rampStepG = diff / 3.5;
    }
  }

  public addWeight(deltaGrams: number): void {
    this.setTargetWeight(this.targetG + deltaGrams);
  }

  public removeWeight(deltaGrams: number): void {
    this.setTargetWeight(Math.max(0, this.targetG - deltaGrams));
  }

  /**
   * Simulates lifting the bowl off the scale for ~1.5s to stir, then putting it back
   * optionally with extra weight added.
   */
  public simulateBowlLiftAndReturn(extraGrams = 0): void {
    const saved = this.targetG;
    this.setTargetWeight(0, true);
    window.setTimeout(() => {
      this.setTargetWeight(saved + extraGrams, false);
    }, 1500);
  }

  /**
   * Simulates scale auto-shutoff disconnect and waking back up at 0g after 1.6s.
   */
  public async simulateAutoShutoff(): Promise<void> {
    await this.disconnect();
    window.setTimeout(async () => {
      this.currentG = 0;
      this.targetG = 0;
      await this.connect();
    }, 1600);
  }

  private tick(): void {
    let isStable = false;
    const diff = this.targetG - this.currentG;

    if (Math.abs(diff) <= 0.4) {
      this.currentG = this.targetG;
      isStable = true;
    } else {
      this.currentG = Math.round((this.currentG + this.rampStepG) * 10) / 10;
      if (
        (this.rampStepG > 0 && this.currentG >= this.targetG) ||
        (this.rampStepG < 0 && this.currentG <= this.targetG)
      ) {
        this.currentG = this.targetG;
        isStable = true;
      }
    }

    // Add realistic ±0.1g micro-jitter on load cell when settled above 0g
    this.jitterCounter++;
    const jitter =
      isStable && this.currentG > 0
        ? this.jitterCounter % 3 === 0
          ? 0.1
          : this.jitterCounter % 3 === 1
            ? -0.1
            : 0
        : 0;

    const reported = Math.max(0, Math.round((this.currentG + jitter) * 10) / 10);
    const dv = encodeMockEsn00Packet(reported, 'g', isStable);

    this.emitSample({
      scaleId: this.info.id,
      timestampMs: Date.now(),
      weightGrams: reported,
      rawUnit: 'g',
      isStable,
      rawHex: dataViewToHex(dv),
    });
  }

  private emitSample(sample: WeightSample): void {
    for (const cb of this.sampleListeners) {
      cb(sample);
    }
  }
}
