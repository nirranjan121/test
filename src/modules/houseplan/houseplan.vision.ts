// src/modules/houseplan/houseplan.vision.ts
import { RoomShape } from './houseplan.state.js';

export interface PipelineResult {
  planId?: string;
  totalFloorAreaSqM: number;
  rooms: RoomShape[];
  roomMaterials: Record<string, { wallColor: string; wallTexture: string; floorMaterial: string; floorColor?: string }>;
}

export async function runMcpPipeline(
  imageBase64: string
): Promise<PipelineResult> {
  const url = 'http://127.0.0.1:5001/analyze';
  const retries = 3;
  let delay = 1000;

  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 30000); // 30s timeout

      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ planImageBase64: imageBase64 }),
        signal: controller.signal
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const text = await response.text();
        throw new Error(`Vision microservice returned status ${response.status}: ${text}`);
      }

      const result = await response.json() as any;
      return result as PipelineResult;
    } catch (err: any) {
      if (attempt === retries) {
        throw new Error(`Vision service call failed after ${retries} attempts: ${err.message || err}`);
      }
      console.warn(`[VisionClient] Attempt ${attempt} failed: ${err.message || err}. Retrying in ${delay}ms...`);
      await new Promise(res => setTimeout(res, delay));
      delay *= 2;
    }
  }
  throw new Error('Unreachable code in runMcpPipeline');
}

export function shoelaceAreaSqM(polygon: { x: number; y: number }[]): number {
  let area = 0;
  for (let i = 0; i < polygon.length; i++) {
    const { x: x1, y: y1 } = polygon[i];
    const { x: x2, y: y2 } = polygon[(i + 1) % polygon.length];
    area += x1 * y2 - x2 * y1;
  }
  return Math.abs(area) / 2;
}

