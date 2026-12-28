//! Physical hardware: SI units, Z-up, six fixed 120 Hz substeps per game tick.
use super::*;
use crate::hardware::{ArmSpec, Catalog, Chassis, Hardware};
use crate::robot_geometry::{self, CollisionShape, Primitive};
use std::sync::Arc;
pub(crate) mod serial_legs;
use rapier3d::glamx::{EulerRot, Vec3Swizzles};
use rapier3d::prelude::*;

mod arms;

pub const PHYSICS_DT: f64 = 1.0 / 120.0;
/// Step climb: how long the hull is carried onto the tread, and the pause before the next step of
/// a flight. The carry is longer than the leg stroke because a chassis pressed against the face
/// needs the whole body translated over the lip, not just unweighted.
const CLIMB_CARRY_S: f64 = 1.30;
/// A finished climb must settle before the next one may start: retracting the legs onto the tread
/// briefly drops the hull, and re-probing during that drop made the chassis twitch.
const CLIMB_COOLDOWN_S: f64 = 0.35;
/// The carry is a velocity servo on the hull: it rises just past the tread, then moves forward at a
/// walking pace. The gains stay low enough that the lift cannot launch the chassis — a hard lift
/// over the lip rolled it over its nose.
const CLIMB_RISE_MPS: f64 = 0.6;
const CLIMB_FORWARD_MPS: f64 = 1.1;
const CLIMB_SERVO_GAIN: f64 = 0.6;
const CLIMB_SERVO_LIMIT: f64 = 5.0;
/// Upright assist while the hull is carried over a lip: N·m per kg per radian of tilt and per
/// rad/s of pitch/roll rate. The carry pulls on the centre of mass while the wheels still touch
/// the step face, which would otherwise pitch the chassis over its nose.
const CLIMB_UPRIGHT_GAIN: f64 = 10.0;
const CLIMB_UPRIGHT_DAMP: f64 = 1.0;
/// Fraction of the supercapacitor's stored energy that never reaches the motors (DC-DC and
/// wiring losses). The capacitor must therefore drain 1/(1-LOSS) of the useful boost.
const SUPERCAP_LOSS: f64 = 0.40;

/// The source formats use Z for a primitive's long axis. Rapier cylinders
/// use Y. Capsules are expressed by endpoints to avoid another conversion.
impl CollisionShape {
    fn rapier(&self) -> (Pose, SharedShape) {
        let [w, x, y, z] = self.quat;
        let mut pose = Pose::from_parts(
            Vector::from(self.pos),
            Rotation::from_array([x, y, z, w]).normalize(),
        );
        let shape = match self.primitive {
            Primitive::Cuboid {
                half_extents: [a, b, c],
            } => SharedShape::cuboid(a, b, c),
            Primitive::RoundCuboid {
                half_extents: [a, b, c],
                radius,
            } => SharedShape::round_cuboid(a, b, c, radius),
            Primitive::Sphere { radius } => SharedShape::ball(radius),
            Primitive::Cylinder {
                half_length,
                radius,
            } => {
                pose.rotation *= Rotation::from_axis_angle(Vector::X, std::f64::consts::FRAC_PI_2);
                SharedShape::cylinder(half_length, radius)
            }
            Primitive::Capsule {
                radius,
                half_length: Some(h),
                ..
            } => SharedShape::capsule(-Vector::Z * h, Vector::Z * h, radius),
            Primitive::Capsule {
                radius,
                from: Some(a),
                to: Some(b),
                ..
            } => SharedShape::capsule(Vector::from(a), Vector::from(b), radius),
            _ => unreachable!("hardware validated the capsule before world creation"),
        };
        (pose, shape)
    }
}

/// Resolve static primitives once. Moving parts stay in the chassis compound.
struct HullTemplate {
    parts: Vec<(Pose, SharedShape)>,
    gimbals: Vec<usize>,
}

impl HullTemplate {
    fn new(d: &Hardware) -> Self {
        use robot_geometry::BaseHull;
        let fallback;
        let specs = if let Some(specs) = &d.body.hull_shapes {
            specs
        } else {
            let muzzle = d.turret.muzzle_z_m;
            let base = if let Some(hangar) = &d.hangar {
                BaseHull::Hangar {
                    pad: hangar.dock_pad_m,
                }
            } else if let Some(flight) = &d.flight {
                BaseHull::Flight {
                    rotors: flight.rotor_count,
                    guard: flight.guard_center_z_m,
                    radius: flight.guard_radius_m,
                    skid: flight.landing_skid_half_track_m,
                }
            } else if let Some(legs) = &d.legs {
                BaseHull::Legs {
                    hip: legs.hip_height_m,
                    muzzle,
                }
            } else {
                BaseHull::Wheels {
                    clearance: d.body.ground_clearance_m
                        + d.suspension.suspension_static_compression_m
                        + 0.012,
                    muzzle,
                    telescope: d.telescope.is_some(),
                    crouch: d.turret.crouched_muzzle_z_m.is_some(),
                    engineer: d.role == "engineer",
                }
            };
            let mut shapes = robot_geometry::legacy_hull(d.body.chassis_size_m, base);
            shapes.extend(
                d.arms
                    .iter()
                    .map(|arm| robot_geometry::mast(arm.base_m, arm.mast_half_size_m)),
            );
            fallback = shapes;
            &fallback
        };
        Self {
            parts: specs.iter().map(CollisionShape::rapier).collect(),
            gimbals: specs
                .iter()
                .enumerate()
                .filter_map(|(i, p)| p.follow_muzzle.then_some(i))
                .collect(),
        }
    }

    fn raised(&self, d: &Hardware, crouched: bool, muzzle: f64) -> ColliderBuilder {
        let mut parts = self.parts.clone();
        // Changing the height relative to the nominal pose preserves the
        // exact legacy operand order for a gimbal at the default offset.
        for &i in &self.gimbals {
            let z = &mut parts[i].0.translation.z;
            let nominal = d.turret.muzzle_z_m;
            if d.telescope.is_some() {
                *z = muzzle + 0.005 + (*z - (nominal + 0.005));
            } else if crouched {
                let h = d.turret.crouched_muzzle_z_m.unwrap_or(muzzle) + 0.02;
                *z = h - 0.07 + (*z - (nominal.max(0.4) - 0.07));
            }
        }
        // The 20 mm roof of the far tunnel can otherwise pass between the
        // chassis and the raised gun. Model the central support tube and yaw
        // bearing, not a full-width wall. The same geometry is used when
        // testing a proposed extension under a roof.
        if d.flight.is_none() && d.turret.muzzle_reach_m > 0.0 {
            let deck = d.body.ground_clearance_m
                + d.suspension.suspension_static_compression_m
                + 0.012
                + d.body.chassis_size_m[2];
            let pivot = if crouched {
                d.turret.crouched_muzzle_z_m.unwrap_or(muzzle)
            } else {
                muzzle
            };
            // The bearing overlaps the bottom of the gimbal box. At full
            // retraction the column is completely inside the existing hull.
            let top = pivot - 0.050;
            if top > deck {
                let half = (top - deck) * 0.5;
                parts.push((
                    Pose::translation(0.0, 0.0, deck + half),
                    SharedShape::cuboid(0.024, 0.024, half),
                ));
            }
        }
        ColliderBuilder::compound(parts)
    }

    fn legged(&self, d: &Hardware, legs: [f64; 2], swings: [f64; 2]) -> ColliderBuilder {
        let hip = d.legs().hip_height_m;
        let mut shapes = Vec::with_capacity(self.parts.len() + 2);
        shapes.extend(self.parts.iter().cloned());
        // Leave room for the suspension to carry the tyre. Serial motors
        // can advance the axle by 33 mm in one substep of a jump. Keep the
        // collision sphere close to the tread to catch the edge early.
        let radius = d.drive.wheel_radius_m * if d.serial().is_some() { 0.8 } else { 0.6 };
        for (side, leg, swing) in [(-1.0, legs[0], swings[0]), (1.0, legs[1], swings[1])] {
            let y = side * d.drive.track_m / 2.0;
            shapes.push((
                if swing == 0.0 {
                    Pose::translation(0.0, y, hip - leg)
                } else {
                    Pose::translation(-leg * libm::sin(swing), y, hip - leg * libm::cos(swing))
                },
                SharedShape::ball(radius),
            ));
        }
        ColliderBuilder::compound(shapes)
    }
}

fn q(r: &Robot) -> Rotation {
    Rotation::from_array(r.quaternion).normalize()
}

pub(super) fn arm_direction(r: &Robot) -> [f64; 3] {
    arm_direction_for(r, false)
}

pub(super) fn arm_direction_for(r: &Robot, secondary: bool) -> [f64; 3] {
    let joints = if secondary {
        &r.arms.arm2_joints
    } else {
        &r.arms.arm_joints
    };
    let yaw = joints[0] + joints[3];
    let pitch = joints[4];
    let v = q(r)
        * Vector::new(
            libm::cos(yaw) * libm::cos(pitch),
            libm::sin(yaw) * libm::cos(pitch),
            -libm::sin(pitch),
        );
    [v.x, v.y, v.z]
}

/// A legged hull resting on a ledge with short legs has no tyre load, so no drive. After this
/// long at rest the legs extend, and they stay out long enough to drive clear of the ledge.
const BEACHED_AFTER_S: f64 = 0.2;
const BEACHED_REACH_S: f64 = 0.5;
/// A serial leg reaches for the ground on the way down from a jump and keeps that stroke for this
/// long after touchdown. A flight that never finds the ground gives up after the limit.
const LANDING_HOLD_S: f64 = 0.15;
const LANDING_LIMIT_S: f64 = 1.0;

/// Runtime controller state. The configuration is shared, but each instance
/// owns its own leg command, motor encoders and manoeuvre timers.
struct LegController {
    /// Wheel-legged leg command and jump timing.
    leg_cmd: f64,
    serial_drive: Option<serial_legs::Drive>,
    jump_until: f64,
    jump_ready: f64,
    jump_strength: f64,
    tuck_until: f64,
    /// Landing from a jump: when the legs return to the commanded height, and whether a tyre has
    /// already met the ground.
    land_until: f64,
    touched_down: bool,
    /// Step climb: until when the hull is carried onto the tread, when the next step may be
    /// attempted, and the rise the current climb is mounting.
    climb_push_until: f64,
    climb_ready: f64,
    climb_rise: f64,
    /// Body height the current climb has to reach before it carries the hull forward.
    climb_target_z: f64,
    /// Height of the tread the current climb is mounting.
    climb_tread_z: f64,
    /// Since when the hull has rested on an edge with both tyres off the ground, and until
    /// when the legs reach past the commanded height to find it again.
    beached_since: f64,
    reach_until: f64,
    /// Serial-leg hip angle (see `WheelLegState::hip_angle`) and self-righting state: when the robot
    /// was first seen upset, whether it is righting, since when, and the hip angle it ends
    /// on (decided once the floor lies in the legs' plane).
    hip_angle: f64,
    upset_since: f64,
    righting: bool,
    righting_since: f64,
    right_goal: Option<f64>,
    /// +1 rolls the body the short way back into the legs' plane; a failed attempt (body
    /// braced against a step, say) flips it so the next one rolls over the other side.
    roll_sign: f64,
}

impl LegController {
    fn new(d: &Hardware) -> Self {
        Self {
            leg_cmd: d.legs.as_ref().map_or(0., |l| l.leg_nominal_m),
            serial_drive: d.serial().map(|_| serial_legs::Drive::new(d)),
            jump_until: -1.,
            jump_ready: 0.,
            jump_strength: 0.,
            tuck_until: 0.,
            land_until: 0.,
            touched_down: false,
            climb_push_until: -1.,
            climb_ready: 0.,
            climb_rise: 0.,
            climb_target_z: 0.,
            climb_tread_z: 0.,
            beached_since: -1.,
            reach_until: -1.,
            hip_angle: 0.,
            upset_since: -1.,
            righting: false,
            righting_since: 0.,
            right_goal: None,
            roll_sign: 1.,
        }
    }
}

pub struct PhysicsWorld {
    pipeline: PhysicsPipeline,
    parameters: IntegrationParameters,
    islands: IslandManager,
    broad: BroadPhaseBvh,
    narrow: NarrowPhase,
    pub bodies: RigidBodySet,
    pub colliders: ColliderSet,
    joints: ImpulseJointSet,
    articulated_arms: BTreeMap<usize, arms::ArticulatedArms>,
    multibody: MultibodyJointSet,
    ccd: CCDSolver,
    soft_bodies: SoftBodySet,
    base_covers: Vec<(String, ColliderHandle, usize)>,
    handles: Vec<RigidBodyHandle>,
    hulls: Vec<ColliderHandle>,
    hull_templates: Vec<HullTemplate>,
    carriers: Vec<Option<RigidBodyHandle>>,
    designs: Vec<Arc<Hardware>>,
    last: Vec<[f64; 3]>,
    /// Footprints (x0, y0, x1, y1) of humped road sections, where tyres need their radius.
    hump_areas: Vec<[f64; 4]>,
    last_alive: Vec<bool>,
    impacts: BTreeMap<usize, Value>,
    grasps: Vec<Option<(usize, Vector)>>,
    /// Robot each engineer has gripped since it was last righted.
    rescuing: Vec<Option<usize>>,
    arm_events: Vec<Value>,
    leg_controls: Vec<LegController>,
    /// Rules season of the field (2027 drops chassis energy and adds aerial systems).
    season: u32,
    /// 2027 aerial robots, per robot index (empty unless that robot is a hangar).
    drone_bodies: Vec<Vec<RigidBodyHandle>>,
}

/// What an engineer's arm is doing this tick; the engine derives it from rules state.
#[derive(Clone, Default)]
pub struct ArmGoal {
    pub mode: String,
    pub point: Option<[f64; 3]>,
    pub dir: Option<[f64; 3]>,
    pub roll: f64,
    pub grip: f64,
    pub target: Option<usize>,
    /// Direct joint targets (manual mode), clamped to the hardware limits.
    pub joints: Option<[f64; 7]>,
    /// Point and direction are in the robot frame instead of the world frame.
    pub local: bool,
    pub secondary: Option<Box<ArmGoal>>,
}

pub(crate) fn limit_arm_workspace(arm: &ArmSpec, mut joints: [f64; 7]) -> [f64; 7] {
    if let Some(half) = arm.workspace_half_m {
        let base = Vector::from(arm.base_m);
        let yaw = joints[0] + joints[3];
        let tool = Vector::new(
            libm::cos(yaw) * libm::cos(joints[4]),
            libm::sin(yaw) * libm::cos(joints[4]),
            0.0,
        ) * arm.tool_length_m;
        let direction = [libm::cos(joints[0]), libm::sin(joints[0])];
        let mut maximum = arm_limit(arm, 2).1;
        for k in 0..2 {
            let component = direction[k];
            if component.abs() > 1e-8 {
                maximum = maximum.min(
                    ((if component > 0.0 { half } else { -half }) - base[k] - tool[k]) / component,
                );
            }
        }
        joints[2] = joints[2].min(maximum.max(arm_limit(arm, 2).0));
    }
    joints
}

// Mining a unit and feeding a core are deliberate, slow arm jobs: the tool has to line up on a
// dispenser mouth or a socket, so the joints run at half the manual rate and the sequence takes
// twice as long as it did at its original speed. Manual control and a rescue grip keep full rate —
// those are the pilot's own hands.
const INTERACTION_ARM_RATE_SCALE: f64 = 0.375;

// The socket moves in 10 Hz increments. Approach each new setpoint over
// one command period to avoid a high-acceleration kick at the tool tip.
fn arm_tracking_horizon(mode: &str) -> f64 {
    if mode == "assembly" {
        2. * DT
    } else {
        PHYSICS_DT
    }
}

fn arm_rate_scale(mode: &str) -> f64 {
    if matches!(mode, "pick" | "assembly") {
        INTERACTION_ARM_RATE_SCALE
    } else {
        1.0
    }
}

#[cfg(test)]
mod arm_rate_tests {
    use super::arm_rate_scale;

    #[test]
    fn pickup_and_assembly_run_at_half_the_manual_joint_rate() {
        assert_eq!(arm_rate_scale("pick"), 0.375);
        assert_eq!(arm_rate_scale("assembly"), 0.375);
        assert_eq!(arm_rate_scale("manual"), 1.0);
        assert_eq!(arm_rate_scale("rescue"), 1.0);
    }
}

