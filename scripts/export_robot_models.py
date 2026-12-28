"""One-time migration of the legacy flat catalogue to editable MJCF/TOML sources.

Run against a legacy rules.json snapshot. Normal builds never call this script.
The simulator supplies the original colliders and drives so they do not need
to be redeclared here.

    cargo run --locked --manifest-path tools/robot-compiler/Cargo.toml -- \
        defaults config/rules.json --out build/legacy-defaults.json
    python scripts/export_robot_models.py --defaults build/legacy-defaults.json \
        --output build/migration 4 305 2712
"""
import argparse
import json
import math
from pathlib import Path
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
ZERO = (0, 0, 0)
X, Y, Z = (1, 0, 0), (0, 1, 0), (0, 0, 1)
WHEELS = ('rr', 'rl', 'fr', 'fl')
# Synthetic 5 g / 20 mm radius joint carriers. The catalogue provides the
# locked inertia of the entire base, not individual wheel inertias. Larger
# allocations can violate Ixx+Iyy >= Izz on very thin chassis. These parts
# fold back into the calibrated mass tensor, with no new rigid bodies.
CARRIER_KG = .005
# A twin arm already accounts for nearly all the vertical second moment
# of a flat heavy. Use smaller shaft allocations on the articulated models.
ARM_CARRIER_KG = .0005


def text(v):
    if isinstance(v, (tuple, list)):
        return ' '.join(text(e) for e in v)
    return str(v)


def tag(parent, element, **attrs):
    return ET.SubElement(parent, element, {k.rstrip('_'): text(v) for k, v in attrs.items() if v is not None})


def toml(data, section='rules'):
    rows = ['['+section+']']
    for k, v in data.items():
        if not isinstance(v, dict):
            rows.append(f'{k} = {json.dumps(v, ensure_ascii=False, allow_nan=False)}')
    for k, v in data.items():
        if isinstance(v, dict):
            rows.extend(('', toml(v, section+'.'+k)))
    return '\n'.join(rows)


def geom(link, name, kind, size, pos=None, cls='collision', **kw):
    return tag(link, 'geom', name=name, class_=cls, type=kind, size=size, pos=pos, **kw)


def site(link, name, pos, size=None, **kw):
    tag(link, 'site', name=name, type='box' if size else 'sphere', size=size or .001, pos=pos, **kw)


def scaled(v, ratio):
    return tuple(k*ratio for k in v)


def collider(link, name, shape):
    kind = shape['kind']
    pos, quat = shape['pos'], shape['quat']
    if quat == [1, 0, 0, 0]:
        quat = None
    if kind in ('cuboid', 'round_cuboid'):
        return geom(link, name, 'box', shape['half_extents'], pos, quat=quat, margin=shape.get('radius'))
    if kind == 'capsule' and 'from' in shape:
        return geom(link, name, 'capsule', shape['radius'], fromto=shape['from']+shape['to'])
    size = [shape['radius']] if kind == 'sphere' else [shape['radius'], shape['half_length']]
    return geom(link, name, kind, size, pos, quat=quat)


