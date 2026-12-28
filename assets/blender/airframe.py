"""Rotor assemblies and docking hardware shared by both competition seasons.

Loaded by robot_specs.py. All dimensions are metres. Only the blades and their
hub are children of Rotor_*; guards, status lights and motor stators stay put.
"""


def air_ring(name, centre, profile, material, parent, n=48, sweep=math.tau, start=0.):
    """Turn a closed radial/height profile, or cap both ends of a partial turn."""
    x, y, z = centre
    closed = abs(sweep-math.tau) < 1e-8
    count = n if closed else n+1
    verts, faces = [], []
    m = len(profile)
    for i in range(count):
        a = start+sweep*i/n
        verts.extend((x+r*math.cos(a), y+r*math.sin(a), z+h) for r,h in profile)
    for i in range(n):
        j = (i+1)%count
        faces.extend((i*m+k, j*m+k, j*m+(k+1)%m, i*m+(k+1)%m) for k in range(m))
    if not closed:
        faces += [tuple(range(m)), tuple(range(n*m, n*m+m))]
    return c4_mesh(name, verts, faces, material, parent)


def air_propeller(parent, centre, index, radius, count, spin, hub):
    """Tapered, cambered blades, with decreasing pitch from root to tip."""
    rotor = empty(f'Rotor_{index}', parent)
    rotor.location = centre
    rotor['spin_sign'] = spin
    rotor['blade_count'] = count
    rotor['sweep_radius_m'] = radius
    sections = ((.09, .040, .00, .38), (.23, .088, .01, .33), (.52, .095, .02, .23),
                (.76, .077, .00, .18), (.93, .053, -.033, .13), (.992, .020, -.065, .11))
    # The tip curves back against the direction of rotation.
    for blade in range(count):
        angle = blade*math.tau/count + index*.47
        verts, faces = [], []
        for i, (length, chord, sweep, pitch) in enumerate(sections):
            for u,v in ((-1,0),(-.35,.12),(.65,.13),(1,.035),(.8,-.055),(-.6,-.06)):
                x = radius*length
                y = spin*radius*(sweep+chord*(u*math.cos(pitch)-v*math.sin(pitch)))
                z = radius*chord*(u*math.sin(pitch)+v*math.cos(pitch))
                verts.append((x*math.cos(angle)-y*math.sin(angle), x*math.sin(angle)+y*math.cos(angle), z))
            if i:
                a = 6*i
                faces.extend((a+j-6, a+j, a+(j+1)%6, a+(j+1)%6-6) for j in range(6))
        faces.extend((tuple(range(6)), tuple(range(len(verts)-6, len(verts)))))
        c4_mesh('PropellerBlade', verts, faces, ROBOT_ALUMINUM, rotor)
    s27_cyl('PropHub', hub, hub*.89, (0, 0, 0), MOTOR, rotor, vertices=16, bevel=.001)
    s27_cyl('Spinner', hub*.67, hub*.28, (0, 0, hub*.53), ALLOY, rotor, vertices=12, bevel=.001)
    s27_cyl('RotorNut', hub*.35, hub*.20, (0, 0, hub*.74), MOTOR, rotor, vertices=6)


def guard_grids(parent, xy, inner, heights, pitch, thickness, angle):
    """Cut square grids to the duct bore; the maximum open span is pitch minus wire."""
    x,y = xy
    c,s = math.cos(angle),math.sin(angle)
    def point(u,v,z):
        return (x+c*u-s*v, y+s*u+c*v, z)
    bars = []
    m = math.ceil(inner/pitch)-1
    for z in heights:
        for i in range(-m, m+1):
            off = i*pitch
            r = math.sqrt(inner**2-off**2)
            bars.extend([(point(-r,off,z), point(r,off,z)), (point(off,-r,z), point(off,r,z))])
    grid = s27_bars('GuardGrille', bars, thickness, NYLON, parent)
    grid['pitch_m'] = pitch
    grid['width_m'] = thickness
    grid['inner_radius_m'] = inner
    return grid


