"""Pack a robot-compiler --ir output without running the factory asset build.

blender -b --factory-startup --disable-autoexec --python-exit-code 1 \
    --python assets/blender/pack_robot_ir.py -- ir.json robot.glb --mesh-root models/robots/4

Mesh files must be local to the source directory. Use a binary STL, an OBJ
(geometry only) or a self-contained GLB. Models without separate visual meshes
get a rigged primitive preview. For hangars, --drone-output emits the separate
flight template used by robotRig.dockedCraft. Blender uses metres and Z-up.
"""
import argparse
import json
import math
from pathlib import Path
import struct
import sys

import bpy
from mathutils import Matrix, Quaternion, Vector


# Map +Y in simulation to Three +Z, i.e. Blender -Y. The arm, gun and leg
# joints can then be driven unchanged by frontend/src/robotRig.ts.
MIRROR = Matrix.Diagonal((1, -1, 1, 1))
ARMS = {'slew': 'ArmSlew', 'lift': 'ArmLift', 'reach': 'ArmReach',
        'wrist_yaw': 'ArmWristYaw', 'wrist_pitch': 'ArmWristPitch',
        'wrist_roll': 'ArmWristRoll', 'jaw_0': 'GripperJaw_0', 'jaw_1': 'GripperJaw_1'}
SITES = {'muzzle': 'OpticalExit', 'camera': 'CameraDatum', 'rfid': 'FieldInteractionModule',
         'grasp_datum': 'GraspDatum', 'arm_grasp_datum': 'GraspDatum',
         'arm2_grasp_datum': 'Aux_GraspDatum', 'rope_anchor': 'RopeAnchor'}


def rig_name(name):
    head, _, tail = name.partition('_')
    if head in ('arm', 'arm2') and tail in ARMS:
        return ('Aux_' if head == 'arm2' else '')+ARMS[tail]
    if head in ('suspension', 'steer', 'wheel'):
        # WheelContacts swaps pairs. The cycle is rear left/right, front left/right.
        index = {'rl': 0, 'rr': 1, 'fl': 2, 'fr': 3, 'l': 0, 'r': 1}
        if tail in index:
            return {'suspension': 'Suspension_', 'steer': 'SteerModule_', 'wheel': 'Wheel_'}[head]+str(index[tail])
    if head in ('hip', 'knee') and tail in ('r', 'l', 'rf', 'rb', 'lf', 'lb'):
        suffix = ('Thigh', 'Shank') if len(tail) == 1 else ('Upper', 'Lower')
        return 'Leg'+('L' if tail[0]=='r' else 'R')+tail[1:].upper()+'_'+suffix[head == 'knee']
    return {'chassis': 'Chassis', 'gun_pitch': 'GunPitch', 'turret_yaw': 'Turret',
            'gun_elevator': 'GunElevator', 'launcher_module': 'LauncherModule'}.get(name, 'Link_'+name)


def pose(frame):
    return Matrix.Translation(frame['pos']) @ Quaternion(frame['quat']).to_matrix().to_4x4()


def node(name, parent=None, local=None):
    ob = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(ob)
    ob.parent = parent
    if local is not None:
        ob.matrix_basis = MIRROR @ local @ MIRROR
    return ob


def material(name, rgb):
    mat = bpy.data.materials.new(name)
    mat.diffuse_color = (*rgb, 1)
    return mat


def obj_geometry(path):
    # Ignore mtllib/usemtl and all non-geometry directives. They must not
    # cause the local packer to open additional, unvalidated paths.
    vs, faces = [], []
    with path.open(encoding='utf8') as f:
        for line in f:
            tokens = line.split('#', 1)[0].split()
            if not tokens:
                continue
            if tokens[0] == 'v':
                vs.append(tuple(map(float, tokens[1:4])))
            if tokens[0] == 'f':
                indices = [int(p.split('/')[0]) for p in tokens[1:]]
                if len(indices)<3 or any(i == 0 or abs(i)>len(vs) for i in indices):
                    raise ValueError(f'Invalid OBJ face in {path}')
                faces.append([i-1 if i>0 else len(vs)+i for i in indices])
    if not faces:
        raise ValueError(f'No OBJ faces in {path}')
    mesh = bpy.data.meshes.new('VisualMesh')
    mesh.from_pydata(vs, [], faces)
    mesh.update()
    ob = bpy.data.objects.new('VisualMesh', mesh)
    bpy.context.collection.objects.link(ob)


