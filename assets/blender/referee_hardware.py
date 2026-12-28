"""Visible equipment of Arena-1's built-in rigs, in Blender metres.

Reference drawings are from the 2027 construction manual, v1.0.0. Features not
dimensioned there (fillets, cable runs, mould parting lines and fastener depths)
are illustrative. No material here is an assertion about measured gloss or EMC.
Loaded in the same Blender namespace as robot_specs and season2027.
"""


# Keep inspection datums and module meshes accessible in the native and GLB
# assets. The browser still colour-batches rigid pieces inside each moving rig.
HARDWARE_NODES = ('LightBar','PowerManagement','JudgeMainControl','SuperCap','ReaderLift',
                  'FieldInteractionModule','LocatorMast','MuzzleSpeedModule','UVCharger','PositioningModule',
                  'VideoTransmitter','ReceiverSection_','ReceiverPost','FlankSocket_')


def hardware_materials():
    global PANEL_FACE, MATRIX, NYLON, COUPLER, NAVIGATION, LOOM
    PANEL_FACE = mat('ArmorFacePolymer', (.019, .021, .026), .08, .74)
    MATRIX = mat('DotMatrixMask', (.004, .005, .007), .02, .68)
    NYLON = mat('GlassFilledNylon', (.088, .098, .11), .01, .79)
    COUPLER = mat('PassivatedBrass', (.55, .33, .12), .52, .54)
    NAVIGATION = mat('TeamNavigation', (1., 0., 0.), 0., .9, 1.)
    LOOM = mat('BraidedSleeve', (.013, .015, .018), .07, .87)


def fasteners(name, points, axis, parent, radius=.0036, height=.002, material=None):
    """Socket-heads as a single mesh. Recess the socket into the head."""
    v, f = [], []
    axis = Vector(axis).normalized()
    side = axis.orthogonal().normalized()
    up = axis.cross(side)
    for p in points:
        k = len(v)
        for z, r in ((0, 1), (.78, 1), (1, .83), (1, .49), (.33, .49)):
            for j in range(6):
                a = j*math.pi/3
                v.append(tuple(Vector(p)+axis*height*z+r*radius*(side*math.cos(a)+up*math.sin(a))))
        for ring in range(4):
            for j in range(6):
                b = k+ring*6
                a, c = b+j, b+(j+1)%6
                f.append((a, c, c+6, a+6))
        f.append(tuple(range(k+24, k+30)))
        f.append(tuple(reversed(range(k, k+6))))
    return c4_mesh(name, v, f, material or MOTOR_CAP, parent)


def loom(name, points, r, parent, material=None, sides=7):
    """Continuous swept cable, using parallel projection at each bend."""
    points = [Vector(p) for p in points]
    v, f = [], []
    side = (points[1]-points[0]).orthogonal().normalized()
    for i, p in enumerate(points):
        axis = (points[min(i+1, len(points)-1)]-points[max(0, i-1)]).normalized()
        side = (side-axis*side.dot(axis)).normalized()
        up = axis.cross(side)
        for j in range(sides):
            a = j*math.tau/sides
            v.append(tuple(p+r*(side*math.cos(a)+up*math.sin(a))))
            if i:
                a, b = i*sides+j, i*sides+(j+1)%sides
                f.append((a-sides, b-sides, b, a))
    f.extend((tuple(reversed(range(sides))), tuple(range(len(v)-sides, len(v)))))
    return c4_mesh(name, v, f, material or LOOM, parent)


def clipped(w, h, c):
    """Symmetric chamfered profile given overall width and height."""
    x, y = w/2, h/2
    return [(-x+c,-y),(x-c,-y),(x,-y+c),(x,y-c),(x-c,y),(-x+c,y),(-x,y-c),(-x,-y+c)]


def plate_bracket(parent):
    # Fig. 3-15 and 3-23. Paired open webs, rear fixing face and two
    # 15 mm mounting ears on 86 mm centres. No chassis part touches the panel.
    for y in (-.043, .043):
        pts = [(-.0585, y, -.023), (-.0585, y, .045), (-.049, y, .060),
               (-.034, y, .060), (-.002, y, -.058)]
        for p, q in zip(pts, pts[1:]):
            bar('BracketWeb', p, q, .010, .005, ROBOT_ALUMINUM, parent, .0008)
        for p, q in [(pts[0],(-.012,y,-.022)), (pts[0],(-.022,y,.008)),
                     ((-.0585,y,.029),(-.022,y,.008)), ((-.0585,y,.041),(-.030,y,.032))]:
            bar('BracketRib', p, q, .006, .004, ROBOT_ALUMINUM, parent, .0007)
        box('BracketFoot', (.034, .015, .005), (-.046,y,-.024), ROBOT_ALUMINUM, parent, .001)
        box('BracketRearEar', (.005, .015, .074), (-.0595,y,.013), ROBOT_ALUMINUM, parent, .001)
        fasteners('M4Rear', [(-.0620,y,.019),(-.0620,y,-.011)], (-1,0,0), parent)
        fasteners('M4Top', [(-.041,y,.0625)], (0,0,1), parent, .0037, .0025)
    box('BracketCatch', (.007,.141,.008), (-.0006,0,-.0575), ROBOT_ALUMINUM, parent, .001)
    box('BracketTopLatch', (.015,.141,.006), (-.035,0,.062), ROBOT_ALUMINUM, parent, .001)
    box('ArmorHarnessSocket', (.018,.031,.012), (-.042,0,.018), NYLON, parent, .001)
    loom('ProtectedCableLoom', [(-.052,0,.017),(-.055,0,.013),(-.057,0,-.004),
                               (-.056,0,-.018),(-.054,0,-.031)], .0033, parent)


