"""
Blender 5.1 Headless Modular Sculpting Script — Speedball 2 Sunset Harbor Sculpted Parapet Wall & Goal Kit.
Matches the chunky, outward-extruding sculpted profile of the Sunset Harbor concept art:
  - Broad 1.15m-deep beveled pearl-white parapet deck with outward flare (reads HUGE from overhead broadcast!)
  - Sloped cobalt-navy armored lower fairing + recessed bottom coral-red LED channel
  - Deeply carved beveled horizontal intake slot
  - Sculpted wrapping navy clamp ribs hugging the front face AND sweeping across the wide top ledge
  - Sleek 18-degree outward-angled translucent cyan energy glass rising from the outer rim with bright cyan edge glow!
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
        "plinth": make_mat("HarborPlinth", (0.07, 0.09, 0.13), metallic=0.55, roughness=0.55),
        "navy": make_mat("HarborNavy", (0.09, 0.21, 0.42), metallic=0.38, roughness=0.40),
        "white": make_mat("HarborWhite", (0.82, 0.84, 0.89), metallic=0.06, roughness=0.40),
        "white_shadow": make_mat("HarborWhiteTrim", (0.64, 0.68, 0.76), metallic=0.14, roughness=0.46),
        "slot_dark": make_mat("HarborSlotDark", (0.03, 0.04, 0.07), metallic=0.45, roughness=0.68),
        "bolt": make_mat("HarborBoltSilver", (0.72, 0.78, 0.86), metallic=0.88, roughness=0.24),
        "red_led": make_mat("HarborRedLED", (1.0, 0.16, 0.22), metallic=0.0, roughness=0.2,
                            emission=(1.0, 0.20, 0.28), emission_strength=2.8),
        "glass": make_mat("HarborCyanGlass", (0.30, 0.80, 1.0), metallic=0.14, roughness=0.06,
                          emission=(0.14, 0.58, 0.90), emission_strength=0.48, alpha=0.20),
        "glass_rim": make_mat("HarborGlassRim", (0.52, 0.95, 1.0), metallic=0.0, roughness=0.12,
                              emission=(0.50, 0.95, 1.0), emission_strength=2.8),
        "shutter_red": make_mat("HarborGoalBack", (0.28, 0.05, 0.08), metallic=0.35, roughness=0.55),
        "banner_red": make_mat("HarborBanner", (0.74, 0.12, 0.17), metallic=0.05, roughness=0.60),
    }


def add_extruded_profile_along_x(col, name, length_x, profile_yz, location, rot_z, mat, bevel_width=0.035, segments=3):
    """
    Creates a rich sculpted 3D parapet beam by extruding a closed 2D cross-section (Y, Z)
    along local X in [-length_x/2, +length_x/2] with smooth bevels!
    Convention: pitch interior is +Y (Y=0 is pitch edge), outward behind wall is -Y!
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


def add_beveled_box(collection, name, size, location, mat, bevel_width=0.028, segments=3, rot_euler=(0.0, 0.0, 0.0)):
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


def add_bolt(collection, name, location, rot_euler, mat, radius=0.036, depth=0.028):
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
        radius2=radius * 0.80,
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


