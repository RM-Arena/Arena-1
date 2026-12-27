"""Built-in competition robots driven by the shared SI design file.

Referee modules follow the published outlines (armor 135x125 / 230x127, A-type
brackets, 285x85 light bar, 76x63 main control, muzzle speed modules); the rest
is a plausible RoboMaster build: mecanum modules with 12 rollers and M3508
gearmotors, GM6020 gimbal axes, friction-wheel launchers, a five-bar
wheel-legged chassis and a lift/boom/three-axis-wrist engineer arm.
Animated nodes are listed in assets/README.md and driven by the viewer.
"""


def spec_materials():
    hardware_materials()
    global ROBOT_MATTE, ROBOT_ALUMINUM, ROBOT_PANEL, STATUS_WHITE, CARBON, ALLOY, MOTOR, MOTOR_CAP, REF_GRAY, LENS, TYRE, SPRING, ORANGE
    ROBOT_MATTE=mat('RobotMatteGraphite',(.045,.055,.064),.1,.85)
    ROBOT_ALUMINUM=mat('RobotMatteAluminum',(.24,.28,.30),.25,.8)
    ROBOT_PANEL=mat('TeamPrimaryShell',(.20,.27,.32),.1,.84)
    STATUS_WHITE=mat('StatusWhite',(.8,.8,.74),0,.8,.4)
    CARBON=mat('CarbonPlate',(.028,.03,.034),.2,.55)
    ALLOY=mat('MachinedAlloy',(.42,.45,.47),.75,.38)
    MOTOR=mat('MotorHousing',(.10,.105,.11),.6,.42)
    MOTOR_CAP=mat('MotorCapSilver',(.55,.57,.58),.85,.3)
    REF_GRAY=mat('RefereeModuleGray',(.16,.17,.18),.15,.7)
    LENS=mat('CameraLens',(.03,.05,.07),.9,.08,.2)
    TYRE=mat('PolyurethaneRoller',(.035,.035,.038),0,.9)
    SPRING=mat('SpringSteelOrange',(.75,.32,.06),.6,.4)
    ORANGE=mat('WarningOrange',(.85,.38,.06),.2,.55)


def rod(name,a,b,radius,material,parent,vertices=12):
    direction=Vector(b)-Vector(a)
    o=s27_cyl(name,radius,direction.length,tuple((Vector(a)+Vector(b))/2),material,parent,vertices=vertices)
    o.rotation_euler=direction.to_track_quat('Z','Y').to_euler()
    return o


def bar(name,a,b,width,depth,material,parent,bevel=.002):
    """Rectangular section member between two points (width across, depth up)."""
    direction=Vector(b)-Vector(a)
    o=box(name,(width,depth,direction.length),tuple((Vector(a)+Vector(b))/2),material,parent,bevel)
    o.rotation_euler=direction.to_track_quat('Z','Y').to_euler()
    return o


def m3508(name,location,axis,parent,scale=1.0):
    """M3508 gearmotor: Ø42 motor can, Ø36 planetary head and output hub along an axis."""
    v=Vector(axis).normalized();c=Vector(location)
    rod(name+'Can',c,c+v*.052*scale,.021*scale,MOTOR,parent,20)
    rod(name+'Gearbox',c+v*.052*scale,c+v*.072*scale,.018*scale,MOTOR_CAP,parent,20)
    rod(name+'Cap',c-v*.004*scale,c,.0175*scale,MOTOR_CAP,parent,20)
    rod(name+'Lead',c+Vector((0,0,.018*scale)),c+Vector((0,0,.018*scale))-v*.03*scale,.003,ROBOT_MATTE,parent,6)


def gm6020(name,location,axis,parent):
    """GM6020 gimbal motor: Ø66 x 30 mm pancake with a bolt ring."""
    v=Vector(axis).normalized();c=Vector(location)
    rod(name+'Stator',c-v*.015,c+v*.015,.033,MOTOR,parent,28)
    rod(name+'Rotor',c+v*.015,c+v*.021,.026,MOTOR_CAP,parent,28)
    rod(name+'Ring',c-v*.017,c-v*.015,.030,MOTOR_CAP,parent,28)


def referee_box(name,size,location,parent,material=None,screen=False):
    o=box(name,size,location,material or REF_GRAY,parent,.003)
    if screen:box(name+'Screen',(size[0]*.45,size[1]*.55,.002),(location[0]+size[0]*.12,location[1],location[2]+size[2]/2+.001),LENS,parent,0)
    return o


def battery(name,location,parent,yaw=0):
    local=empty(name,parent);local.location=location;local.rotation_euler[2]=yaw
    box('BatteryCradle',(.19,.10,.012),(0,0,.006),ROBOT_ALUMINUM,local,.003)
    box('BatteryPack',(.17,.075,.052),(0,0,.038),ROBOT_MATTE,local,.008)
    box('BatteryLabel',(.08,.0015,.02),(0,.0378,.04),REF_GRAY,local,0)
    for k in range(4):box('BatteryGauge',(.006,.0015,.004),(.05+k*.009,.0378,.052),STATUS_WHITE,local,0)
    return local


def verify_robot_envelope(slot,d):
    air=d['role']=='aerial'
    measurement=AssemblyBounds(o for o in bpy.context.scene.objects
                               if not air or not o.name.startswith(('RigidSafetyMast','SafetyHookRing')))
    dimensions=measurement.size
    limit=CONFIG['rulebook']['construction']['envelope'][d['role']]
    legged=d.get('chassis_type')=='wheel_legged'
    pose_inspection(d,True)
    stowed=dimensions()
    pose_inspection(d,False)
    if not all(a<=b+.002 for a,b in zip(stowed,limit['stowed_m'])):
        extents=[]
        for obj in bpy.context.scene.objects:
            if obj.type=='MESH':
                pts=[obj.matrix_world@Vector(v) for v in obj.bound_box]
                extents.append((obj.name,[round(min(p[i] for p in pts),3) for i in range(3)],[round(max(p[i] for p in pts),3) for i in range(3)]))
        for axis in range(3):
            print('AXIS',axis,sorted(extents,key=lambda e:e[1][axis])[:3],sorted(extents,key=lambda e:-e[2][axis])[:3])
    assert all(a<=b+.002 for a,b in zip(stowed,limit['stowed_m'])),f'{slot} stowed mesh exceeds specification: {stowed}'
    turret=bpy.data.objects.get('Turret');pitch=bpy.data.objects.get('GunPitch');maximum=stowed[:]
    poses=[(d['leg_min_m'],0),(d['leg_max_m'],0)] if legged else [None]
    if legged and d.get('leg_type')=='serial':
        # Self-righting swings tucked or nominal legs a full turn about the hips.
        poses+=[(length,k*math.pi/4) for length in (d['leg_min_m'],d['leg_nominal_m']) for k in range(1,8)]
    for legs in poses:
        if legs:pose_legs(d,*legs)
        if turret and pitch:
            for yaw in range(0,360,15):
                for elevation in [-15,0,45]:
                    turret.rotation_euler[2]=math.radians(yaw);pitch.rotation_euler[1]=-math.radians(elevation)
                    size=dimensions();maximum=[max(a,b) for a,b in zip(maximum,size)]
            turret.rotation_euler[2]=0;pitch.rotation_euler[1]=0
    if legged:pose_legs(d,d['leg_nominal_m'])
    if d['role']=='engineer':
        arm=d['arm'];lim=arm['limits']
        for slew in [lim[0][0],-math.pi/2,0,math.pi/2,lim[0][1]]:
            for lift in lim[1]:
                for pitch_q in [lim[4][0],0,lim[4][1]]:
                    pose_arm(arm,[slew,lift,lim[2][1],0,pitch_q,0,1])
                    if d.get('arm_count')==2:pose_arm(d['arm2'],[-slew,lift,d['arm2']['limits'][2][1],0,pitch_q,0,1],'Aux_')
                    size=dimensions();maximum=[max(a,b) for a,b in zip(maximum,size)]
        pose_arm(arm,arm['stowed'])
        if d.get('arm_count')==2:pose_arm(d['arm2'],d['arm2']['stowed'],'Aux_')
    assert all(a<=b+.002 for a,b in zip(maximum,limit['extended_m'])),f'{slot} articulated envelope exceeds specification: {maximum}'
    envelope={'slot':slot,'stowed_mesh_m':stowed,'articulated_mesh_max_m':maximum,'stowed_limit_m':limit['stowed_m'],'extended_limit_m':limit['extended_m'],'bare_mass_kg':d['bare_mass_kg'],'referee_mass_kg':d['referee_mass_kg'],'mast_excluded':d['role']=='aerial'}
    if d.get('transform_allowed'):
        pose_transform(d,1)
        folded=[0,0,0];top=0.0
        for yaw in range(0,360,15):
            for elevation in [-15,-8,0,8]:
                turret.rotation_euler[2]=math.radians(yaw);pitch.rotation_euler[1]=-math.radians(elevation)
                folded=[max(a,b) for a,b in zip(folded,dimensions())]
                top=max(top,measurement.bounds()[1][2])
        assert top<=d['folded_height_m']+.002,f'{slot} folded mesh exceeds tunnel height: {top}'
        envelope.update(folded_mesh_max_m=folded,folded_top_m=top,folded_height_limit_m=d['folded_height_m'])
        pose_transform(d,0);turret.rotation_euler[2]=0;pitch.rotation_euler[1]=0
    (OUT/f'robot-{slot}-envelope.json').write_text(json.dumps(envelope,indent=2))


