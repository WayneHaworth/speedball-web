"""
Blender 5.1 Headless Modular Sculpting Script — Speedball 2 Pro Indoor Arena Wall & Goal Kit.
Upgraded per side-by-side critique:
  - Monumental 2.05m tall solid sculpted white/navy parapet walls (NO busy dark pill slots!)
  - Long, stately 8.5m straight bays (so sidewalls have only ~4-5 sweeping bays, end flanks 1-2 bays!)
  - Broad 1.15m outward-extruding chamfered pearl-white top deck + sloped navy armored base
  - Muscular wrapping bolted cobalt-navy clamp ribs with crisp silver rivets
  - Glass removed from per-bay GLBs so Three.js draws ONE continuous ultra-clear sculpted cyan glass ribbon!
  - Clean proud rounded pearl-white Goal Arch with crimson/blue notched banners mounted FLUSH on the front cheeks!
"""

import math
import os
import bpy
import bmesh
from mathutils import Vector

PROJECT_ROOT = r"C:\Users\wayne\projects\personal\speedball-web"
OUT_MODELS = os.path.join(PROJECT_ROOT, "public", "assets", "models")
OUT_BLEND = os.path.join(PROJECT_ROOT, "assets_src", "harbor_wall_kit.blend")
os.makedirs(OUT_MODELS, exist_ok=True)
os.makedirs(os.path.dirname(OUT_BLEND), exist_ok=True)


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_mat(name, base_color, metallic=0.0, roughness=0.5, emission=None, emission_strength=0.0):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*base_color, 1.0)
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    if emission is not None and emission_strength > 0:
        bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    return mat


def create_materials():
    return {
        "plinth": make_mat("HarborPlinth", (0.06, 0.08, 0.12), metallic=0.55, roughness=0.55),
        "navy": make_mat("HarborNavy", (0.08, 0.19, 0.38), metallic=0.40, roughness=0.38),
        "white": make_mat("HarborWhite", (0.80, 0.82, 0.87), metallic=0.08, roughness=0.42),
        "trim_grey": make_mat("HarborTrimGrey", (0.50, 0.54, 0.62), metallic=0.32, roughness=0.44),
        "bolt": make_mat("HarborBoltSilver", (0.74, 0.80, 0.88), metallic=0.90, roughness=0.22),
        "red_led": make_mat("HarborRedLED", (1.0, 0.16, 0.22), metallic=0.0, roughness=0.2,
                            emission=(1.0, 0.20, 0.28), emission_strength=2.8),
        "shutter_red": make_mat("HarborGoalBack", (0.28, 0.05, 0.08), metallic=0.35, roughness=0.52),
        "banner_red": make_mat("HarborBanner", (0.76, 0.12, 0.17), metallic=0.06, roughness=0.56),
        "banner_trim": make_mat("HarborBannerTrim", (0.90, 0.92, 0.96), metallic=0.10, roughness=0.45),
    }


def add_extruded_profile_along_x(col, name, length_x, profile_yz, location, rot_z, mat, bevel_width=0.04, segments=3):
    """
    Extrudes a closed 2D cross-section (Y, Z) along local X in [-length_x/2, +length_x/2] with smooth bevels.
    Convention: pitch interior is +Y (Y=0 is pitch edge), outward behind wall is -Y.
    """
    mesh = bpy.data.meshes.new(name + "_Mesh")
    obj = bpy.data.objects.new(name, mesh)
    col.objects.link(obj)

    bm = bmesh.new()
    hx = length_x * 0.5
    left_verts = [bm.verts.new((-hx, py, pz)) for (py, pz) in profile_yz]
    right_verts = [bm.verts.new((hx, py, pz)) for (py, pz) in profile_yz]
    bm.faces.new(list(reversed(left_verts)))
    bm.faces.new(right_verts)
    n = len(profile_yz)
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new([left_verts[i], right_verts[i], right_verts[j], left_verts[j]])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)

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


def add_beveled_box(collection, name, size, location, mat, bevel_width=0.03, segments=3, rot_euler=(0.0, 0.0, 0.0)):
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
    obj.rotation_euler = rot_euler
    obj.data.materials.append(mat)
    for poly in obj.data.polygons:
        poly.use_smooth = True
    return obj


def add_bolt(collection, name, location, rot_euler, mat, radius=0.042, depth=0.032):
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
    obj.rotation_euler = rot_euler
    obj.data.materials.append(mat)
    for poly in obj.data.polygons:
        poly.use_smooth = True
    return obj


