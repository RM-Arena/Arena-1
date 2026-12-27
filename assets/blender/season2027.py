"""RMUC 2027 assets, loaded by build_assets.py after chapter4.py and robot_specs.py.

Field: maps.rmuc2027 (scripts/chapter4_2027_layout.py) in the chapter-4 style, with the 2027
fixtures (workbench, resource hub, hangar platforms on the rune gantry, dart stations).
Robots: heavies (engineer chassis and arm(s) plus a gimbal whose 42 mm launcher lives under
`LauncherModule`), infantry and sentries derived from their 2026 base builders, and aerial
systems (hangar GLB plus one drone GLB per system). Only robot_designs entries with
season == '2027' and maps with season == '2027' are built here.
"""

S27_ENV = CONFIG['rulebook_2027']['construction']['envelope']
S27_REPORT = {}
# Use the same two S68 envelope alternatives as lineup inspection. Blender is
# launched outside scripts/, so load the shared check by its explicit path.
import importlib.util
_s27_spec = importlib.util.spec_from_file_location('s27_construction', ROOT/'scripts/robot_compliance.py')
_s27_construction = importlib.util.module_from_spec(_s27_spec)
_s27_spec.loader.exec_module(_s27_construction)


# ---------------------------------------------------------------------------- helpers

def s27_cyl(name, radius, depth, pos, material, parent, rotation=(0, 0, 0), vertices=16, bevel=0):
    """Cylinder without the default 8 mm bevel (small parts of the drones and the hangar)."""
    if BUILDING_ROBOT:return component_geometry(name,(radius,depth),pos,material,parent,bevel,vertices,rotation)
    bpy.ops.mesh.primitive_cylinder_add(vertices=vertices, radius=radius, depth=depth, location=pos, rotation=rotation)
    return finish(bpy.context.object, name, material, parent, bevel)


def s27_ring_z(name, r_in, r_out, depth, z, material, parent, centre=(0, 0), segments=40):
    """Annulus in the XY plane from z to z+depth (c4_ring is built along +X; turn it upright)."""
    obj = c4_ring(name, r_in, r_out, depth, material, parent, 0, segments)
    obj.rotation_euler = (0, -math.pi/2, 0)
    obj.location = (centre[0], centre[1], z)
    return obj


def s27_bars(name, segments, thickness, material, parent):
    """Many thin square bars in one mesh (guard grilles, wire frames)."""
    vertices, faces = [], []
    for a, b in segments:
        v = Vector(b)-Vector(a)
        if v.length < 1e-6:
            continue
        axis = v.normalized(); side = axis.cross(Vector((0, 0, 1)))
        if side.length < .01:
            side = Vector((1, 0, 0))
        side.normalize(); up = axis.cross(side); i = len(vertices)
        for point in (Vector(a), Vector(b)):
            for s, t in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                vertices.append(tuple(point+(side*s+up*t)*thickness/2))
        faces.extend([tuple(i+j for j in f) for f in [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]])
    return c4_mesh(name, vertices, faces, material, parent)


def s27_flat_text(text, size, location, rot_z, material, parent, depth=.0006):
    """Text lying flat (readable from above), converted to a mesh."""
    curve = bpy.data.curves.new('Badge', 'FONT'); curve.body = text; curve.size = size
    curve.align_x = 'CENTER'; curve.align_y = 'CENTER'; curve.extrude = depth
    obj = bpy.data.objects.new('BadgeText', curve); bpy.context.collection.objects.link(obj)
    obj.parent = parent; obj.location = location; obj.rotation_euler[2] = rot_z; curve.materials.append(material)
    bpy.ops.object.select_all(action='DESELECT'); bpy.context.view_layer.objects.active = obj; obj.select_set(True)
    bpy.ops.object.convert(target='MESH'); obj.select_set(False)
    return obj


def s27_side_text(text, size, location, facing, material, parent, depth=.0006):
    """Text standing on a face whose outward normal is +Y (facing=1) or -Y (facing=-1)."""
    obj = c4_text_x(text, size, location, material, parent, depth)
    obj.rotation_euler = (math.pi/2, 0, math.pi if facing > 0 else 0)
    return obj


def s27_badge(parent, location, rot_z=0, text='27', width=.075, depth=.048):
    """2027 livery badge: orange plate with a dark season number."""
    box('Badge2027', (width, depth, .004), location, ORANGE, parent, .0015)
    s27_flat_text(text, depth*.62, (location[0], location[1], location[2]+.0021), rot_z, ROBOT_MATTE, parent)


# ---------------------------------------------------------------------------- field

exec((SOURCE/'field2027.py').read_text(), globals())

S27_FIXTURE_WALLS = ('_dart_station', '_workbench', '_resource_frame', '_hangar_platform_roof', '_road_guard_end', '_road_guard_taper')


def s27_support(arena, t):
    """Lowest terrain under polygon t (other terrain only), sampled just inside its corners."""
    pts = t['polygon']; cx = sum(p[0] for p in pts)/len(pts); cy = sum(p[1] for p in pts)/len(pts)
    samples = [(cx, cy)]
    for x, y in pts:
        d = math.hypot(cx-x, cy-y) or 1
        samples.append((x+(cx-x)/d*.02, y+(cy-y)/d*.02))
    others = [o for o in arena['terrain'] if o is not t]
    return min(max([0]+[c4_height(o, x, y) for o in others if c4_inside(x, y, o['polygon'])]) for x, y in samples)


def s27_clip(points, elevations, low):
    """Clip a field polygon at the centreline y = 7.5 (keep the low or the high side),
    interpolating the per-vertex elevation above the floor."""
    out = []; n = len(points)
    inside = (lambda p: p[1] <= 7.5+1e-9) if low else (lambda p: p[1] >= 7.5-1e-9)
    for i in range(n):
        a, b = points[i], points[(i+1) % n]; ea, eb = elevations[i], elevations[(i+1) % n]
        if inside(a):
            out.append((list(a), ea))
        if inside(a) != inside(b):
            t = (7.5-a[1])/(b[1]-a[1]); out.append(([a[0]+(b[0]-a[0])*t, 7.5], ea+(eb-ea)*t))
    return out


def s27_prism(name, points, elevations, material, parent, bottom=None):
    """c4_prism whose top follows the tilted floor exactly: the floor is a ridge at y = 7.5
    (1.5 deg toward both long sides), so polygons crossing it are split there."""
    if min(p[1] for p in points) < 7.5 < max(p[1] for p in points):
        for low in (True, False):
            part = s27_clip(points, elevations, low)
            if len(part) >= 3:
                c4_prism(name, [p for p, _ in part], [floor_z(p[1])+e for p, e in part], material, parent, bottom)
    else:
        c4_prism(name, points, [floor_z(p[1])+e for p, e in zip(points, elevations)], material, parent, bottom)


def s27_ridge(points, elevations):
    """Insert the centreline crossings into an outline so side walls follow the ridge too."""
    out_p, out_e = [], []
    for i in range(len(points)):
        a, b = points[i], points[(i+1) % len(points)]; ea, eb = elevations[i], elevations[(i+1) % len(points)]
        out_p.append(a); out_e.append(ea)
        if (a[1]-7.5)*(b[1]-7.5) < 0:
            t = (7.5-a[1])/(b[1]-a[1]); out_p.append([a[0]+(b[0]-a[0])*t, 7.5]); out_e.append(ea+(eb-ea)*t)
    return out_p, out_e


def s27_inset(points, distance):
    """Convex polygon moved inward by `distance` along every edge normal: the top of an
    edge-ramped terrain piece (the engine's slope is a function of distance to the edge)."""
    n = len(points); area = sum(a[0]*b[1]-b[0]*a[1] for a, b in zip(points, points[1:]+points[:1]))
    sign = 1 if area > 0 else -1
    lines = []
    for a, b in zip(points, points[1:]+points[:1]):
        dx, dy = b[0]-a[0], b[1]-a[1]; length = math.hypot(dx, dy)
        nx, ny = -dy/length*sign, dx/length*sign  # inward normal
        lines.append(((a[0]+nx*distance, a[1]+ny*distance), (dx, dy)))
    inner = []
    for i in range(n):
        (p1, d1), (p2, d2) = lines[i-1], lines[i]
        det = d1[0]*d2[1]-d1[1]*d2[0]
        t = ((p2[0]-p1[0])*d2[1]-(p2[1]-p1[1])*d2[0])/det
        inner.append([p1[0]+d1[0]*t, p1[1]+d1[1]*t])
    return inner


def s27_dense(points, closed, step=.25):
    """Split long paint segments so each piece follows the terrain level under it."""
    seq = [list(p) for p in points]+([list(points[0])] if closed else [])
    out = []
    for a, b in zip(seq, seq[1:]):
        n = max(1, math.ceil(math.dist(a, b)/step))
        out.extend([[a[0]+(b[0]-a[0])*i/n, a[1]+(b[1]-a[1])*i/n] for i in range(n)])
    out.append(seq[-1])
    return out