def armor_module(d, mount, orientation=None):
    """S117–S128. The simulator's plane and the polymer face coincide.
    The runtime writes the assigned number rather than the robot catalogue ID.
    """
    plate_bracket(mount)
    plate = empty('ArmorPlate', mount)
    plate.rotation_euler = orientation if orientation is not None else (0, -math.radians(15), 0)
    w, h = d['armor_width_m'], d['armor_height_m']
    front = d['armor_hit_face_offset_m']
    plate['size_m'] = [w,h]
    plate['hit_face_offset_m'] = front
    c4_local_prism('ArmorModuleBody', clipped(w+.034,h+.005,.011), .021,
                   ROBOT_MATTE, plate, 'x', -.016, .002)
    c4_local_prism('ArmorHitFace', clipped(w,h,.008), front-.005,
                   PANEL_FACE, plate, 'x', .005, .001)
    # Native inspection number and lamps live on the factory module. The
    # display aperture is kept free of team livery and decorative graphics.
    matrix = d['role'] in ('infantry','sentry','heavy')
    panel_width = .090 if matrix else .119 if w>.2 else .092
    c4_local_prism('DisplayMask', clipped(panel_width, .093, .007), .00045,
                   MATRIX if matrix else WHITE, plate, 'x', front)
    for s in (-1,1):
        y = s*(w/2+.010)
        box('LampSeal',(.006,.013,.084),(.008,y,0),NYLON,plate,.002)
        box('RulebookArmorLamp',(.004,.008,.070),(.012,y,0),GLOW,plate,.0017)
        for z in (-.048,.048):
            box('LampTab',(.006,.011,.011),(.007,y,z),ROBOT_MATTE,plate,.002)
    fasteners('M4Panel',[(front,s*(w/2-.009),t*.048) for s in (-1,1) for t in (-1,1)],
              (1,0,0),plate,.0031,.0012,ROBOT_ALUMINUM)
    anchor = empty('ArmorNumber',plate)
    anchor.location = (front+.0006,0,0)
    anchor.rotation_euler = (math.pi/2,0,math.pi/2)
    anchor['display'] = 'matrix' if matrix else 'film'
    anchor['lamp_spacing_m'] = w+.020
    slot = d['slot']
    digit = slot//10%10 if slot>=2700 else slot//100 if slot>=100 else slot
    curve = bpy.data.curves.new('ArmorID','FONT')
    curve.body = str(digit); curve.size = .088
    curve.align_x = 'CENTER'; curve.align_y = 'CENTER'; curve.extrude = .00015
    label = bpy.data.objects.new('ArmorDigit',curve)
    bpy.context.collection.objects.link(label)
    label.parent = anchor
    curve.materials.append(STATUS_WHITE if matrix else ROBOT_MATTE)
    bpy.context.view_layer.objects.active = label
    bpy.ops.object.select_all(action='DESELECT'); label.select_set(True)
    bpy.ops.object.convert(target='MESH')


def rail_and_foot(mount, width):
    # Rounded sacrificial strip. Its leading tangent (+33.5 mm) is beyond
    # the tilted panel (+26.8 mm); the top is below its lower sight line.
    w = width/2+.0125
    coords = [(-.045,-w),(.004,-w),(.017,-w+.006),(.0225,-w+.019),
              (.0225,w-.019),(.017,w-.006),(.004,w),(-.045,w)]
    loom('RubberCrashRail',[(x,y,-.082) for x,y in coords],.011,mount,TYRE,12)
    for side in (-1,1):
        y = side*.043
        bar('BumperReturn',(-.046,side*w,-.082),(-.046,y,-.034),.013,.009,NYLON,mount)
        box('Insulator',(.036,.017,.008),(-.046,y,-.0305),NYLON,mount,.001)
        box('BumperFerrule',(.017,.023,.022),(-.037,side*w,-.082),NYLON,mount,.005)
        fasteners('CarrierM4',[(-.052,y,-.0345)],(0,0,-1),mount,.0037,.002)


