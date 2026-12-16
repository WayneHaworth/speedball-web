"""
Blender 5.1 Headless Modular Sculpting Script — Speedball 2 Sunset Harbor Wall & Goal Kit.
Generates millimeter-accurate, beveled stylized 3D GLBs matching Image 3 (Bottom Kit) & Image 2:
  1. public/assets/models/wall_harbor_straight.glb  (4.50m wide x 0.58m deep x 2.25m high, 2 bays)
  2. public/assets/models/wall_harbor_corner.glb    (2.25m x 2.25m 90-deg corner L-piece, 2 bays)
  3. public/assets/models/goal_harbor.glb           (6.80m mouth x 3.20m high x 2.80m deep stylized arch)
  4. assets_src/harbor_wall_kit.blend               (editable Blender source file!)

Coordinate convention in Blender (Z-up) -> exported glTF (Y-up via export_yup=True):
  - Straight wall: centered X in [-2.25, +2.25], pitch-facing front at Y = 0, extends outward to Y = -0.58
    (after glTF Y-up export: X in [-2.25, +2.25], Y = height [0..2.25], pitch-facing front at Z = 0, outward +Z = 0.58)
"""

import math
import os
import bpy
import bmesh
from mathutils import Vector, Matrix

PROJECT_ROOT = r"C:\Users\wayne\projects\personal\speedball-web"
OUT_MODELS = os.path.join(PROJECT_ROOT, "public", "assets", "models")
OUT_BLEND = os.path.join(PROJECT_ROOT, "assets_src", "harbor_wall_kit.blend")
os.makedirs(OUT_MODELS, exist_ok=True)
os.makedirs(os.path.dirname(OUT_BLEND), exist_ok=True)


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_mat(name, base_color, metallic=0.0, roughness=0.5, emission=None, emission_strength=0.0, alpha=1.0):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*base_color, 1.0)
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    if emission is not None and emission_strength > 0:
        bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    if alpha < 0.999:
        bsdf.inputs["Alpha"].default_value = alpha
        if hasattr(mat, "blend_method"):
            mat.blend_method = "BLEND"
    return mat


def create_materials():
    return {
        "plinth": make_mat("HarborPlinth", (0.08, 0.10, 0.14), metallic=0.55, roughness=0.55),
        "navy": make_mat("HarborNavy", (0.10, 0.21, 0.39), metallic=0.35, roughness=0.42),
        "white": make_mat("HarborWhite", (0.76, 0.79, 0.85), metallic=0.08, roughness=0.44),
        "slot_dark": make_mat("HarborSlotDark", (0.04, 0.05, 0.08), metallic=0.45, roughness=0.68),
        "bolt": make_mat("HarborBoltSilver", (0.68, 0.74, 0.82), metallic=0.88, roughness=0.26),
        "red_led": make_mat("HarborRedLED", (1.0, 0.16, 0.22), metallic=0.0, roughness=0.2,
                            emission=(1.0, 0.20, 0.28), emission_strength=2.6),
        "glass": make_mat("HarborCyanGlass", (0.32, 0.78, 0.98), metallic=0.12, roughness=0.08,
                          emission=(0.14, 0.55, 0.85), emission_strength=0.45, alpha=0.24),
        "glass_rim": make_mat("HarborGlassRim", (0.48, 0.92, 1.0), metallic=0.0, roughness=0.15,
                              emission=(0.45, 0.92, 1.0), emission_strength=2.4),
        "shutter_red": make_mat("HarborGoalBack", (0.28, 0.05, 0.08), metallic=0.35, roughness=0.55),
        "banner_red": make_mat("HarborBanner", (0.72, 0.12, 0.16), metallic=0.05, roughness=0.62),
    }


