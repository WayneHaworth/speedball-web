"""Build the modular Harbor boards in Blender 5.1. Use -- --walls-only to keep the existing goal GLB."""

import sys
import math
import os
import bpy
import bmesh
from mathutils import Matrix, Vector

PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_MODELS = os.path.join(PROJECT_ROOT, "public", "assets", "models")
OUT_BLEND = os.path.join(PROJECT_ROOT, "assets_src", "harbor_wall_kit.blend")
os.makedirs(OUT_MODELS, exist_ok=True)
os.makedirs(os.path.dirname(OUT_BLEND), exist_ok=True)


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_mat(name, base_color, metallic=0.0, roughness=0.5, emission=None, emission_strength=0.0):
    mat = bpy.data.materials.new(name=name)
    if not mat.use_nodes:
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


# Coordinates are in metres: locally X runs along the boards, +Y faces
# the players and Z is height. glTF exports that to X, -Z and Y.
CORNER = 0.74
RETURN = 1.20
BAY = (42.0 - 2 * RETURN) / 3
MITER = math.tan(math.pi / 8)


def wall_finishes():
    # Linear reflectances for the coated surfaces and exposed metal.
    return {
        "shell": make_mat("Pearl enamel", (0.613, 0.514, 0.549), 0.0, 0.48),
        "skirt": make_mat("Indigo elastomer", (0.037, 0.048, 0.087), 0.0, 0.63),
        "clamp": make_mat("Marine blue lacquer", (0.029, 0.078, 0.181), 0.05, 0.47),
        "rubber": make_mat("Rubber seal", (0.006, 0.010, 0.025), 0.0, 0.76),
        "rail": make_mat("Anodised rail", (0.027, 0.044, 0.079), 0.56, 0.42),
        "socket": make_mat("Recess", (0.006, 0.005, 0.012), 0.02, 0.84),
        "liner": make_mat("Intake lip", (0.048, 0.044, 0.054), 0.21, 0.68),
        "steel": make_mat("Satin steel", (0.48, 0.54, 0.63), 0.84, 0.31),
        "light": make_mat("Coral diffuser", (0.36, 0.005, 0.012), 0.0, 0.32,
                          (1.0, 0.036, 0.060), 1.42),
    }


def make_part(col, name, verts, faces, mat):
    data = bpy.data.meshes.new(name)
    data.from_pydata(verts, [], faces)
    data.materials.append(mat)
    obj = bpy.data.objects.new(name, data)
    col.objects.link(obj)
    return obj


def solid(col, name, a, b, mat):
    """Loft two matching closed outlines."""
    n = len(a)
    faces = [list(range(n)), list(reversed(range(n, 2 * n)))]
    for i in range(n):
        j = (i + 1) % n
        faces.append([i, j, j + n, i + n])
    obj = make_part(col, name, a + b, faces, mat)
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
    bm.to_mesh(obj.data)
    bm.free()
    return obj


def finish(obj, radius, segments=3):
    # Keep the wide faces flat. Average normals only over the rounded edges.
    if radius:
        mod = obj.modifiers.new("Edge radius", "BEVEL")
        mod.width = radius
        mod.segments = segments
        mod.limit_method = "ANGLE"
        mod.angle_limit = math.radians(24)
        mod.harden_normals = True
    for p in obj.data.polygons:
        p.use_smooth = True
    normals = obj.modifiers.new("Face weighted normals", "WEIGHTED_NORMAL")
    normals.keep_sharp = True
    normals.weight = 70
    return obj


def station(col, name, x, y, angle=0):
    obj = bpy.data.objects.new(name, None)
    col.objects.link(obj)
    obj.location = (x, y, 0)
    obj.rotation_euler.z = angle
    obj.empty_display_size = 0.18
    return obj


def opening(width, height, radius):
    """Rounded, slightly tapered intake with a flatter bottom sill."""
    points = []
    for ix, iz, start in ((1, 1, 0), (-1, 1, 90), (-1, -1, 180), (1, -1, 270)):
        r = radius if iz > 0 else radius * 0.55
        cx = ix * (width / 2 - r - (0.022 if iz > 0 else 0))
        cz = 1.102 + iz * (height / 2 - r)
        for i in range(7):
            a = math.radians(start + i * 15)
            points.append((cx + r * math.cos(a), cz + r * math.sin(a)))
    return points