def wheel_pack(d,body,i,sx,sy,x,y,deck):
    """Each tyre rotates inside its own travelling yoke. The steering kingpin
    and spring stay out of the swept tread, including on a compressed corner."""
    kind=d['chassis_type'];r=d['wheel_radius_m'];w=d['wheel_width_m']
    carrier=empty('Suspension_'+str(i),body);carrier.location=(x,y,r)
    module=carrier
    if kind=='swerve':
        module=empty('SteerModule_'+str(i),carrier)
        for side in (-1,1):
            dy=side*(w*.525+.005)
            bar('SteerFork',(0,dy,-.012),(0,dy,r+.004),.025,.006,ROBOT_ALUMINUM,module,.001)
            rod('AxleBearing',(0,dy-side*.0035,0),(0,dy+side*.005,0),.016,MOTOR_CAP,module,18)
        box('ForkBridge',(.034,w*1.05+.017,.004),(0,0,r+.003),CARBON,module,.001)
        cyl('SwivelDisc',.024,.002,(0,0,r+.006),MOTOR_CAP,module,vertices=20)
        # The 60 mm steering slide nests above the wheel at full bump.
        fixed=2*r+d['suspension_travel_m']+.0087
        post=empty('Kingpin_'+str(i),body)
        post['seat_z_m']=fixed;post['hub_z_m']=r+.0073
        post.location=(x,y,(2*r+.0073+fixed)/2)
        s27_cyl('SlideRod',.009,fixed-(2*r+.0073)-.0003,(0,0,0),ALLOY,post,vertices=16)
        cyl('SteerBearing',.026,.003,(x,y,fixed+.0015),MOTOR,body,vertices=24)
        box('SteerBridge',(.027,abs(y)*.66,.003),(x,y*.697,fixed+.0045),ROBOT_ALUMINUM,body,.001)
        steering_gear(d,body,module,x,y,fixed)
    else:
        # Omnis turn the complete drive pod 45 degrees, including the hub motor.
        if kind=='omni':carrier.rotation_euler[2]=-sx*sy*math.pi/4
        rod('DriveHub',(0,-sy*(w*.5+.002),0),(0,-sy*(w*.5+.018),0),.023,MOTOR,carrier,20)
        rod('DriveCap',(0,-sy*(w*.5+.018),0),(0,-sy*(w*.5+.022),0),.019,MOTOR_CAP,carrier,18)
        bar('TrailingLink',(0,-sy*(w*.5+.015),-.006),(-sx*.036,-sy*(w*.5+.015),.042),.022,.008,ROBOT_ALUMINUM,carrier)
        drive_guide(d,body,carrier,x,y,sx,sy,deck)
    wheel=empty('Wheel_'+str(i),module)
    if kind=='swerve':
        drive_tyre(wheel,r,w)
    else:
        mecanum_wheel(wheel,r,w,0 if kind=='omni' else 1 if sx*sy>0 else -1,-sy)
    return carrier


def chassis_spine(d,body,deck,well):
    """A cruciform floor cut around the four wheel envelopes, or an annular
    frame with a clear central bore for the descending turret."""
    hl,hw=[a*.5 for a in d['chassis_size_m'][:2]]
    cx,cy=d['wheelbase_m']/2,d['track_m']/2
    radius=d['wheel_radius_m'];ww=d['wheel_width_m']
    clearance=math.hypot(radius,ww/2+.006)+.006
    ix=min(hl-.03,cx-clearance)
    iy=cy-(ww/2+.028 if d['chassis_type']=='mecanum' else clearance)
    bottom=d.get('ground_clearance_m',.035)+d['suspension_static_compression_m']+.013
    if well:
        # The complete 17 mm cassette descends through a 312 mm opening.
        # Each pack and its harness sits OUTSIDE the yaw sweep, even at the
        # low-side pitch stop. The floor ties run below the lower bearing.
        for s in (-1,1):
            for h in (bottom-.045,deck-.006):
                for axis in range(2):
                    core = box('ApertureSill',(.048,.152,.005),(s*.181,0,h),CARBON,body,.001)
                    if axis:
                        core.location = (0,s*.181,h)
                        core.rotation_euler.z = math.pi/2
            for t in (-1,1):
                bar('LowerRing',(.033,s*.170,.088),(t*.174,s*.069,.088),.013,.014,ALLOY,body)
                bar('CornerTie',(t*.061,s*.172,.089),(t*.170,s*.066,.089),.021,.008,CARBON,body)
                for x,y in [(s*.162,t*.064),(s*.056,t*.174)]:
                    s27_cyl('CellPost',.006,deck-.096,(x,y,(deck+.086)/2),ALLOY,body)
            box('CellShell',(.035,.115,.037),(s*.179,0,.117),ROBOT_MATTE,body,.004)
            for j in range(5):
                box('CellCrimp',(.027,.002,.032),(s*.185,(j-2)*.021,.117),ROBOT_ALUMINUM,body,.0006)
            box('SideCellShell',(.103,.033,.037),(0,s*.178,.117),NYLON,body,.004)
            bar('FootBrace',(.045,s*.123,.063),(.05,s*.165,.088),.013,.009,ROBOT_ALUMINUM,body,.001)
            fasteners('SillBolt',[(s*.163,t*.066,deck-.0035) for t in (-1,1)], (0,0,1),body)
        chassis_modules(d,body,deck,well=True)
    else:
        pts=[(hl-.03,-iy),(hl-.03,iy),(ix,iy),(ix,hw-.02),(-ix,hw-.02),(-ix,iy),
             (-hl+.03,iy),(-hl+.03,-iy),(-ix,-iy),(-ix,-hw+.02),(ix,-hw+.02),(ix,-iy)]
        c4_local_prism('ChassisBasePlate',pts,.006,CARBON,body,'z',bottom,.002)
        for y in (-iy+.016,iy-.016):
            box('ChassisRail',((hl-.038)*2,.014,.015),(0,y,bottom+.014),ROBOT_ALUMINUM,body,.002)
        for x in (-(hl-.047),hl-.047,0):
            box('ChassisCrossmember',(.014,2*iy-.042,.016),(x,0,bottom+.014),ROBOT_ALUMINUM,body,.002)
        top=deck-.005
        c4_local_prism('ChassisTopDeck',pts,.005,CARBON,body,'z',top,.002)
        for x in (-(hl-.061),hl-.061):
            for y in (-iy+.03,iy-.03):
                box('DeckStandoff',(.011,.011,top-bottom-.012),(x,y,(top+bottom+.012)/2),ROBOT_ALUMINUM,body,.001)
        chassis_modules(d,body,deck)
    if well:well_panels(body,deck)
    else:wheel_deck_panels(d,body,deck,bottom,ix,iy)