def add_beveled_box(collection, name, size, location, mat, bevel_width=0.028, segments=3, rot_z=0.0):
    mesh = bpy.data.meshes.new(name + "_Mesh")
    obj = bpy.data.objects.new(name, mesh)
    collection.objects.link(obj)

    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=Vector(size), verts=bm.verts)
    if bevel_width > 0:
        bmesh.ops.bevel(
            bm,
            geom=list(bm.edges),
            offset=bevel_width,
            offset_type="OFFSET",
            segments=segments,
            profile=0.5,
            affect="EDGES",
            clamp_overlap=True,
        )
    bm.to_mesh(mesh)
    bm.free()

    obj.location = Vector(location)
    obj.rotation_euler = (0.0, 0.0, rot_z)
    obj.data.materials.append(mat)
    for poly in obj.data.polygons:
        poly.use_smooth = True
    return obj


def add_bolt(collection, name, location, axis, mat, radius=0.032, depth=0.026):
    mesh = bpy.data.meshes.new(name + "_Mesh")
    obj = bpy.data.objects.new(name, mesh)
    collection.objects.link(obj)

    bm = bmesh.new()
    bmesh.ops.create_cone(
        bm,
        cap_ends=True,
        cap_tris=False,
        segments=8,
        radius1=radius,
        radius2=radius * 0.82,
        depth=depth,
    )
    bm.to_mesh(mesh)
    bm.free()

    obj.location = Vector(location)
    if axis == "Y+":
        obj.rotation_euler = (-math.pi * 0.5, 0.0, 0.0)
    elif axis == "Y-":
        obj.rotation_euler = (math.pi * 0.5, 0.0, 0.0)
    elif axis == "X+":
        obj.rotation_euler = (0.0, math.pi * 0.5, 0.0)
    elif axis == "X-":
        obj.rotation_euler = (0.0, -math.pi * 0.5, 0.0)
    elif axis == "Z+":
        obj.rotation_euler = (0.0, 0.0, 0.0)
    obj.data.materials.append(mat)
    for poly in obj.data.polygons:
        poly.use_smooth = True
    return obj


def add_chamfered_glass_pane(collection, name, width, height, thickness, chamfer, location, rot_z, mats):
    """Creates a bevel-cut top-corner translucent cyan glass sheet + bright glowing edge rim tube!"""
    hw = width * 0.5
    ch = min(chamfer, hw * 0.45, height * 0.45)

    # 1. Translucent glass sheet polygon (XZ plane, extruded along Y by thickness)
    pts_2d = [
        (-hw, 0.0),
        (hw, 0.0),
        (hw, height - ch),
        (hw - ch, height),
        (-hw + ch, height),
        (-hw, height - ch),
    ]

    mesh = bpy.data.meshes.new(name + "_GlassMesh")
    obj = bpy.data.objects.new(name + "_Glass", mesh)
    collection.objects.link(obj)

    bm = bmesh.new()
    front_verts = [bm.verts.new((x, thickness * 0.5, z)) for (x, z) in pts_2d]
    back_verts = [bm.verts.new((x, -thickness * 0.5, z)) for (x, z) in pts_2d]
    bm.faces.new(front_verts)
    bm.faces.new(list(reversed(back_verts)))
    n = len(pts_2d)
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new([front_verts[i], front_verts[j], back_verts[j], back_verts[i]])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()

    obj.location = Vector(location)
    obj.rotation_euler = (0.0, 0.0, rot_z)
    obj.data.materials.append(mats["glass"])

    # 2. Bright glowing cyan edge rim along sides, chamfers, and top (iconic Image 3 bottom kit detail!)
    rim_pts = [
        Vector((-hw, 0.0, 0.02)),
        Vector((-hw, 0.0, height - ch)),
        Vector((-hw + ch, 0.0, height)),
        Vector((hw - ch, 0.0, height)),
        Vector((hw, 0.0, height - ch)),
        Vector((hw, 0.0, 0.02)),
    ]
    curve_data = bpy.data.curves.new(name + "_RimCurve", type="CURVE")
    curve_data.dimensions = "3D"
    curve_data.bevel_depth = 0.018
    curve_data.bevel_resolution = 2
    spline = curve_data.splines.new("POLY")
    spline.points.add(len(rim_pts) - 1)
    for idx, p in enumerate(rim_pts):
        spline.points[idx].co = (p.x, p.y, p.z, 1.0)
    rim_obj = bpy.data.objects.new(name + "_Rim", curve_data)
    collection.objects.link(rim_obj)
    rim_obj.location = Vector(location)
    rim_obj.rotation_euler = (0.0, 0.0, rot_z)
    rim_obj.data.materials.append(mats["glass_rim"])

    # Convert curve to mesh so glTF exports cleanly with guaranteed normals
    depsgraph = bpy.context.evaluated_depsgraph_get()
    eval_obj = rim_obj.evaluated_get(depsgraph)
    rim_mesh = bpy.data.meshes.new_from_object(eval_obj)
    rim_mesh_obj = bpy.data.objects.new(name + "_RimMesh", rim_mesh)
    collection.objects.link(rim_mesh_obj)
    rim_mesh_obj.location = Vector(location)
    rim_mesh_obj.rotation_euler = (0.0, 0.0, rot_z)
    rim_mesh_obj.data.materials.clear()
    rim_mesh_obj.data.materials.append(mats["glass_rim"])
    bpy.data.objects.remove(rim_obj, do_unlink=True)
    bpy.data.curves.remove(curve_data)