fn arm_limit(arm: &ArmSpec, k: usize) -> (f64, f64) {
    let [lo, hi] = arm.limits[k];
    (lo, hi)
}
pub fn arm_points(arm: &ArmSpec, q: &[f64; 7]) -> [Vector; 4] {
    let base = Vector::from(arm.base_m);
    let (c, s) = (libm::cos(q[0]), libm::sin(q[0]));
    let shoulder = Vector::new(base.x, base.y, arm.shoulder_rest_z_m + q[1]);
    let wrist = shoulder + Vector::new(c * q[2], s * q[2], 0.0);
    let tail = shoulder - Vector::new(c, s, 0.0) * arm.boom_tail_m;
    let yaw = q[0] + q[3];
    let tool = Vector::new(
        libm::cos(yaw) * libm::cos(q[4]),
        libm::sin(yaw) * libm::cos(q[4]),
        -libm::sin(q[4]),
    );
    [tail, shoulder, wrist, wrist + tool * arm.tool_length_m]
}
/// Joint targets that put the tool tip at `tip` pointing along `dir` (robot frame).
pub fn arm_ik(arm: &ArmSpec, tip: Vector, dir: Vector, roll: f64, grip: f64) -> [f64; 7] {
    let d = if dir.length() > 1e-9 {
        dir.normalize()
    } else {
        Vector::new(1.0, 0.0, 0.0)
    };
    let base = Vector::from(arm.base_m);
    let wrist = tip - d * arm.tool_length_m;
    let (x, y) = (wrist.x - base.x, wrist.y - base.y);
    let slew = if libm::hypot(x, y) > 1e-6 {
        libm::atan2(y, x)
    } else {
        0.0
    };
    let horizontal = libm::hypot(d.x, d.y);
    let heading = if horizontal > 1e-3 {
        libm::atan2(d.y, d.x)
    } else {
        slew
    };
    let wrap = |a: f64| {
        (a + std::f64::consts::PI).rem_euclid(std::f64::consts::TAU) - std::f64::consts::PI
    };
    let q = [
        slew,
        wrist.z - arm.shoulder_rest_z_m,
        libm::hypot(x, y),
        wrap(heading - slew),
        libm::atan2(-d.z, horizontal),
        wrap(roll),
        grip,
    ];
    std::array::from_fn(|k| {
        let (lo, hi) = arm_limit(arm, k);
        q[k].clamp(lo, hi)
    })
}

impl PhysicsWorld {
    pub fn new(arena: &Arena, robots: &[Robot], designs: &Catalog) -> Self {
        let mut world = Self {
            pipeline: PhysicsPipeline::new(),
            parameters: IntegrationParameters {
                dt: PHYSICS_DT,
                // Arena contact tolerances were tuned in metres against 0.26.
                // In 0.36 the prediction margin alone would go from 2 to 20 mm.
                normalized_allowed_linear_error: 0.001,
                normalized_max_corrective_velocity: 10.0,
                normalized_prediction_distance: 0.002,
                contact_softness: SpringCoefficients::new(30.0, 5.0),
                static_contact_softness: SpringCoefficients::new(30.0, 5.0),
                num_internal_stabilization_iterations: 2,
                friction_model: FrictionModel::Coulomb,
                friction_in_bias_pass: true,
                contact_clustering: false,
                contact_recycling: false,
                max_ccd_substeps: 1,
                ..Default::default()
            },
            islands: IslandManager::new(),
            broad: BroadPhaseBvh::new(),
            narrow: NarrowPhase::new(),
            bodies: RigidBodySet::new(),
            colliders: ColliderSet::new(),
            joints: ImpulseJointSet::new(),
            articulated_arms: BTreeMap::new(),
            multibody: MultibodyJointSet::new(),
            ccd: CCDSolver::new(),
            soft_bodies: SoftBodySet::new(),
            base_covers: Vec::new(),
            handles: Vec::new(),
            hulls: Vec::new(),
            hull_templates: Vec::new(),
            carriers: Vec::new(),
            designs: Vec::new(),
            last: Vec::new(),
            hump_areas: Vec::new(),
            last_alive: Vec::new(),
            impacts: BTreeMap::new(),
            grasps: Vec::new(),
            rescuing: Vec::new(),
            arm_events: Vec::new(),
            leg_controls: Vec::with_capacity(robots.len()),
            season: arena.season.parse().unwrap_or(2026),
            drone_bodies: Vec::new(),
        };
        // Each half of the court is a single continuous slope.
        for (a, b) in [(0.0, 7.5), (7.5, 15.0)] {
            world.prism(
                &[[0.0, a], [28.0, a], [28.0, b], [0.0, b]],
                &[0.0; 4],
                -0.1,
                arena,
            );
        }
        for t in &arena.terrain {
            let points = if t.polygon.is_empty() {
                vec![
                    [t.x, t.y],
                    [t.x + t.w, t.y],
                    [t.x + t.w, t.y + t.h],
                    [t.x, t.y + t.h],
                ]
            } else {
                t.polygon.clone()
            };
            if t.kind == "bumps" {
                world.humps(t, arena);
                world.hump_areas.push([t.x, t.y, t.x + t.w, t.y + t.h]);
            } else if t.edge_ramp_m > 0.0 {
                let inner = ramp_inset(&points, t.edge_ramp_m, arena.season == "2027");
                world.prism(
                    &inner,
                    &vec![t.elevation; inner.len()],
                    t.base_elevation,
                    arena,
                );
                for i in 0..points.len() {
                    let next = (i + 1) % points.len();
                    world.prism(
                        &[points[i], points[next], inner[next], inner[i]],
                        &[t.base_elevation, t.base_elevation, t.elevation, t.elevation],
                        t.base_elevation - 0.01,
                        arena,
                    );
                }
            } else {
                let z: Vec<f64> = points
                    .iter()
                    .map(|p| terrain_elevation(t, p[0], p[1]))
                    .collect();
                world.prism(&points, &z, -0.02, arena);
            }
        }
        for w in &arena.obstacles {
            // Navigation still exposes named edges. Their sloped collider is
            // already in the terrain, including the mitres between runs.
            if w.kind == "terrain_edge" {
                continue;
            }
            let collider = ColliderBuilder::cuboid(w.w / 2.0, w.h / 2.0, w.height / 2.0)
                .translation(Vector::new(
                    w.x + w.w / 2.0,
                    w.y + w.h / 2.0,
                    w.bottom + w.height / 2.0,
                ))
                .rotation(Vector::new(0.0, 0.0, w.rotation))
                .friction(0.75)
                .build();
            world.colliders.insert(collider);
        }
        for (x, y, w, h) in [
            (-0.04, 7.5, 0.08, 15.0),
            (28.04, 7.5, 0.08, 15.0),
            (14.0, -0.04, 28.0, 0.08),
            (14.0, 15.04, 28.0, 0.08),
        ] {
            world.colliders.insert(
                ColliderBuilder::cuboid(w / 2.0, h / 2.0, 1.25)
                    .translation(Vector::new(x, y, 1.15))
                    .friction(0.5)
                    .build(),
            );
        }
        for (map, height, radius, datum) in [
            (&arena.bases, 0.913, 0.16, 0.0),
            (&arena.outposts, 1.23, 0.09, arena.outpost_plinth_m),
        ] {
            for p in map.values() {
                let z = height_at(arena, p[0], p[1]) - datum;
                world.colliders.insert(
                    ColliderBuilder::cylinder(height / 2.0, radius)
                        .rotation(Vector::new(std::f64::consts::FRAC_PI_2, 0.0, 0.0))
                        .translation(Vector::new(p[0], p[1], z + height / 2.0))
                        .build(),
                );
            }
        }
        for (team, p) in &arena.bases {
            let z = height_at(arena, p[0], p[1]);
            for (index, w) in
                structures::cover_geometry(p[0], p[1], z, 0.0, structures::base_yaw(team))
                    .iter()
                    .enumerate()
            {
                let handle = world.colliders.insert(
                    ColliderBuilder::cuboid(w.w / 2.0, w.h / 2.0, w.height / 2.0)
                        .translation(Vector::new(
                            w.x + w.w / 2.0,
                            w.y + w.h / 2.0,
                            w.bottom + w.height / 2.0,
                        ))
                        .rotation(Vector::new(0.0, 0.0, w.rotation))
                        .build(),
                );
                world.base_covers.push((team.clone(), handle, index));
            }
        }
        // Robot and joint insertion order is stable and identical on every replay.
        for r in robots {
            let d = Arc::clone(&designs[&r.design_slot()]);
            world.leg_controls.push(LegController::new(&d));
            world.hull_templates.push(HullTemplate::new(&d));
            let template = world.hull_templates.last().unwrap();
            let mass = d.body.mass_kg;
            let com = Vector::from(d.body.com_m);
            let inertia = Vector::from(d.body.inertia_kgm2);
            if let Some(hangar) = &d.hangar {
                // A 2027 hangar sits fixed on its platform; its aerial robots fly as their own bodies.
                let handle = world.bodies.insert(
                    RigidBodyBuilder::fixed()
                        .translation(Vector::new(r.x, r.y, r.z))
                        .rotation(Vector::new(0.0, 0.0, r.heading))
                        .build(),
                );
                let hull = world.colliders.insert_with_parent(
                    ColliderBuilder::compound(template.parts.clone())
                        .friction(0.6)
                        .build(),
                    handle,
                    &mut world.bodies,
                );
                let drone = &hangar.drone;
                let bodies = r
                    .aerial
                    .drones
                    .iter()
                    .map(|dr| {
                        let body = world.bodies.insert(
                            RigidBodyBuilder::kinematic_position_based()
                                .translation(Vector::new(dr.x, dr.y, dr.z))
                                .lock_rotations()
                                .ccd_enabled(true)
                                .can_sleep(false)
                                .linear_damping(0.05)
                                .additional_mass_properties(MassProperties::new(
                                    Vector::new(0.0, 0.0, 0.0),
                                    drone.mass_kg,
                                    Vector::new(1e-4, 1e-4, 1e-4),
                                ))
                                .build(),
                        );
                        // Guard footprint and vertical thickness are very different.
                        world.colliders.insert_with_parent(
                            ColliderBuilder::cylinder(drone.height_m / 2., drone.radius_m)
                                .rotation(Vector::new(std::f64::consts::FRAC_PI_2, 0., 0.))
                                .density(0.0)
                                .friction(0.4)
                                .restitution(0.35)
                                .build(),
                            body,
                            &mut world.bodies,
                        );
                        body
                    })
                    .collect();
                world.handles.push(handle);
                world.hulls.push(hull);
                world.carriers.push(None);
                world.designs.push(d);
                world.last.push([r.x, r.y, r.z]);
                world.last_alive.push(r.alive);
                world.grasps.push(None);
                world.rescuing.push(None);
                world.drone_bodies.push(bodies);
                continue;
            }
            let body = RigidBodyBuilder::dynamic()
                // The existing balance and spin controllers supply their own torques.
                .gyroscopic_forces_enabled(false)
                .allow_fast_rotation(true)
                .translation(Vector::new(r.x, r.y, r.z))
                .rotation(Vector::new(0.0, 0.0, r.heading))
                .additional_mass_properties(MassProperties::new(com, mass, inertia))
                .ccd_enabled(true)
                .can_sleep(false)
                .angular_damping(0.8)
                .build();
            let handle = world.bodies.insert(body);
            let legs = (d.legs.is_some()).then(|| {
                if d.serial().is_some() {
                    r.wheel_legs.legs
                } else {
                    [d.legs().leg_nominal_m; 2]
                }
            });
            let builder = match legs {
                Some(legs) => template.legged(&d, legs, [0.; 2]),
                None => template.raised(&d, r.chassis.crouched, r.weapon.muzzle_height_m),
            };
            let hull = world.colliders.insert_with_parent(
                builder
                    .density(0.0)
                    .friction(0.55)
                    .restitution(d.body.contact_restitution)
                    .build(),
                handle,
                &mut world.bodies,
            );
            let carrier = if let Some(flight) = &d.flight {
                let lane = &arena.flight_lanes[&r.team];
                let rail = world.bodies.insert(
                    RigidBodyBuilder::kinematic_position_based()
                        .translation(Vector::new(r.x, lane.center_y, 3.9))
                        .build(),
                );
                let joint = RopeJointBuilder::new(2.4)
                    .local_anchor2(Vector::new(0.0, 0.0, flight.mast_top_z_m))
                    .contacts_enabled(false);
                world.joints.insert(rail, handle, joint, true);
                Some(rail)
            } else {
                None
            };
            world.handles.push(handle);
            world.hulls.push(hull);
            world.carriers.push(carrier);
            world.designs.push(d);
            world.last.push([r.x, r.y, r.z]);
            world.last_alive.push(r.alive);
            world.grasps.push(None);
            world.rescuing.push(None);
            world.drone_bodies.push(Vec::new());
        }
        for (i, r) in robots.iter().enumerate() {
            if !world.designs[i].arms.is_empty() {
                let drives = arms::ArticulatedArms::install(&mut world, i, r);
                world.articulated_arms.insert(i, drives);
            }
        }
        // The first observation and suspension probes happen before step().
        // QueryPipeline now borrows the same BVH used by the physics pipeline.
        for (handle, collider) in world.colliders.iter() {
            world.broad.set_aabb(
                &world.parameters,
                handle,
                collider.compute_broad_phase_aabb(&world.parameters, &world.bodies),
            );
        }
        world
    }

    // Spawn and training resets may place a chassis at different headings.
    // Even the tick-zero observation must use the actual world-space wrists.
    pub(super) fn initial_tool_tips(&self, robots: &mut [Robot]) {
        for (&i, arms) in &self.articulated_arms {
            arms.tool_tips(&self.bodies, &mut robots[i]);
        }
    }

    fn queries<'a>(&'a self, filter: QueryFilter<'a>) -> QueryPipeline<'a> {
        self.broad.as_query_pipeline(
            self.narrow.query_dispatcher(),
            &self.bodies,
            &self.colliders,
            filter,
        )
    }

    fn prism(&mut self, points: &[[f64; 2]], heights: &[f64], bottom: f64, arena: &Arena) {
        let (vertices, indices) = terrain_slab(points, heights, bottom, arena);
        // A joint can move the wheel centre through a face as the compound
        // hull changes shape. Reject back-face contacts on ledges as well as
        // the court, or the collision solver pins the wheel under the tread
        // while the suspension is pushing it up.
        self.colliders.insert(
            ColliderBuilder::trimesh_with_flags(
                vertices,
                indices,
                TriMeshFlags::FIX_INTERNAL_EDGES,
            )
            .expect("valid field mesh")
            .friction(0.8)
            .restitution(0.02)
            .build(),
        );
    }

    /// One continuous mesh for a humped road section (top and both long sides down to its
    /// base), so neither wheels nor bodies catch on seams between strips.
    fn humps(&mut self, t: &Terrain, arena: &Arena) {
        let floor =
            |y: f64| y.min(arena.height - y) * libm::tan(arena.floor_slope_deg.to_radians());
        let count = (t.w / t.bump_pitch * 16.0).round().max(1.0) as usize;
        let (y0, y1) = (t.y, t.y + t.h);
        let mut vertices = Vec::new();
        for i in 0..=count {
            let x = t.x + t.w * i as f64 / count as f64;
            for y in [y0, y1] {
                vertices.push(Vector::new(x, y, floor(y) + terrain_elevation(t, x, y)));
            }
            for y in [y0, y1] {
                vertices.push(Vector::new(x, y, floor(y) + t.base_elevation));
            }
        }
        let mut indices = Vec::new();
        for i in 0..count as u32 {
            let (a, b) = (4 * i, 4 * i + 4);
            // Top (x0 y0, x1 y0, x1 y1, x0 y1), then the y0 and y1 sides.
            indices.push([a, b, b + 1]);
            indices.push([a, b + 1, a + 1]);
            indices.push([a + 2, b + 2, b]);
            indices.push([a + 2, b, a]);
            indices.push([a + 1, b + 1, b + 3]);
            indices.push([a + 1, b + 3, a + 3]);
        }
        self.colliders.insert(
            ColliderBuilder::trimesh_with_flags(
                vertices,
                indices,
                TriMeshFlags::FIX_INTERNAL_EDGES,
            )
            .expect("valid hump mesh")
            .friction(0.8)
            .restitution(0.02)
            .build(),
        );
    }

    /// Ground contact of one wheel, as (suspension length, contact point, ground normal).
    /// A probe below the hub suffices on steps and slopes, which are larger than any tyre.
    /// Over road bumps, smaller than the tyre, it is a circle in its rolling plane probed by
    /// rays fanned across its lower arc, so it rolls over the humps instead of dropping into
    /// the hollows like a point. The first contact sets the length.
    fn wheel_contact(
        &self,
        anchor: Vector,
        axle: Rotation,
        radius: f64,
        travel: f64,
    ) -> Option<(f64, Vector, Vector)> {
        let down = axle * Vector::new(0.0, 0.0, -1.0);
        let roll = axle * Vector::new(1.0, 0.0, 0.0);
        let mut best: Option<(f64, Vector, Vector)> = None;
        let reach = radius + 0.05;
        let humped = self.hump_areas.iter().any(|a| {
            anchor.x > a[0] - reach
                && anchor.x < a[2] + reach
                && anchor.y > a[1] - reach
                && anchor.y < a[3] + reach
        });
        let fan = if humped { 4 } else { 0 };
        for k in -fan..=fan {
            let angle = k as f64 * 16f64.to_radians();
            let (offset, depth) = (radius * libm::sin(angle), radius * libm::cos(angle));
            let ray = Ray::new(anchor + roll * offset, down);
            if let Some((_, hit)) = self
                .queries(QueryFilter::only_fixed())
                .cast_ray_and_get_normal(&ray, travel + depth, true)
            {
                let length = (hit.time_of_impact - depth).max(0.0);
                if best.is_none_or(|b| length < b.0) {
                    best = Some((length, ray.point_at(hit.time_of_impact), hit.normal));
                }
            }
        }
        best
    }