def mecanum_chassis(slot,d,body,well=False):
    length,width,height=d['chassis_size_m']
    deck=d.get('ground_clearance_m',.035)+d['suspension_static_compression_m']+.012+height
    chassis_spine(d,body,deck,well)
    for i,(sx,sy) in enumerate([(-1,-1),(-1,1),(1,-1),(1,1)]):
        wheel_pack(d,body,i,sx,sy,sx*d['wheelbase_m']/2,sy*d['track_m']/2,deck)
    equip_armor(d,body,deck)
    return deck


def lowers_muzzle(d):
    """The turret sinks into the chassis well, by folding or by crouching."""
    return bool(d.get('transform_allowed')) or 'crouched_muzzle_z_m' in d


def gimbal(slot,d,carrier,deck):
    """Low profile trunnions with a clear swept volume between the cheeks.
    The yaw bearing stays below the lowest corner of the pitching cassette."""
    z=d['muzzle_z_m']; reach=d['muzzle_reach_m']; hero=d['role']=='hero'
    nested=lowers_muzzle(d)
    base=z-(.106 if hero else .074)
    if not nested and deck<base:
        cyl('GimbalColumn',.034,base-deck,(0,0,(base+deck)/2),ROBOT_ALUMINUM,carrier,vertices=20)
        gimbal_truss(carrier,deck,base)
        cyl('ColumnFlange',.045,.005,(0,0,deck+.0025),CARBON,carrier,vertices=24)
    # Low axial motor with a flush thrust bearing.
    cyl('YawMotor',.035,.014,(0,0,base+.007),MOTOR,carrier,vertices=32)
    cyl('BearingRace',.042,.004,(0,0,base+.016),ALLOY,carrier,vertices=32)
    turret=empty('Turret',carrier)
    pitch=empty('GunPitch',turret);pitch.location=(0,0,z)
    plate=base+.019
    cheek=.117 if hero else .070
    width=.109 if hero else .065
    box('YawBridge',(.068,2*cheek+.008,.006),(0,0,plate+.003),CARBON,turret,.002)
    for side in (-1,1):
        h=z-plate-.006
        c4_local_prism('GimbalCheek',[(-.031,0),(.031,0),(.021,h+.010),(.012,h+.020),
            (-.012,h+.020),(-.021,h+.010)],.006,CARBON,turret,'y',side*cheek-.003).location=(0,0,plate+.006)
        rod('BearingCap',(0,side*(cheek+.003),z),(0,side*(cheek+.009),z),.016,ALLOY,turret,20)
        rod('Trunnion',(0,side*(width+.0003),z),(0,side*(cheek-.003),z),.009,MOTOR_CAP,turret,16)
        box('CheekMarker',(.028,.002,.004),(0,side*(cheek+.003),z-.026),ORANGE,turret,.0005)
        for x in (-.012,.012):
            rod('PivotBolt',(x,side*(cheek+.009),z),(x,side*(cheek+.011),z),.002,ROBOT_ALUMINUM,turret,6)
    rod('PitchDrive',(0,-(cheek+.010),z),(0,-(cheek+.024),z),.022,MOTOR,turret,20)
    rod('PitchDriveCap',(0,-(cheek+.024),z),(0,-(cheek+.026),z),.015,MOTOR_CAP,turret,16)
    # The friction motors are in the roller hubs. The rear of this cassette
    # has to clear both the magazine and the bearing bridge at full elevation.
    wheel=.040 if hero else .021 if nested else .025
    bore=.0225 if hero else .009
    x=.031 if hero else .002 if nested else .016
    half=.016 if hero else .012
    length=.089 if hero else .055 if nested else .059
    for side in (-1,1):
        y=side*(bore+wheel+.001)
        cyl('FrictionWheel',wheel,half*2,(x,y,0),TYRE,pitch,vertices=24)
        cyl('FrictionHub',wheel*.66,half*2+.003,(x,y,0),ALLOY,pitch,vertices=18)
        for i in range(4):
            a=i*math.pi/2
            cyl('FrictionMotorBolt',.002,.002,(x+wheel*.42*math.cos(a),y+wheel*.42*math.sin(a),half+.002),MOTOR,pitch,vertices=8)
    for side in (-1,1):
        box('LauncherFrame',(length,2*width,.005),(x,0,side*(half+.005)),ROBOT_ALUMINUM,pitch,.0015)
        box('CassetteEar',(.025,.004,.042),(0,side*(width-.002),0),CARBON,pitch,.001)
    rigid_launcher(pitch, reach, 42 if hero else 17, nested)
    cyl('FeederDial',.013,.006,(-.012,0,.024),ROBOT_MATTE,pitch,vertices=16)
    cam_z = .031 if nested else .041
    cam_x = .006 if nested else .027
    box('VisionCamera',(.029,.034,.022),(cam_x,0,cam_z),ROBOT_MATTE,pitch,.003)
    s27_cyl('VisionLens',.0095,.013,(cam_x+.021,0,cam_z),ROBOT_MATTE,pitch,(0,math.pi/2,0),20)
    s27_cyl('VisionBarrel',.010,.003,(cam_x+.025,0,cam_z),ALLOY,pitch,(0,math.pi/2,0),20)
    s27_cyl('VisionGlass',.0075,.0015,(cam_x+.028,0,cam_z),LENS,pitch,(0,math.pi/2,0),20)
    head_hardware(d,turret,pitch,z,cheek,half,x,width)
    # Rear ammunition magazine, bounded inside the yaw sweep. The sensor
    # and feed mounts stay behind the moving head, even at +45 degrees.
    chamber=.18 if hero else .076 if nested else .12
    mx=-.150 if hero else -.081 if nested else -.096
    ml=.14 if hero else .035 if nested else .078
    mag=empty('Magazine',turret);mag.location=(mx,0,z+.01)
    mag['depth_m']=ml;mag['width_m']=chamber
    hopper(mag,(0,0,-chamber*.30),ml,chamber,chamber*.6)
    for side in (-1,1):
        y=side*(.026 if nested else .052)
        bar('MagazineStay',(-.026,y,plate+.003),(mx,y,z-.01),.006,.007,ROBOT_ALUMINUM,turret,.001)
    if nested:
        box('MagazineLatch',(.003,.034,.007),(mx-ml/2-.002,0,z+.012),ALLOY,turret,0)
    else:
        turret_instruments(d,turret,mx,ml,z,chamber)
    return turret,pitch


