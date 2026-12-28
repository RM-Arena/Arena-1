"""Chassis panels and rig details shared across Arena-1's built-in families.

These parts attach only to structural members, not to a judge panel, emitter
or lens. Coordinates are in each component's own rigid frame in metres.
"""


exec((SOURCE/'ground_frames.py').read_text(), globals())


def screw_strip(name, parent, a, b, n, up=(0,0,1), r=.0026):
    a,b=Vector(a),Vector(b)
    fasteners(name,[tuple(a.lerp(b,j/(n-1))) for j in range(n)],up,parent,r,r*.52)


def recessed_cover(name,parent,x,y,z,w,h,vent=True,material=None):
    """Two-piece moulding with a gasket and through-slots in the outer skin."""
    skin=material or ROBOT_PANEL
    c=min(w,h)*.14
    def panel(suffix,ww,hh,offset,thick,finish):
        p=c4_local_prism(name+suffix,clipped(ww,hh,c),thick,finish,parent,'z',z+offset)
        p.location.xy=(x,y)
    panel('Seal',w+.003,h+.003,0,.0014,LOOM)
    if not vent:
        panel('Skin',w,h,.0014,.0015,skin)
    else:
        for sign in (-1,1):
            box('FrameSide',(.012,h,.0015),(x+sign*(w-.012)/2,y,z+.00215),skin,parent,.0004)
            box('FrameEnd',(w-.024,.010,.0015),(x,y+sign*(h-.010)/2,z+.00215),skin,parent,.0004)
        bars=HardwareBatch()
        count=max(3,int((w-.024)/.009))
        step=(w-.024)/count
        for k in range(count):
            u=x-(w-.024)/2+step*(k+.5)
            shift=step*.21
            points=[(u-step*.31-shift,y-h/2+.010),(u+step*.31-shift,y-h/2+.010),
                    (u+step*.31+shift,y+h/2-.010),(u-step*.31+shift,y+h/2-.010)]
            bars.solid(*[[(a,b,v) for a,b in points] for v in (z+.0014,z+.0029)])
        bars.emit('CoolingGrille',skin,parent)
    fasteners(name+'Fixings',[(x+a*(w*.5-.006),y+b*(h*.5-.006),z+.0029)
                              for a in (-1,1) for b in (-1,1)],(0,0,1),parent,.0021,.0009)


