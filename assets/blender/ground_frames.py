"""Folded sheet, cast webs and bearing carriers for the ground fleet.

Cross sections are in the part's own frame. An open web is a single shell:
the return faces go through the window, so it works from both sides at yaw.
"""


def formed_skin(name, rings, material, parent, window=False):
    n = len(rings[0])
    faces = []
    if not window:
        stop = (len(rings)-1)*n
        faces.extend([tuple(reversed(range(n))), tuple(range(stop, stop+n))])
    for k in range(len(rings) if window else len(rings)-1):
        a, b = k*n, ((k+1) % len(rings))*n
        faces.extend((a+i, a+(i+1)%n, b+(i+1)%n, b+i) for i in range(n))
    return c4_mesh(name, [p for ring in rings for p in ring], faces, material, parent)


def window_web(name, parent, profile, opening, y, depth, material):
    def loop(poly, off):
        return [(x,y+off,z) for x,z in poly]
    t = depth/2
    return formed_skin(name, [loop(profile,-t), loop(profile,t),
                       loop(opening,t), loop(opening,-t)], material, parent, True)


def folded_tower(parent, deck, base, heavy=False):
    """Dual swept cheeks, box-section foot and a sealed central service tube."""
    gap=base-deck
    if gap<.031:
        return
    inner=.039 if heavy else .035
    foot=min(.092,inner+gap*.34)
    cap=.051 if heavy else .042
    # Keep the fore and aft faces clear of the battery and the controller.
    for side in (-1,1):
        def plate(coords, width):
            return [(u*width,side*((1-v)*foot+v*cap),deck+v*gap) for u,v in coords]
        p=[(-.86,0),(.89,0),(1,.12),(.68,.88),(.56,1),(-.84,1),(-.97,.88),(-1,.12)]
        cut=[(-.44,.18),(.44,.18),(.52,.26),(.24,.72),(.16,.80),(-.50,.80),(-.58,.72),(-.54,.26)]
        section=plate(p,.037)
        hole=plate(cut,.037)
        def outer(loop):
            return [(x,y+side*.008,z) for x,y,z in loop]
        formed_skin('BearingButtress',[section,outer(section),outer(hole),hole],
                    ALLOY if not heavy else ROBOT_ALUMINUM,parent,True)
        # A short saddle bridges each foot to the central tube.
        for z,span in [(deck,foot),(base-.006,cap)]:
            flange=[(-.036,.017),(.036,.017),(.036,span+.003),(.029,span+.012),
                    (-.029,span+.012),(-.036,span+.003)]
            c4_local_prism('TowerSaddle',[(x,side*y) for x,y in flange],.006,
                           ROBOT_MATTE,parent,'z',z)
        if gap>.076:
            bar('TowerTensionStrap',(-.020,side*(foot-.010),deck+.021),
                (.013,side*(cap-.007),base-.025),.009,.005,CARBON,parent,.0008)
    # Taper the upper and lower collars toward the rotary bearing.
    for level in (deck+.006,base-.012):
        s27_ring_z('ServiceClamp',inner-.012,inner,.006,level,NYLON,parent,segments=20)
    if gap>.08:
        for side in (-1,1):
            y=side*.014
            loom('StrainRelief',[(.037,y,deck+.002),(.043,y,deck+.018),(.039,y,deck+.034),
                 (.033,y,base-.031),(.034,y,base-.016),(.031,y,base-.006)],.003,parent)
        s27_ring_z('BearingLock',inner-.003,inner+.001,.006,
                   base-.020,ORANGE,parent,segments=20)