def air_rotor(d, body, index, xy, plane):
    """Enclosed propulsion pod with structural lips and replaceable side screen."""
    x,y = xy
    center = (x,y,plane)
    radius, blade = d['guard_radius_m'], d['rotor_radius_m']
    pitch = d['guard_mesh_pitch_m']
    half = d['guard_height_m']/2
    light = d['slot'] == 601
    hexacopter = d['rotor_count'] == 6
    rim = .016 if light else .023 if hexacopter else .027
    inner = radius-rim
    assert inner > blade+.008
    # Rounded entry, recessed black edge and a clipped lower diffuser.
    for sign in (-1,1):
        profile = [(inner, half-.021), (inner, half-.006), (inner+.005, half),
                   (radius-.005, half), (radius, half-.005), (radius, half-.023),
                   (radius-.006,half-.026), (radius-.008,half-.021)]
        air_ring('IntakeLip', center, [(r,z*sign) for r,z in profile],
                 ROBOT_ALUMINUM if light and sign==1 else ROBOT_PANEL, body, 56)
        s27_ring_z('EdgeBumper', radius-.006, radius, .007, plane+sign*(half-.026)-.0035,
                   TYRE, body, xy, 56)
    # Horizontal wires are continuous loops. Roll-formed vertical ribs clamp
    # their ends and transfer impacts to the upper and lower load rings.
    span = 2*half-.047
    rows = math.ceil(span/pitch)
    for i in range(1,rows):
        mat = ROBOT_ALUMINUM if i*2==rows else CARBON
        s27_ring_z('ScreenWire', radius-.008, radius-.005, .003, plane-span/2+span*i/rows-.0015, mat, body, xy, 56)
    count = math.ceil(math.tau*(radius-.006)/pitch)
    grille = []
    for k in range(count):
        a = k*math.tau/count
        u,v = x+(radius-.006)*math.cos(a), y+(radius-.006)*math.sin(a)
        grille.append(((u,v,plane-span/2), (u,v,plane+span/2)))
    s27_bars('DuctScreen',grille,.003,CARBON,body)
    axis = math.atan2(y,x)
    guard_grids(body, xy, inner+.002, (plane+half-.007, plane-half+.007), pitch, .0019, axis)
    # Two cable covers are also load-bearing feet of the top light track.
    for k in range(4 if light else 6):
        a = axis+k*math.tau/(4 if light else 6)
        u,v = x+(radius-.005)*math.cos(a), y+(radius-.005)*math.sin(a)
        box('DuctStay',(.009,.019,span+.012),(u,v,plane),ROBOT_ALUMINUM,body,.002).rotation_euler.z=a
        if not k:
            box('IndexTab',(.002,.014,.036),(u+.004*math.cos(a),v+.004*math.sin(a),plane),
                ORANGE,body,.0006).rotation_euler.z=a
    # Surface-emitting team lamps are recessed into the top of the guard.
    # Their combined arc lengths are the active navigation length.
    n = 2 if light else 3 if hexacopter else 1
    r = (radius+inner)/2
    arc = d['nav_light_length_m']/d['rotor_count']/n/r
    for k in range(n):
        a = axis+(k-.5*(n-1))*(arc+.06)-arc/2
        air_ring('TeamNavTop', center, [(r-.004,half),(r+.004,half),(r+.004,half+.002),(r-.004,half+.002)],
                 GLOW,body,max(8,math.ceil(arc*14)),arc,a)
    for k in range(3):
        a = axis+math.pi+.090+k*.082
        box('OrientationMark',(.011,.009,.001),(x+r*math.cos(a),y+r*math.sin(a),plane+half+.0006),
            ALLOY,body,0).rotation_euler.z=a
    # Connect motor and battery deck below the rotating plane. Short
    # diagonal braces bear the guard loads clear of the blades.
    c,s = math.cos(axis),math.sin(axis)
    for offset in (-.013,.013):
        rod('ArmTube',(.114*c-offset*s,.114*s+offset*c,plane-.055),
            (x-offset*s,y+offset*c,plane-.046),.010,CARBON,body,12)
    box('ArmClevis',(.067,.061,.031),(.132*c,.132*s,plane-.055),ROBOT_ALUMINUM,body,.004).rotation_euler.z=axis
    for a in [axis+k*math.pi/2 for k in range(4)]:
        rod('GuardFoot',(x+.028*math.cos(a),y+.028*math.sin(a),plane-.048),
            (x+(inner+.008)*math.cos(a),y+(inner+.008)*math.sin(a),plane-half+.009),
            .0048,ROBOT_ALUMINUM,body,8)
    s27_cyl('BrushlessMotor', .035, .044, (x,y,plane-.035), MOTOR,body,vertices=24,bevel=.003)
    s27_ring_z('BellFlange', .031,.037,.005,plane-.018,ALLOY,body,xy,24)
    s27_cyl('BellDrive', .016,.009,(x,y,plane-.010),CARBON,body,vertices=16)
    spin = (-1 if index%2 else 1) if hexacopter else (1 if x*y>0 else -1)
    air_propeller(body, center, index, blade, 2 if d['slot']==6 else 3, spin, .023)