def s27_paint(arena, points, material, parent, width=.035, closed=False, step=.08):
    """Field paint strip that follows the terrain along its length (slopes, humps) and stays
    level across its width; on a terrain edge it sits on the higher side, like c4_paint."""
    pts = s27_dense(points, closed, step)
    vertices, faces = [], []
    for a, b in zip(pts, pts[1:]):
        dx, dy = b[0]-a[0], b[1]-a[1]; length = math.hypot(dx, dy)
        if length < 1e-4:
            continue
        ox, oy = -dy/length*width/2, dx/length*width/2
        za = max(c4_ground(arena, a[0]+ox, a[1]+oy), c4_ground(arena, a[0]-ox, a[1]-oy))+.008
        zb = max(c4_ground(arena, b[0]+ox, b[1]+oy), c4_ground(arena, b[0]-ox, b[1]-oy))+.008
        i = len(vertices)
        vertices.extend([(a[0]+ox-14, 7.5-a[1]-oy, za), (b[0]+ox-14, 7.5-b[1]-oy, zb), (b[0]-ox-14, 7.5-b[1]+oy, zb), (a[0]-ox-14, 7.5-a[1]+oy, za)])
        faces.append((i, i+3, i+2, i+1))
    if vertices:
        c4_mesh('CourtPaint', vertices, faces, material, parent)


def s27_local(root, name, point, yaw, z=None):
    """Empty at a field point (+X along the fixture's yaw), standing on the tilted floor."""
    x, y = point
    local = empty(name, root); local.location = (x-14, 7.5-y, floor_z(y) if z is None else z); local.rotation_euler[2] = -yaw
    return local


def s27_profile_wall(w, frame):
    """Tunnel rail or roof with bevelled top edges (figure 4-35 section A, figure 4-38): its
    cross-section extruded along the wall. `chamfer` lists the bevelled top edges: -1/+1 for
    the right/left side of the wall's a->b direction in field coordinates (the field's y is
    flipped in Blender, so field-left is local -y) and 'ends' to slope the top at both ends."""
    L, T, H = w['w'], w['h'], w['height']; c = w.get('chamfer_m', .04)
    profile = [(-T/2, 0), (T/2, 0)]
    profile += [(T/2, H-c), (T/2-c, H)] if -1 in w['chamfer'] else [(T/2, H)]
    profile += [(-T/2+c, H), (-T/2, H-c)] if 1 in w['chamfer'] else [(-T/2, H)]
    rings = [(-L/2, H), (L/2, H)]
    if 'ends' in w['chamfer']:
        rings = [(-L/2, H-c), (-L/2+c, H), (L/2-c, H), (L/2, H-c)]
    n = len(profile)
    vertices = [(x, y, min(z, top)) for x, top in rings for y, z in profile]
    faces = [tuple(reversed(range(n))), tuple(range((len(rings)-1)*n, len(rings)*n))]
    for r in range(len(rings)-1):
        faces += [(r*n+i, r*n+(i+1) % n, (r+1)*n+(i+1) % n, (r+1)*n+i) for i in range(n)]
    return c4_mesh(w['id']+'Body', vertices, faces, KERB, frame)


def s27_wall(w, root):
    """Box obstacle (x/y top-left of the unrotated rectangle, rotated about its centre)."""
    cx, cy = w['x']+w['w']/2, w['y']+w['h']/2
    frame = empty(w['id'], root); frame.location = (cx-14, 7.5-cy, w['bottom']); frame.rotation_euler[2] = -w['rotation']
    if w.get('chamfer'):
        s27_profile_wall(w, frame)
    else:
        box(w['id']+'Body', (w['w'], w['h'], w['height']), (0, 0, w['height']/2), KERB, frame, min(.01, w['height']/4))
    L, T, H = w['w'], w['h'], w['height']
    if '_tunnel_roof' in w['id']:
        # Metal span on the concrete cheeks, no hazard stripes in drawing 4-38.
        flat = T-2*w.get('chamfer_m', 0) if w.get('chamfer') else T
        box('BridgeCover',(L-.015,flat-.012,.003),(0,0,H+.0015),STEEL,frame,0)
        s27_bolts(frame,[(x,y,H+.003) for x in (-L/2+.04,L/2-.04) for y in (-flat/2+.05,0,flat/2-.05)],.007,DARK)
    elif '_parapet_' in w['id'] or '_kerb' in w['id'] or '_tunnel_side' in w['id']:
        # Panel joints, a thin folded upper lip and paired flush fasteners.
        count = max(1,math.ceil(L/1.35))
        cap = min(.008, H*.05)
        inset = w.get('chamfer_m',0)
        if T > 2*inset+.02:
            box('RailCap',(L-.003,T-inset*2-.002,cap),(0,0,H+cap/2),SIDE,frame,0)
        seams = [-L/2+L*i/count for i in range(1,count)]
        for x in seams:
            box('PanelJoint',(.005,T+.002,H-inset),(x,0,(H-inset)/2),DARK,frame,0)
        if not inset:
            s27_bolts(frame,[(x+d,0,H+cap) for x in seams for d in (-.031,.031)]+[(-L/2+.037,0,H+cap),(L/2-.037,0,H+cap)],.008)
    return frame


def s27_dart_station(fixture, wall, root, color):
    """Figs 4-14–16: closed gate, 600 mm slide and inclined lamp columns."""
    local = s27_local(root, 'DartStation', fixture['point'], fixture['yaw'])
    L, W, H = wall['w'], wall['h'], wall['height']
    back, front = -L/2, L/2
    box('DartBase',(L,W-.07,.17),(0,0,.085),DARK,local,.012)
    box('LaunchSlide',(1.17,.6,.045),(front-.585,0,.1825),STEEL,local,.006)
    for side in (-1,1):
        c4_local_prism('LaunchCheek',[(back,0),(front-.085,0),(front-.42,H),(back,H-.15)],
                       .15,KERB,local,'y',W/2-.15 if side>0 else -W/2,.012)
        box('SlideGuide',(1.3,.041,.075),(front-.7,side*.34,.149),RUBBER,local,.005)
    box('StationBack',(.045,W-.26,H-.16),(back+.03,0,(H-.16)/2),SIDE,local,.008)
    # The closed front panel leans back toward the wall. Rails run along its true incline.
    front_frame = empty('GatePlane',local)
    front_frame.location=(front-.08,0,0)
    front_frame.rotation_euler.y=-math.atan2(.335,H)
    height=math.hypot(.335,H)
    box('SlidingDoor',(.042,.753,height-.237),(-.03,0,(height+.19)/2),RUBBER,front_frame,.007)
    for side in (-1,1):
        box('SlidingSeal',(.03,.034,height-.19),(0,side*.372,(height+.17)/2),DARK,front_frame,.003)
        box('LightPocket',(.012,.087,height-.107),(.005,side*(W/2-.075),height/2),RUBBER,front_frame,.004)
        box('GuideLamp',(.007,.054,height-.135),(.014,side*(W/2-.075),height/2),color,front_frame,.002)
        for z in (.27,height-.08):
            box('SlideCatch',(.023,.058,.095),(.016,.373*side,z),STEEL,front_frame,.003)
    c4_text_x('R',.225,(-.007,0,.57),WHITE_PAINT,front_frame,0)
    length=L-.42
    roof=empty('StationCanopy',local)
    roof.location=(back+.025,0,H-.165)
    roof.rotation_euler.y=-math.atan2(.15,length)
    box('DartLidTop',(length,W-.30,.032),(length/2,0,0),RUBBER,roof,.006)
    for side in (-1,1):
        box('RoofFlange',(length,.036,.025),(length/2,side*.383,.014),DARK,roof,.002)
    s27_bolts(roof,[(x,y,.027) for x in (.08,length/2,length-.075) for y in (-.383,.383)])
    return local


def s27_resource_hub(fixture, wall, root, color):
    """Resource hub (figures 4-20..4-22, 2027): wall frame with a carousel presenting energy
    units on a vertical ring (diameter `ring_diameter_m`) whose centre is `hub_z_m` high; the
    units point into the field with their outer ends at the pick point. The unit staged at the
    hub centre (the engine's pick point) is `AvailableUnit_<team>`; five stock units sit on the
    ring, the sixth socket is the one the staged unit came from."""
    local = s27_local(root, 'ResourceHub', fixture['point'], fixture['yaw'])
    hub_z = fixture['hub_z_m']; ring = fixture['ring_diameter_m']/2
    back = -(fixture['point'][0]-wall['x']) if fixture['yaw'] == 0 else -(wall['x']+wall['w']-fixture['point'][0])
    face = back+wall['w']
    # Angled cheeks, horizontal overhang and two recessed signal bars (fig. 4-21).
    height = wall['height']
    box('HubPlinth',(wall['w'],wall['h'],.22),((back+face)/2,0,.11),KERB,local,.005)
    box('SpindleSupport',(.125,.235,height-.22),(back+.062,0,(height+.22)/2),DARK,local,.006)
    c4_local_prism('HubCanopy',[(back,height-.167),(.055,height-.167),(.055,height-.094),
                   (back+.19,height),(back,height)],.224,KERB,local,'y',-.112,.006)
    for side in (-1,1):
        c4_local_prism('HubCheek',[(back,.22),(face,.22),(face-.145,height),(back,height)],
                       .094,KERB,local,'y',side*.203-.047,.006)
        strip=empty('SignalRecess',local)
        strip.location=(face,side*.203,.22)
        strip.rotation_euler.y=-math.atan2(.145,height-.22)
        box('SignalBezel',(.012,.066,height-.325),(.003,0,(height-.22)/2),RUBBER,strip,.003)
        box('ResourceStatusLamp',(.006,.044,height-.341),(.012,0,(height-.22)/2),color,strip,.002)
    hub = empty('ResourceCarousel', local); hub.location = (0, 0, hub_z)
    # Open spider instead of a solid disk, keeping the staged pick volume and its named node.
    s27_cyl('HubBackplate',.118,.083,(face-.034,0,0),DARK,hub,(0,math.pi/2,0),16)
    s27_cyl('HubBoss',.087,.017,(face+.01,0,0),STEEL,hub,(0,math.pi/2,0),16)
    c4_ring('HubLampRing',.061,.070,.004,color,hub,face+.022,24)
    s27_cyl('HubSpindle',.035,.05,(face+.06,0,0),ALLOY,hub,(0,math.pi/2,0),16)
    unit_base = face+.04
    for k in range(6):
        a = math.pi/2+k*math.tau/6; y, z = ring*math.cos(a), ring*math.sin(a)
        cyl('UnitSocket', .052, .02, (unit_base-.002, y, z), ALLOY, hub, (0, math.pi/2, 0), 24)
        for dy in (-.026,.026):
            beam('SocketSpoke', (face+.016, .06*math.cos(a)+dy*math.sin(a), .06*math.sin(a)-dy*math.cos(a)),
                 (face+.029, y+dy*math.sin(a), z-dy*math.cos(a)), .011, STEEL, hub)
        if k:
            energy_unit('HubUnit', hub, (unit_base, y, z), (0, math.pi/2, 0))
    staged = empty('AvailableUnit_'+fixture['team'], local)
    cyl('StagingCup', .05, .02, (unit_base-.002, 0, hub_z), ALLOY, staged, (0, math.pi/2, 0), 24)
    energy_unit('ReadyUnit', staged, (unit_base, 0, hub_z), (0, math.pi/2, 0))
    return local


