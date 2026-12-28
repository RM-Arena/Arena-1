"""RMUC 2027 centre module, figures 4-27 through 4-31.

Loaded into the existing Blender builder. The driveable deck uses the simulator's
piecewise-linear terrain and the two moving targets remain separate GLBs.
All dimensions below are in metres.
"""


def s27_assembly_outline(mark):
    """The open five-point stripe on each side belongs to this deck."""
    return (mark.get('team') in ('red', 'blue') and not mark.get('closed')
            and len(mark['points']) == 5
            and all(abs(x - 14) < 2 and abs(y - 7.5) < 2 for x, y in mark['points']))


def _deck_cut(poly, a, b):
    """Bisect a decal at a slope junction so it cannot bridge the crease."""
    def side(p):
        return (p[0]-a[0])*(b[1]-a[1]) - (p[1]-a[1])*(b[0]-a[0])

    distances = [side(p) for p in poly]
    if min(distances) >= -1e-8 or max(distances) <= 1e-8:
        return [poly]
    halves = ([], [])
    for k, p in enumerate(poly):
        h, t = distances[k-1], distances[k]
        if h*t < 0 and min(abs(h), abs(t)) > 1e-8:
            q = poly[k-1].lerp(p, h/(h-t))
            for half in halves:
                half.append(q)
        if t <= 1e-8:
            halves[0].append(p)
        if t >= -1e-8:
            halves[1].append(p)
    return [face for face in halves if len(face) >= 3]


def s27_highland_deck(arena, deck, root):
    """Cut the flush apron out of the two sloping halves, avoiding coincident faces."""
    apron = next(f['apron'] for f in arena['field_geometry']['fixtures'] if f['kind'] == 'rune_gantry')

    def arc(points, low):
        clipped = [p for p, _ in s27_clip(points, [0]*len(points), low)]
        # Rotate each contour so its two ends terminate on the centre ridge.
        start = next(i for i, p in enumerate(clipped) if p[1] == clipped[i-1][1] == 7.5)
        return clipped[start:]+clipped[:start]

    for low in (True, False):
        edge = arc(deck['polygon'], low)
        cut = arc(apron, low)
        if (edge[0][0] < edge[-1][0]) == (cut[0][0] < cut[-1][0]):
            cut.reverse()
        contour = edge+cut
        c4_prism('HighlandDeck', contour, [floor_z(y)+deck['elevation'] for x, y in contour], ROAD, root)