def air_fairing(body, d):
    """Folded service covers sit outside the two battery cradles."""
    light = d['slot']==601
    six = d['rotor_count']==6
    for side in (-1,1):
        # A long centre spine on the support platform, two compact shoulders
        # on the lightweight quad and a broad 3-piece shell on the base quad.
        tail = -.134 if light else -.182
        nose = .169 if light else .182
        width = .113 if light else .152 if six else .136
        outline = [(tail,.091),(-.095,width),(.068,width),(nose,.071),
                   (nose-.018,.063),(.09,.096),(-.115,.096),(tail+.011,.082)]
        c4_local_prism('SideChine', [(u,side*v) for u,v in outline],.043,ROBOT_PANEL,body,'z',.319,.003)
        panel = [(tail+.008,.092),(-.094,width-.001),(.068,width-.001),(nose-.006,.073),
                 (nose-.026,.067),(.078,.098),(-.105,.098),(tail+.018,.085)]
        c4_local_prism('FairingCap',[(u,side*v) for u,v in panel],.005,
                       ALLOY if six else ROBOT_ALUMINUM,body,'z',.362,.001)
        for i in range(3 if light else 6):
            box('IntakeFin',(.009,width-.102,.003),(-.078+i*.019,side*(width+.101)/2,.367),
                CARBON,body,.0007).rotation_euler.z=side*.19
        for x in (-.113,.089):
            box('BatteryCatch',(.014,.024,.010),(x,side*.094,.367),ORANGE,body,.001)
        bar('SideStrut',(-.095,side*.135,.23),(.085,side*.105,.332),.012,.01,ALLOY,body)
    if six:
        for side in (-1,1):
            box('PowerRail',(.014,.15,.009),(side*.106,0,.375),ALLOY,body,.002)


def air_landing_gear(chassis, d):
    """An outward rake keeps the full yaw and pitch sweep between the skids."""
    # Do not put diagonals through the gun sweep. The inboard attachment
    # stays above the raised launcher, the lower legs stay outside its tip.
    light = d['slot'] == 601
    heavy = d['rotor_count'] == 6
    for side in (-1, 1):
        y = side*d['landing_skid_half_track_m']
        toe = .168 if light else .195 if heavy else .183
        loom('LandingSkid',[(-toe-.023,y,.046),(-toe,y,.018),(toe,y,.018),(toe+.027,y,.046)],
             .010,chassis,CARBON,12)
        for sx in (-1,1):
            foot = (sx*.124,y,.018)
            head = (sx*(.067 if light else .100),y,.338)
            end = (sx*.101,side*.112,.364)
            rod('LandingStrut',foot,head,.009 if light else .011,CARBON,chassis,12)
            bar('LandingClevis',head,end,.021,.019,ROBOT_ALUMINUM,chassis)
            box('LandingFoot',(.059,.031,.020),(foot[0],y,.021),TYRE,chassis,.004)
            rod('SplitCollar',foot,Vector(foot).lerp(Vector(head),.16),.014,ROBOT_ALUMINUM,chassis,14)
            rod('UpperClamp',Vector(foot).lerp(Vector(head),.87),head,.016,NYLON,chassis,14)
            fasteners('ClampBolt',[(foot[0],y+side*.014,.022),(head[0],y+side*.015,.328)],
                      (0,side,0),chassis,.004,.002)
            rod('BridgeBrace',(0,y,.247),head,.006,ALLOY,chassis,10)
            rod('CrossBrace',head,(-end[0],end[1],end[2]),.005,CARBON,chassis,8)
            if heavy:
                box('SkidBlock',(.050,.026,.020),(sx*.056,y,.017),TYRE,chassis,.004)
        bar('LandingBridge',(-.102,y,.247),(.102,y,.247),.013,.014,CARBON,chassis)
        for i in range(3 if heavy else 2):
            box('MaintenanceBand',(.011,.014,.015),(-.018+i*.017,y,.247),ORANGE,chassis,.001)