def equip_armor(d, body, deck):
    legged = d['chassis_type']=='wheel_legged'
    travel = d.get('inspection_side_travel_m',0.)
    serial = d.get('leg_type')=='serial'
    for face in range(4):
        flank = face%2
        angle = face*math.pi/2
        mount = empty('ArmorMount_'+str(face),body)
        module = d
        orientation = None
        if d.get('armor_plates'):
            # The rig numbers faces in Blender yaw order, opposite the simulator.
            spec = d['armor_plates'][(-face)%4]
            center, angle, orientation = plate_frame(spec, d['armor_hit_face_offset_m'])
            mount.location = center
            distance, z = math.hypot(center.x, center.y), center.z
            module = dict(d, armor_width_m=2*spec['half_w'], armor_height_m=2*spec['half_h'])
        else:
            offset = d['armor_mount_offset_m']
            if flank:
                offset = d.get('armor_side_mount_offset_m',offset)
            distance = d['chassis_size_m'][flank]/2-d['armor_inset_m']+offset
            z = d['armor_center_z_m']
            if flank:
                z = d.get('armor_side_center_z_m',z)
            mount.location = (distance*math.cos(angle), distance*math.sin(angle),z)
        mount.rotation_euler[2] = angle
        mount['axis_radius_m'] = distance
        armor_module(module, mount, orientation)
        rail_and_foot(mount, module['armor_width_m'])
        if flank and travel:
            # This outrigger has only two datum positions, transport and
            # latched. Never track the suspension or move it during a match.
            mount['inspection_travel_m'] = travel
            plane = d['hip_height_m']+(0 if serial else .034)
            h = plane-z
            block = empty('FlankSocket_'+str(face),body)
            block.rotation_euler[2] = angle
            block.location.z = plane
            start = d['chassis_size_m'][1]/2
            if not serial:
                box('OutriggerTube',(.069,.043,.019),(start-.018,0,0),NYLON,block,.003)
                box('LockPin',(.012,.046,.022),(start+.010,0,0),ALLOY,block,.002)
            rail = empty('InspectionRail_'+str(face),block)
            rail.location.x = start+.014
            if serial:
                # Concentric outrigger inside the hip drive. The inner rod
                # slides into the hollow stator for the transport inspection.
                reach = distance-.045-rail.location.x
                c4_ring('CaptiveAxle',.0009,.0048,reach,ALLOY,rail,0,18)
                c4_ring('OutboardBoss',.0082,.015,.010,NYLON,mount,-.050,20).location.z=h
                for s in (-1,1):
                    bar('ForkedYoke',(-.045,s*.011,h),(-.053,s*.043,.032),.009,.007,ALLOY,mount,.001)
                # A removable cross-pin couples the inner shaft when locked.
                rod('OutriggerPin',(-.045,-.016,h),(-.045,.016,h),.0023,MOTOR_CAP,mount,8)
            else:
                reach = distance-.055-rail.location.x
                box('CaptiveRail',(reach,.034,.014),(reach/2,0,0),ALLOY,rail,.001)
                box('OutboardBoss',(.012,.069,.017),(-.055,0,h),NYLON,mount,.003)
                for s in (-1,1):
                    bar('OutboardStay',(-.055,s*.024,h),(-.055,s*.043,.036),.010,.009,ALLOY,mount,.001)
            rail['packed_length_m'] = reach-travel
            rail['locked_length_m'] = reach
            continue
        # Triangulate onto the rear mounting pads. In four-wheel chassis
        # the ends stop inside the wheel cutouts at full steering lock.
        seat_z = min(.020,deck-z-.004)
        seat_x = -.104 if legged else -.077
        if legged: seat_z = d['hip_height_m']-z
        for s in (-1,1):
            y = s*.043
            bar('FootTie',(seat_x,y,seat_z),(-.055,y,-.030),.014,.009,ROBOT_ALUMINUM,mount)
            bar('BackTie',(seat_x,y,seat_z),(-.069,y,.021),.012,.007,ROBOT_ALUMINUM,mount)
            box('FootPlate',(.012,.018,.043),(-.071,y,.004),ROBOT_ALUMINUM,mount,.002)