def traverse_yoke(d, turret, z, plate, cheek, width, nested):
    """Trunnion plates run back to the hopper. The rotor cassette pitches
    between them and the cheek spacing is set by its actual bearing width."""
    hero, watch = d['role']=='hero', d['role']=='sentry'
    span = .070 if hero else .042 if nested else .052
    tail = .148 if hero else .079 if nested else .094
    rise = .049 if hero else .031 if nested else .047 if watch else .037
    bottom=plate+.006-z
    # Clipped base across the turntable, relieved under the barrel.
    w=cheek+.006
    base=[(-.048,-w),(.030,-w),(.043,-w+.014),(.043,-w+.028),(.029,-w+.039),
          (.029,w-.039),(.043,w-.028),(.043,w-.014),(.030,w),(-.048,w),(-.060,w-.012),(-.060,-w+.012)]
    c4_local_prism('YawSaddle',base,.006,CARBON,turret,'z',plate)
    for side in (-1,1):
        # Narrow shoulder at the heel carries a cross-feed chute. The
        # forward horn shields the drive without covering the optical exit.
        path=[(-tail,-.024),(-.049,bottom),(.024,bottom),(span,-.016),
              (span-.008,rise*.43),(.011,rise),(-.030,rise-.006),(-tail,.008)]
        profile=[(x,z+h) for x,h in path]
        c4_local_prism('TrunnionWeb',profile,.006,ROBOT_PANEL,turret,'y',side*cheek-.003)
        rim=[(-tail+.004,-.018),(-.045,bottom+.004),(.023,bottom+.004),(span-.003,-.016),
             (span-.010,.008),(span-.017,-.018),(.017,bottom+.014),(-.042,bottom+.014)]
        c4_local_prism('YokeEdge',[(x,z+h) for x,h in rim],.004,
                       ALLOY,turret,'y',side*(cheek+.005)-.002)
        # Each shell flares over its pitch bearing with a through bore.
        radius=.026 if hero else .023
        cover=[(-.037,-.012),(-.013,-.032),(.018,-.029),(.038,-.013),
               (.031,.015),(.011,rise),(-.020,rise-.005),(-.039,.011)]
        cut=[(.0185*math.cos(t),.0185*math.sin(t)) for t in
             [math.radians(a) for a in (199,244,302,341,388,431,483,525)]]
        if side<0:
            cut=[(x*radius/.0185,h*radius/.0185) for x,h in cut]
        window_web('PivotBezel',turret,[(x,z+h) for x,h in cover],[(x,z+h) for x,h in cut],
                   side*(cheek+.007),.007,ROBOT_ALUMINUM)
        rod('BearingCap',(0,side*(cheek+.003),z),(0,side*(cheek+.009),z),.016,ALLOY,turret,20)
        rod('Trunnion',(0,side*(width+.0003),z),(0,side*(cheek-.003),z),.009,MOTOR_CAP,turret,16)
        rod('BearingAxis',(0,side*(cheek+.009),z),(0,side*(cheek+.014),z),.009,MOTOR,turret,16)
        x=-.055 if not nested else -.046
        c4_local_prism('YokeLock',[(x-.015,z+.002),(x,z+.002),(x+.010,z+.015),(x-.005,z+.015)],
                       .002,ORANGE,turret,'y',side*(cheek+.004)-.001)
    rod('PitchDrive',(0,-(cheek+.010),z),(0,-(cheek+.024),z),.022,MOTOR,turret,20)
    rod('PitchDriveCap',(0,-(cheek+.024),z),(0,-(cheek+.026),z),.015,MOTOR_CAP,turret,16)


