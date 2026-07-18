// src/modules/houseplan/houseplan.state.ts

export interface RoomShape {
  id: string;
  name: string; // e.g. "living_room", "kitchen", "bedroom_1"
  // polygon in plan units (meters), one room = one closed polygon
  polygon: { x: number; y: number }[];
  wallHeightM: number;
}

/** Per-room surface material state. */
export interface RoomMaterials {
  wallColor: string;       // hex color
  wallColorId?: string;    // catalog ID (e.g. "sage_green")
  wallTexture: string;     // catalog ID (e.g. "red_brick", "smooth_plaster")
  floorMaterial: string;   // catalog ID (e.g. "oak_hardwood")
  floorColor?: string;     // resolved hex color for the floor
}

export interface ProjectNode {
  id: string;
  name: string;
  floors: number;
}

export interface RoomNode {
  id: string;
  name: string;
  area: number;
  floor: number;
}

export interface WallNode {
  id: string;
  start: [number, number];
  end: [number, number];
  height: number;
}

export interface DoorNode {
  id: string;
  wall: string;
  width: number;
}

export interface WindowNode {
  id: string;
  wall: string;
}

export interface MaterialsNode {
  wall: string;
  floor: string;
}

export interface HouseGraph {
  project: ProjectNode;
  rooms: RoomNode[];
  walls: WallNode[];
  doors: DoorNode[];
  windows: WindowNode[];
  materials: MaterialsNode;
}

export interface HouseModel {
  planId: string;
  rooms: RoomShape[];
  totalFloorAreaSqM: number;
  /** Per-room material assignments. Key = roomId. */
  roomMaterials: Record<string, RoomMaterials>;
  /** Legacy global materials — kept for backward compat with existing tools. */
  materials: {
    wallColor: string;
    floorMaterial: string;
  };
  location?: {
    query: string;
    lat?: number;
    lng?: number;
    resolvedCity?: string;
  };
  /** Snapshots of roomMaterials for undo support. */
  history?: Record<string, RoomMaterials>[];
  graph?: HouseGraph;
}

/**
 * In-memory store for the single active session's house model.
 * Swap for Supabase/Firebase per-session storage once this needs to be multi-user.
 */
import { Injectable } from '@nitrostack/core';

@Injectable()
export class HouseplanState {
  private readonly models = new Map<string, HouseModel>();
  private activePlanId: string | null = null;

  set(model: HouseModel, planId?: string) {
    const key = planId || model.planId || 'default';
    this.models.set(key, model);
    this.activePlanId = key;
  }

  get(planId?: string): HouseModel {
    const key = planId || this.activePlanId || 'default';
    const model = this.models.get(key);
    if (!model) {
      throw new Error(
        `No house model yet for plan "${key}". Call generate_3d_shell first with a floor plan image.`
      );
    }
    return model;
  }

  has(planId?: string): boolean {
    const key = planId || this.activePlanId || 'default';
    return this.models.has(key);
  }

  /**
   * Undo the last design_modify change.
   * Returns true if there was something to undo.
   */
  undo(planId?: string): boolean {
    const key = planId || this.activePlanId || 'default';
    const model = this.models.get(key);
    if (!model || !model.history || model.history.length === 0) {
      return false;
    }
    model.roomMaterials = model.history.pop()!;
    return true;
  }
}