def add_bay_unit(col, prefix, bay_w, center_x, front_y, rot_z, mats):
    """Builds one stylized Image-3 Bottom Kit bay (white dasher with carved pill slot + navy base + red LED + chamfered glass)."""
    # Transform helper around (center_x, front_y) rotated by rot_z
    def xform(lx, ly, lz):
        c = math.cos(rot_z)
        s = math.sin(rot_z)
        wx = center_x + lx * c - ly * s
        wy = front_y + lx * s + ly * c
        return (wx, wy, lz)

    depth = 0.56
    # 1. Dark recessed base plinth (z: 0.00 -> 0.14)
    add_beveled_box(col, f"{prefix}_Plinth", (bay_w, depth - 0.04, 0.14), xform(0, -depth * 0.5, 0.07),
                    mats["plinth"], bevel_width=0.015, segments=2, rot_z=rot_z)

    # 2. Glowing red recessed bottom LED strip on pitch-facing side (z: 0.08 -> 0.135)
    add_beveled_box(col, f"{prefix}_RedLED", (bay_w - 0.06, 0.04, 0.055), xform(0, -0.025, 0.105),
                    mats["red_led"], bevel_width=0.008, segments=1, rot_z=rot_z)

    # 3. Deep cobalt-navy lower armored bumper band (z: 0.14 -> 0.44)
    add_beveled_box(col, f"{prefix}_NavyLower", (bay_w - 0.02, depth, 0.30), xform(0, -depth * 0.5, 0.29),
                    mats["navy"], bevel_width=0.026, segments=3, rot_z=rot_z)

    # 4. Chunky satin pearl-white main dasher block (z: 0.44 -> 1.12)
    add_beveled_box(col, f"{prefix}_WhiteMain", (bay_w - 0.02, depth, 0.68), xform(0, -depth * 0.5, 0.78),
                    mats["white"], bevel_width=0.055, segments=4, rot_z=rot_z)

    # 5. Recessed horizontal pill slot carved into front face of white block (long sleek Image 2/3 proportions!)
    slot_w = min(2.15, bay_w * 0.48)
    add_beveled_box(col, f"{prefix}_SlotFrame", (slot_w + 0.08, 0.08, 0.19), xform(0, -0.015, 0.77),
                    mats["plinth"], bevel_width=0.036, segments=3, rot_z=rot_z)
    add_beveled_box(col, f"{prefix}_SlotCore", (slot_w, 0.06, 0.13), xform(0, 0.005, 0.77),
                    mats["slot_dark"], bevel_width=0.026, segments=2, rot_z=rot_z)

    # 6. Top navy glass-clamp collar rail (z: 1.09 -> 1.18)
    add_beveled_box(col, f"{prefix}_GlassClamp", (bay_w - 0.24, 0.16, 0.10), xform(0, -depth * 0.42, 1.13),
                    mats["navy"], bevel_width=0.020, segments=2, rot_z=rot_z)

    # 7. Wide bevel-cut glowing cyan glass pane rising out of the clamp (z: 1.14 -> 2.18)
    add_chamfered_glass_pane(
        col,
        f"{prefix}_Pane",
        width=bay_w - 0.34,
        height=1.02,
        thickness=0.045,
        chamfer=0.28,
        location=xform(0, -depth * 0.42, 1.14),
        rot_z=rot_z,
        mats=mats,
    )