    pub fn step(
        &mut self,
        arena: &Arena,
        robots: &mut [Robot],
        actions: &[Action],
        goals: &[ArmGoal],
        now: f64,
    ) {
        // Engineer index, rescued robot, grasp point and gripper tip (world frame).
        let mut rescue_forces: Vec<(usize, usize, Vector, Vector)> = Vec::new();
        let mut grasps = arms::GripContacts::default();
        let ids: Vec<String> = robots.iter().map(|r| r.id.clone()).collect();
        for i in 0..robots.len() {
            if self.designs[i].hangar.is_some() {
                self.drive_drones(i, arena, &mut robots[i], &actions[i].drones, now);
                continue;
            }
            let r = &mut robots[i];
            let d = &self.designs[i];
            let h = self.handles[i];
            // Rule-driven respawns and developer fixtures are explicit teleports.
            if Vector::new(
                r.x - self.last[i][0],
                r.y - self.last[i][1],
                r.z - self.last[i][2],
            )
            .length()
                > 1e-7
                || (!self.last_alive[i] && r.alive)
            {
                self.bodies[h]
                    .set_position(Pose::from_parts(Vector::new(r.x, r.y, r.z), q(r)), true);
                self.bodies[h].set_linvel(Vector::new(r.vx, r.vy, r.vz), true);
                self.bodies[h].set_angvel(Vector::ZERO, true);
                if let Some(arms) = self.articulated_arms.get_mut(&i) {
                    arms.reset(&mut self.multibody, &mut self.bodies, r);
                }
                self.leg_controls[i] = LegController::new(d);
            }
            self.last_alive[i] = r.alive;
            self.bodies[h].reset_forces(true);
            self.bodies[h].reset_torques(true);
            let pose = *self.bodies[h].position();
            let velocity = self.bodies[h].linvel();
            let angular = self.bodies[h].angvel();
            let a = &actions[i];
            let previous_gun = (r.aim - r.heading, r.pitch);
            let world_yaw = a.aim.unwrap_or(r.aim);
            let desired = Vector::new(
                libm::cos(world_yaw) * libm::cos(a.pitch),
                libm::sin(world_yaw) * libm::cos(a.pitch),
                libm::sin(a.pitch),
            );
            let local = pose.rotation.inverse() * desired;
            let local_yaw = libm::atan2(local.y, local.x);
            // The mount's own elevation stops: the 2027 heavy lifts its launcher to a steep lob angle,
            // so the clamp has to come from the design instead of a fixed 45°.
            let (pitch_lo, pitch_hi) = {
                let stops = d.turret.pitch_limits_rad;
                (stops[0], stops[1])
            };
            let local_pitch =
                libm::atan2(local.z, libm::hypot(local.x, local.y)).clamp(pitch_lo, pitch_hi);
            r.aim = r.heading
                + turn(
                    r.aim - r.heading,
                    local_yaw,
                    d.turret.turret_yaw_rate_rad_s * PHYSICS_DT,
                );
            r.pitch = approach(
                r.pitch,
                local_pitch,
                d.turret.turret_pitch_rate_rad_s * PHYSICS_DT,
            );
            interlocks::guard_aim(d, r, previous_gun);
            r.weapon.cooldown = (r.weapon.cooldown - PHYSICS_DT).max(0.0);
            if !d.arms.is_empty() {
                let goal = &goals[i];
                let mut references = [[0.; 7]; 2];
                for (side, reference) in references.iter_mut().enumerate().take(d.arms.len()) {
                    let secondary = side == 1;
                    let arm = &d.arms[usize::from(secondary)];
                    let goal = if secondary {
                        goal.secondary.as_deref().expect("secondary arm goal")
                    } else {
                        goal
                    };
                    let mode = if !r.alive || goal.mode.is_empty() {
                        "stow"
                    } else {
                        goal.mode.as_str()
                    };
                    let mut target = arm.stowed;
                    if secondary {
                        r.arms.arm2_mode = mode.to_owned();
                    } else {
                        r.arms.arm_mode = mode.to_owned();
                        if self.rescuing[i] != goal.target {
                            self.rescuing[i] = None;
                        }
                    }
                    if !secondary && mode == "rescue" {
                        let mut contact = false;
                        let mut grasp_world = None;
                        let j = goal.target.unwrap();
                        let tpose = *self.bodies[self.handles[j]].position();
                        let upright = (tpose.rotation * Vector::Z).z;
                        // A grip holds its point; otherwise re-plan, e.g. after the robot rolled away.
                        let kept = self.grasps[i].filter(|(k, _)| *k == j && r.arms.rescue_contact);
                        let grasp = if upright >= arm.rescue_upright_cos && kept.is_none() {
                            None
                        } else {
                            kept.map(|(_, g)| g)
                                .or_else(|| self.choose_grasp(i, j, &pose))
                        };
                        self.grasps[i] = grasp.map(|g| (j, g));
                        if let Some(g) = grasp {
                            grasps.add(&self.articulated_arms[&i], self.handles[j]);
                            let world = tpose * g;
                            let local = pose.inverse_transform_point(world);
                            // Approach horizontally from the mast, tilted toward the grasp height.
                            let base = Vector::from(arm.base_m);
                            let reach = Vector::new(local.x - base.x, local.y - base.y, 0.0);
                            let height = local.z - arm.shoulder_rest_z_m - 0.25;
                            let dir = Vector::new(reach.x, reach.y, height.min(0.0) * 0.8);
                            let tip_now = pose * arm_points(arm, &r.arms.arm_joints)[3];
                            let error = (tip_now - world).length();
                            // Closing needs the jaws on the edge; a closed grip then rides out
                            // tracking lag until the edge leaves the workspace.
                            contact = r.arms.rescue_contact && error < 5.0 * arm.grasp_tolerance_m
                                || error < arm.grasp_tolerance_m;
                            target = arm_ik(arm, local, dir, 0.0, if contact { 0.0 } else { 1.0 });
                            grasp_world = Some((j, world, tip_now));
                        }
                        if contact && !r.arms.rescue_contact {
                            self.rescuing[i] = goal.target;
                            self.arm_events
                                .push(json!({"type":"rescue_grip","robot":r.id,"target":ids[j]}));
                        }
                        r.arms.rescue_contact = contact;
                        if let (true, Some((j, world, tip))) =
                            (contact && r.arms.arm_joints[6] < 0.35, grasp_world)
                        {
                            rescue_forces.push((i, j, world, tip));
                        }
                    } else {
                        if !secondary {
                            self.grasps[i] = None;
                            r.arms.rescue_contact = false;
                        }
                        if mode != "stow" {
                            if let Some(q) = goal.joints {
                                target = std::array::from_fn(|k| {
                                    let (lo, hi) = arm_limit(arm, k);
                                    q[k].clamp(lo, hi)
                                });
                            } else if let (Some(p), Some(dir)) = (goal.point, goal.dir) {
                                let (p, dir) = (Vector::from(p), Vector::from(dir));
                                let (p, dir) = if goal.local {
                                    (p, dir)
                                } else {
                                    (
                                        pose.inverse_transform_point(p),
                                        pose.rotation.inverse() * dir,
                                    )
                                };
                                target = arm_ik(arm, p, dir, goal.roll, goal.grip);
                            }
                        }
                    }
                    *reference = interlocks::advance(
                        d,
                        r,
                        secondary,
                        limit_arm_workspace(arm, target),
                        &arm.rates,
                        arm_rate_scale(mode) * arm_tracking_horizon(mode),
                        previous_gun,
                    );
                }
                self.articulated_arms.get_mut(&i).unwrap().drive(
                    &self.multibody,
                    &mut self.bodies,
                    &mut self.colliders,
                    r,
                    d,
                    references,
                    now,
                );
            }
            if let Some(flight) = &d.flight {
                let a = &actions[i];
                let pad = arena.pads[&r.team];
                let lane = &arena.flight_lanes[&r.team];
                let on_pad = dist(r.x, r.y, pad[0], pad[1]) < 0.7;
                let request = a.altitude.unwrap_or(if r.aerial.support_active {
                    1.85
                } else {
                    height_at(arena, pad[0], pad[1])
                });
                let minimum = 1.5 + field_height(arena, r.x, r.y, true);
                let target_z = if on_pad && request < 1.15 {
                    height_at(arena, pad[0], pad[1])
                } else {
                    request.clamp(minimum.min(2.08), 2.08)
                };
                let mut desired = Vector::new(
                    a.mv[0] * d.drive.speed_reference_mps,
                    a.mv[1] * d.drive.speed_reference_mps,
                    0.0,
                );
                if !r.aerial.support_active {
                    desired.x = (pad[0] - r.x).clamp(-1.2, 1.2);
                    desired.y = (pad[1] - r.y).clamp(-1.2, 1.2);
                }
                if r.x <= lane.min_x + 0.1 && desired.x < 0.0
                    || r.x >= lane.max_x - 0.1 && desired.x > 0.0
                {
                    desired.x = 0.0;
                }
                let mut force = Vector::new(
                    (desired.x - velocity.x) * r.chassis.mass_kg * 2.0,
                    (desired.y - velocity.y) * r.chassis.mass_kg * 2.0,
                    r.chassis.mass_kg * (9.81 + 5.0 * (target_z - r.z) - 4.0 * velocity.z),
                );
                let tilt = libm::tan(if field_height(arena, r.x, r.y, true) > 0.3 {
                    0.12
                } else {
                    flight.flight_tilt_limit_rad
                });
                let horizontal = libm::hypot(force.x, force.y);
                let maximum = force.z.max(0.0) * tilt;
                if horizontal > maximum {
                    force.x *= maximum / horizontal;
                    force.y *= maximum / horizontal;
                }
                let yaw = a.heading.unwrap_or(r.heading);
                force.z = force.z.max(0.1);
                let up = force.normalize();
                let forward_hint = Vector::new(libm::cos(yaw), libm::sin(yaw), 0.0);
                let right = up.cross(forward_hint).normalize();
                let forward = right.cross(up).normalize();
                let desired_q = Rotation::from_mat3(&Matrix::from_cols(forward, right, up));
                // As in UnitQuaternion::scaled_axis, take the shortest arc.
                let delta = desired_q * pose.rotation.inverse();
                let error = if delta.w < 0.0 { -delta } else { delta }.to_scaled_axis();
                let inertia = Vector::from(d.body.inertia_kgm2);
                let torque = (error * 18.0 - angular * 7.0) * inertia;
                let thrust = if !r.aerial.support_active
                    && on_pad
                    && r.z - height_at(arena, r.x, r.y) < 0.08
                {
                    0.0
                } else {
                    force.length().min(flight.thrust_max_n).max(0.0)
                };
                let lift = pose.rotation * Vector::new(0.0, 0.0, thrust);
                self.bodies[h].add_force(lift, true);
                self.bodies[h].add_torque(torque, true);
                r.power.motor_power_w = (libm::pow(thrust, 1.5)
                    / (2.0
                        * 1.225
                        * flight.rotor_count as f64
                        * std::f64::consts::PI
                        * flight.rotor_radius_m.powi(2))
                    .sqrt()
                    / 0.72
                    + 18.0)
                    .min(flight.flight_power_max_w);
                r.power.power_w = r.power.motor_power_w;
                r.power.battery_remaining_wh = (r.power.battery_remaining_wh
                    - r.power.motor_power_w * PHYSICS_DT / 3600.0)
                    .max(0.0);
                r.chassis.grounded = on_pad && r.z - height_at(arena, r.x, r.y) < 0.08;
                let rail = self.carriers[i].unwrap();
                self.bodies[rail].set_next_kinematic_translation(Vector::new(
                    r.x.clamp(lane.min_x, lane.max_x),
                    lane.center_y,
                    3.9,
                ));
                continue;
            }
            let a = &actions[i];
            let legged = d.legs.is_some();
            // The referee cuts chassis power on destruction, over-power cut-off or a flat
            // battery: motors go limp, so the chassis coasts on its own momentum.
            let powered =
                r.alive && now >= r.power.power_cutoff_until && r.power.battery_remaining_wh > 0.0;
            r.power.powered = powered;
            let disabled = !powered || r.weapon.deployed;
            let wheel_r = d.drive.wheel_radius_m;
            let (leg_min, leg_max) = d
                .legs
                .as_ref()
                .map_or((0., 0.), |leg| (leg.leg_min_m, leg.leg_max_m));
            let mut leg_thrust = 0.0;
            // Serial legs have full-turn hip joints. A robot that comes to rest on its side,
            // nose or roof swings its legs round to the floor and turns itself back upright.
            let control = &mut self.leg_controls[i];
            let serial = d.serial().is_some();
            let wrap_pi = |a: f64| {
                (a + std::f64::consts::PI).rem_euclid(std::f64::consts::TAU) - std::f64::consts::PI
            };
            let down = pose.rotation.inverse() * Vector::new(0.0, 0.0, -1.0);
            // Hip angle that points the legs at the floor, once the floor lies in their plane.
            let mut floor_angle = None;
            if let Some(linkage) = d.serial() {
                if !powered {
                    control.righting = false;
                    control.upset_since = -1.0;
                } else if control.righting {
                    if now - control.righting_since > 4.0 {
                        // Wedged (against a wall or a step, say): settle and try the other way.
                        control.righting = false;
                        control.upset_since = now;
                        control.roll_sign = -control.roll_sign;
                    }
                } else if -down.z < 0.6 && velocity.length() < 0.5 && angular.length() < 3.0 {
                    // Upset and resting on something (a robot cannot hang still in the air).
                    if control.upset_since < 0.0 {
                        control.upset_since = now;
                    }
                    if now - control.upset_since >= linkage.self_right_delay_s {
                        control.righting = true;
                        control.righting_since = now;
                        control.right_goal = None;
                        self.arm_events
                            .push(json!({"type":"self_righting","robot":r.id}));
                    }
                } else {
                    control.upset_since = -1.0;
                }
                let alpha = control.hip_angle;
                if libm::hypot(down.x, down.z) > 0.35 {
                    floor_angle = Some(alpha + wrap_pi(libm::atan2(-down.x, -down.z) - alpha));
                }
                let rest = (alpha / std::f64::consts::TAU).round() * std::f64::consts::TAU;
                let goal = if control.righting {
                    if let (None, Some(target)) = (control.right_goal, floor_angle) {
                        // From the roof the body keeps turning the way the legs swung, so the
                        // hips finish a full revolution; otherwise it turns back the short way.
                        control.right_goal = Some(if (target - rest).abs() > 2.4 {
                            rest + std::f64::consts::TAU * (target - rest).signum()
                        } else {
                            rest
                        });
                    }
                    floor_angle.unwrap_or(alpha)
                } else {
                    rest
                };
                if powered {
                    control.hip_angle = approach(alpha, goal, linkage.hip_speed_rad_s * PHYSICS_DT);
                }
            }
            let righting = serial && control.righting;
            // Legs stay tucked until the body has rolled the floor close to their plane, so a leg
            // braced sideways cannot prop the body on its side.
            let planted_angle = down.y.abs() < 0.45
                && floor_angle.is_some_and(|f| (f - control.hip_angle).abs() < 0.35);
            if let Some(leg) = &d.legs {
                let beached = powered
                    && !righting
                    && now >= control.jump_until
                    && -down.z > 0.8
                    && velocity.length() < 0.15
                    && r.chassis.wheel_loads_n[..2].iter().all(|load| *load < 1.)
                    && self
                        .narrow
                        .contact_pairs_with(self.hulls[i])
                        .any(|pair| pair.has_any_active_contact());
                if !beached {
                    control.beached_since = -1.;
                } else if control.beached_since < 0. {
                    control.beached_since = now;
                } else if now - control.beached_since >= BEACHED_AFTER_S {
                    control.reach_until = now + BEACHED_REACH_S;
                }
                // Step climb: with a step the legs can reach in front, a short low push puts the
                // wheels on the tread and the drive carries the hull on, then the legs retract.
                // The push is a fraction of a jump, sized to the step it found.
                let step_limit = leg.step_climb_m;
                if powered
                    && a.climb > 0.0
                    && step_limit > 0.0
                    && r.chassis.grounded
                    && !righting
                    && now >= control.climb_ready
                    && now >= control.jump_until
                {
                    let heading = a.heading.unwrap_or(r.heading);
                    let here = height_at(arena, r.x, r.y);
                    // Probe from just past the nose outwards: a chassis pressed against a step
                    // face must still see the tread, while a deeper probe would look over a
                    // 0.3 m stair onto the next one and find a rise it cannot mount.
                    let edge = r.chassis.radius.max(0.22);
                    let rise = [edge + 0.02, edge + 0.16, edge + 0.32]
                        .iter()
                        .map(|reach| {
                            height_at(
                                arena,
                                r.x + libm::cos(heading) * reach,
                                r.y + libm::sin(heading) * reach,
                            ) - here
                        })
                        .find(|rise| *rise > 0.04 && *rise <= step_limit + 0.01)
                        .unwrap_or(0.0);
                    // Only a real ledge within the legs' reach starts a climb; a curb lower than
                    // the wheels, or a wall it cannot mount, leaves the drive in charge.
                    if rise > 0.04 {
                        let share = (rise / step_limit).clamp(0.0, 1.0);
                        control.jump_until = now + leg.jump_duration_s;
                        control.jump_ready = now + leg.jump_cooldown_s.min(0.55);
                        control.climb_rise = rise;
                        control.climb_tread_z = here + rise;
                        control.jump_strength = 0.05 + 0.12 * share;
                        control.climb_push_until = control.jump_until + CLIMB_CARRY_S;
                        control.climb_ready = control.climb_push_until + CLIMB_COOLDOWN_S;
                        // Just enough lift for the chassis skirt to clear the tread: any more and
                        // the hull sails over the next step instead of settling on this one.
                        control.climb_target_z = r.z + rise + 0.08;
                        self.arm_events
                            .push(json!({"type":"step_climb","robot":r.id,"rise":rise}));
                    }
                }
                // Jump: legs push at a fixed thrust until they reach full length, then tuck.
                if powered
                    && a.jump > 0.0
                    && r.chassis.grounded
                    && !righting
                    && now >= control.jump_ready
                {
                    control.jump_until = now + leg.jump_duration_s;
                    control.jump_strength = a.jump;
                    control.jump_ready = now + leg.jump_cooldown_s;
                    self.arm_events
                        .push(json!({"type":"jump","robot":r.id,"strength":a.jump}));
                }
                // The carry rises first and drives second. Pushing forward while the skirt is still
                // below the lip turns the step face into a pivot and rolls the hull over its nose,
                // which is what made a finished climb look like a twitch: climb, tip, fall, repeat.
                // Nine tenths of the step is enough for the wheels to clear the lip; asking for the
                // full lift stalls the servo against the leg stroke.
                let body = self.bodies[h].position().translation;
                let start_z = control.climb_target_z - control.climb_rise - 0.08;
                let crossing = body.z >= start_z + control.climb_rise * 0.9;
                // A serial leg crosses the lip tucked, so nothing would touch the tread until the
                // carry timed out and the hull would fly over it into the next riser. Put it down
                // as soon as both wheels are past the lip.
                if serial && now < control.climb_push_until {
                    let heading = a.heading.unwrap_or(r.heading);
                    let behind = wheel_r;
                    let floor = height_at(
                        arena,
                        body.x - libm::cos(heading) * behind,
                        body.y - libm::sin(heading) * behind,
                    );
                    if floor >= control.climb_tread_z - 0.02 {
                        control.jump_until = control.jump_until.min(now);
                        control.climb_push_until = now;
                        control.climb_ready = now + CLIMB_COOLDOWN_S;
                    }
                }
                if powered && now < control.jump_until {
                    // A step climb uses the same leg stroke as a jump but with a far smaller
                    // strength, and the carry below only starts driving once the wheels are level
                    // with the tread — that split is what stops the face from levering the hull
                    // over its nose.
                    let climbing = now < control.climb_push_until;
                    leg_thrust = r.chassis.mass_kg
                        * 9.81
                        * 0.5
                        * (1.0 + leg.jump_thrust_gain * control.jump_strength)
                        * if climbing { 0.55 } else { 1.0 };
                    control.leg_cmd = leg_max;
                    // A step climb keeps the legs long through the carry: tucking them at the end
                    // of the stroke dropped the hull onto the step face, where it balanced out of
                    // reach of the drive and no further climb could start.
                    if control.jump_until - now <= PHYSICS_DT + 1e-9
                        && now >= control.climb_push_until
                    {
                        control.tuck_until = now + leg.jump_tuck_s;
                        control.land_until = now + LANDING_LIMIT_S;
                        control.touched_down = false;
                    }
                } else {
                    // The tuck carries the wheels over an edge. A leg still tucked at touchdown has
                    // no stroke left and slams the hull onto its stops, so extend it on the way
                    // down and let the commanded height absorb the rest.
                    let landing =
                        serial && now < control.land_until && now >= control.climb_push_until;
                    if landing
                        && !control.touched_down
                        && velocity.z < 0.05
                        && r.chassis.wheel_loads_n[..2].iter().any(|load| *load > 0.)
                    {
                        control.touched_down = true;
                        control.land_until = now + LANDING_HOLD_S;
                    }
                    let reaching = landing && (velocity.z < 0. || control.touched_down);
                    if reaching {
                        control.tuck_until = now;
                    }
                    let wanted = if !powered {
                        leg_min
                    } else if righting {
                        // Tucked while swinging, then pushing the body off the floor.
                        if planted_angle {
                            leg.leg_nominal_m
                        } else {
                            leg_min
                        }
                    } else if serial && -down.z < 0.5 {
                        // Tipped over: a leg left out would prop the hull on its side.
                        leg_min
                    } else if now < control.climb_push_until {
                        // Climb carry: hold the stroke so the chassis clears the tread and the
                        // wheels can reach it, instead of dropping back into the step face. A
                        // linkage leg yields as the lip pushes its wheel up. A serial leg holds its
                        // length in flight, so it has to lift the wheel over the lip itself.
                        if serial && crossing {
                            leg_min + 0.01
                        } else {
                            leg_max
                        }
                    } else if reaching {
                        leg.leg_nominal_m
                    } else if now < control.tuck_until {
                        leg_min + 0.01
                    } else if now < control.reach_until {
                        leg_max
                    } else {
                        a.leg_height
                            .unwrap_or(leg.leg_nominal_m)
                            .clamp(leg_min, leg_max)
                    };
                    let rate = leg.leg_speed_mps * PHYSICS_DT * if powered { 1.0 } else { 3.0 };
                    control.leg_cmd = if serial && powered && !righting && now < control.tuck_until
                    {
                        wanted
                    } else {
                        approach(control.leg_cmd, wanted, rate)
                    };
                }
                // Carry: the wheels have no grip while the hull is over the lip, so the body is
                // servoed onto the tread: rise just above it, then move along the heading at a
                // walking pace until the wheels find the step.
                if powered && now < control.climb_push_until {
                    let heading = a.heading.unwrap_or(r.heading);
                    let velocity = self.bodies[h].linvel();
                    // Keep lifting until the full clearance is reached — stopping at the crossing
                    // point left the front wheel a centimetre under the lip, and the drive then
                    // pressed into the face forever.
                    let desired_z = if body.z >= control.climb_target_z - 0.01 {
                        0.0
                    } else {
                        CLIMB_RISE_MPS
                    };
                    let forward_target = if crossing { CLIMB_FORWARD_MPS } else { 0.0 };
                    let forward = velocity.x * libm::cos(heading) + velocity.y * libm::sin(heading);
                    let mut force = Vector::new(
                        libm::cos(heading) * (forward_target - forward),
                        libm::sin(heading) * (forward_target - forward),
                        desired_z - velocity.z,
                    ) * (r.chassis.mass_kg * CLIMB_SERVO_GAIN / PHYSICS_DT);
                    let limit = r.chassis.mass_kg * 9.81 * CLIMB_SERVO_LIMIT;
                    if force.length() > limit {
                        force *= limit / force.length();
                    }
                    self.bodies[h].add_force(force, true);
                    // The carry pulls on the centre of mass while the wheels are still against the
                    // step face, so pitch would keep growing until the hull went over its nose.
                    // Hold it upright and bleed the pitch/roll rate; the yaw of a spinning chassis
                    // is left alone.
                    let up = self.bodies[h].rotation() * Vector::new(0.0, 0.0, 1.0);
                    let tilt = up.cross(Vector::new(0.0, 0.0, 1.0));
                    let spin = self.bodies[h].angvel();
                    let torque = tilt * (r.chassis.mass_kg * CLIMB_UPRIGHT_GAIN)
                        - Vector::new(spin.x, spin.y, 0.0)
                            * (r.chassis.mass_kg * CLIMB_UPRIGHT_DAMP);
                    self.bodies[h].add_torque(torque, true);
                }
            }
            let wheels: &[(f64, f64)] = if legged {
                &[(0.0, -1.0), (0.0, 1.0)]
            } else {
                &[(-1.0, -1.0), (-1.0, 1.0), (1.0, -1.0), (1.0, 1.0)]
            };
            let hip = if legged {
                d.legs().hip_height_m
            } else {
                wheel_r + d.suspension.suspension_rest_m
            };
            let reach = if legged {
                leg_max + wheel_r + 0.03
            } else {
                wheel_r + d.suspension.suspension_rest_m + d.suspension.suspension_travel_m
            };
            // Unload both knees together as the first actuator runs out of
            // stroke. Pushing on just the other tyre would roll a level jump.
            if leg_thrust > 0.
                && self.leg_controls[i]
                    .serial_drive
                    .as_ref()
                    .is_some_and(|drive| {
                        drive.end_of_stroke(leg_max, now < self.leg_controls[i].climb_push_until)
                    })
            {
                leg_thrust = 0.;
            }
            let mut normal_total = 0.0;
            let mut patches = [None; 2];
            let mut contacts = Vec::new();
            let mut leg_power = 0.0;
            for (wheel, (x, y)) in wheels.iter().enumerate() {
                let local = d.drive.wheel_mounts.as_ref().map_or_else(
                    || Vector::new(x * d.drive.wheelbase_m / 2., y * d.drive.track_m / 2., hip),
                    |mounts| Vector::from(mounts[wheel]),
                );
                let anchor = pose * local;
                // The tyre turns with its axle: steered on a swerve module, 45 degrees on omni.
                let yaw = if d.drive.chassis_type == Chassis::Swerve {
                    r.chassis.steering_angles[wheel]
                } else if d.drive.chassis_type == Chassis::Omni {
                    -x * y * std::f64::consts::FRAC_PI_4
                } else {
                    0.0
                };
                let axle = if let Some(drive) = &self.leg_controls[i].serial_drive {
                    let swing = drive.legs[wheel].swing;
                    pose.rotation * Rotation::from_axis_angle(Vector::Y, swing)
                } else {
                    pose.rotation * Rotation::from_axis_angle(Vector::Z, yaw)
                };
                // A fallen serial hip can already be below the court while waiting
                // to start righting. A ray hitting the underside must not turn
                // suspension support into a downward force, even during that delay.
                let hit = self
                    .wheel_contact(anchor, axle, wheel_r, reach - wheel_r)
                    .filter(|(_, _, normal)| !serial || normal.z > 0.3);
                let controls = &mut self.leg_controls[i];
                if let Some(actuators) = &mut controls.serial_drive {
                    let velocity = self.bodies[h].velocity_at_point(anchor);
                    let support = actuators.suspension(
                        wheel,
                        d,
                        controls.leg_cmd,
                        controls.hip_angle,
                        leg_thrust,
                        powered,
                        righting,
                        hit.map(|(length, _, normal)| (length, velocity.dot(normal))),
                    );
                    r.wheel_legs.legs[wheel] = actuators.legs[wheel].length;
                    r.chassis.suspension[wheel] = hit.map_or(reach - wheel_r, |h| h.0);
                    r.chassis.wheel_loads_n[wheel] = support;
                    if let Some((_, point, normal)) = hit.filter(|_| support > 0.) {
                        self.bodies[h].add_force_at_point(normal * support, point, true);
                        normal_total += support;
                        contacts.push((point, normal, support));
                        patches[wheel] = Some((point, normal, support));
                    }
                    continue;
                }
                if let Some((length, point, normal)) = hit {
                    let point_velocity = self.bodies[h].velocity_at_point(anchor);
                    let support = if legged {
                        // Virtual leg spring toward the commanded length; limp legs only
                        // keep a weak passive stiffness down to their mechanical stop.
                        let ratio = if powered {
                            1.0
                        } else {
                            d.legs().leg_passive_ratio
                        };
                        let spring = d.legs().leg_stiffness_npm
                            * ratio
                            * (self.leg_controls[i].leg_cmd - length)
                            - point_velocity.dot(normal)
                                * d.legs().leg_damping_nspm
                                * ratio.max(0.4);
                        let stop = (leg_min - 0.01 - length).max(0.0) * 40000.0;
                        let force = spring.max(leg_thrust).max(0.0) + stop;
                        leg_power += (point_velocity.dot(normal) * force).abs() * 0.5;
                        force.min(r.chassis.mass_kg * 9.81 * 3.0)
                    } else {
                        // The spring's free length may exceed the hub's rest position (a soft
                        // spring that still rides at the design height).
                        let free = d
                            .suspension
                            .suspension_free_length_m
                            .unwrap_or(d.suspension.suspension_rest_m)
                            .max(d.suspension.suspension_rest_m);
                        let compression = (free - length).max(0.0);
                        let mut damper_speed = point_velocity.dot(normal);
                        if powered
                            && (r.arms.arm_mode == "assembly" || r.arms.arm2_mode == "assembly")
                            && !a.coast
                            && libm::hypot(a.mv[0], a.mv[1]) < 0.01
                        {
                            // Braced assembly mode. The extra damping acts only
                            // on roll/pitch velocity at loaded wheel contacts.
                            // The ordinary suspension still carries heave.
                            const BRACE_DAMPING_GAIN: f64 = 5.;
                            damper_speed +=
                                BRACE_DAMPING_GAIN * (point_velocity - velocity).dot(normal);
                        }
                        (compression * d.suspension.suspension_stiffness_npm
                            - damper_speed * d.suspension.suspension_damping_nspm)
                            .clamp(0.0, r.chassis.mass_kg * 9.81 * 2.0)
                    };
                    // A leg is a strut to the tyre patch: its load acts at the ground, which
                    // makes the balancing chassis an inverted pendulum.
                    let at = if legged { point } else { anchor };
                    self.bodies[h].add_force_at_point(normal * support, at, true);
                    normal_total += support;
                    contacts.push((point, normal, support));
                    r.chassis.suspension[wheel] = length;
                    r.chassis.wheel_loads_n[wheel] = support;
                    if legged {
                        // A leg reaches at most its commanded length; the ground may be farther.
                        r.wheel_legs.legs[wheel] =
                            length.min(self.leg_controls[i].leg_cmd).max(leg_min - 0.01);
                    }
                } else {
                    r.chassis.suspension[wheel] = reach - wheel_r;
                    r.chassis.wheel_loads_n[wheel] = 0.0;
                    if legged {
                        r.wheel_legs.legs[wheel] = self.leg_controls[i].leg_cmd;
                    }
                }
            }
            if legged {
                r.chassis.suspension[2] = r.chassis.suspension[0];
                r.chassis.suspension[3] = r.chassis.suspension[1];
                r.chassis.wheel_loads_n[2] = 0.0;
                r.chassis.wheel_loads_n[3] = 0.0;
            }
            // A chassis straddling a step can hang both wheels over the tread edges: the casts find
            // nothing, the drive loses its grip budget and the robot sits on its belly forever.
            // Being within a step of the highest ground under the chassis while upright is still
            // standing on it. A hull parked on a 0.31 m high-point tread with its wheels over the edge
            // leans about 32°, so the bound sits a little past that.
            let upright = (pose.rotation * Vector::new(0.0, 0.0, 1.0)).z > 0.80;
            let side = r.heading + std::f64::consts::FRAC_PI_2;
            let (fore, starboard) = (libm::cos(r.heading), libm::sin(r.heading));
            let centre = height_at(arena, r.x, r.y);
            // A tread *above* the hull is the next step, not the ground holding the chassis up.
            // Counting it made a robot parked against a stair read as airborne, which then blocked
            // the step climb (`grounded` is its gate) and froze it on the edge of the tread.
            let underneath = [
                height_at(arena, r.x + fore * 0.3, r.y + starboard * 0.3),
                height_at(arena, r.x - fore * 0.3, r.y - starboard * 0.3),
                height_at(
                    arena,
                    r.x + libm::cos(side) * 0.2,
                    r.y + libm::sin(side) * 0.2,
                ),
                height_at(
                    arena,
                    r.x - libm::cos(side) * 0.2,
                    r.y - libm::sin(side) * 0.2,
                ),
            ]
            .into_iter()
            .filter(|h| *h <= r.z + 0.05)
            .fold(centre, f64::max);
            let straddling = contacts.is_empty()
                && upright
                && (r.z - underneath).abs() < 0.15
                && r.z - underneath > -0.3;
            if straddling {
                normal_total = normal_total.max(r.chassis.mass_kg * 9.81);
            }
            r.chassis.grounded = !contacts.is_empty() || straddling;
            if legged {
                self.colliders[self.hulls[i]].set_shape(
                    self.hull_templates[i]
                        .legged(
                            d,
                            r.wheel_legs.legs,
                            self.leg_controls[i]
                                .serial_drive
                                .as_ref()
                                .map_or([0.; 2], |state| state.legs.map(|l| l.swing)),
                        )
                        .build()
                        .shared_shape()
                        .clone(),
                );
            }
            let mut limit = r.power.power_limit;
            // 2026 chassis energy; 2027 robots carry their full effective limit (engine-set).
            if self.season == 2026 && (r.role == "hero" || r.role == "infantry") {
                if r.power.energy <= 0.0 {
                    limit = 35.0;
                } else if r.power.energy >= 25000.0 {
                    limit = (limit * 1.25).min(200.0);
                }
            }
            if self.season == 2026 && now < r.power.power_boost_until {
                limit = (limit * 2.0).min(200.0);
            }
            // Without an explicit budget the chassis keeps to its limit, except that the
            // supercap firmware backs the drive while the robot is on road bumps.
            let on_humps = self.hump_areas.iter().any(|h| {
                pose.translation.x > h[0]
                    && pose.translation.x < h[2]
                    && pose.translation.y > h[1]
                    && pose.translation.y < h[3]
            });
            // The supercapacitor's DC-DC stage does not deliver all of its stored energy to the
            // motors: 40 % is lost as heat, so the usable boost is only 60 % of the capacitor's
            // rated output and the store drains 1/0.6 of the power the chassis actually gains.
            let supercap_useful =
                d.power.voltage_v * d.power.supercap_max_current_a * (1.0 - SUPERCAP_LOSS);
            let default_budget = if on_humps && r.power.supercap_energy_j > 100.0 {
                limit + supercap_useful
            } else {
                limit
            };
            let budget = if disabled {
                0.0
            } else {
                a.power.unwrap_or(default_budget).clamp(0.0, 200.0)
            };
            let motor_budget = budget.min(
                limit
                    + if r.power.supercap_energy_j > 0.0 {
                        supercap_useful
                    } else {
                        0.0
                    },
            );
            let speed = d.drive.speed_reference_mps * if r.chassis.crouched { 0.5 } else { 1.0 };
            // A climbing chassis drives itself onto the ledge along its own heading, whether or
            // not the driver also holds a move command.
            let climbing = powered && now < self.leg_controls[i].climb_push_until;
            let mut desired = if disabled || righting {
                Vector::ZERO
            } else {
                Vector::new(a.mv[0] * speed, a.mv[1] * speed, 0.0)
            };
            if climbing && desired.length() < speed * 0.5 {
                desired = Vector::new(
                    libm::cos(r.heading) * speed * 0.8,
                    libm::sin(r.heading) * speed * 0.8,
                    0.0,
                );
            }
            let wrap = |a: f64| {
                (a + std::f64::consts::PI).rem_euclid(std::f64::consts::TAU) - std::f64::consts::PI
            };
            let body_x = pose.rotation * Vector::X;
            let forward = {
                let f = Vector::new(body_x.x, body_x.y, 0.0);
                if f.length() > 1e-6 {
                    f.normalize()
                } else {
                    Vector::new(libm::cos(r.heading), libm::sin(r.heading), 0.0)
                }
            };
            let side = Vector::new(-forward.y, forward.x, 0.0);
            let planar = Vector::new(velocity.x, velocity.y, 0.0);
            let commanded = !righting && (climbing || libm::hypot(a.mv[0], a.mv[1]) >= 0.01);
            // Yaw goal: explicit heading; otherwise mecanum robots face their motion and a
            // two-wheeled chassis turns its wheels (forward or reverse) onto the motion.
            let mut yaw_goal = if righting { None } else { a.heading };
            if yaw_goal.is_none() && desired.length() > 0.02 {
                let course = libm::atan2(desired.y, desired.x);
                yaw_goal = Some(
                    if legged
                        && wrap(course + std::f64::consts::PI - r.heading).abs()
                            < wrap(course - r.heading).abs()
                    {
                        course + std::f64::consts::PI
                    } else {
                        course
                    },
                );
            }
            if legged {
                desired = forward * desired.dot(forward);
            }
            let mut swerve_yaw_factor = 1.0;
            if d.drive.chassis_type == Chassis::Swerve {
                let vx = desired.dot(forward);
                let vy = desired.dot(side);
                let yaw = a.yaw_rate.unwrap_or_else(|| {
                    yaw_goal
                        .map(|goal| (wrap(goal - r.heading) * 3.0).clamp(-3.0, 3.0))
                        .unwrap_or(0.0)
                });
                let mut projected = Vector::ZERO;
                let mut align = 0.0;
                for (k, (sx, sy)) in [(-1.0, -1.0), (-1.0, 1.0), (1.0, -1.0), (1.0, 1.0)]
                    .iter()
                    .enumerate()
                {
                    let wheel = if let Some(mounts) = &d.drive.wheel_mounts {
                        let [x, y, _] = mounts[k];
                        Vector::new(vx - yaw * y, vy + yaw * x, 0.)
                    } else {
                        Vector::new(
                            vx - yaw * sy * d.drive.track_m / 2.0,
                            vy + yaw * sx * d.drive.wheelbase_m / 2.0,
                            0.0,
                        )
                    };
                    if wheel.length() > 0.01 {
                        let mut target = libm::atan2(wheel.y, wheel.x);
                        if wrap(target - r.chassis.steering_angles[k]).abs()
                            > std::f64::consts::FRAC_PI_2
                        {
                            target += std::f64::consts::PI;
                        }
                        r.chassis.steering_angles[k] += wrap(target - r.chassis.steering_angles[k])
                            .clamp(
                                -d.drive.steer_rate_rad_s.unwrap() * PHYSICS_DT,
                                d.drive.steer_rate_rad_s.unwrap() * PHYSICS_DT,
                            );
                    }
                    let axis = Vector::new(
                        libm::cos(r.chassis.steering_angles[k]),
                        libm::sin(r.chassis.steering_angles[k]),
                        0.0,
                    );
                    projected += axis * wheel.dot(axis);
                    align += if wheel.length() > 0.01 {
                        wheel.normalize().dot(axis).abs()
                    } else {
                        1.0
                    };
                }
                projected /= 4.0;
                desired = forward * projected.x + side * projected.y;
                swerve_yaw_factor = align / 4.0;
            }
            let mut drive = if legged {
                forward
                    * ((desired - planar).dot(forward)
                        * r.chassis.mass_kg
                        * d.drive.velocity_gain_per_s)
            } else {
                (desired - planar) * r.chassis.mass_kg * d.drive.velocity_gain_per_s
            };
            let magnitude = drive.length();
            let local_force = pose.rotation.inverse() * drive;
            let lateral = local_force.y.abs() / magnitude.max(1e-9);
            let grip = normal_total
                * d.drive.tire_friction
                * (1.0 - lateral * (1.0 - d.drive.lateral_friction_ratio));
            let available = ((motor_budget - 3.0).max(0.0) * d.drive.drive_efficiency
                / planar.length().max(0.55))
            .min(d.drive.motor_force_max_n)
            .min(grip);
            if magnitude > available && magnitude > 0.0 {
                drive *= available / magnitude;
            }
            // Turning costs forward speed: the wheels that generate the yaw couple also have to carry
            // the chassis, so a chassis that pivots while driving sheds speed in proportion to its
            // yaw rate. A design without the parameter is unaffected, which keeps every other model
            // exactly as it was; the heavy robot pays the most (its yaw torque is spent against a
            // long, heavy hull, so a turn genuinely bleeds a lot of ground speed).
            let turn_cost = d.drive.turn_speed_loss_per_rad_s;
            if turn_cost > 0.0 && planar.length() > 0.05 {
                let yaw_rate = angular.z.abs().min(12.0);
                drive *= 1.0 / (1.0 + turn_cost * yaw_rate);
            }
            let mut roll_drag = planar;
            let v = roll_drag.length();
            if v > 0.01 {
                roll_drag *= -(d.drive.rolling_resistance * normal_total
                    + 0.5 * 1.225 * d.body.drag_area_m2 * v * v)
                    / v;
            } else {
                roll_drag = Vector::ZERO;
            }
            let mut yaw_brake = 0.0;
            let inertia_z = Vector::from(d.body.inertia_kgm2).z;
            if !powered {
                // Unpowered: back-driven gearboxes and rollers give only Coulomb drag, so
                // the robot slides on; tyres still grip sideways on a two-wheeled chassis.
                let along = if legged {
                    forward * planar.dot(forward)
                } else {
                    planar
                };
                let mut coast = Vector::ZERO;
                if along.length() > 1e-4 {
                    let cap = r.chassis.mass_kg * along.length() / PHYSICS_DT;
                    coast = -along.normalize() * (d.drive.coast_friction * normal_total).min(cap);
                }
                if legged {
                    let slip = planar.dot(side);
                    coast -= side
                        * (slip * r.chassis.mass_kg * 8.0).clamp(
                            -normal_total * d.drive.tire_friction,
                            normal_total * d.drive.tire_friction,
                        );
                }
                drive = coast;
                if normal_total > 1.0 {
                    let scrub = d.drive.coast_friction * normal_total * d.drive.track_m * 0.5;
                    yaw_brake = -scrub * libm::tanh(angular.z / 0.2);
                }
            } else if r.weapon.deployed || (!commanded && !a.coast) {
                // Active brake: powered motors hold position and heading.
                if normal_total > 1.0 && a.heading.is_none() && a.yaw_rate.is_none() {
                    let reach = 0.5 * libm::hypot(d.drive.wheelbase_m, d.drive.track_m);
                    let limit = d.drive.tire_friction
                        * d.drive.lateral_friction_ratio
                        * normal_total
                        * reach;
                    yaw_brake = (-angular.z * inertia_z * 12.0).clamp(-limit, limit);
                }
                let mut brake = -planar * r.chassis.mass_kg * 9.0;
                let norm = brake.length();
                // Grip is the real limit: the tyre force the contact patch can carry caps the stop
                // before the brake motors do, so a heavier chassis still sheds speed quickly.
                let max = d
                    .drive
                    .brake_force_max_n
                    .min(normal_total * d.drive.tire_friction);
                if norm > max {
                    brake *= max / norm;
                }
                let normal = contacts
                    .iter()
                    .map(|(_, normal, support)| normal * (*support / normal_total.max(1e-9)))
                    .sum::<Vector>();
                // A ray that starts inside a wall reports no normal; it gives no slope to hold.
                if normal_total > 1.0 && normal.length() > 1e-9 {
                    let normal = normal.normalize();
                    let gravity = Vector::new(0.0, 0.0, -9.81);
                    brake -= (gravity - normal * gravity.dot(normal)) * r.chassis.mass_kg;
                }
                drive = brake;
            } else if !commanded {
                // Powered coast on request: free wheels, rolling resistance only.
                drive = Vector::ZERO;
            }
            if legged && powered {
                // Tyres resist sideways slip; a two-wheeled chassis cannot strafe.
                let slip = planar.dot(side);
                drive -= side
                    * (slip * r.chassis.mass_kg * 8.0).clamp(
                        -normal_total * d.drive.tire_friction,
                        normal_total * d.drive.tire_friction,
                    );
            }
            if !serial {
                for (point, normal, support) in &contacts {
                    let share = if normal_total > 0.0 {
                        support / normal_total
                    } else {
                        0.0
                    };
                    let force = (drive + roll_drag) * share;
                    let tangent = force - normal * force.dot(*normal);
                    self.bodies[h].add_force_at_point(tangent, *point, true);
                }
            }
            // The supercapacitor feeds the drive and the yaw motors out of the same power budget
            // (manual p.49), so a chassis asking for more than its own limit can turn harder while
            // the capacitor is dumping. `yaw_boost` adds the pilot's own burst authority on top:
            // without either, the rated yaw torque caps the spin far below what the wheels allow.
            // Only a pilot's burst channel (`yaw_boost`) opens the extra yaw authority, so a
            // strategy that simply asks for a higher power budget keeps the rated yaw torque.
            let budget_boost = if a.yaw_boost > 0.0
                && motor_budget > limit + 1e-9
                && r.power.supercap_energy_j > 0.0
            {
                1.0 + ((motor_budget - limit) / limit.max(1.0)).min(1.0) * 1.4
            } else {
                1.0
            };
            let max_yaw = if legged {
                d.drive
                    .yaw_torque_max_nm
                    .min(d.drive.tire_friction * normal_total * d.drive.track_m * 0.5)
            } else {
                d.drive.yaw_torque_max_nm
            } * budget_boost
                * (1.0 + 1.6 * a.yaw_boost);
            let torque = if disabled || righting || normal_total < 1.0 {
                0.0
            } else if let Some(rate) = a.yaw_rate {
                (inertia_z * 8.0 * (rate - angular.z)).clamp(-max_yaw, max_yaw)
            } else if let Some(goal) = yaw_goal {
                (wrap(goal - r.heading) * 18.0 - angular.z * 6.0).clamp(-max_yaw, max_yaw)
            } else if commanded || a.coast {
                0.0
            } else {
                (-angular.z * 6.0).clamp(-max_yaw, max_yaw)
            };
            let braced = serial
                && (!contacts.is_empty()
                    || self
                        .narrow
                        .contact_pairs_with(self.hulls[i])
                        .any(|pair| pair.has_any_active_contact()));
            let mut hub_power = 0.;
            if let Some(actuators) = &mut self.leg_controls[i].serial_drive {
                for (wheel, patch) in patches.into_iter().enumerate() {
                    let sign = if wheel == 0 { -1. } else { 1. };
                    let load = r.chassis.wheel_loads_n[wheel];
                    let share = load / normal_total.max(1e-9);
                    let airborne = !braced && !righting && r.chassis.upright > 0.5;
                    let request = if airborne {
                        let pitch = libm::asin(body_x.z.clamp(-1., 1.)) + a.lean;
                        let limit = d.legs().air_torque_max_nm;
                        let trim = (40. * Vector::from(d.body.inertia_kgm2).y * pitch
                            - 6. * (pose.rotation.inverse() * angular).y)
                            .clamp(-limit, limit);
                        -0.5 * trim / wheel_r
                    } else {
                        drive.dot(forward) * share - sign * (torque + yaw_brake) / d.drive.track_m
                    };
                    let old_spin = actuators.legs[wheel].spin;
                    let rolling = patch.map_or(forward, |(_, normal, _)| {
                        side.cross(normal).normalize_or_zero()
                    });
                    let local_speed = patch.map_or(0., |(point, _, _)| {
                        self.bodies[h].velocity_at_point(point).dot(rolling)
                    });
                    let (long, lat, watts) = actuators.legs[wheel].drive(
                        d,
                        request,
                        drive.dot(side) * share,
                        local_speed,
                        load,
                        powered,
                        (motor_budget - 3.).max(0.) * 0.5,
                        !airborne && !commanded && !a.coast,
                    );
                    hub_power += watts;
                    // Patch force acts on the aggregate body. Remove the
                    // angular momentum retained by the spinning wheel.
                    let reaction = actuators.legs[wheel].hub_reaction(d, old_spin);
                    self.bodies[h].add_torque(pose.rotation * Vector::Y * reaction, true);
                    if let Some((point, normal, _)) = patch {
                        let force =
                            rolling * long + normal.cross(rolling) * lat + roll_drag * share;
                        self.bodies[h].add_force_at_point(
                            force - normal * normal.dot(force),
                            point,
                            true,
                        );
                    }
                }
            } else {
                self.bodies[h].add_torque(
                    Vector::new(0.0, 0.0, torque * swerve_yaw_factor + yaw_brake),
                    true,
                );
            }
            let control = &mut self.leg_controls[i];
            let mut body_control = Vector::ZERO;
            let mut balance = 0.0;
            if let Some(leg) = d.legs.as_ref().filter(|_| r.alive) {
                let local_w = pose.rotation.inverse() * angular;
                let nose_up = libm::asin(body_x.z.clamp(-1.0, 1.0));
                let body_y = pose.rotation * Vector::Y;
                let roll = libm::asin(body_y.z.clamp(-1.0, 1.0));
                let lying = nose_up.abs() > 0.8 && roll.abs() < 0.8;
                let target = -a.lean;
                if righting {
                    // Roll the floor into the legs' plane (the lower leg pushes off beside the
                    // body); with the legs planted the hip motors turn the body over the axle.
                    let cap = d.serial_spec().self_right_roll_torque_max_nm;
                    let error = libm::asin(down.y.clamp(-1.0, 1.0));
                    let error = if control.roll_sign > 0.0 {
                        error
                    } else {
                        error - std::f64::consts::PI.copysign(error)
                    };
                    let rate = (3.0 * error).clamp(-3.0, 3.0);
                    let roll_torque = (25.0 * (rate - local_w.x)).clamp(-cap, cap);
                    let planted = planted_angle && !contacts.is_empty();
                    if let (Some(goal), Some(angle), true) =
                        (control.right_goal, floor_angle, planted)
                    {
                        let cap = d.serial_spec().self_right_torque_max_nm;
                        let rate = (3.0 * (angle - goal)).clamp(-3.5, 3.5);
                        balance = (25.0 * (rate - local_w.y)).clamp(-cap, cap);
                    }
                    body_control = Vector::new(roll_torque, balance, 0.);
                    // On both wheels and calm: legs off their stops (or the body at rest, say
                    // with one wheel up on a kerb), so balancing takes over without a kick.
                    // A serial chassis at both compression stops is still lifting the hull.
                    // Wait for usable extension before handing it to balance.
                    let settled = contacts.len() == 2
                        && r.chassis
                            .suspension
                            .iter()
                            .take(2)
                            .all(|s| *s > leg_min - 0.02)
                        && (angular.length() < 1.5
                            && r.wheel_legs.legs.iter().all(|l| *l > leg_min)
                            || angular.length() < 0.3);
                    if let Some(goal) = control.right_goal.filter(|g| {
                        -down.z > 0.9
                            && planted
                            && settled
                            && (control.serial_drive.as_ref().unwrap().swing() - g).abs() < 0.3
                    }) {
                        // Back on its wheels; whole hip turns leave the legs where they were.
                        control.righting = false;
                        control.upset_since = -1.0;
                        control.roll_sign = 1.0;
                        control.hip_angle -= goal;
                        if let Some(actuators) = &mut control.serial_drive {
                            actuators.unwrap(goal);
                        }
                        self.arm_events
                            .push(json!({"type":"self_righted","robot":r.id}));
                    }
                } else if powered && r.chassis.grounded && !lying {
                    // Balance: wheel torque keeps the inverted pendulum at the lean target,
                    // limited by tyre friction at the hip height.
                    let cap = leg
                        .balance_torque_max_nm
                        .min(d.drive.tire_friction * normal_total * leg.hip_height_m);
                    balance = (leg.balance_kp_nm_per_rad * (nose_up - target)
                        - leg.balance_kd_nms_per_rad * local_w.y)
                        .clamp(-cap, cap);
                    let level = (-60.0 * roll - 6.0 * local_w.x).clamp(-25.0, 25.0);
                    body_control = Vector::new(level, balance, 0.);
                } else if powered
                    && (lying || (braced && !r.chassis.grounded && r.chassis.upright > 0.5))
                    && r.z - field_height(arena, r.x, r.y, false) < 0.4
                {
                    // Legs and wheels push off the floor to stand back up. This also catches a
                    // body pitched past ~46 degrees by a hard launch before it falls over.
                    let cap = leg.stand_torque_max_nm;
                    balance =
                        (leg.balance_kp_nm_per_rad * nose_up - 12.0 * local_w.y).clamp(-cap, cap);
                    body_control = Vector::new(0., balance, 0.);
                } else if powered && !r.chassis.grounded && !serial {
                    // Airborne: only wheel spin-up reactions trim the attitude (the wheels
                    // accelerated together give pitch, against each other give yaw).
                    let cap = leg.air_torque_max_nm;
                    let inertia = Vector::from(d.body.inertia_kgm2);
                    balance =
                        (40.0 * inertia.y * (nose_up - target) - 6.0 * local_w.y).clamp(-cap, cap);
                    let yaw = yaw_goal
                        .map(|goal| (wrap(goal - r.heading) * 12.0 - angular.z * 3.0) * inertia.z)
                        .unwrap_or(-angular.z * 3.0 * inertia.z)
                        .clamp(-cap, cap);
                    let level = (-30.0 * inertia.x * roll - 4.0 * local_w.x).clamp(-cap, cap);
                    self.bodies[h].add_torque(
                        pose.rotation * Vector::new(level, balance, 0.0)
                            + Vector::new(0.0, 0.0, yaw),
                        true,
                    );
                }
                if let Some(actuators) = &mut control.serial_drive {
                    if powered {
                        // Contact reactions can supply a stance moment only
                        // when a wheel or the hull actually bears against a surface.
                        if braced {
                            let realised = actuators.stance(d, body_control.x, body_control.y);
                            self.bodies[h].add_torque(pose.rotation * realised, true);
                            leg_power += realised.dot(local_w).max(0.) / 0.8;
                        }
                        leg_power += actuators.joint_watts(d);
                    }
                } else if body_control != Vector::ZERO {
                    self.bodies[h].add_torque(pose.rotation * body_control, true);
                }
                leg_power += leg.leg_holding_power_w * if powered { 1.0 } else { 0.0 };
            }
            r.power.motor_power_w = if disabled {
                0.0
            } else if serial {
                3. + hub_power
            } else {
                3.0 + drive.dot(planar).max(0.0) / d.drive.drive_efficiency
                    + (torque * angular.z).abs() / 0.75
                    + (balance * angular.y).abs() / 0.75
            };
            // Energy drawn from the store to cover the excess: the chassis only receives
            // (1-LOSS) of it, so the drain is scaled up by the same factor.
            let useful = (r.power.motor_power_w - limit).max(0.0);
            let cap_out =
                (useful / (1.0 - SUPERCAP_LOSS)).min(r.power.supercap_energy_j / PHYSICS_DT);
            r.power.supercap_energy_j = (r.power.supercap_energy_j - cap_out * PHYSICS_DT).max(0.0);
            let useful_supercap = cap_out * (1.0 - SUPERCAP_LOSS);
            let recharge = (limit - r.power.motor_power_w)
                .max(0.0)
                .min(35.0)
                .min((d.power.supercap_nominal_j - r.power.supercap_energy_j) / PHYSICS_DT)
                .max(0.0);
            if !disabled {
                r.power.supercap_energy_j += recharge * PHYSICS_DT * 0.9;
            }
            r.power.power_w = if disabled {
                0.0
            } else {
                // Reported chassis power is what the battery supplies; the capacitor's losses are
                // not added to it.
                r.power.motor_power_w - useful_supercap + recharge
            };
            // Leg joint motors are not chassis power (construction manual p.49) but drain the battery.
            r.power.battery_remaining_wh = (r.power.battery_remaining_wh
                - (r.power.power_w + if legged { leg_power } else { 0.0 }) * PHYSICS_DT / 3600.0)
                .max(0.0);
            r.power.charging_power_w = self.charge_power(arena, r, d, &pose);
            if r.power.charging_power_w > 0.0 {
                r.power.supercap_energy_j = (r.power.supercap_energy_j
                    + r.power.charging_power_w * PHYSICS_DT * 0.9)
                    .min(d.power.supercap_nominal_j);
            }
            if d.turret.crouched_muzzle_z_m.is_some() && r.chassis.crouched != a.crouch {
                let proposed = self.hull_templates[i]
                    .raised(d, a.crouch, d.turret.muzzle_z_m)
                    .build();
                let clear = a.crouch
                    || self
                        .queries(QueryFilter::default().exclude_rigid_body(h))
                        .intersect_shape(pose, proposed.shape())
                        .next()
                        .is_none();
                if clear {
                    r.chassis.crouched = a.crouch;
                    self.colliders[self.hulls[i]].set_shape(proposed.shared_shape().clone());
                    let mut com = Vector::from(d.body.com_m);
                    if r.chassis.crouched {
                        com.z -= 0.035;
                    }
                    self.bodies[h].set_additional_mass_properties(
                        MassProperties::new(
                            com,
                            r.chassis.mass_kg,
                            Vector::from(d.body.inertia_kgm2),
                        ),
                        true,
                    );
                }
            }
            if let Some(telescope) = &d.telescope {
                let target = if a.transform.unwrap_or(a.crouch) {
                    1.0
                } else {
                    0.0
                };
                let progress = approach(
                    r.chassis.transform_progress,
                    target,
                    PHYSICS_DT / telescope.transform_time_s.max(0.1),
                );
                // Keep the same compound while parked at either travel stop.
                if progress != r.chassis.transform_progress {
                    let muzzle = d.turret.muzzle_z_m
                        + (telescope.folded_muzzle_z_m - d.turret.muzzle_z_m) * progress;
                    let proposed = self.hull_templates[i].raised(d, false, muzzle).build();
                    let clear = progress > r.chassis.transform_progress
                        || self
                            .queries(QueryFilter::default().exclude_rigid_body(h))
                            .intersect_shape(pose, proposed.shape())
                            .next()
                            .is_none();
                    if clear {
                        r.chassis.transform_progress = progress;
                        r.weapon.muzzle_height_m = muzzle;
                        r.chassis.crouched = progress > 0.999;
                        self.colliders[self.hulls[i]].set_shape(proposed.shared_shape().clone());
                    }
                }
                r.pitch = r.pitch.clamp(
                    -0.261799,
                    0.785398 + (0.139626 - 0.785398) * r.chassis.transform_progress,
                );
            } else {
                r.weapon.muzzle_height_m = if r.chassis.crouched {
                    d.turret.crouched_muzzle_z_m.unwrap_or(d.turret.muzzle_z_m)
                } else {
                    d.turret.muzzle_z_m
                };
                if r.chassis.crouched && d.turret.crouched_muzzle_z_m.is_some() {
                    r.pitch = r.pitch.min(0.139626);
                }
            }
            if let Some(actuators) = &self.leg_controls[i].serial_drive {
                actuators.publish(r);
                continue;
            }
            let local_velocity = pose.rotation.inverse() * velocity;
            let local_angular = pose.rotation.inverse() * angular;
            for (wheel, (sx, sy)) in [(-1.0, -1.0), (-1.0, 1.0), (1.0, -1.0), (1.0, 1.0)]
                .iter()
                .enumerate()
            {
                let point = if let Some(mounts) = &d.drive.wheel_mounts {
                    let [x, y, _] = mounts[wheel];
                    Vector::new(x, y, 0.)
                } else {
                    Vector::new(sx * d.drive.wheelbase_m / 2., sy * d.drive.track_m / 2., 0.)
                };
                let v = local_velocity + local_angular.cross(point);
                r.chassis.wheel_angular_velocity[wheel] = if d.drive.chassis_type == Chassis::Swerve
                {
                    (v.x * libm::cos(r.chassis.steering_angles[wheel])
                        + v.y * libm::sin(r.chassis.steering_angles[wheel]))
                        / d.drive.wheel_radius_m
                } else if d.drive.chassis_type == Chassis::Omni {
                    let angle = -sx * sy * std::f64::consts::FRAC_PI_4;
                    (v.x * libm::cos(angle) + v.y * libm::sin(angle)) / d.drive.wheel_radius_m
                } else {
                    (v.x - sx * sy * v.y) / d.drive.wheel_radius_m
                };
            }
        }
        for (i, j, grasp, tip) in rescue_forces {
            if !robots[i].power.powered {
                continue;
            }
            // Compliant wrist: the transmitted force fades as the tip lags the edge.
            let lag = ((tip - grasp).length() - 0.08).max(0.0) / 0.17;
            let force =
                self.righting_force(i, j, grasp, robots[j].chassis.mass_kg) * (1.0 - lag).max(0.0);
            self.bodies[self.handles[j]].add_force_at_point(force, grasp, true);
            self.articulated_arms[&i].apply_grip_reaction(
                &mut self.bodies,
                &mut robots[i],
                force,
                tip,
            );
        }
        // Use the same collision policy in both builds. Since Rapier 0.35,
        // fast bodies already sweep static geometry by default. The former
        // web-only 55 mm prediction margin caused early contacts on ramps.
        self.pipeline.step(
            Vector::new(0.0, 0.0, -9.81),
            &self.parameters,
            &mut self.islands,
            &mut self.broad,
            &mut self.narrow,
            &mut self.bodies,
            &mut self.colliders,
            &mut self.joints,
            &mut self.multibody,
            &mut self.soft_bodies,
            &mut self.ccd,
            &grasps,
            &(),
        );
        for pair in self.narrow.contact_pairs() {
            let impulse = pair.total_impulse();
            if libm::hypot(impulse.x, impulse.y) < 3.0 {
                continue;
            }
            // Solver anchors are now body-relative. Report the world-space
            // midpoint, including contacts with world-attached field geometry.
            let point = pair.solver_manifolds().iter().find_map(|m| {
                let contact = m.data.solver_contacts.first()?;
                let (a, b) = m.data.solver_contact_world_points(contact, &self.bodies);
                Some((a + b) * 0.5)
            });
            if let Some(point) = point {
                for collider in [pair.collider1, pair.collider2] {
                    if let Some(body) = self.colliders[collider].parent() {
                        if let Some(i) = self.robot_owner(body) {
                            self.impacts.insert(i,json!({"robot":robots[i].id,"x":point.x,"y":point.y,"z":point.z,"impulse_n_s":impulse.length()}));
                        }
                    }
                }
            }
        }
        for (i, r) in robots.iter_mut().enumerate() {
            let h = self.handles[i];
            let pose = *self.bodies[h].position();
            let p = pose.translation;
            // R58: the highway no-go area behind a fly slope admits a robot that ran the
            // 17 degree slope from its low end to the crest; it may stay there or drive out.
            match fly_slope_progress(arena, p.x, p.y) {
                Some(s) if s < 0.25 && r.buffs.fly_pass == 0 => r.buffs.fly_pass = 1,
                Some(s) if s > 0.85 && r.buffs.fly_pass == 1 => r.buffs.fly_pass = 2,
                Some(_) => {}
                None => {
                    if !arena.forbidden.iter().any(|z| {
                        z.kind == RestrictedAreaKind::Highway && in_zone_rect(z, p.x, p.y, 0.0)
                    }) {
                        r.buffs.fly_pass = 0;
                    }
                }
            }
            let illegal = r.role != "aerial"
                && arena.forbidden.iter().any(|z| {
                    forbidden_for(z, &r.team, r.buffs.fly_pass) && in_zone_rect(z, p.x, p.y, 0.0)
                });
            if illegal {
                // The edge of a no-go area is a wall, not a floor: gravity still acts on a
                // robot that reaches it in the air.
                let fall = self.bodies[h].linvel().z;
                self.bodies[h]
                    .set_translation(Vector::new(self.last[i][0], self.last[i][1], p.z), true);
                self.bodies[h].set_linvel(Vector::new(0., 0., fall), true);
            }
            if let Some(arms) = self.articulated_arms.get(&i) {
                if arms.readback(
                    &mut self.multibody,
                    &mut self.bodies,
                    r,
                    &self.designs[i],
                    illegal,
                ) {
                    arms.sync_shapes(
                        &self.bodies,
                        &mut self.colliders,
                        &mut self.broad,
                        &self.parameters,
                    );
                }
            }
            let body = &self.bodies[h];
            let p = body.translation();
            let v = body.linvel();
            let rot = body.rotation();
            let (heading, _, _) = rot.to_euler(EulerRot::ZYX);
            r.x = p.x;
            r.y = p.y;
            r.z = p.z;
            r.vx = v.x;
            r.vy = v.y;
            r.vz = v.z;
            // Preserve a safe local angle if hull rotation would sweep a stationary
            // world-space barrel into the arm between servo updates.
            if r.role == "heavy"
                && matches!(r.weapon.launcher.as_str(), "fitted" | "installed")
                && !interlocks::gun_clear(&self.designs[i], r, r.aim - heading, r.pitch)
            {
                r.aim += heading - r.heading;
                r.weapon.launcher_interlock = true;
            }
            r.heading = heading;
            r.weapon.launcher_interlock |= interlocks::obstructed_exit(r);
            r.quaternion = rot.to_array();
            r.angular_velocity = [body.angvel().x, body.angvel().y, body.angvel().z];
            r.chassis.upright = (body.rotation() * Vector::Z).z;
            r.chassis.tipped = r.role != "aerial" && r.chassis.upright < 0.5;
            if let Some(hip) = r.wheel_legs.hip_angle.as_mut() {
                *hip = self.leg_controls[i]
                    .serial_drive
                    .as_ref()
                    .map_or(self.leg_controls[i].hip_angle, |pair| pair.swing());
            }
            r.wheel_legs.self_righting = self.leg_controls[i].righting;
            if let Some(arms) = self.articulated_arms.get(&i) {
                arms.tool_tips(&self.bodies, r);
            }
            self.last[i] = [r.x, r.y, r.z];
        }
        // 2027 aerial robots: read their bodies back.
        for (i, r) in robots.iter_mut().enumerate() {
            for (k, handle) in self.drone_bodies[i].iter().enumerate() {
                let body = &self.bodies[*handle];
                let (p, v) = (body.translation(), body.linvel());
                let d = &mut r.aerial.drones[k];
                d.x = p.x;
                d.y = p.y;
                d.z = p.z;
                d.vx = v.x;
                d.vy = v.y;
                d.vz = v.z;
            }
        }
        for i in 0..robots.len() {
            let Some(j) = self.rescuing[i] else { continue };
            let body = &self.bodies[self.handles[j]];
            let level = (body.rotation() * Vector::Z).z;
            if level >= self.designs[i].arms[0].rescue_upright_cos && body.angvel().length() < 0.8 {
                self.grasps[i] = None;
                self.rescuing[i] = None;
                robots[i].arms.rescue_contact = false;
                self.arm_events
                    .push(json!({"type":"rescue_complete","robot":ids[i],"target":ids[j]}));
            }
        }
    }

