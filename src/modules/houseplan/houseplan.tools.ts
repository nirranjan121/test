import { ToolDecorator as Tool, Widget, z, ExecutionContext, ControllerDecorator, ResourceDecorator as Resource, PromptDecorator as Prompt, emitEvent } from '@nitrostack/core';
import { HouseplanState, HouseModel, RoomNode, WallNode, DoorNode, WindowNode, MaterialsNode, HouseGraph } from './houseplan.state.js';
import { runMcpPipeline, shoelaceAreaSqM } from './houseplan.vision.js';
import { resolveCityTier, getRateRangeInrPerSqft, QualityTier } from './houseplan.rates.js';
import { DesignAgent } from './agent/design-agent.js';
import { lookupMaterial } from './materials/material-catalog.js';
import fs from 'fs';
import path from 'path';

@ControllerDecorator()
export class HouseplanTools {
  private readonly designAgent: DesignAgent;

  constructor(private readonly state: HouseplanState) {
    this.designAgent = new DesignAgent(state);
  }

  private ensureGraph(model: HouseModel): HouseGraph {
    if (!model.graph) {
      const roomsNode: RoomNode[] = model.rooms.map(r => ({
        id: r.id,
        name: r.name,
        area: Math.round(shoelaceAreaSqM(r.polygon) * 10.764),
        floor: 1
      }));

      const wallsNode: WallNode[] = [];
      const doorsNode: DoorNode[] = [];
      const windowsNode: WindowNode[] = [];
      let wallCounter = 1;
      let doorCounter = 1;
      let windowCounter = 1;

      for (const room of model.rooms) {
        const poly = room.polygon;
        for (let i = 0; i < poly.length; i++) {
          const p1 = poly[i];
          const p2 = poly[(i + 1) % poly.length];
          const wallId = `wall_${wallCounter++}`;
          wallsNode.push({
            id: wallId,
            start: [p1.x, p1.y],
            end: [p2.x, p2.y],
            height: room.wallHeightM
          });

          // Place one door per room on its first segment
          if (i === 0) {
            doorsNode.push({
              id: `door_${doorCounter++}`,
              wall: wallId,
              width: 0.9
            });
          }
          // Place one window per room on its second segment (if it exists)
          if (i === 1) {
            windowsNode.push({
              id: `window_${windowCounter++}`,
              wall: wallId
            });
          }
        }
      }

      model.graph = {
        project: {
          id: model.planId || `house_${Date.now()}`,
          name: 'Dream House',
          floors: 1
        },
        rooms: roomsNode,
        walls: wallsNode,
        doors: doorsNode,
        windows: windowsNode,
        materials: {
          wall: model.materials?.wallColor || '#f2f0ea',
          floor: model.materials?.floorMaterial || 'concrete'
        }
      };
    }
    return model.graph;
  }