def add_stanchion_pillar(col, prefix, x, y, rot_z, mats, width=0.34, depth=0.66):
    """Chunky bolted cobalt-navy vertical stanchion pillar wrapping over the white dasher block."""
    c = math.cos(rot_z)
    s = math.sin(rot_z)

    def xform(lx, ly, lz):
        return (x + lx * c - ly * s, y + lx * s + ly * c, lz)

    # Main chunky navy pillar body (z: 0.06 -> 1.24)
    add_beveled_box(col, f"{prefix}_Pillar", (width, depth, 1.18), xform(0, -0.28, 0.65),
                    mats["navy"], bevel_width=0.045, segments=3, rot_z=rot_z)
    # Dark foot pad
    add_beveled_box(col, f"{prefix}_Foot", (width + 0.04, depth + 0.04, 0.12), xform(0, -0.28, 0.06),
                    mats["plinth"], bevel_width=0.020, segments=2, rot_z=rot_z)
    # Raised top glass-bracket saddle
    add_beveled_box(col, f"{prefix}_Cap", (width * 0.86, 0.34, 0.14), xform(0, -0.24, 1.24),
                    mats["navy"], bevel_width=0.028, segments=2, rot_z=rot_z)

    # 3 silver hex/round bolts down the pitch-facing front face + 1 bolt on top!
    front_offset = 0.055
    for idx, bz in enumerate([0.30, 0.66, 1.02]):
        bx, by, _ = xform(0, front_offset, bz)
        b = add_bolt(col, f"{prefix}_BoltF{idx}", (bx, by, bz), "Y+", mats["bolt"])
        b.rotation_euler = (-math.pi * 0.5, 0.0, rot_z)
    tx, ty, tz = xform(0, -0.24, 1.32)
    add_bolt(col, f"{prefix}_BoltTop", (tx, ty, tz), "Z+", mats["bolt"], radius=0.036, depth=0.024)


def build_straight_module(mats):
    col = bpy.data.collections.new("WallStraight")
    bpy.context.scene.collection.children.link(col)

    # Exact 4.50m single LONG wide bay (2x wider than before, snapping 1:1 to 1 steel deck plate!)
    add_bay_unit(col, "WideBay", 4.50, 0.0, 0.0, 0.0, mats)

    # Half-pillars at each end so adjacent 4.50m modules join into crisp single bolted navy stanchions!
    add_stanchion_pillar(col, "EndPillarL", -2.14, 0.0, 0.0, mats, width=0.22, depth=0.66)
    add_stanchion_pillar(col, "EndPillarR", 2.14, 0.0, 0.0, mats, width=0.22, depth=0.66)
    return col


def build_corner_module(mats):
    col = bpy.data.collections.new("WallCorner")
    bpy.context.scene.collection.children.link(col)

    # 90-degree inner L-corner with full 4.50m wide bay along EACH leg!
    add_bay_unit(col, "CornerLegA", 4.50, 2.25, 0.0, 0.0, mats)
    add_bay_unit(col, "CornerLegB", 4.50, 0.0, 2.25, -math.pi * 0.5, mats)

    # Chunky 45-degree corner anchor navy stanchion joining both long legs cleanly!
    add_stanchion_pillar(col, "CornerPillar", 0.0, 0.0, -math.pi * 0.25, mats, width=0.48, depth=0.72)
    add_stanchion_pillar(col, "CornerEndA", 4.39, 0.0, 0.0, mats, width=0.22, depth=0.66)
    add_stanchion_pillar(col, "CornerEndB", 0.0, 4.39, -math.pi * 0.5, mats, width=0.22, depth=0.66)
    return col