def s27_workbench(fixture, root, color):
    """Workbench where the heavy robot's modular 42 mm launcher is fitted (figure 4-23):
    750 x 450 bench, top 400 mm, module cradle on top, docking face toward the field (+X)."""
    local = s27_local(root, 'Workbench', fixture['point'], fixture['yaw'])
    L, W = fixture['size_m']; top = fixture['top_m']
    box('WorkbenchBody', (L, W, top-.04), (0, 0, (top-.04)/2), KERB, local, .01)
    box('WorkbenchToeKick', (L-.04, W-.04, .04), (0, 0, .02), DARK, local, .004)
    box('WorkbenchTop', (L+.02, W+.02, .04), (0, 0, top-.02), KERB, local, .006)
    for x in (-1,1):
        for y in (-1,1):
            box('WorktopMarkX',(.065,.018,.002),(x*(L/2-.058),y*(W/2-.03),top+.002),color,local,0)
            box('WorktopMarkY',(.018,.047,.002),(x*(L/2-.034),y*(W/2-.0625),top+.002),color,local,0)
    for y in (-.09, .09):
        box('ModuleCradleRail', (.36, .03, .022), (.02, y, top+.011), STEEL, local, .003)
    for x in (-.14, .18):
        for y in (-.12, .12):
            cyl('CradleGuidePin', .008, .03, (x, y, top+.015), ALLOY, local, vertices=12)
    box('ModuleChargeConnector', (.05, .07, .03), (-.22, 0, top+.015), DARK, local, .004)
    box('CradleStatusLamp', (.004, .2, .012), (L/2+.011, 0, top-.02), color, local, .001)
    # Docking face: bumper, connector and display.
    box('DockBumper', (.03, W-.06, .06), (L/2+.015, 0, .14), RUBBER, local, .008)
    box('DockFacePlate', (.006, W-.08, .2), (L/2+.003, 0, .26), DARK, local, .002)
    box('WorkbenchScreen', (.004, .16, .08), (L/2+.007, -.08, .27), GLASS, local, .001)
    box('DockConnector', (.02, .08, .05), (L/2+.01, .1, .27), STEEL, local, .004)
    for side in (-1, 1):
        c4_strip('WorkbenchLamp', [(side*(W/2-.01), .05), (side*(W/2-.01), top-.06)], .02, .006, color, local, offset=L/2)
    return local


def s27_hangar_platform(fixture, gantry, root, color):
    """Hangar platform (figure 4-30): 400 x 400 deck with the 320 pad, its top `top_m` above
    the field datum, cantilevered from the rune-gantry post on its outboard side. Local +X
    points away from the post (the hangar's forward direction)."""
    x, y = fixture['point']; size = fixture['size_m'][0]; pad = gantry['hangar_pad_m']
    top = floor_z(y)+fixture['top_m']
    local = s27_local(root, 'HangarPlatform', fixture['point'], fixture['yaw'], top)
    post = gantry['hangar_platform_center_m']-gantry['post_center_m']; ps = gantry['post_size_m']
    box('PlatformSlab', (size, size, .037), (0, 0, -.0215), KERB, local, .004)
    box('HangarPad', (pad, pad, .003), (0, 0, -.0015), DARK, local, 0)
    for s in (-1, 1):
        box('PadOutline', (pad, .012, .001), (0, s*(pad/2-.006), .0005), color, local, 0)
        box('PadOutline', (.012, pad, .001), (s*(pad/2-.006), 0, .0005), color, local, 0)
        box('PlatformEdgeLamp', (size-.06, .004, .012), (0, s*(size/2+.002), -.02), color, local, .001)
        box('PlatformKerb', (size-.02, .02, .02), (0, s*(size/2-.01), .007), STEEL, local, .004)
    box('PlatformKerb', (.02, size-.06, .02), (size/2-.01, 0, .007), STEEL, local, .004)
    box('PlatformEdgeLamp', (.004, size-.06, .012), (size/2+.002, 0, -.02), color, local, .001)
    s27_flat_text('H', .16, (0, 0, .0004), math.pi/2, WHITE_PAINT, local, .0004)
    # Cantilever arms from the post's outer face and diagonal braces down the post.
    face = -post+ps/2
    for s in (-1, 1):
        box('PlatformArm', (size/2-face+.0, .04, .06), ((face+size/2)/2, s*.13, -.07), DARK, local, .006)
        beam('PlatformBrace', (face, s*.13, -.48), (size/2-.03, s*.13, -.09), .035, DARK, local)
    for z in (-.07, -.48):
        box('PostClamp', (ps+.03, ps+.03, .05), (-post, 0, z), STEEL, local, .006)
    # Infrared link to the hangar on the post (S109) and the platform's status beacon.
    box('IrLinkModule', (.02, .06, .04), (face+.01, 0, .12), DARK, local, .004)
    box('IrLinkWindow', (.003, .04, .02), (face+.021, 0, .12), GLASS, local, .001)
    box('PlatformStatusLamp', (.02, .02, .02), (face+.01, 0, .2), color, local, .003)
    return local


def s27_field_paint(arena, root):
    """Floor markings exactly as listed in field_geometry.paint (measured on the manual's
    module drawings): team lines in the team colour, the rest white, each at its own width."""
    colour = {'red': RED_PAINT, 'blue': BLUE_PAINT, None: WHITE_PAINT}
    for m in arena['field_geometry']['paint']:
        # The ground stripes disappear under the base plinth, never up its side.
        if m.get('width')==.034 and len(m['points'])==2 and m['team']:
            (x,y),(end,_) = m['points']
            sign = 1 if m['team']=='red' else -1
            a,b = (x, end+sign*.012) if x in (0,28) else (x-sign*.105,end)
            pts = [(a,y-.017),(b,y-.017),(b,y+.017),(a,y+.017)]
            s27_prism('DeploymentStripes',pts,[.006]*4,colour[m['team']],root)
        elif m.get('width')==.045 and len(m['points'])==5:
            # Two short breaks in the long central lane leave space for the spanner/screwdriver.
            p = m['points']
            a = [[p[1][0]*(1-f)+p[2][0]*f,p[1][1]*(1-f)+p[2][1]*f] for f in (.355,.665)]
            s27_paint(arena,[*p[:2],a[0]],WHITE_PAINT,root,.045)
            s27_paint(arena,[a[1],*p[2:]],WHITE_PAINT,root,.045)
        else:
            s27_paint(arena, m['points'], colour[m['team']], root, m.get('width', .03), m.get('closed', False))
    # Crossing icons (figure 4-35): filled shapes lying on the surface under them, the road tunnel's on its ramp.
    for icon in arena['field_geometry'].get('icons', []):
        pts = icon['points']
        c4_mesh('CrossingIcon', [(x-14, 7.5-y, c4_ground(arena, x, y)+.009) for x, y in pts], [tuple(range(len(pts)))], WHITE_PAINT, root)
    s27_stencils(arena, root)
    for flip in (False,True):
        s27_fit_text(arena, 'ROBOMASTER 2027', (3.35,.22,7.91,.43), WHITE_PAINT, root, flip)


def s27_fit_text(arena, text, box, material, parent, flip=False):
    """Floor lettering stretched to fill box (x0, y0, x1, y1) in field metres, read from the field's top edge;
    `flip` turns it 180 degrees about the field centre for the blue half."""
    curve = bpy.data.curves.new('FieldMark', 'FONT'); curve.body = text; curve.size = 1; curve.extrude = 0; curve.shear = .21; curve.resolution_u = 4
    obj = bpy.data.objects.new('FieldMark', curve); bpy.context.collection.objects.link(obj); curve.materials.append(material)
    bpy.context.view_layer.objects.active = obj; obj.select_set(True); bpy.ops.object.convert(target='MESH'); obj.select_set(False)
    xs = [v.co.x for v in obj.data.vertices]; ys = [v.co.y for v in obj.data.vertices]
    sx, sy = (box[2]-box[0])/(max(xs)-min(xs)), (box[3]-box[1])/(max(ys)-min(ys))
    cx, cy, mx, my = (max(xs)+min(xs))/2, (max(ys)+min(ys))/2, (box[0]+box[2])/2, (box[1]+box[3])/2
    for v in obj.data.vertices:
        u, w = (v.co.x-cx)*sx, (v.co.y-cy)*sy
        x, y = (mx+u, my-w) if not flip else (28-mx-u, 15-my+w)
        v.co = (x-14, 7.5-y, c4_ground(arena, x, y)+.009)
    obj.parent = parent