def trunk_panels(d,body,hw,top,bottom):
    """Sandwich plates with an open edge lattice on the balancing trunk."""
    z=(top+bottom)/2
    half=(top-bottom)/2-.008
    span=.143
    for side in (-1,1):
        y=side*(hw-.012)
        # A tinted interior wall is recessed from the machined uprights.
        c4_local_prism('InsideSkin',clipped(.308,half*1.90,.009),.002,
                       ROBOT_MATTE,body,'y',y-side*.011-.001).location.z=z
        for s in (-1,1):
            box('SideStringer',(.325,.010,.011),(0,y,z+s*(half-.005)),ALLOY,body,.001)
            box('CableShield',(.195,.006,.009),(0,y+side*.008,z+s*(half-.005)),NYLON,body,.001)
        # The serial hip hangs from a central socket. Five-bar pivots are
        # out at the ends and need a wider middle inspection window.
        split=.079 if d.get('leg_type')=='serial' else .050
        for sx in (-1,1):
            span=.163-split
            def web(x,h):
                return (sx*(split+x*span),z+h*half)
            profile=[web(0,-.50),web(.20,-.88),web(.87,-.88),web(1,-.66),
                     web(1,.42),web(.78,.89),web(.07,.89),web(0,.72)]
            opening=[web(.16,-.28),web(.31,-.58),web(.75,-.58),web(.81,-.47),
                     web(.81,.28),web(.66,.61),web(.22,.61),web(.16,.46)]
            window_web('TrunkCasting',body,profile,opening,y,.008,
                       ALLOY if d.get('leg_type')=='serial' else ROBOT_ALUMINUM)
            bar('TrunkTie',(sx*(split+.31*span),y,z-.59*half),
                (sx*(split+.60*span),y,z+.60*half),.008,.006,CARBON,body,.001)
        if d.get('leg_type')!='serial':
            box('HipSocket',(.102,.009,half*1.71),(0,y,z),NYLON,body,.002)
        fasteners('WebBolts',[(x,y+side*.005,z+s*(half-.006)) for x in (-.155,-.069,.069,.155) for s in (-1,1)],
                  (0,side,0),body,.0032,.0014)
        for s in (-1,1):
            x=s*.148
            bar('TrunkCorner',(x,side*(hw-.014),bottom+.009),(s*.165,side*(hw-.035),top-.005),
                .011,.013,ROBOT_ALUMINUM,body)
            box('FrontPost',(.016,.012,top-bottom-.011),(x,side*.095,(top+bottom)/2),
                ROBOT_ALUMINUM,body,.002)
            # Axle drive loom runs inboard on the upper lip.
            loom('HipReturn',[(x,y,top-.018),(x,side*(hw-.028),top-.012),
                 (x*.90,side*(hw-.04),top-.010),(x*.59,side*(hw-.055),top-.012),
                 (x*.48,side*(hw-.045),top-.031)],.004,body)
        # Faceted end plates leave an opening for the receiver harness.
        c4_local_prism('EndSkin',clipped(hw*1.60,half*1.73,.009),.004,
                       NYLON,body,'x',side*.151-.002).location.z=z
        for j in (-1,1):
            for i in range(4):
                box('EndVent',(.002,.042,.004),(side*.154,j*.088,z+.011-i*.010),MATRIX,body,.0006)
            fasteners('EndFasteners',[(side*.153,j*.123,z+v) for v in (-.022,.022)],
                      (side,0,0),body,.0029,.0013)
        # The folded rollover sill spans both upper corner hard points.
        for sx in (-1,1):
            chamfer=[(.163,.047),(.163,hw-.024),(.126,hw-.009),
                     (.094,hw-.009),(.139,hw-.049),(.139,.062)]
            c4_local_prism('TrunkShoulder',[(sx*x,side*v) for x,v in chamfer],
                           .006,ROBOT_ALUMINUM,body,'z',top)
        screw_strip('DeckEdge',body,(-.145,side*(hw*.9-.008),top),(.145,side*(hw*.9-.008),top),7)
        # Keep low-axis gimbal clearance over the whole lid.
        recessed_cover('DriveLid',body,-.091,side*.084,top,.107,.071)
    ring=s27_ring_z('BearingBezel',.042,.055,.003,top,ALLOY,body,segments=36)
    fasteners('BearingScrews',[(.049*math.cos(a),.049*math.sin(a),top+.003)
                              for a in (j*math.pi/4 for j in range(8))],(0,0,1),body,.0023,.0012,MOTOR)
    recessed_cover('ServiceDoor',body,.097,.078,top,.072,.093,False,NYLON)


def wheel_deck_panels(d,body,deck,bottom,ix,iy):
    """Trussed torsion box and suspension access from both sides."""
    h=deck-bottom-.013
    h0=bottom+.006
    wheel_cassettes(d,body,deck,bottom,ix,iy)
    for s in (-1,1):
        y=s*(iy-.009)
        for x in (-ix+.009,ix-.009):
            stem=s*(iy+.007)
            tip=s*(d['chassis_size_m'][1]*.5-.045)
            for level in (h0+.005,h0+h-.005):
                box('CrossRail',(.010,abs(tip-stem),.009),(x,(tip+stem)/2,level),ROBOT_ALUMINUM,body,.001)
            for j in range(3):
                y0=stem+j*(tip-stem)/3
                y1=y0+(tip-stem)/3
                bar('GateTruss',(x,y0,h0+.004),(x,y1,h0+h-.004),.007,.008,ALLOY,body,.001)
            screw_strip('CrossMemberFix',body,(x,stem,deck),(x,tip,deck),3)
        screw_strip('DeckRivets',body,(-.172,y,deck),(.096 if d['role']=='heavy' else .172,y,deck),8)
        # Access door clear of the fitments at the centre of the machine.
        if d['role'] not in ('heavy','engineer'):
            recessed_cover('SideLocker',body,0,s*.155,deck,.132,.061)
        # Protected signal pair going from the power module to the distribution box.
        loom('SleevedSupply',[(.096,s*.085,deck-.015),(.114,s*.089,deck-.023),
              (.129,s*.090,deck-.027),(.149,s*.081,deck-.023),(.157,s*.074,deck-.012)],.004,body)
    if h>.046:
        for s in (-1,1):
            x=s*.172
            for y in (-.070,.070):
                box('EquipmentWall',(.008,.053,h-.007),(x,y,h0+h/2),NYLON,body,.0015)
                for k in range(5):
                    box('AirSlot',(.002,.034,.003),(x+s*.004,y,h0+h*.65-k*.007),MATRIX,body,0)
    # Helical springs have a visible gap between coils.
    for sx in (-1,1):
        for sy in (-1,1):
            x,y=sx*(ix-.013),sy*(iy-.015)
            heights=[h0+.003+(h-.006)*i/48 for i in range(49)]
            s27_cyl('DamperBody',.005,h,(x,y,h0+h/2),MOTOR,body,vertices=10)
            loom('DamperSpring',[(x+.0085*math.cos(i*math.pi/4),y+.0085*math.sin(i*math.pi/4),z)
                                 for i,z in enumerate(heights)],min(.00125,h/19),body,SPRING,5)
            for z in (h0+.002,h0+h-.002):
                s27_cyl('DamperSeat',.011,.003,(x,y,z),ALLOY,body,vertices=14)