class Export:
    def __init__(self, design, defaults):
        self.defaults = defaults
        self.d = design
        self.xml = ET.Element('mujoco', model=f"rmuc-{design['slot']}")
        tag(self.xml, 'compiler', angle='radian', autolimits='true')
        self.classes = tag(self.xml, 'default')
        self.custom = tag(self.xml, 'custom')
        self.chassis = tag(tag(self.xml, 'worldbody'), 'body', name='chassis')
        if design['chassis_type'] != 'hangar':
            tag(self.chassis, 'freejoint', name='base')
        self.equality = ET.Element('equality')
        self.actuators = ET.Element('actuator')
        self.residual = {k: v for k, v in design.items()
                         if k not in ('seasons', 'construction_inspection', 'capabilities')}
        self.positions = {self.chassis: ZERO}
        self.masses = []

    def supplied(self, *keys):
        for name in keys:
            self.residual.pop(name, None)

    def dimensions(self, *keys):
        for key in keys:
            if key in self.residual:
                tag(self.custom, 'numeric', name=key, data=self.residual.pop(key))

    def moving(self, parent, name, axis, pos=ZERO, *, kind='hinge', limits=None, cls=None,
               rate=None, stowed=0, curve=(), gear=1, **joint):
        body = tag(parent, 'body', name=name, childclass=cls, pos=pos)
        self.positions[body] = tuple(a+b for a, b in zip(pos, self.positions[parent]))
        if cls != 'arm':
            # Allocate a small carrier inertia at each moving shaft. The
            # unassigned mass and moments stay in the chassis (see fold()).
            mass = ARM_CARRIER_KG if self.d.get('arm_count') else CARRIER_KG
            self.ballast(body, mass, ZERO, (mass * .02**2,)*3)
        tag(body, 'joint', name=name, type=kind, axis=axis, range=limits, **joint)
        if rate is not None:
            tag(self.actuators, 'motor', name=name, joint=name, gear=gear, user=(rate, stowed, *curve))
        return body

    def ballast(self, body, mass, center, inertia):
        tag(body, 'inertial', mass=mass, pos=center, diaginertia=inertia)
        pos = tuple(a+b for a, b in zip(center, self.positions[body]))
        self.masses.append((mass, pos, inertia))

    def fold(self):
        """Inverse parallel-axis shift in the exported zero-joint frame.

        The chassis is specified with the arms locked. The multibody solver
        deducts their stowed mass properties on installation, once per chain.
        """
        d = self.d
        referee = tag(self.chassis, 'body', name='referee', childclass='referee')
        self.positions[referee] = ZERO
        r = d['referee_mass_kg']
        if not d.get('arm_count'):
            self.ballast(referee, r, d['com_m'], scaled(d['inertia_kgm2'], r/d['mass_kg']))
        mass = d['mass_kg'] - math.fsum(m for m, _, _ in self.masses)
        com = [(d['mass_kg'] * c - math.fsum(m*p[i] for m, p, _ in self.masses))/mass
               for i, c in enumerate(d['com_m'])]
        # Project to the same chassis axes as Hardware.inertia_kgm2.
        inertia = list(d['inertia_kgm2'])
        for m, pos, moment in [*self.masses, (mass, com, ZERO)]:
            shift = [(x-c)**2 for x, c in zip(pos, d['com_m'])]
            for j in range(3):
                inertia[j] -= moment[j] + m*(sum(shift)-shift[j])
        if mass <= 0 or min(inertia) <= 0 or 2*max(inertia) > sum(inertia):
            raise ValueError(f"invalid residual inertia on model {d['slot']}: {inertia}")
        if d.get('arm_count'):
            # Share the residual fixed-body moments proportionally. The
            # moving links carry their own mass exactly once in the XML.
            self.ballast(referee, r, com, scaled(inertia, r/mass))
            inertia = scaled(inertia, (mass-r)/mass)
            mass -= r
        props = ET.Element('inertial', mass=text(mass), pos=text(com), diaginertia=text(inertia))
        self.chassis.insert(0, props)
        self.supplied('bare_mass_kg', 'mass_kg', 'referee_mass_kg', 'com_m', 'inertia_kgm2')

    def shell(self):
        d = self.d
        x, y, z = d['chassis_size_m']
        site(self.chassis, 'chassis_box', (0, 0, d['ground_clearance_m']+z/2), (x/2, y/2, z/2))
        self.supplied('chassis_size_m', 'ground_clearance_m')
        shapes = self.defaults['hull_shapes']
        for i, shape in enumerate(shapes):
            name = 'turret_hull' if i == 1 and d['role'] not in ('aerial', 'engineer') else f'hull_{i}'
            collider(self.chassis, name, shape)
        if d['chassis_type'] != 'hangar':
            geom(self.chassis, 'deck', 'box', (x/2, y/2, z/2), shapes[0]['pos'], 'visual')
        if 'coil_offset_m' in d:
            site(self.chassis, 'coil', d['coil_offset_m'], (*scaled(d['coil_size_m'], .5), .001))
            self.supplied('coil_offset_m', 'coil_size_m')
        if d['role'] != 'aerial':
            site(self.chassis, 'rfid', (0, 0, d['ground_clearance_m']))

    def armor(self):
        d = self.d
        if not d['armor_count']:
            return
        tilt = math.radians(d['armor_normal_to_up_deg']-90)
        cy, sy = math.cos(tilt/2), math.sin(tilt/2)
        size = (.001, d['armor_width_m']/2, d['armor_height_m']/2)
        for i, mount in enumerate(self.defaults['armor_plates']):
            c, s = math.cos(i*math.pi/4), math.sin(i*math.pi/4)
            site(self.chassis, 'armor_'+str(i), mount['center'], size, quat=(c*cy, -s*sy, c*sy, s*cy))
        self.supplied('armor_count', 'armor_width_m', 'armor_height_m', 'armor_normal_to_up_deg',
                      'armor_center_z_m', 'armor_mount_offset_m', 'armor_side_mount_offset_m',
                      'armor_side_center_z_m')
        self.dimensions('armor_hit_face_offset_m', 'armor_inset_m', 'inspection_side_travel_m')

    def tyre(self, link):
        d = self.d
        geom(link, link.get('name'), 'cylinder', (d['wheel_radius_m'], d['wheel_width_m']/2),
             cls='wheel', quat=(math.sqrt(.5), -math.sqrt(.5), 0, 0))

    def wheels(self):
        d = self.d
        for suffix, mount in zip(WHEELS, self.defaults['wheel_mounts'], strict=True):
            x, y, _ = mount
            z = d['wheel_radius_m']
            site(self.chassis, 'wheel_mount_'+suffix, mount)
            link = self.moving(self.chassis, 'suspension_'+suffix, Z, (x, y, z), kind='slide',
                               limits=(-d['suspension_travel_m'], 0), stiffness=d['suspension_stiffness_npm'],
                               damping=d['suspension_damping_nspm'])
            if d['chassis_type'] == 'swerve':
                link = self.moving(link, 'steer_'+suffix, Z, rate=d['steer_rate_rad_s'])
            self.tyre(self.moving(link, 'wheel_'+suffix, Y, cls='wheel', rate=d['speed_reference_mps']/z))
        self.supplied('wheelbase_m', 'track_m', 'wheel_radius_m', 'wheel_width_m', 'steer_rate_rad_s',
                      'suspension_rest_m', 'suspension_travel_m', 'suspension_stiffness_npm',
                      'suspension_damping_nspm')

    def legs(self):
        d = self.d
        a, b = d.get('leg_upper_m', .15), d.get('leg_lower_m', .29)
        hip = d['hip_height_m']
        serial = d['leg_type'] == 'serial'
        cls = 'leg_'+d['leg_type']
        curves = [[m[k] for k in ('inertia', 'stall', 'no_load', 'watts', 'efficiency')]
                  for m in self.defaults.get('serial_motors', [])]
        for side, sign in [('r', -1), ('l', 1)]:
            y = sign*d['track_m']/2
            site(self.chassis, 'wheel_mount_'+side, (0, y, hip))
            for end, direction in ([('', 0)] if serial else [('f', 1), ('b', -1)]):
                suffix = side+end
                x, rise = .108*direction, .04 if direction else 0
                length = d['leg_nominal_m']+rise
                radius = math.hypot(length, x)
                bend = math.acos((a*a+radius*radius-b*b)/(2*a*radius))
                upper_angle = math.atan2(x, length) + (-direction if direction else 1)*bend
                lower_angle = math.atan2(x-a*math.sin(upper_angle), length-a*math.cos(upper_angle))
                upper = self.moving(self.chassis, 'hip_'+suffix, Y, (x, y, hip+rise), cls=cls,
                                    rate=d.get('hip_speed_rad_s', 0), stowed=upper_angle,
                                    curve=curves[0] if serial else ())
                lower = self.moving(upper, 'knee_'+suffix, Y, (0, 0, -a), cls=cls,
                                    rate=0, stowed=lower_angle-upper_angle,
                                    curve=curves[1] if serial else ())
                for part, span in [(upper, a), (lower, b)]:
                    geom(part, part.get('name')+'_bar', 'capsule', .008, cls='visual',
                         fromto=(0, 0, 0, 0, 0, -span))
                if direction == -1:
                    # Balance the second shoulder at the same axle in the rear chain.
                    carrier = tag(lower, 'body', name='axle_'+side, pos=(0, 0, -b))
                    self.positions[carrier] = (x, y, hip+rise-a-b)
                    self.ballast(carrier, CARRIER_KG, ZERO, (CARRIER_KG * .02**2,)*3)
                else:
                    link = self.moving(lower, 'wheel_'+side, Y, (0, 0, -b), cls='wheel',
                                       rate=d['speed_reference_mps']/d['wheel_radius_m'],
                                       curve=curves[2] if serial else ())
                    self.tyre(link)
        self.supplied('wheelbase_m', 'track_m', 'wheel_radius_m', 'wheel_width_m', 'hip_height_m',
                      'hip_speed_rad_s', 'leg_upper_m', 'leg_lower_m')
        self.dimensions('leg_min_m', 'leg_max_m', 'leg_nominal_m', 'leg_speed_mps',
                        'leg_stiffness_npm', 'leg_damping_nspm')

    def gun(self):
        d = self.d
        link = self.chassis
        if d['transform_allowed'] or 'crouched_muzzle_z_m' in d:
            folded = d.get('folded_muzzle_z_m', d.get('crouched_muzzle_z_m'))
            link = self.moving(link, 'gun_elevator', Z, kind='slide', limits=(folded-d['muzzle_z_m'], 0))
            self.supplied('folded_muzzle_z_m', 'crouched_muzzle_z_m')
        if d['muzzle_reach_m'] or d['turret_yaw_rate_rad_s']:
            link = self.moving(link, 'turret_yaw', Z, rate=d['turret_yaw_rate_rad_s'])
            link = self.moving(link, 'gun_pitch', (0, -1, 0), (0, 0, d['muzzle_z_m']),
                               limits=d['pitch_limits_rad'], rate=d['turret_pitch_rate_rad_s'])
            self.supplied('turret_yaw_rate_rad_s', 'turret_pitch_rate_rad_s', 'pitch_limits_rad')
            z = 0
            if d['muzzle_reach_m'] > 0:
                geom(link, 'tube', 'box', (d['muzzle_reach_m']/2, .025, .025),
                     (d['muzzle_reach_m']/2, 0, 0), 'visual')
        else:
            z = d['muzzle_z_m']
        site(link, 'muzzle', (d['muzzle_reach_m'], 0, z))
        # Align the reference eye with Engine::eye at neutral gun pitch.
        # The fixed hangar has a video transmitter but grants no sight.
        if d['role'] == 'engineer':
            site(self.chassis, 'camera', (0, 0, .5))
        elif d['chassis_type'] == 'hangar':
            site(self.chassis, 'camera', (.107, 0, .062))
        else:
            site(link, 'camera', (0, 0, .08))
        self.supplied('muzzle_z_m', 'muzzle_reach_m')
        if 'launcher_module_kg' in d:
            site(link, 'launcher_module', ZERO, scaled(d['launcher_module_stowed_m'], .5))
            self.dimensions('launcher_module_kg')
            self.supplied('launcher_module_stowed_m')

    def arm(self, prefix):
        a = self.d[prefix]
        links = self.defaults[prefix]['links']
        motors = self.defaults[prefix]['motors']
        base = a['base_m']
        site(self.chassis, prefix+'_base', base, a['mast_half_size_m'])
        wrist = link = self.chassis
        axes = (Z, Z, X, Z, Y, X, Y, Y)
        travel = a['jaw_travel_m']
        for i, part in enumerate(links):
            name = prefix+'_'+(a['joints'][i] if i < 6 else f'jaw_{i-6}')
            anchor = (base[0], base[1], a['shoulder_rest_z_m']) if i == 0 else ZERO
            if i >= 6:
                anchor = (0, .028 if i == 6 else -.028, 0)
            motor = motors[min(i, 6)]
            limits = a['limits'][i] if i < 6 else ((0, travel) if i == 6 else (-travel, 0))
            link = self.moving(wrist if i >= 6 else link, name, axes[i], anchor, cls='arm',
                               kind='slide' if i in (1, 2, 6, 7) else 'hinge', limits=limits,
                               rate=a['rates'][i] if i < 7 else None,
                               stowed=a['stowed'][i] if i < 7 else 0, gear=motor['ratio'],
                               curve=[motor[k] for k in ('rotor', 'drag', 'gain', 'amps')])
            self.ballast(link, part['mass_kg'], part['com_m'], part['inertia_kgm2'])
            collider(link, name+'_shape', part['collider'])
            if i == 5:
                wrist = link
                site(link, prefix+'_grasp_datum', (a['tool_length_m'], 0, 0))
            if i >= 6:
                # The collision capsule extends past the physical end of the
                # tapered finger. Inspection uses the finger's actual span.
                tool = a['tool_length_m']
                geom(link, name+'_finger', 'box', ((tool-.079)/2, .0035, .017),
                     ((tool+.079)/2, 0, 0), 'visual')
        tag(self.equality, 'joint', joint1=prefix+'_jaw_1', joint2=prefix+'_jaw_0', polycoef=(0, -1, 0, 0, 0))
        self.residual[prefix] = {k: v for k, v in a.items() if k in (
            'boom_tail_m', 'grip_force_max_n', 'grasp_tolerance_m', 'rescue_upright_cos',
            'workspace_half_m', 'source_status')}

    def air(self):
        d = self.d
        if d['chassis_type'] == 'quadrotor':
            guards = [s for s in self.defaults['hull_shapes'] if s['kind'] == 'cylinder']
            for i, shape in enumerate(guards):
                center = (*shape['pos'][:2], d['rotor_plane_z_m'])
                tag(self.chassis, 'site', name=f'rotor_{i}', type='cylinder', pos=center,
                    size=(d['rotor_radius_m'], .003))
                geom(self.chassis, f'guard_{i}', 'cylinder', (shape['radius'], shape['half_length']),
                     shape['pos'], 'visual')
            site(self.chassis, 'rope_anchor', (0, 0, d['mast_top_z_m']))
            self.supplied('rotor_count', 'rotor_radius_m', 'rotor_plane_z_m', 'mast_top_z_m')
            self.dimensions('guard_radius_m', 'guard_center_z_m', 'guard_height_m',
                            'landing_skid_half_track_m', 'mast_offset_above_rotor_m')
        else:
            pad = d['dock_pad_m']
            cells = [(x, y, pad) for x in (.075, -.075) for y in (.075, -.075)]
            for i in range(d['drone_count']):
                site(self.chassis, f'drone_bay_{i}', cells[i], (pad/2, pad/2, .001))
            # One independently weighed template, instanced at the bay sites.
            drone = d['drone']
            half = drone['height_m']/2
            link = tag(self.chassis, 'body', name='drone_template', childclass='drone',
                       pos=(*cells[0][:2], pad+half))
            tag(link, 'inertial', mass=drone['mass_kg'], pos=ZERO, diaginertia=(.0001,)*3)
            geom(link, 'drone_guard', 'cylinder', (drone['radius_m'], half), ZERO, 'visual')
            self.supplied('drone_count', 'dock_pad_m')
            self.residual['drone'] = {k: v for k, v in drone.items()
                                      if k not in ('mass_kg', 'radius_m', 'height_m')}

    def build(self):
        self.shell()
        self.armor()
        self.gun()
        d = self.d
        if d['chassis_type'] == 'wheel_legged':
            self.legs()
        elif d['role'] == 'aerial':
            self.air()
        else:
            self.wheels()
        for name in ('arm', 'arm2'):
            if name in d:
                self.arm(name)
        if d['role'] != 'aerial':
            self.supplied('speed_reference_mps')
        self.supplied('arm_count')
        self.dimensions('suspension_static_compression_m', 'suspension_free_length_m',
                        'suspension_sag_m', 'suspension_rest_m', 'suspension_travel_m',
                        'suspension_stiffness_npm', 'suspension_damping_nspm', 'folded_height_m')
        self.fold()
        for group in (self.equality, self.actuators):
            if len(group):
                self.xml.append(group)
        classes = {el.get(field) for el in self.xml.iter() for field in ('class', 'childclass')}
        for cls in sorted(classes - {None}):
            group = tag(self.classes, 'default', class_=cls)
            if cls == 'visual':
                tag(group, 'geom', contype=0, conaffinity=0, group=2)
        ET.indent(self.xml)
        rules = toml(self.residual)
        if d.get('leg_type') == 'five_bar' and 'leg_upper_m' not in d:
            rules += '\n\n[migration]\nimplicit_leg_lengths = true'
        return ET.tostring(self.xml, encoding='unicode')+'\n', rules+'\n'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--rules', type=Path, default=ROOT/'config/rules.json')
    parser.add_argument('--defaults', type=Path, required=True, help='JSON from robot-compiler defaults <rules.json>')
    parser.add_argument('--output', type=Path, default=ROOT/'models/robots')
    parser.add_argument('--replace', action='store_true', help='replace existing MJCF and TOML source files')
    parser.add_argument('slots', nargs='*', type=int, help='numeric model IDs (default: entire catalogue)')
    args = parser.parse_args()
    designs = json.loads(args.rules.read_text(encoding='utf-8'))['robot_designs']
    defaults = json.loads(args.defaults.read_text(encoding='utf-8'))
    files = {}
    for slot in args.slots or map(int, designs):
        name = str(slot)
        base = args.output/name
        files[base/'robot.xml'], files[base/'rmuc.toml'] = Export(designs[name], defaults[name]).build()
    for path in files:
        if path.exists() and not args.replace:
            parser.error(f'{path} already exists; use a new --output or specify --replace')
    for path, data in files.items():
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(data, encoding='utf-8', newline='\n')


if __name__ == '__main__':
    main()