def ground_magazine(d, mag, depth, width, nested):
    """Tapered feed throat, removable bin and a captive lid. Sentry feed
    lanes share a central spine instead of stacking one hopper over another."""
    hero=d['role']=='hero'
    watch=d['role']=='sentry'
    height=width*.6+(.05 if watch else 0)
    base=-width*.30
    def ring(dx,dy,h,x=0):
        return [(u+x,v,base+h) for u,v in clipped(dx,dy,min(.012,dx*.16,dy*.15))]
    floor=ring(depth*.68,width*.64,0,-depth*.04)
    hip=ring(depth*.93,width*.97,height*.32)
    lip=ring(depth,width,height*.86)
    crown=ring(depth*.86,width*.91,height,depth*-.055)
    formed_skin('FeedFunnel',[floor,hip,lip,crown],ROBOT_PANEL,mag)
    formed_skin('MagazineLid',[crown,ring(depth*.86,width*.91,height+.004,-depth*.055),
                ring(depth*.78,width*.85,height+.008,-depth*.065)],CARBON,mag)
    # The lower seal also keys the bin to the rear cross-member.
    formed_skin('FeedSkirt',[ring(depth*.72,width*.68,.001,-depth*.04),
                             ring(depth*.87,width*.84,height*.20)],ROBOT_ALUMINUM,mag)
    for side in (-1,1):
        if nested:
            # Keep the crown inside the 235 mm folded envelope.
            continue
        # Wide shouldered drums on the sentry, a long single catch on hero.
        if watch:
            y=side*(width/2+.008)
            outline=[(-.024,.002),(.019,.002),(.031,.024),(.030,.082),
                     (.018,.093),(-.028,.085),(-.035,.056),(-.035,.014)]
            c4_local_prism('SentryFeedDrum',outline,.024,ROBOT_ALUMINUM,mag,'y',y-.012)
            for dx in (-.013,.012):
                c4_local_prism('DrumRunner',[(dx-.004,.012),(dx+.004,.018),(dx+.004,.074),(dx-.004,.067)],
                               .004,CARBON,mag,'y',y+side*.014-.002)
        else:
            y=side*width*.494
            dx=depth*.27
            h=base+height*.64
            profile=[(-dx,-.020),(dx,-.020),(dx+.010,.018),(-dx+.010,.018)]
            cut=[(-dx+.006,-.012),(dx-.006,-.012),(dx,.010),(-dx+.012,.010)]
            window_web('SightGlassFrame',mag,[(x,z+h) for x,z in profile],[(x,z+h) for x,z in cut],
                       y+side*.003,.006,ALLOY if hero else ROBOT_ALUMINUM)
            box('FeedWindow',(2*dx,.002,.022),(.004,y,h),LENS,mag,.001)
    if not nested:
        # Left loading hatch leaves the rear right receiver pedestal clear.
        x=-depth*.04
        y=-width*.18
        hatch=clipped(depth*.64,width*.37,.005)
        c4_local_prism('MagazineDoor',[(x+u,y+v) for u,v in hatch],.002,NYLON,mag,'z',base+height+.008)
        rod('HatchPivot',(x-depth*.28,y-width*.16,base+height+.011),
            (x+depth*.28,y-width*.16,base+height+.011),.002,ALLOY,mag,10)
        box('PullCatch',(.017,.009,.005),(x,y+width*.17,base+height+.011),ORANGE,mag,.001)


def lightened_link(parent, length, half, thickness, material, sweep):
    """A machined, splayed connecting rod. Bores and web are concentric to
    the IR joint line. All bends lie in XZ, preserving the tyre's lateral gap."""
    h=length
    profile=[(-.90*half,.007),(.86*half,.007),(1.06*half,-.022),
             (half+sweep,-h*.52),(.71*half,-h+.014),(.60*half,-h-.008),
             (-.64*half,-h-.008),(-.87*half,-h+.014),(-half+sweep,-h*.52),(-half,-.022)]
    cut=[(-.33*half,-.022),(.33*half,-.022),(.48*half,-.038),
         (.44*half+sweep,-h*.52),(.28*half,-h+.041),(.22*half,-h+.023),
         (-.22*half,-h+.023),(-.28*half,-h+.041),(-.44*half+sweep,-h*.52),(-.48*half,-.038)]
    window_web('ForgedLink',parent,profile,cut,0,thickness,material)
    for z,scale in [(0,.86),(-h,.66)]:
        bore=HardwareBatch()
        r=half*scale
        bore.section((0,0,z),(0,1,0),[(-thickness*.56,r), (thickness*.56,r),
                    (thickness*.56,r*.68),(-thickness*.56,r*.68)],18)
        bore.emit('LinkSeat',MOTOR_CAP,parent)