def well_panels(body,deck):
    """Thin oblique ties close the four windows around the lowering stage."""
    for s in (-1,1):
        for t in (-1,1):
            # Inner tangent of this brace is outside the angled optical head.
            a,b=(s*.056,t*.174,deck-.007),(s*.170,t*.060,deck-.007)
            bar('ApertureCorner',a,b,.009,.006,CARBON,body,.001)
            loom('WellBoot',[(s*.056,t*.171,deck-.012),(s*.087,t*.138,deck-.012),
                 (s*.122,t*.103,deck-.012),(s*.165,t*.060,deck-.012)],.003,body)
            fasteners('CornerFix',[(s*.062,t*.181,deck-.0035),(s*.183,t*.063,deck-.0035)],
                      (0,0,1),body,.003,.0012)
        screw_strip('CellFix',body,(s*.201,-.054,deck-.0035),(s*.201,.054,deck-.0035),5)
        recessed_cover('CellDoor',body,s*.179,0,deck-.0035,.041,.118,True,NYLON)
        for x in (-.060,.060):
            bar('ShelfBrace',(x,s*.174,deck-.007),(x*.73,s*.203,.196),.006,.007,ALLOY,body,.001)


def collar(parent, position, radius, axis, finish=0):
    """Small captive bearing with a separate seal and four socket screws."""
    axis=Vector(axis).normalized()
    a=axis.orthogonal().normalized()
    b=axis.cross(a)
    p=Vector(position)
    band=HardwareBatch()
    band.section(p,axis,[(0,radius),(.0017,radius),(.0017,.70*radius),(0,.70*radius)],20)
    band.emit('RaceSeal',MOTOR if finish else ALLOY,parent)
    fasteners('RaceBolt',[tuple(p+.0017*axis+radius*.83*u) for u in (a,b,-a,-b)],
              axis,parent,radius*.102,.001,MOTOR_CAP if finish else NYLON)