def bay_apron(hangar, slots):
    """Each well is a 150 mm square. Nothing projects into the flight path."""
    # Rails follow the outside 3 mm collider strips. A thin carbon backing
    # closes the spaces between the heavier inclined aluminium stiffeners.
    for s in (-1,1):
        for vertical in (False, True):
            face = empty('FlightRail',hangar)
            face.rotation_euler.z = math.pi/2 if vertical else 0
            face.location = (-s*.1485,0,0) if vertical else (0,s*.1485,0)
            span = .294 if vertical else .300
            box('RimWeb',(span,.0014,.055),(0,0,.165),CARBON,face,.0004)
            box('RimFoot',(span,.003,.012),(0,0,.141),ROBOT_PANEL,face,.0005)
            box('RimTop',(span,.003,.007),(0,0,.1965),ALLOY,face,.0006)
            for x in (-.075,.075):
                for k in (-1,1):
                    rib = [(x+k*.039,.146),(x+k*.068,.146),
                           (x+k*.068,.195),(x+k*.057,.195)]
                    c4_local_prism('SillGusset',rib,.003,ROBOT_ALUMINUM,face,'y',-.0015)
                for j in range(3):
                    # High-contrast indexing on both sides of the air dam.
                    box('ApronIndex',(.019,.002,.004),(x+(j-1)*.024,0,.153),
                        ORANGE if not j else ALLOY,face,.0004)
                for k in range(slots):
                    box('DockMark',(.010,.002,.018),(x+(k-(slots-1)*.5)*.016,0,.174),
                        ROBOT_ALUMINUM,face,.0005).rotation_euler.y=-.34
    box('BayDivider',(.294,.003,.049),(0,0,.1595),CARBON,hangar,.0006)
    for s in (-1,1):
        box('BayDivider',(.003,.145,.049),(0,s*.074,.1595),CARBON,hangar,.0006)
        box('DividerCrown',(.141,.003,.004),(s*.074,0,.186),ROBOT_ALUMINUM,hangar,.0004)
        box('DividerCrown',(.003,.141,.004),(0,s*.074,.186),ROBOT_ALUMINUM,hangar,.0004)