def visual_mesh(root, geom, parent):
    path = (root/geom['mesh']).resolve(strict=True)
    if not path.is_relative_to(root) or not path.is_file():
        raise ValueError('Visual mesh must resolve inside --mesh-root')
    before = set(bpy.data.objects)
    ext = path.suffix.lower()
    if ext == '.obj':
        obj_geometry(path)
    elif ext == '.stl':
        bpy.ops.wm.stl_import(filepath=str(path))
    elif ext == '.glb':
        with path.open('rb') as f:
            magic, version, length, size, kind = struct.unpack('<4sIII4s', f.read(20))
            if (magic, version, kind) != (b'glTF', 2, b'JSON') or length != path.stat().st_size or size > length-20:
                raise ValueError(f'Invalid binary glTF {path}')
            doc = json.loads(f.read(size))
            for entry in doc.get('buffers', [])+doc.get('images', []):
                if 'uri' in entry and not entry['uri'].startswith('data:'):
                    raise ValueError(f'GLB must be self-contained: {path}')
        bpy.ops.import_scene.gltf(filepath=str(path), import_pack_images=True)
    else:
        raise ValueError(f'Unsupported visual mesh {path}')
    imported = set(bpy.data.objects)-before
    if not any(ob.type == 'MESH' for ob in imported):
        raise ValueError(f'No renderable mesh in {path}')
    # Bake the static file's internal hierarchy once, keeping its materials.
    # Only compiled joints drive the resulting GLB.
    scale = Matrix.Diagonal((*geom['size'], 1.))
    matrices = {o:o.matrix_world.copy() for o in imported if o.type == 'MESH'}
    for o, m in matrices.items():
        o.name = 'VisualMesh'
        o.animation_data_clear()
        o.parent = parent
        o.matrix_parent_inverse = Matrix.Identity(4)
        o.matrix_basis = Matrix.Identity(4)
        o.data = o.data.copy()
        transform = MIRROR @ scale @ m
        o.data.transform(transform)
        if transform.determinant() < 0:
            o.data.flip_normals()
    for o in imported - set(matrices):
        bpy.data.objects.remove(o, do_unlink=True)


def primitive(frame, kind, size, mat):
    if kind == 'box':
        bpy.ops.mesh.primitive_cube_add(size=2.)
        bpy.context.object.scale = size
    elif kind in ('capsule', 'sphere'):
        radius = size[0]
        bpy.ops.mesh.primitive_uv_sphere_add(radius=radius, segments=20, ring_count=12)
        if kind == 'capsule':
            for vertex in bpy.context.object.data.vertices:
                vertex.co.z += math.copysign(size[1], vertex.co.z)
    elif kind == 'cylinder':
        bpy.ops.mesh.primitive_cylinder_add(radius=size[0], depth=2*size[1], vertices=32)
    else:
        raise ValueError(f'Unsupported primitive {kind}')
    ob = bpy.context.object
    ob.parent = frame
    ob.data.materials.append(mat)


def export(target, selection=False):
    target.parent.mkdir(parents=True, exist_ok=True)
    result = bpy.ops.export_scene.gltf(filepath=str(target), export_format='GLB',
            export_yup=True, export_apply=True, export_cameras=False, export_lights=False,
            export_animations=False, export_extras=True, use_selection=selection)
    if 'FINISHED' not in result:
        raise RuntimeError(f'GLB export failed: {result}')


