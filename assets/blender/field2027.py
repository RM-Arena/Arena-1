"""2027 field furniture and stencils. Loaded by season2027.py in the asset builder.
Local coordinates use +X into the field at red base; the blue half is a half-turn copy.
"""
def s27_solid(name, outline, inset, height, material, parent, bottom=0):
    """Two matching loops, e.g. the foot and cap of a tapered precast shell."""
    n = len(outline)
    points = [(x, y, bottom) for x, y in outline] + [(x, y, height) for x, y in inset]
    sides = [(i, (i+1)%n, (i+1)%n+n, i+n) for i in range(n)]
    return c4_mesh(name, points, [tuple(reversed(range(n))), tuple(range(n,2*n)), *sides], material, parent)


def s27_bolts(parent, positions, radius=.007, material=STEEL):
    """Low-profile six-sided heads; no hidden bottom caps."""
    verts, faces = [], []
    for x, y, z in positions:
        i = len(verts)
        for dz in (0, .003):
            for k in range(6):
                a = k*math.pi/3
                verts.append((x+radius*math.cos(a), y+radius*math.sin(a), z+dz))
        faces.extend((i+k,i+(k+1)%6,i+(k+1)%6+6,i+k+6) for k in range(6))
        faces.append(tuple(range(i+6, i+12)))
    if faces:
        c4_mesh('FlushFasteners', verts, faces, material, parent)


def s27_base_plinth(arena, terrain, root):
    """Figs 4-9, 4-10. 1873 × 1609 × 200 mm. The narrow 772 mm end faces the field.
    The skirt follows the 1.5° floor and the bearing surface is level under the turret."""
    team = terrain['id'].split('_')[0]
    point = arena['bases'][team]
    local = s27_local(root, 'BasePlinth_'+team, point, math.pi if team=='blue' else 0)
    top = terrain['elevation']
    # 665 mm from the 1094 mm rear flat to the maximum-width section.
    sign = 1 if team=='red' else -1
    profile = [((x-point[0])*sign,(point[1]-y)*sign) for x,y in terrain['polygon']]
    cap = s27_inset(profile,.058)
    shell = s27_solid('BaseRakedShell', profile, cap, top, KERB, local)
    for v in list(shell.data.vertices)[:6]:
        v.co.z = floor_z(7.5-v.co.y)-floor_z(7.5)-.002
    # Two lower buttresses, each with two cast ribs wrapping its long face.
    for side in (-1,1):
        def mirror(points):
            return [(x,side*y) for x,y in points]
        wing = mirror([(-.039,.797),(.15,.9365),(.682,.642),(.682,.399)])
        s27_solid('BaseButtress',wing,s27_inset(wing,.035),.137,SIDE,local,-.026)
        for x in (.302,.435):
            y = .9365-(x-.15)*.554
            corners = [(x+u*.875+v*.485,y-u*.485+v*.875) for u,v in
                       ((-.041,-.228),(.041,-.228),(.041,.036),(-.041,.036))]
            s27_solid('ButtressBand',mirror(corners),mirror([(a-.018,b-.032) for a,b in corners]),.151,KERB,local,-.025)
    # A recessed service panel and the small wordmark printed on the inclined front face.
    box('ServicePanelSeal',(.105,.206,.002),(-.606,0,top+.001),DARK,local,0)
    box('ServicePanel',(.096,.197,.002),(-.606,0,top+.002),WHITE,local,0)
    s27_bolts(local,[(-.606+x,y,top+.003) for x in (-.036,.036) for y in (-.086,.086)],.004,DARK)
    face = empty('FrontFacePrint',local)
    face.location = (.787,0,.071)
    face.rotation_euler.y = -math.atan2(.058,top)
    c4_text_x('ROBOMASTER',.061,(0,0,0),WHITE_PAINT,face,0)
    # Hatches at the sides of the plinth, plus the narrow return slots for spent projectiles.
    for side in (-1,1):
        inset = empty('BallReturn',local)
        inset.location = (-.482,.724*side,.041)
        inset.rotation_euler.z = side*math.radians(120.36)
        inset.rotation_euler.y = -math.atan2(.058,top)
        box('CollectorSlot',(.004,.38,.046),(0,0,0),RUBBER,inset,0)
        box('CollectorLip',(.008,.396,.006),(.001,0,.024),STEEL,inset,0)
        s27_bars('CollectorRibs',[((.003,y,-.023),(.003,y,.023)) for y in (-.13,0,.13)],.008,STEEL,inset)


