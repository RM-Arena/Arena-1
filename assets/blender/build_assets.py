"""Run with Blender --background --python assets/blender/build_assets.py.

All models are authored here and exported to GLB; map collision geometry comes
from the same config embedded in Rust. Units are meters. Robot forward is +X.
"""
import bpy
import json
import math
from pathlib import Path
from mathutils import Vector

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "frontend/public/assets"
SOURCE = ROOT / "assets/blender"
OUT.mkdir(parents=True, exist_ok=True)
CONFIG = json.loads((ROOT / "config/rules.json").read_text())


def reset():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)


def mat(name, color, metal=0.0, rough=.5, emission=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*color, 1)
    bsdf.inputs["Metallic"].default_value = metal
    bsdf.inputs["Roughness"].default_value = rough
    if emission:
        bsdf.inputs["Emission Color"].default_value = (*color, 1)
        bsdf.inputs["Emission Strength"].default_value = emission
    return m


STEEL = mat("BrushedTitanium", (.38,.46,.51), .8, .32)
DARK = mat("GraphiteArmor", (.055,.075,.09), .55, .38)
RUBBER = mat("TireRubber", (.025,.03,.035), .0, .85)
PRIMARY = mat("TeamPrimary", (.45,.65,.8), .45, .32)
WHITE = mat("CeramicPanels", (.72,.78,.77), .3, .36)
AMBER = mat("WarningAmber", (.95,.52,.13), .4, .45)
GLOW = mat("TeamGlow", (.35,.7,.95), .2, .22, 2)
GLASS = mat("SensorGlass", (.12,.4,.5), .7, .15, .5)


def finish(obj, name, material, parent=None, bevel=0):
    obj.name = name
    obj.data.materials.append(material)
    if parent:
        obj.parent = parent
    if bevel:
        modifier = obj.modifiers.new("MachinedEdges", "BEVEL")
        modifier.width = bevel
        modifier.segments = 2
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.modifier_apply(modifier=modifier.name)
    for p in obj.data.polygons:
        p.use_smooth = len(p.vertices) <= 4 and name.startswith(("Wheel", "Barrel", "Hub", "Bolt"))
    return obj


def box(name, size, pos, material, parent=None, bevel=.025):
    if BUILDING_ROBOT:return component_geometry(name,size,pos,material,parent,bevel)
    bpy.ops.mesh.primitive_cube_add(size=1, location=pos)
    o = bpy.context.object
    o.dimensions = size
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    return finish(o,name,material,parent,bevel)


def cyl(name, radius, depth, pos, material, parent=None, rotation=(0,0,0), vertices=20):
    if BUILDING_ROBOT:return component_geometry(name,(radius,depth),pos,material,parent,.008,vertices,rotation)
    bpy.ops.mesh.primitive_cylinder_add(vertices=vertices, radius=radius, depth=depth, location=pos, rotation=rotation)
    return finish(bpy.context.object,name,material,parent,.008)


def empty(name, parent=None):
    o = bpy.data.objects.new(name,None)
    bpy.context.collection.objects.link(o)
    o.parent=parent
    return o


def beam(name,a,b,width,material,parent=None):
    direction=Vector(b)-Vector(a)
    o=box(name,(width,width,direction.length),tuple((Vector(a)+Vector(b))/2),material,parent,.01)
    o.rotation_euler=direction.to_track_quat('Z','Y').to_euler()
    return o


# Per-asset steps that need the joined meshes (e.g. the 2027 map's ambient-occlusion bake) and exporter options.
PRE_EXPORT={};EXPORT_OPTIONS={}
BUILDING_ROBOT=False


def export(name):
    # Merge static pieces per parent/material, preserving articulated nodes.
    groups={}
    for obj in list(bpy.context.scene.objects):
        if obj.type=='MESH' and len(obj.data.materials)==1:
            groups.setdefault((obj.parent,obj.data.materials[0].name),[]).append(obj)
    for (parent,material_name),objects in groups.items():
        if len(objects)<2:continue
        bpy.ops.object.select_all(action='DESELECT')
        for obj in objects:obj.select_set(True)
        bpy.context.view_layer.objects.active=objects[0]
        bpy.ops.object.join()
        bpy.context.object.name=(parent.name if parent else 'Asset')+'_'+material_name
    if name in PRE_EXPORT:PRE_EXPORT[name]()
    if BUILDING_ROBOT:bake_contact_shading(name)
    # Keep editable native sources as well as the runtime binary glTF assets.
    bpy.context.preferences.filepaths.save_version=0
    bpy.ops.wm.save_as_mainfile(filepath=str(SOURCE / (name+".blend")))
    bpy.ops.export_scene.gltf(filepath=str(OUT / (name+".glb")), export_format='GLB',
                              export_yup=True, export_apply=True, export_cameras=False,
                              export_lights=False, export_animations=False, export_extras=True, **EXPORT_OPTIONS.get(name,{}))
    print("EXPORTED",name,flush=True)