def s27_assembly_deck(arena, terrain, root):
    """Fig. 4-28/29. Use the collision polygons for all four slopes per team."""
    inner = terrain['polygon']
    z0, z1 = terrain['base_elevation'], terrain['elevation']
    layers = {}

    def panel(poly, heights, material):
        """Split each top face exactly at the court's ridge, including decals."""
        vertices, faces = layers.setdefault(material, ([], []))
        if min(p[1] for p in poly) < 7.5 < max(p[1] for p in poly):
            parts = [s27_clip(poly, heights, low) for low in (True, False)]
        else:
            parts = [list(zip(poly, heights))]
        for part in parts:
            start = len(vertices)
            vertices.extend((x-14, 7.5-y, floor_z(y)+h) for (x, y), h in part)
            faces.append(tuple(range(start, len(vertices))))

    panel(inner, [z1]*len(inner), KERB)
    gantry = next(f for f in arena['field_geometry']['fixtures'] if f['kind'] == 'rune_gantry')
    apron = gantry['apron']
    ramps = {t['id']: t for t in arena['terrain'] if t['id'].startswith('assembly_ramp_')}
    joints = []
    for i, corner in enumerate(apron):
        face = ramps[f'assembly_ramp_{i}']['polygon']
        panel(face, [z1, z1, z0, z0], KERB)
        # The drawing's perimeter projects past the toe of the specified
        # slope. A flush skirt closes the outline without a raised lip.
        skirt = [face[3], face[2], apron[(i+1) % len(apron)], corner]
        panel(skirt, [z0]*4, KERB)
        joints.extend(((face[0], face[1]), (face[0], face[3]), (face[2], face[3])))

    # Fit the joints, fasteners and paint to the ridge and to each slope.
    def surface(mark, material, offset):
        polygons = [mark]
        for a, b in joints:
            polygons = [q for poly in polygons for q in _deck_cut(poly, a, b)]
        for poly in polygons:
            area = sum(p.x*q.y - p.y*q.x for p, q in zip(poly, poly[1:]+poly[:1]))
            if abs(area) > 1e-9:
                panel(poly, [c4_ground(arena, x, y)-floor_z(y)+offset for x, y in poly], material)

    def strip(a, b, width, material, offset):
        a, b = Vector(a), Vector(b)
        dx, dy = (b-a).normalized()
        n = Vector((-dy, dx))*(width/2)
        surface([a-n, a+n, b+n, b-n], material, offset)

    for i, vertex in enumerate(apron):
        toe = ramps[f'assembly_ramp_{i}']['polygon'][3]
        strip(vertex, toe, .006, RUBBER, .0009)
        strip(toe, inner[i], .006, RUBBER, .0009)
        strip(apron[i-1], vertex, .012, DARK, .001)
        a, b = Vector(apron[i-1]), Vector(vertex)
        dx, dy = (b-a).normalized()
        for f in (.12, .88):
            centre = a.lerp(b, f) + .026*Vector((dy, -dx))
            surface([centre+Vector((math.cos(k*math.pi/3), math.sin(k*math.pi/3)))*.008
                     for k in range(6)], STEEL, .0011)

    for mark in arena['field_geometry']['paint']:
        if not s27_assembly_outline(mark):
            continue
        # Both edges use the same mitres, including the diagonal end cuts.
        # Leave the fifth edge open along the gantry.
        inset = mark['width']/2
        outside = list(map(Vector, s27_inset(mark['points'], -inset)))
        inside = list(map(Vector, s27_inset(mark['points'], inset)))
        paint = RED_PAINT if mark['team'] == 'red' else BLUE_PAINT
        for i in range(4):
            surface([outside[i], outside[i+1], inside[i+1], inside[i]], paint, .00096)

        # Tapered heel plate under each tower, between the two team lines.
        origin = Vector(gantry['point'])
        along = (outside[0]-outside[-1]).normalized()
        across = Vector((along.y, -along.x))
        tip = origin + along*1.61
        heel = [outside[0], tip+across*.15, tip-across*.15, 2*origin-outside[-1]]
        surface(heel, STEEL, .0014)
        for a, b in zip(heel, heel[1:]+heel[:1]):
            strip(a, b, .009, DARK, .0018)

        # The assembly card has a white barred circle just inside its long edge.
        sign = -1 if mark['team'] == 'red' else 1
        centre = origin + sign*Vector((1.25, .87))
        directions = [Vector((math.cos(a*math.tau/28), math.sin(a*math.tau/28))) for a in range(28)]
        for a, b in zip(directions, directions[1:]+directions[:1]):
            surface([centre+a*.09, centre+b*.09, centre+b*.077, centre+a*.077], WHITE_PAINT, .00096)
        stroke = Vector((.006, -.077))
        strip(centre-stroke, centre+stroke, .014, WHITE_PAINT, .00096)

    for material, (vertices, faces) in layers.items():
        obj = c4_mesh('AssemblyDeck', vertices, faces, material, root)
        for face in obj.data.polygons:
            if face.normal.z < 0:
                face.flip()


def _gantry_outline(width, depth, corner, x=0, y=0):
    l, r, b, t = x-width/2, x+width/2, y-depth/2, y+depth/2
    c = corner
    return [(l+c,b),(r-c,b),(r,b+c),(r,t-c),(r-c,t),(l+c,t),(l,t-c),(l,b+c)]


def _gantry_girder(name, start, end, width, depth, material, parent):
    delta = Vector(end)-Vector(start)
    o = box(name, (width, depth, delta.length), tuple((Vector(end)+Vector(start))*.5), material, parent, 0)
    o.rotation_euler = delta.to_track_quat('Z', 'Y').to_euler()
    return o