def cut_intake(col, shell, width, mats):
    def loop(depth, inset):
        pts = opening(width - inset * 2, 0.323 - inset * 2, 0.131 - inset)
        return [(x, depth, z) for x, z in pts]

    # Bake the difference once. No run-time CSG or black decals on the face.
    tool = solid(col, "Port cutter", loop(0.2, 0), loop(-0.33, 0), mats["shell"])
    tool.parent = shell.parent
    diff = shell.modifiers.new("Recessed port", "BOOLEAN")
    diff.operation = "DIFFERENCE"
    diff.solver = "EXACT"
    diff.object = tool
    with bpy.context.temp_override(object=shell, active_object=shell):
        bpy.ops.object.modifier_apply(modifier=diff.name)
    assert len(shell.data.vertices) > 50, "Missing port"
    bpy.data.objects.remove(tool, do_unlink=True)

    # Tapered metal throat, with a deep dark rear face and a light-catching sill.
    liner = solid(col, "Return lip", loop(-0.045, -0.002), loop(-0.245, 0.042), mats["liner"])
    liner.parent = shell.parent
    bm = bmesh.new()
    bm.from_mesh(liner.data)
    caps = [f for f in bm.faces if len(f.verts) > 4]
    bmesh.ops.delete(bm, geom=caps, context="FACES_ONLY")
    bmesh.ops.reverse_faces(bm, faces=list(bm.faces))
    bm.to_mesh(liner.data)
    bm.free()
    liner.data.materials.append(mats["socket"])
    for p in liner.data.polygons:
        p.use_smooth = True
        if p.normal.z < 0.25:
            p.material_index = 1
    backing = solid(col, "Port depth", loop(-0.227, -0.006), loop(-0.26, -0.006), mats["socket"])
    backing.parent = shell.parent


def panel(col, root, mats, left, right, *, vent=0, joints=(), miters=(0.0, 0.0),
          track=True, track_start=None):
    """A straight or mitred span. Each end is cut on the joint bisector."""
    def span(name, section, mat, bevel, ends=None):
        lo, hi = ends or (left, right)

        def edge(x, m):
            return [(x + m * y, y, z) for y, z in section]

        obj = solid(col, name, edge(lo, miters[0] if lo == left else 0),
                    edge(hi, miters[1] if hi == right else 0), mats[mat])
        obj.parent = root
        if bevel is not None:
            finish(obj, bevel, 2)
        return obj

    span("Plinth", [(-0.93, -0.02), (0.014, -0.02), (0.014, 0.085),
                    (-0.042, 0.115), (-0.042, 0.207), (-0.93, 0.207)], "rail", 0.009)
    span("Light guide", [(-0.052, 0.104), (-0.011, 0.104), (-0.011, 0.175),
                         (-0.052, 0.175)], "light", 0.005)
    span("Kick board", [(-0.93, 0.188), (-0.002, 0.188), (0.008, 0.213),
                        (-0.038, 0.747), (-0.055, 0.774), (-0.93, 0.774)], "skirt", 0.011)
    span("Shadow line", [(-0.93, 0.758), (-0.066, 0.758), (-0.066, 0.845),
                         (-0.93, 0.845)], "rubber", 0.006)
    if track:
        start = left if track_start is None else track_start
        span("Pane channel", [(-0.816, 1.85), (-0.668, 1.85), (-0.668, 1.914),
                              (-0.816, 1.914)], "rail", 0.009, (start, right))

    profile = [(-0.936, 0.799), (-0.011, 0.799), (-0.011, 1.15), (-0.015, 1.32),
               (-0.035, 1.756), (-0.071, 1.79), (-0.654, 1.876), (-0.936, 1.876)]

    # Keep one smooth surface through the bends. Carry the joint positions
    # separately so even sub-pixel panel lines can be filtered in the game.
    shell = span("Pearl fairing", profile, "shell", None)
    if vent:
        cut_intake(col, shell, vent, mats)
    finish(shell, 0.018, 3)
    if joints:
        shell["panel_joints"] = joints