    /// Force the gripper applies at the grasp point: it rolls the robot about the
    /// horizontal axis that brings its up vector back to vertical, at a limited rate.
    fn righting_force(&self, i: usize, j: usize, grasp: Vector, mass: f64) -> Vector {
        let body = &self.bodies[self.handles[j]];
        let rotation = *body.rotation();
        let up = rotation * Vector::Z;
        let mut axis = up.cross(Vector::Z);
        if axis.length() < 0.05 {
            // Upside down: roll about the chassis length axis first.
            axis = rotation * Vector::X;
            axis.z = 0.0;
        }
        if axis.length() < 1e-6 {
            return Vector::ZERO;
        }
        let axis = axis.normalize();
        let tangent = axis.cross(grasp - body.center_of_mass());
        // A lift trades some horizontal push for vertical traction, keeping
        // the victim in reach instead of sliding it across the field.
        let pull = Vector::new(tangent.x, tangent.y, tangent.z * 2.).normalize_or_zero();
        let lever = tangent.dot(pull);
        if lever < 0.04 {
            return Vector::ZERO;
        }
        let d = &self.designs[j];
        let tilt = libm::acos(up.z.clamp(-1.0, 1.0));
        let local = rotation.inverse() * axis;
        let inertia = (local * local).dot(Vector::from(d.body.inertia_kgm2)) + mass * 0.06;
        let spin = body.angvel().dot(axis);
        // Gravity holds the robot on its side until the centre of mass passes the wheel line.
        let gravity = mass
            * 9.81
            * (Vector::from(d.body.com_m).z * libm::sin(tilt)
                - d.drive.track_m * 0.5 * libm::cos(tilt))
            .max(0.0);
        let torque = inertia * 9.0 * ((1.8 * tilt).min(1.0) - spin) + gravity;
        let limit = self.designs[i].arms[0].grip_force_max_n;
        pull * (torque / lever).clamp(-limit, limit)
    }

