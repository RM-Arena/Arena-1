"""Detailed rigid wheel and suspension components for the catalogue robots.

Keep every moving part under the corresponding wheel, fork or carrier node.
Revolved profiles replace hundreds of individually bevelled primitives so
adding the tread, bolts and roller bearings does not inflate draw-call count.
"""


class HardwareBatch:
    """Independent connected solids combined by finish in one local frame."""
    def __init__(self):
        self.v=[]
        self.f=[]

    def section(self, centre, axis, profile, segments=16):
        direction=Vector(axis).normalized()
        t=direction.orthogonal().normalized()
        b=direction.cross(t)
        circle=[t*math.cos(math.tau*k/segments)+b*math.sin(math.tau*k/segments)
                for k in range(segments)]
        begin=len(self.v)
        for x,r in profile:
            base=Vector(centre)+direction*x
            self.v.extend(tuple(base+w*r) for w in circle)
        for i in range(len(profile)):
            a=begin+i*segments
            b=begin+((i+1)%len(profile))*segments
            for j in range(segments):
                k=(j+1)%segments
                self.f.append((a+j,a+k,b+k,b+j))

    def solid(self, plane_a, plane_b):
        b, n=len(self.v),len(plane_a)
        self.v.extend(plane_a)
        self.v.extend(plane_b)
        self.f+=[tuple(reversed(range(b,b+n))),tuple(range(b+n,b+2*n))]
        for j in range(n):
            k=(j+1)%n
            self.f.append((b+j,b+k,b+n+k,b+n+j))

    def spoke(self, points, y0, y1, theta, radius):
        c,s=math.cos(theta),math.sin(theta)
        def face(y):
            return [(radius*(a*c-b*s), y, radius*(a*s+b*c)) for a,b in points]
        self.solid(face(y0),face(y1))

    def emit(self, name, finish, parent, smooth=False):
        if not self.v:return None
        obj=c4_mesh(name,self.v,self.f,finish,parent)
        if smooth:
            for poly in obj.data.polygons:poly.use_smooth=True
        return obj


def split_rim(wheel,r,w,offset=0,roller=False,omni=False):
    """Twin flanges, scalloped spokes and visible axle hardware. The holes
    between the spokes are open all the way to the drive hub."""
    web=HardwareBatch()
    metal=HardwareBatch()
    boss=HardwareBatch()
    axis=(0,1,0)
    hub=(0,offset,0)
    count=10 if omni else 12 if roller else 8
    outer=.728 if roller and not omni else .792 if omni else .716
    depth=w*.397 if roller else w*.444
    for sign in (-1,1):
        y=offset+sign*depth
        web.section((0,y,0),axis,[(-.002,outer*r),(.002,outer*r),
                                  (.002,(outer-.071)*r),(-.002,(outer-.071)*r)],count*3)
        for j in range(count):
            a=math.tau*j/count
            shape=[(.25,-.069),(.55,-.046),(outer-.01,-.061),(outer-.01,.061),
                   (.55,.038),(.25,.108)]
            web.spoke(shape,y-.0018,y+.0018,a,r)
            if roller:
                # Tangential bearing tabs go between the rubber rollers.
                web.spoke([(.66,-.048),(.80,-.047),(.845,-.015),(.828,.045),(.675,.064)],
                          y-.002,y+.002,a+math.pi/count+(math.pi/count if omni and sign<0 else 0),r)
        lip=(.71 if roller else .728)*r
        metal.section((0,y+sign*.0024,0),axis,[(-.0006,lip),(.0006,lip),(.0006,lip-.0015),(-.0006,lip-.0015)],count*3)
        bolts=[]
        for j in range(6):
            a=math.tau*j/6+math.pi/6
            bolts.append((r*.206*math.cos(a),offset+sign*w*.482,r*.206*math.sin(a)))
        fasteners('HubBolts',bolts,(0,sign,0),wheel,.0027,.0013)
    boss.section(hub,axis,[(-w*.482,r*.237),(-w*.407,r*.32),(w*.407,r*.32),
                          (w*.482,r*.237),(w*.482,.008),(-w*.482,.008)],24)
    end=w*(.518 if roller else .545)
    metal.section(hub,axis,[(-end,.010),(end,.010),(end,.005),(-end,.005)],12)
    web.emit('WheelSpiders',ALLOY,wheel)
    # A shallow retaining ring uses the web finish and stays in the same draw.
    boss.emit('WheelDrive',MOTOR,wheel)
    metal.emit('HubRings',MOTOR_CAP,wheel)