def _gantry_foot(frame, g, side):
    # The top of a fixed bearing must be level despite the double-sloped
    # deck. Extend the footing below the lowest point of the tapered ramp.
    inner, outer = g['pedestal_half_length_m'], g['foot_outer_m']
    width, y = g['foot_half_depth_m']*2, side*g['post_center_m']
    h = g['foot_height_m']
    centre = side*(outer+inner)*.5
    body = _gantry_outline(width, outer-inner, .06, y=centre)
    crown = _gantry_outline(width-.052, outer-inner-.036, .049, y=centre)
    s27_solid('TowerFoot', body, crown, h-.02, KERB, frame, -.15)
    s27_solid('TowerFootSeal', crown, crown, h-.014, RUBBER, frame, h-.02)
    s27_solid('TowerFootCap', crown, s27_inset(crown,.008), h, ALLOY, frame, h-.014)
    box('TowerShoe', (.248,.252,.014), (0,y,h+.007), DARK, frame, .003)
    box('TowerCollar', (.206,.218,.04), (0,y,h+.026), MOTOR, frame, .004)
    s27_bolts(frame, [(x,y+dy,h+.014) for x in (-.111,.111) for dy in (-.111,.111)], .009)
    for sx, paint in ((-1,RED_PAINT),(1,BLUE_PAINT)):
        # Inclined coloured bars on the two faces of each pedestal foot.
        face = empty('TeamFoot', frame)
        face.location = (sx*(width/2-.017), centre, .166)
        face.rotation_euler.z = 0 if sx > 0 else math.pi
        face.rotation_euler.y = -math.atan(.026/(h+.13))
        box('FootBadge',(.004,.233,.278),(.003,0,0),MOTOR,face,0)
        for k in (-1,1):
            shift = .057*k
            c4_strip('FootStroke',[(shift-.035,-.124),(shift+.035,.124)],.026,.002,paint,face,.005)
        # Vented service hatch on the end wall.
        box('AccessPlate',(.141,.005,.172),(.144*sx,side*(outer-.012),.152),DARK,frame,.001)
        for z in (.123,.149,.175,.201):
            box('Louvre',(.103,.008,.009),(.144*sx,side*(outer-.009),z),STEEL,frame,0)
    box('FootEndPost',(.08,.009,.257),(0,side*(outer-.011),.171),MOTOR,frame,0)


def _gantry_post(frame, g, side):
    y, size = side*g['post_center_m'],g['post_size_m']
    bottom, top, hub = g['foot_height_m']+.042,g['post_top_m'],g['hub_height_m']
    centre = (top+bottom)*.5
    box('PostSpine', (size-.012,size-.012,top-bottom), (0,y,centre), DARK,frame,.004)
    # Four aluminium corner extrusions leave a recessed cable chase on
    # each face. Keep these inside the referee's 165 mm square envelope.
    for sx in (-1,1):
        for sy in (-1,1):
            box('PostReturn',(.023,.023,top-bottom), (sx*(size/2-.0115),y+sy*(size/2-.0115),centre),MOTOR,frame,0)
        box('FrontChase',(.002,.038,top-bottom-.048), (sx*(size/2-.0054),y,centre),RUBBER,frame,0)
        box('SideChase',(.045,.002,top-bottom-.048), (0,y+sx*(size/2-.0054),centre),RUBBER,frame,0)
        box('PostRail',(.002,.009,top-bottom-.048), (sx*(size/2-.0054),y+sx*.042,centre),STEEL,frame,0)
    for z in (bottom+.14,hub-.28,hub+.11):
        box('PostTie',(size+.009,size+.009,.024),(0,y,z),REF_GRAY,frame,.002)
    cap = _gantry_outline(size+.006,size+.006,.014,y=y)
    s27_solid('PostCap',cap,s27_inset(cap,.008),top+.022,DARK,frame,top-.005)
    # Triangular ribs below the shaft and shear plates on both flanges.
    joint = side*(g['post_center_m']-size/2)
    for sx in (-1,1):
        c4_local_prism('BearingGusset',[(joint,hub-.272),(joint,hub-.063),(joint-side*.178,hub-.063)],
                       .013, MOTOR,frame,'x',sx*.033-.0065)
        box('ShearPlate',(.008,.172,.14),(sx*.082,y-side*.03,hub),MOTOR,frame,.001)
        for dz in (-.043,.043):
            for dy in (-.052,.052):
                s27_cyl('TieBolt',.009,.005,(sx*.088,y-side*.03+dy,hub+dz),STEEL,frame,(0,math.pi/2,0),6)
    # Cable and clips are kept on the outboard edge of the upright.
    box('Harness',(.024,.016,1.70),(.052,y+side*.081,bottom+.85),RUBBER,frame,.003)
    for z in (bottom+.19,bottom+1.08,bottom+1.54):
        box('HarnessClip',(.034,.019,.015),(.052,y+side*.084,z),STEEL,frame,0)


