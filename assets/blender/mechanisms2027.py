"""RMUC 2027 outpost and coaxial rune face, manual figs. 4-13, 4-31..34 and 5-17..22.

Executed in build_assets.py. Dimensions are in mm until conversion at the
mesh boundary. +X points towards the viewer. The simulation still supplies
the transforms, ownership, shot planes and progression of the lights.
"""
from mathutils import Matrix


class _Machine(_BaseParts):
    """Keep the fittings of a rigid part in one mesh per finish."""
    def deck(self, finish, z, xy, height):
        self.solid(finish, [(x, y, z) for x, y in xy], [(x, y, z-height) for x, y in xy])

    def flange(self, material, x, y, z, inner, outer, depth, n=48):
        # Shared vertices prevent doubled edges and gaps on the scoring rings.
        vertices, faces = self.parts.setdefault(material, ([], []))
        index = len(vertices)
        for dx, r in ((0, outer), (0, inner), (-depth, inner), (-depth, outer)):
            for i in range(n):
                a = i * math.tau / n
                vertices.append(((x+dx)*.001, (y+r*math.cos(a))*.001, (z+r*math.sin(a))*.001))
        for j in range(4):
            start, end = index+j*n, index+((j+1)%4)*n
            for i in range(n):
                k = (i+1)%n
                faces.append((start+i, start+k, end+k, end+i))

    def marking(self, material, x, y, z, outer, inner=0, n=8):
        """Only the front of the pressure pad has printed rings and screw
        inserts. Extruding ten scoring rings five times would spend over
        15,000 triangles on their hidden backs and edges.
        """
        vertices, faces = self.parts.setdefault(material, ([], []))
        k = len(vertices)
        for r in ((outer, inner) if inner else (outer,)):
            vertices.extend((x*.001, (y+dy)*.001, (z+dz)*.001) for dy, dz in _circle27(r,n))
        if not inner:
            faces.append(tuple(range(k,k+n)))
            return
        for i in range(n):
            a, b = k+i, k+(i+1)%n
            faces.append((a,b,b+n,a+n))

    def strut(self, finish, x, a, b, w, depth):
        dy, dz = b[0]-a[0], b[1]-a[1]
        k = .5*w/math.hypot(dy, dz)
        y, z = -dz*k, dy*k
        self.plate(finish, x, [(a[0]+y, a[1]+z), (b[0]+y, b[1]+z),
                               (b[0]-y, b[1]-z), (a[0]-y, a[1]-z)], depth)

    def folded(self, finish, x, yz, bevel, depth):
        # Outer face, rolled return and back. Use only on convex contours.
        vertices, faces = self.parts.setdefault(finish, ([], []))
        idx, n = len(vertices), len(yz)
        center = sum((Vector(p) for p in yz), Vector((0, 0))) / n
        for dx, inset in ((0, bevel), (-bevel, 0), (-depth, 0)):
            for v in yz:
                y, z = Vector(v)+(center-Vector(v)).normalized()*inset
                vertices.append(((x+dx)*.001, y*.001, z*.001))
        faces.extend([tuple(range(idx, idx+n)), tuple(reversed(range(idx+2*n, idx+3*n)))])
        for j in (idx, idx+n):
            for k in range(n):
                a, b = j+k, j+(k+1)%n
                faces.append((a, b, b+n, a+n))

    def absorb(self, other, matrix):
        """Batch passive parts on the rotor only, never the independent LED groups."""
        for material, (vs, fs) in other.parts.items():
            vertices, faces = self.parts.setdefault(material, ([], []))
            start = len(vertices)
            vertices.extend(tuple(matrix @ Vector(v)) for v in vs)
            faces.extend(tuple(start+i for i in face) for face in fs)


def _outline(w, h, chamfer, y=0, z=0):
    l, r, b, t = y-w/2, y+w/2, z-h/2, z+h/2
    c = chamfer
    return [(l+c,b),(r-c,b),(r,b+c),(r,t-c),(r-c,t),(l+c,t),(l,t-c),(l,b+c)]


def _circle27(r, n, phase=0):
    return [(r*math.cos(phase+i*math.tau/n), r*math.sin(phase+i*math.tau/n)) for i in range(n)]