def add_angled_cyan_glass(col, name, width, height, flare_angle_rad, location, rot_z, mats):
    """
    Sleek outward-flared (18-deg lean away from pitch!) translucent cyan energy glass pane
    with chamfered top corners & glowing cyan edge trim — matching Sunset Harbor's sweeping glass!
    """
    hw = width * 0.5
    ch = 0.24
    thickness = 0.045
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
    col.objects.link(obj)

    bm = bmesh.new()
    # Apply outward lean: as local Z rises, Y shifts toward -Y (outward away from pitch!)
    sin_a = math.sin(flare_angle_rad)
    cos_a = math.cos(flare_angle_rad)
    fv = [bm.verts.new((x, -z * sin_a + thickness * 0.5 * cos_a, z * cos_a + thickness * 0.5 * sin_a)) for (x, z) in pts_2d]
    bv = [bm.verts.new((x, -z * sin_a - thickness * 0.5 * cos_a, z * cos_a - thickness * 0.5 * sin_a)) for (x, z) in pts_2d]
    bm.faces.new(fv)
    bm.faces.new(list(reversed(bv)))
    n = len(pts_2d)
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new([fv[i], fv[j], bv[j], bv[i]])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()

    obj.location = Vector(location)
    obj.rotation_euler = (0.0, 0.0, rot_z)
    obj.data.materials.append(mats["glass"])

    # Glowing cyan top + chamfered edge trim following the exact outward flare!
    rim_2d = [
        (-hw, 0.02),
        (-hw, height - ch),
        (-hw + ch, height),
        (hw - ch, height),
        (hw, height - ch),
        (hw, 0.02),
    ]
    curve_data = bpy.data.curves.new(name + "_RimCurve", type="CURVE")
    curve_data.dimensions = "3D"
    curve_data.bevel_depth = 0.022
    curve_data.bevel_resolution = 2
    sp = curve_data.splines.new("POLY")
    sp.points.add(len(rim_2d) - 1)
    for idx, (x, z) in enumerate(rim_2d):
        sp.points[idx].co = (x, -z * sin_a, z * cos_a, 1.0)
    tmp_obj = bpy.data.objects.new(name + "_RimTmp", curve_data)
    col.objects.link(tmp_obj)
    deps = bpy.context.evaluated_depsgraph_get()
    rim_mesh = bpy.data.meshes.new_from_object(tmp_obj.evaluated_get(deps))
    rim_obj = bpy.data.objects.new(name + "_RimMesh", rim_mesh)
    col.objects.link(rim_obj)
    rim_obj.location = Vector(location)
    rim_obj.rotation_euler = (0.0, 0.0, rot_z)
    rim_obj.data.materials.clear()
    rim_obj.data.materials.append(mats["glass_rim"])
    bpy.data.objects.remove(tmp_obj, do_unlink=True)
    bpy.data.curves.remove(curve_data)