    pub fn design(&self, i: usize) -> &Hardware {
        &self.designs[i]
    }
    /// Developer fixtures and tests: put a flying aerial robot at a point with a velocity.
    pub fn place_drone(&mut self, robot: usize, drone: usize, at: [f64; 3], v: [f64; 3]) {
        let handle = self.drone_bodies[robot][drone];
        let body = &mut self.bodies[handle];
        body.set_body_type(RigidBodyType::Dynamic, true);
        body.set_translation(Vector::from(at), true);
        body.set_linvel(Vector::from(v), true);
    }
    pub fn set_drone_velocity(&mut self, robot: usize, drone: usize, v: [f64; 3]) {
        if let Some(handle) = self.drone_bodies.get(robot).and_then(|b| b.get(drone)) {
            self.bodies[*handle].set_linvel(Vector::from(v), true);
        }
    }
    /// Flight control of a hangar's aerial robots for one physics substep (S75-S80 hardware,
    /// rules 3.2.1). Commands come from the aerial system's action: `drones` maps the robot's
    /// index (1..4) to {"launch":true} / {"move":[x,y,z]} / {"goto":[x,y,z]} / {"dock":true} /
    /// {"land":true}. Thrust is limited by the motors and a tilt limit, power drains the 4 Wh
    /// battery, and a robot without battery or guard integrity falls and stays down.
    fn drive_drones(
        &mut self,
        i: usize,
        arena: &Arena,
        r: &mut Robot,
        controls: &DroneControls,
        now: f64,
    ) {
        let d = &self.designs[i].hangar().drone;
        let (mass, radius, speed, climb) =
            (d.mass_kg, d.radius_m, d.speed_reference_mps, d.climb_mps);
        let (thrust_max, tilt) = (d.thrust_max_n, d.tilt_limit_rad);
        let disc = d.rotor_count * std::f64::consts::PI * d.rotor_radius_m.powi(2);
        // The dedicated safety receiver is independent of the strategy and
        // room transport. Silence from an autonomous controller is normal.
        if let Some(stopped) = controls.rotors_stopped {
            r.aerial.rotors_stopped = stopped;
        }
        let yaw = Rotation::from_axis_angle(Vector::Z, r.heading);
        for k in 0..r.aerial.drones.len() {
            let handle = self.drone_bodies[i][k];
            let dr = r.aerial.drones[k].clone();
            let cmd = controls.aircraft.get(k).copied().unwrap_or_default();
            let body = &mut self.bodies[handle];
            body.reset_forces(true);
            let p = body.translation();
            let v = body.linvel();
            let usable = !r.aerial.rotors_stopped
                && dr.battery_wh > 0.0
                && dr.integrity > 1e-9
                && r.alive
                && !r.referee.red_card;
            match dr.state.as_str() {
                "docked" => {
                    r.aerial.drones[k].quaternion = yaw.to_array();
                    body.set_body_type(RigidBodyType::KinematicPositionBased, true);
                    body.set_next_kinematic_translation(Vector::new(
                        dr.dock[0], dr.dock[1], dr.dock[2],
                    ));
                    body.set_linvel(Vector::ZERO, true);
                    if usable && cmd.launch {
                        body.set_body_type(RigidBodyType::Dynamic, true);
                        r.aerial.drones[k].state = "flying".into();
                        r.aerial.drones[k].launch_until = now + 0.6;
                    }
                    r.aerial.drones[k].power_w = 0.0;
                    continue;
                }
                "disabled" => {
                    body.set_body_type(RigidBodyType::Dynamic, true);
                    r.aerial.drones[k].power_w = 0.0;
                    continue;
                }
                "down" => {
                    body.set_body_type(RigidBodyType::Dynamic, true);
                    r.aerial.drones[k].power_w = 0.0;
                    if !usable || !cmd.launch {
                        continue;
                    }
                    r.aerial.drones[k].state = "flying".into();
                    r.aerial.drones[k].launch_until = now + 0.4;
                }
                _ => {
                    if body.body_type() != RigidBodyType::Dynamic {
                        body.set_body_type(RigidBodyType::Dynamic, true);
                    }
                }
            }
            if !usable {
                r.aerial.drones[k].state = if dr.integrity <= 1e-9 {
                    "disabled".into()
                } else {
                    "down".into()
                };
                r.aerial.drones[k].power_w = 0.0;
                continue;
            }
            let ground = field_height(arena, p.x, p.y, true);
            let ceiling = 2.35;
            let dock = Vector::new(dr.dock[0], dr.dock[1], dr.dock[2]);
            let mut wanted = Vector::ZERO;
            if now < dr.launch_until {
                wanted.z = climb;
            } else if matches!(cmd.flight, FlightCommand::Land) {
                wanted = Vector::new(0.0, 0.0, -0.6);
                if p.z - ground < radius + 0.04 && v.length() < 0.3 {
                    r.aerial.drones[k].state = "down".into();
                    continue;
                }
            } else if matches!(cmd.flight, FlightCommand::Dock) {
                let above = dock + Vector::new(0.0, 0.0, 0.3);
                let flat = Vector::new(dock.x - p.x, dock.y - p.y, 0.0);
                // Approach from directly above. At maximum span a 150 mm
                // cell leaves only 3 mm to each wall of the 141 mm duct cage.
                if flat.length() > 0.002 || v.xy().length() > 0.018 {
                    wanted = (above - p) * 2.0;
                } else {
                    wanted = (dock - p) * 1.5;
                    if (dock - p).length() < 0.008 && v.length() < 0.08 {
                        r.aerial.drones[k].quaternion = yaw.to_array();
                        r.aerial.drones[k].state = "docked".into();
                        body.set_body_type(RigidBodyType::KinematicPositionBased, true);
                        body.set_next_kinematic_translation(dock);
                        continue;
                    }
                }
            } else if let FlightCommand::Goto([x, y, z]) = cmd.flight {
                let target = Vector::new(x.unwrap_or(p.x), y.unwrap_or(p.y), z.unwrap_or(p.z));
                wanted = (target - p) * 2.2;
            } else if let FlightCommand::Move([x, y, z]) = cmd.flight {
                wanted = Vector::new(x * speed, y * speed, z * climb);
            }
            // Speed limits, the field ceiling (2.4 m fence) and ground clearance.
            let flat = Vector::new(wanted.x, wanted.y, 0.0);
            if flat.length() > speed {
                let scale = speed / flat.length();
                wanted.x *= scale;
                wanted.y *= scale;
            }
            wanted.z = wanted.z.clamp(-climb, climb);
            if p.z > ceiling - 0.1 {
                wanted.z = wanted.z.min(-(p.z - ceiling + 0.1) * 3.0);
            }
            if p.z < ground + radius + 0.12 {
                wanted.z = wanted.z.max((ground + radius + 0.12 - p.z) * 4.0);
            }
            let recovering = now < dr.recover_until;
            let gain = if recovering { 1.2 } else { 4.0 };
            let mut force = (wanted - v) * mass * gain + Vector::new(0.0, 0.0, mass * 9.81);
            // Body drag of the guarded frame.
            let area = (2.0 * radius).powi(2) * 0.6;
            force += v * (0.5 * 1.225 * 1.1 * area * v.length());
            force.z = force.z.max(0.0);
            let horizontal = libm::hypot(force.x, force.y);
            let maximum = force.z * libm::tan(tilt);
            if horizontal > maximum && horizontal > 0.0 {
                force.x *= maximum / horizontal;
                force.y *= maximum / horizontal;
            }
            let total = force.length();
            if total > thrust_max {
                force *= thrust_max / total;
            }
            let thrust = force.length();
            body.add_force(force - Vector::new(0.0, 0.0, 0.0), true);
            // Drag acts on the body itself.
            body.add_force(-v * (0.5 * 1.225 * 1.1 * area * v.length()), true);
            let power = libm::pow(thrust, 1.5)
                / (2.0 * 1.225 * disc.max(1e-6)).sqrt()
                / d.hover_efficiency.max(0.1)
                + d.avionics_w;
            let drone = &mut r.aerial.drones[k];
            drone.power_w = power;
            drone.battery_wh = (drone.battery_wh - power * PHYSICS_DT / 3600.0).max(0.0);
            // Attitude for display: the frame tilts with its thrust vector.
            let up = if thrust > 1e-6 {
                force / thrust
            } else {
                Vector::Z
            };
            let axis = Vector::Z.cross(up);
            let q = if axis.length() > 1e-9 {
                Rotation::from_axis_angle(
                    axis.normalize(),
                    libm::acos(Vector::Z.dot(up).clamp(-1.0, 1.0)),
                )
            } else {
                Rotation::IDENTITY
            };
            let q = q * yaw;
            drone.quaternion = q.to_array();
        }
        r.power.motor_power_w = r.aerial.drones.iter().map(|d| d.power_w).sum();
        r.power.power_w = 0.0;
    }
    pub fn take_arm_events(&mut self) -> Vec<Value> {
        std::mem::take(&mut self.arm_events)
    }