def outpost_2027():
    """Tower on the existing 100 mm map pedestal. Fig 4-34 uses the highland as zero."""
    reset()
    root = empty('Outpost')
    rotor = empty('ArmorRotor', root)
    geometry = CONFIG['simulation_assumptions']['structure_geometry']
    root['drawing'] = 'RMUC 2027 4-13, 4-34'
    root['top_height_m'] = 1.578
    root['map_plinth_m'] = .100
    rotor['mount_pcd_m'] = .550
    shell = mat('TeamPrimaryShell', (.032,.034,.038), .31, .46)
    black = mat('PostEPDM', (.008,.010,.014), .06, .78)
    steel = mat('PostMachinedLip', (.207,.229,.252), .69, .31)
    door = mat('PostAccessPanel', (.062,.067,.074), .43, .44)
    graphite = mat('PostFoldedAlloy', (.026,.029,.035), .54, .37)
    panel = mat('PostHitPolymer', (.249,.274,.31), .10, .52)
    pilot = mat('DartGuideGreen', (.008,.84,.027), .06, .24, 1.7)
    lamp = mat('TeamGlowPost', (.94,.028,.012), 0, .36, 2.1)
    tower = _Machine(root)
    hub = _Machine(rotor)

    def tier(name, lower, upper, z0, z1, material, sides=6):
        angle = math.pi/sides
        c4_frustum(name, _circle27(lower*.001, sides, angle), _circle27(upper*.001, sides, angle),
                   z0*.001, z1*.001, material, root, .0018)

    # The octagonal pedestal belongs to the arena, not this asset. The
    # levelling shoe embeds its bottom edge slightly to meet the 1.5° court.
    tier('FootPad', 220, 220, 93, 109, black)
    tier('Sill', 220, 217, 109, 126, door)
    tier('Foot', 216, 195, 126, 460, graphite)
    tier('Shoulder', 195, 172, 460, 483, door)
    tier('ShoulderSeal', 173, 172, 483, 493, black)
    tier('Spine', 171, 133, 493, 1149, shell)
    tier('Neck', 117, 108, 1162, 1428, graphite)
    tier('CapJoint', 121, 115, 1422, 1443, black)
    # Removable folded wall panels, countersunk fasteners and three long
    # diffusers. Slightly different pitches track the two metal tapers.
    for i in range(6):
        parts = _Machine(root)
        sides = (-1,1)
        lower = .0545
        upper = .0502
        parts.rect(black, 195, 0, 292, 174, 334, 9, lower, 15)
        parts.rect(door, 196.5, 0, 292, 164, 324, 4, lower, 13)
        parts.rect(graphite, 197, 0, 294, 151, 308, 3, lower, 11)
        parts.rect(black, 174, 0, 826, 104, 646, 8, upper, 9)
        parts.rect(door, 176, 0, 826, 98, 640, 4, upper, 7)
        for s in sides:
            parts.rect(graphite, 174, s*56, 823, 8, 647, 7, upper, 2)
            for z in (148,434):
                parts.disc(steel, 199-z*lower, s*66, z, 4.4, 5)
                parts.disc(black, 200-z*lower, s*66, z, 2.3, 2, 6)
            for z in (533,1114):
                parts.disc(steel, 178-z*upper, s*39, z, 3.2, 4)
        if i%2==0:
            parts.rect(black, 178, 0, 840, 34, 563, 7, upper, 6)
            parts.rect(steel, 179, 0, 840, 27, 547, 5, upper, 3)
            parts.rect(black, 180, 0, 840, 23, 543, 4, upper, 3)
            parts.rect(lamp, 181, 0, 840.5, 16, 539, 3, upper, 2)
            parts.rect(black, 201, 0, 275, 72, 314, 24, lower, 6)
            parts.rect(shell, 207, 0, 276, 58, 297, 12, lower, 5)
            parts.rect(door, 208, 0, 458, 106, 42, 24, lower, 4)
            parts.rect(black, 211, 0, 458, 75, 8, 6, lower, 2)
            parts.rect(black, 209, 0, 122, 82, 17, 12, lower, 4)
            parts.rect(black, 210, 0, 173, 40, 78, 7, lower, 5)
            parts.rect(door, 211, 0, 177, 32, 39, 4, lower, 2)
            parts.rect(steel, 212, 0, 189, 18, 4, 3, lower)
        else:
            # Access cover at the back and service plug under its sill.
            parts.rect(black, 198, 0, 196, 110, 126, 9, lower, 10)
            parts.rect(door, 201, 0, 196, 98, 116, 6, lower, 8)
            parts.rect(black, 204, 0, 175, 63, 78, 6, lower, 6)
            parts.rect(steel, 206, 0, 229, 60, 5, 4, lower, 1)
            for z in range(304,381,12):
                parts.rect(black, 199, 0, z, 86, 5, 3, lower, 2)
            parts.rect(graphite, 179, 0, 540, 75, 111, 10, upper, 6)
            parts.rect(black, 181, 0, 540, 5, 25, 4, upper)
        tower.absorb(parts,Matrix.Rotation(-i*math.tau/6,4,'Z'))
    # Only the narrow bearing race rotates. Three plate carriers reach it
    # at the same height, then step down, across and up to the strike centres.
    for z,r,h,finish in ((1158,136,14,black),(1164,139,6,steel),(1182,137,18,graphite),
                         (1192,141,10,black),(1236,136,44,door),(1246,141,10,black),
                         (1250,138,4,steel),(1265,132,15,graphite)):
        hub.deck(finish,z,_circle27(r,32),h)
    for i,z in enumerate(geometry['outpost_middle_center_m']):
        height=z*1000
        a=-i*math.tau/3
        local=_Machine(rotor)
        # A triangular gusset joins each cantilever to the common race. The
        # 75° return flange leans away from the centre like the drawing.
        branch=height-1216
        local.rect(black,161,0,1216,88,52,34,cut=7)
        local.rect(steel,168,0,1216,69,41,9,cut=5)
        local.rect(graphite,228,0,1216,72,14,64,cut=2)
        local.rect(door,244,0,1216+branch*.18,64,abs(branch)*.36+14,24,cut=5)
        local.rect(black,263,0,1216+branch*.72,64,abs(branch)*.56+18,23,cut=5)
        for s in (-1,1):
            # Side webs are plates in the XZ plane.
            outline=[(144,1200),(202,1200),(237,1202+branch*.48),
                     (252,1214+branch*.64),(228,1228),(144,1228)]
            if i==1:
                outline=[(144,1205),(185,1190),(245,1205),(245,1227),(144,1227)]
            if i==2:
                outline=[(x,2432-h) for x,h in outline]
                outline[2]=(237,1264);outline[3]=(252,1282)
            local.solid(door,[(x,s*41,h) for x,h in outline],[(x,s*36,h) for x,h in outline])
        # Plate datum coincides with the existing finite shot plane. Keep
        # the light/shock frame tilted while the playable area remains flat.
        module=empty(f'OutpostArmor_{i}',rotor)
        module.location=(.2965*math.cos(a), .2965*math.sin(a), z)
        module.rotation_euler[2]=a
        module['strike_size_m']=[.17,.125]
        module['mount_height_m']=[1.114,1.216,1.318][i]
        module['mount_radius_m']=.275
        parts=_Machine(module)
        slope=math.tan(math.radians(15))
        parts.rect(graphite,-18,0,0,182,137,27,slope,8)
        parts.rect(black,-8,0,0,178,132,20,cut=9)
        parts.folded(panel,0,_outline(170,125,9),3,10)
        parts.rect(door,.3,0,0,14,14,1,cut=2)
        parts.rect(steel,.7,0,0,10,10,1,cut=1)
        for s in (-1,1):
            parts.rect(black,-19,94*s,0,17,126,30,slope,3)
            parts.rect(door,-18,94*s,0,14,111,6,slope,3)
            parts.rect(lamp,-17,94*s,0,7,88,4,slope,2)
            for end in (-1,1):
                parts.disc(graphite,.6,s*76,end*52,3,3,8)
                parts.rect(graphite,-22,s*87,end*65,29,14,14,slope,3)
        # Rigid hardware shares draws with the rotor, leaving only the three
        # true armour surfaces attached to their separately named anchors.
        strike=_Machine(module)
        strike.parts[panel]=parts.parts.pop(panel)
        strike.draw()
        local.absorb(parts,Matrix.Translation((.2965,0,z)))
        hub.absorb(local,Matrix.Rotation(a,4,'Z'))
    # The narrow lower panels extend to the lower race. The viewer sees a
    # triangular shroud and a sloped optical dart detector above it.
    tier('Cowl',134,121,1265,1422,door)
    tower.deck(black,1436,_circle27(125,6,math.pi/6),22)
    tower.deck(graphite,1452,_circle27(122,6,math.pi/6),16)
    tower.deck(shell,1553,_circle27(103,6,math.pi/6),111)
    tower.deck(black,1560,_circle27(104,6,math.pi/6),7)
    tower.deck(door,1576,[(54,-106),(75,-94),(75,94),(54,106),(-107,15),(-107,-15)],16)
    tower.deck(black,1578,[(27,-69),(35,-63),(35,63),(27,69),(-75,7),(-75,-7)],3)
    for i in range(3):
        a=-i*math.tau/3
        module=empty(f'OutpostTopArmor_{i}',root)
        module.location=(.095*math.cos(a),.095*math.sin(a),geometry['outpost_top_center_m'])
        module.rotation_euler[2]=a
        parts=_Machine(module)
        parts.rect(black,-1,0,0,145,137,30,cut=9)
        parts.folded(graphite,0,_outline(135,125,7),2,5)
        for s in (-1,1):
            parts.rect(door,4,s*65,0,6,97,8,cut=2)
            parts.rect(black,6,s*65,0,4,72,4,cut=1)
            for dz in (-46,46):
                parts.disc(steel,2,s*54,dz,3.4,3)
        parts.draw()
    # Fig 4-13: 140 x 141 detector, 23 mm side runners and paired slit lights.
    detector=empty('DartDetector',root)
    detector.location=(.097,0,1.520)
    detector.rotation_euler[1]=-math.radians(62.5)
    optic=_Machine(detector)
    optic.folded(black,14,_outline(140,141,7),4,31)
    optic.rect(door,17,0,0,118,116,10,cut=7)
    optic.rect(black,19,0,0,81,85,5,cut=4)
    optic.rect(graphite,20,0,0,72,76,4,cut=4)
    for s in (-1,1):
        optic.folded(graphite,23,_outline(45,141,5,s*94,0),4,37)
        optic.rect(lamp,20,s*65,0,5,55,10,cut=2)
        for h in (-50,50):
            optic.disc(steel,20,s*49,h,3,4)
    optic.draw()
    # Separate slant lens inside the optical shroud. The front face projects
    # the green light downrange independently of the rotating armour.
    tower.rect(black,146,0,1455,76,52,46,cut=11)
    tower.flange(door,155,0,1446,26,34,18,32)
    tower.flange(black,157,0,1446,24,29,7,32)
    tower.disc(pilot,158,0,1446,24,12,40)
    tower.disc(pilot,160,0,1446,20,3,40)
    tower.draw()
    hub.draw()
    EXPORT_OPTIONS['outpost-2027']={'export_texcoords':False}
    export('outpost-2027')