def add_monumental_bay(col, prefix, bay_w, cx, fy, rot_z, mats):
    """
    Monumental 2.05m-tall, 8.5m-long sleek stadium parapet bay (NO busy repeating black slots!):
    - Recessed dark kick plinth + glowing coral-red bottom LED strip
    - Tall sloped cobalt-navy lower armor band (0.20m -> 0.78m)
    - Tall, clean, smooth satin pearl-white upper parapet (0.76m -> 2.02m) with broad 1.15m beveled top ledge!
    - Subtle single machined architectural seam & recessed glass seat channel along top outer rim.
    """
    c = math.cos(rot_z)
    s = math.sin(rot_z)

    def xform(lx, ly, lz):
        return (cx + lx * c - ly * s, fy + lx * s + ly * c, lz)

    # 1. Dark recessed base plinth (Z: 0.0 -> 0.22)
    add_extruded_profile_along_x(
        col, f"{prefix}_Plinth", bay_w,
        [(-0.04, 0.0), (-1.18, 0.0), (-1.18, 0.22), (-0.04, 0.22)],
        xform(0, 0, 0), rot_z, mats["plinth"], bevel_width=0.02, segments=2,
    )

    # 2. Recessed glowing red bottom LED accent strip
    add_beveled_box(
        col, f"{prefix}_RedLED", (bay_w - 0.36, 0.06, 0.075),
        xform(0, -0.025, 0.145), mats["red_led"], bevel_width=0.012, segments=1, rot_euler=(0, 0, rot_z),
    )

    # 3. Tall sloped cobalt-navy armored lower bumper (Z: 0.20 -> 0.80)
    navy_profile = [
        (0.03, 0.20),
        (-1.20, 0.20),
        (-1.20, 0.80),
        (-0.12, 0.80),
        (0.03, 0.32),
    ]
    add_extruded_profile_along_x(
        col, f"{prefix}_NavyBase", bay_w - 0.02, navy_profile,
        xform(0, 0, 0), rot_z, mats["navy"], bevel_width=0.036, segments=3,
    )

    # 4. Tall, clean, sculptural pearl-white upper parapet (Z: 0.78 -> 2.02, 1.18m deep!)
    # Smooth, expansive, museum-clean architectural face with zero busy black slots!
    white_profile = [
        (-0.10, 0.78),  # meets top of navy armor
        (-1.22, 0.78),  # deep outer backing
        (-1.22, 2.02),  # raised outer rim
        (-0.82, 2.02),  # outer glass-seat terrace
        (-0.22, 1.94),  # broad gently-sloped top parapet ledge catching overhead stadium light!
        (0.02, 1.72),   # crisp chamfered front shoulder
        (0.06, 1.00),   # bold proud smooth white face
    ]
    add_extruded_profile_along_x(
        col, f"{prefix}_WhiteParapet", bay_w - 0.02, white_profile,
        xform(0, 0, 0), rot_z, mats["white"], bevel_width=0.060, segments=4,
    )

    # 5. Subtle slim recessed metallic glass-channel track along the outer top edge (Z = 2.02)
    add_beveled_box(
        col, f"{prefix}_GlassTrack", (bay_w - 0.30, 0.14, 0.09),
        xform(0, -0.84, 2.02), mats["navy"], bevel_width=0.018, segments=2, rot_euler=(0, 0, rot_z),
    )


def add_wrapping_clamp_rib(col, prefix, x, y, rot_z, mats, width=0.52):
    """
    Tall, muscular bolted cobalt-navy structural clamp rib wrapping cleanly up the 2.05m wall,
    sweeping across the broad top deck ledge, and stepping up to anchor the continuous glass barrier!
    """
    rib_profile = [
        (0.14, 0.06),   # bold front foot
        (-1.28, 0.06),  # rear base
        (-1.30, 2.22),  # raised outer glass clamp boss
        (-0.78, 2.22),  # top glass saddle
        (-0.20, 2.08),  # sweeping bevel across top white ledge
        (0.12, 1.80),   # bold front shoulder
        (0.15, 0.96),   # proud muscular cheek
    ]
    add_extruded_profile_along_x(
        col, f"{prefix}_Rib", width, rib_profile,
        (x, y, 0.0), rot_z, mats["navy"], bevel_width=0.052, segments=3,
    )

    c = math.cos(rot_z)
    s = math.sin(rot_z)

    def xform(lx, ly, lz):
        return (x + lx * c - ly * s, y + lx * s + ly * c, lz)

    # 4 crisp oversized silver rivets down the front face + across the top parapet!
    for idx, (by, bz, pitch) in enumerate([
        (0.145, 0.50, -math.pi * 0.5),
        (0.150, 1.28, -math.pi * 0.5 + 0.08),
        (-0.34, 2.11, 0.18),
        (-0.78, 2.21, 0.04),
    ]):
        bx, by_w, bz_w = xform(0.0, by, bz)
        add_bolt(col, f"{prefix}_Bolt{idx}", (bx, by_w, bz_w), (pitch, 0.0, rot_z), mats["bolt"])