def _gantry_stage(arena, g, frame):
    """Fig. 4-28. Service trough, two actuator beds and pivot housings."""
    depth, half, top = g['pedestal_half_depth_m'], g['pedestal_half_length_m'],g['pedestal_height_m']
    # Close the gap below the horizontal pedestal on both inclined halves.
    c4_local_prism('AssemblyBase',[(-depth,-.06),(depth,-.06),(depth,top-.024),(depth-.026,top),
                                 (-depth+.026,top),(-depth,top-.024)],2*half,KERB,frame,'y',-half,.004)
    box('BaseRubberEdge',(2*depth+.002,half*2,.015),(0,0,.015),RUBBER,frame,0)
    for sx in (-1,1):
        marking = empty('AssemblyFront',frame)
        marking.location = (sx*(depth+.0007),0,.052)
        marking.rotation_euler.z = 0 if sx==1 else math.pi
        c4_text_x('ROBOMASTER',.050,(0,0,0),WHITE_PAINT,marking,0)
        for sy in (-1,1):
            box('TroughJoint',(.002,.007,.056),(.0005,sy*.565,-.004),DARK,marking,0)
            box('TroughHandle',(.006,.117,.019),(.003,sy*.749,-.003),MOTOR,marking,0)
        # Narrow vertical guards down each long side of the two core stages.
        box('TroughSkirt',(.012,1.37,.093),(sx*(depth-.045),0,top+.0465),DARK,frame,.002)
        box('TroughLip',(.014,1.38,.012),(sx*(depth-.045),0,top+.093),ALLOY,frame,.001)
        for j in (-2,-1,0,1,2):
            box('TroughFlute',(.004,.219,.041),(sx*(depth-.038),j*.268,top+.048),MOTOR,frame,0)

    # CoreCarriage runs 300 mm above the assembly coordinates, with 11 mm
    # slide blocks underneath. Both team origins sit slightly below the
    # middle of the field on its 1.5-degree slope.
    t = arena['assembly_frames']['red']
    slide = floor_z(t['origin'][1])-floor_z(g['point'][1])+.3-.011
    bed = _gantry_outline(.457,1.1,.058)
    s27_solid('CoreStage',bed,s27_inset(bed,.014),slide-.039,MOTOR,frame,top)
    box('CoreBed',(.43,1.036,.017),(0,0,slide-.031),RUBBER,frame,.003)
    for k in range(-3,4):
        x = k*.062
        box('CoreGuide',(.047,1.02,.023),(x,0,slide-.0115),ALLOY if k%2 else DARK,frame,.002)
    for sign, paint in ((-1,RED_PAINT),(1,BLUE_PAINT)):
        for y in (-.51,.51):
            box('StopIndicator',(.144,.012,.004),(sign*.112,y,slide-.009),paint,frame,0)
        # Ball centre shared with the animated linkage in TechCore.
        x, y = sign*.09,-sign*.77
        box('ActuatorTray',(.277,.219,.021),(x,y,top+.0105),MOTOR,frame,.003)
        s27_bolts(frame, [(x+ix,y+iy,top+.021) for ix in (-.11,.11) for iy in (-.084,.084)], .007)
        s27_cyl('SlewFlange',.093,.029,(x,y,top+.035),DARK,frame,vertices=24,bevel=.003)
        s27_cyl('SlewBand',.085,.013,(x,y,top+.055),STEEL,frame,vertices=24)
        s27_cyl('SlewMotor',.077,.049,(x,y,top+.085),MOTOR,frame,vertices=24,bevel=.003)
        s27_cyl('PivotPin',.018,.124,(x,y,.27),MOTOR,frame,(0,math.pi/2,0),12)
        for side in (-1,1):
            c4_local_prism('PivotEar',[(y-.064,.188),(y+.064,.188),(y+.046,.293),
                                       (y+.023,.315),(y-.023,.315),(y-.046,.293)],
                           .016,DARK,frame,'x',x+side*.055-.008)
            s27_cyl('SlewCap',.029,.012,(x+side*.066,y,.27),STEEL,frame,(0,math.pi/2,0),16)
            s27_cyl('SlewPin',.015,.017,(x+side*.066,y,.27),MOTOR,frame,(0,math.pi/2,0),8)
        bpy.ops.mesh.primitive_uv_sphere_add(segments=16, ring_count=8, radius=.046, location=(x,y,.27))
        finish(bpy.context.object,'RodEnd',STEEL,frame)
        box('SensorBlock',(.06,.13,.069),(-x*1.4,y,.1345),DARK,frame,.003)
        box('SensorStrip',(.004,.078,.011),(-x*1.4-.03*sign,y,.146),paint,frame,0)


