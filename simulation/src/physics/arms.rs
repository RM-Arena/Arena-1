//! Each arm is a branch of a free-rooted, reduced-coordinate
//! mechanism. Motors exchange force/torque with the parent link. No prescribed
//! poses are sent to Rapier except at setup, respawn and mechanical stops.
use super::*;
use rapier3d::dynamics::MultibodyDofCoupling;

const AXES: [JointAxis; 8] = [
    JointAxis::AngZ,
    JointAxis::LinZ,
    JointAxis::LinX,
    JointAxis::AngZ,
    JointAxis::AngY,
    JointAxis::AngX,
    JointAxis::LinY,
    JointAxis::LinY,
];
const UNIT_KG: f64 = 0.45;
// The Blender energy unit starts at the tool datum along +X when held,
// or 12 mm above the deck along +Z when stored (chapter4.py, season2027.py).
const UNIT_RADIUS: f64 = 0.0475;
const UNIT_LENGTH: f64 = 0.15;

fn unit_mass(base: Vector, axis: Vector) -> MassProperties {
    let along = UNIT_KG * UNIT_RADIUS * UNIT_RADIUS / 2.;
    let across = UNIT_KG * (3. * UNIT_RADIUS * UNIT_RADIUS + UNIT_LENGTH * UNIT_LENGTH) / 12.;
    MassProperties::new(
        base + axis * (UNIT_LENGTH / 2.),
        UNIT_KG,
        Vector::splat(across) + axis * (along - across),
    )
}
const JAW_HALF_GAP: f64 = 0.028;
const FINGERS: usize = 6;
const GRAVITY: f64 = 9.81;

// Engineering estimates, not competition specifications or measured motor data.
// Transmission in motor rad / output rad (or rad / m), rotor inertia reflected
// through the gear, output viscous damping, and speed-loop gain in SI units.
// The gripper operates one symmetric slide pair. Force is for the pair.
#[derive(Clone, Copy)]
struct Drive {
    ratio: f64,
    rotor: f64,
    drag: f64,
    gain: f64,
    amps: f64,
}
impl Drive {
    const fn new(ratio: f64, rotor: f64, drag: f64, gain: f64, amps: f64) -> Self {
        Self {
            ratio,
            rotor,
            drag,
            gain,
            amps,
        }
    }
}
const MOTOR: [Drive; 7] = [
    Drive::new(140., 4.0e-6, 0.10, 9.0, 3.5),
    Drive::new(800., 2.2e-6, 4.00, 165., 5.0),
    Drive::new(650., 2.2e-6, 3.00, 115., 4.0),
    Drive::new(85., 1.6e-6, 0.01, 0.95, 2.0),
    Drive::new(85., 1.6e-6, 0.01, 0.95, 2.5),
    Drive::new(65., 1.1e-6, 0.005, 0.25, 1.5),
    Drive::new(4000., 0.25e-6, 5.0, 255., 4.0),
];
const K_T: f64 = 0.025; // Nm/A and V/(rad/s)
const RESISTANCE: f64 = 0.62; // ohms
const EFFICIENCY: f64 = 0.8;

impl Drive {
    fn output(&self, request: f64, speed: f64, volts: f64) -> (f64, f64) {
        if volts <= 0. {
            return (0., 0.);
        }
        let k = K_T * self.ratio;
        let emf = k * speed;
        let demanded = request / (k * EFFICIENCY);
        let voltage = (emf + RESISTANCE * demanded).clamp(-volts, volts);
        let amps = ((voltage - emf) / RESISTANCE).clamp(-self.amps, self.amps);
        // An H-bridge with a current limit. Braking cannot recharge the battery.
        (
            amps * k * EFFICIENCY,
            ((emf + RESISTANCE * amps) * amps).max(0.),
        )
    }
}

#[derive(Clone, Copy)]
struct Link {
    body: RigidBodyHandle,
    parent: RigidBodyHandle,
    id: usize,
    dof: usize,
    collider: ColliderHandle,
}
struct Chain {
    links: [Link; 8],
    tool: f64,
    travel: f64,
    stowed: [f64; 7],
    wrist_mass: MassProperties,
    loaded: bool,
    span: f64,
}
pub(super) struct ArticulatedArms {
    root: RigidBodyHandle,
    arms: Vec<Chain>,
    base: MassProperties,
    cargo: (u32, bool),
}

/// The compliant grasp takes the place of a second hard contact between the
/// two jaw pads, palm and selected chassis. Other collisions remain enabled.
#[derive(Default)]
pub(super) struct GripContacts(Vec<([RigidBodyHandle; 3], RigidBodyHandle)>);

impl GripContacts {
    pub(super) fn add(&mut self, arms: &ArticulatedArms, target: RigidBodyHandle) {
        let hand = std::array::from_fn(|i| arms.arms[0].links[5 + i].body);
        self.0.push((hand, target));
    }
}
impl PhysicsHooks for GripContacts {
    fn filter_contact_pair(&self, ctx: &PairFilterContext) -> Option<SolverFlags> {
        if let (Some(a), Some(b)) = (ctx.rigid_body1, ctx.rigid_body2) {
            if self.0.iter().any(|(hand, target)| {
                (*target == a && hand.contains(&b)) || (*target == b && hand.contains(&a))
            }) {
                return None;
            }
        }
        Some(SolverFlags::COMPUTE_RIGID_IMPULSES)
    }
}