def spec_ground_robot(slot,d):
    reset();root=empty('Robot');body=empty('Chassis',root)
    nested=lowers_muzzle(d)
    deck=mecanum_chassis(d.get('base_model',slot),d,body,well=nested)
    if nested:
        # Two rail packs and a screw terminate immediately below the bearing.
        # All three are based in the fixed seat, not in the travelling cassette.
        raised=d['muzzle_z_m']-.074; lowered=d.get('folded_muzzle_z_m',d.get('crouched_muzzle_z_m'))-.074
        foot=.050
        for k,(x,y) in enumerate(((0,-.021),(0,.021),(-.020,0))):
            h=raised-foot
            mast=empty('FoldMast_'+('Screw' if k==2 else str(k)),body);mast.location=(x,y,foot+h/2)
            box('TelescopingRail',(.012,.012,h),(0,0,0),MOTOR_CAP if k==2 else ALLOY,mast,.001)
            mast['rest_height_m']=h;mast['base_z_m']=foot;mast['folded_height_m']=lowered-foot
        box('LiftFoot',(.099,.098,.009),(0,0,foot-.0045),ROBOT_ALUMINUM,body,.002)
        for side in (-1,1):
            bar('MastTie',(.022,side*.034,foot-.004),(.045,side*.123,foot+.010),.008,.006,CARBON,body,.001)

    lift=empty('GunElevator',body)
    gimbal(d.get("base_model",slot),d,lift,deck)
    verify_robot_envelope(slot,d)
    flatten_static(body)
    export(Path(d['asset']).stem)


def pose_transform(d,progress):
    bpy.data.objects['GunElevator'].location[2]=-(d['muzzle_z_m']-d['folded_muzzle_z_m'])*progress
    locator=bpy.data.objects.get('PositioningModule')
    if locator and 'folded_top_m' in locator:
        locator.location.z=locator['rest_top_m']+(locator['folded_top_m']-locator['rest_top_m'])*progress
    for obj in bpy.context.scene.objects:
        if obj.name.startswith('FoldMast_') or obj.name=='LocatorMast':
            height=obj['rest_height_m']+(obj['folded_height_m']-obj['rest_height_m'])*progress
            obj.scale[2]=height/obj['rest_height_m'];obj.location[2]=obj['base_z_m']+height/2


def flatten_static(body):
    """Rigid sub-assemblies (armor, modules) join the chassis so the GLB batches them."""
    bpy.context.view_layer.update()
    keep=HARDWARE_NODES+('Suspension_','Kingpin_','InspectionRail_','Wheel_','SteerModule_','FoldMast_','ArmorNumber','Aux_','Turret','GunPitch','GunElevator','Arm','Gripper','CarriedUnit','Leg','Rotor_','Magazine')
    for obj in list(bpy.context.scene.objects):
        if obj.type!='MESH':continue
        parent=obj.parent
        if parent and parent!=body and not parent.name.startswith(keep) and parent.name not in ('Robot','Chassis'):
            # Re-parent to the closest animated ancestor (or the chassis).
            target=parent
            while target and target!=body and not target.name.startswith(keep):target=target.parent
            matrix=obj.matrix_world.copy();obj.parent=target or body;obj.matrix_world=matrix


def bounded_arm_pose(arm,q):
    q=list(q)
    if 'workspace_half_m' in arm:
        half=arm['workspace_half_m'];yaw=q[0]+q[3];tool=arm['tool_length_m'];maximum=arm['limits'][2][1]
        for k,c in enumerate((math.cos(q[0]),math.sin(q[0]))):
            offset=(math.cos(yaw) if k==0 else math.sin(yaw))*math.cos(q[4])*tool
            if abs(c)>1e-8:maximum=min(maximum,((half if c>0 else -half)-arm['base_m'][k]-offset)/c)
        q[2]=min(q[2],max(maximum,arm['limits'][2][0]))
    return q


def arm_mount(arm):
    # GLB export maps Blender +Y to Three -Z. The simulator instead maps
    # its lateral coordinate to +Z. Mirror the mount *and* both swivel axes.
    x, y, z = arm['base_m']
    return x, -y, z


def pose_arm(arm,q,prefix=""):
    q=bounded_arm_pose(arm,q)
    get=lambda name:bpy.data.objects[prefix+name]
    rest=arm['shoulder_rest_z_m']-arm['base_m'][2]
    get('ArmSlew').rotation_euler[2]=-q[0]
    get('ArmLift').location.z=rest+q[1]
    get('ArmReach').location.x=q[2]
    for i in range(1,5):
        slide=get('ArmSlide_'+str(i))
        slide.location.x=.122+(q[2]-.032-.122)*i/4
    for i in range(3):
        stage=get('ArmMastStage'+(str(i+1) if i else ''))
        height=max(.024,rest+q[1]-.185)/3
        stage.location.z=.185+i*height
        stage.scale.z=height/.17
    get('ArmWristYaw').rotation_euler[2]=-q[3]
    get('ArmWristPitch').rotation_euler[1]=q[4]
    get('ArmWristRoll').rotation_euler[0]=-q[5]
    for k,side in enumerate((-1,1)):
        get('GripperJaw_'+str(k)).location.y=side*(.028+q[6]*arm['jaw_travel_m'])


def sleeve(parent,name,start,end,half,material):
    """Hollow telescopic extrusion. The upper and lower skins meet the webs
    at their edges, leaving a bore for every narrower stage."""
    length=end-start; x=(start+end)*.5; wall=.0018
    for side in (-1,1):
        y=side*(half-wall/2)
        box(name+'Web',(length,wall,half*2-wall*2),(x,y,0),material,parent,.00035)
        box(name+'Skin',(length,half*2,wall),(x,0,y),material,parent,.00035)