def s27_road_guard(arena, fixture, root):
    """Tapered guard block ending the road's north wall beside the slope's top (figure 4-35)."""
    pts = fixture['polygon']
    s27_prism('RoadGuard', pts, [fixture['top_m']]*len(pts), KERB, root, 0)


def s27_flatten_map(root, keep=('AvailableUnit_',)):
    """Join static sub-assemblies into the arena root so the GLB batches by material."""
    bpy.context.view_layer.update()
    for obj in list(bpy.context.scene.objects):
        if obj.type != 'MESH' or obj.parent in (None, root):
            continue
        node = obj.parent; held = False
        while node and node != root:
            held = held or node.name.startswith(keep); node = node.parent
        if not held:
            matrix = obj.matrix_world.copy(); obj.parent = root; obj.matrix_world = matrix
    for obj in list(bpy.context.scene.objects):
        if obj.type == 'EMPTY' and obj != root and not obj.name.startswith(keep) and not any(c for c in obj.children_recursive if c.type == 'MESH'):
            bpy.data.objects.remove(obj, do_unlink=True)
    # Bake rotations into the vertices so the joined per-material meshes stay axis-aligned.
    loose = [o for o in root.children if o.type == 'MESH']
    bpy.ops.object.select_all(action='DESELECT')
    for obj in loose:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = loose[0]
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)


# Contact shadows for the 2027 field (the manual's renders, figures 4-1..4-3): ambient occlusion baked per joined
# floor/concrete/kerb mesh into its own non-overlapping UV set and exported as the glTF occlusion map, so walls,
# kerbs, steps and fixtures darken the surfaces around them under the broadcast's ambient and sky light.
S27_AO_MATERIALS = ('FieldBlack', 'HighlandAsphalt', 'ConcreteSide', 'ProtectiveMetal')
S27_AO_SIZE, S27_AO_DISTANCE_M, S27_AO_SAMPLES = 2048, .45, 64


def s27_gltf_output():
    group = bpy.data.node_groups.get('glTF Material Output')
    if group is None:
        group = bpy.data.node_groups.new('glTF Material Output', 'ShaderNodeTree')
        group.interface.new_socket(name='Occlusion', in_out='INPUT', socket_type='NodeSocketFloat')
    return group


def s27_bump_surface(t, root):
    """Smooth 70 mm humps (figures 4-36/4-37) as one surface, sixteen facets per 240 mm pitch, with skirts down
    to the road on all four sides."""
    n = round(t['w']/t['bump_pitch'])*16; m = n+1
    xs = [t['x']+i*t['bump_pitch']/16 for i in range(m)]; ys = (t['y'], t['y']+t['h'])
    top = [(x-14, 7.5-y, floor_z(y)+c4_height(t, x, y)) for y in ys for x in xs]
    base = [(x-14, 7.5-y, floor_z(y)+t['elevation']) for y in ys for x in xs]
    T0, T1, B0, B1 = 0, m, 2*m, 3*m
    faces = [(T0+i, T0+i+1, T1+i+1, T1+i) for i in range(n)]
    faces += [(B0+i, B0+i+1, T0+i+1, T0+i) for i in range(n)] + [(T1+i, T1+i+1, B1+i+1, B1+i) for i in range(n)]
    faces += [(B0, T0, T1, B1), (T0+n, B0+n, B1+n, T1+n)]
    c4_mesh('RoadBumps', top+base, faces, ROAD, root)


def s27_orient_open(objects, rays=24, reach=1.5):
    """Turn every face toward the side it is seen from: the hemisphere with more unobstructed rays. Single top
    faces and side bands come out of c4_mesh with arbitrary windings, which the baked occlusion depends on."""
    import random
    from mathutils import Vector
    rng = random.Random(2027); local = []
    while len(local) < rays:
        v = Vector((rng.uniform(-1, 1), rng.uniform(-1, 1), rng.uniform(0, 1)))
        if .05 < v.length <= 1:
            local.append(v.normalized())
    # The joined scene is static during this pass. A single world-space tree avoids querying
    # the dependency graph for every one of the hundreds of thousands of test rays.
    from mathutils.bvhtree import BVHTree
    vertices, faces = [], []
    for obj in bpy.context.scene.objects:
        if obj.type != 'MESH' or obj.hide_viewport:
            continue
        offset = len(vertices)
        world = obj.matrix_world
        vertices.extend(world @ v.co for v in obj.data.vertices)
        faces.extend(tuple(offset+i for i in f.vertices) for f in obj.data.polygons)
    tree = BVHTree.FromPolygons(vertices, faces)
    def open_rays(origin, normal):
        tangent = normal.orthogonal().normalized(); bitangent = normal.cross(tangent)
        start = origin+normal*.003
        return sum(tree.ray_cast(start,tangent*d.x+bitangent*d.y+normal*d.z,reach)[0] is None for d in local)
    flipped = 0
    for obj in objects:
        mw = obj.matrix_world; rot = mw.to_3x3()
        bm = bmesh.new(); bm.from_mesh(obj.data); bm.faces.ensure_lookup_table()
        turn = []
        for face in bm.faces:
            c = mw @ face.calc_center_median(); n = (rot @ face.normal).normalized()
            if n.length < .5:
                continue
            if open_rays(c, -n) > open_rays(c, n)+2:
                turn.append(face)
        if turn:
            bmesh.ops.reverse_faces(bm, faces=turn); flipped += len(turn)
        bm.to_mesh(obj.data); bm.free(); obj.data.update()
    return flipped


def s27_wall_uvs(objects):
    """The field UVs are a top-down projection (0.4 per metre), which streaks textures down vertical faces: map faces
    steeper than 45 degrees along their own horizontal direction and height instead, at the same scale."""
    for obj in objects:
        mesh = obj.data; mw = obj.matrix_world; rot = mw.to_3x3(); layer = mesh.uv_layers[0]
        for poly in mesh.polygons:
            n = (rot @ poly.normal).normalized()
            if abs(n.z) > .7:
                continue
            along = Vector((-n.y, n.x, 0)).normalized()
            for k in poly.loop_indices:
                v = mw @ mesh.vertices[mesh.loops[k].vertex_index].co
                layer.data[k].uv = (v.dot(along)*.4, v.z*.4)


def s27_bake_ao():
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'; scene.cycles.device = 'CPU'; scene.cycles.samples = S27_AO_SAMPLES; scene.cycles.seed = 2027
    if scene.world is None:
        scene.world = bpy.data.worlds.new('BakeWorld')
    scene.world.light_settings.distance = S27_AO_DISTANCE_M
    root = bpy.data.objects['ArenaChapter4']
    # Paint and floor text lie 8 mm above the surfaces: keep them out of the occlusion so lines get no dark halo.
    paint = [o for o in scene.objects if o.type == 'MESH' and o.data.materials and o.data.materials[0] and 'FieldPaint' in o.data.materials[0].name]
    for o in paint:
        o.hide_render = True; o.hide_viewport = True
    groups = {}
    for obj in scene.objects:
        if obj.type != 'MESH' or len(obj.data.materials) != 1 or obj.data.materials[0].name not in S27_AO_MATERIALS:
            continue
        if obj.parent != root:
            # Props under toggled nodes (the available energy units) keep an AO-free copy of the material.
            obj.data.materials[0] = obj.data.materials[0].copy()
            continue
        groups.setdefault(obj.data.materials[0].name, []).append(obj)
    print('S27 AO oriented', s27_orient_open([o for objects in groups.values() for o in objects]), 'faces', flush=True)
    s27_wall_uvs([o for objects in groups.values() for o in objects])
    for name, objects in groups.items():
        for obj in objects:
            layers = obj.data.uv_layers
            while len(layers) > 1:
                layers.remove(layers[-1])
            layers.active = layers.new(name='AmbientOcclusion')  # TEXCOORD_1 in the GLB
        bpy.ops.object.select_all(action='DESELECT')
        for obj in objects:
            obj.select_set(True)
        bpy.context.view_layer.objects.active = objects[0]
        # Multi-object editing packs every object's islands into one shared UV square.
        bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT')
        bpy.ops.uv.smart_project(angle_limit=math.radians(60), island_margin=.003, area_weight=0, correct_aspect=True, scale_to_bounds=False)
        bpy.ops.object.mode_set(mode='OBJECT')
        mat = objects[0].data.materials[0]
        image = bpy.data.images.new('AO_'+name, S27_AO_SIZE, S27_AO_SIZE, alpha=False)
        image.colorspace_settings.name = 'Non-Color'
        nodes, links = mat.node_tree.nodes, mat.node_tree.links
        uv = nodes.new('ShaderNodeUVMap'); uv.uv_map = 'AmbientOcclusion'
        tex = nodes.new('ShaderNodeTexImage'); tex.image = image; links.new(uv.outputs['UV'], tex.inputs['Vector'])
        for node in nodes:
            node.select = False
        tex.select = True; nodes.active = tex
        bpy.ops.object.bake(type='AO', margin=8, margin_type='EXTEND', use_clear=True)
        image.pack()
        split = nodes.new('ShaderNodeSeparateColor'); links.new(tex.outputs['Color'], split.inputs['Color'])
        out = nodes.new('ShaderNodeGroup'); out.node_tree = s27_gltf_output(); links.new(split.outputs['Red'], out.inputs['Occlusion'])
        for obj in objects:
            obj.data.uv_layers.active_index = 0; obj.data.uv_layers[0].active_render = True
        print('S27 AO', name, len(objects), sum(len(o.data.polygons) for o in objects), flush=True)
    for o in paint:
        o.hide_render = False; o.hide_viewport = False
    bpy.ops.object.select_all(action='DESELECT')