    /// Grasp point on the rescued robot's hull (its own frame): the reachable chassis
    /// edge that gives the most lifting leverage about the righting axis.
    fn choose_grasp(&self, i: usize, j: usize, engineer: &Pose) -> Option<Vector> {
        let arm = &self.designs[i].arms[0];
        let d = &self.designs[j];
        let body = &self.bodies[self.handles[j]];
        let pose = *body.position();
        let up = pose.rotation * Vector::Z;
        let mut axis = up.cross(Vector::Z);
        if axis.length() < 0.05 {
            axis = pose.rotation * Vector::X;
            axis.z = 0.0;
        }
        if axis.length() < 1e-6 {
            return None;
        }
        let axis = axis.normalize();
        let size = Vector::from(d.body.chassis_size_m);
        // Grippable body box: low mecanum frame, or the wheel-legged body at hip height.
        let (hx, hy, low, high) = if d.legs.is_some() {
            let hip = d.legs().hip_height_m;
            (
                size.x * 0.46 + 0.012,
                size.y * 0.42 + 0.012,
                hip - size.z / 2.0,
                hip + size.z / 2.0,
            )
        } else {
            (
                size.x * 0.42 + 0.012,
                size.y * 0.42 + 0.012,
                0.065,
                0.065 + size.z + 0.012,
            )
        };
        let base = Vector::from(arm.base_m);
        let (min_reach, max_reach) = arm_limit(arm, 2);
        let tool = arm.tool_length_m;
        let mut best: Option<(f64, Vector)> = None;
        let mast = engineer * Vector::new(base.x, base.y, base.z);
        let toward = Vector::new(
            mast.x - body.center_of_mass().x,
            mast.y - body.center_of_mass().y,
            0.0,
        );
        let mut candidates = Vec::new();
        for z in [low, high] {
            for (x, y) in [
                (1.0, 0.0),
                (-1.0, 0.0),
                (0.0, 1.0),
                (0.0, -1.0),
                (1.0, 1.0),
                (1.0, -1.0),
                (-1.0, 1.0),
                (-1.0, -1.0),
            ] {
                candidates.push(Vector::new(x * hx, y * hy, z));
            }
        }
        for c in candidates {
            let world = pose * c;
            // Only edges facing the engineer: the boom must not reach across the robot.
            let outward = Vector::new(
                world.x - body.center_of_mass().x,
                world.y - body.center_of_mass().y,
                0.0,
            );
            if outward.dot(toward) <= 0.02 * toward.length() {
                continue;
            }
            let tangent = axis.cross(world - body.center_of_mass());
            let lever = tangent.length();
            if lever < 0.05 {
                continue;
            }
            let local = engineer.inverse_transform_point(world);
            let reach = libm::hypot(local.x - base.x, local.y - base.y);
            if reach < min_reach + tool
                || reach > max_reach + tool * 0.75
                || !(0.1..=0.95).contains(&local.z)
            {
                continue;
            }
            // A reachable edge behind a wall is not a possible grip.
            let shoulder = engineer * arm_points(arm, &arm.stowed)[1];
            if !self.visible(
                i,
                j,
                [shoulder.x, shoulder.y, shoulder.z],
                [world.x, world.y, world.z],
            ) {
                continue;
            }
            let lift = (tangent.z / lever).max(0.0);
            // Prefer edges that rise as the robot rolls back: the gripper lifts, not shoves.
            let score = lever * (0.15 + lift) - 0.3 * reach;
            if best.map(|(s, _)| score > s).unwrap_or(true) {
                best = Some((score, c));
            }
        }
        best.map(|(_, c)| c)
    }