def hopper(parent,centre,depth,width,height,level=0):
    """Sloping hopper, clear inspection slot and fill door with hinge pin."""
    x,y,z=centre
    frame=HardwareBatch()
    def contour(a,b,t):
        return [(x+u,y+v,z+t) for u,v in clipped(a,b,min(.010,b*.15,a*.16))]
    frame.solid(contour(depth*.83,width*.83,0),contour(depth,width,height*.38))
    frame.solid(contour(depth,width,height*.38),contour(depth,width,height))
    frame.emit('HopperShell',ROBOT_PANEL,parent)
    for h in (.39,.92):
        m=c4_local_prism('HopperBand',clipped(depth+.0018,width+.0018,.008),.0032,NYLON,parent,'z',z+h*height)
        m.location.xy=(x,y)
    lid=c4_local_prism('HopperCap',clipped(depth+.002,width+.002,.008),.005,CARBON,parent,'z',z+height,.0008)
    lid.location.xy=(x,y)
    for s in (-1,1):
        wy=y+s*(width/2+.0007)
        for k in (-1,1):
            box('HopperRib',(.005,.003,height*.49),(x+k*depth*.303,wy,z+height*.65),ROBOT_ALUMINUM,parent,.0005)
        box('LevelBezel',(depth*.47,.002,height*.27),(x,wy,z+height*.648),NYLON,parent,.0007)
        box('LevelWindow',(depth*.43,.001,height*.21),(x,wy+s*.0013,z+height*.65),LENS,parent,.0004)
        for i in range(3):
            box('LevelTick',(.004,.0006,.0014),(x+depth*.15,wy+s*.0019,z+height*(.57+i*.075)),ALLOY,parent,0)
        fasteners('HopperRivets',[(x+k*depth*.30,wy+s*.0015,z+height*h)
                   for k in (-1,1) for h in (.48,.80)],(0,s,0),parent,.002,.001)
    if height>.037:
        # The narrow rear quadrant carries the level reference and position puck.
        w=depth*.71
        p=y-width*.17
        recessed_cover('FeedHatch',parent,x,p,z+height+.005,w,width*.48,False,NYLON)
        rod('HopperHinge',(x-w*.42,p-width*.248,z+height+.009),
            (x+w*.42,p-width*.248,z+height+.009),.0022,ALLOY,parent,12)
        box('RetainingClip',(.017,.008,.003),(x+w*.29,p+width*.222,z+height+.010),ORANGE,parent,.0005)


def head_hardware(d, turret, pitch, z, cheek, half, cx, width):
    # Bearing seals and lock tabs are rigid on the yaw yoke.
    for s in (-1,1):
        if s>0:
            collar(turret,(0,s*(cheek+.0093),z),.013,(0,s,0),1)
        else:
            collar(turret,(0,s*(cheek+.0262),z),.013,(0,s,0),1)
        fasteners('PitchPlateBolts',[(u,s*(cheek+.003),z-.023) for u in (-.018,.018)],
                  (0,s,0),turret,.0027,.0015)
        # Cassette screws, outer thrust races and the small locking dog.
        y=s*width*.58
        z0=half+.0076
        s27_cyl('FlywheelCover',.015,.0024,(cx,y,z0+.0012),CARBON,pitch,vertices=20)
        s27_ring_z('FlywheelLock',.007,.011,.0016,z0+.0024,ALLOY,pitch,(cx,y),16)
        fasteners('FlywheelScrew',[(cx,y,z0+.0025)],(0,0,1),pitch,.0035,.002)
        for sign in (-1,1):
            fasteners('CassetteFix',[(cx+sign*.019,s*(width-.009),z0)],(0,0,1),pitch,.0027,.0014)
    # An actual dark camera surround, locking focus ring and captive clamp.
    nested=lowers_muzzle(d)
    x=.006 if nested else .027
    h=.031 if nested else .041
    fasteners('CameraTrim',[(x+.0146,s*.013,h+t*.007) for s in (-1,1) for t in (-1,1)],
              (1,0,0),pitch,.0016,.0009)
    for s in (-1,1):
        box('CameraFoot',(.017,.003,h-.010-half-.007),(x,s*.012,(h-.010+half+.007)/2),NYLON,pitch,.0005)
    if not nested:
        loom('CameraData',[(x-.014,-.006,h),(-.003,-.006,h-.002),
             (-.010,-.015,h-.005),(-.009,-.025,h-.009),(.004,-.027,half+.010)],.002,pitch)
        reach=d['muzzle_reach_m']
        end=reach-(.120 if d['role']=='hero' else .109)
        for side in (-1,1):
            start=.061 if d['role']=='hero' else .044
            y=.017 if d['role']=='hero' else .012
            # Hollow, tapered barrel cradle. Leave the bore, front face of
            # the velocity sensor and both vision windows completely open.
            outer=.030 if d['role']=='hero' else .016
            fore=end-.010
            if fore-start>.036:
                def face(x,r,h):
                    return [(x,side*(r+dy),zz*h) for dy,zz in
                            [(0,-.82),(.004,-1),(.009,-.72),(.009,.51),(.005,1),(0,.92)]]
                formed_skin('BarrelCradle',[face(start,outer+.011,half+.007),
                         face(start+.017,outer+.008,half+.007),face(fore,outer,.012)],CARBON,pitch)
                radius=.0265 if d['role']=='hero' else .012
                if side>0:
                    c4_ring('TubeClamp',radius,outer+.006,.010,ROBOT_ALUMINUM,pitch,fore-.010,24)
            else:
                bar('BarrelStay',(start,side*.034,half+.003),(end-.008,side*y,0),
                    .006,.004,NYLON,pitch,.0006)