def build_straight_module(mats):
    col = bpy.data.collections.new("WallStraight")
    bpy.context.scene.collection.children.link(col)

    # Long, stately 8.50m single clean bay (matches the concept's monumental long-span proportions!)
    add_monumental_bay(col, "LongBay", 8.50, 0.0, 0.0, 0.0, mats)
    add_wrapping_clamp_rib(col, "ClampL", -4.12, 0.0, 0.0, mats, width=0.28)
    add_wrapping_clamp_rib(col, "ClampR", 4.12, 0.0, 0.0, mats, width=0.28)
    return col


def build_corner_module(mats):
    col = bpy.data.collections.new("WallCorner")
    bpy.context.scene.collection.children.link(col)

    # Sculpted 90-deg corner with clean 4.50m leg each way + thick outer miter fill + chunky corner clamp!
    add_monumental_bay(col, "CornerLegA", 4.50, 2.25, 0.0, 0.0, mats)
    add_monumental_bay(col, "CornerLegB", 4.50, 0.0, 2.25, -math.pi * 0.5, mats)

    add_beveled_box(col, "CornerOuterFillWhite", (1.28, 1.28, 1.26), (-0.62, -0.62, 1.39),
                    mats["white"], bevel_width=0.06, segments=3)
    add_beveled_box(col, "CornerOuterFillNavy", (1.30, 1.30, 0.78), (-0.62, -0.62, 0.39),
                    mats["navy"], bevel_width=0.05, segments=3)

    add_wrapping_clamp_rib(col, "CornerClamp", 0.0, 0.0, -math.pi * 0.25, mats, width=0.62)
    add_wrapping_clamp_rib(col, "CornerEndA", 4.38, 0.0, 0.0, mats, width=0.28)
    add_wrapping_clamp_rib(col, "CornerEndB", 0.0, 4.38, -math.pi * 0.5, mats, width=0.28)
    return col