impl PhysicsWorld {
    #[cfg(test)]
    pub(super) fn arm_body_handles(&self, i: usize) -> impl Iterator<Item = RigidBodyHandle> + '_ {
        self.articulated_arms
            .get(&i)
            .into_iter()
            .flat_map(|rig| rig.arms.iter())
            .flat_map(|arm| arm.links.iter().map(|link| link.body))
    }
    pub(super) fn arm_body_owner(&self, body: RigidBodyHandle) -> Option<usize> {
        let link = self.multibody.rigid_body_link(body)?;
        if link.id == 0 {
            return None;
        }
        let root = self
            .multibody
            .get_multibody(link.multibody)?
            .root()
            .rigid_body_handle();
        self.articulated_arms
            .iter()
            .find_map(|(i, arms)| (arms.root == root).then_some(*i))
    }
}

fn cuboid_mass(mass: f64, center: Vector, size: Vector) -> MassProperties {
    let square = size * size;
    MassProperties::new(
        center,
        mass,
        (Vector::splat(square.element_sum()) - square) * (mass / 12.),
    )
}

fn axis(k: usize) -> Vector {
    [
        Vector::Z,
        Vector::Z,
        Vector::X,
        Vector::Z,
        Vector::Y,
        Vector::X,
        Vector::Y,
        Vector::Y,
    ][k]
}
fn linear(k: usize) -> bool {
    matches!(k, 1 | 2 | 6 | 7)
}

impl Chain {
    fn install(
        world: &mut PhysicsWorld,
        i: usize,
        design: &ArmSpec,
        chassis: &mut MassProperties,
    ) -> Self {
        let root = world.handles[i];
        let base = Vector::from(design.base_m);
        let shoulder = Vector::new(base.x, base.y, design.shoulder_rest_z_m);
        let tool = design.tool_length_m;
        let travel = design.jaw_travel_m;
        let stowed = design.stowed;
        let tail = design.boom_tail_m;
        let moving = design.moving_mass_kg;
        // Estimated split of the design's moving mass. The fixed mast stays
        // with the chassis. Each telescopic stage has its own COM and inertia.
        let parts = [
            (0.16, Vector::ZERO, Vector::new(0.09, 0.09, 0.04)),
            (0.49, Vector::X * 0.05, Vector::new(0.22, 0.04, 0.046)),
            (0.46, -Vector::X * 0.085, Vector::new(0.18, 0.038, 0.038)),
            (0.15, Vector::ZERO, Vector::splat(0.055)),
            (0.14, Vector::ZERO, Vector::splat(0.051)),
            (
                0.22,
                Vector::X * tool * 0.25,
                Vector::new(tool * 0.5, 0.06, 0.04),
            ),
            (
                0.09,
                Vector::X * tool * 0.75,
                Vector::new(tool * 0.5, 0.02, 0.025),
            ),
            (
                0.09,
                Vector::X * tool * 0.75,
                Vector::new(tool * 0.5, 0.02, 0.025),
            ),
        ];
        let props = parts.map(|(kg, c, size)| cuboid_mass(moving * kg / 1.8, c, size));
        let mut links = Vec::<Link>::with_capacity(8);
        let mut parent_in_chassis = Pose::IDENTITY;
        for (k, &joint_axis) in AXES.iter().enumerate() {
            let parent = match k {
                0 => root,
                7 => links[5].body,
                _ => links[k - 1].body,
            };
            let anchor = match k {
                0 => shoulder,
                6 => Vector::Y * JAW_HALF_GAP,
                7 => -Vector::Y * JAW_HALF_GAP,
                _ => Vector::ZERO,
            };
            let (min, max) = match k {
                6 => (0., travel),
                7 => (-travel, 0.),
                _ => arm_limit(design, k),
            };
            let joint =
                GenericJointBuilder::new(JointAxesMask::all() ^ JointAxesMask::from(joint_axis))
                    .local_anchor1(anchor)
                    .contacts_enabled(false)
                    .limits(joint_axis, [min, max])
                    .build();
            let body = world.bodies.insert(
                RigidBodyBuilder::dynamic()
                    .additional_mass_properties(props[k])
                    .can_sleep(false)
                    .build(),
            );
            let handle = world
                .multibody
                .insert(parent, body, joint, true)
                .expect("open arm chain");
            let (mb, id) = world.multibody.get_mut(handle).unwrap();
            let link = mb.link_mut(id).unwrap();
            let dof = link.assembly_id();
            link.joint
                .apply_displacement(&[if k < 6 { stowed[k] } else { 0. }]);
            // Subtract each stowed part in chassis coordinates. Cancelling
            // world transforms would make a fixed inertia depend on spawn.
            let relative = link.joint.body_to_parent();
            let local = parent_in_chassis * relative;
            *chassis -= props[k].transform_by(&local);
            if k < FINGERS {
                parent_in_chassis = local; // both jaws branch from the wrist
            }
            let pose = *world.bodies[parent].position() * relative;
            world.bodies[body].set_position(pose, true);
            let drive = MOTOR[k.min(FINGERS)];
            let share = if k >= FINGERS { 0.5 } else { 1. };
            mb.armature_mut()[dof] = drive.rotor * drive.ratio * drive.ratio * share;
            mb.damping_mut()[dof] = drive.drag * share;
            let geom = match k {
                0 => SharedShape::ball(0.035),
                1 => SharedShape::capsule(-Vector::X * tail, Vector::X * 0.135, 0.022),
                2 => Self::slider(stowed[2]),
                3 => SharedShape::ball(0.026),
                4 => SharedShape::ball(0.025),
                5 => Self::wrist(tool, false),
                _ => SharedShape::capsule(Vector::X * tool * 0.49, Vector::X * tool, 0.014),
            };
            let collider = world.colliders.insert_with_parent(
                ColliderBuilder::new(geom)
                    .active_hooks(if k >= 5 {
                        ActiveHooks::FILTER_CONTACT_PAIRS
                    } else {
                        ActiveHooks::empty()
                    })
                    .density(0.)
                    .friction(0.55)
                    .build(),
                body,
                &mut world.bodies,
            );
            links.push(Link {
                body,
                parent,
                id,
                dof,
                collider,
            });
        }
        let index = world.multibody.rigid_body_link(root).unwrap().multibody;
        let mb = world.multibody.get_multibody_mut(index).unwrap();
        // Internal mast/arm/gun clearances are enforced by interlocks. The
        // overlapping stages still contact the field and other robots.
        mb.set_self_contacts_enabled(false);
        mb.add_dof_coupling(MultibodyDofCoupling {
            link1: links[6].id,
            dof1: 0,
            axis1: 1,
            link2: links[7].id,
            dof2: 0,
            axis2: 1,
            coeff: -1.,
            offset: 0.,
        });
        Self {
            links: links.try_into().ok().unwrap(),
            tool,
            travel,
            stowed,
            wrist_mass: props[5],
            loaded: false,
            span: stowed[2],
        }
    }