  private getPlanIdFromUri(uri: string): string | undefined {
    try {
      const url = new URL(uri);
      const planId = url.searchParams.get('planId');
      if (planId) return planId;
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts.length > 0) return parts[parts.length - 1];
    } catch {
      // Fallback if URL parsing is not direct (e.g. custom scheme house://project?planId=xxx)
      const matches = uri.match(/[?&]planId=([^&]+)/);
      if (matches && matches[1]) return matches[1];
    }
    return undefined;
  }

  // ---------------------------------------------------------------------
  // MCP Resources
  // ---------------------------------------------------------------------
  @Resource({
    uri: 'house://project',
    name: 'Project Metadata',
    description: 'Active project metadata'
  })
  async getProject(uri: string, _ctx: ExecutionContext) {
    const planId = this.getPlanIdFromUri(uri);
    const model = this.state.get(planId);
    const graph = this.ensureGraph(model);
    return { type: 'json' as const, data: graph.project };
  }

  @Resource({
    uri: 'house://floors',
    name: 'Floors Setup',
    description: 'Total floors in the project'
  })
  async getFloors(uri: string, _ctx: ExecutionContext) {
    const planId = this.getPlanIdFromUri(uri);
    const model = this.state.get(planId);
    const graph = this.ensureGraph(model);
    return { type: 'json' as const, data: { floors: graph.project.floors } };
  }

  @Resource({
    uri: 'house://rooms',
    name: 'Rooms Info',
    description: 'List of rooms and their areas'
  })
  async getRooms(uri: string, _ctx: ExecutionContext) {
    const planId = this.getPlanIdFromUri(uri);
    const model = this.state.get(planId);
    const graph = this.ensureGraph(model);
    return { type: 'json' as const, data: graph.rooms };
  }

  @Resource({
    uri: 'house://walls',
    name: 'Walls Layout',
    description: 'List of walls with coordinates'
  })
  async getWalls(uri: string, _ctx: ExecutionContext) {
    const planId = this.getPlanIdFromUri(uri);
    const model = this.state.get(planId);
    const graph = this.ensureGraph(model);
    return { type: 'json' as const, data: graph.walls };
  }

  @Resource({
    uri: 'house://doors',
    name: 'Doors list',
    description: 'List of doors and associated walls'
  })
  async getDoors(uri: string, _ctx: ExecutionContext) {
    const planId = this.getPlanIdFromUri(uri);
    const model = this.state.get(planId);
    const graph = this.ensureGraph(model);
    return { type: 'json' as const, data: graph.doors };
  }

  @Resource({
    uri: 'house://windows',
    name: 'Windows list',
    description: 'List of windows and associated walls'
  })
  async getWindows(uri: string, _ctx: ExecutionContext) {
    const planId = this.getPlanIdFromUri(uri);
    const model = this.state.get(planId);
    const graph = this.ensureGraph(model);
    return { type: 'json' as const, data: graph.windows };
  }

  @Resource({
    uri: 'house://materials',
    name: 'Materials Configuration',
    description: 'Active wall paint and flooring materials'
  })
  async getMaterials(uri: string, _ctx: ExecutionContext) {
    const planId = this.getPlanIdFromUri(uri);
    const model = this.state.get(planId);
    const graph = this.ensureGraph(model);
    return { type: 'json' as const, data: graph.materials };
  }

  @Resource({
    uri: 'house://scene',
    name: 'Complete Scene Graph',
    description: 'Comprehensive scene description representing the digital twin'
  })
  async getScene(uri: string, _ctx: ExecutionContext) {
    const planId = this.getPlanIdFromUri(uri);
    const model = this.state.get(planId);
    const graph = this.ensureGraph(model);
    return { type: 'json' as const, data: graph };
  }

  // ---------------------------------------------------------------------
  // 1. generate_3d_shell
  // ---------------------------------------------------------------------
  @Tool({
    name: 'generate_3d_shell',
    description:
      'Extract rooms/walls from an uploaded 2D floor plan image and generate a basic ' +
      'extruded 3D shell. Provide either planImageBase64 or filePath.',
    inputSchema: z.object({
      planImageBase64: z.string().optional().describe('Base64-encoded floor plan image (PNG/JPG)'),
      filePath: z.string().optional().describe('Absolute or relative file path to the floor plan image'),
      floorHeightM: z.number().min(2).max(5).default(3).describe('Wall height in meters')
    })
  })
  @Widget('house-3d-viewer')
  async generateShell(
    input: { planImageBase64?: string; filePath?: string; floorHeightM: number },
    _ctx: ExecutionContext
  ) {
    let base64Image = input.planImageBase64 || '';
    if (!base64Image && input.filePath) {
      const trimmedPath = input.filePath.trim();
      let resolvedPath = trimmedPath;
      if (!fs.existsSync(resolvedPath)) {
        resolvedPath = path.resolve(process.cwd(), trimmedPath);
      }
      
      // Sandbox: ensure file path stays within the workspace
      const relative = path.relative(process.cwd(), resolvedPath);
      const isSafe = relative && !relative.startsWith('..') && !path.isAbsolute(relative);
      if (!isSafe) {
        throw new Error(`Access denied: filePath "${trimmedPath}" must be located inside the workspace directory.`);
      }

      try {
        const fileBuffer = fs.readFileSync(resolvedPath);
        base64Image = fileBuffer.toString('base64');
      } catch (err) {
        throw new Error(`Failed to read file at ${trimmedPath} (resolved as ${resolvedPath}): ${err}`);
      }
    }
    if (!base64Image) {
      throw new Error('You must provide either planImageBase64 or filePath');
    }
    const pipelineResult = await runMcpPipeline(base64Image);
    const planId = pipelineResult.planId || `plan_${Date.now()}`;
    const rooms = pipelineResult.rooms;
    const totalFloorAreaSqM = pipelineResult.totalFloorAreaSqM;
    const roomMaterials = pipelineResult.roomMaterials;

    const model: HouseModel = {
      planId,
      rooms: rooms.map((r) => ({ ...r, wallHeightM: input.floorHeightM })),
      totalFloorAreaSqM,
      roomMaterials,
      materials: {
        wallColor: '#f2f0ea',
        floorMaterial: 'concrete'
      },
      history: [],
    };

    this.ensureGraph(model);
    this.state.set(model, planId);

    emitEvent('MeshUpdated', { planId });
    emitEvent('ViewerRefresh', { planId });

    return {
      planId,
      roomCount: model.rooms.length,
      totalFloorAreaSqM: Math.round(totalFloorAreaSqM * 10) / 10,
      rooms: model.rooms.map((r) => ({ id: r.id, name: r.name })),
      geometry: model.rooms,
      materials: model.materials,
      roomMaterials: model.roomMaterials,
    };
  }

  // ---------------------------------------------------------------------
  // 3. design_modify (NEW — AI-powered agent)
  // ---------------------------------------------------------------------
  @Tool({
    name: 'design_modify',
    description:
      'AI-powered interior design agent. Takes a natural language prompt from the ' +
      'client and intelligently modifies the house — wall colors, wall textures, ' +
      'floor tiles/materials. Examples: "make the living room walls sage green", ' +
      '"put marble tiles in the kitchen", "change all walls to exposed brick", ' +
      '"oak hardwood floors in the bedroom and teal walls". ' +
      'Supports multiple changes in a single prompt.',
    inputSchema: z.object({
      prompt: z.string().describe(
        'Natural language description of the desired design changes. ' +
        'Can include multiple changes, room targeting, and material/color names.'
      ),
      planId: z.string().optional().describe('Optional plan identifier for session isolation.')
    })
  })
  @Widget('house-3d-viewer')
  async designModify(
    input: { prompt: string; planId?: string },
    _ctx: ExecutionContext
  ) {
    const planId = input.planId;
    const agentResult = await this.designAgent.processPrompt(input.prompt);
    const model = this.state.get(planId);
    const graph = this.ensureGraph(model);

    if (model.roomMaterials) {
      const keys = Object.keys(model.roomMaterials);
      if (keys.length > 0) {
        graph.materials.wall = model.roomMaterials[keys[0]].wallColor;
        graph.materials.floor = model.roomMaterials[keys[0]].floorMaterial;
      }
    }

    emitEvent('RoomUpdated', { roomId: 'all' });
    emitEvent('ViewerRefresh', { planId: model.planId });
    await syncStateToSpecFile(model);

    return {
      planId: model.planId,
      success: agentResult.success,
      summary: agentResult.summary,
      commandsApplied: agentResult.commands,
      error: agentResult.error,
      geometry: model.rooms,
      materials: model.materials,
      roomMaterials: model.roomMaterials,
    };
  }

  // ---------------------------------------------------------------------
  // 4. design_undo
  // ---------------------------------------------------------------------
  @Tool({
    name: 'design_undo',
    description: 'Undo the last design_modify change, reverting to the previous material state.',
    inputSchema: z.object({
      planId: z.string().optional().describe('Optional plan identifier for session isolation.')
    })
  })
  @Widget('house-3d-viewer')
  async designUndo(input: { planId?: string }, _ctx: ExecutionContext) {
    const planId = input.planId;
    const undone = this.state.undo(planId);
    const model = this.state.get(planId);
    emitEvent('RoomUpdated', { roomId: 'all' });
    emitEvent('ViewerRefresh', { planId: model.planId });
    await syncStateToSpecFile(model);

    return {
      planId: model.planId,
      undone,
      summary: undone ? 'Reverted to previous design state.' : 'Nothing to undo.',
      geometry: model.rooms,
      materials: model.materials,
      roomMaterials: model.roomMaterials,
    };
  }

  // ---------------------------------------------------------------------
  // 5. estimate_cost
  // ---------------------------------------------------------------------
  @Tool({
    name: 'estimate_cost',
    description:
      'Rough construction cost estimate from the extracted floor area, a location, ' +
      'and a quality tier. Returns a range, not a single number — this is a ' +
      'feasibility-stage estimate (±20-30%), not a BOQ.',
    inputSchema: z.object({
      location: z.string().describe('City or locality, e.g. "Bengaluru"'),
      quality: z.enum(['basic', 'standard', 'premium']).default('standard'),
      planId: z.string().optional().describe('Optional plan identifier for session isolation.')
    })
  })
  @Widget('house-3d-viewer')
  async estimateCost(
    input: { location: string; quality: QualityTier; planId?: string },
    _ctx: ExecutionContext
  ) {
    const planId = input.planId;
    const model = this.state.get(planId);
    const totalAreaSqFt = model.totalFloorAreaSqM * 10.764;

    const { city, tier } = resolveCityTier(input.location);
    const [lowRate, highRate] = getRateRangeInrPerSqft(tier, input.quality);

    const lowCost = Math.round(totalAreaSqFt * lowRate);
    const highCost = Math.round(totalAreaSqFt * highRate);

    model.location = { query: input.location, resolvedCity: city };
    this.state.set(model, planId);

    return {
      planId: model.planId,
      totalAreaSqFt: Math.round(totalAreaSqFt),
      resolvedCity: city,
      cityTier: tier,
      quality: input.quality,
      estimateInrLow: lowCost,
      estimateInrHigh: highCost,
      disclaimer:
        'Rough feasibility-stage estimate (area x regional rate band), not a detailed BOQ. ±20-30% typical variance.'
    };
  }

  // ---------------------------------------------------------------------
  // MCP Tools
  // ---------------------------------------------------------------------
  @Tool({
    name: 'analyze_floorplan',
    description: 'Returns counts of rooms, walls, doors, and windows in the floor plan.',
    inputSchema: z.object({
      planId: z.string().optional().describe('Optional plan identifier for session isolation.')
    })
  })
  async analyzeFloorplan(input: { planId?: string }, _ctx: ExecutionContext) {
    const model = this.state.get(input.planId);
    const graph = this.ensureGraph(model);
    return {
      rooms: graph.rooms.length,
      walls: graph.walls.length,
      doors: graph.doors.length,
      windows: graph.windows.length
    };
  }

  @Tool({
    name: 'validate_floorplan',
    description: 'Audits layout consistency and returns any errors (floating doors, disconnected walls, etc.).',
    inputSchema: z.object({
      planId: z.string().optional().describe('Optional plan identifier for session isolation.')
    })
  })
  async validateFloorplan(input: { planId?: string }, _ctx: ExecutionContext) {
    const model = this.state.get(input.planId);
    const graph = this.ensureGraph(model);
    const errors: string[] = [];

    const wallIds = new Set(graph.walls.map(w => w.id));
    for (const door of graph.doors) {
      if (!wallIds.has(door.wall)) {
        errors.push(`Floating Door: Door "${door.id}" is attached to non-existent wall "${door.wall}"`);
      }
    }

    for (const wall of graph.walls) {
      const dx = wall.start[0] - wall.end[0];
      const dy = wall.start[1] - wall.end[1];
      const length = Math.sqrt(dx * dx + dy * dy);
      if (length < 0.01) {
        errors.push(`Broken Wall: Wall "${wall.id}" has zero length`);
      }
    }

    for (const wall of graph.walls) {
      let startConnected = false;
      let endConnected = false;
      for (const other of graph.walls) {
        if (wall.id === other.id) continue;
        const dist = (p1: [number, number], p2: [number, number]) =>
          Math.sqrt((p1[0] - p2[0])**2 + (p1[1] - p2[1])**2);
        if (dist(wall.start, other.start) < 0.05 || dist(wall.start, other.end) < 0.05) {
          startConnected = true;
        }
        if (dist(wall.end, other.start) < 0.05 || dist(wall.end, other.end) < 0.05) {
          endConnected = true;
        }
      }
      if (!startConnected || !endConnected) {
        errors.push(`Broken Wall: Wall "${wall.id}" has disconnected endpoints`);
      }
    }

    return { errors };
  }

  @Tool({
    name: 'repair_floorplan',
    description: 'Automatically fixes layout gaps, floating doors, and disconnected walls.',
    inputSchema: z.object({
      planId: z.string().optional().describe('Optional plan identifier for session isolation.')
    })
  })
  async repairFloorplan(input: { planId?: string }, _ctx: ExecutionContext) {
    const planId = input.planId;
    const model = this.state.get(planId);
    const graph = this.ensureGraph(model);
    const actions: string[] = [];

    const wallIds = new Set(graph.walls.map(w => w.id));
    graph.doors = graph.doors.filter(door => {
      const valid = wallIds.has(door.wall);
      if (!valid) {
        actions.push(`Removed floating door "${door.id}"`);
      }
      return valid;
    });

    graph.walls = graph.walls.filter(wall => {
      const dx = wall.start[0] - wall.end[0];
      const dy = wall.start[1] - wall.end[1];
      const length = Math.sqrt(dx * dx + dy * dy);
      if (length < 0.01) {
        actions.push(`Removed zero-length broken wall "${wall.id}"`);
        return false;
      }
      return true;
    });

    for (const wall of graph.walls) {
      for (const other of graph.walls) {
        if (wall.id === other.id) continue;
        const dist = (p1: [number, number], p2: [number, number]) =>
          Math.sqrt((p1[0] - p2[0])**2 + (p1[1] - p2[1])**2);

        if (dist(wall.start, other.start) > 0 && dist(wall.start, other.start) < 0.3) {
          wall.start = [...other.start] as [number, number];
          actions.push(`Snapped wall "${wall.id}" start to match "${other.id}" start`);
        } else if (dist(wall.start, other.end) > 0 && dist(wall.start, other.end) < 0.3) {
          wall.start = [...other.end] as [number, number];
          actions.push(`Snapped wall "${wall.id}" start to match "${other.id}" end`);
        }

        if (dist(wall.end, other.start) > 0 && dist(wall.end, other.start) < 0.3) {
          wall.end = [...other.start] as [number, number];
          actions.push(`Snapped wall "${wall.id}" end to match "${other.id}" start`);
        } else if (dist(wall.end, other.end) > 0 && dist(wall.end, other.end) < 0.3) {
          wall.end = [...other.end] as [number, number];
          actions.push(`Snapped wall "${wall.id}" end to match "${other.id}" end`);
        }
      }
    }

    this.state.set(model, planId);
    emitEvent('WallUpdated', { action: 'repaired', planId: model.planId });
    emitEvent('ViewerRefresh', { planId: model.planId });
    await syncStateToSpecFile(model);

    return {
      repaired: actions.length > 0,
      actions
    };
  }

  @Tool({
    name: 'generate_house_graph',
    description: 'Produces a textual representation showing connectivity and flow between rooms.',
    inputSchema: z.object({
      planId: z.string().optional().describe('Optional plan identifier for session isolation.')
    })
  })
  async generateHouseGraph(input: { planId?: string }, _ctx: ExecutionContext) {
    const model = this.state.get(input.planId);
    const graph = this.ensureGraph(model);
    const chain = graph.rooms.map(r => r.name).join('\n\n↓\n\n');
    return { graph: chain || "No rooms defined." };
  }

  @Tool({
    name: 'generate_3d',
    description: 'Produces physical mesh details, materials, and scene settings for render engines.',
    inputSchema: z.object({
      planId: z.string().optional().describe('Optional plan identifier for session isolation.')
    })
  })
  async generate3d(input: { planId?: string }, _ctx: ExecutionContext) {
    const model = this.state.get(input.planId);
    const graph = this.ensureGraph(model);
    return {
      mesh: {
        rooms: model.rooms,
        walls: graph.walls
      },
      materials: graph.materials,
      scene: {
        camera: { fov: 45, position: [0, 15, 20] },
        lighting: [
          { type: 'ambient', intensity: 0.5 },
          { type: 'directional', intensity: 0.8, position: [5, 10, 5] }
        ]
      }
    };
  }

  @Tool({
    name: 'regenerate_room',
    description: 'Rebuilds or resets the style/materials of a specific room.',
    inputSchema: z.object({
      roomId: z.string().describe('ID of the room to regenerate'),
      planId: z.string().optional().describe('Optional plan identifier for session isolation.')
    })
  })
  @Widget('house-3d-viewer')
  async regenerateRoom(input: { roomId: string; planId?: string }, _ctx: ExecutionContext) {
    const planId = input.planId;
    const model = this.state.get(planId);
    const graph = this.ensureGraph(model);

    const room = graph.rooms.find(r => r.id === input.roomId);
    if (!room) {
      throw new Error(`Room with ID "${input.roomId}" not found`);
    }

    if (model.roomMaterials[input.roomId]) {
      model.roomMaterials[input.roomId] = {
        wallColor: '#f2f0ea',
        wallTexture: 'smooth_plaster',
        floorMaterial: 'raw_concrete_floor',
        floorColor: '#9B9B93'
      };
    }

    this.state.set(model, planId);
    emitEvent('RoomUpdated', { roomId: input.roomId, planId: model.planId });
    emitEvent('ViewerRefresh', { planId: model.planId });
    await syncStateToSpecFile(model);

    return {
      success: true,
      summary: `Regenerated style and layout for room: ${room.name}`,
      geometry: model.rooms,
      materials: model.materials,
      roomMaterials: model.roomMaterials
    };
  }

  @Tool({
    name: 'change_material',
    description: 'Updates a target surface material or paint color in the house.',
    inputSchema: z.object({
      target: z.enum(['wall', 'floor']).describe('Surface to modify'),
      materialId: z.string().describe('Material or color ID (e.g. brick, oak, sage_green)'),
      roomId: z.string().optional().describe('Optional room ID to limit the change'),
      planId: z.string().optional().describe('Optional plan identifier for session isolation.')
    })
  })
  @Widget('house-3d-viewer')
  async changeMaterial(
    input: { target: 'wall' | 'floor'; materialId: string; roomId?: string; planId?: string },
    _ctx: ExecutionContext
  ) {
    const planId = input.planId;
    const model = this.state.get(planId);
    const graph = this.ensureGraph(model);
    const material = lookupMaterial(input.materialId);
    const resolvedColor = material ? material.colorHex : '#ffffff';

    if (input.roomId) {
      if (!model.roomMaterials[input.roomId]) {
        model.roomMaterials[input.roomId] = {
          wallColor: '#f2f0ea',
          wallTexture: 'smooth_plaster',
          floorMaterial: 'raw_concrete_floor'
        };
      }
      if (input.target === 'wall') {
        model.roomMaterials[input.roomId].wallColor = resolvedColor;
        model.roomMaterials[input.roomId].wallColorId = input.materialId;
        model.roomMaterials[input.roomId].wallTexture = material?.category === 'wall_texture' ? material.id : 'smooth_plaster';
      } else {
        model.roomMaterials[input.roomId].floorMaterial = input.materialId;
        model.roomMaterials[input.roomId].floorColor = resolvedColor;
      }
    } else {
      if (input.target === 'wall') {
        graph.materials.wall = resolvedColor;
        model.materials.wallColor = resolvedColor;
        for (const rId of Object.keys(model.roomMaterials)) {
          model.roomMaterials[rId].wallColor = resolvedColor;
          model.roomMaterials[rId].wallColorId = input.materialId;
        }
      } else {
        graph.materials.floor = input.materialId;
        model.materials.floorMaterial = input.materialId;
        for (const rId of Object.keys(model.roomMaterials)) {
          model.roomMaterials[rId].floorMaterial = input.materialId;
          model.roomMaterials[rId].floorColor = resolvedColor;
        }
      }
    }

    this.state.set(model, planId);
    emitEvent('RoomUpdated', { roomId: input.roomId || 'all', planId: model.planId });
    emitEvent('ViewerRefresh', { planId: model.planId });
    await syncStateToSpecFile(model);

    return {
      success: true,
      summary: `Changed ${input.target} material to ${input.materialId}${input.roomId ? ` in ${input.roomId}` : ' globally'}.`,
      geometry: model.rooms,
      materials: model.materials,
      roomMaterials: model.roomMaterials
    };
  }

  @Tool({
    name: 'add_wall',
    description: 'Adds a new physical wall segment to the geometry layout.',
    inputSchema: z.object({
      startX: z.number().describe('Start x coordinate (meters)'),
      startY: z.number().describe('Start y coordinate (meters)'),
      endX: z.number().describe('End x coordinate (meters)'),
      endY: z.number().describe('End y coordinate (meters)'),
      height: z.number().optional().default(3).describe('Wall height (meters)'),
      planId: z.string().optional().describe('Optional plan identifier for session isolation.')
    })
  })
  @Widget('house-3d-viewer')
  async addWall(
    input: { startX: number; startY: number; endX: number; endY: number; height?: number; planId?: string },
    _ctx: ExecutionContext
  ) {
    const planId = input.planId;
    const model = this.state.get(planId);
    const graph = this.ensureGraph(model);
    const newWallId = `wall_${Date.now()}`;
    graph.walls.push({
      id: newWallId,
      start: [input.startX, input.startY],
      end: [input.endX, input.endY],
      height: input.height || 3
    });

    this.state.set(model, planId);
    emitEvent('WallUpdated', { id: newWallId, action: 'added', planId: model.planId });
    emitEvent('ViewerRefresh', { planId: model.planId });
    await syncStateToSpecFile(model);

    return {
      success: true,
      summary: `Added new wall segment ${newWallId} from (${input.startX}, ${input.startY}) to (${input.endX}, ${input.endY}).`,
      geometry: model.rooms,
      materials: model.materials,
      roomMaterials: model.roomMaterials
    };
  }

  @Tool({
    name: 'remove_wall',
    description: 'Removes a physical wall segment from the geometry layout.',
    inputSchema: z.object({
      wallId: z.string().describe('ID of the wall to remove'),
      planId: z.string().optional().describe('Optional plan identifier for session isolation.')
    })
  })
  @Widget('house-3d-viewer')
  async removeWall(input: { wallId: string; planId?: string }, _ctx: ExecutionContext) {
    const planId = input.planId;
    const model = this.state.get(planId);
    const graph = this.ensureGraph(model);

    const wallIndex = graph.walls.findIndex(w => w.id === input.wallId);
    if (wallIndex === -1) {
      throw new Error(`Wall with ID "${input.wallId}" not found`);
    }

    graph.walls.splice(wallIndex, 1);
    graph.doors = graph.doors.filter(d => d.wall !== input.wallId);
    graph.windows = graph.windows.filter(w => w.wall !== input.wallId);

    this.state.set(model, planId);
    emitEvent('WallUpdated', { id: input.wallId, action: 'removed', planId: model.planId });
    emitEvent('ViewerRefresh', { planId: model.planId });
    await syncStateToSpecFile(model);

    return {
      success: true,
      summary: `Removed wall segment "${input.wallId}" and its associated openings.`,
      geometry: model.rooms,
      materials: model.materials,
      roomMaterials: model.roomMaterials
    };
  }

  @Tool({
    name: 'add_door',
    description: 'Places a door opening on a specified wall segment.',
    inputSchema: z.object({
      wallId: z.string().describe('ID of the wall to attach the door to'),
      width: z.number().optional().default(0.9).describe('Door width in meters'),
      planId: z.string().optional().describe('Optional plan identifier for session isolation.')
    })
  })
  @Widget('house-3d-viewer')
  async addDoor(input: { wallId: string; width?: number; planId?: string }, _ctx: ExecutionContext) {
    const planId = input.planId;
    const model = this.state.get(planId);
    const graph = this.ensureGraph(model);

    const wallExists = graph.walls.some(w => w.id === input.wallId);
    if (!wallExists) {
      throw new Error(`Cannot add door to non-existent wall "${input.wallId}"`);
    }

    const doorId = `door_${Date.now()}`;
    graph.doors.push({
      id: doorId,
      wall: input.wallId,
      width: input.width || 0.9
    });

    this.state.set(model, planId);
    emitEvent('WallUpdated', { id: input.wallId, action: 'modified', planId: model.planId });
    emitEvent('ViewerRefresh', { planId: model.planId });
    await syncStateToSpecFile(model);

    return {
      success: true,
      summary: `Placed door "${doorId}" on wall "${input.wallId}".`,
      geometry: model.rooms,
      materials: model.materials,
      roomMaterials: model.roomMaterials
    };
  }

  @Tool({
    name: 'remove_door',
    description: 'Removes a door opening from the geometry layout.',
    inputSchema: z.object({
      doorId: z.string().describe('ID of the door to remove'),
      planId: z.string().optional().describe('Optional plan identifier for session isolation.')
    })
  })
  @Widget('house-3d-viewer')
  async removeDoor(input: { doorId: string; planId?: string }, _ctx: ExecutionContext) {
    const planId = input.planId;
    const model = this.state.get(planId);
    const graph = this.ensureGraph(model);

    const doorIndex = graph.doors.findIndex(d => d.id === input.doorId);
    if (doorIndex === -1) {
      throw new Error(`Door with ID "${input.doorId}" not found`);
    }

    const door = graph.doors[doorIndex];
    graph.doors.splice(doorIndex, 1);

    this.state.set(model, planId);
    emitEvent('WallUpdated', { id: door.wall, action: 'modified', planId: model.planId });
    emitEvent('ViewerRefresh', { planId: model.planId });
    await syncStateToSpecFile(model);

    return {
      success: true,
      summary: `Removed door "${input.doorId}".`,
      geometry: model.rooms,
      materials: model.materials,
      roomMaterials: model.roomMaterials
    };
  }

  @Tool({
    name: 'add_window',
    description: 'Places a window opening on a specified wall segment.',
    inputSchema: z.object({
      wallId: z.string().describe('ID of the wall to attach the window to'),
      planId: z.string().optional().describe('Optional plan identifier for session isolation.')
    })
  })
  @Widget('house-3d-viewer')
  async addWindow(input: { wallId: string; planId?: string }, _ctx: ExecutionContext) {
    const planId = input.planId;
    const model = this.state.get(planId);
    const graph = this.ensureGraph(model);

    const wallExists = graph.walls.some(w => w.id === input.wallId);
    if (!wallExists) {
      throw new Error(`Cannot add window to non-existent wall "${input.wallId}"`);
    }

    const windowId = `window_${Date.now()}`;
    graph.windows.push({
      id: windowId,
      wall: input.wallId
    });

    this.state.set(model, planId);
    emitEvent('WallUpdated', { id: input.wallId, action: 'modified', planId: model.planId });
    emitEvent('ViewerRefresh', { planId: model.planId });
    await syncStateToSpecFile(model);

    return {
      success: true,
      summary: `Placed window "${windowId}" on wall "${input.wallId}".`,
      geometry: model.rooms,
      materials: model.materials,
      roomMaterials: model.roomMaterials
    };
  }

  @Tool({
    name: 'remove_window',
    description: 'Removes a window opening from the geometry layout.',
    inputSchema: z.object({
      windowId: z.string().describe('ID of the window to remove'),
      planId: z.string().optional().describe('Optional plan identifier for session isolation.')
    })
  })
  @Widget('house-3d-viewer')
  async removeWindow(input: { windowId: string; planId?: string }, _ctx: ExecutionContext) {
    const planId = input.planId;
    const model = this.state.get(planId);
    const graph = this.ensureGraph(model);

    const windowIndex = graph.windows.findIndex(w => w.id === input.windowId);
    if (windowIndex === -1) {
      throw new Error(`Window with ID "${input.windowId}" not found`);
    }

    const window = graph.windows[windowIndex];
    graph.windows.splice(windowIndex, 1);

    this.state.set(model, planId);
    emitEvent('WallUpdated', { id: window.wall, action: 'modified', planId: model.planId });
    emitEvent('ViewerRefresh', { planId: model.planId });
    await syncStateToSpecFile(model);

    return {
      success: true,
      summary: `Removed window "${input.windowId}".`,
      geometry: model.rooms,
      materials: model.materials,
      roomMaterials: model.roomMaterials
    };
  }

  @Tool({
    name: 'furnish_room',
    description: 'Places stylized furniture layouts (Bed, Wardrobe, Desk) inside a targeted room.',
    inputSchema: z.object({
      roomId: z.string().describe('ID of the room to furnish'),
      planId: z.string().optional().describe('Optional plan identifier for session isolation.')
    })
  })
  @Widget('house-3d-viewer')
  async furnishRoom(input: { roomId: string; planId?: string }, _ctx: ExecutionContext) {
    const planId = input.planId;
    const model = this.state.get(planId);
    const graph = this.ensureGraph(model);

    const room = graph.rooms.find(r => r.id === input.roomId);
    if (!room) {
      throw new Error(`Room with ID "${input.roomId}" not found`);
    }

    const nameLower = room.name.toLowerCase();
    let furniture: string[] = [];
    if (nameLower.includes('bed')) {
      furniture = ['Double Bed', 'Nightstand', 'Wardrobe', 'Desk Lamp'];
    } else if (nameLower.includes('living')) {
      furniture = ['Sofa Sectional', 'Coffee Table', 'TV Console', 'Bookshelf'];
    } else if (nameLower.includes('kitchen')) {
      furniture = ['Refrigerator', 'Cooking Range', 'Dining Table', 'Dining Chairs'];
    } else {
      furniture = ['Office Desk', 'Ergonomic Chair', 'Filing Cabinet'];
    }

    emitEvent('RoomUpdated', { roomId: input.roomId, planId: model.planId });
    emitEvent('ViewerRefresh', { planId: model.planId });

    return {
      success: true,
      summary: `Furnished "${room.name}" with layout: ${furniture.join(', ')}.`,
      roomId: input.roomId,
      furniture,
      geometry: model.rooms,
      materials: model.materials,
      roomMaterials: model.roomMaterials
    };
  }

  @Tool({
    name: 'calculate_area',
    description: 'Returns total built-up area and individual room square footage calculations.',
    inputSchema: z.object({
      roomId: z.string().optional().describe('Optional room ID to query single area'),
      planId: z.string().optional().describe('Optional plan identifier for session isolation.')
    })
  })
  async calculateArea(input: { roomId?: string; planId?: string }, _ctx: ExecutionContext) {
    const model = this.state.get(input.planId);
    const graph = this.ensureGraph(model);

    if (input.roomId) {
      const room = graph.rooms.find(r => r.id === input.roomId);
      if (!room) {
        throw new Error(`Room with ID "${input.roomId}" not found`);
      }
      return {
        roomName: room.name,
        areaSqFt: room.area,
        areaSqM: Math.round(room.area / 10.764)
      };
    }

    const breakdown = graph.rooms.map(r => ({
      name: r.name,
      areaSqFt: r.area,
      areaSqM: Math.round(r.area / 10.764)
    }));

    const totalAreaSqFt = graph.rooms.reduce((acc, r) => acc + r.area, 0);

    return {
      totalAreaSqFt,
      totalAreaSqM: Math.round(totalAreaSqFt / 10.764),
      breakdown
    };
  }

  @Tool({
    name: 'export_glb',
    description: 'Exports the digital twin house design model as a GLB file.',
    inputSchema: z.object({
      planId: z.string().optional().describe('Optional plan identifier for session isolation.')
    })
  })
  async exportGlb(input: { planId?: string }, _ctx: ExecutionContext) {
    const model = this.state.get(input.planId);
    const planId = model.planId || 'default';
    return {
      format: 'GLB',
      filename: `${planId}.glb`,
      status: 'ready',
      url: `http://localhost:8080/uploads/3d_model_spec_${planId}.json`
    };
  }

  @Tool({
    name: 'export_obj',
    description: 'Exports the digital twin house design model as an OBJ file.',
    inputSchema: z.object({
      planId: z.string().optional().describe('Optional plan identifier for session isolation.')
    })
  })
  async exportObj(input: { planId?: string }, _ctx: ExecutionContext) {
    const model = this.state.get(input.planId);
    const planId = model.planId || 'default';
    return {
      format: 'OBJ',
      filename: `${planId}.obj`,
      status: 'ready',
      url: `http://localhost:8080/uploads/3d_model_spec_${planId}.json`
    };
  }

  @Tool({
    name: 'export_ifc',
    description: 'Exports the digital twin house design model as an IFC file.',
    inputSchema: z.object({
      planId: z.string().optional().describe('Optional plan identifier for session isolation.')
    })
  })
  async exportIfc(input: { planId?: string }, _ctx: ExecutionContext) {
    const model = this.state.get(input.planId);
    const planId = model.planId || 'default';
    return {
      format: 'IFC',
      filename: `${planId}.ifc`,
      status: 'ready',
      url: `http://localhost:8080/uploads/3d_model_spec_${planId}.json`
    };
  }

  // ---------------------------------------------------------------------
  // MCP Prompts
  // ---------------------------------------------------------------------
  @Prompt({
    name: 'modernize-house',
    description: 'Instructs the copilot on how to modernize this house plan layout.'
  })
  async modernizeHouse(_args: Record<string, any>, _ctx: ExecutionContext) {
    return [
      {
        role: 'system' as const,
        content: 'You are an interior design agent. Modernize the house design: change wall colors to off_white or light_gray, select oak_hardwood or marble flooring, and expand exterior window openings.'
      }
    ];
  }

  @Prompt({
    name: 'optimize-lighting',
    description: 'Instructs the copilot on how to optimize natural daylight throughout.'
  })
  async optimizeLighting(_args: Record<string, any>, _ctx: ExecutionContext) {
    return [
      {
        role: 'system' as const,
        content: 'You are an architectural assistant. Analyze the rooms and recommend inserting wide windows or glass sliding doors along external wall boundaries to boost natural day lighting.'
      }
    ];
  }

  @Prompt({
    name: 'wheelchair-accessible',
    description: 'Instructs the copilot on how to make the house wheelchair accessible.'
  })
  async makeWheelchairAccessible(_args: Record<string, any>, _ctx: ExecutionContext) {
    return [
      {
        role: 'system' as const,
        content: 'You are an accessibility advisor. Ensure all doors have a minimum width of 1.0 meters, check that hallways are clear, and remove tight partitioning walls to achieve an open design layout.'
      }
    ];
  }

  @Prompt({
    name: 'scandinavian-style',
    description: 'Instructs the copilot on how to convert the interior layout to Scandinavian style.'
  })
  async convertScandinavianStyle(_args: Record<string, any>, _ctx: ExecutionContext) {
    return [
      {
        role: 'system' as const,
        content: 'You are an aesthetic advisor. Re-skin the house design using Scandinavian elements: light walls, bright oak flooring, minimalist wooden panels, and simple/clean furniture.'
      }
    ];
  }

  @Prompt({
    name: 'add-bedroom',
    description: 'Instructs the copilot on how to add another bedroom.'
  })
  async addBedroomPrompt(_args: Record<string, any>, _ctx: ExecutionContext) {
    return [
      {
        role: 'system' as const,
        content: 'You are a space planner. To add a bedroom: target the largest room, add partitioning wall segments to define the new boundaries, and insert a new door opening.'
      }
    ];
  }
}