def pose_inspection(d, packed):
    """Pose the unpowered rig for the inspection jig, then restore the match rig."""
    pose_post(packed)
    if d.get('chassis_type')!='wheel_legged':
        # On the wheeled infantry the inspection stand compresses the four
        # springs together. Keep the kingpins inside their ordinary stroke.
        if d['role'] in ('infantry','sentry') and d['muzzle_reach_m']>.25:
            stroke=.034 if packed else 0
            for i in range(4):
                carrier = bpy.data.objects['Suspension_'+str(i)]
                carrier.location.z = d['wheel_radius_m']+stroke
                pin = bpy.data.objects.get('Kingpin_'+str(i))
                if pin:
                    rest = pin['seat_z_m']-pin['hub_z_m']-d['wheel_radius_m']
                    pin.location.z = pin['seat_z_m']-(rest-stroke)/2
                    pin.scale.z = (rest-stroke)/rest
        return
    travel = d.get('inspection_side_travel_m',0.)
    if not travel:
        pose_legs(d,d['leg_min_m'] if packed else d['leg_nominal_m'])
        return
    serial = d.get('leg_type')=='serial'
    # Longer shanks on the climbing version need an extra 18 mm of extension
    # to put the knee beyond the bumper return. The wide legacy hero has a
    # hinged telescopic rail whose end stays parallel to the vertical frame.
    wide = d['role']=='hero'
    length = .160 if serial else .29 if wide else .236 if d.get('leg_lower_m',.29)>.30 else .218
    pose_legs(d,length if packed else d['leg_nominal_m'],math.pi if packed and serial else 0)
    angle = math.radians(77) if packed and wide else 0.
    for face, sign in ((1,1),(3,-1)):
        mount = bpy.data.objects['ArmorMount_'+str(face)]
        rail = bpy.data.objects['InspectionRail_'+str(face)]
        reach = rail['packed_length_m'] if packed else rail['locked_length_m']
        rail.scale.x = reach/rail['locked_length_m']
        rail.rotation_euler.y = angle
        mount.location.y = sign*(mount['axis_radius_m']-rail['locked_length_m']+reach*math.cos(angle))
        mount.location.z = d.get('armor_side_center_z_m',d['armor_center_z_m'])-reach*math.sin(angle)
        if packed:
            mount['transport_radius_m'] = abs(mount.location.y)
            mount['transport_height_m'] = mount.location.z
            rail['transport_pitch_rad'] = angle
    if packed:
        bpy.data.objects['Robot']['transport_leg_m'] = length
        verify_flank_storage(d)


