import type { Esn00NutritionPayload } from './esn00Parser';
import type { FoodItem, ScaleInfo, WeightSample } from './types';

export type SampleListener = (sample: WeightSample) => void;
export type DisconnectListener = (scaleId: string) => void;
export type ConnectionListener = (connected: boolean) => void;

export interface ScaleTareResult {
  confirmed: boolean;
  variant?: string;
  reason?: string;
}

export interface ScaleDriver {
  readonly info: ScaleInfo;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  onSample(listener: SampleListener): () => void;
  onDisconnect(listener: DisconnectListener): () => void;
  onConnectionChange?(listener: ConnectionListener): () => void;
  setNutritionDisplay?(
    input: FoodItem | Esn00NutritionPayload | null,
    weightGrams?: number,
  ): Promise<void>;
  setTare?(shouldTare?: boolean): Promise<ScaleTareResult | void>;
}