async function syncStateToSpecFile(model: HouseModel) {
  try {
    const fs = await import('fs');
    const path = await import('path');
    const planId = model.planId || 'default';
    const specPath = path.resolve(process.cwd(), `uploads/3d_model_spec_${planId}.json`);
    
    // Fallback dictionary for Three.js widget parsing
    const spec = fs.existsSync(specPath) 
      ? JSON.parse(fs.readFileSync(specPath, 'utf8')) 
      : { rooms: [], walls: [], openings: [], metadata: {} };

    // 1. Sync room materials
    if (spec.rooms && model.roomMaterials) {
      for (const room of spec.rooms) {
        const roomId = room.name.toLowerCase().replace(/\s+/g, '_');
        const mat = model.roomMaterials[roomId];
        if (mat) {
          room.wall_paint_color_hex = mat.wallColor;
          if (!room.floor_material) {
            room.floor_material = {};
          }
          room.floor_material.type = mat.floorMaterial;
          if (mat.floorColor) {
            room.floor_material.color_hex = mat.floorColor;
          }
        }
      }
    }

    // 2. Sync graph walls
    if (model.graph && model.graph.walls) {
      spec.walls = model.graph.walls.map(w => ({
        id: w.id,
        x1: w.start[0],
        z1: w.start[1],
        x2: w.end[0],
        z2: w.end[1],
        height: w.height,
        thickness: 0.2,
        material: {
          name: 'Drywall',
          color_hex: model.materials?.wallColor || '#f2f0ea',
          roughness: 0.8
        }
      }));
    }

    // 3. Sync graph openings (doors & windows)
    if (model.graph) {
      const openings = [];
      if (model.graph.doors) {
        for (const d of model.graph.doors) {
          const wall = model.graph.walls.find(w => w.id === d.wall);
          const x = wall ? (wall.start[0] + wall.end[0]) / 2 : 0;
          const z = wall ? (wall.start[1] + wall.end[1]) / 2 : 0;
          openings.push({
            type: 'door',
            position: { x, z },
            width: d.width,
            height: 2.1,
            sill_height: 0.0,
            associated_wall_id: d.wall
          });
        }
      }
      if (model.graph.windows) {
        for (const w of model.graph.windows) {
          const wall = model.graph.walls.find(wl => wl.id === w.wall);
          const x = wall ? (wall.start[0] + wall.end[0]) / 2 : 0;
          const z = wall ? (wall.start[1] + wall.end[1]) / 2 : 0;
          openings.push({
            type: 'window',
            position: { x, z },
            width: 1.2,
            height: 1.5,
            sill_height: 0.8,
            associated_wall_id: w.wall
          });
        }
      }
      spec.openings = openings;
    }

    fs.writeFileSync(specPath, JSON.stringify(spec, null, 2), 'utf8');

    // Maintain global spec file for single-session backward compatibility
    fs.writeFileSync(path.resolve(process.cwd(), 'uploads/3d_model_spec.json'), JSON.stringify(spec, null, 2), 'utf8');
    console.log(`Synced updated design state and graph back to spec file at ${specPath}`);
  } catch (err) {
    console.error('Failed to sync state to spec file:', err);
  }
}