def service_cell(hangar, slots, x, y, floor):
    """A blank well carries a battery drawer or a serviceable cooling cassette."""
    cell = empty('ServiceCell',hangar)
    cell.location = (x,y,floor)
    c4_local_prism('AuxTray',clipped(.141,.141,.009),.008,NYLON,cell)
    c4_local_prism('AccessPanel',clipped(.127,.127,.014),.018,ROBOT_ALUMINUM,cell,'z',.008,.002)
    fasteners('QuarterTurn',[(sx*.051,sy*.051,.026) for sx in (-1,1) for sy in (-1,1)],
              (0,0,1),cell,.003,.001)
    if slots == 2:
        for s in (-1,1):
            box('Pack',(.096,.047,.021),(0,s*.027,.034),ROBOT_PANEL,cell,.004)
            for i in range(6):
                box('PackCooling',(.005,.037,.004),(-.036+i*.014,s*.027,.045),
                    NYLON,cell,.0007)
        box('Release',(.009,.064,.015),(-.053,0,.033),ORANGE,cell,.001)
        loom('Handle',[(.044,-.045,.031),(.044,-.038,.054),(.044,.038,.054),(.044,.045,.031)],
             .003,cell,ALLOY)
    else:
        s27_cyl('CoolingWell',.048,.004,(0,0,.027),MATRIX,cell,vertices=32)
        s27_ring_z('FanBezel',.045,.052,.006,.029,ALLOY,cell)
        for k in range(7):
            blade = c4_local_prism('FanFin',[(.008,-.004),(.041,.006),(.036,.020),(.009,.006)],
                                   .002,NYLON,cell,'z',.029)
            blade.rotation_euler.z = k*math.tau/7
        s27_cyl('FanBoss',.013,.006,(0,0,.032),MOTOR,cell,vertices=16)
        for r in (.019,.031,.042):
            s27_ring_z('FingerGuard',r-.001,r+.001,.002,.035,ROBOT_ALUMINUM,cell,segments=28)
        for k in range(3):
            a = k*math.tau/3
            rod('GuardSpoke',(0,0,.036),(.05*math.cos(a),.05*math.sin(a),.036),.0012,ALLOY,cell,6)


def bay_case(hangar, slots):
    """A tapered side enclosure between the tray and the battery plinth."""
    for s in (-1,1):
        # Reliefs along the sides leave the controller eye and video windows
        # at either end of the hangar open to the gantry and the field.
        wall = [(-.127,.039),(-.11,.013),(.107,.013),(.127,.039),(.127,.108),
                (.104,.124),(-.104,.124),(-.127,.108)]
        c4_local_prism('SideFairing',wall,.006,ROBOT_PANEL,hangar,'y',s*.142-.003,.0015)
        rim = [(-.126,.066),(-.094,.026),(.099,.026),(.127,.054),
               (.127,.075),(.096,.043),(-.089,.043),(-.126,.09)]
        c4_local_prism('ProtectiveSill',rim,.004,ALLOY,hangar,'y',s*.147-.002,.001)
        for i in range(slots+3):
            x=.020+i*.013
            box('IntakeGasket',(.008,.003,.039),(x,s*.146,.083),MATRIX,hangar,.001).rotation_euler.y=.33
            box('Louvre',(.003,.003,.039),(x+.004,s*.148,.083),ROBOT_ALUMINUM,hangar,.0005).rotation_euler.y=.33
        box('CarryRecess',(.068,.001,.028),(-.052,s*.146,.085),MATRIX,hangar,.0004)
        box('CarryLip',(.073,.004,.008),(-.052,s*.147,.096),ROBOT_ALUMINUM,hangar,.0008)
        box('LockStop',(.019,.002,.005),(-.052,s*.148,.076),ORANGE,hangar,.0005)
        for t in (-1,1):
            x,y = s*.135,t*.135
            box('CornerPost',(.022,.022,.119),(x,y,.0675),ROBOT_ALUMINUM,hangar,.004)
            for h in (.026,.111):
                box('RubberCorner',(.028,.028,.024),(x,y,h),TYRE,hangar,.005)
            for i in range(3):
                box('CornerRib',(.026,.026,.006),(x,y,.052+i*.016),NYLON,hangar,.001)
            fasteners('CapBolts',[(s*.149,t*.135,h) for h in (.026,.111)],(s,0,0),hangar,.003,.001)
            box('ShutterRail',(.006,.010,.067),(s*.146,t*.055,.084),ALLOY,hangar,.001)