    fn charge_power(&self, arena: &Arena, r: &Robot, d: &Hardware, pose: &Pose) -> f64 {
        if !d.power.charge_receiver {
            return 0.0;
        }
        let Some(dock) = arena
            .charging_docks
            .as_ref()
            .and_then(|docks| docks.get(&r.team))
        else {
            return 0.;
        };
        let [x, y, z] = dock.transmitter;
        let target = Vector::new(x, y, z + height_at(arena, x, y));
        let size = Vector::from(d.body.chassis_size_m);
        let rx = pose * Vector::new(size.x / 2.0, 0.0, 0.16);
        let normal = pose.rotation * Vector::new(1.0, 0.0, 0.0);
        let dock_normal = Vector::from(dock.normal);
        let target = target + dock_normal * 0.24;
        if (rx - target).length() <= 0.03
            && normal.dot(dock_normal) < -0.98
            && libm::hypot(r.vx, r.vy) < 0.08
        {
            100.0
        } else {
            0.0
        }
    }

    pub fn recoil(&mut self, index: usize, impulse: Vector, point: Vector) {
        if let Some(arms) = self.articulated_arms.get(&index) {
            arms.recoil(&mut self.multibody, &mut self.bodies, impulse, point);
        } else {
            self.bodies[self.handles[index]].apply_impulse_at_point(impulse, point, true);
        }
    }
    pub fn velocity_at_point(&self, index: usize, point: [f64; 3]) -> Vector {
        self.bodies[self.handles[index]].velocity_at_point(Vector::from(point))
    }
    pub fn take_impacts(&mut self) -> Vec<Value> {
        std::mem::take(&mut self.impacts).into_values().collect()
    }
    pub fn refresh_velocities(&self, robots: &mut [Robot]) {
        for (i, r) in robots.iter_mut().enumerate() {
            let b = &self.bodies[self.handles[i]];
            r.vx = b.linvel().x;
            r.vy = b.linvel().y;
            r.vz = b.linvel().z;
            r.angular_velocity = [b.angvel().x, b.angvel().y, b.angvel().z];
        }
    }
    fn robot_owner(&self, body: RigidBodyHandle) -> Option<usize> {
        self.handles
            .iter()
            .position(|h| *h == body)
            .or_else(|| self.arm_body_owner(body))
    }