def add_sculpted_bay(col, prefix, bay_w, cx, fy, rot_z, mats):
    """
    Sculpts one wide 4.5m outward-extruding futuristic stadium parapet bay:
    - Recessed dark kick plinth + glowing red bottom strip
    - Inward-sloped dark-navy armored lower bumper
    - Thick outward-flared pearl-white upper parapet with BROAD 1.15m top ledge!
    - Carved pill intake slot + outward-angled glowing cyan energy glass on the back rim!
    """
    c = math.cos(rot_z)
    s = math.sin(rot_z)

    def xform(lx, ly, lz):
        return (cx + lx * c - ly * s, fy + lx * s + ly * c, lz)

    # 1. Dark recessed base plinth (Y: -0.02 .. -1.10, Z: 0 .. 0.16)
    add_extruded_profile_along_x(
        col, f"{prefix}_Plinth", bay_w,
        [(-0.04, 0.0), (-1.12, 0.0), (-1.12, 0.16), (-0.04, 0.16)],
        xform(0, 0, 0), rot_z, mats["plinth"], bevel_width=0.018, segments=2,
    )

    # 2. Recessed glowing coral-red bottom LED accent bar (tucked right above floor!)
    add_beveled_box(
        col, f"{prefix}_RedLED", (bay_w - 0.14, 0.06, 0.065),
        xform(0, -0.03, 0.11), mats["red_led"], bevel_width=0.01, segments=1, rot_euler=(0, 0, rot_z),
    )

    # 3. Sloped cobalt-navy lower armored fairing (flares outward as it rises: Y 0.0 -> -0.10!)
    navy_profile = [
        (0.02, 0.15),
        (-1.14, 0.15),
        (-1.14, 0.50),
        (-0.10, 0.50),
        (0.02, 0.22),
    ]
    add_extruded_profile_along_x(
        col, f"{prefix}_NavyBase", bay_w - 0.02, navy_profile,
        xform(0, 0, 0), rot_z, mats["navy"], bevel_width=0.030, segments=3,
    )

    # 4. HERO SCULPTED PEARL-WHITE OUTWARD-EXTRUDING PARAPET BLOCK!
    # Notice the sculpted bevelled overhang + BROAD 1.15m top shelf visible from overhead camera!
    white_profile = [
        (-0.08, 0.48),  # meets top of navy fairing
        (-1.16, 0.48),  # deep back wall
        (-1.16, 1.38),  # raised outer glass-seat lip
        (-0.82, 1.38),  # outer shelf plateau
        (-0.26, 1.30),  # broad sloped top parapet table ledge!
        (0.00, 1.12),   # crisp chamfered front shoulder catching warm dusk light!
        (0.04, 0.68),   # bold proud front bumper cheek
    ]
    add_extruded_profile_along_x(
        col, f"{prefix}_WhiteParapet", bay_w - 0.02, white_profile,
        xform(0, 0, 0), rot_z, mats["white"], bevel_width=0.048, segments=4,
    )

    # 5. Deeply recessed beveled horizontal slot on the sloped white front face
    slot_w = min(2.05, bay_w * 0.46)
    add_beveled_box(
        col, f"{prefix}_SlotRim", (slot_w + 0.10, 0.12, 0.20),
        xform(0, 0.00, 0.86), mats["plinth"], bevel_width=0.036, segments=3, rot_euler=(0.14, 0, rot_z),
    )
    add_beveled_box(
        col, f"{prefix}_SlotCore", (slot_w, 0.08, 0.13),
        xform(0, 0.025, 0.86), mats["slot_dark"], bevel_width=0.024, segments=2, rot_euler=(0.14, 0, rot_z),
    )

    # 6. Dark recessed shadow channel along the top shelf where the angled glass emerges
    add_beveled_box(
        col, f"{prefix}_GlassChannel", (bay_w - 0.28, 0.16, 0.10),
        xform(0, -0.84, 1.38), mats["navy"], bevel_width=0.02, segments=2, rot_euler=(0, 0, rot_z),
    )

    # 7. Sleek 18-DEGREE OUTWARD-FLARED glowing cyan glass rising from the outer back rim!
    add_angled_cyan_glass(
        col, f"{prefix}_Glass",
        width=bay_w - 0.34,
        height=1.18,
        flare_angle_rad=math.radians(18.0),
        location=xform(0, -0.86, 1.38),
        rot_z=rot_z,
        mats=mats,
    )


def add_wrapping_clamp_rib(col, prefix, x, y, rot_z, mats, width=0.38):
    """
    Sculpted deep cobalt-navy structural clamp rib wrapping cleanly up the front bumper,
    sweeping all the way across the broad 1.15m white parapet shelf, and flaring up to grip the glass!
    """
    rib_profile = [
        (0.11, 0.06),   # proud front foot
        (-1.22, 0.06),  # rear base
        (-1.24, 1.56),  # tall outer glass clamp crest
        (-0.80, 1.56),  # glass saddle top
        (-0.22, 1.44),  # sweeping bevel across top white ledge!
        (0.08, 1.20),   # bold front shoulder
        (0.12, 0.66),   # muscular front cheek
    ]
    add_extruded_profile_along_x(
        col, f"{prefix}_Rib", width, rib_profile,
        (x, y, 0.0), rot_z, mats["navy"], bevel_width=0.042, segments=3,
    )

    # 4 crisp brushed-silver bolts: 2 on front cheek + 2 on broad top shelf!
    c = math.cos(rot_z)
    s = math.sin(rot_z)

    def xform(lx, ly, lz):
        return (x + lx * c - ly * s, y + lx * s + ly * c, lz)

    for idx, (by, bz, pitch) in enumerate([
        (0.115, 0.36, -math.pi * 0.5),
        (0.115, 0.92, -math.pi * 0.5 + 0.14),
        (-0.36, 1.47, 0.18),
        (-0.74, 1.54, 0.05),
    ]):
        bx, by_w, bz_w = xform(0.0, by, bz)
        add_bolt(col, f"{prefix}_Bolt{idx}", (bx, by_w, bz_w), (pitch, 0.0, rot_z), mats["bolt"])