def mecanum_wheel(wheel,radius,width,hand,motor_side):
    """Offset banks of short tangent rollers on omni wheels, or 12 helical
    rollers on a mecanum. The roller axes rotate with the whole hub."""
    omni=hand==0
    split_rim(wheel,radius,width,roller=True,omni=omni)
    rubber=HardwareBatch()
    pins=HardwareBatch()
    count=10 if omni else 12
    r=radius*.119 if omni else radius*.175
    half=radius*.236 if omni else width*.515
    for row in ((-1,1) if omni else (0,)):
        for j in range(count):
            angle=(j+(.5 if row<0 else 0))*math.tau/count
            c,s=math.cos(angle),math.sin(angle)
            p=((radius-r)*c, row*width*.246, (radius-r)*s)
            direction=Vector((-s,hand,c)).normalized()
            profile=[(-1,.52),(-.90,.82),(-.58,.96),(0,1),(.58,.96),(.90,.82),(1,.52),(1,.18),(-1,.18)]
            rubber.section(p,direction,[(u*half,v*r) for u,v in profile],10)
            pins.section(p,direction,[(-half-.002,.0024),(half+.002,.0024),(half+.002,.0008),(-half-.002,.0008)],6)
    rubber.emit('MecanumRoller',TYRE,wheel,True)
    pins.emit('RollerPin',ROBOT_ALUMINUM,wheel)


def drive_tyre(wheel,r,w,offset=0):
    """Round shoulders with shallow chevrons, bead and an inset hub motor."""
    rubber=HardwareBatch()
    p=(0,offset,0)
    rr=r-.0013
    axis=(0,1,0)
    rubber.section(p,axis,[(-.494*w,r*.71),(-w*.5,r*.89),(-w*.448,rr-.003),
                           (-w*.337,rr),(w*.337,rr),(w*.448,rr-.003),
                           (w*.5,r*.89),(.494*w,r*.71)],40)
    rubber.emit('Tyre',RUBBER,wheel,True)
    tread=HardwareBatch()
    for j in range(36):
        for side in (-1,1):
            a=math.tau*j/36
            strip=[]
            for y,sweep in ((.008,0),(.37,.079)):
                strip.append([((rr-.0005+z)*math.cos(a+sweep+u),offset+side*y*w,(rr-.0005+z)*math.sin(a+sweep+u))
                              for u,z in ((-.059,0),(.059,0),(.043,.0018),(-.043,.0018))])
            tread.solid(*strip)
    tread.emit('TyreTread',RUBBER,wheel)
    split_rim(wheel,r,w,offset)
    motor=HardwareBatch()
    motor.section(p,axis,[(-w*.37,r*.54),(w*.37,r*.54),(w*.37,.011),(-w*.37,.011)],32)
    motor.emit('HubMotor',MOTOR,wheel)


def drive_guide(d,body,carrier,x,y,sx,sy,deck):
    """Slide cheeks move in front of the uprights. The gap is maintained
    across the full stroke without passing the axle through a frame rail."""
    w = d['wheel_width_m']
    az = carrier.rotation_euler.z
    shoe = empty('ActuatorMount_'+carrier.name.split('_')[-1],body)
    shoe.location=(x,y,0)
    shoe.rotation_euler.z=az
    a=-sx*.036
    b=-sy*(w/2+.015)
    box('Follower',(.032,.004,.032),(a,b-sy*.007,.029),NYLON,carrier,.001)
    fasteners('FollowerScrews',[(a+u,b+sy*.004,.029) for u in (-.009,.009)],
              (0,sy,0),carrier,.0027,.0012)
    y0=-sy*(w/2+.0295)
    top=d['wheel_radius_m']+d['suspension_travel_m']+.049
    # Guarded stationary aluminium dovetails and rubber rebound stop.
    for s in (-1,1):
        box('SlideGuide',(.009,.006,top-.072),(a+s*.012,y0,(top+.072)/2),ALLOY,shoe,.0008)
    for z in (.073,top-.004):
        box('GuideStop',(.039,.006,.008),(a,y0,z),MOTOR,shoe,.001)
    reach=.045 if d['chassis_type']=='omni' else .017
    h=min(deck-.011,top-.018)
    box('SlideBacking',(.036,reach,.035),(a,y0-sy*(reach/2+.003),h),ROBOT_ALUMINUM,shoe,.002)
    loom('ShieldedWheelLead',[(a+.014,y0,h-.023),(a+.024,y0-sy*.004,h-.027),
         (a+.024,y0-sy*.012,h-.028),(a+.021,y0-sy*(reach+.006),h-.024)],.0024,shoe)
    fasteners('GuideBolts',[(a+u,y0,h+.017) for u in (-.011,.011)],(0,0,1),shoe,.003,.0018)