def clamp(col, root, mats, width=0.495):
    def strap(name, width, profile, material, radius):
        obj = solid(col, name, [(-width / 2, y, z) for y, z in profile],
                    [(width / 2, y, z) for y, z in profile], mats[material])
        obj.parent = root
        finish(obj, radius)

    strap("Heel", width + 0.08, [(-0.97, -0.02), (0.095, -0.02), (0.095, 0.193),
                          (0.053, 0.24), (-0.97, 0.24)], "rail", 0.018)
    strap("Isolator", width + 0.028, [(-0.96, 0.16), (0.034, 0.16), (0.034, 1.796),
                              (-0.03, 1.854), (-0.95, 1.987)], "rubber", 0.018)
    strap("Bridge", width, [(-0.995, 0.17), (0.078, 0.17), (0.078, 0.92),
                            (0.048, 1.812), (-0.015, 1.877), (-0.48, 1.946),
                            (-0.60, 2.07), (-0.94, 2.07), (-0.995, 2.03)], "clamp", 0.033)
    # Cap on the glass mount with angled shoulders.
    foot = width / 2 + 0.068
    top = foot - 0.095
    cap = [(-foot, 1.899), (-top, 2.154), (top, 2.154), (foot, 1.899)]
    boss = solid(col, "Glass shoe", [(x, -0.47 - (z - 1.90) * 0.32, z) for x, z in cap],
                 [(x, -0.945, z) for x, z in cap], mats["clamp"])
    boss.parent = root
    finish(boss, 0.027)

    def rivet(y, z, r, tilt):
        # Dark countersink, concentric washer, bevel and a slightly domed satin head.
        rings = [(1.25, -0.017), (1.25, 0.002), (1.07, 0.015), (0.96, 0.016),
                 (0.96, 0.033), (0.79, 0.048), (0.54, 0.054), (0.20, 0.057)]
        steps = 24
        verts, faces = [], []
        for i, (factor, d) in enumerate(rings):
            for j in range(steps):
                a = math.tau * j / steps
                verts.append((factor * r * math.cos(a), d, factor * r * math.sin(a)))
                if i:
                    k = (i - 1) * steps + j
                    l = (i - 1) * steps + (j + 1) % steps
                    faces.append([k, k + steps, l + steps, l])
        faces.append(list(reversed(range(len(verts) - steps, len(verts)))))
        obj = make_part(col, "Fastener", verts, faces, mats["rail"])
        obj.data.materials.append(mats["steel"])
        obj.parent = root
        obj.location = (0, y, z)
        obj.rotation_euler.x = tilt
        for f in obj.data.polygons:
            if f.index >= steps * 3:
                f.material_index = 1
                f.use_smooth = True

    rivet(0.078, 0.666, 0.103, 0)
    rivet(0.055, 1.626, 0.076, 0.034)
    rivet(-0.51, 2.025, 0.072, 0.31)


def build_straight_module(mats):
    col = bpy.data.collections.new("WallStraight")
    bpy.context.scene.collection.children.link(col)
    # Edit one linked panel in Blender to update all three bays.
    for i in range(3):
        x = (i - 1) * BAY
        bay = station(col, "Side panel", x, 0)
        if i == 0:
            panel(col, bay, mats, -BAY / 2, BAY / 2, vent=4.35, joints=(-4.30, 4.30))
            template = bay
        else:
            for child in template.children:
                copy = child.copy()
                copy.parent = bay
                col.objects.link(copy)
        if i < 2:
            clamp(col, station(col, "Side clamp", x + BAY / 2, 0), mats, width=0.605)
    return col