def build_straight_module(mats):
    col = bpy.data.collections.new("WallStraight")
    bpy.context.scene.collection.children.link(col)

    # Exact 4.50m single long sculpted outward-extruding parapet bay
    add_sculpted_bay(col, "WideBay", 4.50, 0.0, 0.0, 0.0, mats)

    # Wrapping bolted navy clamp ribs at both joints
    add_wrapping_clamp_rib(col, "ClampL", -2.14, 0.0, 0.0, mats, width=0.26)
    add_wrapping_clamp_rib(col, "ClampR", 2.14, 0.0, 0.0, mats, width=0.26)
    return col


def build_corner_module(mats):
    col = bpy.data.collections.new("WallCorner")
    bpy.context.scene.collection.children.link(col)

    # Exact 90-deg sculpted L-corner with full 4.50m parapet leg each way + thick corner turret clamp!
    add_sculpted_bay(col, "CornerLegA", 4.50, 2.25, 0.0, 0.0, mats)
    add_sculpted_bay(col, "CornerLegB", 4.50, 0.0, 2.25, -math.pi * 0.5, mats)

    # Thick corner miter fill block so the broad 1.15m outer shelf has ZERO notch gap at the outer corner!
    add_beveled_box(col, "CornerOuterFillWhite", (1.22, 1.22, 0.92), (-0.58, -0.58, 0.92),
                    mats["white"], bevel_width=0.05, segments=3)
    add_beveled_box(col, "CornerOuterFillNavy", (1.24, 1.24, 0.48), (-0.58, -0.58, 0.24),
                    mats["navy"], bevel_width=0.04, segments=3)

    add_wrapping_clamp_rib(col, "CornerClamp", 0.0, 0.0, -math.pi * 0.25, mats, width=0.52)
    add_wrapping_clamp_rib(col, "CornerEndA", 4.39, 0.0, 0.0, mats, width=0.26)
    add_wrapping_clamp_rib(col, "CornerEndB", 0.0, 4.39, -math.pi * 0.5, mats, width=0.26)
    return col