def build_goal_arch_module(mats):
    """
    Sculpted monumental pearl-white Goal Arch with wide flat front cheeks and
    notched crimson/blue team pennant banners mounted FLUSH on the front face (exact concept look)!
    """
    col = bpy.data.collections.new("GoalHarbor")
    bpy.context.scene.collection.children.link(col)

    gw = 3.40
    gh = 3.25
    gd = 2.85

    curve = bpy.data.curves.new("GoalArchCurve", type="CURVE")
    curve.dimensions = "2D"
    curve.fill_mode = "BOTH"
    curve.extrude = 0.72
    curve.bevel_depth = 0.18
    curve.bevel_resolution = 4

    def add_rounded_rect_spline(c_data, half_w, top_h, corner_r):
        sp = c_data.splines.new("POLY")
        pts = [(-half_w, 0.0)]
        steps = 12
        for i in range(steps + 1):
            a = math.pi - (i / steps) * (math.pi * 0.5)
            pts.append((-half_w + corner_r + math.cos(a) * corner_r, top_h - corner_r + math.sin(a) * corner_r))
        for i in range(steps + 1):
            a = math.pi * 0.5 - (i / steps) * (math.pi * 0.5)
            pts.append((half_w - corner_r + math.cos(a) * corner_r, top_h - corner_r + math.sin(a) * corner_r))
        pts.append((half_w, 0.0))
        sp.points.add(len(pts) - 1)
        for idx, (px, pz) in enumerate(pts):
            sp.points[idx].co = (px, pz, 0.0, 1.0)
        sp.use_cyclic_u = True

    # Broad sculpted front arch cheeks (1.15m wide each side so flush banners sit proudly!)
    add_rounded_rect_spline(curve, gw + 1.05, gh + 0.78, 0.96)
    add_rounded_rect_spline(curve, gw, gh, 0.42)

    arch_curve_obj = bpy.data.objects.new("GoalArchTmp", curve)
    col.objects.link(arch_curve_obj)
    arch_curve_obj.rotation_euler = (math.pi * 0.5, 0.0, 0.0)
    arch_curve_obj.location = Vector((0.0, -0.72, 0.0))

    deps = bpy.context.evaluated_depsgraph_get()
    arch_mesh = bpy.data.meshes.new_from_object(arch_curve_obj.evaluated_get(deps))
    arch_obj = bpy.data.objects.new("GoalArchWhite", arch_mesh)
    col.objects.link(arch_obj)
    arch_obj.rotation_euler = (math.pi * 0.5, 0.0, 0.0)
    arch_obj.location = Vector((0.0, -0.72, 0.0))
    arch_obj.data.materials.clear()
    arch_obj.data.materials.append(mats["white"])
    for poly in arch_obj.data.polygons:
        poly.use_smooth = True
    bpy.data.objects.remove(arch_curve_obj, do_unlink=True)
    bpy.data.curves.remove(curve)

    # Dark sculpted inner recess trim frame
    for sx in (-1.0, 1.0):
        add_beveled_box(col, f"GoalBoot_{sx}", (1.16, 1.55, 0.46), (sx * (gw + 0.54), -0.72, 0.23),
                        mats["navy"], bevel_width=0.05, segments=3)
        add_beveled_box(col, f"GoalSide_{sx}", (0.42, gd, gh + 0.30), (sx * (gw + 0.24), -gd * 0.5, (gh + 0.30) * 0.5),
                        mats["plinth"], bevel_width=0.04, segments=2)

    add_beveled_box(col, "GoalRoof", (gw * 2 + 1.2, gd, 0.42), (0.0, -gd * 0.5, gh + 0.24),
                    mats["plinth"], bevel_width=0.04, segments=2)
    add_beveled_box(col, "GoalBackSolid", (gw * 2 + 0.2, 0.30, gh), (0.0, -gd + 0.15, gh * 0.5),
                    mats["shutter_red"], bevel_width=0.02, segments=1)
    for k in range(10):
        sz = 0.20 + k * ((gh - 0.36) / 9.0)
        add_beveled_box(col, f"GoalSlat_{k}", (gw * 2 - 0.1, 0.14, 0.14), (0.0, -gd + 0.32, sz),
                        mats["shutter_red"], bevel_width=0.02, segments=1)

    add_beveled_box(col, "GoalInnerTopLED", (gw * 2 - 0.4, 0.10, 0.09), (0.0, -0.22, gh - 0.06),
                    mats["red_led"], bevel_width=0.015, segments=1)
    add_beveled_box(col, "GoalFloorLED", (gw * 2, 0.18, 0.05), (0.0, -0.05, 0.025),
                    mats["red_led"], bevel_width=0.01, segments=1)

    # Flush-mounted notched pennant banners right on the wide pearl-white front cheeks!
    for sx in (-1.0, 1.0):
        bx = sx * (gw + 0.56)
        # Mounting bar + crisp banner hanging flat on the front face (Y = +0.20, clear of arch bevel!)
        add_beveled_box(col, f"BannerBar_{sx}", (0.68, 0.12, 0.10), (bx, 0.18, 2.98),
                        mats["navy"], bevel_width=0.02, segments=2)

        def make_banner_mesh(mname, half_w, z_top, z_bot, z_notch, y_pos, thick, mat):
            mesh = bpy.data.meshes.new(mname)
            b_obj = bpy.data.objects.new(mname, mesh)
            col.objects.link(b_obj)
            bm = bmesh.new()
            pts = [(-half_w, 0.0, z_top), (half_w, 0.0, z_top), (half_w, 0.0, z_bot),
                   (0.0, 0.0, z_notch), (-half_w, 0.0, z_bot)]
            fv = [bm.verts.new((p[0], thick * 0.5, p[2])) for p in pts]
            bv = [bm.verts.new((p[0], -thick * 0.5, p[2])) for p in pts]
            bm.faces.new(fv)
            bm.faces.new(list(reversed(bv)))
            for i in range(len(pts)):
                j = (i + 1) % len(pts)
                bm.faces.new([fv[i], fv[j], bv[j], bv[i]])
            bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
            bm.to_mesh(mesh)
            bm.free()
            b_obj.location = Vector((bx, y_pos, 0.0))
            b_obj.data.materials.append(mat)

        # Crisp white border backing + bold red/blue inner pennant
        make_banner_mesh(f"BannerTrim_{sx}", 0.30, 2.94, 0.92, 1.24, 0.19, 0.04, mats["banner_trim"])
        make_banner_mesh(f"GoalBanner_{sx}", 0.25, 2.92, 0.99, 1.29, 0.22, 0.05, mats["banner_red"])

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

    for obj in col_corner.objects:
        obj.location.x += 9.5
    for obj in col_goal.objects:
        obj.location.y -= 6.5

    bpy.ops.wm.save_as_mainfile(filepath=OUT_BLEND)
    print(f"[blender] Saved editable Blender source: {OUT_BLEND}")


if __name__ == "__main__":
    main()
