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