def chapter4_2027_arena(arena):
    """RMUC 2027 field from maps.rmuc2027: terrain prisms at the engine heights (sides drop to
    the terrain they stand on), walls/kerbs/tunnels/parapets from the obstacles, the 2027
    fixtures and team-coloured field paint (edges, start zones and buff-card outlines)."""
    if 'ALLOY' not in globals():
        spec_materials()  # fixtures share the robot hardware materials
    reset(); root = empty('ArenaChapter4'); root['season'] = '2027'; root['layout_revision'] = arena['layout_revision']
    box('Substructure', (28.25, 15.25, .2), (0, 0, -.14), DARK, root, .02)
    for a, b in [(0, 7.5), (7.5, 15)]:
        pts = [[0, a], [28, a], [28, b], [0, b]]; c4_prism('TiltedField', pts, [floor_z(p[1]) for p in pts], FIELD, root, -.08)
    for t in arena['terrain']:
        pts = t['polygon']; material = KERB if 'pedestal' in t['id'] else ROAD
        if t['id'].endswith('_base_pedestal'):
            s27_base_plinth(arena,t,root)
        elif t['kind'] == 'bumps':
            s27_bump_surface(t, root)
        elif t.get('edge_ramp_m', 0):
            # Fortress (20 deg) and assembly plinth (12 deg on the deck): flat top, sloped skirt.
            inner = s27_inset(pts, t['edge_ramp_m'])
            s27_prism(t['id']+'Top', inner, [t['elevation']]*len(inner), KERB if t['id'] == 'assembly_plinth' else material, root)
            for i in range(len(pts)):
                p = [pts[i], pts[(i+1) % len(pts)], inner[(i+1) % len(pts)], inner[i]]
                base = t.get('base_elevation', 0)
                s27_prism(t['id']+'Slope', p, [base, base, t['elevation'], t['elevation']], material, root)
        else:
            elevations = [c4_height(t, x, y) for x, y in pts]
            s27_prism(t['id'], pts, elevations, material, root)
            outline, levels = s27_ridge(pts, elevations)
            c4_sides(t['id']+'Side', outline, [floor_z(p[1])+e for p, e in zip(outline, levels)], s27_support(arena, t), SIDE if material is ROAD else material, root)
    walls = {w['id']: w for w in arena['obstacles']}
    for w in arena['obstacles']:
        if w['id'].startswith('rune_') or w['id'].endswith(S27_FIXTURE_WALLS):
            continue
        s27_wall(w, root)
    s27_fence(root)
    # Fans on the ledges and on the polygonal road guard. Mirror fittings with the arena.
    for flip in (False,True):
        for x,y,yaw,z in [(3.055,4.645,math.pi/4,.205),(6.835,11.028,0,.177),
                          (10.185,12.1,-2.553,.178)]:
            pt=(28-x,15-y) if flip else (x,y)
            s27_vent(root,pt,yaw+math.pi*flip,floor_z(pt[1])+z)
    s27_field_paint(arena, root)
    fixtures = arena['field_geometry']['fixtures']
    gantry = next(f for f in fixtures if f['kind'] == 'rune_gantry')
    for fixture in fixtures:
        kind = fixture['kind']; team = fixture['team']
        color = RED_PAINT if team == 'red' else BLUE_PAINT
        if kind == 'rune_gantry':
            rune_gantry(arena, fixture, root)
        elif kind == 'dart_station':
            s27_dart_station(fixture, walls[team+'_dart_station'], root, color)
        elif kind == 'resource':
            s27_resource_hub(fixture, walls[team+'_resource_frame'], root, color)
        elif kind == 'workbench':
            s27_workbench(fixture, root, color)
        elif kind == 'hangar_platform':
            s27_hangar_platform(fixture, gantry, root, color)
        elif kind == 'road_guard':
            s27_road_guard(arena, fixture, root)
    s27_flatten_map(root)
    if os.environ.get('RMUC_AO', '1') != '0':
        PRE_EXPORT[Path(arena['asset']).stem] = s27_bake_ao
        EXPORT_OPTIONS[Path(arena['asset']).stem] = dict(export_image_format='JPEG', export_jpeg_quality=90)
    export(Path(arena['asset']).stem)


# ---------------------------------------------------------------------------- robots

S27_KEEP = ('Suspension_', 'Kingpin_', 'InspectionRail_','Wheel_', 'SteerModule_', 'FoldMast_', 'ArmorNumber', 'Aux_', 'Turret', 'GunPitch', 'GunElevator', 'Arm', 'Gripper',
            'CarriedUnit', 'Leg', 'Rotor_', 'Magazine', 'LauncherModule', 'StatusBeacon', 'DroneBay', 'Hangar')


def s27_flatten(body):
    """Keep 2027 launchers, bays, sensors and chassis joints independently addressable."""
    bpy.context.view_layer.update()
    for obj in list(bpy.context.scene.objects):
        if obj.type != 'MESH':
            continue
        parent = obj.parent
        if parent and parent != body and not parent.name.startswith(S27_KEEP+HARDWARE_NODES) and parent.name not in ('Robot', 'Chassis'):
            target = parent
            while target and target != body and not target.name.startswith(S27_KEEP+HARDWARE_NODES):
                target = target.parent
            matrix = obj.matrix_world.copy(); obj.parent = target or body; obj.matrix_world = matrix


def s27_meshes(exclude=()):
    bpy.context.view_layer.update()
    out = []
    for obj in bpy.context.scene.objects:
        if obj.type != 'MESH':
            continue
        node = obj.parent; skipped = obj.name in exclude
        while node and not skipped:
            skipped = node.name in exclude; node = node.parent
        if not skipped:
            out.append(obj)
    return out


def s27_bounds(objects):
    return AssemblyBounds(objects).bounds()


def verify_2027(slot, d):
    """Sampled-pose envelope check against the 2027 construction limits. The heavy's stowed
    size excludes `LauncherModule` (rules: stowed_excludes_launcher_module). Invalid
    geometry is saved in the envelope JSON and then fails the asset build."""
    role = d['role']; env = S27_ENV[role]; issues = []
    stowed_limit = env['hangar']['stowed_m'] if role == 'aerial' else env['stowed_m']
    extended_limit = env['hangar']['extended_m'] if role == 'aerial' else env['extended_m']
    exclude = ('LauncherModule',) if role == 'heavy' else ()
    legged = d.get('chassis_type') == 'wheel_legged'
    pose_inspection(d,True)
    stowed = AssemblyBounds(s27_meshes(exclude)).size()
    pose_inspection(d,False)
    if not all(a <= b+1e-6 for a, b in zip(stowed, stowed_limit)):
        issues.append(f'stowed mesh {[round(v, 3) for v in stowed]} exceeds {stowed_limit}')
    turret = bpy.data.objects.get('Turret'); pitch = bpy.data.objects.get('GunPitch')
    assembly = AssemblyBounds(s27_meshes())
    maximum = assembly.size()
    poses = [(d['leg_min_m'], 0), (d['leg_max_m'], 0)] if legged else [None]
    if legged and d.get('leg_type') == 'serial':
        poses += [(length, k*math.pi/4) for length in (d['leg_min_m'], d['leg_nominal_m']) for k in range(1, 8)]
    low, high = d.get('pitch_limits_rad', [0, 0])
    for legs in poses:
        if legs:
            pose_legs(d, *legs)
        if turret and pitch:
            for yaw in range(0, 360, 15):
                for elevation in (low, 0, high):
                    turret.rotation_euler[2] = math.radians(yaw); pitch.rotation_euler[1] = -elevation
                    maximum = [max(a, b) for a, b in zip(maximum, assembly.size())]
            turret.rotation_euler[2] = 0; pitch.rotation_euler[1] = 0
    if legged:
        pose_legs(d, d['leg_nominal_m'])
    if d.get('arm'):
        arm = d['arm']; lim = arm['limits']
        for slew in (lim[0][0], -math.pi/2, 0, math.pi/2, lim[0][1]):
            for lift in lim[1]:
                for pitch_q in (lim[4][0], 0, lim[4][1]):
                    pose_arm(arm, [slew, lift, lim[2][1], 0, pitch_q, 0, 1])
                    if d.get('arm_count') == 2:
                        pose_arm(d['arm2'], [-slew, lift, d['arm2']['limits'][2][1], 0, pitch_q, 0, 1], 'Aux_')
                    maximum = [max(a, b) for a, b in zip(maximum, assembly.size())]
        pose_arm(arm, arm['stowed'])
        if d.get('arm_count') == 2:
            pose_arm(d['arm2'], d['arm2']['stowed'], 'Aux_')
    measured = [max(0, value-1e-6) for value in maximum]  # float32 vertex precision
    extended_ok = (_s27_construction.extended_envelope_2027(d, env, measured) if role == 'heavy'
                   else all(a <= b+1e-6 for a, b in zip(maximum, extended_limit)))
    if not extended_ok:
        issues.append(f'articulated mesh {[round(v, 3) for v in maximum]} exceeds {extended_limit}')
    envelope = {'slot': slot, 'season': '2027', 'stowed_mesh_m': stowed, 'articulated_mesh_max_m': maximum,
                'stowed_limit_m': stowed_limit, 'extended_limit_m': extended_limit,
                'bare_mass_kg': d.get('bare_mass_kg'), 'referee_mass_kg': d.get('referee_mass_kg'), 'mast_excluded': False}
    if role == 'heavy':
        module = bpy.data.objects['LauncherModule']
        lo, hi = s27_bounds([o for o in module.children_recursive if o.type == 'MESH'])
        envelope.update(launcher_module_excluded=True, launcher_module_mesh_m=[b-a for a, b in zip(lo, hi)],
                        launcher_module_limit_m=env['launcher_module']['stowed_m'])
    if d.get('transform_allowed'):
        pose_transform(d, 1)
        folded = [0, 0, 0]; top = 0.0
        for yaw in range(0, 360, 15):
            for elevation in (-15, -8, 0, 8):
                turret.rotation_euler[2] = math.radians(yaw); pitch.rotation_euler[1] = -math.radians(elevation)
                folded = [max(a, b) for a, b in zip(folded, assembly.size())]
                top = max(top, assembly.bounds()[1][2])
        if top > d['folded_height_m']+1e-6:
            issues.append(f'folded top {top:.3f} exceeds {d["folded_height_m"]}')
        envelope.update(folded_mesh_max_m=folded, folded_top_m=top, folded_height_limit_m=d['folded_height_m'])
        pose_transform(d, 0); turret.rotation_euler[2] = 0; pitch.rotation_euler[1] = 0
    envelope['issues'] = issues
    for issue in issues:
        print('S27 ENVELOPE', slot, issue, flush=True)
    S27_REPORT[slot] = envelope
    (OUT/f'robot-{slot}-envelope.json').write_text(json.dumps(envelope, indent=2))
    if issues:
        raise ValueError(f'2027 model {slot} failed construction envelope inspection: {issues}')


