# vision_service.py
import os
import base64
import json
import traceback
import cv2
import numpy as np
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

from preprocess import preprocess_image
from gemini_analyze import analyze_floor_plan
from validator import validate_and_repair

app = FastAPI(
    title="HomeMaker AI Vision Service",
    description="FastAPI vision service implementing the feat/3d-floor-plan-gemini pipeline.",
    version="1.1.0"
)

class AnalyzeRequest(BaseModel):
    planImageBase64: str

@app.get("/health")
def health():
    return {"status": "ok", "version": "1.1.0"}

@app.post("/analyze")
def analyze(req: AnalyzeRequest):
    try:
        # Decode base64 image bytes
        try:
            img_bytes = base64.b64decode(req.planImageBase64)
        except Exception as e:
            raise HTTPException(status_code=400, detail=f"Failed to decode base64: {e}")

        # 1. Preprocess: grayscale -> CLAHE -> bilateral denoise -> deskew -> resize
        try:
            preprocessed = preprocess_image(img_bytes)
        except Exception as e:
            traceback.print_exc()
            raise HTTPException(status_code=422, detail=f"Preprocessing failed: {e}")

        # 2. Analyze: Gemini Vision API with structured JSON output schema
        try:
            raw_plan = analyze_floor_plan(
                image_b64=preprocessed["image_b64"],
                width_px=preprocessed["width"],
                height_px=preprocessed["height"],
                mime_type=preprocessed["mime_type"],
                ruleset_json=None
            )
        except Exception as e:
            traceback.print_exc()
            raise HTTPException(status_code=502, detail=f"Gemini layout analysis failed: {e}")

        # 3. Validate & Repair: Snap wall angles, cross-check Hough lines, close polygons
        try:
            validated_plan = validate_and_repair(raw_plan, preprocessed["image_b64"])
        except Exception as e:
            traceback.print_exc()
            raise HTTPException(status_code=500, detail=f"Sanity validation and repair failed: {e}")

        # 4. Map validated FloorPlanJSON into coordinates in meters
        sr = validated_plan.get("scale_reference", {})
        pixels = sr.get("pixels", 100.0)
        meters = sr.get("meters", 1.0)
        if pixels <= 0:
            pixels = 100.0
        if meters <= 0:
            meters = 1.0
        px_to_meters = meters / pixels

        # Find min boundaries to offset/center the 3D model
        all_x = []
        all_y = []
        for room in validated_plan.get("rooms", []):
            for pt in room.get("polygon", []):
                all_x.append(pt[0])
                all_y.append(pt[1])
        min_x = min(all_x) if all_x else 0
        min_y = min(all_y) if all_y else 0

        # Construct rooms metadata for MCP server
        mcp_rooms = []
        mcp_room_materials = {}

        for idx, r in enumerate(validated_plan.get("rooms", [])):
            room_id = r.get("id") or f"room_{idx + 1}"
            room_name = r.get("name") or f"Room {idx + 1}"
            
            # Map room coordinates into meters and offset relative to min boundary
            scaled_polygon = []
            for pt in r.get("polygon", []):
                mx = round((pt[0] - min_x) * px_to_meters, 2)
                my = round((pt[1] - min_y) * px_to_meters, 2)
                scaled_polygon.append({"x": mx, "y": my})

            mcp_rooms.append({
                "id": room_id,
                "name": room_name,
                "polygon": scaled_polygon,
                "wallHeightM": 3.0,
                "lowConfidence": r.get("confidence", 1.0) < 0.7
            })

            # Default style mapping
            mcp_room_materials[room_id] = {
                "wallColor": "#f2f0ea",
                "wallTexture": "smooth_plaster",
                "floorMaterial": "raw_concrete_floor",
                "floorColor": "#9B9B93"
            }

        # Calculate total floor area using Shoelace formula
        total_floor_area_sq_m = sum(shoelace_area_sq_m(rm["polygon"]) for rm in mcp_rooms)

        # Generate a unique plan ID
        plan_id = f"plan_{int(cv2.getTickCount())}"

        # 5. Build 3D Scene Spec format compatible with Three.js widgets
        threed_spec = {
            "metadata": {
                "scale_px_to_meters": px_to_meters,
                "default_wall_height_meters": 3.0,
                "coordinate_system": "y_up_x_z_floor"
            },
            "walls": [],
            "rooms": [],
            "openings": [],
            "fixtures_furniture": [],
            "lighting": [
                {"type": "ambient", "color_hex": "#ffffff", "intensity": 0.6},
                {"type": "directional", "position": {"x": 5.0, "y": 10.0, "z": 5.0}, "color_hex": "#ffffff", "intensity": 0.8}
            ]
        }

        # Build walls list
        for wall in validated_plan.get("walls", []):
            x1 = round((wall["start"][0] - min_x) * px_to_meters, 2)
            z1 = round((wall["start"][1] - min_y) * px_to_meters, 2)
            x2 = round((wall["end"][0] - min_x) * px_to_meters, 2)
            z2 = round((wall["end"][1] - min_y) * px_to_meters, 2)
            thick = round(wall.get("thickness_px", 8) * px_to_meters, 2)

            threed_spec["walls"].append({
                "id": wall["id"],
                "x1": x1, "z1": z1,
                "x2": x2, "z2": z2,
                "height": 3.0,
                "thickness": thick,
                "material": {
                    "name": "Drywall",
                    "color_hex": "#f2f0ea",
                    "roughness": 0.8
                }
            })

        # Build rooms list
        for room in mcp_rooms:
            # Simple centroid calculation for layout
            pts = room["polygon"]
            xs = [p["x"] for p in pts]
            ys = [p["y"] for p in pts]
            cx = round(sum(xs) / len(xs) if xs else 0.0, 2)
            cz = round(sum(ys) / len(ys) if ys else 0.0, 2)

            threed_spec["rooms"].append({
                "name": room["name"],
                "area_sq_ft": round(shoelace_area_sq_m(room["polygon"]) * 10.764),
                "center": {"x": cx, "z": cz},
                "floor_material": {
                    "type": "concrete",
                    "color_hex": "#9B9B93",
                    "texture_description": "concrete slab"
                },
                "wall_paint_color_hex": "#f2f0ea"
            })

        # Build openings list
        wall_by_id = {w["id"]: w for w in validated_plan.get("walls", [])}
        for d in validated_plan.get("doors", []):
            wall_id = d.get("wall_id")
            if wall_id in wall_by_id:
                wl = wall_by_id[wall_id]
                ratio = d.get("position_ratio", 0.5)
                # Compute midpoint
                gx = wl["start"][0] + (wl["end"][0] - wl["start"][0]) * ratio
                gy = wl["start"][1] + (wl["end"][1] - wl["start"][1]) * ratio
                px = round((gx - min_x) * px_to_meters, 2)
                pz = round((gy - min_y) * px_to_meters, 2)

                threed_spec["openings"].append({
                    "type": "door",
                    "position": {"x": px, "z": pz},
                    "width": round(d.get("width_px", 30) * px_to_meters, 2),
                    "height": 2.1,
                    "sill_height": 0.0,
                    "associated_wall_id": wall_id
                })

        for w in validated_plan.get("windows", []):
            wall_id = w.get("wall_id")
            if wall_id in wall_by_id:
                wl = wall_by_id[wall_id]
                ratio = w.get("position_ratio", 0.5)
                gx = wl["start"][0] + (wl["end"][0] - wl["start"][0]) * ratio
                gy = wl["start"][1] + (wl["end"][1] - wl["start"][1]) * ratio
                px = round((gx - min_x) * px_to_meters, 2)
                pz = round((gy - min_y) * px_to_meters, 2)

                threed_spec["openings"].append({
                    "type": "window",
                    "position": {"x": px, "z": pz},
                    "width": round(w.get("width_px", 40) * px_to_meters, 2),
                    "height": 1.5,
                    "sill_height": 0.8,
                    "associated_wall_id": wall_id
                })

        os.makedirs("uploads", exist_ok=True)
        spec_save_path = f"uploads/3d_model_spec_{plan_id}.json"
        with open(spec_save_path, "w") as sf:
            json.dump(threed_spec, sf, indent=2)

        with open("uploads/3d_model_spec.json", "w") as sf:
            json.dump(threed_spec, sf, indent=2)

        return {
            "planId": plan_id,
            "totalFloorAreaSqM": total_floor_area_sq_m,
            "rooms": mcp_rooms,
            "roomMaterials": mcp_room_materials
        }

    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=str(e))

def shoelace_area_sq_m(polygon):
    area = 0.0
    for i in range(len(polygon)):
        x1, y1 = polygon[i]["x"], polygon[i]["y"]
        x2, y2 = polygon[(i + 1) % len(polygon)]["x"], polygon[(i + 1) % len(polygon)]["y"]
        area += x1 * y2 - x2 * y1
    return abs(area) / 2.0
