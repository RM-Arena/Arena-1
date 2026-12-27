"""2027 base, manual figs. 4-11 to 4-13. Loaded by build_assets.py.

Local +X faces into the arena. Heights start at the *top* of the map's 200 mm
plinth. Dimensions here are millimetres, converted once at mesh construction.
The reference gives elevations and silhouettes, not the linkage CAD. The
slightly canted hinge axes are fitted to the closed and deployed silhouettes.
"""
from mathutils import Quaternion


class _BaseParts:
    """Accumulate small folded panels and fasteners in a mesh per finish."""
    def __init__(self, parent):
        self.parent = parent
        self.parts = {}

    def solid(self, finish, front, back):
        vertices, faces = self.parts.setdefault(finish, ([], []))
        i, n = len(vertices), len(front)
        vertices.extend(tuple(c * .001 for c in p) for p in front + back)
        faces.extend([tuple(range(i, i+n)), tuple(reversed(range(i+n, i+2*n)))])
        for j in range(n):
            a, b = i+j, i+(j+1) % n
            faces.append((a, b, b+n, a+n))

    def plate(self, material, x, yz, depth=3, slope=0):
        """Outer surface x - slope * z, extruded toward the centre."""
        front = [(x-slope*z, y, z) for y, z in yz]
        self.solid(material, front, [(u-depth, v, w) for u, v, w in front])

    def rect(self, material, x, y, z, w, h, depth=3, slope=0, cut=0):
        l, r, b, t = y-w/2, y+w/2, z-h/2, z+h/2
        points = ([(l+cut, b), (r-cut, b), (r, b+cut), (r, t-cut),
                   (r-cut, t), (l+cut, t), (l, t-cut), (l, b+cut)] if cut else
                  [(l, b), (r, b), (r, t), (l, t)])
        self.plate(material, x, points, depth, slope)

    def disc(self, material, x, y, z, r, depth=2, sides=8):
        self.plate(material, x, [(y+r*math.cos(i*math.tau/sides), z+r*math.sin(i*math.tau/sides))
                                 for i in range(sides)], depth)

    def link(self, material, a, b, width, height):
        """Rectangular hinge lug in a horizontal cross-section."""
        normal = (Vector(b) - Vector(a)).cross(Vector((0, 0, 1))).normalized() * (width/2)
        top = Vector((0, 0, height/2))
        corners = [Vector(a)+normal, Vector(b)+normal, Vector(b)-normal, Vector(a)-normal]
        self.solid(material, [v+top for v in corners], [v-top for v in corners])

    def draw(self):
        for material, (vertices, faces) in self.parts.items():
            c4_mesh(self.parent.name+'_'+material.name, vertices, faces, material, self.parent)