def build_goal_arch_module(mats):
    """Sculpts Image 2's chunky rounded pearl-white Sunset Harbor Goal Arch + recessed crimson shutter + banners!"""
    col = bpy.data.collections.new("GoalHarbor")
    bpy.context.scene.collection.children.link(col)

    gw = 3.40  # exact GOAL_HALF_W
    gh = 3.20  # exact GOAL_HEIGHT
    gd = 2.80  # exact GOAL_DEPTH

    # 1. Chunky rounded pearl-white portal frame (Extruded arch with real smooth bevels!)
    # Built in XZ plane (front face at Y = 0, extending backward along -Y to -gd)
    curve = bpy.data.curves.new("GoalArchCurve", type="CURVE")
    curve.dimensions = "2D"
    curve.fill_mode = "BOTH"
    curve.extrude = 0.52
    curve.bevel_depth = 0.14
    curve.bevel_resolution = 4

    def add_rounded_rect_spline(c_data, half_w, top_h, corner_r):
        sp = c_data.splines.new("POLY")
        pts = [(-half_w, 0.0)]
        steps = 10
        # Top-left arc
        for i in range(steps + 1):
            a = math.pi - (i / steps) * (math.pi * 0.5)
            pts.append((-half_w + corner_r + math.cos(a) * corner_r, top_h - corner_r + math.sin(a) * corner_r))
        # Top-right arc
        for i in range(steps + 1):
            a = math.pi * 0.5 - (i / steps) * (math.pi * 0.5)
            pts.append((half_w - corner_r + math.cos(a) * corner_r, top_h - corner_r + math.sin(a) * corner_r))
        pts.append((half_w, 0.0))
        sp.points.add(len(pts) - 1)
        for idx, (px, pz) in enumerate(pts):
            sp.points[idx].co = (px, pz, 0.0, 1.0)
        sp.use_cyclic_u = True

    add_rounded_rect_spline(curve, gw + 0.62, gh + 0.56, 0.78)
    add_rounded_rect_spline(curve, gw, gh, 0.36)

    arch_curve_obj = bpy.data.objects.new("GoalArchTmp", curve)
    col.objects.link(arch_curve_obj)
    arch_curve_obj.rotation_euler = (math.pi * 0.5, 0.0, 0.0)
    arch_curve_obj.location = Vector((0.0, -0.52, 0.0))

    deps = bpy.context.evaluated_depsgraph_get()
    arch_mesh = bpy.data.meshes.new_from_object(arch_curve_obj.evaluated_get(deps))
    arch_obj = bpy.data.objects.new("GoalArchWhite", arch_mesh)
    col.objects.link(arch_obj)
    arch_obj.rotation_euler = (math.pi * 0.5, 0.0, 0.0)
    arch_obj.location = Vector((0.0, -0.52, 0.0))
    arch_obj.data.materials.clear()
    arch_obj.data.materials.append(mats["white"])
    for poly in arch_obj.data.polygons:
        poly.use_smooth = True
    bpy.data.objects.remove(arch_curve_obj, do_unlink=True)
    bpy.data.curves.remove(curve)

    # 2. Chunky navy-blue corner base boots flanking the goal posts
    for sx in (-1.0, 1.0):
        add_beveled_box(col, f"GoalBoot_{sx}", (0.78, 1.25, 0.42), (sx * (gw + 0.34), -0.58, 0.21),
                        mats["navy"], bevel_width=0.04, segments=3)
        # Side outer recessed housing wall
        add_beveled_box(col, f"GoalSide_{sx}", (0.36, gd, gh + 0.25), (sx * (gw + 0.22), -gd * 0.5, (gh + 0.25) * 0.5),
                        mats["plinth"], bevel_width=0.04, segments=2)

    # 3. Roof slab & horizontal slatted industrial shutter back-wall (just like Image 2!)
    add_beveled_box(col, "GoalRoof", (gw * 2 + 0.8, gd, 0.36), (0.0, -gd * 0.5, gh + 0.18),
                    mats["plinth"], bevel_width=0.04, segments=2)
    add_beveled_box(col, "GoalBackSolid", (gw * 2 + 0.2, 0.28, gh), (0.0, -gd + 0.14, gh * 0.5),
                    mats["shutter_red"], bevel_width=0.02, segments=1)
    for k in range(9):
        sz = 0.22 + k * ((gh - 0.38) / 8.0)
        add_beveled_box(col, f"GoalSlat_{k}", (gw * 2 - 0.1, 0.12, 0.14), (0.0, -gd + 0.30, sz),
                        mats["shutter_red"], bevel_width=0.018, segments=1)

    # 4. Crisp glowing inner red crossbar LED + goal-line threshold
    add_beveled_box(col, "GoalInnerTopLED", (gw * 2 - 0.4, 0.10, 0.08), (0.0, -0.18, gh - 0.06),
                    mats["red_led"], bevel_width=0.015, segments=1)
    add_beveled_box(col, "GoalFloorLED", (gw * 2, 0.16, 0.05), (0.0, -0.05, 0.025),
                    mats["red_led"], bevel_width=0.01, segments=1)

    # 5. Twin stylized notched team pennant banners hanging down the white outer flanks (Image 2 signature!)
    for sx in (-1.0, 1.0):
        bx = sx * (gw + 0.72)
        mesh = bpy.data.meshes.new(f"BannerMesh_{sx}")
        b_obj = bpy.data.objects.new(f"GoalBanner_{sx}", mesh)
        col.objects.link(b_obj)
        bm = bmesh.new()
        w = 0.28
        h_top = 2.65
        h_bot = 0.85
        h_notch = 1.15
        pts = [
            (-w, 0.0, h_top),
            (w, 0.0, h_top),
            (w, 0.0, h_bot),
            (0.0, 0.0, h_notch),
            (-w, 0.0, h_bot),
        ]
        fv = [bm.verts.new((p[0], 0.04, p[2])) for p in pts]
        bv = [bm.verts.new((p[0], -0.04, p[2])) for p in pts]
        bm.faces.new(fv)
        bm.faces.new(list(reversed(bv)))
        for i in range(len(pts)):
            j = (i + 1) % len(pts)
            bm.faces.new([fv[i], fv[j], bv[j], bv[i]])
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.to_mesh(mesh)
        bm.free()
        b_obj.location = Vector((bx, 0.08, 0.0))
        b_obj.data.materials.append(mats["banner_red"])

    return col


def export_collection_glb(col, out_path):
    bpy.ops.object.select_all(action="DESELECT")
    for obj in col.objects:
        obj.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=out_path,
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_apply=True,
        export_materials="EXPORT",
    )
    print(f"[blender] Exported {out_path} ({len(col.objects)} meshes)")


def main():
    clear_scene()
    mats = create_materials()

    col_straight = build_straight_module(mats)
    col_corner = build_corner_module(mats)
    col_goal = build_goal_arch_module(mats)

    export_collection_glb(col_straight, os.path.join(OUT_MODELS, "wall_harbor_straight.glb"))
    export_collection_glb(col_corner, os.path.join(OUT_MODELS, "wall_harbor_corner.glb"))
    export_collection_glb(col_goal, os.path.join(OUT_MODELS, "goal_harbor.glb"))

    # Arrange cleanly side-by-side in the saved .blend file so Wayne can inspect/edit all 3 easily!
    for obj in col_corner.objects:
        obj.location.x += 5.5
    for obj in col_goal.objects:
        obj.location.y -= 5.5

    bpy.ops.wm.save_as_mainfile(filepath=OUT_BLEND)
    print(f"[blender] Saved editable Blender source: {OUT_BLEND}")


if __name__ == "__main__":
    main()