def s27_with_base_builder(build, decorate):
    """Run a 2026 base builder unchanged, adding the 2027 parts just before its envelope
    check; the check, flattening and export then use the 2027 versions."""
    saved = globals()['verify_robot_envelope'], globals()['flatten_static']

    def verify(slot, d):
        decorate(d)
        verify_2027(d['slot'], d)
    globals()['verify_robot_envelope'] = verify; globals()['flatten_static'] = s27_flatten
    try:
        build()
    finally:
        globals()['verify_robot_envelope'], globals()['flatten_static'] = saved


def s27_world(name):
    obj = bpy.data.objects[name]; bpy.context.view_layer.update()
    return obj.matrix_world.translation.copy()


# ---- heavy robots

def s27_launcher_module(d, turret, base_z):
    """Modular 42 mm launcher (rules: fitted at the workbench). Everything here lives under
    `LauncherModule` so the viewer can hide it until the module is fitted: cradle, trunnion
    cheeks and pitch drive (static on the yaw frame) and `GunPitch` with the launcher head,
    friction wheels, barrel, 42 mm speed module, magazine and camera. Its stowed box is
    launcher_module_stowed_m (x from the cradle's rear to the speed module's face)."""
    size = d['launcher_module_stowed_m']; muzzle = d['muzzle_z_m']; reach = d['muzzle_reach_m']
    module = empty('LauncherModule', turret)
    module['stowed_m'] = json.dumps(size); module['mass_kg'] = d.get('launcher_module_kg', 0)
    back = reach-size[0]+.002
    box('ModuleCradlePlate', (.075-back, .26, .012), ((back+.075)/2, 0, base_z+.006), ROBOT_ALUMINUM, module, .003)
    box('ModuleLatchLever', (.03, .09, .014), (back+.016, 0, base_z+.019), ORANGE, module, .003)
    for side in (-1, 1):
        y0 = .122 if side > 0 else -.134
        cheek = c4_local_prism('ModuleCheek', [(-.07, 0), (.07, 0), (.045, muzzle-base_z+.045), (-.045, muzzle-base_z+.045)], .012, CARBON, module, 'y', y0)
        cheek.location = (0, 0, base_z+.012)
        s27_cyl('PitchBearingCap', .022, .008, (0, side*.138, muzzle), ALLOY, module, (math.pi/2, 0, 0), 20, .001)
        box('CheekBrace', (.06, .002, .008), (0, side*.1345, base_z+.045), ALLOY, module, .0005)
    s27_cyl('ModulePitchDrive', .028, .012, (0, -.146, muzzle), MOTOR, module, (math.pi/2, 0, 0), 24, .002)
    s27_cyl('ModulePitchDriveCap', .016, .004, (0, -.1535, muzzle), MOTOR_CAP, module, (math.pi/2, 0, 0), 20)
    pitch = empty('GunPitch', module); pitch.location = (0, 0, muzzle)
    # The old rectangular heel reached into the yaw ring as soon as the
    # head tilted. The relieved cassette clears the rear latch at +45° and
    # leaves the nose above the cradle at -15°. Motors sit inside the rollers.
    profile = [(back,.013),(-.037,-.029),(.096,-.029),(.125,-.015),(.125,.055),
               (.110,.065),(back+.016,.065),(back,.049)]
    for side in (-1,1):
        c4_local_prism('HeadSidePlate',profile,.006,ROBOT_PANEL,pitch,'y',side*.112-.003)
        box('HeadBatten',(.12,.003,.008),(.02,side*.1155,.04),NYLON,pitch,.001)
        s27_cyl('Trunnion',.016,.006,(0,side*.1185,0),ALLOY,pitch,(math.pi/2,0,0),20,.001)
        for x in (-.048,.076,.105):
            s27_cyl('HeadScrew',.004,.003,(x,side*.116,.020),ALLOY,pitch,(math.pi/2,0,0),8)
    box('HeadTopPlate',(.177,.23,.006),(.019,0,.068),CARBON,pitch,.002)
    box('HeadBottomPlate',(.125,.218,.004),(.027,0,-.027),CARBON,pitch,.001)
    c4_ring('BarrelMountBlock',.0265,.031,.024,ALLOY,pitch,.105,20)
    bore=.0235;wheel=.038
    for side in (-1,1):
        y=side*(bore+wheel+.002)
        cyl('FrictionWheel',wheel,.026,(.03,y,0),TYRE,pitch,vertices=28)
        cyl('FrictionHub',wheel*.68,.036,(.03,y,0),ALLOY,pitch,vertices=24)
        cyl('FrictionMotor',wheel*.82,.022,(.03,y,.032),MOTOR,pitch,vertices=24)
    cyl('FeederDial',.035,.016,(-.038,0,.033),ROBOT_MATTE,pitch,vertices=24)
    rigid_launcher(pitch,reach,42)
    # 42 mm magazine on the head (pitches with it), lid at the module's top face.
    top = base_z+size[2]-muzzle
    hopper(pitch,(back+.075,0,.071),.148,.19,top-.071-.013)
    module_details(d,module,pitch,base_z,muzzle,top,back)
    box('VisionCamera', (.034, .03, .03), (.1, .075, .086), ROBOT_MATTE, pitch, .003)
    cyl('VisionLens', .0105, .02, (.125, .075, .086), ROBOT_MATTE, pitch, (0, math.pi/2, 0), 16)
    s27_cyl('VisionGlass', .008, .002, (.136, .075, .086), LENS, pitch, (0, math.pi/2, 0), 16)
    return module, pitch