def chapter4_base_2027():
    reset()
    root = empty('Base')
    geometry = CONFIG['simulation_assumptions']['structure_geometry']
    # Match footage shows near-black metal, brighter folded edges, aluminium
    # skids, narrow team-colour diffusers and a separate green dart guide.
    rubber = mat('BaseGaskets', (.009, .010, .013), .08, .78)
    shell = mat('BaseGraphite27', (.043, .048, .057), .42, .42)
    door = mat('BaseShield', (.085, .095, .112), .43, .36)
    metal = mat('BaseMachinedEdges', (.245, .271, .310), .62, .35)
    lamp = mat('TeamGlowBase', (.95, .014, .009), .08, .3, 1.55)
    lens = mat('DartGuideGreen', (.002, .94, .008), .04, .24, 2.8)
    # Three wide plate faces alternate with the three ribbed lamp towers.
    def tier(name, bottom, top, z0, z1, material):
        c4_frustum(name, base_outline(*bottom), base_outline(*top), z0, z1, material, root, .002)

    tier('Anchor', (.469, .340), (.461, .327), 0, .044, rubber)
    tier('Heel', (.455, .324), (.394, .285), .044, .172, shell)
    tier('ArmourBed', (.345, .239), (.299, .231), .172, .282, rubber)
    tier('Reactor', (.175, .124), (.122, .085), .282, .825, shell)
    tier('Lintel', (.202, .115), (.208, .116), .819, .845, rubber)
    tier('Canopy', (.208, .116), (.167, .100), .845, .860, door)
    tier('Shoulder', (.165, .096), (.105, .071), .860, .885, shell)
    tier('Collar', (.108, .073), (.106, .073), .885, .905, rubber)
    tier('HeadPost', (.078, .050), (.071, .046), .905, 1.001, metal)

    def plate_mount(k, angle, lower):
        # The outward active plane runs through the exact centre of the
        # engine's finite plate. The housing and gasket sit behind that plane.
        radius = geometry['base_lower_radius_m'] if lower else .095
        z = geometry['base_lower_center_above_pedestal_m' if lower else 'base_top_center_above_pedestal_m']
        width = geometry['base_lower_width_m']*1000 if lower else 135
        height = geometry['armor_height_m']*1000
        mount = empty(('LowerArmor_' if lower else 'TopArmor_')+str(k), root)
        mount.location = (radius*math.cos(angle), radius*math.sin(angle), z)
        mount.rotation_euler = (0, -math.radians(15) if lower else 0, angle)
        mount['active_width_m'] = width*.001
        mount['active_height_m'] = height*.001
        p = _BaseParts(mount)
        p.rect(rubber, -5, 0, 0, width+20, height+16, 30, cut=12)
        p.rect(door, -2, 0, 0, width+8, height+6, 8, cut=9)
        p.rect(shell, 0, 0, 0, width, height, 7, cut=7)
        for side in (-1, 1):
            y = side*(width/2+2)
            p.rect(rubber, 3, y, 0, 13, 77, 10, cut=4)
            p.rect(lamp, 4, y, 0, 5, 62, 3, cut=2)
            for dz in (-50, 50):
                p.disc(rubber, 1, y-side*20, dz, 3)
        if lower:
            p.rect(rubber, 1, 0, 0, 49, 49, 2, cut=6)
            p.rect(door, 2, 0, 0, 43, 43, 2, cut=4)
            p.rect(WHITE, 3, 0, 0, 10, 10)
        p.draw()

    def apron(face, k):
        p = _BaseParts(face)
        # Recess under the doors. The centre of the lower target remains clear.
        p.rect(rubber, 465, 0, 98, 317, 196, 36, .216, 7)
        p.rect(door, 470, 0, 43, 301, 78, 19, .216, 5)
        p.rect(rubber, 473, 0, 32, 55, 12, 4, .216)
        p.rect(metal, 474, 0, 32, 38, 4, 2, .216)
        p.rect(shell, 467, 0, 142, 272, 105, 17, .216, 6)
        # Folded white R and the narrow wordmark on the removable front flap.
        if k == 0:
            p.plate(WHITE, 469, [(-45,177),(31,177),(46,164),(46,150),(35,139),
                                (1,139),(-13,153),(24,153),(24,160),(-30,160)], 1, .216)
            p.plate(WHITE, 469, [(-41,151),(-21,151),(-7,137),(-22,137),
                                (-22,117),(-41,117)], 1, .216)
            p.plate(WHITE, 469, [(-2,135),(23,135),(42,117),(17,117)], 1, .216)
            label = c4_text_x('ROBOMASTER', .021, (.447,0,.101), WHITE, face, .00045)
            label.rotation_euler[0] -= math.atan(.216)
            label.scale.x = 1.33
        else:
            p.rect(rubber, 468, 0, 144, 194, 74, 5, .216, 5)
            p.rect(door, 470, 0, 144, 181, 62, 5, .216, 5)
        # Braced core and corrugated red/blue column visible through the open doors.
        p.rect(rubber, 199, 0, 589, 167, 467, 65, cut=24)
        p.rect(door, 205, 0, 592, 153, 418, 12, cut=10)
        for y in range(-60, 61, 20):
            p.rect(lamp, 207, y, 589, 17, 384, 5)
        for sign in (-1, 1):
            def mirror(points):
                return [(sign*y, z) for y, z in points]
            p.plate(shell, 468, mirror([(149,0),(346,0),(306,278),(149,278)]), 98, .227)
            p.plate(door, 474, mirror([(174,4),(341,4),(299,277),(174,277)]), 12, .227)
            p.plate(rubber, 475, mirror([(340,1),(352,1),(310,277),(299,277)]), 13, .227)
            p.rect(metal, 475, sign*161, 140, 5, 271, 4, .227)
            p.plate(rubber, 262, mirror([(115,282),(185,282),(156,832),(119,832)]), 72, .124)
            p.plate(metal, 265, mirror([(123,293),(167,293),(148,826),(123,826)]), 7, .124)
            for height, rise in ((495, -20), (680, 21)):
                p.plate(door, 224, mirror([(50,height),(137,height+rise),
                                          (137,height+rise+13),(50,height+13)]), 20)
                p.disc(rubber, 226, sign*62, height+6, 4)
            p.plate(shell, 108, mirror([(80,887),(107,887),(68,994),(43,994)]), 123)
            p.rect(lamp, 239, sign*65, 866, 4, 23)
        p.rect(shell, 244, 0, 803, 147, 49, 64, cut=7)
        p.rect(rubber, 233, 0, 863, 145, 52, 89, cut=6)
        p.rect(door, 237, 0, 866, 121, 30, 7, cut=4)
        p.draw()

    def ribbed_tower(angle, k):
        # Each corner has one continuous LED behind a deep, finned grille.
        tower = empty('CornerTower_'+str(k), root)
        tower.rotation_euler[2] = angle
        p = _BaseParts(tower)
        p.plate(rubber, 597, [(-85,0),(85,0),(146,103),(92,359),
                             (-92,359),(-146,103)], 128, .31)
        p.plate(metal, 603, [(-78,3),(78,3),(136,103),(87,365),
                            (-87,365),(-136,103)], 20, .31)
        p.plate(door, 607, [(-70,9),(70,9),(124,105),(84,353),
                           (-84,353),(-124,105)], 9, .31)
        p.rect(rubber, 615, 0, 209, 147, 293, 35, .31, 18)
        p.rect(metal, 618, 0, 212, 98, 275, 10, .31, 9)
        p.rect(door, 620, 0, 207, 75, 257, 5, .31, 7)
        p.plate(shell, 508, [(-210,280),(210,280),(125,835),(-125,835)], 107, .282)
        p.plate(rubber, 514, [(-118,366),(118,366),(86,812),(60,840),
                              (-60,840),(-86,812)], 36, .282)
        for side in (-1, 1):
            for j in range(7):
                y = side*(23+11*j)
                p.rect(door if j%2 else shell, 532, y, 586, 6, 420-j*9, 23, .282)
            p.rect(metal, 619, side*59, 211, 4, 253, 7, .31)
        p.rect(shell, 540, 0, 595, 41, 463, 44, .282, 6)
        p.rect(lamp, 542, 0, 603, 22, 410, 7, .282, 4)
        p.draw()

    def shield(face, k, index, side):
        # A local-Z hinge rotates in Three.js around glTF's local Y. Cancel
        # the bind pose below the hinge to author the leaf in face coordinates.
        pivot = Vector((.318, side*.256, .283))
        axis = Vector((-.215, side*.173, 1)).normalized()
        bind = Vector((0, 0, 1)).rotation_difference(axis)
        joint = empty(f'BaseShell_{k}_{index}', face)
        joint.location = pivot
        joint.rotation_mode = 'QUATERNION'
        joint.rotation_quaternion = bind
        joint['swing'] = side
        joint['open_radians'] = 1.15
        # Child mesh names must not start with BaseShell_, the runtime joint prefix.
        leaf = empty(f'ShieldLeaf_{k}_{index}', joint)
        leaf.rotation_mode = 'QUATERNION'
        leaf.rotation_quaternion = bind.inverted()
        leaf.location = -(bind.inverted() @ pivot)
        for frame in range(1, 47):
            joint.rotation_quaternion = bind @ Quaternion((0, 0, 1), side*1.15*(frame-1)/45)
            joint.keyframe_insert('rotation_quaternion', frame=frame)
        joint.rotation_quaternion = bind
        p = _BaseParts(leaf)
        def skin(material, x, points, depth):
            p.plate(material, x, [(side*y, z) for y, z in points], depth, .268)
        # Wide hinged panels. The stepped lower lip masks the plate until deployment.
        skin(rubber, 472, [(2,201),(142,201),(142,282),(266,282),(174,830),
                           (125,845),(2,845)], 21)
        if side == 1:
            # Overlap the seal behind the centre seam at target height so the
            # lower armour's white registration mark only shows on deployment.
            skin(rubber, 451, [(-6,204),(8,204),(8,375),(-6,375)], 5)
        skin(door, 478, [(4,206),(137,206),(137,287),(253,287),(169,824),
                         (121,838),(4,838)], 8)
        skin(shell, 481, [(139,287),(260,287),(173,827),(164,824),(246,298),(139,298)], 8)
        # Dog-leg pressed seam with a dark channel, bright bevel and a hairline lamp.
        profile = [(133,296),(133,399),(71,440),(71,759),(119,788),(119,837)]
        for i, ((y,z),(yy,zz)) in enumerate(zip(profile,profile[1:])):
            for m, x, w, off in ((rubber,480,7,0),(metal,481,2,4)):
                skin(m, x, [(y+off-w/2,z),(yy+off-w/2,zz),(yy+off+w/2,zz),(y+off+w/2,z)], 3)
            if i == 2:
                skin(lamp, 482, [(70,451),(72,451),(72,747),(70,747)], 3)
        for y, z in ((23,318),(109,318),(23,549),(109,549),(23,686),(109,686),(137,796)):
            p.rect(rubber, 480, side*y, z, 5, 5, 3, .268)
        # Inside of the door, including both longitudinal reinforcing ribs.
        for y in (23,144):
            skin(shell, 453, [(y,294),(y+15,294),(y+15,800),(y,800)], 16)
        # The knuckles stay on the canted axis through the full sweep. The
        # two lugs rotate into the aperture, connecting the leaf to the tower.
        for z in (354, 525):
            pin = pivot*1000 + axis*((z-pivot.z*1000)/axis.z)
            end = (449-.268*z, side*151, z)
            p.link(shell, pin, end, 24, 23)
            p.link(metal, pin, end, 25, 7)
            s27_cyl('HingePin', .013, .056, pin*.001, metal, leaf, bind.to_euler(), 12)
        p.draw()

    for k in range(3):
        a = k*math.tau/3
        face = empty(f'BaseFace_{k}', root)
        face.rotation_euler[2] = a
        apron(face, k)
        ribbed_tower(a+math.pi/3, k)
        for index, side in enumerate((-1, 1)):
            shield(face, k, index, side)
        for lower in (True, False):
            plate_mount(k, a, lower)

    # Crossbeam, recessed strips and capped ends. Side profile and 27.5 degree
    # upward-facing dart plate follow figs. 4-11 and 4-13.
    p = _BaseParts(root)
    for sign in (-1, 1):
        def mirrored(points):
            return [(sign*y, z) for y, z in points]
        p.plate(rubber, 55, mirrored([(78,1003),(173,1003),(188,979),(441,979),
                                   (482,1069),(482,1122),(427,1122),(417,1095),(78,1095)]), 138)
        p.plate(shell, 62, mirrored([(104,1021),(468,1021),(486,1060),(486,1123),
                                  (427,1123),(419,1098),(104,1098)]), 25)
        p.rect(door, 69, sign*264, 1068, 321, 47, 137, cut=5)
        p.rect(metal, 71, sign*270, 1077, 294, 4, 4)
        p.rect(rubber, 72, sign*270, 1040, 300, 11, 7)
        p.rect(metal, 73, sign*270, 1041, 280, 3, 4)
        p.plate(door, 83, mirrored([(409,983),(447,983),(490,1062),(490,1128),
                                  (415,1128),(407,1118),(424,1118),(424,1051)]), 187)
        p.rect(rubber, 85, sign*452, 1092, 48, 41, 6, cut=5)
        p.rect(metal, 86, sign*452, 1093, 40, 33, 3, cut=4)
        p.rect(shell, 87, sign*452, 1093, 34, 27, 3, cut=3)
        # Top access hatch, folded panel seam and two captive screws.
        p.rect(door, 64, sign*265, 1097, 306, 6, 144)
        p.rect(rubber, 48, sign*268, 1101, 292, 3, 109)
        p.rect(shell, 45, sign*268, 1102, 286, 3, 103)
        for y in (182, 373):
            s27_cyl('HatchBolt', .004, .002, (.024, sign*y*.001, 1.104), metal, root, vertices=8)
        for y in range(190,408,27):
            p.rect(door, 50, y*sign, 977, 17, 12, 96, cut=3)
            p.disc(rubber, 72, y*sign, 1060, 3)
    p.plate(shell, 88, [(-121,1093),(-121,1055),(-71,977),(71,977),
                        (121,1055),(121,1093)], 186)
    p.draw()

    cap = empty('DartModule', root)
    pitch = math.radians(27.5)
    cap.rotation_euler[1] = pitch
    # Compensate for the 2 mm chamfer on the rear upper edge.
    cap.location = (-.012, 0, 1.1818-.083*math.sin(pitch)-.081*math.cos(pitch))
    # Local plate centred between two 51 mm shoulders, 25 mm below their rims.
    for sign in (-1, 1):
        box('SensorCheek', (.166,.051,.081), (0,sign*.0955,.0405), shell, cap, .002)
        box('SensorEdge', (.140,.004,.003), (0,sign*.068,.057), lamp, cap, .0008)
    box('SensorPlate', (.159,.14,.056), (0,0,.028), door, cap, .003)
    box('SensorWell', (.087,.088,.004), (0,0,.057), rubber, cap, .003)
    box('Photodiode', (.079,.078,.002), (0,0,.060), shell, cap, .002)
    for x in (-.052,.052):
        for y in (-.048,.048):
            s27_cyl('SensorScrew', .004, .002, (x,y,.0565), rubber, cap, vertices=8)
    guide = empty('DartGuide', root)
    guide.location = (.097, 0, 1.043)
    c4_ring('DartBezel', .027, .038, .013, rubber, guide, 0, 24)
    c4_ring('DartRetainer', .0285, .031, .004, metal, guide, .011, 24)
    s27_cyl('DartLens', .0275, .009, (.009,0,0), lens, guide, (0,math.pi/2,0), 24, .002)

    # Native preview: scrub the same 1.5 s opening played from armor_open_progress.
    scene = bpy.context.scene
    scene.render.fps = 30
    scene.frame_start, scene.frame_end = 1, 46
    scene.frame_set(1)
    scene.unit_settings.system = 'METRIC'
    scene.unit_settings.length_unit = 'MILLIMETERS'
    settings = bpy.context.preferences.filepaths
    previous = settings.save_version
    settings.save_version = 0
    try:
        export('base-2027')
    finally:
        settings.save_version = previous