def pack(data, target, root, drone_output=None):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    hw, model = data['hardware'], data['model']
    body = material('ChassisAlloy', (.20,.25,.32))
    trim = material('TeamPrimary', (.23,.43,.78))
    tyre = material('TireRubber', (.024,.03,.04))
    asset = node('Robot')
    asset['model_slot'] = hw['slot']
    links = model['links']
    if hw['chassis_type'] == 'wheel_legged':
        geometry = dict(type=hw['leg_type'], hip_height_m=hw['hip_height_m'],
                        upper_m=hw.get('leg_upper_m', .15), lower_m=hw.get('leg_lower_m', .29))
        if hw['leg_type'] == 'five_bar':
            x, _, z = next(l['pose']['pos'] for l in links if l['name']=='hip_rf')
            geometry.update(pivot_x_m=x, pivot_above_hip_m=z-hw['hip_height_m'])
        asset['leg_geometry'] = json.dumps(geometry)
    q = {a['joint']:a['user'][1] for a in model['actuators'] if len(a['user'])>1}
    for key in ('arm', 'arm2'):
        if hw.get(key):
            travel = hw[key]['jaw_travel_m'] * hw[key]['stowed'][6]
            q[key+'_jaw_0'], q[key+'_jaw_1'] = travel, -travel
    nodes, shifts, wheels, references = [], [], [], []
    for link in links:
        joint = link['joint']
        key = joint['name'] if joint else link['name']
        name = rig_name(key)
        j = link['parent']
        parent = asset if j is None else nodes[j]
        base = pose(link['pose']) if j is None else shifts[j] @ pose(link['pose'])
        offset = Matrix.Identity(4)
        if name.endswith('ArmSlew'):
            # The physics joint is at the shoulder. robotRig puts the base
            # of the mast at ArmSlew and keeps the vertical offset in ArmLift.
            pivot = hw[key.partition('_')[0]]['base_m'][2]
            offset = Matrix.Translation((0, 0, base.translation.z-pivot))
            base.translation.z = pivot
        if name == 'GunPitch' and hw['role'] == 'heavy' and parent.name != 'LauncherModule':
            parent = node('LauncherModule', parent)
        if joint:
            # Move the node origin to the true pivot; child frames undo that shift.
            pivot = Vector(joint['pos'])
            base = base @ Matrix.Translation(pivot)
            offset = offset @ Matrix.Translation(-pivot)
            value = q.get(key, 0.)
            axis = Vector(joint['axis'])
            base = base @ (Matrix.Translation(axis*value) if joint['kind']=='slide'
                           else Matrix.Rotation(value, 4, axis))
        ob = node(name, parent, base)
        nodes.append(ob)
        shifts.append(offset)
        if name.startswith('Wheel_') and hw['chassis_type']=='wheel_legged':
            wheels.append(ob)
        if name.endswith('ArmReach'):
            # robotRig uses the carriage node to distinguish 28 mm jaw seats.
            node(('Aux_' if key.startswith('arm2_') else '')+'ArmSlide_1', parent)
        visual = [g for g in link['geoms'] if g['class']=='visual']
        for geom in visual or link['geoms']:
            if geom['class']=='interlock_obstacle':
                continue
            frame = node('Geom_'+geom['name'], ob, offset @ pose(geom['pose']))
            if geom['kind']=='mesh':
                references.append((geom, frame))
            else:
                primitive(frame, geom['kind'], geom['size'], tyre if geom['class']=='wheel' else body)
        for site in link['sites']:
            site_name = site['name']
            if site_name.startswith('armor_'):
                i = (-int(site_name[6:]))%4
                mount = node(f'ArmorMount_{i}', ob, offset @ pose(site['pose']))
                mount['size_m'] = [2*v for v in site['size'][1:]]
                primitive(node('HitPlane', mount, Matrix.Translation((-.003,0,0))),
                          'box', (.003,*site['size'][1:]), trim)
            elif site_name.startswith('drone_bay_'):
                bay = node('DroneBay_'+site_name[10:], ob, offset @ pose(site['pose']))
                bay['centre_z_m'] = site['pose']['pos'][2]+hw['drone']['height_m']/2
            elif site_name.startswith('rotor_'):
                rotor = node('Rotor_'+site_name[6:], ob, offset @ pose(site['pose']))
                primitive(rotor, 'box', (site['size'][0], .01, .002), tyre)
            elif site_name in SITES:
                node(SITES[site_name], ob, offset @ pose(site['pose']))
    bpy.context.view_layer.update()
    for wheel in wheels:
        world = wheel.matrix_world.copy()
        wheel.parent = nodes[0]
        wheel.matrix_world = world
    for geom, frame in references:
        visual_mesh(root, geom, frame)
    if drone_output:
        template = next((ob for ob, link in zip(nodes, links) if link['name']=='drone_template'), None)
        if template is None or drone_output.resolve() == target:
            raise ValueError('--drone-output needs a hangar and a distinct path')
        template.parent = None
        template.matrix_basis = Matrix.Identity(4)
        template.name = 'Drone'
        family = [template, *template.children_recursive]
        bpy.ops.object.select_all(action='DESELECT')
        for ob in family:
            ob.select_set(True)
        export(drone_output.resolve(), selection=True)
        for ob in reversed(family):
            bpy.data.objects.remove(ob, do_unlink=True)
    export(target)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('ir', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--mesh-root', type=Path)
    parser.add_argument('--drone-output', type=Path)
    args = parser.parse_args(sys.argv[sys.argv.index('--')+1:])
    pack(json.loads(args.ir.read_text(encoding='utf8')), args.output.resolve(),
         (args.mesh_root or args.ir.parent).resolve(strict=True), args.drone_output)