def engineer_arm(d,body,prefix="",key="arm"):
    """Z carriage on two outboard telescoping guides, four nested boom
    sleeves, spherical wrist and fingers. Centres follow physics::arm_points."""
    arm=d[key];x,y,z=arm_mount(arm)
    tail=arm['boom_tail_m']
    def node(name,parent):return empty(prefix+name,parent)
    slew=node('ArmSlew',body);slew.location=(x,y,z)
    cyl('SlewBearing',.072,.005,(x,y,z-.0025),ALLOY,body,vertices=32)
    cyl('SlewDrive',.062,.016,(0,0,.009),MOTOR,slew,vertices=32)
    for i in range(6):
        a=i*math.pi/3
        cyl('SlewBolt',.004,.004,(.052*math.cos(a),.052*math.sin(a),.018),ALLOY,slew,vertices=8)
    # The rails flank the moving beam. There is no crosspiece for the carriage
    # to go through, or a long shoe extending below the deck when folded.
    for side in (-1,1):
        yy=side*.045
        box('MastOuterRail',(.030,.019,.168),(0,yy,.101),ROBOT_ALUMINUM,slew,.002)
        box('MastBelt',(.004,.008,.156),(-.016,yy,.102),ROBOT_MATTE,slew,.0005)
        box('GuideCollar',(.032,.022,.010),(0,yy,.18),MOTOR_CAP,slew,.001)
        box('GuideIndex',(.002,.010,.018),(.0154,yy,.144),ORANGE,slew,.0005)
        screw_strip('MastFix',slew,(-.008,yy+side*.0095,.031),(-.008,yy+side*.0095,.165),5,(0,side,0))
        s27_cyl('CableSheave',.010,.002,(-.004,yy+side*.0102,.047),ALLOY,slew,(math.pi/2,0,0),16)
        for h in (.061,.115,.162):
            box('BeltKeeper',(.004,.017,.004),(-.018,yy,h),NYLON,slew,.0005)
        loom('BootedCAN',[(-.036,side*.024,.015),(-.030,side*.036,.026),
             (-.024,yy,.039),(-.020,yy,.066),(-.019,yy,.105)],.0024,slew)
    s27_ring_z('SlewFlange',.046,.061,.003,.016,ALLOY,slew,segments=32)
    fasteners('TurntableFix',[(.054*math.cos(t),.054*math.sin(t),.019) for t in (math.tau*(k+.5)/12 for k in range(12))],
              (0,0,1),slew,.003,.0017)
    for i in range(3):
        stage=node('ArmMastStage'+(str(i+1) if i else ''),slew)
        stage['guide_height_m']=.17
        for side in (-1,1):
            box('MastInnerRail',(.024-.005*i,.015-.003*i,.1689),(0,side*.045,.085),
                ALLOY if i%2==0 else ROBOT_ALUMINUM,stage,.001)
    lift=node('ArmLift',slew)
    for side in (-1,1):
        box('LiftShoe',(.012,.025,.042),(.023,side*.045,0),MOTOR,lift,.002)
        box('ShoeLink',(.012,.010,.028),(.023,side*.029,0),ALLOY,lift,.001)
        rod('LiftScrew',(.028,side*.045,-.008),(.031,side*.045,-.008),.004,ALLOY,lift,10)
    sleeve(lift,'BoomOuter',-tail,.122,.025,ROBOT_PANEL)
    box('BoomTail',(.003,.051,.051),(-tail-.0015,0,0),MOTOR,lift,.001)
    # A reinforced service cover and timing-belt access on the outer boom.
    recessed_cover('BoomCover',lift,.046,0,.025,.135,.039,True,NYLON)
    for side in (-1,1):
        screw_strip('RetainerFix',lift,(-.043,side*.025,.016),(.111,side*.025,.016),5,(0,side,0),.0022)
        box('BoomWearStrip',(.135,.0015,.005),(.043,side*.0255,-.011),ALLOY,lift,.0004)
        box('BoomClip',(.014,.002,.009),(.106,side*.026,-.009),ORANGE,lift,.001)
        box('SlideEndStop',(.006,.052,.003),(.119,0,side*.026),ROBOT_ALUMINUM,lift,.0004)
    rod('BoomRail',(-tail+.005,0,-.029),(.118,0,-.029),.003,ALLOY,lift,8)
    # Each rigid section translates by a fraction of the commanded extension.
    # Even at 700 mm reach the overlap is >30 mm at each telescopic joint.
    for i in range(1,5):
        slide=node('ArmSlide_'+str(i),lift)
        half=.025-i*.0028
        if i<4:sleeve(slide,'BoomSlide',-.17,0,half,ALLOY if i%2 else ROBOT_ALUMINUM)
        else:box('BoomInner',(.17,half*2,half*2),(-.085,0,0),CARBON,slide,.001)
    reach=node('ArmReach',lift)
    # The yaw fork surrounds the pitch pin, and the rolling shaft clears
    # both cheeks when it passes vertical. Its centre stays at the IK wrist.
    c4_ring('WristBlock',.003,.015,.008,NYLON,reach,-.0318,20)
    c4_ring('WristSeal',.004,.012,.002,ALLOY,reach,-.0238,20)
    wyaw=node('ArmWristYaw',reach)
    for side in (-1,1):
        box('WristYoke',(.017,.0025,.016),(-.003,side*.013,0),ALLOY,wyaw,.001)
        s27_cyl('WristServo',.007,.004,(0,side*.0163,0),NYLON,wyaw,(math.pi/2,0,0),16)
        s27_cyl('WristServoCap',.0045,.001,(0,side*.0185,0),MOTOR_CAP,wyaw,(math.pi/2,0,0),14)
    box('YokeWeb',(.004,.028,.010),(-.013,0,0),ROBOT_ALUMINUM,wyaw,.001)
    wpitch=node('ArmWristPitch',wyaw)
    s27_cyl('PitchCollar',.009,.023,(0,0,0),MOTOR_CAP,wpitch,(math.pi/2,0,0),20)
    c4_ring('RollRace',.0035,.010,.004,ALLOY,wpitch,.007,20)
    roll=node('ArmWristRoll',wpitch)
    s27_cyl('WristRollDrive',.0108,.0366,(.0295,0,0),MOTOR,roll,(0,math.pi/2,0),24)
    for u in (.017,.035,.043):
        c4_ring('RollBearing',.0108,.0113,.002,ALLOY,roll,u,20)
    box('GripperPalm',(.024,.079,.036),(.060,0,0),ROBOT_MATTE,roll,.004)
    fasteners('PalmCap',[(.060,s*.030,.018) for s in (-1,1)],(0,0,1),roll,.0027,.0014)
    s27_cyl('SuctionCup',.012,.071,(.1075,0,0),NYLON,roll,(0,math.pi/2,0),16)
    for i in range(5):
        u=.095+.009*i
        c4_ring('Bellows',.012,.015,.004,LOOM,roll,u,16)
    c4_ring('SuctionLip',.007,.018,.007,TYRE,roll,.143,20)
    tip=node('GraspDatum',roll)
    tip.location.x=arm['tool_length_m']
    for k,side in enumerate((-1,1)):
        jaw=node('GripperJaw_'+str(k),roll)
        # Twin runners straddle the suction tube. Even closed, both leave
        # an unobstructed 28 mm channel and a gap to the opposing jaw.
        for vertical in (-1,1):
            box('JawSlide',(.008,.036,.003),(.0766,-side*.009,vertical*.016),ALLOY,jaw,.0006)
        c4_local_prism('JawFinger',[(.079,-.017),(.15,-.011),(.15,.011),(.079,.017)],.007,ROBOT_ALUMINUM,jaw,'y',-.0035)
        box('JawPad',(.041,.003,.020),(.129,-side*.005,0),TYRE,jaw,.001)
        fasteners('JawFixings',[(u,side*.0035,.001) for u in (.091,.135)],(0,side,0),jaw,.0025,.0014)
        for x in (.113,.122,.131,.140):
            box('PadRib',(.002,.001,.014),(x,-side*.0067,0),LOOM,jaw,0)
    # A small flush camera clears the magazine, the opposite boom and the
    # slewing edge of the launcher. It rides on the stationary outer guide.
    side=math.copysign(1,y) if y else 1
    box('WristCamera',(.026,.016,.021),(-.009,side*.063,.127),ROBOT_MATTE,slew,.002)
    cyl('ArmLens',.006,.005,(.006,side*.063,.127),LENS,slew,(0,math.pi/2,0),14)
    pose_arm(arm,arm['stowed'],prefix)
    return slew