def wheel_cassettes(d, body, deck, bottom, ix, iy):
    """Four angular load boxes on the inboard wall of each wheel well.

    On swerve chassis the arm ends at the stationary kingpin cap. The
    straight-wheel and X-wheel versions carry the guide on a vertical web.
    The armour brackets and the full outboard tyre sweep stay exposed.
    """
    half=d['chassis_size_m'][0]/2
    caster=d['chassis_type']=='swerve'
    # The hollow upper rail runs continuously from the central bay toward
    # the standoff bolts. Covers are set inside the wheel's swept width.
    z0=bottom+.006
    z1=deck-.005
    h=z1-z0
    for sx in (-1,1):
        for sy in (-1,1):
            x0=ix+.007
            x1=half-.044
            y=sy*(iy-.004)
            def flank(p,q):
                return (sx*(x0+(x1-x0)*p),z0+q*h)
            frame=[flank(p,q) for p,q in [(0,.30),(.16,0),(.87,0),(1,.26),
                                            (1,.72),(.89,1),(.11,1),(0,.81)]]
            clear=[flank(p,q) for p,q in [(.12,.45),(.24,.24),(.67,.24),(.77,.36),
                                            (.83,.60),(.76,.75),(.26,.75),(.15,.63)]]
            window_web('TorqueBox',body,frame,clear,y,.007,ROBOT_ALUMINUM)
            c4_local_prism('DamperRecess',frame,.002,CARBON,body,'y',y-sy*.005-.001)
            if h>.05:
                for j in range(3):
                    ax,az=flank(.26+j*.14,.25)
                    bx,bz=flank(.36+j*.14,.73)
                    bar('DrySumpFin',(ax,y,az),(bx,y,bz),.005,.005,ALLOY,body,.0005)
            if caster:
                # The outboard cap needs a route back to the deck even
                # on the wide-track hero. Angle the spar down to the root.
                x=sx*d['wheelbase_m']/2
                z=2*d['wheel_radius_m']+d['suspension_travel_m']+.012
                a=(sx*min(abs(x),x1-.014),sy*(iy-.018),z1-.004)
                b=(x,sy*d['track_m']*.348,z)
                bar('KingpinStay',a,b,.021,.008,ALLOY,body,.001)
                bar('TorqueReaction',(a[0]-sx*.030,a[1],a[2]),b,.012,.007,CARBON,body,.001)
            # Return lips on the short end stop where the visible
            # referee mounting bracket starts.
            outer=half-.03
            u,v=.052,iy-.006
            if v-u>.025:
                profile=[(u,z0),(v-.012,z0),(v,z0+.009),(v,z1-.010),(v-.011,z1),(u,z1)]
                c4_local_prism('EndFold',[(sy*t,z) for t,z in profile],.006,
                               CARBON,body,'x',sx*(outer-.003)-.003)
                bar('EndDiagonal',(sx*(outer-.001),sy*(u+.003),z0+.003),
                    (sx*(outer-.001),sy*(v-.006),z1-.003),.010,.007,ALLOY,body,.0012)
        # Plate edges run under the rear bracket; the centre opens for
        # the field receiver and charge connection.
        cap=half-.03
        if h>.048:
            y=min(.105,iy-.018)
            sill=[(-y,.003),(-y+.022,.026),(y-.022,.026),(y,.003)]
            c4_local_prism('FrontCrossTie',[(v,z0+w) for v,w in sill],.007,ROBOT_MATTE,body,'x',sx*(cap-.005)-.0035)
    # A short folded tunnel joins both halves around the reader opening.
    for sy in (-1,1):
        span=ix-.010
        if span<.036:
            continue
        y=sy*(d['chassis_size_m'][1]/2-.026)
        z=min(z1,z0+.049)
        profile=[(-span,z0+.012),(-span+.018,z0),(span-.018,z0),
                 (span,z0+.012),(span-.006,z),(-span+.006,z)]
        c4_local_prism('SideReturn',profile,.006,NYLON,body,'y',y-.003)
        bar('BumperSpar',(-span+.010,y,z-.005),(span-.010,y,z-.005),.008,.009,ALLOY,body,.001)


def reader_bellows(body):
    """Corrugated debris envelope attached to the reader's existing scaling rig."""
    lift=bpy.data.objects.get('ReaderLift')
    if not lift or lift.parent!=body:
        return
    h=lift['rest_height_m']
    # The inner rail retains a 2 mm clearance to the four linear guides.
    profile=[]
    for i in range(15):
        d=.005*(i%2)
        profile.append([(x,y,-h*i/14) for x,y in clipped(.118+d,.101+d,.004)])
    formed_skin('ReaderShroud',profile,ROBOT_MATTE,lift)
    for level in (-.005,-h):
        a=clipped(.122,.106,.005)
        c4_local_prism('ReaderCollar',a,.005,ROBOT_ALUMINUM,lift,'z',level)