def build_corner_module(mats):
    # Build one corner up to the arch, then mirror on export for the opposite flank.
    col = bpy.data.collections.new("WallCorner")
    bpy.context.scene.collection.children.link(col)
    pivot = CORNER / 2
    half = CORNER / math.sqrt(2)
    panel(col, station(col, "Chamfer", pivot, pivot, -math.pi / 4), mats,
          -half, half, miters=(MITER, -MITER), track=False)
    panel(col, station(col, "Side return", 0, 0, -math.pi / 2), mats,
          -RETURN, -CORNER, miters=(0, -MITER), track=False)
    # The flat corner pane spans both shoes. Seat its foot on the diagonal,
    # independently of the shallower mitres in the white fairing beneath it.
    offset = 0.74
    centre = (RETURN - offset) / 2
    length = math.sqrt(2) * (RETURN + offset)
    add_beveled_box(col, "Corner channel", (length, 0.148, 0.132),
                    (centre, centre, 1.848), mats["rail"], 0.009, 2, (0, 0, -math.pi / 4))
    clamp(col, station(col, "Side shoe", 0, RETURN, -math.pi / 2), mats)
    clamp(col, station(col, "End shoe", RETURN, 0), mats)
    join = 5.37
    mid = (join + RETURN) * 0.5
    panel(col, station(col, "End panel", mid, 0), mats,
          CORNER - mid, join - mid, vent=1.695, joints=(-1.265, 1.265),
          miters=(MITER, 0), track_start=RETURN - mid)
    clamp(col, station(col, "End clamp", join, 0), mats)
    panel(col, station(col, "Goal return", 0, 0), mats, join, 9.02, joints=(6.38,))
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


def export_boards(col, out_path):
    # Batch the evaluated parts per material for WebGPU, keeping the original
    # objects, parents, linked instances and bevel modifiers in the .blend.
    batch = bpy.data.collections.new("Export")
    bpy.context.scene.collection.children.link(batch)
    graph = bpy.context.evaluated_depsgraph_get()
    for obj in col.objects:
        if obj.type != "MESH":
            continue
        data = bpy.data.meshes.new_from_object(obj.evaluated_get(graph))
        # U is the offset from the centre of the joint pair, V is the
        # half-spacing (zero for a single joint). glTF flips V on export.
        if "panel_joints" in obj:
            joints = obj["panel_joints"]
            centre = (joints[0] + joints[-1]) / 2
            spacing = (joints[-1] - joints[0]) / 2
            uv = data.uv_layers.new(name="Panel joints")
            for loop in data.loops:
                x = data.vertices[loop.vertex_index].co.x
                uv.data[loop.index].uv = (x - centre, 1 - spacing)
        baked = bpy.data.objects.new(obj.name, data)
        batch.objects.link(baked)
        baked.matrix_world = obj.matrix_world
    bpy.ops.object.select_all(action="DESELECT")
    for item in batch.objects:
        item.select_set(True)
    bpy.context.view_layer.objects.active = batch.objects[0]
    bpy.ops.object.join()
    out = batch.objects[0]
    out.name = col.name + "Batched"
    # Bake both corners of one goal line. A negative object scale can
    # reverse front-facing shading in WebGPU, especially on the bevels.
    if col.name == "WallCorner":
        out.data.transform(out.matrix_world)
        out.matrix_world = Matrix.Identity(4)
        mirror = out.modifiers.new("Other corner", "MIRROR")
        mirror.use_mirror_merge = False
        plane = station(batch, "Mirror centre", 13.5, 0)
        mirror.mirror_object = plane
        bpy.context.view_layer.update()
        bpy.ops.object.modifier_apply(modifier=mirror.name)
        bpy.data.objects.remove(plane, do_unlink=True)
    out.data.uv_layers.active_index = 0
    export_collection_glb(batch, out_path)
    bpy.data.objects.remove(out, do_unlink=True)
    bpy.data.collections.remove(batch)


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

    finishes = wall_finishes()
    col_straight = build_straight_module(finishes)
    col_corner = build_corner_module(finishes)
    col_goal = build_goal_arch_module(mats)

    export_boards(col_straight, os.path.join(OUT_MODELS, "wall_harbor_straight.glb"))
    export_boards(col_corner, os.path.join(OUT_MODELS, "wall_harbor_corner.glb"))
    if "--walls-only" not in sys.argv:
        export_collection_glb(col_goal, os.path.join(OUT_MODELS, "goal_harbor.glb"))

    for obj in col_corner.objects:
        if obj.parent is None:
            obj.location.y += 2.5
    for obj in col_goal.objects:
        obj.location.y -= 6.5

    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=OUT_BLEND)
    print(f"[blender] Saved editable Blender source: {OUT_BLEND}")


if __name__ == "__main__":
    main()