def spec_engineer(d):
    reset();root=empty('Robot');body=empty('Chassis',root)
    deck=mecanum_chassis(2,d,body)
    engineer_arm(d,body)
    if d.get("arm_count")==2:engineer_arm(d,body,"Aux_","arm2")
    # Two energy-unit cradles aft of the mast.
    for i,y in enumerate((-.095,.095)):
        box('UnitCradle',(.10,.10,.012),(-.143,y,deck+.006),ROBOT_ALUMINUM,body,.003)
        for k in range(3):
            a=k*math.tau/3;rod('UnitCradlePost',(-.143+.05*math.cos(a),y+.05*math.sin(a),deck),(-.143+.05*math.cos(a),y+.05*math.sin(a),deck+.06),.004,ROBOT_ALUMINUM,body,6)
        unit=empty('CarriedUnit_'+str(i),body);unit.location=(-.143,y,deck+.012)
        energy_unit('CarriedEnergyUnit',unit)
    light_bar('LightBar',(.112,0,deck),0,body,.019)
    verify_robot_envelope(d['slot'],d)
    flatten_static(body)
    export(Path(d['asset']).stem)


def leg_points(d,length):
    """Five-bar leg geometry (side view, robot X/Z): two hip motors and the axle."""
    hip=d['hip_height_m']
    return (.108,hip+.04),(-.108,hip+.04),(0,hip-length)


def leg_ik(pivot,target,a,b,outward):
    dx,dz=target[0]-pivot[0],target[1]-pivot[1];dist=max(1e-6,math.hypot(dx,dz))
    cos_a=max(-1,min(1,(a*a+dist*dist-b*b)/(2*a*dist)));base=math.atan2(dz,dx)
    knee_angle=base+outward*math.acos(cos_a)
    return (pivot[0]+a*math.cos(knee_angle),pivot[1]+a*math.sin(knee_angle))


def link_angle(p,q):
    """Rotation about +Y that turns a link built along -Z to point from p to q."""
    return math.atan2(-(q[0]-p[0]),-(q[1]-p[1]))


def serial_leg_points(d,length,swing=0.0):
    """Serial leg (side view, robot X/Z): hip joint, knee and wheel axle. The knee trails
    the hip-axle line; `swing` turns the whole leg about the hip (the engine's hip angle)."""
    hip=d['hip_height_m'];a,b=d['leg_upper_m'],d['leg_lower_m']
    length=max(abs(a-b)+.002,min(a+b-.002,length))
    bend=math.acos(max(-1,min(1,(a*a+length*length-b*b)/(2*a*length))))
    knee=(-a*math.sin(swing+bend),hip-a*math.cos(swing+bend))
    return (0,hip),knee,(-length*math.sin(swing),hip-length*math.cos(swing))


def pose_legs(d,length,swing=0.0):
    pose_reader(d,length,swing)
    if d.get('leg_type')=='serial':
        hip,knee,axle=serial_leg_points(d,length,swing)
        for side,suffix in ((0,'R'),(1,'L')):
            thigh=bpy.data.objects[f'Leg{suffix}_Thigh'];shank=bpy.data.objects[f'Leg{suffix}_Shank']
            au=link_angle(hip,knee);al=link_angle(knee,axle)
            thigh.rotation_euler[1]=au;shank.rotation_euler[1]=al-au
            wheel=bpy.data.objects[f'Wheel_{side}'];wheel.location[0]=axle[0];wheel.location[2]=axle[1]
        return
    front,rear,axle=leg_points(d,length)
    for side,suffix in ((0,'R'),(1,'L')):
        for pivot,label,out in ((front,'F',1),(rear,'B',-1)):
            knee=leg_ik(pivot,axle,LEG_UPPER,LEG_LOWER,out if label=='F' else -1)
            upper=bpy.data.objects[f'Leg{suffix}{label}_Upper'];lower=bpy.data.objects[f'Leg{suffix}{label}_Lower']
            au=link_angle(pivot,knee);al=link_angle(knee,axle)
            upper.rotation_euler[1]=au;lower.rotation_euler[1]=al-au
        bpy.data.objects[f'Wheel_{side}'].location[2]=axle[1]


LEG_UPPER=.15
LEG_LOWER=.29


def hub_wheel(d,parent,name,location,offset=0):
    """The load ray is at the specified track. On a dished wheel the rubber
    extends farther outboard than inboard so the rim clears the side armour."""
    r, w = d['wheel_radius_m'], d['wheel_width_m']
    wheel = empty(name, parent); wheel.location = location
    drive_tyre(wheel,r,w,offset)
    return wheel


def serial_legs(d,body,hw,track):
    """A cantilevered hub separates the tyre, crank and shank along the axle.
    The thin drive shaft, not the motor body, crosses the tucked tyre's plane."""
    hip=d['hip_height_m'];a,b=LEG_UPPER,LEG_LOWER
    outer=track+d['wheel_width_m']*.56
    for side,suffix,wheel_index in ((-1,'R',0),(1,'L',1)):
        inner=hw+.006
        box('HipMountPlate',(.15,.008,.092),(0,side*(hw+.002),hip),ROBOT_ALUMINUM,body,.003)
        for x in (-.06,.06):box('HipMountRib',(.012,.012,.086),(x,side*(hw-.006),hip),ROBOT_ALUMINUM,body,.002)
        for name,r1,r2,start,end,material in [
                ('HipJointStator',.008,.039,inner,inner+.015,MOTOR),
                ('HipJointRing',.008,.036,inner+.015,inner+.019,MOTOR_CAP),
                ('HollowDriveShaft',.0052,.007,inner+.019,outer+.0016,ALLOY)]:
            tube=c4_ring(name,r1,r2,end-start,material,body,start,24)
            tube.rotation_euler.z=side*math.pi/2
            tube.location.z=hip
        for k in range(8):
            t=k*math.tau/8
            rod('HipJointBolt',(.030*math.cos(t),side*(inner+.019),hip+.030*math.sin(t)),(.030*math.cos(t),side*(inner+.021),hip+.030*math.sin(t)),.003,ALLOY,body,6)
        rod('KneeDriveMotor',(0,side*(hw-.05),hip),(0,side*(hw-.004),hip),.032,MOTOR,body,24)
        thigh=empty(f'Leg{suffix}_Thigh',body);thigh.location=(0,side*(outer+.006),hip)
        bar('ThighPlate',(0,0,-.016),(0,0,-a-.01),.037,.006,ROBOT_ALUMINUM,thigh)
        bar('KneeBeltCover',(0,side*.0035,-.022),(0,side*.0035,-a+.022),.023,.002,CARBON,thigh,.0008)
        c4_ring('HipPulley',.007,.024,.008,ALLOY,thigh,-.004,28).rotation_euler.z=math.pi/2
        rod('KneePulley',(0,-.004,-a),(0,.004,-a),.019,ALLOY,thigh,20)
        shank=empty(f'Leg{suffix}_Shank',thigh);shank.location=(0,side*.010,-a)
        rod('KneeJointCap',(0,-side*.0055,0),(0,side*.005,0),.016,MOTOR_CAP,shank,20)
        bar('ShankTube',(0,0,.01),(0,0,-b+.035),.026,.007,CARBON,shank)
        bar('ShankFork',(0,0,-b+.04),(0,0,-b),.034,.008,ROBOT_ALUMINUM,shank)
        rod('AxleBoss',(0,-side*.0158,-b),(0,side*.005,-b),.017,ALLOY,shank,18)
        hub_wheel(d,body,f'Wheel_{wheel_index}',(0,side*track,hip-d['leg_nominal_m']))


