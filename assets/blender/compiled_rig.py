"""Transfer the offline compiler's explicit frames to the detailed factory rigs.

The compact catalogue omits default-equivalent frames. A standalone Blender build
without the intermediate directory can still use the legacy parametric recipe.
"""

import json
import math


def same_dimension(a, b):
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(same_dimension(x, y) for x, y in zip(a, b))
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return math.isclose(a, b, rel_tol=1e-12, abs_tol=1e-12)
    return a == b


def apply_compiled_rigs(designs, directory):
    for slot, d in designs.items():
        ir = directory/slot/'ir.json'
        if not ir.exists():
            continue
        data = json.loads(ir.read_text(encoding='utf8'))
        hw = data['hardware']
        # Never mix a stale intermediary with a newly generated catalogue.
        fields = ('slot', 'chassis_size_m', 'chassis_type', 'track_m', 'wheelbase_m',
                  'wheel_radius_m', 'muzzle_z_m', 'muzzle_reach_m', 'arm_count',
                  'hip_height_m', 'armor_center_z_m')
        if any(not same_dimension(hw.get(k), d.get(k)) for k in fields):
            raise ValueError(f'Stale robot IR for {slot}. Recompile models before rebuilding assets.')
        for k in ('wheel_mounts', 'armor_plates', 'muzzle_z_m', 'muzzle_reach_m',
                  'arm', 'arm2', 'hip_height_m', 'leg_upper_m', 'leg_lower_m'):
            if k in hw:
                d[k] = hw[k]

        links = {link['name']: link for link in data['model']['links']}
        if d['chassis_type'] == 'quadrotor':
            points = {s['name']: s['pose']['pos'] for s in links['chassis']['sites']}
            d['_rotor_xy'] = [(p[0], -p[1]) for p in
                              (points[f'rotor_{i}'] for i in range(d['rotor_count']))]
        elif d['chassis_type'] == 'hangar':
            points = {s['name']: s['pose']['pos'] for s in links['chassis']['sites']}
            # make_drones uses the simulation's +Y. Blender's Y is reflected.
            d['_bay_xy'] = [(p[0], -p[1]) for p in
                            (points[f'drone_bay_{i}'] for i in range(d['drone_count']))]
        if d.get('leg_type') == 'five_bar':
            x, _, z = links['hip_rf']['pose']['pos']
            d['_five_bar_pivot'] = (x, z-d['hip_height_m'])
            for suffix in ('rf', 'rb', 'lf', 'lb'):
                pivot = links['hip_'+suffix]['pose']['pos']
                if not (math.isclose(abs(pivot[0]), x) and math.isclose(pivot[2], z)):
                    raise ValueError(f'{slot}: the five-bar rig requires symmetric hip pivots')


def plate_frame(spec, front):
    """Hit centre → bracket origin and local plate axes in the Blender frame."""
    from mathutils import Euler, Matrix, Vector

    def local(v):
        return Vector((v[0], -v[1], v[2]))

    normal = local(spec['normal'])
    mount = local(spec['center'])-normal*front
    angle = math.atan2(normal.y, normal.x)
    axes = Matrix((normal, -local(spec['right']), local(spec['up']))).transposed()
    local_rotation = Euler((0, 0, -angle)).to_matrix() @ axes
    return mount, angle, local_rotation.to_euler()