def rune_2027():
    """Build one +X face of the two-sided fan at the game's scoring plane."""
    reset()
    root=empty('RuneFace')
    rotor=empty('RuneRotor',root)
    root['drawing']='RMUC 2027 4-31 to 4-33 and 5-17 to 5-22'
    g=CONFIG['maps']['rmuc2027']['rune']
    radius=g['arm_radius_m']
    rotor['arm_radius_m']=radius
    frame=mat('RuneCasing',(.029,.030,.036),.43,.47)
    plate=mat('RunePolymer',(.079,.080,.086),.11,.68)
    black=mat('RuneGasket',(.010,.011,.015),.18,.70)
    metal=mat('RuneAnodizedLip',(.158,.166,.184),.69,.39)

    def led(name):
        # cloneForTeam shares identical source materials. Every independently
        # addressable channel therefore needs its own material identity.
        return mat('TeamRune'+name,(.98,.017,.01),0,.46,1.45)

    hub=_Machine(rotor)
    # The existing gantry has a bearing 120+30 mm from the central axis.
    # Bridge the remaining 200 mm to this face without drawing a second post.
    hub.disc(metal,-32,0,0,39,168,32)
    hub.flange(black,-116,0,0,36,54,56,28)
    hub.flange(metal,-119,0,0,53,61,9,28)
    hub.flange(frame,-50,0,0,39,89,46,32)
    hub.folded(frame,-13,_circle27(156,10,math.pi/10),6,53)
    hub.folded(black,-9,_circle27(110,10,math.pi/10),3,10)
    hub.folded(metal,-7,_circle27(94,10,math.pi/10),3,4)
    hub.folded(frame,-4,_circle27(89,10,math.pi/10),3,5)
    hub.flange(black,-1,0,0,53,65,4,60)
    hub.flange(metal,-.8,0,0,53,55,3,60)
    hub.disc(black,0,0,0,53,6,60)
    for y,z in _circle27(78,10,math.pi/10):
        hub.disc(black,-1,y,z,5.5,5,10)
        hub.disc(metal,-.4,y,z,2.8,2,6)
    # Fig. 4-33: angular R on the 106 mm black central badge.
    # The badge stays on the axle while the lamp carrier turns.
    badge=_Machine(empty('RuneBadge',root))
    logo=led('Logo')
    badge.plate(logo,.8,[(-33,34),(17,34),(23,33),(29,29),(33,24),(35,18),
                       (34,11),(31,5),(24,-3),(19,-5),(-4,-5),(9,8),(16,8),
                       (20,11),(21,15),(19,19),(16,20),(-3,20),(5,10),(-16,10)],1.1)
    badge.plate(logo,.8,[(-24,8),(7,8),(-6,-6),(-11,-6),(-18,-27),(-34,-27),(-31,-24)],1.1)
    badge.plate(logo,.8,[(.5,-7),(20,-7),(36,-24),(26,-24),(34,-38),(-3,-20),(11,-20)],1.1)
    badge.draw()
    # Folded frame (372 x 382), two open windows and a separate centre
    # chase strip. A single static batch carries all screws and folded edges.
    for i in range(5):
        a=math.tau*i/5
        arm=empty(f'RuneArm_{i}',rotor)
        arm.rotation_euler[0]=a
        arm['housing_width_m']=.372
        arm['housing_height_m']=.382
        arm['centre_strip_m']=.060
        rig=_Machine(arm)
        light=_Machine(arm)
        outline=led(f'Frame_{i}')
        progress=led(f'Progress_{i}')
        # Graduated stroke immediately around the hub for the large rune.
        rig.folded(black,-8,[(-75,149),(-59,102),(59,102),(75,149)],4,64)
        rig.rect(metal,-7,0,138,129,24,6,cut=3)
        light.rect(progress,-5,0,138,120,17,3,cut=2)
        rig.folded(frame,-8,_outline(164,39,9,0,163),4,54)
        light.rect(outline,-5,0,164,143,15,5,cut=2)
        # Central spine has four separately driven LED groups. A group is
        # three fitted arrow diffusers rather than one stick floating in air.
        rig.folded(black,-10,_outline(76,346,5,0,341),4,42)
        rig.rect(frame,-7,0,341,68,332,6,cut=3)
        for k in range(4):
            arrows=_Machine(empty(f'RuneArrow_{i}_{k}',arm))
            diode=led(f'Arrow_{i}_{k}')
            for n in range(3):
                z=173+(k*3+n)*26.8
                arrows.plate(diode,-4,[(-30,z), (0,z+9), (30,z),
                                      (30,z+25.4), (0,z+34.4), (-30,z+25.4)],4)
            arrows.draw()
        for s in (-1,1):
            # Broad rear spar and the folded perimeter channels. The open
            # truss windows between them and the spine remain transparent.
            rig.strut(frame,-27,(s*66,87),(s*174,237),62,53)
            rig.strut(black,-16,(s*60,84),(s*117,162),52,23)
            rig.strut(frame,-13,(s*61,88),(s*115,162),43,14)
            for y,z in [(70,93),(87,119),(105,145)]:
                rig.marking(metal,-11,s*y,z,3.8,n=6)
            points=[(s*65,168),(s*178,339),(s*165,543)]
            for n,(p,q) in enumerate(zip(points,points[1:])):
                thickness=[20,24][n]
                rig.strut(frame,-8,p,q,thickness+21,40)
                rig.strut(black,-6,p,q,thickness+6,5)
                light.strut(outline,-4,p,q,thickness,4)
                # Panel fasteners at the edges of each lamp strip.
                for j in range(5):
                    t=(j+.5)/5
                    z=p[1]*(1-t)+q[1]*t
                    y=p[0]*(1-t)+q[0]*t
                    rig.marking(black,-4,y-s*(thickness*.5+5),z,3.1,n=6)
                    rig.marking(metal,-4.8,y+s*(thickness*.5+5),z,2.7,n=6)
            rig.disc(frame,-8,s*178,339,20.5,40,12)
            for n in range(8):
                rig.marking(black,-5,s*34,191+n*42,2,n=6)
        # Housing split across the target's horizontal diameter. Upper and
        # lower returns lock over the round pressure pad without obscuring it.
        border=[(-55,891),(-168,862),(-186,746),(-186,544),(-51,509),
                (51,509),(186,544),(186,746),(168,862),(55,891)]
        rig.folded(frame,-9,border,6,54)
        rig.folded(black,-60,[(y*.91,700+(z-700)*.93) for y,z in border],5,17)
        rig.flange(metal,-77,0,700,71,80,3,32)
        rig.disc(frame,-77,0,700,70,6,32)
        for s in (-1,1):
            top=[(0,878),(s*53,878),(s*160,850),(s*177,747),(s*157,741),
                 (s*130,821),(s*46,843),(0,848)]
            bottom=[(0,515),(s*44,515),(s*176,551),(s*178,655),(s*156,661),
                    (s*129,581),(s*46,560),(0,556)]
            for polygon in (top,bottom):
                light.plate(outline,-5.5,polygon,5)
            for y,z in ((53,881),(98,870),(143,859),(169,833),(177,788),(182,751),
                        (181,650),(181,591),(173,543),(117,534),(61,519)):
                rig.marking(black,-4.9,s*y,z,3.5)
                rig.marking(metal,-4.3,s*y,z,1.8,n=6)
            # Sealed clamp between the two ports on each side.
            rig.rect(black,-8,s*167,700,27,67,9,cut=4)
            for z in (679,721):
                rig.disc(metal,-6,s*168,z,3.3,3,8)
            for z in (618,654,690,726,762,798):
                rig.rect(black,-63,s*122,z,39,7,3,cut=2)
        target=empty(f'RuneTarget_{i}',arm)
        target.location=(0,0,radius)
        target['physical_diameter_m']=.308
        target['scoring_diameter_m']=.300
        # Physical backing is 308 mm; ten 15 mm radial bands cover the
        # 300 mm scoring aperture in fig. 5-17. No decal spans adjacent arms.
        disc=_Machine(target)
        disc.disc(plate,0,0,0,154,10,64)
        ring=_Machine(target)
        ring.flange(black,-1,0,0,154,161,11,64)
        ring.flange(metal,-2,0,0,161,164,9,64)
        for j in range(1,11):
            ring.marking(black,1.15,0,0,j*15,j*15-1.5,n=52)
        # The three 20 mm rings and four tapered spokes of fig. 5-21
        # are separate from both the small-rune hit and full activation.
        cross=led(f'Target_{i}')
        for r in (35,75,135):
            disc.marking(cross,.45,0,0,r,r-20,n=60)
        for k in range(4):
            c,s=math.cos(k*math.pi/2),math.sin(k*math.pi/2)
            disc.plate(cross,.72,[(y*c-z*s,y*s+z*c) for y,z in
                                  [(50,-5.4),(149,-17.5),(149,17.5),(50,5.4)]],.9)
        disc.marking(led(f'Confirm_{i}'),.96,0,0,149,143,n=60)
        disc.marking(led(f'Ring_{i}'),.96,0,0,20,14,n=32)
        disc.draw()
        light.draw()
        rig.absorb(ring, Matrix.Translation((0,0,radius)))
        hub.absorb(rig, Matrix.Rotation(a,4,'X'))
    hub.draw()
    EXPORT_OPTIONS['rune-2027']={'export_texcoords':False}
    export('rune-2027')