def elevator_boot(body, stage, height):
    """A telescopic actuator in the through-well. Its shroud compresses on
    the same stage node as the original screw, preserving tunnel clearance."""
    y=-stage.location.y
    def ring(step, w, d):
        return [(x,v+y,height*(step-.5)) for x,v in clipped(w,d,.010)]
    for k in range(3):
        t=k/3
        w=.086-k*.010
        depth=.094-k*.008
        formed_skin('LiftSection',[ring(t,w,depth),ring(t+.288,w,depth),ring(t+.333,w-.006,depth-.006)],
                    CARBON if k%2==0 else ROBOT_ALUMINUM,stage)
        formed_skin('LiftWiper',[ring(t+.278,w+.002,depth+.002),ring(t+.302,w+.002,depth+.002)],
                    ALLOY,stage)
    for sy in (-1,1):
        p=[(-.045,0),(.045,0),(.022,.09),(-.025,.09)]
        formed_skin('StageCradle',[[ (x,sy*(.046+v),z+v*.20) for x,v in p]
                       for z in (.046,.055)],ROBOT_ALUMINUM,body)
        for sx in (-1,1):
            bar('WellStringer',(sx*.025,sy*.119,.067),(sx*.053,sy*.171,.089),
                .010,.009,CARBON,body,.001)


def mast_carriage(slew, lift):
    """Split bearing shoes transfer the box boom's bending load into both
    guides. Their inner faces stay outside the widest sleeve at every lift."""
    for side in (-1,1):
        # The V-foot sits entirely inside the 62 mm slew drive radius.
        foot=[(-.047,.016),(.038,.016),(.028,.022),(.014,.028),
              (-.016,.028),(-.037,.022)]
        c4_local_prism('GuideButtress',foot,.008,ALLOY,slew,'y',side*.039-.004)
        # A closed runner shoe rides outside the rail, with a keyed jaw
        # around the beam midway between front and back guide rollers.
        flank=[(-.035,-.020),(-.017,-.028),(.026,-.025),(.054,-.009),
               (.054,.012),(.037,.022),(-.018,.026),(-.035,.015)]
        window=[(-.022,-.012),(-.012,-.018),(.013,-.017),(.034,-.008),
                (.034,.009),(.022,.014),(-.012,.017),(-.022,.010)]
        window_web('LiftCheek',lift,flank,window,side*.030,.006,ROBOT_ALUMINUM)
        for x in (-.023,.030):
            rod('RunnerAxle',(x,side*.032,0),(x,side*.055,0),.008,MOTOR_CAP,lift,12)
            rod('RunnerLock',(x,side*.055,0),(x,side*.057,0),.005,ORANGE,lift,6)
        # Wide mouth bears on the wear pads above and below the boom.
        for z in (-.019,.019):
            bar('ShoeGusset',(.031,side*.052,0),(.051,side*.029,z),
                .006,.005,CARBON,lift,.0006)
    # Rear bevel and matching ties around the motor at the foot.
    s27_ring_z('SlewLock',.059,.064,.005,.010,ROBOT_ALUMINUM,slew,segments=32)


def arm_bridge(d,body,deck,x,y):
    """Contoured extension of the cruciform deck out to a heavy's slew axis.
    The sides start on the two machined edges of the existing wheel well."""
    sy=math.copysign(1.,y)
    cx,cy=d['wheelbase_m']/2,d['track_m']/2
    w=d['wheel_width_m']
    sweep=math.hypot(d['wheel_radius_m'],w/2+.006)+.006
    ix=cx-sweep
    iy=cy-(w/2+.028 if d['chassis_type']=='mecanum' else sweep)
    tip, outer=x+.078,abs(y)+.078
    boundary=[(ix,iy),(.245,iy),(tip,iy+.018),(tip,outer-.046),
              (tip-.038,outer),(ix+.034,outer),(ix,outer-.033)]
    c4_local_prism('CornerCantilever',[(u,sy*v) for u,v in boundary],.003,CARBON,body,'z',deck-.003)
    # Radial ears straddle the deck joints. They terminate outside the
    # turntable, so the mast clears them even at the lowest lift position.
    for yaw in (-.85, -2.25, -2.91):
        nx,ny=math.cos(yaw),sy*math.sin(yaw)
        ear=[(x+nx*u-ny*v,y+ny*u+nx*v) for u,v in
             [(.071,-.016),(.093,-.012),(.101,-.006),(.101,.006),(.093,.012),(.071,.016)]]
        c4_local_prism('BridgeKey',ear,.006,ROBOT_ALUMINUM,body,'z',deck)
        fasteners('BridgeStud',[(x+.089*nx,y+.089*ny,deck+.006)],(0,0,1),body,.004,.002)