def micro_duct(body, drone, index, x, y, z0, zt, radius, count):
    """Guard, grille and moving prop of a dockable aerial robot."""
    rr = drone['rotor_radius_m']
    inner = rr+.0013
    skin = zt-z0
    heavy = count == 2
    assert radius > inner+.0007
    outline = [(inner,z0),(inner,zt-.002),(inner+.0009,zt),(radius,zt),
               (radius-.0004,zt-.002),(radius-.0004,z0)]
    air_ring('GuardDuct',(x,y,0),outline,ROBOT_ALUMINUM if heavy else ROBOT_PANEL,body,32)
    s27_ring_z('SkidRim',inner,radius,.0017,z0,TYRE,body,(x,y),32)
    s27_ring_z('ImpactBand',radius-.0006,radius,.005 if heavy else .0018,
               z0+skin*.37,TYRE if heavy else ALLOY,body,(x,y),32)
    bar = .00115
    grilles = guard_grids(body,(x,y),inner+.0003,(z0+bar/2,zt-bar/2),
                          drone['guard_hole_m'],bar,math.pi/4 if count==3 else 0.)
    grilles['outer_radius_m'] = radius
    for j in range(4):
        a = math.pi/4+j*math.pi/2
        box('WallClip',(.0016,.003,skin-.002),
            (x+(radius-.001)*math.cos(a),y+(radius-.001)*math.sin(a),z0+skin*.5),
            ALLOY,body,.0003).rotation_euler.z=a
    plane = z0+skin*.58
    hub = rr*.165
    # A hub centred above a three-spoke carrier, clear of both grids.
    s27_cyl('RotorMotor', rr*.23,.005,(x,y,plane-.0043),MOTOR,body,vertices=16)
    spokes = [((x,y,plane-.006),(x+inner*math.cos(a),y+inner*math.sin(a),plane-.006))
              for a in (j*math.tau/3+math.pi/6 for j in range(3))]
    s27_bars('MotorSpokes',spokes,.0015,CARBON,body)
    air_propeller(body, (x,y,plane), index, rr, 6-count, 1 if x*y>0 else -1, hub)
    angle = math.atan2(y,x)
    # Hard shoulders over the outside sectors take scuffs at the leading edge.
    if count != 4:
        width = 1.3 if heavy else .73
        air_ring('CornerBumper',(x,y,0),[(inner,zt),(radius,zt),(radius,zt+.001),(inner,zt+.001)],
                 MOTOR_CAP if heavy else ALLOY,body,12,width,angle-width/2)


def micro_pod(body, size, top, floor, slots):
    """Low tapered nose, removable battery and protected forward camera."""
    px = (.26 if slots==4 else .21)*size
    py = (.16 if slots==2 else .137)*size
    plate = [(px,-py*.57),(px,py*.57),(.57*px,py),(-.77*px,py),(-px,.65*py),
             (-px,-.65*py),(-.77*px,-py),(.57*px,-py)]
    c4_local_prism('Keel',plate,.003,CARBON,body,'z',floor,.0005)
    c4_local_prism('FlightPack',plate,top-floor-.003,ROBOT_PANEL,body,'z',floor+.003,.001)
    for s in (-1,1):
        trim = [(-.92*px,.41*py),(-.63*px,py),(.6*px,py),(px,.55*py),
                (.94*px,.36*py),(.51*px,.76*py),(-.63*px,.76*py)]
        c4_local_prism('PackTrim',[(u,v*s) for u,v in trim],.002,ALLOY,body,'z',top-.0017)
        for i in range(4):
            box('VentBlade',(.002,.001,.004),(-px*.56+i*.21*px,s*py,top-.004),MATRIX,body,0)
        box('PackLatch',(.006,.002,.005),(.32*px,s*py,top-.004),ORANGE,body,.0005)
    z = (floor+top)/2
    s27_cyl('FpvCamera',.0046,.006,(px+.002,0,z),MOTOR,body,(0,math.pi/2,0),14)
    s27_cyl('FpvLens',.0032,.001,(px+.0052,0,z),LENS,body,(0,math.pi/2,0),14)
    box('CameraBrow',(.008,.013,.0016),(px+.001,0,z+.0042),ROBOT_ALUMINUM,body,.0003)
    if slots==2:
        for sign in (-1,1):
            box('BrowRail',(.006,.003,.008),(px+.002,sign*.006,z),ALLOY,body,.0005)