def robot(role):
    if role=='aerial':
        return drone()
    reset()
    root=empty("Robot");body=empty("Chassis",root)
    length=1.15 if role=='hero' else 1.08
    box("LowerFrame",(length,.78,.18),(0,0,.28),DARK,body)
    box("ArmorHull",(length*.93,.75,.22),(0,0,.43),PRIMARY,body,.055)
    box("TopPlate",(.76,.63,.05),(-.03,0,.565),WHITE,body)
    box("FrontBumper",(.09,.9,.13),(length/2,0,.22),STEEL,body)
    box("RearPowerPack",(.25,.62,.25),(-.39,0,.56),DARK,body)
    for y in [-.31,.31]:
        box("SideArmor",(.76,.06,.16),(0,y,.5),STEEL,body)
        box("TeamLight",(.48,.035,.035),(.05,y*1.16,.51),GLOW,body,.006)
    for x in [-.34,.34]:
        for y in [-.47,.47]:
            wheel=empty(f"Wheel_{x}_{y}",body)
            wheel.location=(x,y,.2)
            cyl("WheelTire",.195,.14,(0,0,0),RUBBER,wheel,(math.pi/2,0,0),24)
            cyl("Hub",.105,.16,(0,0,0),STEEL,wheel,(math.pi/2,0,0),16)
            cyl("HubCore",.052,.175,(0,0,0),PRIMARY,wheel,(math.pi/2,0,0),12)
    for x in [-.42,.42]:
        for y in [-.3,.3]:cyl("Bolt",.023,.02,(x,y,.57),STEEL,body,vertices=8)
    turret=empty("Turret",body)
    pitch=empty("GunPitch",turret)
    pitch.location=(0,0,.78)
    cyl("TurretBearing",.235,.07,(0,0,.61),STEEL,turret)
    box("TurretHousing",(.4,.4,.22),(-.08,0,.76),PRIMARY,turret,.035)
    box("SensorPanel",(.06,.28,.06),(.15,0,.86),GLASS,turret,.005)
    if role=='engineer':
        box("EngineeringDeck",(.42,.44,.14),(.2,0,.67),AMBER,turret)
        beam("LiftArm",(.15,0,.72),(.62,0,1.12),.07,STEEL,turret)
        beam("UpperArm",(.62,0,1.12),(.87,0,.82),.06,AMBER,turret)
        for y in [-.1,.1]:beam("Gripper",(.87,0,.82),(.93,y,.7),.03,STEEL,turret)
    else:
        ys=[-.105,.105] if role=='sentry' else [0]
        for y in ys:
            radius=.085 if role=='hero' else .045
            cyl("Barrel",radius,.6,(.42,y,0),STEEL,pitch,(0,math.pi/2,0))
            cyl("MuzzleBrake",radius*1.28,.085,(.72,y,0),DARK,pitch,(0,math.pi/2,0))
        box("AmmoContainer",(.22,.42,.2),(-.29,0,.79),DARK,turret)
    if role=='hero':
        box("HeavyPlate",(.7,.58,.075),(-.05,0,.92),WHITE,turret)
        for y in [-.3,.3]:box("ArmorSkirt",(.65,.07,.24),(-.14,y,.76),PRIMARY,turret)
    if role=='sentry':
        beam("Antenna",(-.35,.23,.6),(-.35,.23,1.28),.025,DARK,body)
        cyl("Radar",.18,.07,(-.35,.23,1.28),WHITE,body)
    if role=='scout':
        body.scale=(.85,.85,.8)
        box("ScoutNose",(.3,.55,.12),(.5,0,.46),WHITE,body)
        for y in [-.22,.22]:cyl("Thruster",.055,.18,(-.58,y,.38),GLOW,body,(0,math.pi/2,0))
    root.scale=(.68,.68,.68)
    export('robot-'+role)