def steering_gear(d,body,module,x,y,z):
    """Stationary reduction cover, bearing cap and the protected encoder lead."""
    if d['role']=='heavy' and x>0:
        # The boom turntable sits immediately above the kingpin. Its encoder
        # is driven at the inboard end of the bridge, clear of both booms.
        s27_cyl('RemoteEncoder',.014,.011,(x,y*.51,z+.0115),NYLON,body,vertices=18)
        fasteners('RemoteCover',[(x+u,y*.51,z+.017) for u in (-.009,.009)],(0,0,1),body,.0022,.001)
        return
    s27_cyl('SteerCap',.021,.005,(x,y,z+.008),NYLON,body,vertices=28)
    s27_ring_z('Lockring',.015,.021,.0015,z+.0105,ALLOY,body,(x,y),24)
    fasteners('SteerM3',[(x+.018*math.cos(t),y+.018*math.sin(t),z+.012)
                        for t in (k*math.pi/3 for k in range(6))],(0,0,1),body,.0023,.0012)
    box('Encoder',(.023,.047,.012),(x,y*.69,z+.011),NYLON,body,.002)
    loom('SteerCable',[(x,y*.917,z+.011),(x+.014,y*.88,z+.017),
         (x+.015,y*.77,z+.018),(x+.008,y*.73,z+.017)],.0025,body)
    w=d['wheel_width_m']
    for side in (-1,1):
        y0=side*(w*.525+.008)
        fasteners('ForkPin',[(0,y0,d['wheel_radius_m']*.48),(0,y0,d['wheel_radius_m']*.78)],
                  (0,side,0),module,.003,.002)


def fork_carrier(module, radius, width):
    """Open die-cast forks under a swerve kingpin. The sides stay outside
    the tyre, and the bridge never reaches the sliding kingpin above it."""
    r=radius
    for side in (-1,1):
        y=side*(width*.525+.006)
        rim=[(-.017,-.014),(.017,-.014),(.023,.009),(.031,r*.70),
             (.017,r+.004),(-.017,r+.004),(-.031,r*.70),(-.023,.009)]
        slot=[(-.007,.022),(.007,.022),(.012,.030),(.017,r*.68),
              (.008,r-.009),(-.008,r-.009),(-.017,r*.68),(-.012,.030)]
        window_web('ForkCrown',module,rim,slot,y,.006,ALLOY)
        rod('AxleBearing',(0,y-side*.0035,0),(0,y+side*.005,0),.016,MOTOR_CAP,module,18)
        rod('AxleLock',(0,y+side*.005,0),(0,y+side*.007,0),.010,CARBON,module,18)
        rod('WheelDriveNut',(0,y+side*.007,0),(0,y+side*.0085,0),.006,ORANGE,module,6)
    c4_local_prism('ForkBridge',clipped(.046,width*1.05+.018,.008),.004,CARBON,module,'z',r+.001)
    cyl('SwivelDisc',.024,.002,(0,0,r+.006),MOTOR_CAP,module,vertices=20)