    // A ray may start inside a moving arm. Ignore the entire firing or
    // observing machine, but keep another robot's links as solid cover.
    // Drones have a separate projectile sweep and remain visible to cameras.
    fn robot_ray(
        &self,
        source: usize,
        ray: &Ray,
        projectile: bool,
    ) -> Option<(ColliderHandle, f64)> {
        let predicate = |_: ColliderHandle, collider: &Collider| {
            let Some(body) = collider.parent() else {
                return true;
            };
            if self.arm_body_owner(body) == Some(source) {
                return false;
            }
            !projectile || !self.drone_bodies.iter().any(|bay| bay.contains(&body))
        };
        let mut filter = QueryFilter::default().predicate(&predicate);
        if let Some(root) = self.handles.get(source) {
            filter = filter.exclude_rigid_body(*root);
        }
        self.queries(filter).cast_ray(ray, 1.0, true)
    }

    pub fn visible(&self, observer: usize, target: usize, origin: [f64; 3], end: [f64; 3]) -> bool {
        let start = Vector::from(origin);
        let ray = Ray::new(start, Vector::from(end) - start);
        match self.robot_ray(observer, &ray, false) {
            Some((h, _)) => {
                self.colliders[h]
                    .parent()
                    .and_then(|body| self.robot_owner(body))
                    == Some(target)
            }
            None => true,
        }
    }

    pub fn visible_point(&self, observer: usize, origin: [f64; 3], end: [f64; 3]) -> bool {
        let start = Vector::from(origin);
        let ray = Ray::new(start, Vector::from(end) - start);
        self.robot_ray(observer, &ray, false)
            .is_none_or(|(_, toi)| toi >= 1.0 - 1e-7)
    }

    pub fn update_base_covers(&mut self, bases: &BTreeMap<String, Base>) {
        for (team, handle, index) in &self.base_covers {
            let w = structures::covers(&bases[team])[*index].clone();
            self.colliders[*handle].set_position(Pose::new(
                Vector::new(w.x + w.w / 2.0, w.y + w.h / 2.0, w.bottom + w.height / 2.0),
                Vector::new(0.0, 0.0, w.rotation),
            ));
            self.broad.set_aabb(
                &self.parameters,
                *handle,
                self.colliders[*handle].compute_broad_phase_aabb(&self.parameters, &self.bodies),
            );
        }
    }
    pub fn solid_hit(&self, source: usize, origin: [f64; 3], delta: [f64; 3]) -> Option<f64> {
        let ray = Ray::new(Vector::from(origin), Vector::from(delta));
        self.robot_ray(source, &ray, true).map(|(_, t)| t)
    }
}

/// Bevels in the 2027 field use perpendicular offsets (s27_inset).
/// The assembly skirt has varying pitches and uses explicit ramp polygons.
fn ramp_inset(points: &[[f64; 2]], distance: f64, offset_edges: bool) -> Vec<[f64; 2]> {
    if !offset_edges {
        // Preserve the 2026 geometry produced by chapter4.py.
        let cx = points.iter().map(|p| p[0]).sum::<f64>() / points.len() as f64;
        let cy = points.iter().map(|p| p[1]).sum::<f64>() / points.len() as f64;
        let apothem = (0..points.len())
            .map(|i| {
                let a = points[i];
                let b = points[(i + 1) % points.len()];
                ((cx - a[0]) * (b[1] - a[1]) - (cy - a[1]) * (b[0] - a[0])).abs()
                    / (libm::hypot(b[0] - a[0], b[1] - a[1]))
            })
            .fold(f64::INFINITY, f64::min);
        let scale = (1.0 - distance / apothem).max(0.02);
        return points
            .iter()
            .map(|p| [cx + (p[0] - cx) * scale, cy + (p[1] - cy) * scale])
            .collect();
    }
    let n = points.len();
    let winding = polygon_winding(points);
    let inward = |i: usize| {
        let a = points[i];
        let b = points[(i + 1) % n];
        let (x, y) = (b[0] - a[0], b[1] - a[1]);
        let f = winding / libm::hypot(x, y);
        [-y * f, x * f]
    };
    (0..n)
        .map(|i| {
            let a = inward((i + n - 1) % n);
            let b = inward(i);
            let t = distance / (1. + a[0] * b[0] + a[1] * b[1]);
            [
                points[i][0] + t * (a[0] + b[0]),
                points[i][1] + t * (a[1] + b[1]),
            ]
        })
        .collect()
}

/// Keep both caps of a terrain slab on the two actual planes of the court.
/// Clipping each triangle also handles a concave outline whose intersection
/// with the ridge consists of several disjoint intervals. Only the original
/// perimeter gets vertical walls, never the newly introduced centreline.
fn terrain_slab(
    points: &[[f64; 2]],
    heights: &[f64],
    bottom: f64,
    arena: &Arena,
) -> (Vec<Vector>, Vec<[u32; 3]>) {
    let ridge = arena.height * 0.5;
    let slope = libm::tan(arena.floor_slope_deg.to_radians());
    let floor = |y: f64| y.min(arena.height - y) * slope;
    let mut xy = points.to_vec();
    let mut z = heights.to_vec();
    let mut cuts = std::collections::BTreeMap::<(usize, usize), u32>::new();
    let mut cap = Vec::new();
    let clockwise = polygon_winding(points) < 0.;
    for tri in triangulate(points, clockwise) {
        let below = tri.iter().any(|&i| points[i as usize][1] < ridge);
        let above = tri.iter().any(|&i| points[i as usize][1] > ridge);
        // Match s27_prism. The 2026 chapter-4 GLB uses c4_prism without
        // the centre cut, including on the two central access steps.
        if arena.season != "2027" || slope == 0. || !below || !above {
            cap.push(tri);
            continue;
        }
        for half in [-1., 1.] {
            let mut face = Vec::with_capacity(4);
            for edge in 0..3 {
                let a = tri[edge] as usize;
                let b = tri[(edge + 1) % 3] as usize;
                let u = points[a][1] - ridge;
                let v = points[b][1] - ridge;
                if u * half >= 0. {
                    face.push(a as u32);
                }
                if u * v < 0. {
                    let cut = cuts.entry((a.min(b), a.max(b))).or_insert_with(|| {
                        let t = u / (u - v);
                        xy.push([points[a][0] + t * (points[b][0] - points[a][0]), ridge]);
                        z.push(heights[a] + t * (heights[b] - heights[a]));
                        (xy.len() - 1) as u32
                    });
                    face.push(*cut);
                }
            }
            for k in 2..face.len() {
                cap.push([face[0], face[k - 1], face[k]]);
            }
        }
    }
    let count = xy.len() as u32;
    let mut vertices: Vec<_> = xy
        .iter()
        .zip(z)
        .map(|(p, h)| Vector::new(p[0], p[1], floor(p[1]) + h))
        .collect();
    vertices.extend(
        xy.iter()
            .map(|p| Vector::new(p[0], p[1], floor(p[1]) + bottom)),
    );
    let mut indices = cap.clone();
    indices.extend(
        cap.iter()
            .map(|t| [t[2] + count, t[1] + count, t[0] + count]),
    );
    // The cap triangulator normalizes its winding. Orient the side
    // walls outward too, including the split edges across the ridge.
    let mut wall = |a: u32, b: u32| {
        let (a, b) = if clockwise { (b, a) } else { (a, b) };
        indices.push([a, a + count, b]);
        indices.push([b, a + count, b + count]);
    };
    for i in 0..points.len() {
        let j = (i + 1) % points.len();
        if let Some(&cut) = cuts.get(&(i.min(j), i.max(j))) {
            wall(i as u32, cut);
            wall(cut, j as u32);
        } else {
            wall(i as u32, j as u32);
        }
    }
    (vertices, indices)
}

#[cfg(test)]
mod terrain_contact_tests {
    use super::*;

    #[test]
    fn suspension_casts_land_on_each_assembly_slope_and_the_continuous_rim() {
        let engine = Engine::new(15, 30., "rmuc2027").unwrap();
        let world = engine.physics.as_ref().unwrap();
        let check = |x, y, above_floor: f64| {
            let floor = f64::min(y, 15. - y) * engine.arena.floor_slope_deg.to_radians().tan();
            let level = floor + above_floor;
            assert!((height_at(&engine.arena, x, y) - level).abs() < 1e-6);
            let drop = world
                .solid_hit(0, [x, y, level + 0.04], [0., 0., -0.10])
                .unwrap();
            assert!(
                (drop * 0.10 - 0.04).abs() < 1e-6,
                "ground gap at {x}, {y}: {drop}"
            );
        };
        let ramps = engine
            .arena
            .terrain
            .iter()
            .filter(|t| t.id.starts_with("assembly_ramp_"));
        assert_eq!(ramps.clone().count(), 8);
        for ramp in ramps {
            // Each quadrilateral runs from the crown edge to the toe.
            let p = &ramp.polygon;
            for f in [0.1, 0.5, 0.9] {
                let at = |k: usize| ((p[0][k] + p[1][k]) * f + (p[2][k] + p[3][k]) * (1. - f)) / 2.;
                check(at(0), at(1), 0.3 + 0.1 * f);
            }
        }
        for (x, y) in [
            (12.28, 2.33),
            (10.06, 5.54),
            (10.06, 7.5),
            (10.06, 9.9),
            (10.56, 11.4),
            (10.64, 11.4),
            (9.94, 12.65),
        ] {
            check(x, y, 0.4);
            check(28. - x, 15. - y, 0.4);
        }
    }

    #[test]
    fn collision_skin_matches_the_visible_2027_highland_on_both_sides_of_the_ridge() {
        let arena = &config().maps["rmuc2027"];
        let slab = arena
            .terrain
            .iter()
            .find(|t| t.id == "central_highland")
            .unwrap();
        let (vertices, faces) = terrain_slab(
            &slab.polygon,
            &vec![slab.elevation; slab.polygon.len()],
            -0.02,
            arena,
        );
        let mesh = SharedShape::trimesh(vertices, faces).unwrap();
        for (x, y) in [
            (11.0875, 8.0621),
            (16.78, 8.89),
            (11., 6.95),
            (11., 7.5),
            (16.7, 7.5001),
        ] {
            let ray = Ray::new(Vector::new(x, y, 2.), -Vector::Z);
            let contact = mesh.cast_local_ray(&ray, 2., true).unwrap();
            let expected = height_at(arena, x, y);
            assert!(
                (2. - contact - expected).abs() < 1e-6,
                "({x},{y}) {} vs {expected}",
                2. - contact
            );
        }
    }
}

fn polygon_winding(points: &[[f64; 2]]) -> f64 {
    (0..points.len())
        .map(|i| {
            let a = points[i];
            let b = points[(i + 1) % points.len()];
            a[0] * b[1] - b[0] * a[1]
        })
        .sum::<f64>()
        .signum()
}

fn triangulate(points: &[[f64; 2]], clockwise: bool) -> Vec<[u32; 3]> {
    let mut ids: Vec<usize> = (0..points.len()).collect();
    if clockwise {
        ids.reverse();
    }
    let mut triangles = Vec::new();
    let cross = |a: [f64; 2], b: [f64; 2], c: [f64; 2]| {
        (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
    };
    while ids.len() > 3 {
        let mut ear = None;
        for i in 0..ids.len() {
            let a = ids[(i + ids.len() - 1) % ids.len()];
            let b = ids[i];
            let c = ids[(i + 1) % ids.len()];
            if cross(points[a], points[b], points[c]) <= 1e-10 {
                continue;
            }
            let inside = ids.iter().any(|&j| {
                j != a
                    && j != b
                    && j != c
                    && cross(points[a], points[b], points[j]) >= -1e-9
                    && cross(points[b], points[c], points[j]) >= -1e-9
                    && cross(points[c], points[a], points[j]) >= -1e-9
            });
            if !inside {
                ear = Some((i, [a as u32, b as u32, c as u32]));
                break;
            }
        }
        let (i, t) = ear.expect("simple non-self-intersecting field polygon");
        triangles.push(t);
        ids.remove(i);
    }
    if ids.len() == 3 {
        triangles.push([ids[0] as u32, ids[1] as u32, ids[2] as u32]);
    }
    triangles
}

pub fn armor_hit(r: &Robot, origin: [f64; 3], delta: [f64; 3]) -> Option<(f64, usize)> {
    if r.role == "aerial" {
        return None;
    }
    let rotation = q(r);
    let inverse = rotation.inverse();
    let p = inverse * Vector::new(origin[0] - r.x, origin[1] - r.y, origin[2] - r.z);
    let v = inverse * Vector::from(delta);
    let mut best = None;
    let plates = &r.armor_plates;
    for face in 0..4 {
        let plate = plates.armor_planes.as_ref().map_or_else(
            || {
                let side = face % 2 == 1;
                let mut z = plates.armor_center_z_m;
                let mut offset = plates.armor_mount_offset_m;
                if side {
                    z = plates.armor_side_center_z_m.unwrap_or(z);
                    offset = plates.armor_side_mount_offset_m.unwrap_or(offset);
                }
                let distance =
                    r.chassis.chassis_size_m[face % 2] / 2. - plates.armor_inset_m + offset;
                let width = if r.role == "hero" { 0.23 } else { 0.135 };
                robot_geometry::plate(
                    face,
                    distance,
                    z,
                    plates.armor_hit_face_offset_m,
                    width / 2.,
                )
            },
            |specs| specs[face],
        );
        let center = Vector::from(plate.center);
        let normal = Vector::from(plate.normal);
        let approach = v.dot(normal);
        if approach >= -1e-10 {
            continue;
        }
        let t = (center - p).dot(normal) / approach;
        if !(0.0..=1.0).contains(&t) {
            continue;
        }
        let offset = p + v * t - center;
        let horizontal = offset.dot(Vector::from(plate.right));
        let vertical = offset.dot(Vector::from(plate.up));
        if horizontal.abs() <= plate.half_w
            && vertical.abs() <= plate.half_h
            && best.map(|(time, _)| t < time).unwrap_or(true)
        {
            best = Some((t, face));
        }
    }
    best
}

pub fn armor_normal(r: &Robot, face: usize) -> Vector {
    if let Some(planes) = &r.armor_plates.armor_planes {
        return q(r) * Vector::from(planes[face].normal);
    }
    let a = face as f64 * std::f64::consts::FRAC_PI_2;
    let tilt = 15.0_f64.to_radians();
    q(r) * Vector::new(
        libm::cos(a) * libm::cos(tilt),
        libm::sin(a) * libm::cos(tilt),
        libm::sin(tilt),
    )
}
pub fn face_at_point(r: &Robot, point: [f64; 3]) -> usize {
    let local = q(r).inverse() * Vector::new(point[0] - r.x, point[1] - r.y, point[2] - r.z);
    if let Some(planes) = &r.armor_plates.armor_planes {
        // Damage cooldowns and angle checks use the same physical face as
        // the ray test, even for a plate mounted outside its former quadrant.
        let mut nearest = (f64::INFINITY, 0);
        for (i, plate) in planes.iter().enumerate() {
            let p = local - Vector::from(plate.center);
            let dx = (p.dot(Vector::from(plate.right)).abs() - plate.half_w).max(0.);
            let dy = (p.dot(Vector::from(plate.up)).abs() - plate.half_h).max(0.);
            let dz = p.dot(Vector::from(plate.normal));
            let d2 = dx * dx + dy * dy + dz * dz;
            if d2 < nearest.0 {
                nearest = (d2, i);
            }
        }
        return nearest.1;
    }
    (libm::atan2(local.y, local.x).rem_euclid(std::f64::consts::TAU) / std::f64::consts::FRAC_PI_2)
        .round() as usize
        % 4
}

pub fn muzzle(r: &Robot) -> ([f64; 3], [f64; 3]) {
    let yaw = r.aim - r.heading;
    let local = Vector::new(
        libm::cos(yaw) * libm::cos(r.pitch),
        libm::sin(yaw) * libm::cos(r.pitch),
        libm::sin(r.pitch),
    );
    let direction = q(r) * local;
    let pivot = q(r) * Vector::new(0.0, 0.0, r.weapon.muzzle_height_m);
    let origin = Vector::new(r.x, r.y, r.z) + pivot + direction * r.weapon.muzzle_reach_m;
    (
        [origin.x, origin.y, origin.z],
        [direction.x, direction.y, direction.z],
    )
}

#[cfg(test)]
mod dynamics_tests;