def spec_heavy_2027(d):
    """Heavy robot: the engineer chassis and arm(s) of its base model with the lift mast(s)
    at the front corners (arm.base_m), a gimbal dock on a central column (Turret, coaxial
    with the engine's muzzle pivot) and the modular 42 mm launcher under LauncherModule
    (hidden by the viewer until fitted)."""
    reset(); root = empty('Robot'); body = empty('Chassis', root)
    root['season'] = '2027'; root['launcher'] = d['launcher']
    deck = mecanum_chassis(2, d, body)
    engineer_arm(d, body)
    if d.get('arm_count') == 2:
        engineer_arm(d, body, 'Aux_', 'arm2')
    for key in ('arm', 'arm2'):
        if d.get(key):
            # Carbon plate under the top deck carrying the corner slew bearing past its edge.
            x, y, _ = arm_mount(d[key])
            box('CornerMountPlate', (.16, .16, .004), (x, y, deck-.002), CARBON, body, .002)
    dock = deck+.28
    # The dock stands on its own column at the chassis centre, clear of the arm(s).
    box('GimbalColumn', (.05, .05, dock-deck), (0, 0, (dock+deck)/2), ROBOT_ALUMINUM, body, .003)
    box('GimbalColumnFoot', (.11, .11, .012), (0, 0, deck+.006), ROBOT_ALUMINUM, body, .002)
    for k in range(4):
        a = k*math.pi/2
        box('GimbalColumnGusset', (.04, .006, .06), (.045*math.cos(a), .045*math.sin(a), deck+.042), ROBOT_ALUMINUM, body, .001).rotation_euler[2] = a
    box('GimbalColumnHead', (.12, .12, .012), (0, 0, dock-.006), ROBOT_ALUMINUM, body, .002)
    # Yaw drive hangs static under the column head and turns the ring by belt, so nothing
    # that yaws reaches past 0.205 m from the axis (the magazine tipped back at full
    # elevation) except the launcher's barrel.
    gm6020('YawMotor', (-.07, 0, dock-.03), (0, 0, -1), body)
    # Bare gimbal (stays visible without the module): hollow yaw ring, dock frame, guide
    # pins, module connector and latches.
    turret = empty('Turret', body)
    s27_ring_z('YawRing', .045, .085, .016, dock+.002, ALLOY, turret)
    s27_ring_z('YawRingCover', .045, .09, .004, dock+.018, CARBON, turret)
    plate = dock+.022
    for x0, x1, y0, y1 in ((.05, .105, -.105, .105), (-.105, -.05, -.105, .105), (-.05, .05, .05, .105), (-.05, .05, -.105, -.05)):
        box('DockFrame', (x1-x0, y1-y0, .01), ((x0+x1)/2, (y0+y1)/2, plate+.005), CARBON, turret, .002)
    for x in (-.09, .09):
        for y in (-.085, .085):
            s27_cyl('DockGuidePin', .007, .02, (x, y, plate+.02), ALLOY, turret, vertices=12, bevel=.001)
    box('ModuleConnector', (.03, .06, .016), (.07, 0, plate+.018), DARK, turret, .003)
    for side in (-1, 1):
        box('DockLatch', (.04, .012, .02), (0, side*.099, plate+.01), ORANGE, turret, .003)
    box('DockEdge', (.004, .16, .006), (-.107, 0, plate+.007), ALLOY, turret, .001)
    s27_launcher_module(d, turret, plate+.01)
    vtm_camera('VideoTransmitter',(.101,0,dock-.054),body)
    box('VtmBase',(.094,.066,.004),(.082,0,dock-.056),CARBON,body,.001)
    for s in (-1,1):
        bar('VtmBrace',(.021,s*.021,dock-.082),(.085,s*.023,dock-.058),.009,.007,ALLOY,body)
    # Energy-unit cradles behind the gimbal column (as the engineer's) and the referee light bar.
    for i, y in enumerate((-.095, .095)):
        box('UnitCradle', (.10, .10, .012), (-.143, y, deck+.006), ROBOT_ALUMINUM, body, .003)
        for k in range(3):
            a = k*math.tau/3; rod('UnitCradlePost', (-.143+.05*math.cos(a), y+.05*math.sin(a), deck), (-.143+.05*math.cos(a), y+.05*math.sin(a), deck+.06), .004, ROBOT_ALUMINUM, body, 6)
        unit = empty('CarriedUnit_'+str(i), body); unit.location = (-.143, y, deck+.012)
        energy_unit('CarriedEnergyUnit', unit)
    light_bar('LightBar', (-.201, 0, deck+.055), math.pi, body, .061)
    heavy_frame(body,deck,dock)
    verify_2027(d['slot'], d)
    s27_flatten(body)
    export(Path(d['asset']).stem)


# ---- infantry and sentries

def s27_base_design(d):
    """The 2026 design this one was derived from, and the design dict its builder expects."""
    base = CONFIG['robot_designs'][str(d['base_model'])]
    return base, dict(d, base_model=base.get('base_model', d['base_model']))


def s27_sentry_parts(d):
    """Taller 700-round hopper for the sentry."""
    mag = bpy.data.objects['Magazine']; turret = bpy.data.objects['Turret']
    chamber = .12
    lid = chamber*.3+.008
    hopper(mag,(0,0,lid-.001),.081,chamber*1.22,.044)


def s27_complete_infantry(d):
    if d['role']=='sentry':
        s27_sentry_parts(d)


def spec_derived_2027(d):
    base, design = s27_base_design(d)
    if d.get('chassis_type') == 'wheel_legged':
        s27_with_base_builder(lambda: spec_wheel_legged(design), s27_complete_infantry)
    else:
        s27_with_base_builder(lambda: spec_ground_robot(d['slot'], design), s27_complete_infantry)
    bpy.data.objects['Robot']['season'] = '2027'


# ---- aerial systems: hangar + drones

def s27_bay_cells(n):
    """Drone bays on a 2 x 2 grid of 150 mm cells: front-right, front-left, rear-right, rear-left."""
    return [(.075, -.075), (.075, .075), (-.075, -.075), (-.075, .075)][:max(1, min(4, n))]


def spec_hangar_2027(d):
    """S82/83/109. Four fixed wells with a service gallery below them.
    Local +X faces the field. The controller eye faces the gantry at -X.
    """
    reset()
    root = empty('Robot')
    hangar = empty('Hangar',root)
    n = d['drone_count']
    drone = d['drone']
    root['season'] = '2027'
    root['drone_count'] = n
    root['drone_size_m'] = drone['size_m']
    root['drone_asset'] = Path(d['asset']).name.replace('robot-', 'drone-')
    floor = .135
    pad = d['dock_pad_m']
    # The IR window, camera and air intakes are genuinely open. Never fill the
    # entire bay box with a solid block behind the inserts.
    for z,thick in ((.004,.009),(.040,.004),(.124,.011)):
        c4_local_prism('ServiceDeck',clipped(.297,.297,.013),thick,CARBON,hangar,'z',z,.001)
    for s in (-1,1):
        for t in (-1,1):
            x,y = s*.135,t*.135
            s27_cyl('RubberFoot',.0105,.005,(x,y,.0025),RUBBER,hangar,vertices=16,bevel=.001)
            box('CornerPost',(.021,.021,.113),(x,y,.0685),ROBOT_ALUMINUM,hangar,.006)
            for h in (.027,.111):
                box('ShroudKey',(.025,.025,.012),(x,y,h),NYLON,hangar,.003)
            fasteners('CoverBolts',[(s*.147,t*.135,h) for h in (.027,.111)],(s,0,0),hangar,.0029,.0015)
        box('PowerDrawer',(.112,.250,.025),(s*.060,0,.026),NYLON,hangar,.004)
        box('BatteryCleat',(.004,.069,.012),(s*.137,0,.026),LOOM,hangar,.002)
        box('SideFairing',(.250,.006,.111),(0,s*.144,.0685),ROBOT_PANEL,hangar,.002)
        box('LouvreGasket',(.104,.001,.060),(.051,s*.147,.077),MATRIX,hangar,0)
        for j in range(7):
            box('Louvre',(.096,.002,.004),(.051,s*.148,.052+j*.008),NYLON,hangar,.0005)
        box('CarryRecess',(.082,.001,.019),(-.062,s*.147,.078),MATRIX,hangar,.001)
        box('CarryLip',(.080,.002,.005),(-.062,s*.148,.086),ALLOY,hangar,.001)
        for h in (.035,.108):
            fasteners('PanelBolts',[(x,s*.147,h) for x in (-.113,-.007,.113)],(0,s,0),hangar,.0028,.0015)
        # Keep the rear 100 mm window clear for S109.
        for t in (-1,1):
            y = t*.087
            box('FasciaWing',(.007,.074,.078),(s*.139,y,.084),ROBOT_PANEL,hangar,.002)
            box('FasciaInset',(.002,.047,.05),(s*.143,y,.083),NYLON,hangar,.001)
            for j in range(5):
                box('IntakeSlot',(.002,.035,.003),(s*.144,y,.067+.008*j),MATRIX,hangar,.0005)
            box('Keeper',(.004,.014,.031),(s*.146,t*.118,.086),ALLOY,hangar,.001)
        for z in (.051,.116):
            box('EyeCrossbar',(.011,.105,.010),(s*.140,0,z),NYLON,hangar,.002)
    # All three devices remain present for the four-aircraft configuration.
    box('ControllerShoe',(.075,.091,.005),(-.106,0,.064),CARBON,hangar,.001)
    controller = judge_controller(hangar,(-.112,0,.0665),math.pi)
    controller['ir_towards'] = 'gantry'
    box('CameraDeck',(.069,.081,.004),(.100,0,.060),CARBON,hangar,.001)
    vtm_camera('VideoTransmitter',(.107,0,.062),hangar)
    for x in (-.096,.098):
        for y in (-.028,.028):
            box('ServiceStud',(.007,.007,.020),(x,y,.053),ALLOY,hangar,.001)
    power_controller(hangar,(0,.077,.045))
    for s in (-1,1):
        loom('Harness',[(s*.074,.024,.073),(s*.052,.034,.07),(s*.047,.055,.059),
                       (s*.035,.061,.055)],.003,hangar)
    # A 141 mm vehicle leaves only 4.5 mm per side. Neither the cap nor
    # the divider protrudes into the landing envelope, even on the end bays.
    wall = .003
    for s in (-1,1):
        for horizontal in (True, False):
            width = .300 if horizontal else .294
            size = (width,wall,.059) if horizontal else (wall,width,.059)
            x,y = (0,s*.1485) if horizontal else (s*.1485,0)
            box('BayWall',size,(x,y,.1645),ROBOT_PANEL,hangar,.0007)
            box('RimCap',(size[0],size[1],.005),(x,y,.1965),ALLOY,hangar,.0006)
        box('Catch',(.044,.002,.011),(0,s*.148,.167),NYLON,hangar,.0005)
    box('BayDivider',(.294,.003,.049),(0,0,.1595),CARBON,hangar,.0006)
    for s in (-1,1):
        box('BayDivider',(.003,.145,.049),(0,s*.074,.1595),CARBON,hangar,.0006)
    for k,(x,y) in enumerate(s27_bay_cells(4)):
        if k >= n:
            box('BlankingTray',(.141,.141,.008),(x,y,.139),NYLON,hangar,.002)
            c4_local_prism('AccessPanel',clipped(.128,.127,.014),.003,ROBOT_PANEL,hangar,'z',.143,.001).location.xy=(x,y)
            for i in range(-4,5):
                box('HeatSink',(.092,.004,.007),(x,y+i*.011,.149),ROBOT_ALUMINUM,hangar,.001)
            continue
        box('LandingTray',(.142,.142,pad-floor),(x,y,(floor+pad)/2),TYRE,hangar,.001)
        for s in (-1,1):
            box('ChargeContact',(.030,.006,.0006),(x,y+s*.019,pad-.0002),COUPLER,hangar,0)
            for t in (-1,1):
                box('DatumCorner',(.024,.002,.0004),(x+s*.055,y+t*.065,pad-.0001),ORANGE,hangar,0)
                box('DatumCorner',(.002,.024,.0004),(x+s*.066,y+t*.054,pad-.0001),ORANGE,hangar,0)
        s27_flat_text(str(k+1),.024,(x,y,pad+.0001),-math.pi/2,ALLOY,hangar,.00015)
        bay = empty(f'DroneBay_{k}',hangar)
        bay.location = (x,y,pad)
        bay['bay'] = k
        bay['centre_z_m'] = pad+drone['height_m']/2
    verify_2027(d['slot'], d)
    export(Path(d['asset']).stem)