def drone():
    reset();root=empty("Robot");body=empty("Chassis",root)
    box("FlightBody",(.38,.3,.17),(0,0,.2),PRIMARY,body,.03)
    box("Battery",(.28,.22,.08),(0,0,.33),DARK,body)
    for i,(x,y) in enumerate([(-.36,-.36),(-.36,.36),(.36,-.36),(.36,.36)]):
        beam("MotorArm",(0,0,.25),(x,y,.25),.045,STEEL,body)
        cyl("Motor",.07,.1,(x,y,.27),DARK,body)
        rotor=empty('Rotor_'+str(i),body);rotor.location=(x,y,.34)
        box("Propeller",(.39,.04,.013),(0,0,0),DARK,rotor,.006)
        box("Propeller",(.04,.39,.013),(0,0,0),DARK,rotor,.006)
        for side in [-1,1]:beam('RotorGuard',(x+side*.23,y-.23,.34),(x+side*.23,y+.23,.34),.01,STEEL,body)
    for y in [-.16,.16]:beam("LandingLeg",(-.12,y,0),(.12,y,0),.023,DARK,body)
    turret=empty('Turret',body);pitch=empty('GunPitch',turret);pitch.location=(0,0,.25)
    cyl('Barrel',.025,.4,(.24,0,0),STEEL,pitch,(0,math.pi/2,0))
    box('Camera',(.06,.06,.05),(.18,0,.17),GLASS,turret)
    export('robot-aerial')


exec((SOURCE/'chapter4.py').read_text(),globals())
exec((SOURCE/'robot_specs.py').read_text(),globals())
exec((SOURCE/'season2027.py').read_text(),globals())
exec((SOURCE/'gantry2027.py').read_text(),globals())
exec((SOURCE/'roadway2027.py').read_text(),globals())
exec((SOURCE/'referee_hardware.py').read_text(),globals())
exec((SOURCE/'running_gear.py').read_text(),globals())
exec((SOURCE/'robot_bodywork.py').read_text(),globals())
exec((SOURCE/'robot_surfaces.py').read_text(),globals())
# RMUC_ASSETS=roles,robots,structures,map limits a development rebuild; default builds all.
# RMUC_ASSETS=season2027 (or robots2027 / map2027) builds only the RMUC 2027 assets.
import os
PARTS=set(filter(None,os.environ.get('RMUC_ASSETS','roles,robots,structures,map').split(',')))
if PARTS & {'robots', 'robots2027', 'season2027'}:
    # The catalogue elides legacy-equivalent geometry for compact replays.
    # Use the compiler's explicit mount frames in a source build, if present.
    exec((SOURCE/'compiled_rig.py').read_text(), globals())
    apply_compiled_rigs(CONFIG['robot_designs'], ROOT/'build/robot-models')
chapter4_materials()
if PARTS & {'season2027', 'structures', 'base2027'}:
    exec((SOURCE/'base2027.py').read_text(), globals())
    chapter4_base_2027()
if PARTS & {'season2027', 'structures', 'mechanisms2027'}:
    # Reuse the small-part mesh builder without re-exporting the base.
    if '_BaseParts' not in globals():
        exec((SOURCE/'base2027.py').read_text(), globals())
    exec((SOURCE/'mechanisms2027.py').read_text(), globals())
    outpost_2027()
    rune_2027()
if PARTS&{'season2027','robots2027','map2027'}:season2027_assets()
if 'roles' in PARTS:
    for role in CONFIG['specs']:robot(role)
if 'robots' in PARTS:
    BUILDING_ROBOT=True
    spec_robots()
    BUILDING_ROBOT=False
if 'structures' in PARTS:
    chapter4_base()
    chapter4_outpost()
    chapter4_rune_face()
    chapter4_tech_core()
if 'structures' in PARTS or 'units' in PARTS:
    chapter4_energy_unit()
if 'map' in PARTS:
    for name,data in CONFIG['maps'].items():
        if data.get('season')=='2027':chapter4_2027_arena(data)
        else:chapter4_arena(data)
manifest={'author':'RMUC Arena procedural Blender source','units':'meters','forward':'+X','format':'glTF 2.0 GLB','assets':sorted(p.name for p in OUT.glob('*.glb'))}
(OUT/'manifest.json').write_text(json.dumps(manifest,indent=2))