def module_details(d,module,pitch,base,muzzle,top,back):
    """Quick-change head. Dovetail shoes, visible latches and fan cutouts."""
    for s in (-1,1):
        if s>0:
            collar(module,(0,s*.142,muzzle),.019,(0,s,0),1)
        else:
            collar(module,(0,s*.156,muzzle),.015,(0,s,0),1)
        # A perforated keeper lies outside the handoff edge of the trunnion.
        y=s*.1152
        for i in range(6):
            x=.038+i*.010
            bar('CoolingSlot',(x,y,.034),(x+.008,y,.051),.003,.003,MATRIX,pitch,.0004)
        for x in (-.055,.011,.088):
            fasteners('HeadBolt',[(x,s*.116,.054)],(0,s,0),pitch,.0028,.0012)
        bar('CheekStiffener',(.061,s*.135,base+.022),(.033,s*.135,muzzle+.019),
           .009,.005,ROBOT_ALUMINUM,module,.001)
        fasteners('CheekPins',[(x,s*.138,base+.022) for x in (-.056,.056)],(0,s,0),module,.004,.0018)
        box('SlideKey',(.106,.010,.009),(-.005,s*.104,base+.016),ALLOY,module,.001)
        loom('ModuleLead',[(.083,s*.040,.054),(.104,s*.038,.050),(.119,s*.034,.035),
             (.133,s*.025,.024),(.149,s*.013,.018),(.166,s*.011,.012)],.003,pitch)
    for x in (-.058,.032,.090):
        fasteners('TopFix',[(x,s*.105,.071) for s in (-1,1)],(0,0,1),pitch,.0032,.0017)
    recessed_cover('UpperService',pitch,.090,-.046,.071,.029,.092,True,ROBOT_ALUMINUM)
    collar(pitch,(.136,.075,.086),.009,(1,0,0),1)


def heavy_frame(body, deck, dock):
    folded_tower(body,deck+.012,dock-.050,True)
    for s in (-1,1):
        # The bridge stands on the rear deck, outside the energy unit cages.
        bar('BridgeStay',(-.200,s*.063,deck-.002),(-.201,s*.053,deck+.059),.012,.009,NYLON,body)
        bar('BridgeStrut',(-.168,s*.034,deck+.002),(-.201,s*.053,deck+.056),.007,.008,ALLOY,body)
        recessed_cover('DriveElectronics',body,.097,s*.081,deck,.076,.064)
        screw_strip('ForeDeckBolts',body,(.129,s*.121,deck),(.220,s*.121,deck),4)
        # Cradle feet and compliant liners remain below the grasped cylinder.
        s27_ring_z('CradleLiner',.034,.046,.003,deck+.010,TYRE,body,(-.143,s*.095),24)
    # Two gussets and a closed DIN rail tie the elevated post to the rear frame.
    box('RearCarrier',(.048,.15,.010),(-.200,.168,deck+.006),CARBON,body,.001)
    for y in (.179,.233):
        bar('PostStrap',(-.165,y,deck+.011),(-.244,.240,deck+.051),.014,.009,NYLON,body)
    for z in (deck+.122,deck+.209):
        box('CableTie',(.022,.050,.005),(-.244,.240,z),LOOM,body,.001)
    loom('RearHarness',[(-.194,.136,deck+.026),(-.209,.144,deck+.023),(-.236,.187,deck+.024),
         (-.237,.213,deck+.047),(-.236,.220,deck+.085),(-.235,.222,deck+.221)],.003,body)