def s27_stencils(arena, root):
    """Paint-only symbols on the PVC. Keep the lines above the floor on both halves of the ridge."""
    def stencil(name, x, y, shape, angle=0, scale=1):
        ca, sa = math.cos(angle)*scale, math.sin(angle)*scale
        for mirror in (False,True):
            vs = []
            for a,b in shape:
                u,v = x+ca*a-sa*b, y+sa*a+ca*b
                if mirror:
                    u,v = 28-u,15-v
                vs.append((u-14,7.5-v,c4_ground(arena,u,v)+.008))
            mesh = c4_mesh(name,vs,[tuple(range(len(vs)))],WHITE_PAINT,root).data
            if mesh.polygons[0].normal.z<0:
                mesh.polygons[0].flip()

    # Fig. 4-9 shield, also present on the high point beside the large letter (fig. 4-17).
    shield = [(0,-.144),(.124,-.108),(.119,.026),(.091,.079),(0,.155),(-.091,.079),
              (-.119,.026),(-.124,-.108),(-.104,-.102),(-.002,-.105),(-.002,.11),
              (.069,.054),(.083,.012),(.083,-.082),(-.104,-.131)]
    stencil('SpawnShield',3.889,8.039,shield)
    stencil('HighpointShield',2.073,3.358,shield,math.pi/2,.88)
    # Field R, interlocking upper and lower strokes. Measured from the supplied 4-17 and 4-33 artwork.
    stroke1 = [(-.40,-.40),(.19,-.40),(.30,-.36),(.378,-.284),(.41,-.18),(.40,-.074),
               (.35,.011),(.25,.069),(.12,.082),(-.04,.082),(-.122,.367),(-.377,.367),
               (-.231,-.092),(.138,-.092),(.172,-.134),(.158,-.19),(.105,-.209),(-.29,-.209)]
    stroke2 = [(-.046,.043),(.184,.043),(.387,.22),(.262,.22),(.43,.41),(.058,.22),(.179,.22)]
    for stroke in (stroke1,stroke2):
        stencil('HighpointStencil',1.42,2.82,stroke,scale=.77)
    # Open-end spanner and screwdriver (figs 4-20, 4-27, 4-35).
    wrench = [(-.087,-.255),(-.051,-.255),(-.051,-.161),(0,-.134),(.051,-.161),
              (.051,-.255),(.087,-.255),(.104,-.128),(.038,-.052),(.038,.234),
              (.021,.252),(-.021,.252),(-.038,.234),(-.038,-.052),(-.104,-.128)]
    driver = [(.155,.25),(.203,.25),(.209,.082),(.188,.058),(.188,-.198),(.193,-.203),
              (.19,-.243),(.168,-.243),(.165,-.203),(.17,-.198),(.17,.058),(.149,.082)]
    for x,y,scale in [(2,13.99,.92),(11.80,4.84,.88),(11.70,11.4,.88)]:
        for tool in (wrench,driver):
            stencil('ServiceTools',x,y,tool,scale=scale)
    # Position fiducials, figure 4-29. Inset from the outline and clear of the moving carriage.
    for x,y in [(13.572,7.072),(14.428,7.928),(2.16,12.16),(25.84,2.84)]:
        ring = [(x+.065*math.cos(i*math.tau/24), y+.065*math.sin(i*math.tau/24)) for i in range(24)]
        s27_paint(arena,ring,WHITE_PAINT,root,.008,True)
        s27_paint(arena,[(x-.064,y),(x+.064,y)],WHITE_PAINT,root,.008)


def s27_vent(root, point, yaw, z):
    """Fig. 4-7. Two mesh-covered fan openings in a 219 × 353 mm recessed faceplate."""
    local = s27_local(root,'ReturnFan',point,yaw,z)
    box('FanPlate',(.005,.219,.353),(.001,0,0),STEEL,local,.002)
    for radius, centre in ((.072,.069),(.050,-.0825)):
        s27_cyl('VentDuct',radius,.005,(.004,0,centre),RUBBER,local,(0,math.pi/2,0),20)
        s27_cyl('RotorHub',.015,.004,(.007,0,centre),DARK,local,(0,math.pi/2,0),10)
        grille = []
        for i in range(-3,4):
            r = radius*i/4
            d = math.sqrt(radius**2-r**2)
            grille.extend([((.01,r,centre-d),(.01,r,centre+d)),((.01,-d,centre+r),(.01,d,centre+r))])
        s27_bars('FanGrille',grille,.003,STEEL,local)
    for y in (-.092,.092):
        for zz in (-.157,.157):
            s27_cyl('PlateRivet',.005,.004,(.004,y,zz),DARK,local,(0,math.pi/2,0),6)


def s27_fence(root):
    """2.4 m black perimeter. The broadcast shows uninterrupted sightlines between
    the bolted uprights, with corner splices and a low dark kick plate."""
    for axis,length,offset,count in ((0,28,7.56,14),(1,15,14.06,8)):
        for side in (-1,1):
            run = empty('FenceRun',root)
            run.rotation_euler[2] = axis*math.pi/2
            run.location = (0,offset*side,0) if not axis else (offset*side,0,0)
            box('FencePlinth',(length,.124,.16),(0,0,.08),RUBBER,run,0)
            box('FenceTopRail',(length,.055,.043),(0,0,2.3785),DARK,run,.004)
            xs = [length*(i/count-.5) for i in range(count+1)]
            s27_bars('SteelUprights',[((x,0,.15),(x,0,2.38)) for x in xs],.052,DARK,run)
            s27_bars('RailSplices',[((x-.091,0,2.365),(x+.091,0,2.365)) for x in xs],.070,RUBBER,run)
            s27_bars('FenceShoes',[((x-.098,0,.11),(x+.098,0,.11)) for x in xs],.114,DARK,run)
            s27_bolts(run,[(x+d,0,.167) for x in xs for d in (-.07,.07)])
            # Four tension wires per run instead of a heavy visible square grid.
            s27_bars('SafetyCable',[((-length/2,0,z),(length/2,0,z)) for z in (.19,.78,1.54,2.33)],.003,DARK,run)