    fn wrist(tool: f64, loaded: bool) -> SharedShape {
        let hand = SharedShape::capsule(Vector::ZERO, Vector::X * tool * 0.49, 0.025);
        if !loaded {
            return hand;
        }
        SharedShape::compound(vec![
            (Pose::IDENTITY, hand),
            (
                Pose::from_parts(
                    Vector::X * (tool + UNIT_LENGTH / 2.),
                    Rotation::from_axis_angle(Vector::Z, std::f64::consts::FRAC_PI_2),
                ),
                SharedShape::cylinder(UNIT_LENGTH / 2., UNIT_RADIUS),
            ),
        ])
    }

    fn slider(reach: f64) -> SharedShape {
        SharedShape::capsule(Vector::X * (0.135 - reach), Vector::ZERO, 0.019)
    }
}

impl ArticulatedArms {
    pub(super) fn install(world: &mut PhysicsWorld, i: usize, r: &Robot) -> Self {
        let root = world.handles[i];
        let design = Arc::clone(&world.designs[i]);
        // The quoted mass includes the stowed arms. Deduct their stowed
        // moments as well as mass so extending them actually changes inertia.
        let mut base = MassProperties::new(
            Vector::from(design.body.com_m),
            design.body.mass_kg,
            Vector::from(design.body.inertia_kgm2),
        );
        let arms: Vec<_> = design
            .arms
            .iter()
            .map(|arm| Chain::install(world, i, arm, &mut base))
            .collect();
        for arm in &arms {
            for link in arm.links {
                world.bodies[link.body].recompute_mass_properties_from_colliders(&world.colliders);
            }
        }
        world.bodies[root].set_additional_mass_properties(base, true);
        world.bodies[root].recompute_mass_properties_from_colliders(&world.colliders);
        let rig = Self {
            root,
            arms,
            base,
            cargo: (0, false),
        };
        rig.reset(&mut world.multibody, &mut world.bodies, r);
        rig
    }
    /// The rescue transmission resists back-driving while the jaws hold an
    /// edge. Project the actual gripper load onto each axis and use an
    /// equal-and-opposite pair at the bearing. The grip limit bounds the load.
    pub(super) fn apply_grip_reaction(
        &self,
        bodies: &mut RigidBodySet,
        r: &mut Robot,
        force: Vector,
        tip: Vector,
    ) {
        let mut power = 0.;
        let speeds = r.arms.arm_joint_velocities.unwrap();
        let efforts = r.arms.arm_joint_efforts.as_mut().unwrap();
        bodies[self.rescue_wrist()].add_force_at_point(-force, tip, true);
        for (k, link) in self.arms[0].links[..FINGERS].iter().enumerate() {
            let axis = *bodies[link.body].rotation() * axis(k);
            let pivot = bodies[link.body].translation();
            let support = 0.95
                * axis.dot(if linear(k) {
                    force
                } else {
                    (tip - pivot).cross(force)
                });
            let output = axis * support;
            if linear(k) {
                bodies[link.body].add_force_at_point(output, pivot, true);
                bodies[link.parent].add_force_at_point(-output, pivot, true);
            } else {
                bodies[link.body].add_torque(output, true);
                bodies[link.parent].add_torque(-output, true);
            }
            efforts[k] += support;
            power += (support * speeds[k]).max(0.) / EFFICIENCY;
        }
        *r.arms.arm_motor_power_w.as_mut().unwrap() += power;
        r.power.battery_remaining_wh =
            (r.power.battery_remaining_wh - power * PHYSICS_DT / 3600.).max(0.);
    }
    pub(super) fn rescue_wrist(&self) -> RigidBodyHandle {
        self.arms[0].links[5].body
    }