def five_bar_legs(d,body,hw,track):
    """Separate link planes on the wheel's outside. The two lower rods
    terminate on different shoulders of a common axle, never inside the rim."""
    hip=d['hip_height_m']
    dish=.016 if hw<=.19 else .009
    outer=track+dish+d['wheel_width_m']*.56
    front,rear,axle=leg_points(d,d['leg_nominal_m'])
    for side,suffix,wheel_index in ((-1,'R',0),(1,'L',1)):
        for pivot,label,step in ((front,'F',.017),(rear,'B',.028)):
            # Motor outside the edge of the gun sweep. A narrow output shaft
            # connects the trunnion on the trunk to the outboard linkage.
            stem=outer-.016
            gm6020('HipMotor',(pivot[0],side*stem,pivot[1]),(0,side,0),body)
            rod('HipShaft',(pivot[0],side*(hw-.009),pivot[1]),(pivot[0],side*(stem-.015),pivot[1]),.009,ALLOY,body,16)
            box('HipBlock',(.036,.015,.041),(pivot[0],side*(hw-.003),pivot[1]-.013),ROBOT_ALUMINUM,body,.002)
            upper=empty(f'Leg{suffix}{label}_Upper',body)
            upper.location=(pivot[0],side*(outer+.010),pivot[1])
            bar('ThighLink',(0,0,.008),(0,0,-LEG_UPPER-.008),.022,.008,ROBOT_ALUMINUM,upper)
            rod('HipBoss',(0,-side*.0045,0),(0,side*.0045,0),.016,ALLOY,upper,16)
            lower=empty(f'Leg{suffix}{label}_Lower',upper)
            lower.location=(0,side*(step-.010),-LEG_UPPER)
            rod('KneePin',(0,-side*(step-.0145),0),(0,side*.004,0),.011,ALLOY,lower,14)
            bar('ShinLink',(0,0,0),(0,0,-LEG_LOWER),.018,.005,CARBON if label=='F' else ROBOT_ALUMINUM,lower,.001)
            low=.00025 if label=='F' else .022
            rod('AxleBoss',(0,-side*(step-low),-LEG_LOWER),(0,side*.004,-LEG_LOWER),.013,ALLOY,lower,16)
        hub_wheel(d,body,f'Wheel_{wheel_index}',(0,side*track,axle[1]),side*dish)


def spec_wheel_legged(d):
    """W3: balancing two-wheel-legged infantry. Body at the hip axle, five-bar
    legs per side (Leg{R,L}{F,B}_Upper/_Lower), hub-motor wheels Wheel_0 (right)
    and Wheel_1 (left) whose height follows the leg length."""
    global LEG_UPPER,LEG_LOWER
    LEG_UPPER=d.get('leg_upper_m',.15);LEG_LOWER=d.get('leg_lower_m',.29)
    reset();root=empty('Robot');body=empty('Chassis',root);serial=d.get('leg_type')=='serial'
    # Leg geometry travels in glTF extras so the viewer solves the same linkage.
    root['leg_geometry']=json.dumps({'type':'serial','hip_height_m':d['hip_height_m'],'upper_m':LEG_UPPER,'lower_m':LEG_LOWER} if serial else
        {'hip_height_m':d['hip_height_m'],'upper_m':LEG_UPPER,'lower_m':LEG_LOWER,'pivot_x_m':.108,'pivot_above_hip_m':.04})
    length,width,height=d['chassis_size_m'];hip=d['hip_height_m'];r=d['wheel_radius_m'];hl,hw=length/2,width/2
    # The 435 mm low-axis design needs an 8 mm rebate under the muzzle sweep.
    top=min(hip+height/2,d['muzzle_z_m']-.083)
    span=min(hl,.174 if d['role']!='hero' else .194)
    c4_local_prism('BodyBottomPlate',clipped(span*2,2*hw,.027),.006,CARBON,body,'z',hip-height/2,.0015)
    c4_local_prism('BodyTopPlate',clipped(span*2,2*hw-.028,.019),.005,CARBON,body,'z',top-.005,.0015)
    trunk_panels(d,body,hw,top,hip-height/2)
    equip_armor(d,body,top)
    track=d['track_m']/2
    if serial:serial_legs(d,body,hw,track)
    else:five_bar_legs(d,body,hw,track)
    chassis_modules(d,body,top)
    lift=empty('GunElevator',body)
    gimbal(1 if d["role"]=="hero" else 3,d,lift,top)
    pose_legs(d,d['leg_nominal_m'])
    verify_robot_envelope(d['slot'],d)
    pose_legs(d,d['leg_nominal_m'])
    flatten_static(body)
    export(Path(d['asset']).stem)


def mesh_guard(name,x,y,z,radius,height,parent):
    # Both caps and the cylindrical wall are closed by a 25 mm mesh.
    vertices,faces=[],[]
    def wire(a,b,thickness=.0018):
        v=Vector(b)-Vector(a)
        axis=v.normalized();side=axis.cross(Vector((0,0,1)))
        if side.length<.01:side=Vector((1,0,0))
        side.normalize();up=axis.cross(side);i=len(vertices)
        for point in [Vector(a),Vector(b)]:
            for s,t in [(-1,-1),(1,-1),(1,1),(-1,1)]:vertices.append(tuple(point+(side*s+up*t)*thickness/2))
        faces.extend([tuple(i+j for j in f) for f in [(0,3,2,1),(4,5,6,7),(0,1,5,4),(1,2,6,5),(2,3,7,6),(3,0,4,7)]])
    for zz in [z-height/2,z+height/2]:
        for i in range(-math.floor(radius/.025),math.floor(radius/.025)+1):
            offset=i*.025;span=math.sqrt(radius*radius-offset*offset)
            wire((x-span,y+offset,zz),(x+span,y+offset,zz));wire((x+offset,y-span,zz),(x+offset,y+span,zz))
    count=math.ceil(math.tau*radius/.025)
    for i in range(count):
        a=i*math.tau/count
        wire((x+radius*math.cos(a),y+radius*math.sin(a),z-height/2),(x+radius*math.cos(a),y+radius*math.sin(a),z+height/2),.003)
    for j in range(8):
        zz=z-height/2+j*height/7
        for i in range(count):
            a=i*math.tau/count;b=(i+1)*math.tau/count
            wire((x+radius*math.cos(a),y+radius*math.sin(a),zz),(x+radius*math.cos(b),y+radius*math.sin(b),zz),.0025)
    c4_mesh(name,vertices,faces,ROBOT_MATTE,parent)


