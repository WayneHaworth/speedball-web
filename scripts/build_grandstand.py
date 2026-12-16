"""Harbor grandstand kit. Run blender -b --factory-startup -P scripts/build_grandstand.py.

Local X runs along a section, Y out from the boards, Z up. Three mitred
sections cover all eight faces of the bowl. The exported seat rows drive
instances of a single shell. The Blender layout keeps the instances linked.
"""
from math import cos, sin, radians, tan, pi, sqrt, exp
from pathlib import Path
import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree

ROOT = Path(__file__).resolve().parents[1]
bpy.ops.wm.read_factory_settings(use_empty=True)
SCENE = bpy.context.scene
HALF_W, HALF_L = 13.5, 21.0
CUT = 2.85
SPLAY = tan(pi / 8)
ROW = 0.90
RISE = 0.56
FRONT = 1.96
BASE = 1.90
ROWS = 6
LANDING = BASE + ROWS * RISE
REAR = FRONT + ROWS * ROW
AISLE = 0.93


def rgb(code):
    return tuple(((int(code[i:i+2], 16) / 255 + 0.055) / 1.055) ** 2.4 for i in (0, 2, 4))


def tint(c, k):
    return tuple(v * k for v in c)


def material(name, rough, metal=0.0, emission=0.0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    tree = mat.node_tree
    shader = tree.nodes.get("Principled BSDF")
    shader.inputs["Roughness"].default_value = rough
    shader.inputs["Metallic"].default_value = metal
    shader.inputs["Base Color"].default_value = (1, 1, 1, 1)
    # The glTF exporter packs baked colours separately from the PBR finish.
    if emission:
        shader.inputs["Emission Color"].default_value = (1, 1, 1, 1)
        shader.inputs["Emission Strength"].default_value = emission
    mat.use_backface_culling = True
    return mat


CONCRETE = material("Cast concrete", 0.79)
METAL = material("Truss steel", 0.51, 0.43)
BAND = material("Fascia", 0.43, 0.15)
SEAT = material("Moulded seat", 0.52)
LIGHT = material("Light lenses", 0.25, emission=1)
HALO = material("Light falloff", 1.0)
BLACK, STEEL, EDGE = map(rgb, ("0d1421", "39465d", "576885"))
SLAB, NOSING, STEP = map(rgb, ("34435d", "536580", "596884"))
WARM, ICE = rgb("ffdfb4"), rgb("edf0ff")
UV = [(0, 0), (1, 0), (1, 1), (0, 1)]


class Batch:
    """Flat faces with shared position indices and per-corner light bakes."""
    def __init__(self):
        self.dz = 0
        self.positions = {}
        self.faces = []
        self.materials = []
        self.indices = []
        self.colours = []
        self.uv = []

    def face(self, pts, c, mat=CONCRETE, uv=None):
        if mat not in self.materials:
            self.materials.append(mat)
        self.indices.append(self.materials.index(mat))
        self.faces.append([self.positions.setdefault((p[0],p[1],p[2]+self.dz), len(self.positions)) for p in pts])
        colours = [c] * len(pts) if isinstance(c, tuple) else c
        self.colours.extend((*col, 1) for col in colours)
        self.uv.extend(uv or [(0, 0)] * len(pts))

    def box(self, x, y, z, w, d, h, c, mat=CONCRETE, axes=None):
        a, b, f = axes or (Vector((1, 0, 0)), Vector((0, 1, 0)), Vector((0, 0, 1)))
        mid = Vector((x, y, z))
        points = [mid + a*(i*w/2) + b*(j*d/2) + f*(k*h/2)
                  for k in (-1, 1) for i, j in ((-1,-1), (1,-1), (1,1), (-1,1))]
        for ids, factor in (((0,3,2,1), .56), ((4,5,6,7), 1.12),
                            ((0,1,5,4), 1), ((1,2,6,5), .86),
                            ((2,3,7,6), .74), ((3,0,4,7), .86)):
            self.face([points[i] for i in ids], tint(c, factor), mat)

    def beam(self, start, end, w, d, c):
        delta = Vector(end) - Vector(start)
        axis = delta.normalized()
        across = Vector((0, 1, 0)).cross(axis)
        if across.length < .01:
            across = Vector((1, 0, 0))
        across.normalize()
        mid = (Vector(start) + Vector(end)) * .5
        self.box(*mid, w, d, delta.length, c, METAL, (across, axis.cross(across), axis))

    def finish(self, name):
        data = bpy.data.meshes.new(name)
        data.from_pydata(list(self.positions), [], self.faces)
        for m in self.materials:
            data.materials.append(m)
        data.polygons.foreach_set("material_index", self.indices)
        layer = data.color_attributes.new(name="Bake", type="BYTE_COLOR", domain="CORNER")
        layer.data.foreach_set("color", [n for c in self.colours for n in c])
        data.color_attributes.active_color = layer
        uv = data.uv_layers.new(name="Panel")
        uv.data.foreach_set("uv", [n for pair in self.uv for n in pair])
        assert not data.validate(), name
        data.update()
        obj = bpy.data.objects.new(name, data)
        SCENE.collection.objects.link(obj)
        return obj


def panel(b, x, y, z, w, h, c, mat, tilt=0, bevel=0):
    """A pitch-facing panel. Positive tilt aims down into the arena."""
    r = radians(tilt)
    def p(u, v):
        return (x+u, y-v*sin(r), z+v*cos(r))

    if bevel:
        a, t, f = w/2, h/2, bevel
        corners = [(-a+f,-t), (a-f,-t), (a,-t+f), (a,t-f),
                   (a-f,t), (-a+f,t), (-a,t-f), (-a,-t+f)]
    else:
        corners = [(-w/2,-h/2), (w/2,-h/2), (w/2,h/2), (-w/2,h/2)]
    b.face([p(u,v) for u,v in corners], c, mat, [(u/w+.5, v/h+.5) for u,v in corners])


def lamp(b, x, y, z, w, h, power=1):
    b.box(x, y+.012, z, w+.094, .06, h+.068, BLACK, METAL)
    panel(b, x, y-.02, z, w, h, WARM, LIGHT, bevel=.019)
    panel(b, x, y-.028, z, w*2.88, h*7.75, tint(WARM, .39*power), HALO)


def chair():
    b = Batch()
    # Continuous rolled seat pan and contoured back, with raised side wings.
    cross = [(-.275,.34,.41), (-.306,.392,1), (-.26,.424,.9), (.065,.399,.32),
             (.127,.468,.26), (.173,.806,.9), (.186,.866,1), (.238,.862,.78),
             (.253,.813,.54), (.20,.398,.28), (.13,.32,.18)]
    def pt(i, u):
        d, h, _ = cross[i]
        side = abs(u) > .8
        return (.270*u, d-(.064 if side and i >= 4 else 0),
                h+((.03 if i < 5 else -.033) if side else 0))
    def col(i, u):
        return tint(rgb("ecf1ff"), cross[i][2]*(.7 if abs(u) > .8 else 1))
    for u,v in ((-1,-.71),(-.71,.71),(.71,1)):
        for i in range(len(cross)):
            j = (i+1) % len(cross)
            b.face([pt(i,u), pt(i,v), pt(j,v), pt(j,u)],
                   [col(i,u),col(i,v),col(j,v),col(j,u)], SEAT)
    for side in (-1,1):
        cap = [pt(i,side) for i in range(len(cross))]
        b.face(cap if side < 0 else cap[::-1], rgb("8892ad"), SEAT)
    # Shallow recessed grip below the top lip.
    panel(b,0,.160,.768,.185,.045,rgb("5b6072"),SEAT,-8,.016)
    b.box(0,.06,.155,.125,.16,.34,rgb("313949"), SEAT)
    b.box(0,.06,.018,.21,.24,.035,rgb("3d465d"), SEAT)
    return b.finish("Seat")


def span(b, left, right, profile, mat=CONCRETE, caps=False):
    """Sweep a lit section along the row. The ends can follow either mitre."""
    def edge(fn):
        return [(fn(d) if callable(fn) else fn, d, z) for d,z,c in profile]
    a, f = edge(left), edge(right)
    for i in range(1,len(profile)):
        prev, curr = profile[i-1][2], profile[i][2]
        b.face([a[i-1], f[i-1], f[i], a[i]], [prev,prev,curr,curr], mat)
    if caps:
        for points in (a,f):
            points.append((*points[-1][:2], points[0][2]))
        b.face(a, tint(profile[0][2],.8), mat)
        b.face(f[::-1], tint(profile[0][2],.8), mat)


def tread(b, lo, hi, y, z, depth, rise, aisle=False):
    face = STEP if aisle else SLAB
    edge = rgb("8896b2") if aisle else NOSING
    c = tint(face,.44)
    # Light trapped under the lip and at the foot of the next riser.
    profile = [(y,z-rise,c), (y,z-rise+.062,face), (y,z-.068,tint(face,.78)),
               (y-.018,z-.047,edge), (y-.018,z-.016,edge), (y+.003,z,edge),
               (y+.09,z,face), (y+depth,z,c)]
    if not aisle:
        # Contact shadow beneath the row of seat pans.
        profile[-1:-1] = [(y+.23,z,tint(face,.52)),(y+.52,z,tint(face,.29))]
    span(b,lo,hi,profile,caps=True)


def stairs(b,x):
    for i in range(ROWS*2):
        y = FRONT + i*ROW/2
        z = BASE + (i+1)*RISE/2
        tread(b, x-AISLE, x+AISLE, y,z, ROW/2, RISE/2, True)
        lamp(b, x, y-.016, z-.139, .72,.091,1.45)
        # Short kerbs flank each stair and meet the edge of the terraces.
        for s in (-1,1):
            b.box(x+s*(AISLE-.062), y+.222, z+.058, .122,.45,.15, NOSING)
    for s in (-1,1):
        u=x+s*(AISLE-.062)
        b.beam((u,FRONT,BASE+.327),(u,REAR,LANDING+.327),.115,.205,STEEL)
        b.beam((u,FRONT,BASE+.431),(u,REAR,LANDING+.431),.128,.043,EDGE)


def lower(b,half,aisles,goal,rows):
    outer = lambda d: half + SPLAY*d
    left = lambda d: -outer(d)
    blocks = [(left,aisles[0]-AISLE), (aisles[-1]+AISLE,outer)]
    if not goal:
        blocks.extend((a+AISLE,t-AISLE) for a,t in zip(aisles,aisles[1:]))
    toe = [(FRONT,-.45,BLACK),(FRONT,BASE,tint(SLAB,.63))]
    if goal:
        span(b,left,-4.57,toe)
        span(b,4.57,outer,toe)
    else:
        span(b,left,outer,toe)
    for x in aisles:
        stairs(b,x)
    for i in range(ROWS):
        y, z = FRONT+i*ROW, BASE+(i+1)*RISE
        for lo,hi in blocks:
            tread(b,lo,hi,y,z,ROW,RISE)
            a = lo(y+.23) if callable(lo) else lo
            f = hi(y+.23) if callable(hi) else hi
            row(rows,a,f,y+.46,z)
    if goal:
        # Recess for the back of the existing, deeper goal cabinet.
        width = 2*(aisles[-1]-AISLE)
        b.box(0,5.54,2.57,width,3.59,5.34,STEEL,METAL)
        for i in range(7):
            b.box(0,3.689,4.20+i*.118,width-.46,.16,.085,BLACK,METAL)
        for side in (-1,1):
            b.box(side*(width/2-.15),3.62,2.58,.3,.42,5.35,EDGE,METAL)
            lamp(b,side*3.82,3.57,4.94,.86,.077)
        b.box(0,3.52,5.17,width,.72,.18,STEEL,METAL)
        b.box(0,5.22,5.21,width,3.25,.10,SLAB)
    span(b,left,outer,[(REAR,LANDING,SLAB),(REAR+1.95,LANDING,tint(STEEL,.45))])


def row(rows, lo, hi, y, z):
    count = int((hi-lo-.06)/.59)
    if count:
        rows.extend([(lo+hi)/2,y,z,count])

def gallery(b, half, aisles, upper, rows):
    out = lambda d: half + d*SPLAY
    left = lambda d: -out(d)
    front = 4.78
    width = out(front)
    # Recessed portals at the top of each aisle.
    deep = rgb("141d2f")
    span(b,left,out,[(9.22,5.65,BLACK),(9.22,8.18,deep)])
    cuts = [-out(8.13),*aisles,out(8.13)]
    for a,d in zip(cuts,cuts[1:]):
        x=(a+d)/2
        w=d-a
        if w > 3.9:
            b.box(x,8.49,6.79,w-3.3,.55,2.15,STEEL)
            b.box(x,8.185,7.74,w-3.42,.09,.07,EDGE,METAL)
            for u in (-1,1):
                b.box(x+u*(w-3.22)/2,8.25,6.79,.17,.60,2.15,EDGE,METAL)
    for x in aisles:
        for u in (-1,1):
            b.box(x+u*1.29,8.08,6.85,.27,1.65,2.23,STEEL)
        b.box(x,7.77,7.81,2.4,1.1,.16,STEEL,METAL)
        b.box(x,7.245,7.68,1.46,.11,.165,BLACK,METAL)
        for side in (-1,1):
            b.box(x+side*1.10,7.38,6.78,.095,.22,2.04,NOSING,METAL)
        lamp(b,x,7.18,7.67,1.02,.095)
    # The underside climbs over the stairs to leave headroom on the landing.
    span(b,left,out,[(9.23,7.97,deep),(7.26,7.97,STEEL),(front,6.81,BLACK),
                     (front,8.14,BLACK),(9.23,8.14,SLAB)],METAL)
    for z in (6.86,8.115):
        span(b,left,out,[(front-.08,z-.048,BLACK),(front-.08,z+.027,EDGE),
                         (front+.02,z+.048,STEEL)],METAL)
    for i in range(upper):
        x0,x1 = (width*(2*j/upper-1) for j in (i,i+1))
        a,d = x0+.014,x1-.014
        y=front-.056
        # Each panel gets a full independent UV rectangle, reading left to right.
        b.face([(a,y,6.89),(d,y,6.89),(d,y,8.08),(a,y,8.08)],
               [rgb("143276"),rgb("163881"),rgb("2144a2"),rgb("204095")],BAND,UV)
        mid = (a+d)/2
        lamp(b,mid,5.13,6.68,.74,.095,.82)
        b.box(mid,5.24,6.77,min(1.45,d-a-.3),.23,.17,BLACK,METAL)
    # Two additional rows and a slim front guard on the upper deck.
    for i in range(2):
        y = 5.55+i*ROW
        z = 8.14+(i+1)*.47
        tread(b,left,out,y,z,ROW,.47)
        row(rows,-out(y)+.2,out(y)-.2,y+.45,z)
    span(b,left,out,[(7.35,9.08,BLACK),(9.4,9.08,STEEL)])
    span(b,left,out,[(4.94,8.30,BLACK),(4.94,8.37,EDGE),(5.0,8.38,STEEL)],METAL)
    for i in range(upper*2):
        pos=width*(i/upper-1)
        b.box(pos,4.98,8.22,.05,.06,.27,STEEL,METAL)


def roof(b,half,n):
    edge = lambda d: half+d*SPLAY
    left = lambda d: -edge(d)
    # The rear enclosure and roof lining end outside the camera aperture.
    span(b,left,edge,[(9.34,7.98,BLACK),(9.34,9.7,rgb("20293e")),(9.34,12.4,BLACK),
                      (9.34,15.3,STEEL),(0,15.3,BLACK)],METAL)
    deep=rgb("26324a")
    for i in range(n):
        x=edge(7.81)*(2*i/n-1)
        b.box(x,7.81,11.37,.33,.31,6.83,STEEL,METAL)
        for y in (7.61,8.01):
            b.box(x,y,11.37,.54,.1,6.83,EDGE,METAL)
        b.beam((x,7.8,10.2),(x,4.9,13.7),.19,.26,STEEL)
        b.beam((x,7.8,14.7),(x*.76,.1,12.2),.29,.19,STEEL)
        b.beam((x,7.8,14.83),(x*.76,.1,14.83),.27,.22,STEEL)
        b.box(x,7.61,9.28,.69,.56,.17,deep,METAL)
        lx = edge(8.92)*(2*(i+.5)/n-1)
        b.box(lx,9.095,10.52,1.46,.52,.27,deep,METAL)
        lamp(b,lx,8.80,10.54,.82,.092,.85)
        # A web hanger ties the top chord to each radial roof beam.
        b.beam((x*.76,.1,12.82),(x*.76,.1,15.12),.14,.18,STEEL)
        b.beam((x*.76,.1,12.92),(x*.87,3.85,14.81),.14,.18,STEEL)
        b.beam((x*.76,.1,10.95),(x,7.8,13.67),.15,.15,deep)
    for z in (10.83,12.44,14.58):
        span(b,left,edge,[(8.99,z-.103,BLACK),(8.76,z-.103,deep),
                          (8.76,z+.092,STEEL),(9.26,z+.092,EDGE)],METAL)
    # Double chords with a triangulated web and bolted gusset plates.
    for y in (.12,1.28):
        for z in (10.96,12.85):
            span(b,left,edge,[(y+.17,z-.147,BLACK),(y-.155,z-.147,STEEL),
                 (y-.155,z-.09,EDGE),(y-.054,z-.083,deep),(y-.054,z+.09,STEEL),
                 (y-.155,z+.09,STEEL),(y-.155,z+.147,EDGE),(y+.17,z+.147,STEEL)],METAL)
        w=edge(y)
        for i in range(2*n):
            a,d = (w*(j/n-1) for j in (i,i+1))
            c=(a+d)/2
            b.beam((a,y,11.03),(c,y,12.8),.205,.195,STEEL)
            b.beam((c,y,12.8),(d,y,11.03),.205,.195,STEEL)
            b.box(a,y,11.88,.17,.19,1.83,EDGE,METAL)
            if y < 1:
                b.box(a,y-.127,11.02,.405,.095,.38,STEEL,METAL)
                for s in (-1,1):
                    b.box(a+s*.114,y-.187,11.08,.064,.04,.064,NOSING,METAL)
                b.beam((a,.1,11.02),(a,1.3,11.02),.13,.15,STEEL)
    span(b,left,edge,[(0,14.73,deep),(0,15.32,BLACK)],METAL)
    for depth in (2.3,4.6,6.9):
        span(b,left,edge,[(depth+.12,15.31,deep),(depth+.12,14.86,deep),
                          (depth,14.86,STEEL),(depth,15.31,deep)],METAL)


def rig(b,x,y,z,tilt):
    r = radians(tilt)
    X = Vector((1,0,0))
    Y = Vector((0,cos(r),sin(r)))
    Z = Vector((0,-sin(r),cos(r)))
    def pt(a,d,h):
        return Vector((x,y,z))+X*a+Y*d+Z*h

    def box(a,d,h,w,depth,height,c):
        b.box(*pt(a,d,h),w,depth,height,c,METAL,(X,Y,Z))

    # Suspension yoke, side cheeks and ventilated luminaire casting.
    for s in (-1,1):
        a=x+s*1.16
        b.beam((a,y+.12,z+.02),(a,.64,11.08),.11,.13,EDGE)
        b.box(a,.64,10.955,.27,1.41,.125,STEEL,METAL)
        box(s*1.8,0,0,.125,.52,.58,EDGE)
    box(0,.145,0,3.54,.38,1.21,BLACK)
    for s in (-1,1):
        box(0,-.078,s*.583,3.57,.21,.082,STEEL)
    for ix in range(-2,3):
        for iz in (-1,1):
            a,h=ix*.678,iz*.266
            box(a,-.085,h,.636,.16,.503,STEEL)
            box(a,-.177,h,.592,.071,.456,BLACK)
            panel(b,*pt(a,-.216,h),.522,.378,ICE,LIGHT,tilt,.049)
            panel(b,*pt(a,-.234,h),1.15,1.01,tint(ICE,.70),HALO,tilt)
    panel(b,*pt(0,-.245,0),6.83,3.68,tint(rgb("bdcaff"),.23),HALO,tilt)

def bake_occlusion(parts, layout):
    """Bake local sky visibility into the stone, lacquer and steel.

    Use seat-sized proxies so occlusion survives GPU instancing. The short
    sampling radius keeps each module independent of its neighbours.
    """
    vertices, faces = [], []
    for obj in parts:
        data = obj.data
        offset = len(vertices)
        vertices.extend(v.co[:] for v in data.vertices)
        for f in data.polygons:
            if data.materials[f.material_index] not in (HALO,LIGHT):
                faces.append([offset + i for i in f.vertices])
    for mid,depth,z,n in zip(*[layout[i::4] for i in range(4)]):
        i = len(vertices)
        for d,h in ((-.24,.34),(.16,.34),(.16,.82),(.13,.82),(.13,.40),(-.24,.40)):
            vertices.extend([(mid+s*(n*.295-.05),depth+d,z+h) for s in (-1,1)])
        for j in range(i,i+10,2):
            faces.append([j,j+1,j+3,j+2])
    tree = BVHTree.FromPolygons(vertices,faces)
    samples = []
    for i in range(32):
        a,t = 2.399963*i,(i+.5)/32
        samples.append(Vector((sqrt(t)*cos(a),sqrt(t)*sin(a),sqrt(1-t))))
    for obj in parts:
        data = obj.data
        attr = data.color_attributes["Bake"]
        cache = {}
        for f in data.polygons:
            mat = data.materials[f.material_index]
            if mat not in (CONCRETE,METAL):
                continue
            orient = f.normal.to_track_quat("Z","Y")
            for i in f.loop_indices:
                key = (data.loops[i].vertex_index,tuple(round(a,2) for a in f.normal))
                if key not in cache:
                    p = data.vertices[key[0]].co
                    origin = p + f.normal*.017 + (f.center-p).normalized()*.025
                    occlusion = 0
                    for v in samples:
                        distance = tree.ray_cast(origin,orient @ v,2.1)[3]
                        if distance is not None:
                            occlusion += exp(-1.4 * distance)
                    cache[key] = max(.18,1-.046*occlusion)
                col = attr.data[i].color
                attr.data[i].color = (*tint(col[:3],cache[key]),1)



def section(name, half, aisles, panels, fixtures):
    base, top = Batch(), Batch()
    layout = []
    lower(base,half,aisles,name == "End",layout)
    # Storey details in gallery() and roof() are relative to the nominal
    # concourse level. Move them with the last lower step.
    base.dz = top.dz = LANDING - 5.75
    upper_rows = []
    gallery(base,half,aisles,panels,upper_rows)
    for i in range(2,len(upper_rows),4):
        upper_rows[i] += base.dz
    layout.extend(upper_rows)
    roof(top,half,panels)
    for x in fixtures:
        rig(top,x,-.56,10.21,28)
    root = base.finish(name)
    root["rows"] = layout
    truss = top.finish(name+"Roof")
    truss.parent = root
    bake_occlusion((root,truss),layout)
    return root


def build():
    seat = chair()
    end = section("End", HALF_W-CUT, [-5.63,5.63],4, [-4.15,4.15])
    side = section("Side", HALF_L-CUT, [-12.6,0,12.6],6, [-12,0,12])
    corner = section("Corner", CUT/sqrt(2),[0],2,[0])

    bpy.ops.export_scene.gltf(
        filepath=str(ROOT / "public/assets/models/grandstand.glb"),
        export_format="GLB", export_yup=True, export_extras=True,
        export_vertex_color="ACTIVE", export_all_vertex_colors=False,
        export_materials="EXPORT", export_cameras=False, export_lights=False)
    # Lay out all eight sections as linked meshes in the editable project.
    # Only the three prototypes above go into the game file.
    for mat in (CONCRETE,METAL,SEAT,BAND,LIGHT,HALO):
        tree = mat.node_tree
        colours = tree.nodes.new("ShaderNodeVertexColor")
        colours.layer_name = "Bake"
        colours.location = (-240,160)
        p = tree.nodes.get("Principled BSDF")
        tree.links.new(colours.outputs[0],p.inputs["Base Color"])
        if mat == LIGHT:
            tree.links.new(colours.outputs[0],p.inputs["Emission Color"])
        if mat == HALO:
            p.inputs["Alpha"].default_value=0
    for master, x, y, count in ((end,0,HALF_L,2),(side,HALF_W,0,2),
                               (corner,HALF_W-CUT/2,HALF_L-CUT/2,4)):
        layout = master["rows"]
        roof_obj = master.children[0]
        for i in range(count):
            sx,sy = [(1,1),(-1,-1),(-1,1),(1,-1)][i]
            obj=master
            if i:
                obj=master.copy()
                SCENE.collection.objects.link(obj)
                r=roof_obj.copy()
                r.parent=obj
                SCENE.collection.objects.link(r)
            obj.location=(x*sx,y*sy,0)
            obj.rotation_euler.z = -pi/4*sx*sy if master==corner else (-pi/2 if master==side else 0)
            if sy < 0:
                obj.rotation_euler.z += pi
            for j in range(0,len(layout),4):
                mid,d,z,n = layout[j:j+4]
                chairs=seat.copy()
                chairs.parent=obj
                chairs.location=(mid-.295*(n-1),d,z)
                mod=chairs.modifiers.new("Seat row","ARRAY")
                mod.use_relative_offset=False
                mod.use_constant_offset=True
                mod.constant_offset_displace=(.59,0,0)
                mod.count=int(n)
                SCENE.collection.objects.link(chairs)
    bpy.data.objects.remove(seat,do_unlink=True)
    bpy.context.preferences.filepaths.save_version=0
    bpy.ops.wm.save_as_mainfile(filepath=str(ROOT / "assets_src/grandstand.blend"))


if __name__ == "__main__":
    build()