    pub(super) fn reset(&self, set: &mut MultibodyJointSet, bodies: &mut RigidBodySet, r: &Robot) {
        let id = set.rigid_body_link(self.root).unwrap().multibody;
        let mb = set.get_multibody_mut(id).unwrap();
        mb.generalized_velocity_mut().fill(0.);
        let v = Vector::new(r.vx, r.vy, r.vz);
        bodies[self.root].set_linvel(v, true);
        bodies[self.root].set_angvel(Vector::ZERO, true);
        mb.generalized_velocity_mut().as_mut_slice()[..3].copy_from_slice(&v.to_array());
        for (arm, q) in self
            .arms
            .iter()
            .zip([r.arms.arm_joints, r.arms.arm2_joints])
        {
            for (k, link) in arm.links.iter().enumerate() {
                bodies[link.body].set_linvel(v, true);
                bodies[link.body].set_angvel(Vector::ZERO, true);
                let value = match k {
                    6 => q[6] * arm.travel,
                    7 => -q[6] * arm.travel,
                    _ => q[k],
                };
                let joint = &mut mb.link_mut(link.id).unwrap().joint;
                joint.apply_displacement(&[value - joint.coords()[AXES[k] as usize]]);
            }
        }
        mb.forward_kinematics(bodies, true);
        mb.update_rigid_bodies(bodies, true);
    }
}

impl ArticulatedArms {
    /// Rapier advances a free multibody from its generalized velocity. Writing
    /// only the root rigid body would lose a recoil impulse on the next step.
    pub(super) fn recoil(
        &self,
        set: &mut MultibodyJointSet,
        bodies: &mut RigidBodySet,
        impulse: Vector,
        point: Vector,
    ) {
        let id = set.rigid_body_link(self.root).unwrap().multibody;
        let mb = set.get_multibody_mut(id).unwrap();
        let root = &mut bodies[self.root];
        let mut delta = mb.generalized_velocity().clone_owned();
        delta.fill(0.);
        delta.as_mut_slice()[..3].copy_from_slice(&impulse.to_array());
        delta.as_mut_slice()[3..6]
            .copy_from_slice(&(point - root.center_of_mass()).cross(impulse).to_array());
        let mass = mb.inv_augmented_mass();
        if mass.lu_internal().nrows() == mb.ndofs() && mass.solve_mut(&mut delta) {
            let mut velocity = mb.generalized_velocity_mut();
            velocity += delta;
            root.set_linvel(Vector::from_slice(velocity.as_slice()), true);
            root.set_angvel(Vector::from_slice(&velocity.as_slice()[3..]), true);
        } else {
            // Before the first solver pass the mass matrix is not factored yet.
            root.apply_impulse_at_point(impulse, point, true);
            Self::root_velocity(mb, root);
        }
    }