def s27_gantry(arena, fixture, root):
    """Local +X points to blue. Local +Y runs along the beam to the blue pad."""
    g=fixture
    frame=s27_local(root,'RuneGantry2027',g['point'],g['yaw'],floor_z(g['point'][1])+g['plinth_top_m'])
    _gantry_stage(arena,g,frame)
    for side in (-1,1):
        _gantry_foot(frame,g,side)
        _gantry_post(frame,g,side)
    hub = g['hub_height_m']
    half = g['post_center_m']-g['post_size_m']/2
    d, h = g['crossbeam_depth_m'],g['crossbeam_height_m']
    box('MainSpar',(d,2*half,h),(0,0,hub),DARK,frame,.005)
    for s in (-1,1):
        box('SparChase',(.003,half*2,.034),(s*(d/2+.001),0,hub),RUBBER,frame,0)
        box('SparCap',(d+.003,half*2,.009),(0,0,hub+s*h/2),MOTOR,frame,0)
        for k in (1,2,3):
            box('SparClip',(d+.017,.018,h+.024),(0,s*k*half/4,hub),REF_GRAY,frame,.001)
    # The shaft sleeves on the separately animated faces start 150 mm
    # from the centre. Keep the gearbox entirely between those two sleeves.
    sy,sx,sz=g['gearbox_m']
    box('Gearbox',(sx,sy,sz),(0,0,hub),DARK,frame,.012)
    for s in (-1,1):
        s27_cyl('BearingBody',.104,.024,(s*(sx/2+.010),0,hub),MOTOR,frame,(0,math.pi/2,0),28)
        s27_cyl('BearingFlange',.068,.008,(s*(sx/2+.026),0,hub),STEEL,frame,(0,math.pi/2,0),28)
        for i in range(6):
            a=i*math.pi/3
            s27_cyl('FlangeBolt',.008,.006,(s*(sx/2+.025),.084*math.cos(a),hub+.084*math.sin(a)),
                    ALLOY,frame,(0,math.pi/2,0),6)
    height=hub+sz/2
    s27_cyl('ShaftDrive',.064,.128,(0,0,height+.064),MOTOR,frame,vertices=20,bevel=.004)
    for j in range(6):
        s27_ring_z('CoolingFin',.063,.071,.006,height+.019+j*.015,STEEL,frame,segments=20)
    box('DriveModule',(.094,.103,.101),(0,.177,hub+.111),DARK,frame,.004)
    return frame


def s27_launch_platform(fixture,gantry,root,color):
    """Fig. 4-30. 400 mm tray, 320 mm marked pad, 40 mm platform thickness."""
    top = floor_z(fixture['point'][1])+fixture['top_m']
    deck=s27_local(root,'HangarPlatform2027',fixture['point'],fixture['yaw'],top)
    half, pad=fixture['size_m'][0]/2,gantry['hangar_pad_m']/2
    post=gantry['hangar_platform_center_m']-gantry['post_center_m']
    mast=gantry['post_size_m']
    shell=_gantry_outline(half*2,half*2,.036)
    s27_solid('TrayPan',s27_inset(shell,.011),shell,-.018,DARK,deck,-.040)
    s27_solid('TrayFascia',shell,shell,-.011,color,deck,-.018)
    s27_solid('TrayTop',shell,s27_inset(shell,.003),-.003,MOTOR,deck,-.011)
    pad_shape=_gantry_outline(2*pad,2*pad,.015)
    s27_solid('LandingPlate',pad_shape,pad_shape,0,color,deck,-.003)
    inset=s27_inset(pad_shape,.011)
    s27_solid('GripInsert',inset,inset,.00045,RUBBER,deck,0)
    s27_flat_text('H',.225,(0,0,.00075),math.pi/2,WHITE_PAINT,deck,0)
    s27_bolts(deck,[(ix,iy,-.003) for ix in (-.174,.174) for iy in (-.158,.158)],.007,STEEL)
    # The cantilever is tied to the post at two heights. Brace plates and
    # the service link remain outboard of the lowest rotating target.
    face=-post+mast*.5
    for z in (-.074,-.337):
        box('BeamClamp',(mast+.019,mast+.019,.047),(-post,0,z),MOTOR,deck,.003)
        box('ClampBridge',(.028,.313,.044),(face+.022,0,z),DARK,deck,.002)
        for s in (-1,1):
            s27_cyl('ClampBolt',.008,.006,(face+.038,s*.141,z),STEEL,deck,(0,math.pi/2,0),6)
    for s in (-1,1):
        y=s*.116
        box('TraySpar',(.338,.032,.045),(face+.183,y,-.0625),DARK,deck,.002)
        _gantry_girder('Outrigger',(face+.027,y,-.336),(.144,y,-.081),.025,.028,MOTOR,deck)
        c4_local_prism('CantileverWeb',[(face+.027,-.319),(.118,-.085),(face+.027,-.085)],
                       .006,DARK,deck,'y',y-.003)
    box('IRCase',(.022,.059,.046),(face+.011,0,.114),MOTOR,deck,.003)
    box('IRGlass',(.003,.045,.029),(face+.023,0,.114),GLASS,deck,0)
    box('StationLight',(.006,.064,.015),(face+.006,0,.164),color,deck,0)
    return deck