def spec_air_robot(d):
    # 2026 aircraft retain their fixed launcher and safety mast. Leave a
    # full cylindrical sweep below the batteries and between the skids.
    reset();root=empty('Robot');chassis=empty('Chassis',root)
    body=empty('Airframe',chassis)
    body.location.z=d['guard_center_z_m']-.30
    c4_local_prism('CentralAirframe',[(.19,-.10),(.19,.10),(.12,.15),(-.12,.15),(-.19,.10),(-.19,-.10),(-.12,-.15),(.12,-.15)],.012,CARBON,body,'z',.226,.002)
    c4_local_prism('UpperAirframe',[(.15,-.09),(.15,.09),(-.15,.09),(-.15,-.09)],.006,CARBON,body,'z',.306,.002)
    for x in (-.13,.13):
        for y in (-.075,.075):box('AirframeStandoff',(.012,.012,.068),(x,y,.272),ROBOT_ALUMINUM,body,.001)
    box('FlightController',(.06,.05,.018),(.013,.089,.247),ROBOT_PANEL,body,.004)
    box('MechanicalBatteryCradle',(.267,.184,.008),(0,0,.316),ROBOT_ALUMINUM,body,.003)
    for y in (-.050,.050):
        box('FlightBattery',(.244,.077,.048),(0,y,.345),NYLON,body,.006)
        for x in (-.073,.073):
            box('Strap',(.020,.083,.003),(x,y,.370),LOOM,body,.0006)
            box('Buckle',(.012,.018,.003),(x,y,.373),ALLOY,body,.0006)
        loom('DCLead',[(-.120,y,.336),(-.132,y,.328),(-.133,.8*y,.307),
             (-.131,.5*y,.291),(-.121,.3*y,.293)],.004,body)
    judge_controller(body,(.049,.049,.371))
    position_receiver(body,(-.090,.047,.388))
    power_controller(body,(.015,-.076,.240))
    box('VideoShelf',(.075,.065,.004),(.133,0,.242),CARBON,body,.001)
    vtm_camera('VideoTransmitter',(.139,0,.244),body)
    hopper(body,(-.058,0,.240),.112,.112,.050)

    centers=[(.46*math.cos(k*math.tau/6),.46*math.sin(k*math.tau/6)) for k in range(6)] if d.get('rotor_count',4)==6 else [(-.33,-.33),(-.33,.33),(.33,-.33),(.33,.33)]
    for i,(x,y) in enumerate(centers):
        rod('RotorArmTube',(x*.25,y*.25,.248),(x,y,.27),.016,CARBON,body,16)
        box('ArmClamp',(.05,.05,.03),(x*.28,y*.28,.249),ROBOT_ALUMINUM,body,.003)
        cyl('BrushlessMotor',.040,.045,(x,y,.282),MOTOR,body,vertices=24)
        cyl('MotorBell',.036,.007,(x,y,.308),MOTOR_CAP,body,vertices=24)
        s27_ring_z('MotorBead',.037,.041,.004,.292,ALLOY,body,(x,y),24)
        fasteners('MotorBolt',[(x+.029*math.cos(t),y+.029*math.sin(t),.3115) for t in (j*math.pi/3 for j in range(6))],(0,0,1),body,.0026,.001)
        box('MotorEsc',(.06,.03,.012),((x*.7),(y*.7),.24),ROBOT_MATTE,body,.002)
        rotor=empty('Rotor_'+str(i),body);rotor.location=(x,y,.32)
        rotor['spin_sign']=1 if i%2==0 else -1
        r=d['rotor_radius_m']
        for sign in (1,-1):
            foil=c4_local_prism('PropellerBlade',[(0,-.009),(.54*r,-.020),(.91*r,-.012),
                (r-.002,-.003),(.966*r,.009),(.66*r,.013),(.24*r,.008),(0,.008)],.003,CARBON,rotor,'z',-.0015)
            foil.rotation_euler=(.17*rotor['spin_sign'],0,0 if sign>0 else math.pi)
        cyl('PropHub',.016,.016,(0,0,0),ALLOY,rotor,vertices=12)
        mesh_guard('FullPropellerGuard',x,y,.30,d['guard_radius_m'],d['guard_height_m'],body)
        for k in range(4):
            a=k*math.pi/2+math.pi/4;rod('GuardStrut',(x+.05*math.cos(a),y+.05*math.sin(a),.24),(x+d['guard_radius_m']*math.cos(a),y+d['guard_radius_m']*math.sin(a),.30-d['guard_height_m']/2),.005,ROBOT_ALUMINUM,body,6)
        # Navigation strips follow the 2026 design and do not spin with the blades.
        box('TeamNavTop',(d['nav_light_length_m']/len(centers),.007,.005),(x,y,.30+d['guard_height_m']/2+.006),GLOW,body,.002)
    for sign in (-1,1):
        y=sign*d['landing_skid_half_track_m']
        loom('LandingSkid',[(-.188,y,.043),(-.167,y,.018),(.165,y,.018),(.193,y,.043)],
             .010,chassis,TYRE,12)
        for x in [-.116,.116]:
            rod('LandingStrut',(x,y,.018),(x,y,.337),.009,CARBON,chassis,12)
            rod('SkidBrace',(x,y,.337),(x*.92,y*.412,.365),.009,ALLOY,chassis,12)
            for level in (.029,.332):
                s27_cyl('SplitClamp',.013,.020,(x,y,level),NYLON,chassis,vertices=16)
    cyl('RigidSafetyMast',.012,.296,(0,0,.522),ROBOT_ALUMINUM,body,vertices=16)
    bpy.ops.mesh.primitive_torus_add(major_radius=.025,minor_radius=.003,location=(0,0,.67),
        rotation=(math.pi/2,0,0),major_segments=24,minor_segments=8)
    finish(bpy.context.object,'SafetyHookRing',ROBOT_ALUMINUM,body)
    loom('RigidSafetyMastLead',[(.047,0,.375),(.023,0,.388),(.014,0,.414),(.014,0,.663)],.0025,body)
    turret=empty('Turret',chassis)
    z=d['muzzle_z_m']
    gm6020('AirYawMotor',(0,0,.338),(0,0,-1),chassis)
    s27_cyl('AirGimbalSeat',.050,.008,(0,0,.311),CARBON,turret,vertices=24)
    s27_cyl('GimbalBearing',.040,.0017,(0,0,.31585),ALLOY,turret,vertices=24)
    box('AirBridge',(.051,.166,.008),(0,0,.303),ALLOY,turret,.001)
    for s in (-1,1):
        y=s*.078
        c4_local_prism('AirGimbalCheek',[(-.025,.302),(.025,.302),(.013,z-.016),(-.015,z-.016)],
                       .006,CARBON,turret,'y',y-.003,.001)
        s27_cyl('AirGimbalDrive',.019,.011,(0,s*.0865,z),MOTOR,turret,(math.pi/2,0,0),22)
        s27_cyl('Bearing',.009,.008,(0,s*.0705,z),ALLOY,turret,(math.pi/2,0,0),16)
        collar(turret,(0,s*.092,z),.016,(0,s,0))
        screw_strip('CarbonFix',turret,(0,s*.081,z+.03),(0,s*.081,.283),5,(0,s,0))
    pitch=empty('GunPitch',turret);pitch.location=(0,0,z)
    rigid_launcher(pitch,d['muzzle_reach_m'],17,air=True)
    for side in (-1,1):
        cyl('AirFrictionWheel',.025,.016,(.019,side*.037,0),TYRE,pitch,vertices=20)
        box('FeedFrame',(.071,.132,.005),(.014,0,side*.013),ALLOY,pitch,.0015)
    box('FPVCamera',(.040,.055,.025),(.025,0,-.028),ROBOT_MATTE,pitch,.004)
    s27_cyl('CameraLens',.009,.006,(.048,0,-.028),LENS,pitch,(0,math.pi/2,0),16)
    verify_robot_envelope(d['slot'],d)
    export(Path(d['asset']).stem)


def spec_robots():
    spec_materials()
    only=set(filter(None,os.environ.get('RMUC_ROBOTS','').split(',')))
    for slot,design in CONFIG['robot_designs'].items():
        if only and slot not in only:continue
        if design.get('season')=='2027':season2027_robot(design);continue  # season2027.py
        if design['role']=='aerial':spec_air_robot(design)
        elif design['role']=='engineer':spec_engineer(design)
        elif design.get('chassis_type')=='wheel_legged':spec_wheel_legged(design)
        else:spec_ground_robot(int(slot),design)