    fn root_velocity(mb: &mut Multibody, body: &RigidBody) {
        let mut velocity = mb.generalized_velocity_mut();
        velocity.as_mut_slice()[..3].copy_from_slice(&body.linvel().to_array());
        velocity.as_mut_slice()[3..6].copy_from_slice(&body.angvel().to_array());
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn drive(
        &mut self,
        set: &MultibodyJointSet,
        bodies: &mut RigidBodySet,
        colliders: &mut ColliderSet,
        r: &mut Robot,
        d: &Hardware,
        reference: [[f64; 7]; 2],
        now: f64,
    ) {
        let launcher = d
            .launcher
            .as_ref()
            .filter(|_| matches!(r.weapon.launcher.as_str(), "fitted" | "installed"));
        let module = launcher.map_or(0., |l| l.launcher_module_kg);
        let attached = launcher.is_some();
        // Once stowing starts, the bay supports the unit even though the
        // pickup rules wait for the arm to fold before awarding stock.
        let pickup = r.arms.unit_pickup.as_ref().filter(|p| p.held);
        let stowing = pickup.is_some_and(|p| p.stage == "stowing");
        let stored = r.arms.carried_units + u32::from(stowing);
        let held = pickup.filter(|_| !stowing).map(|p| p.arm as usize);
        if self.cargo != (stored, attached) {
            let mut mass = self.base;
            if let Some(launcher) = launcher {
                let size = Vector::from(launcher.launcher_module_stowed_m);
                mass += cuboid_mass(
                    module,
                    Vector::Z * (d.turret.muzzle_z_m - size.z / 2.),
                    size,
                );
            }
            for bay in 0..stored {
                let base = Vector::new(-0.143, if bay == 0 { 0.095 } else { -0.095 }, 0.257);
                mass += unit_mass(base, Vector::Z);
            }
            bodies[self.root].set_additional_mass_properties(mass, true);
            bodies[self.root].recompute_mass_properties_from_colliders(colliders);
            self.cargo = (stored, attached);
        }
        r.chassis.mass_kg = d.body.mass_kg
            + module
            + UNIT_KG * (stored as f64 + if held.is_some() { 1. } else { 0. });
        let voltage =
            if r.alive && now >= r.power.power_cutoff_until && r.power.battery_remaining_wh > 0. {
                d.power.voltage_v
            } else {
                0.
            };
        let index = set.rigid_body_link(self.root).unwrap().multibody;
        let mb = set.get_multibody(index).unwrap();
        for (side, arm) in self.arms.iter_mut().enumerate() {
            let q = if side == 0 {
                r.arms.arm_joints
            } else {
                r.arms.arm2_joints
            };
            let loaded = held == Some(side);
            if loaded != arm.loaded {
                let wrist = &mut bodies[arm.links[5].body];
                let mut props = arm.wrist_mass;
                if loaded {
                    props += unit_mass(Vector::X * arm.tool, Vector::X);
                }
                colliders[arm.links[5].collider].set_shape(Chain::wrist(arm.tool, loaded));
                wrist.set_additional_mass_properties(props, true);
                wrist.recompute_mass_properties_from_colliders(colliders);
                arm.loaded = loaded;
            }
            if (arm.span - q[2]).abs() > 0.001 {
                colliders[arm.links[2].collider].set_shape(Chain::slider(q[2]));
                arm.span = q[2];
            }
            let mut power = 0.;
            let mut effort = [0.; 7];
            let horizon = arm_tracking_horizon(if side == 0 {
                &r.arms.arm_mode
            } else {
                &r.arms.arm2_mode
            });
            for link in arm.links {
                bodies[link.body].reset_forces(true);
                bodies[link.body].reset_torques(true);
            }
            // Both finger sliders share one rack-and-pinion actuator.
            for (k, link) in arm.links.iter().enumerate() {
                let j = k.min(FINGERS);
                let shaft = MOTOR[j];
                let direction = if k == 7 { -1. } else { 1. };
                let weight = if k >= FINGERS { 0.5 } else { 1. };
                let speed = mb.generalized_velocity()[link.dof];
                let mut requested_speed = (reference[side][j] - q[j]) / horizon;
                if k >= FINGERS {
                    requested_speed *= arm.travel * direction;
                }
                let axis = *bodies[link.body].rotation() * axis(k);
                let pivot = bodies[link.body].translation();
                // Feed forward the gravitational load projected onto this axis.
                // It draws real holding current and shares the moving torque cap.
                let mut support = 0.;
                if k < FINGERS {
                    for distal in &arm.links[k..] {
                        let body = &bodies[distal.body];
                        let force = Vector::Z * (GRAVITY * body.mass());
                        support += axis.dot(if linear(k) {
                            force
                        } else {
                            (body.center_of_mass() - pivot).cross(force)
                        });
                    }
                }
                let mut request = shaft.gain * (requested_speed - speed) + support;
                if k >= FINGERS {
                    let cap = d.arms[side].grip_force_max_n;
                    request = request.clamp(-cap, cap);
                }
                let (force, watts) = shaft.output(request, speed, voltage);
                power += watts * weight;
                effort[j] += direction * force * weight;
                let output = axis * (force * weight);
                if linear(k) {
                    bodies[link.body].add_force_at_point(output, pivot, true);
                    bodies[link.parent].add_force_at_point(-output, pivot, true);
                } else {
                    bodies[link.body].add_torque(output, true);
                    bodies[link.parent].add_torque(-output, true);
                }
            }
            r.power.battery_remaining_wh =
                (r.power.battery_remaining_wh - power * PHYSICS_DT / 3600.).max(0.);
            if side == 0 {
                r.arms.arm_joint_efforts = Some(effort);
                r.arms.arm_motor_power_w = Some(power);
            } else {
                r.arms.arm2_joint_efforts = Some(effort);
                r.arms.arm2_motor_power_w = Some(power);
            }
        }
    }

    pub(super) fn readback(
        &self,
        set: &mut MultibodyJointSet,
        bodies: &mut RigidBodySet,
        r: &mut Robot,
        d: &Hardware,
        rolled_back: bool,
    ) -> bool {
        let index = set.rigid_body_link(self.root).unwrap().multibody;
        let mb = set.get_multibody_mut(index).unwrap();
        let mut corrected = rolled_back;
        if rolled_back {
            Self::root_velocity(mb, &bodies[self.root]);
        }
        for (side, arm) in self.arms.iter().enumerate() {
            let design = &d.arms[side];
            let stow = if side == 0 {
                r.arms.arm_mode == "stow"
            } else {
                r.arms.arm2_mode == "stow"
            };
            let raw: [f64; 8] = std::array::from_fn(|k| {
                mb.link(arm.links[k].id).unwrap().joint.coords()[AXES[k] as usize]
            });
            let old = if side == 0 {
                r.arms.arm_joints
            } else {
                r.arms.arm2_joints
            };
            let mut velocity = [0.; 7];
            let mut next = [0.; 7];
            for k in 0..7 {
                let (lo, hi) = arm_limit(design, k);
                let rate = design.rates[k];
                let factor = if k == 6 { arm.travel } else { 1. };
                let (solved, speed) = if k == 6 {
                    let speeds = mb.generalized_velocity();
                    (
                        (raw[6] - raw[7]) * 0.5,
                        (speeds[arm.links[6].dof] - speeds[arm.links[7].dof]) * 0.5,
                    )
                } else {
                    (raw[k], mb.generalized_velocity()[arm.links[k].dof])
                };
                // A speed governor and end stops act on the real joint. The
                // commanded velocity can be exceeded under an outside load.
                velocity[k] = (speed / factor).clamp(-rate, rate);
                next[k] = approach(old[k], solved / factor, rate * PHYSICS_DT).clamp(lo, hi);
                if (next[k] == lo && velocity[k] < 0.) || (next[k] == hi && velocity[k] > 0.) {
                    velocity[k] = 0.;
                }
                // A detent holds the parked arm once the joint reaches its
                // mechanical seat. The links and their velocities are latched too.
                if stow && (next[k] - arm.stowed[k]).abs() * factor < 0.0004 && speed.abs() < 0.025
                {
                    next[k] = arm.stowed[k];
                    velocity[k] = 0.;
                }
            }
            let previous = (r.aim - r.heading, r.pitch);
            let safe = interlocks::guard_motion(
                d,
                r,
                side == 1,
                limit_arm_workspace(design, next),
                previous,
            );
            for (k, link) in arm.links.iter().enumerate() {
                let j = k.min(FINGERS);
                let factor = match k {
                    6 => arm.travel,
                    7 => -arm.travel,
                    _ => 1.,
                };
                if safe[j] != next[j] {
                    velocity[j] = 0.;
                }
                let delta = safe[j] * factor - raw[k];
                if delta.abs() > 1e-12 {
                    mb.link_mut(link.id)
                        .unwrap()
                        .joint
                        .apply_displacement(&[delta]);
                    corrected = true;
                }
                mb.generalized_velocity_mut()[link.dof] = velocity[j] * factor;
            }
            if side == 0 {
                r.arms.arm_joints = safe;
                r.arms.arm_joint_velocities = Some(velocity);
                let (lo, hi) = arm_limit(design, 2);
                r.arms.arm_extension = ((safe[2] - lo) / (hi - lo)).clamp(0., 1.);
            } else {
                r.arms.arm2_joints = safe;
                r.arms.arm2_joint_velocities = Some(velocity);
            }
        }
        if corrected {
            mb.forward_kinematics(bodies, true);
            mb.update_rigid_bodies(bodies, true);
        }
        corrected
    }

    pub(super) fn tool_tips(&self, bodies: &RigidBodySet, r: &mut Robot) {
        let tip = |arm: &Chain| {
            (bodies[arm.links[5].body].position() * (Vector::X * arm.tool)).to_array()
        };
        r.arms.arm_tip = tip(&self.arms[0]);
        if let Some(second) = self.arms.get(1) {
            r.arms.arm2_tip = tip(second);
        }
    }

    // An interlock or detent may change a pose after Rapier has refreshed
    // its colliders. Refit only changed links before this substep's shots.
    pub(super) fn sync_shapes(
        &self,
        bodies: &RigidBodySet,
        colliders: &mut ColliderSet,
        broad: &mut BroadPhaseBvh,
        parameters: &IntegrationParameters,
    ) {
        let mut sync = |handle: ColliderHandle| {
            let shape = &colliders[handle];
            let pose =
                bodies[shape.parent().unwrap()].position() * shape.position_wrt_parent().unwrap();
            if *shape.position() != pose {
                colliders[handle].set_position(pose);
                broad.set_aabb(
                    parameters,
                    handle,
                    colliders[handle].compute_broad_phase_aabb(parameters, bodies),
                );
            }
        };
        for &handle in bodies[self.root].colliders() {
            sync(handle);
        }
        for arm in &self.arms {
            for link in &arm.links {
                sync(link.collider);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn arena() -> Engine {
        let lineups = ["red", "blue"]
            .map(|team| {
                (
                    team.into(),
                    vec![Deployment {
                        slot: 1,
                        model: 2712,
                    }],
                )
            })
            .into();
        Engine::new_with_lineups(42, 420., "rmuc2027", Some(lineups)).unwrap()
    }

    #[test]
    fn registered_arms_share_dynamics_across_seasons_and_deployment_slots() {
        for (map, models) in [
            ("rmuc2026", &[2, 201, 202, 203][..]),
            ("rmuc2027", &[2711, 2712, 2713][..]),
        ] {
            for &model in models {
                let lineup = ["red", "blue"]
                    .map(|team| (team.into(), vec![Deployment { slot: 9, model }]))
                    .into();
                let mut game = Engine::new_with_lineups(43, 420., map, Some(lineup)).unwrap();
                let count = game.robots[0].arms.arm_count as usize;
                let mass = game.robots[0].chassis.mass_kg;
                assert_eq!(game.robots[0].arms.arm_joint_velocities, Some([0.; 7]));
                assert_eq!(
                    game.robots[0].arms.arm2_joint_velocities.is_some(),
                    count == 2
                );
                game.robots[0].arms.carried_units = 1;
                game.advance(&json!({"red":{"9":{"arm":{"joints":[0.,0.4,0.25,0.,0.,0.,1.]}}}}));
                let w = game.physics.as_ref().unwrap();
                assert_eq!(w.arm_body_handles(0).count(), count * 8);
                let rig = &w.articulated_arms[&0];
                let total = w.bodies[rig.root].mass()
                    + w.arm_body_handles(0)
                        .map(|h| w.bodies[h].mass())
                        .sum::<f64>();
                let r = &game.robots[0];
                assert!(
                    (total - mass - UNIT_KG).abs() < 1e-8,
                    "{model} {total} vs {mass}"
                );
                assert!((total - r.chassis.mass_kg).abs() < 1e-8);
                assert!(rig.base.principal_inertia().min_element() > 0.);
                assert!(r.arms.arm_motor_power_w.unwrap() > 0.);
                assert_eq!(r.arms.arm2_motor_power_w.is_some(), count == 2);
                assert_eq!(r.arms.arm2_joint_efforts.is_some(), count == 2);
                assert!(r
                    .arms
                    .arm_joint_velocities
                    .unwrap()
                    .iter()
                    .any(|speed| speed.abs() > 0.001));
            }
        }
    }

    #[test]
    fn actuator_motion_drives_actual_links_and_respects_stops() {
        let mut m = arena();
        let command = json!({"red":{"1":{"arm":{"joints":[0.,0.47,0.27,0.,0.,0.6,1.]},
          "arm2":{"joints":[-0.35,0.47,0.24,0.1,-0.2,-0.6,1.]}, "brake":true}}});
        let mut peak = [0.0f64; 7];
        let mut peak_effort = peak;
        let mut max_power = 0.0_f64;
        for tick in 0..90 {
            m.advance(&command);
            let r = &m.robots[0];
            let world = m.physics.as_ref().unwrap();
            let rig = &world.articulated_arms[&0];
            assert_eq!(world.arm_body_handles(0).count(), 16);
            let velocities = r.arms.arm_joint_velocities.unwrap();
            let load = r.arms.arm_joint_efforts.unwrap();
            let design = &world.designs[0].arms[0];
            for k in 0..7 {
                let (lo, hi) = arm_limit(design, k);
                assert!((lo..=hi).contains(&r.arms.arm_joints[k]));
                peak[k] = peak[k].max(velocities[k].abs());
                peak_effort[k] = peak_effort[k].max(load[k].abs());
            }
            max_power = max_power.max(r.arms.arm_motor_power_w.unwrap());
            for (arm, tip) in rig.arms.iter().zip([r.arms.arm_tip, r.arms.arm2_tip]) {
                let wrist = &world.bodies[arm.links[5].body];
                let physical = *wrist.position() * (Vector::X * arm.tool);
                assert!(
                    (physical - Vector::from(tip)).length() < 1e-7,
                    "tick {tick}: {physical:?} != {tip:?}"
                );
                assert_eq!(world.arm_body_owner(arm.links[6].body), Some(0));
            }
            if tick == 0 {
                // Finite torque must accelerate the turntable from rest.
                let full = design.rates[0] * DT;
                let slew = design.stowed[0] - r.arms.arm_joints[0];
                assert!(slew > 0. && slew < full);
            }
        }
        let arm = &m.physics.as_ref().unwrap().designs[0].arms[0];
        for k in 0..7 {
            assert!(peak[k] <= arm.rates[k]);
            assert!(peak_effort[k] <= MOTOR[k].amps * K_T * MOTOR[k].ratio * EFFICIENCY + 1e-9);
        }
        assert!(
            peak[6] > 1.,
            "the fingers should report their actual opening rate"
        );
        let r = &m.robots[0];
        assert!(
            (r.arms.arm_joints[1] - 0.47).abs() < 0.005,
            "{:?}",
            r.arms.arm_joints
        );
        assert!(r.arms.arm_joints[6] > 0.95);
        assert!(max_power > 1.);
    }

    #[test]
    fn current_limit_and_back_emf_restrict_available_motor_effort() {
        let actuator = MOTOR[0];
        let (stall, power) = actuator.output(100., 0., 24.);
        assert!((stall - K_T * actuator.ratio * actuator.amps * EFFICIENCY).abs() < 1e-10);
        assert!(power > 0.);
        let (fast, _) = actuator.output(100., 23.5 / (K_T * actuator.ratio), 24.);
        assert!(fast > 0. && fast < stall);
        assert_eq!(actuator.output(100., 0., 0.), (0., 0.));
    }

    #[test]
    fn loading_one_gripper_changes_its_weight_and_electrical_draw() {
        let mut m = arena();
        let world = m.physics.as_mut().unwrap();
        let d = &world.designs[0];
        let r = &mut m.robots[0];
        let rig = world.articulated_arms.get_mut(&0).unwrap();
        let q = [r.arms.arm_joints, r.arms.arm2_joints];
        assert!(rig.base.principal_inertia().min_element() > 0.);
        let mut sample = |r: &mut Robot| {
            rig.drive(
                &world.multibody,
                &mut world.bodies,
                &mut world.colliders,
                r,
                d,
                q,
                0.,
            );
            let total = world.bodies[rig.root].mass()
                + rig
                    .arms
                    .iter()
                    .flat_map(|arm| arm.links)
                    .map(|link| world.bodies[link.body].mass())
                    .sum::<f64>();
            assert!((total - r.chassis.mass_kg).abs() < 1e-8);
            [
                r.arms.arm_joint_efforts.unwrap()[1],
                r.arms.arm2_joint_efforts.unwrap()[1],
                r.arms.arm_motor_power_w.unwrap(),
                r.arms.arm2_motor_power_w.unwrap(),
                r.chassis.mass_kg,
            ]
        };
        let idle = sample(r);
        assert!((idle[4] - d.body.mass_kg).abs() < 1e-8);
        r.arms.unit_pickup = Some(pickup::PickupState {
            stage: "carrying".into(),
            elapsed: 1.,
            phase_elapsed: 0.,
            progress: 1.,
            point: r.arms.arm2_tip,
            direction: [1., 0., 0.],
            held: true,
            arm: 1,
            stall: 0.,
        });
        let loaded = sample(r);
        assert_eq!(loaded[0], idle[0]);
        assert!((loaded[1] - idle[1] - UNIT_KG * GRAVITY).abs() < 1e-7);
        assert!(loaded[3] > idle[3]);
        r.arms.unit_pickup.as_mut().unwrap().stage = "stowing".into();
        let stowing = sample(r);
        assert_eq!(stowing[1], idle[1]);
        assert!((stowing[4] - loaded[4]).abs() < 1e-8);
        r.arms.unit_pickup = None;
        r.arms.carried_units = 1;
        let stored = sample(r);
        assert!((stored[4] - loaded[4]).abs() < 1e-8);
        assert_eq!(stored[1], idle[1]);
        r.weapon.launcher = "fitted".into();
        let fitted = sample(r);
        assert!(
            (fitted[4] - stored[4] - d.launcher.as_ref().unwrap().launcher_module_kg).abs() < 1e-8
        );
        r.power.battery_remaining_wh = 0.;
        assert_eq!(sample(r)[..4], [0.; 4]);
    }

    #[test]
    fn recoil_and_teleport_are_visible_to_the_whole_articulation() {
        let mut m = arena();
        m.advance(&json!({}));
        let world = m.physics.as_mut().unwrap();
        let root = world.handles[0];
        let previous = world.bodies[root].linvel();
        let hit = world.bodies[root].center_of_mass() + Vector::Z * 0.25;
        world.recoil(0, Vector::X * 2., hit);
        let body = &world.bodies[root];
        assert!(body.linvel().x > previous.x + 0.01);
        let index = world.multibody.rigid_body_link(root).unwrap().multibody;
        let velocity = world
            .multibody
            .get_multibody(index)
            .unwrap()
            .generalized_velocity();
        assert_eq!(body.linvel().to_array(), velocity.as_slice()[..3]);
        assert_eq!(body.angvel().to_array(), velocity.as_slice()[3..6]);
        let r = &mut m.robots[0];
        r.vx = 1.2;
        r.vy = 0.;
        r.vz = 0.;
        let rig = &world.articulated_arms[&0];
        world.bodies[root].set_translation(Vector::new(5., 5., 1.), true);
        rig.reset(&mut world.multibody, &mut world.bodies, r);
        for h in world.arm_body_handles(0) {
            assert_eq!(world.bodies[h].linvel(), Vector::new(1.2, 0., 0.));
            assert!(
                (world.bodies[h].translation() - world.bodies[root].translation()).length() < 1.0
            );
        }
        let velocity = world
            .multibody
            .get_multibody(index)
            .unwrap()
            .generalized_velocity();
        assert_eq!(velocity[0], 1.2);
        assert!(velocity.iter().skip(1).all(|v| *v == 0.));
        world.bodies[root].set_linvel(Vector::ZERO, true);
        world.bodies[root].set_translation(Vector::new(4., 4., 1.), true);
        rig.readback(
            &mut world.multibody,
            &mut world.bodies,
            r,
            &world.designs[0],
            true,
        );
        let velocity = world
            .multibody
            .get_multibody(index)
            .unwrap()
            .generalized_velocity();
        assert_eq!(velocity[0], 0.);
        assert!(
            (world.bodies[rig.rescue_wrist()].translation() - world.bodies[root].translation())
                .length()
                < 1.
        );
    }

    #[test]
    fn fingers_can_push_against_a_wall_and_a_cut_motor_cannot_lift() {
        let mut m = arena();
        let r = &mut m.robots[0];
        r.x = 27.61;
        r.y = 5.;
        r.z = height_at(&m.arena, r.x, r.y);
        let cmd = json!({"red":{"1":{"brake":true,"arm":{"joints":[0.,0.45,0.21,0.,0.,0.,1.]}}}});
        let mut contact = false;
        for _ in 0..60 {
            m.advance(&cmd);
            let w = m.physics.as_ref().unwrap();
            contact |= w.narrow.contact_pairs().any(|pair| {
                pair.total_impulse().length() > 1e-6
                    && [pair.collider1, pair.collider2].iter().any(|c| {
                        w.colliders[*c]
                            .parent()
                            .is_some_and(|h| w.arm_body_owner(h) == Some(0))
                    })
            });
            assert!(m.robots[0].arms.arm_tip[0] < 28.02);
        }
        assert!(
            contact,
            "the commanded fingers should collide with the boundary"
        );
        let height = m.robots[0].arms.arm_joints[1];
        m.robots[0].power.power_cutoff_until = 100.;
        for _ in 0..12 {
            m.advance(&cmd);
        }
        let r = &m.robots[0];
        assert_eq!(r.arms.arm_motor_power_w, Some(0.));
        assert!(
            r.arms.arm_joints[1] < height - 0.01,
            "{height} -> {:?}",
            r.arms.arm_joints
        );
    }
}