def roller_guard(d, carrier, sx, sy):
    """Sprung debris guard with a rolled lip and a bearing web on its inboard
    face. A 45° omni carrier uses a shorter hood to fit at the outboard corner."""
    r,w=d['wheel_radius_m'],d['wheel_width_m']
    omni=d['chassis_type']=='omni'
    half=w/2+.004
    angle=math.radians(59 if d['role']=='hero' else 50)
    if omni:
        outside=max(abs(carrier.location.x),abs(carrier.location.y))
        limit=.396 if d['role']=='hero' else .292
        reach=(limit-outside)*math.sqrt(2)-half
        angle=min(angle,math.asin(max(.16,min(.96,reach/(r+.013)))))
    # Leave 2 mm above the guard at full travel under the heavy's corner plate.
    max_rise=.241-2*r-d['suspension_travel_m']-.002 if d['role']=='heavy' and sx>0 else .013
    # The folded cross-section overhangs the tapered end of the rollers.
    # Keep the lip 5 mm off the maximum rolling radius at every angle.
    def arc(name,profile,mat):
        rings=[]
        for k in range(11):
            a=angle*(k/5-1)
            rings.append([((r+v*max_rise/.013)*math.sin(a),sy*u,(r+v*max_rise/.013)*math.cos(a)) for u,v in profile])
        formed_skin(name,rings,mat,carrier)
    arc('RollerGuard',[(-half,.005),(half,.005),(half,.008),(half-.006,.012),
                       (-half+.007,.012),(-half,.008)],CARBON)
    arc('FenderReturn',[(half-.006,.012),(half,.008),(half,.0095),(half-.005,.013)],
        ALLOY if not omni else ROBOT_ALUMINUM)
    # The moving plate sits on the drive side, beside the slider shoe.
    y=-sy*(half+.001)
    points=[(-.011,.014),(.011,.014),(.021,r*.49),(.025,r+.0035),
            (0,r+.008),(-.025,r+.0035),(-.021,r*.49)]
    slot=[(-.005,.029),(.005,.029),(.011,r*.53),(.014,r-.009),
          (0,r-.006),(-.014,r-.009),(-.011,r*.53)]
    window_web('GuardCarrier',carrier,points,slot,y,.004,ROBOT_ALUMINUM)


def suspension_bridge(d, body, x, y, deck):
    """Box-section outrigger from the wheel-well edge to the guide head.

    All points are on the fixed chassis. The outboard section clears a
    compressed roller hood or the entire steering sweep at full bump.
    """
    sx,sy=math.copysign(1,x),math.copysign(1,y)
    kind=d['chassis_type']
    r,w=d['wheel_radius_m'],d['wheel_width_m']
    caster=kind=='swerve'
    if lowers_muzzle(d) or (d['role']=='heavy' and x>0 and (d['arm_count']==2 or y>0)):
        return  # Through-well trays and the corner slew bearing carry these guides.
    iy=d['track_m']/2-(w/2+.028 if kind=='mecanum' else math.hypot(r,w/2+.006)+.006)
    root=min(abs(x)-.027,d['chassis_size_m'][0]/2-.073)
    full=2*r+d['suspension_travel_m']
    level=full+(.009 if caster else .018)
    terminal=abs(y)-(.018 if caster else .003)
    def section(cx,cy,z,half,h):
        points=[(-1,0),(.85,0),(1,h*.34),(1,h*.7),(.83,h),(-.79,h),(-1,h*.7)]
        return [(sx*(cx+t*half),sy*cy,z+dz) for t,dz in points]
    # The flat saddle extends over the deck. The outer half of the arm
    # tapers inward and seats against the stationary drive mounting.
    formed_skin('SuspensionShoulder',[
        section(root,iy-.026,deck,.031,.012),
        section(root,iy,deck,.040,.018),
        section(abs(x)-.009,terminal-.020,level,.032,.016),
        section(abs(x),terminal,level,.024,.011)],ROBOT_ALUMINUM,body)
    if not caster:
        formed_skin('DovetailHead',[
            section(abs(x),terminal,level,.024,.011),
            section(abs(x),terminal+.020,level,.015,.007)],CARBON,body)
        if kind=='mecanum':
            # Vertical return beside the tyre keys the fixed guide to the shoulder.
            guide_y=abs(y)-w/2-.027
            guide_x=abs(x)-.036
            lower=r+d['suspension_travel_m']+.043
            bar('SlideTower',(sx*guide_x,sy*guide_y,lower),
                (sx*root,sy*iy,deck+.006),.025,.011,ALLOY,body,.001)
    fasteners('BridgeRootBolts',[(sx*(root+dx),sy*(iy-.017),deck+.014)
              for dx in (-.020,.020)],(0,0,1),body,.004,.002,MOTOR_CAP)
    return level


def kingpin_boot(post, travel):
    """Telescoping outer sleeve. It scales with the same Kingpin node as its shaft."""
    rim=HardwareBatch()
    rim.section((0,0,0),(0,0,1),[(h*travel,r) for h,r in (
        (-.49,.014),(-.44,.016),(-.17,.016),(-.15,.018),(.39,.018),(.43,.021),
        (.49,.021),(.49,.009),(-.49,.009))],20)
    rim.emit('SlidingBushing',CARBON,post)
    seal=HardwareBatch()
    seal.section((0,0,0),(0,0,1),[(-.009,.016),(-.009,.018),(-.005,.018),(-.005,.016)],20)
    seal.emit('BushingSeal',ALLOY,post)