def spec_drone_2027(d):
    """One aerial robot of the system: quadrotor whose overall plan size is drone.size_m,
    every rotor enclosed by a duct ring with grilles above and below (holes under
    guard_hole_m), the seven-LED navigation ring on top, origin at its centre, forward +X.
    Animated nodes Rotor_0..3 (rear-right, rear-left, front-right, front-left)."""
    drone = d['drone']; S = drone['size_m']; half = S/2; rr = drone['rotor_radius_m']
    reset(); root = empty('Drone'); root['season'] = '2027'; root['size_m'] = S; root['system'] = d['slot']
    wall, gap = .0018, .0015
    ri = rr+gap; ro = ri+wall; c = half-ro
    h = drone['height_m']; z0 = -h/2; hd = .55*h; zt = z0+hd; zr = z0+.55*hd
    body = empty('DroneBody', root)
    hole = drone['guard_hole_m']; bar = .00115
    for i, (sx, sy) in enumerate(((-1, -1), (-1, 1), (1, -1), (1, 1))):
        x, y = sx*c, sy*c
        s27_ring_z('GuardDuct', ri, ro-.00045, hd-.0012, z0, ROBOT_PANEL, body, (x, y), 40)
        s27_ring_z('SkidRim', ri, ro, .0017, z0, TYRE, body, (x,y), 40)
        s27_ring_z('GuardSeam', ro-.0005, ro, .0014, z0+hd*.46, NYLON, body, (x,y), 40)
        s27_ring_z('DuctLip', ri-.0008, ro, .0012, zt-.0012, ROBOT_ALUMINUM, body, (x, y), 40)
        grille = []
        for zz in (z0+bar/2, zt-bar/2):
            m = math.floor(ri/hole)
            for k in range(-m, m+1):
                off = k*hole; span = math.sqrt(max(0, ri*ri-off*off))
                grille.append(((x-span, y+off, zz), (x+span, y+off, zz)))
                grille.append(((x+off, y-span, zz), (x+off, y+span, zz)))
        guard = s27_bars('GuardGrille', grille, bar, NYLON, body)
        guard['pitch_m'] = hole
        guard['width_m'] = bar
        guard['inner_radius_m'] = ri
        guard['outer_radius_m'] = ro
        # Clip-on pads run along the wall, clear of the rotor disc.
        for k in range(4):
            a = math.pi/4+k*math.pi/2
            box('CageRib',(.0013,.003,hd-.002),(x+(ro-.0009)*math.cos(a),y+(ro-.0009)*math.sin(a),z0+hd*.5),ALLOY,body,.0003).rotation_euler.z=a
        fasteners('DuctFix',[(x+ri*math.cos(a),y+ri*math.sin(a),zt) for a in (.65,2.74,4.83)],
                  (0,0,1),body,.00125,.0005)
        # Motor on three spokes from the duct ring, below the rotor plane.
        s27_cyl('RotorMotor', rr*.24, .006, (x, y, zr-.0045), MOTOR, body, vertices=16)
        s27_bars('MotorSpoke', [((x, y, zr-.007), (x+ri*math.cos(a), y+ri*math.sin(a), zr-.007)) for a in [k*math.tau/3+math.pi/6 for k in range(3)]], .0016, CARBON, body)
        rotor = empty(f'Rotor_{i}', body); rotor.location = (x, y, zr)
        rotor['spin_sign'] = sx*sy
        for k in range(2):
            outline=[(.06,-.065),(.51,-.15),(.88,-.094),(.966,-.012),(.88,.031),(.51,.06),(.18,.11)]
            blade = c4_local_prism('PropellerBlade',[(a*rr,b*rr) for a,b in outline],.0007,CARBON,rotor,'z',-.00035)
            blade.rotation_euler = (.22*sx*sy,0,k*math.pi)
        s27_cyl('PropHub', .0032, .003, (0, 0, .0005), ALLOY, rotor, vertices=12)
        # Arm from the duct to the central pod.
        outer_joint = (x-sx*(ro-.0006)*.707, y-sy*(ro-.0006)*.707, zt-.002)
        s27_bars('DuctArm', [((sx*.006,sy*.006,zt+.002),outer_joint)], .003, CARBON,body)
        # The edge ties keep the four ducts in one rigid cage.
        if sx>0:
            box('Web',((c-ro)*2+.001,.006,.005),(0,y,z0+hd*.52),NYLON,body,.0006)
        if sy>0:
            box('Web',(.006,(c-ro)*2+.001,.005),(x,0,z0+hd*.52),NYLON,body,.0006)
    # Central pod above the ducts: flight controller, battery, camera, nav light ring on top.
    pod_top = h/2-.0035; px, py = .2*S, .15*S
    c4_local_prism('DronePod', [(px, -py*.7), (px, py*.7), (px*.7, py), (-px, py), (-px, -py), (px*.7, -py)], pod_top-zt-.0005, ROBOT_PANEL, body, 'z', zt+.0005, .0015)
    box('DroneBattery', (px*1.4, py*1.3, .004), (-px*.15, 0, zt+.0025), ROBOT_MATTE, body, .0008)
    s27_cyl('FpvCamera', .0045, .006, (px+.002, 0, (zt+pod_top)/2), ROBOT_MATTE, body, (0, math.pi/2, 0), 14)
    s27_cyl('FpvLens', .0032, .001, (px+.0052, 0, (zt+pod_top)/2), LENS, body, (0, math.pi/2, 0), 14)
    for side in (-1,1):
        box('BatteryLock',(.021,.001,.005),(-.003,side*py,zt+.004),ALLOY,body,.0003)
        for k in range(4):
            box('BoardVent',(.002,.001,.004),(-px+.004+k*.003,side*py,pod_top-.003),MATRIX,body,0)
        if side==1:box('BatteryBand',(.003,py*2,.0008),(-px*.76,0,pod_top),LOOM,body,.0002)
        s27_cyl('Collar',.003,.002,(-px*.74,side*py*.68,pod_top+.0005),ALLOY,body,vertices=10)
    # S80: all seven top-emitting packages share one steady, pure team colour.
    board = empty('NavigationBoard',body)
    board.location.z = pod_top
    s27_cyl('NavLightBase',.01135,.0018,(0,0,.0009),MATRIX,board,vertices=32)
    s27_ring_z('NavLip',.01135,.01195,.0013,.0005,ALLOY,board,segments=32)
    for k in range(7):
        a = k*math.tau/6
        r = .0085 if k<6 else 0.
        led = empty(f'NavLight_{k}',board)
        led.location = (r*math.cos(a),r*math.sin(a),.0018)
        led.rotation_euler.z = a
        box('SMD3528',(.0035,.0028,.0007),(0,0,.00035),NYLON,led,0)
        box('Emitter',(.00335,.0027,.001),(0,0,.0012),NAVIGATION,led,.00015)
    lo, hi = s27_bounds(s27_meshes())
    size = [b-a for a, b in zip(lo, hi)]
    S27_REPORT[f'drone-{d["slot"]}'] = {'size_m': size, 'target_m': S, 'height_m': h, 'centre': [(a+b)/2 for a, b in zip(lo, hi)]}
    print('S27 DRONE', d['slot'], [round(v, 4) for v in size], 'target', S, flush=True)
    if abs(size[0]-S) > .002 or abs(size[1]-S) > .002:
        raise ValueError(f'Drone dimensions {size} exceed planned {S}')
    export('drone-'+Path(d['asset']).stem.split('-', 1)[1])


def season2027_robot(design):
    if design['role'] == 'heavy':
        spec_heavy_2027(design)
    elif design['role'] == 'aerial':
        spec_hangar_2027(design)
        spec_drone_2027(design)
    else:
        spec_derived_2027(design)


def season2027_assets():
    """RMUC_ASSETS=season2027 (or robots2027 / map2027): only the 2027 assets."""
    if 'ROBOT_MATTE' not in globals():
        spec_materials()
    only = set(filter(None, os.environ.get('RMUC_ROBOTS', '').split(',')))
    global BUILDING_ROBOT
    if PARTS & {'season2027', 'robots2027'}:
        BUILDING_ROBOT=True
        for slot, design in CONFIG['robot_designs'].items():
            if design.get('season') == '2027' and (not only or slot in only):
                season2027_robot(design)
        BUILDING_ROBOT=False
    if PARTS & {'season2027', 'map2027'}:
        for data in CONFIG['maps'].values():
            if data.get('season') == '2027':
                chapter4_2027_arena(data)
    for key, value in S27_REPORT.items():
        print('S27 REPORT', key, json.dumps(value), flush=True)