def speed_module(name, reach, calibre, parent):
    """Figs. 3-26/27. Rigid tapered optical casing, bored through along +X.
    Both photocell pairs and the sight stay attached to the feed reference.
    """
    small = calibre == 17
    length, bore, h = (.109,.01055,.0424) if small else (.120,.02425,.074)
    station = reach-length
    seat = empty(name,parent)
    seat.location.x = station
    seat['calibre_mm'] = calibre
    seat['bore_m'] = 2*bore
    seat['length_m'] = length
    seat['photocell_spacing_m'] = .051
    # Four concentric profiles make an actual through opening. The underside
    # recedes towards the breech. No opaque disc across the emission axis.
    n = 32
    verts, faces = [], []
    for i in range(4):
        for k in range(n):
            a = k*math.tau/n
            y, z = math.cos(a),math.sin(a)
            radius = bore if i>1 else (h*.47 if i==0 else h*.46)/max(abs(y),abs(z),.73*(abs(y)+abs(z)))
            retreat = (.012 if small else .020)*max(0,-z)**3 if i==1 else 0.
            x = (0, length-retreat, length-(.002 if small else .004), 0)[i]
            verts.append((x,y*radius,z*radius))
    for i in range(4):
        for k in range(n):
            b, j = (i+1)%4, (k+1)%n
            faces.append((i*n+k,i*n+j,b*n+j,b*n+k))
    housing = c4_mesh('OpticalHousing',verts,faces,REF_GRAY,seat)
    housing.data.materials.append(MATRIX)
    housing.data.materials.append(ALLOY)
    for j, poly in enumerate(housing.data.polygons):
        poly.material_index = (0,2,1,0)[j//n]
    a = .02325 if small else .021
    for sign in (-1,1):
        y = sign*h*.468
        for x in (a,a+.051):
            s27_cyl('OpticalPort',.0025 if small else .003,.001,(x,y,0),LENS,seat,(math.pi/2,0,0),12)
        box('SensorWindow',(length-.024,.0015,h*.076),((length-.004)/2,y,h*.27),NYLON,seat,.0005)
        fasteners('SensorClamp',[(.007,y,-h*.21),(length-.023,y,-h*.21)],(0,sign,0),seat,.0021,.001)
        tail = sign*(.005 if small else .011)
        loom('SensorLead',[(.006,tail,h*.34),(-.003,tail,h*.34),(-.008,tail,h*.31),
                           (-.012,tail,h*.27),(-.016,tail,h*.20)],.00175,seat)
    fasteners('SensorScrews',[(x,y,h*.46) for x in (.007,.037) for y in (-.008,.008)],
              (0,0,1),seat,.0022,.0012)
    box('Sight',(.017,.009,h*.061),(length-.013,0,h*.469),ROBOT_MATTE,seat,.0006)
    # These witness points are retained even when the exporter batches the shell.
    tip = empty('OpticalExit',seat)
    tip.location.x = length
    return station


def rigid_launcher(pitch, reach, calibre, short=False, air=False):
    small = calibre==17
    station = speed_module('MuzzleSpeedModule',reach,calibre,pitch)
    rear = -.020 if short else .041 if small else .081
    inner, outer = (.0092,.012) if small else (.022,.0265)
    if station>rear:
        c4_ring('BarrelTube',inner,outer,station-rear,ALLOY,pitch,rear,24)
        for x in (station-.005, rear+.002):
            c4_ring('BarrelFerrule',outer,outer+.0025,.003,NYLON,pitch,x,24)
    if small and not air:
        # Paired emitter boards live under a light-tight feed cover. They are
        # intentionally non-emissive in the rendering.
        u = empty('UVCharger',pitch)
        u.location.x = -.031 if short else -.021
        for side in (-1,1):
            box('InternalPCB',(.016,.002,.016),(0,side*.010,0),NYLON,u,0)
            box('UVShield',(.019,.003,.022),(0,side*.0125,0),ROBOT_MATTE,u,.001)
            box('UVShroud',(.019,.027,.002),(0,0,side*.012),ROBOT_MATTE,u,.0006)
    index = empty('PreloadDatum',pitch)
    index.location.x = -.031 if short else -.021
    pitch['rigid_speed_sensor'] = True


def judge_controller(parent, centre, yaw=0):
    """Fig. 3-1. Processor, display, navigation keys and the forward IR eye."""
    frame = empty('JudgeMainControl',parent)
    frame.location = centre
    frame.rotation_euler.z = yaw
    box('ControllerSeal',(.063,.076,.011),(0,0,.0055),NYLON,frame,.0025)
    c4_local_prism('MouldedLid',clipped(.062,.075,.006),.003,REF_GRAY,frame,'z',.011,.0007)
    box('LCDSeal',(.038,.040,.0016),(.004,-.006,.014),MATRIX,frame,.0007)
    box('LCD',(.032,.035,.0008),(.004,-.006,.0152),LENS,frame,.0003)
    for j in range(3):
        box('LCDRow',(.0015,(.021,.014,.026)[j],.0002),(.012-.006*j,-.006,.0157),ALLOY,frame,0)
        s27_cyl('Key',.0036,.0018,(-.022,-.018+.012*j,.0143),ROBOT_MATTE,frame,vertices=12)
    box('IREye',(.003,.010,.006),(.031,0,.008),MATRIX,frame,.001)
    box('RadioLid',(.047,.014,.001),(.002,.027,.0145),NYLON,frame,.0004)
    s27_cyl('AviationSocket',.005,.006,(-.033,.021,.007),ALLOY,frame,(0,math.pi/2,0),14)
    fasteners('Fixings',[(x,y,.014) for x in (-.025,.025) for y in (-.032,.032)],(0,0,1),frame,.0024,.001)
    return frame


def power_controller(parent, centre, yaw=0):
    """Finned power-management body with separate signal and power connectors."""
    frame = empty('PowerManagement',parent)
    frame.location = centre
    frame.rotation_euler.z = yaw
    box('PowerBase',(.070,.060,.016),(0,0,.008),REF_GRAY,frame,.0024)
    box('PowerCap',(.054,.036,.003),(0,0,.0175),ROBOT_MATTE,frame,.001)
    for k in range(-4,5):
        box('CoolingFin',(.002,.033,.0035),(k*.005,0,.02075),ALLOY,frame,.0004)
    for k in range(4):
        x = (k-1.5)*.014
        box('PowerSocket',(.011,.008,.010),(x,-.030,.009),ORANGE,frame,.001)
        box('Recess',(.008,.002,.006),(x,-.034,.009),MATRIX,frame,.0005)
        box('CANSocket',(.010,.006,.006),(x,.029,.009),NYLON,frame,.001)
        s27_cyl('HarnessPort',.0045,.006,(-.035,x,.009),ALLOY if k else MOTOR,frame,(0,math.pi/2,0),12)
    fasteners('PowerFeet',[(x,y,.016) for x in (-.029,.029) for y in (-.023,.023)],(0,0,1),frame,.0022,.0015)
    return frame


def cap_pack(body, location, yaw=0):
    rack = empty('SuperCapModule',body)
    rack.location = location
    rack.rotation_euler.z = yaw
    box('CapTray',(.105,.057,.004),(0,0,.002),CARBON,rack,.001)
    for k in range(5):
        x = (k-2)*.020
        s27_cyl('CapCell',.0094,.051,(x,0,.0134),MOTOR,rack,(math.pi/2,0,0),14)
        for s in (-1,1):
            s27_cyl('CapEnd',.0085,.003,(x,s*.025,.0134),ALLOY,rack,(math.pi/2,0,0),12)
            s27_cyl('CapPole',.003,.003,(x,s*.027,.0134),COUPLER,rack,(math.pi/2,0,0),10)
    manager = empty('SuperCapManager',rack)
    manager.location.z = .023
    box('ShrinkWrap',(.060,.030,.0075),(0,0,.00375),NYLON,manager,.002)
    for sign in (-1,1):
        box('CellStrap',(.008,.056,.002),(sign*.039,0,.024),LOOM,rack,.0006)
    for sign,y in [(-1,0),(1,.007),(1,-.007)]:
        box('XT30',(.005,.011,.006),(sign*.032,y,.004),ORANGE,manager,.001)
    return rack


def field_reader(d, body, x, ceiling):
    z = .079
    legged = d['chassis_type']=='wheel_legged'
    if legged:
        z += d['hip_height_m']-d['leg_nominal_m']-d['wheel_radius_m']
    face = empty('FieldInteractionModule',body)
    face.location = (x,0,z)
    face['span_m'] = [.12167,.10567,.0178]
    c4_local_prism('ReaderCore',clipped(.12167,.10567,.009),.0178,NYLON,face,'z',-.0089,.001)
    c4_local_prism('ReaderWindow',clipped(.104,.088,.008),.0008,MATRIX,face,'z',-.009,.0002)
    fasteners('ReaderM3',[(s*.052,t*.044,-.0089) for s in (-1,1) for t in (-1,1)],(0,0,-1),face,.0026,.0016)
    carriage = empty('ReaderLift',body)
    carriage.location = (x,0,ceiling)
    carriage['rest_height_m'] = ceiling-z-.009
    for side in (-1,1):
        for k in (-1,1):
            box('ReaderPillar',(.007,.007,ceiling-z-.009),
                (k*.052,side*.044,(z+.009-ceiling)/2),NYLON,carriage,.001)
    if legged:
        face['ground_height_m'] = .079
        face['min_length_m'] = d['leg_min_m']
        face['wheel_radius_m'] = d['wheel_radius_m']
    return face


def pose_reader(d,length,swing):
    unit = bpy.data.objects.get('FieldInteractionModule')
    if not unit or 'ground_height_m' not in unit:return
    rail = bpy.data.objects['ReaderLift']
    projected = max(d['leg_min_m'],length*math.cos(swing))
    unit.location.z = d['hip_height_m']-projected-d['wheel_radius_m']+unit['ground_height_m']
    rail.scale.z = (rail.location.z-unit.location.z-.009)/rail['rest_height_m']


def vtm_camera(name, location, parent, yaw=0):
    """Fig. 3-40. Sender with front optic, vent combs and two separate antennas."""
    frame = empty(name,parent)
    frame.location = location
    frame.rotation_euler.z = yaw
    box('VtmShoe',(.061,.06042,.004),(-.008,0,.002),ROBOT_MATTE,frame,.001)
    c4_local_prism('VtmBody',clipped(.060,.031,.005),.060,REF_GRAY,frame,'x',-.039,.001).location.z=.0195
    s27_cyl('VtmLensSeat',.014,.011,(.026,0,.0185),NYLON,frame,(0,math.pi/2,0),24)
    s27_cyl('VtmLensBarrel',.0105,.009,(.035,0,.0185),MOTOR,frame,(0,math.pi/2,0),24)
    s27_cyl('VtmLens',.0075,.0015,(.039,0,.0185),LENS,frame,(0,math.pi/2,0),24)
    s27_cyl('VtmRetainer',.011,.0015,(.034,0,.0185),ALLOY,frame,(0,math.pi/2,0),24)
    for s in (-1,1):
        s27_cyl('AntennaFoot',.004,.004,(-.026,s*.017,.036),COUPLER,frame,vertices=12)
        s27_cyl('Antenna',.0032,.012,(-.026,s*.017,.044),ROBOT_MATTE,frame,vertices=12)
        for k in range(7):
            box('AirVent',(.002,.001,.014),(-.026+k*.005,s*.030,.019),MATRIX,frame,0)
    box('ShieldedUART',(.004,.020,.009),(-.039,0,.014),TYRE,frame,.001)
    box('LINK',(.004,.002,.001),(.007,.019,.0355),ALLOY,frame,0)
    s27_bars('AirIntake',[((-.012+i*.0045,-.011,.035),(-.012+i*.0045,.011,.035)) for i in range(6)],
             .002,MATRIX,frame)
    fasteners('VtmM3',[(x,y,.035) for x in (-.033,.015) for y in (-.022,.022)],(0,0,1),frame,.0027,.0014)
    return frame


def position_receiver(parent, xyz):
    module = empty('PositioningModule',parent)
    module.location = xyz
    c4_local_prism('ReceiverRadome',clipped(.045,.045,.005),.016,NYLON,module,'z',-.016,.0016)
    c4_local_prism('CeramicPatch',clipped(.034,.034,.003),.001,MOTOR_CAP,module,'z',-.001,.0002)
    fasteners('NylonFixings',[(-.018,.018,0),(.018,-.018,0)],(0,0,1),module,.0025,.0009,NYLON)
    box('ShieldedSocket',(.007,.011,.008),(-.022,0,-.010),LOOM,module,.001)
    return module


def light_bar(name,location,yaw,parent,legs=.045):
    """285 mm level assembly. Auxiliaries sit on the two end caps."""
    frame = empty(name,parent)
    frame.location = location
    frame.rotation_euler.z = yaw
    box('LightBarHousing',(.022,.285,.024),(0,0,legs+.012),ROBOT_MATTE,frame,.003)
    box('MainDiffuser',(.004,.267,.012),(.011,0,legs+.012),PANEL_FACE,frame,.0016)
    box('LightBarMain',(.003,.250,.0065),(.013,0,legs+.012),GLOW,frame,.001)
    for s in (-1,1):
        y = s*.127
        box('LightBarEndCap',(.026,.031,.027),(0,y,legs+.0135),NYLON,frame,.002)
        box('LightBarAux',(.014,.024,.003),(0,y,legs+.0275),GLOW,frame,.001)
        box('LightBarWing',(.004,.029,.007),(.013,y,legs+.013),GLOW,frame,.001)
        c4_local_prism('LightBarBracket',[(-.014,0),(.006,0),(.009,legs),(-.008,legs)],
                       .004,ROBOT_ALUMINUM,frame,'y',s*.053-.002)
        fasteners('EndScrew',[(.0132,y,legs+.022)],(1,0,0),frame,.002,.001)
    for y in (-.081,.081):
        box('Clip',(.010,.008,.004),(-.006,y,legs+.024),ALLOY,frame,.001)
    return frame


def chassis_modules(d,body,deck,well=False):
    """Serviceable equipment on a solid deck, a wheel-leg trunk, or four
    peripheral trays around the through well. The field reader faces down.
    """
    leg = d['chassis_type']=='wheel_legged'
    arm = d.get('arm_count',0)
    if well:
        field_reader(d,body,.143,.125)
        judge_controller(body,(-.181,0,.196),math.pi)
        for s in (-1,1):
            box('ControllerPin',(.008,.008,.196-deck),(-.177,s*.024,(.196+deck)/2),NYLON,body,.001)
        power_controller(body,(.001,.190,.202))
        cap_pack(body,(0,-.185,.200))
        for s in (-1,1):
            for x in (-.027,.027):
                box('SideShelfLeg',(.009,.009,.197-deck),(x,s*.166,(.197+deck)/2),NYLON,body,.001)
            box('SideShelf',(.115,.067,.004),(0,s*.187,.198),CARBON,body,.001)
        # Two upright ears behind the rear plate. Clear of the tyres even
        # at the travel stop, and below the 235 mm available tunnel height.
        light_bar('LightBar',(-.234,0,.196),math.pi,body,.008)
        for s in (-1,1):
            box('RearGantry',(.064,.008,.004),(-.203,s*.054,.196),CARBON,body,.0006)
            bar('Stay',(-.162,s*.051,deck-.0035),(-.179,s*.054,.194),.007,.006,NYLON,body,.001)
        box('SenderShoe',(.064,.061,.004),(.217,-.112,.176),CARBON,body,.001)
        bar('SenderStay',(.173,-.064,deck-.004),(.216,-.098,.174),.013,.007,NYLON,body)
        vtm_camera('VideoTransmitter',(.217,-.112,.178),body)
        bar('ReceiverStay',(-.05,.174,deck-.004),(-.080,.183,.179),.014,.011,NYLON,body)
        # Only the mast changes length. Receiver and antenna stay horizontal.
        x,y = -.080,.183
        start = .179
        top = d['muzzle_z_m']+.135
        frame = empty('LocatorMast',body)
        frame['rest_height_m'] = top-.016-start
        frame['base_z_m'] = start
        frame['folded_height_m'] = .231-.016-start
        frame.location = (x,y,(start+top-.016)/2)
        h = frame['rest_height_m']
        box('SlideTube',(.015,.018,h),(0,0,0),NYLON,frame,.001)
        box('ProtectedCable',(.003,.008,h),(-.008,0,0),LOOM,frame,.001)
        receiver = position_receiver(body,(x,y,top))
        receiver['folded_top_m'] = .231
        receiver['rest_top_m'] = top
        return
    if leg:
        bottom = d['hip_height_m']-d['chassis_size_m'][2]/2
        field_reader(d,body,0,bottom)
        # Split the service bays along the spine, out of the hip motor cans.
        cap_pack(body,(.069,-.076,bottom+.013))
        power_controller(body,(.087,.052,bottom+.013))
        battery('Battery',(-.07,0,bottom+.006),body,math.pi/2)
        judge_controller(body,(.103,-.050,deck))
        box('ReceiverPlate',(.006,.104,.098),(.17,0,bottom+.034),NYLON,body,.003)
        return
    field_reader(d,body,0,.131)
    if arm:
        battery('Battery',(-.083,0,.151),body,math.pi/2)
        power_controller(body,(.092,-.049,.151))
        cap_pack(body,(.076,.056,.151))
        # Open controls between the loaded cradles, no hidden screen.
        judge_controller(body,(-.106,0,deck+.003),math.pi)
        if d['role']=='engineer':
            # 2026 engineers have no coaxial launcher.
            position_receiver(body,(-.180,0,.370))
            box('ReceiverFoot',(.012,.012,.109),(-.18,0,deck+.0545),NYLON,body,.001)
            box('CameraSupport',(.089,.120,.006),(.115,.145,deck+.004),CARBON,body,.001)
            vtm_camera('VideoTransmitter',(.120,.175,deck+.007),body)
        else:
            heavy_post(body,deck)
    else:
        # Deep chassis place the pack on a slide below the top rail. On the
        # shallow omni deck the battery itself supports the controller tray.
        internal = d['chassis_size_m'][2] >= .08
        floor = .141 if internal else deck
        battery('Battery',(-.094,0,floor),body,math.pi/2)
        power_controller(body,(.112,-.050,deck))
        cap_pack(body,(.110,.053,deck))
        if internal:
            for x in (-.146,-.042):
                box('BatteryGuide',(.008,.192,.014),(x,0,floor+.007),ALLOY,body,.001)
            box('RearTrayLock',(.044,.013,.014),(-.094,-.098,floor+.008),ORANGE,body,.002)
        judge_controller(body,(-.094,.010,deck+(.002 if internal else .065)),math.pi)
    # Insulated receiver coil between the front rails. The skid stops before
    # this recess and there is no projecting plate at the bumper.
    box('WirelessReceiver',(.007,.102,.080),(.147,0,.167),NYLON,body,.002)


def heavy_post(body,deck):
    """Rear glass-fibre telescoping receiver support, latched before play."""
    x,y = -.244,.240
    for side in (-1,1):
        bar('PostFoot',(-.137,side*.023+.098,deck-.009),(x,y,deck+.006),.025,.012,CARBON,body)
    platform = empty('ReceiverPost',body)
    platform.location = (x,y,deck)
    h = .974-.016-deck
    for i in range(3):
        section = empty('ReceiverSection_'+str(i),platform)
        section.location.z = i*h/3
        section['out_m'] = section.location.z
        for s in (-1,1):
            box('InsulatingRail',(.012-i*.002,.008,h/3),(0,s*(.016-.003*i),h/6),NYLON,section,.001)
        box('Web',(.006,.031-.006*i,h/3),(0,0,h/6),NYLON,section,.001)
        box('LockCollar',(.016-i*.002,.043-.006*i,.010),(0,0,h/3-.005),LOOM,section,.001)
    module = position_receiver(platform,(0,0,h+.016))
    module['out_m'] = h+.016
    module['packed_m'] = .55-deck
    box('PostSocket',(.04,.062,.041),(0,0,.0205),ROBOT_ALUMINUM,platform,.003)
    fasteners('FootBolts',[(x,y,.041) for x in (-.013,.013) for y in (-.024,.024)],(0,0,1),platform)


def pose_post(packed):
    if not bpy.data.objects.get('ReceiverPost'): return
    module = bpy.data.objects['PositioningModule']
    module.location.z = module['packed_m' if packed else 'out_m']
    stage = bpy.data.objects['ReceiverSection_1']['out_m']
    for i in (1,2):
        section = bpy.data.objects['ReceiverSection_'+str(i)]
        section.location.z = i*(module['packed_m']-.016-stage)/2 if packed else section['out_m']


def turret_instruments(d,turret,mx,ml,z,chamber):
    hero = d['role']=='hero'
    x = .115 if hero else .089
    y = -.158 if hero else -.110
    vtm_camera('VideoTransmitter',(x,y,z-.015),turret)
    box('VtmShelf',(.069,.065,.004),(x-.004,y,z-.017),CARBON,turret,.001)
    side = -.117 if hero else -.070
    for k in (-1,1):
        bar('VtmArm',(.016,side,z-.021),(x+k*.024,y+.021,z-.020),.009,.006,ALLOY,turret,.001)
    back = mx-ml/2-.017
    light_bar('LightBar',(back,0,z-.045),math.pi,turret,.026)
    for s in (-1,1):
        bar('LightBarTie',(mx,s*.05,z-.015),(back,s*.05,z-.045),.009,.007,NYLON,turret,.001)
    if hero:
        # The legacy 42 mm hopper sits higher than the 17 mm box.
        top = z+.152
    else:
        if d['chassis_type']=='wheel_legged':
            top = z+(.135 if d['role']=='sentry' else .124 if d.get('leg_type')=='serial' else .108)
        else:
            top = z+.144
    rx,ry = mx-.020,.042
    base = z+.018+chamber*.30
    if d['role']=='sentry': base+=.05
    for s in (-1,1):
        box('ReceiverPedestal',(.007,.008,top-.016-base),(rx+s*.014,ry,(base+top-.016)/2),NYLON,turret,.001)
    position_receiver(turret,(rx,ry,top))