def build_goal_arch_module(mats):
    """Chunky rounded pearl-white Sunset Harbor Goal Arch + recessed crimson shutter + hanging banners!"""
    col = bpy.data.collections.new("GoalHarbor")
    bpy.context.scene.collection.children.link(col)

    gw = 3.40
    gh = 3.20
    gd = 2.80

    curve = bpy.data.curves.new("GoalArchCurve", type="CURVE")
    curve.dimensions = "2D"
    curve.fill_mode = "BOTH"
    curve.extrude = 0.62
    curve.bevel_depth = 0.16
    curve.bevel_resolution = 4

    def add_rounded_rect_spline(c_data, half_w, top_h, corner_r):
        sp = c_data.splines.new("POLY")
        pts = [(-half_w, 0.0)]
        steps = 10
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

    add_rounded_rect_spline(curve, gw + 0.68, gh + 0.62, 0.84)
    add_rounded_rect_spline(curve, gw, gh, 0.36)

    arch_curve_obj = bpy.data.objects.new("GoalArchTmp", curve)
    col.objects.link(arch_curve_obj)
    arch_curve_obj.rotation_euler = (math.pi * 0.5, 0.0, 0.0)
    arch_curve_obj.location = Vector((0.0, -0.62, 0.0))

    deps = bpy.context.evaluated_depsgraph_get()
    arch_mesh = bpy.data.meshes.new_from_object(arch_curve_obj.evaluated_get(deps))
    arch_obj = bpy.data.objects.new("GoalArchWhite", arch_mesh)
    col.objects.link(arch_obj)
    arch_obj.rotation_euler = (math.pi * 0.5, 0.0, 0.0)
    arch_obj.location = Vector((0.0, -0.62, 0.0))
    arch_obj.data.materials.clear()
    arch_obj.data.materials.append(mats["white"])
    for poly in arch_obj.data.polygons:
        poly.use_smooth = True
    bpy.data.objects.remove(arch_curve_obj, do_unlink=True)
    bpy.data.curves.remove(curve)

    for sx in (-1.0, 1.0):
        add_beveled_box(col, f"GoalBoot_{sx}", (0.86, 1.35, 0.44), (sx * (gw + 0.36), -0.62, 0.22),
                        mats["navy"], bevel_width=0.045, segments=3)
        add_beveled_box(col, f"GoalSide_{sx}", (0.38, gd, gh + 0.25), (sx * (gw + 0.22), -gd * 0.5, (gh + 0.25) * 0.5),
                        mats["plinth"], bevel_width=0.04, segments=2)

    add_beveled_box(col, "GoalRoof", (gw * 2 + 0.9, gd, 0.38), (0.0, -gd * 0.5, gh + 0.20),
                    mats["plinth"], bevel_width=0.04, segments=2)
    add_beveled_box(col, "GoalBackSolid", (gw * 2 + 0.2, 0.28, gh), (0.0, -gd + 0.14, gh * 0.5),
                    mats["shutter_red"], bevel_width=0.02, segments=1)
    for k in range(9):
        sz = 0.22 + k * ((gh - 0.38) / 8.0)
        add_beveled_box(col, f"GoalSlat_{k}", (gw * 2 - 0.1, 0.12, 0.14), (0.0, -gd + 0.30, sz),
                        mats["shutter_red"], bevel_width=0.018, segments=1)

    add_beveled_box(col, "GoalInnerTopLED", (gw * 2 - 0.4, 0.10, 0.08), (0.0, -0.18, gh - 0.06),
                    mats["red_led"], bevel_width=0.015, segments=1)
    add_beveled_box(col, "GoalFloorLED", (gw * 2, 0.16, 0.05), (0.0, -0.05, 0.025),
                    mats["red_led"], bevel_width=0.01, segments=1)

    for sx in (-1.0, 1.0):
        bx = sx * (gw + 0.78)
        mesh = bpy.data.meshes.new(f"BannerMesh_{sx}")
        b_obj = bpy.data.objects.new(f"GoalBanner_{sx}", mesh)
        col.objects.link(b_obj)
        bm = bmesh.new()
        w = 0.30
        pts = [(-w, 0.0, 2.75), (w, 0.0, 2.75), (w, 0.0, 0.85), (0.0, 0.0, 1.18), (-w, 0.0, 0.85)]
        fv = [bm.verts.new((p[0], 0.045, p[2])) for p in pts]
        bv = [bm.verts.new((p[0], -0.045, p[2])) for p in pts]
        bm.faces.new(fv)
        bm.faces.new(list(reversed(bv)))
        for i in range(len(pts)):
            j = (i + 1) % len(pts)
            bm.faces.new([fv[i], fv[j], bv[j], bv[i]])
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.to_mesh(mesh)
        bm.free()
        b_obj.location = Vector((bx, 0.10, 0.0))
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

    for obj in col_corner.objects:
        obj.location.x += 6.5
    for obj in col_goal.objects:
        obj.location.y -= 6.5

    bpy.ops.wm.save_as_mainfile(filepath=OUT_BLEND)
    print(f"[blender] Saved editable Blender source: {OUT_BLEND}")


if __name__ == "__main__":
    main()
