//! Two-link planar serial legs. The Rapier body carries the complete mass and locked
//! inertia. Internal DOFs use reflected (relative) inertias, not more body mass.
//! The two coordinates on each side are swing and hip-to-axle distance.
//! Virtual work through the 2R Jacobian maps them to independent motor shafts.
use super::{Hardware, Robot, Vector, PHYSICS_DT as DT};

use crate::robot_geometry::SerialMotor as Motor;

const AXLE_MASS: f64 = 0.65;
/// Hip swing servo, N·m per rad/s of rate error.
const SWING_GAIN: f64 = 5.;
/// Bandwidth of the length servo while the tyre is off the ground, rad/s.
const FLIGHT_BANDWIDTH: f64 = 60.;

impl Motor {
    fn limit(self, request: f64, speed: f64, watts: f64) -> f64 {
        // Opposing current remains available at no-load speed for braking.
        let voltage = (1. - request.signum() * speed / self.no_load).clamp(0., 1.);
        let current_limit = self.stall * voltage;
        let limit =
            current_limit.min(watts.min(self.watts) * self.efficiency / speed.abs().max(0.01));
        request.clamp(-limit, limit)
    }

    fn draw(self, torque: f64, speed: f64) -> f64 {
        // Dissipative braking. Copper loss stays nonzero at stall.
        (torque * speed).max(0.) / self.efficiency
            + 0.04 * self.watts * (torque / self.stall).powi(2)
    }
}

#[derive(Clone, Copy)]
struct Geometry {
    a: f64,
    b: f64,
}
impl Geometry {
    fn new(d: &Hardware) -> Self {
        Self {
            a: d.serial_spec().leg_upper_m,
            b: d.serial_spec().leg_lower_m,
        }
    }
    fn angles(self, swing: f64, length: f64) -> [f64; 2] {
        let (a, b) = (self.a, self.b);
        let hip =
            libm::acos(((a * a + length * length - b * b) / (2. * a * length)).clamp(-1., 1.));
        let knee = -libm::acos(((length * length - a * a - b * b) / (2. * a * b)).clamp(-1., 1.));
        [swing + hip, knee]
    }
    // qdot = [[1,h],[0,k]] * [swing_rate,extension_rate]. Therefore the
    // generalized torque and axial force are (tau_h, h*tau_h + k*tau_k).
    fn jacobian(self, l: f64) -> [f64; 2] {
        let (a, b) = (self.a, self.b);
        let cosine = ((l * l - a * a - b * b) / (2. * a * b)).clamp(-1., 1.);
        let k = l / (a * b * libm::sqrt((1. - cosine * cosine).max(1e-8)));
        let h = -(l * l + b * b - a * a) / (2. * l * l) * k;
        [h, k]
    }
}
pub(crate) fn initial_length(d: &Hardware) -> f64 {
    d.legs().hip_height_m - d.drive.wheel_radius_m
}
pub(crate) fn initial_joints(d: &Hardware) -> [[f64; 2]; 2] {
    [Geometry::new(d).angles(0., initial_length(d)); 2]
}

#[derive(Clone, Copy, Default)]
pub(super) struct Leg {
    pub swing: f64,
    pub length: f64,
    omega: f64,
    extension: f64,
    wheel: f64,
    pub spin: f64,
    shaft: [f64; 3],
    torque: [f64; 3],
    // Last tyre wrench in the plane is a load on the next servo solve.
    traction: f64,
}

pub(super) struct Drive {
    pub legs: [Leg; 2],
    geometry: Geometry,
    turns: f64,
}

impl Drive {
    pub fn new(d: &Hardware) -> Self {
        Self {
            legs: [Leg {
                length: initial_length(d),
                ..Leg::default()
            }; 2],
            geometry: Geometry::new(d),
            turns: 0.,
        }
    }
    pub fn end_of_stroke(&self, max: f64, climbing: bool) -> bool {
        // A full jump uses the whole stroke. The stair controller unloads
        // 25 ms early to let the axle tuck before it catches the next riser.
        let lead = if climbing { 3. * DT } else { 0. };
        self.legs
            .iter()
            .any(|leg| leg.length + lead * leg.extension.max(0.) >= max)
    }
    pub fn swing(&self) -> f64 {
        let angle = (self.legs[0].swing + self.legs[1].swing) * 0.5;
        // Report straight within 5 mrad for legacy consumers.
        // Continuous encoders below always expose the exact pose.
        if angle.abs() < 0.005 {
            0.
        } else {
            angle
        }
    }
    // Keep the physical encoders continuous when the recovery state
    // machine starts a new turn relative to zero.
    pub fn unwrap(&mut self, goal: f64) {
        self.turns += goal;
        for leg in &mut self.legs {
            leg.swing -= goal;
        }
    }
    pub fn publish(&self, r: &mut Robot) {
        r.wheel_legs.serial_leg_joints = Some(
            self.legs
                .map(|l| self.geometry.angles(l.swing + self.turns, l.length)),
        );
        r.wheel_legs.wheel_angles = Some(self.legs.map(|l| l.wheel));
        r.wheel_legs.serial_motor_torques = Some(self.legs.map(|l| l.torque));
        r.wheel_legs.serial_motor_speeds = Some(self.legs.map(|l| l.shaft));
        r.chassis.wheel_angular_velocity = [self.legs[0].spin, self.legs[1].spin, 0., 0.];
    }

    /// Predict the free motor motion and solve the unilateral normal impulse
    /// against the measured ground. No positive load when the tyre is in flight.
    pub fn suspension(
        &mut self,
        index: usize,
        d: &Hardware,
        target: f64,
        swing: f64,
        thrust: f64,
        powered: bool,
        righting: bool,
        hit: Option<(f64, f64)>,
    ) -> f64 {
        let [hip_motor, knee_motor, _] = d.serial_spec().motors();
        let l = &mut self.legs[index];
        let [h, k] = self.geometry.jacobian(l.length);
        let min = d.legs().leg_min_m - 0.01;
        let max = d.legs().leg_max_m;
        let weight = d.body.mass_kg * 9.81;
        let rate = (40. * (swing - l.swing)).clamp(
            -d.serial_spec().hip_speed_rad_s,
            d.serial_spec().hip_speed_rad_s,
        );
        // Axial inertia at a fixed swing angle. The knee has to accelerate
        // the wheel and both reflected rotors as well as support the body.
        let c = hip_motor.inertia * h * h + knee_motor.inertia * k * k + AXLE_MASS;
        let spring = d.legs().leg_stiffness_npm * (target - l.length)
            - d.legs().leg_damping_nspm * l.extension;
        let push = if thrust > 0. {
            let acceleration = (2. * thrust / d.body.mass_kg - 9.81).max(0.);
            spring.max(thrust + c * acceleration)
        } else {
            spring
        };
        let requested = if righting {
            push.min(weight * 0.8)
        } else {
            push
        };
        // Project rotor inertias into the two independent coordinates. Invert
        // the symmetric 2x2 matrix B^T I B + diag(m L²,m) without allocations.
        let a = hip_motor.inertia + AXLE_MASS * l.length * l.length;
        let b = hip_motor.inertia * h;
        let det = a * c - b * b;
        // A short leg leaves little inertia about the hip. Schedule the servo gain so one
        // step never overshoots the commanded rate: past that the torque flips sign every
        // step, saturates the motor and leaves the balance loop without authority.
        let gain = SWING_GAIN.min(det / (c * DT));
        let target_torque = gain * (rate - l.omega);
        let speeds = [l.omega + h * l.extension, k * l.extension];
        let hip = if powered {
            hip_motor.limit(target_torque, speeds[0], hip_motor.watts)
        } else {
            0.
        };
        // Stance stiffness and damping are sized for the hull. In flight the knee only moves the
        // leg itself, so it tracks the length directly, still inside its torque and speed limits,
        // and cancels what the hip torque does to the length.
        let flying =
            !righting && thrust <= 0. && hit.map_or(true, |(length, _)| length > l.length + 0.005);
        let requested = if flying {
            let acceleration =
                FLIGHT_BANDWIDTH * (FLIGHT_BANDWIDTH * (target - l.length) - 2. * l.extension);
            (det * acceleration + b * hip) / a
        } else {
            requested
        };
        let knee = if powered {
            knee_motor.limit((requested - h * hip) / k, speeds[1], knee_motor.watts)
        } else {
            0.
        };
        l.torque = [hip, knee, 0.];
        let axial = if powered {
            h * hip + k * knee
        } else {
            spring * d.legs().leg_passive_ratio
        };
        // A limp gearbox still dissipates swing energy. With no drag a
        // loaded knee can spin the unpowered hip for the whole respawn
        // interval, repeatedly driving the wheel collider into the ground.
        // This passive moment draws no current and cannot reverse the shaft.
        let swing_torque = if powered {
            hip
        } else {
            -(SWING_GAIN * d.legs().leg_passive_ratio).min(gain) * l.omega
        };
        let moment = swing_torque - l.traction * l.length;
        let mut omega = l.omega + DT * (c * moment - b * axial) / det;
        let mut extension = l.extension + DT * (a * axial - b * moment) / det;
        let mut support = 0.;
        if let Some((length, normal_velocity)) = hit {
            // Compression is along the strut. The ray already follows the
            // current swing. A small compliant tyre stop avoids a rigid
            // impulse when the leg bottoms out on a step edge.
            let closing = extension - normal_velocity + (l.length - length.max(min)) / DT;
            let mass = det / a;
            let body_inv =
                1. / d.body.mass_kg + 0.25 * d.drive.track_m.powi(2) / d.body.inertia_kgm2[0];
            let reaction = (mass * closing / (DT * (1. + mass * body_inv))).max(0.);
            // The knee cannot hold the hull clear of the stop at the shortest leg lengths, so the
            // chassis rides on it there. Without the leg's own damping it bounces on every bump
            // until the tyres lose the floor, the heading and the speed.
            let stop = if righting || length >= min {
                0.
            } else {
                ((min - length) * 40000. - normal_velocity * d.legs().leg_damping_nspm).max(0.)
            };
            support = (reaction + stop).min(weight * if righting { 0.8 } else { 3. });
            let applied = reaction.min(support);
            extension -= DT * applied / mass;
            omega += DT * b * applied / det;
        }
        // End stops dissipate energy and leave the joint free to reverse.
        let knee_limit = knee_motor
            .no_load
            .min(knee_motor.watts * knee_motor.efficiency / knee.abs().max(0.001));
        let rate_limit = (knee_limit / k).min(if thrust > 0. {
            4.0
        } else {
            d.legs().leg_speed_mps * 2.
        });
        l.extension = extension.clamp(-rate_limit, rate_limit);
        l.length = (l.length + DT * l.extension).clamp(min, max);
        if l.length == min && l.extension < 0. || l.length == max && l.extension > 0. {
            l.extension = 0.;
        }
        let hip_limit = hip_motor
            .no_load
            .min(hip_motor.watts * hip_motor.efficiency / hip.abs().max(0.001));
        l.omega = (omega + h * l.extension).clamp(-hip_limit, hip_limit) - h * l.extension;
        l.swing += DT * l.omega;
        l.shaft = [l.omega + h * l.extension, k * l.extension, 0.];
        support
    }

    /// Distribute a torso moment over the hip pair (pitch) and differential
    /// knee thrust (roll). Only shaft authority left after extension/swing is
    /// available to the balancing and self-righting controllers.
    pub fn stance(&mut self, d: &Hardware, roll: f64, pitch: f64) -> Vector {
        let [hip_motor, knee_motor, _] = d.serial_spec().motors();
        let track = d.drive.track_m;
        let mut realised = Vector::ZERO;
        for (i, l) in self.legs.iter_mut().enumerate() {
            let side = if i == 0 { -1. } else { 1. };
            let [h, k] = self.geometry.jacobian(l.length);
            let old = l.torque;
            let hip = hip_motor.limit(old[0] - pitch * 0.5, l.shaft[0], hip_motor.watts);
            let hip_delta = hip - old[0];
            let knee = knee_motor.limit(
                old[1] + (side * roll / track - h * hip_delta) / k,
                l.shaft[1],
                knee_motor.watts,
            );
            l.torque[0] = hip;
            l.torque[1] = knee;
            realised.y -= hip_delta;
            realised.x += side * track * 0.5 * (h * hip_delta + k * (knee - old[1]));
        }
        realised
    }

    pub fn joint_watts(&self, d: &Hardware) -> f64 {
        let [hip_motor, knee_motor, _] = d.serial_spec().motors();
        self.legs
            .iter()
            .map(|l| {
                hip_motor.draw(l.torque[0], l.shaft[0]) + knee_motor.draw(l.torque[1], l.shaft[1])
            })
            .sum()
    }
}

impl Leg {
    pub fn hub_reaction(&self, d: &Hardware, previous_speed: f64) -> f64 {
        let hub = &d.serial_spec().motors()[2];
        -hub.inertia * (self.spin - previous_speed) / DT
    }
    /// Implicit tyre impulse from hub slip. The same patch force that drives
    /// the body brakes the rotor. Reserve lateral grip on the friction circle.
    pub fn drive(
        &mut self,
        d: &Hardware,
        request: f64,
        lateral: f64,
        speed: f64,
        load: f64,
        powered: bool,
        budget: f64,
        brake: bool,
    ) -> (f64, f64, f64) {
        let hub = &d.serial_spec().motors()[2];
        let radius = d.drive.wheel_radius_m;
        let old = self.spin;
        let drag = if powered {
            0.
        } else {
            -old.signum()
                * (d.drive.coast_friction * load * radius).min(old.abs() * hub.inertia / DT)
        };
        let desired = if brake {
            request * radius - old * 0.06
        } else {
            request * radius
        };
        let torque = if !powered {
            0.
        } else if desired * old < 0. && old.abs() * 2. * hub.inertia >= desired.abs() * DT {
            // Dynamic braking heats the windings and dump resistor, subject
            // to the drive's own current and dissipation limits. A reversal
            // that would do net positive work still uses the input budget.
            hub.limit(desired, old, hub.watts)
        } else {
            // Reserve copper losses and the rotor's own acceleration. Bound
            // the midpoint work even on the first step from a stopped hub.
            let copper = 0.04 * hub.watts / (hub.stall * hub.stall);
            let quadratic = copper + DT / (2. * hub.inertia * hub.efficiency);
            let linear = (desired.signum() * old).max(0.) / hub.efficiency;
            let power_torque = 2. * budget
                / (linear + libm::sqrt(linear * linear + 4. * quadratic * budget)).max(1e-10);
            hub.limit(desired, old, budget)
                .clamp(-power_torque, power_torque)
        };
        let free = old + (torque + drag) * DT / hub.inertia;
        let cap = d.drive.tire_friction * load;
        let side = lateral.clamp(-cap, cap);
        let forward = libm::sqrt((cap * cap - side * side).max(0.));
        let force = ((free * radius - speed)
            / (DT * (radius * radius / hub.inertia + 2. / d.body.mass_kg)))
            .clamp(-forward, forward);
        self.traction = force;
        let max_spin = hub
            .no_load
            .min(hub.watts * hub.efficiency / torque.abs().max(0.001));
        self.spin = (free - force * radius * DT / hub.inertia).clamp(-max_spin, max_spin);
        self.wheel += (old + self.spin) * DT * 0.5;
        self.shaft[2] = self.spin;
        self.torque[2] = torque;
        (force, side, hub.draw(torque, (old + self.spin) * 0.5))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Deployment, Engine};
    use serde_json::{json, Value};
    fn scenario() -> Engine {
        let lineup = |model| {
            [(1, 2712), (3, model), (4, 305), (6, 2763), (7, 2772)]
                .map(|(slot, model)| Deployment { slot, model })
                .to_vec()
        };
        let mut engine = Engine::new_with_lineups(
            42,
            60.,
            "rmuc2027",
            Some(
                [
                    ("red".to_owned(), lineup(305)),
                    ("blue".to_owned(), lineup(2731)),
                ]
                .into(),
            ),
        )
        .unwrap();
        engine
            .apply_training_scenario(&json!({"robots":{"red-3":{"x":4.2,"y":5.45,"heading":0.}}}))
            .unwrap();
        engine
    }
    fn verify(robot: &Robot) {
        for (angles, length) in robot
            .wheel_legs
            .serial_leg_joints
            .unwrap()
            .iter()
            .zip(robot.wheel_legs.legs)
        {
            let dx = 0.17 * libm::sin(angles[0]) + 0.20 * libm::sin(angles[0] + angles[1]);
            let dz = 0.17 * libm::cos(angles[0]) + 0.20 * libm::cos(angles[0] + angles[1]);
            assert!((libm::hypot(dx, dz) - length).abs() < 1e-10);
        }
        for (torques, speeds) in robot
            .wheel_legs
            .serial_motor_torques
            .unwrap()
            .iter()
            .zip(robot.wheel_legs.serial_motor_speeds.unwrap())
        {
            for (j, motor) in crate::robot_geometry::SERIAL_MOTORS.into_iter().enumerate() {
                assert!(torques[j].abs() <= motor.stall + 1e-8);
                assert!(speeds[j].abs() <= motor.no_load + 1e-8);
                assert!(
                    (speeds[j] * torques[j]).abs() <= motor.watts + 1e-8,
                    "shaft {j} torque {} speed {}",
                    torques[j],
                    speeds[j]
                );
            }
        }
    }
    #[test]
    fn two_link_jacobian_and_independent_loads() {
        let designs = crate::hardware::catalog(&crate::config().robot_designs).unwrap();
        let design = &designs[&305];
        let mut pair = Drive::new(design);
        let geometry = pair.geometry;
        let [h, k] = geometry.jacobian(0.2);
        let a = geometry.angles(0., 0.2);
        let b = geometry.angles(0., 0.2 + 1e-7);
        assert!(((b[0] - a[0]) / 1e-7 - h).abs() < 1e-5);
        assert!(((b[1] - a[1]) / 1e-7 - k).abs() < 1e-5);
        let contact = pair.suspension(0, design, 0.245, 0., 0., true, false, Some((0.2, 0.)));
        let airborne = pair.suspension(1, design, 0.245, 0., 0., true, false, None);
        assert!(contact > 0.);
        assert_eq!(airborne, 0.);
        assert!(pair.legs[0].length < pair.legs[1].length);
        assert!(pair.legs[1].length < 0.245);
        assert!(pair.legs[1].shaft[1] > pair.legs[0].shaft[1]);
        assert!(pair.joint_watts(design) > 0.);
        pair.suspension(0, design, 0.12, 0., 0., false, false, Some((0.2, 0.)));
        assert_eq!(pair.legs[0].torque, [0.; 3]);
    }

    #[test]
    fn hub_spin_slip_and_power_limit_precede_tyre_force() {
        let designs = crate::hardware::catalog(&crate::config().robot_designs).unwrap();
        let design = &designs[&305];
        let mut coast = Leg::default();
        let (fx, fy, draw) = coast.drive(design, 90., 0., 0., 0., true, 40., false);
        assert_eq!((fx, fy), (0., 0.));
        assert!(coast.spin > 0. && draw > 0. && draw <= 40. + 1e-9);
        let free_speed = coast.spin;
        let (fx, fy, draw) = coast.drive(design, 0., 25., 0., 30., false, 0., false);
        assert!(fx > 0. && libm::hypot(fx, fy) <= 30. + 1e-9);
        assert!(coast.spin < free_speed);
        assert_eq!(draw, 0.);
        let mut low = Leg::default();
        let mut high = Leg::default();
        low.drive(design, 90., 0., 0., 0., true, 10., false);
        high.drive(design, 90., 0., 0., 0., true, 100., false);
        assert!(high.spin > low.spin);
        let hub = &design.serial_spec().motors()[2];
        assert_eq!(hub.limit(hub.stall, hub.no_load, 100.), 0.);
    }

    #[test]
    fn dissipative_braking_does_not_spend_the_motoring_budget() {
        let designs = crate::hardware::catalog(&crate::config().robot_designs).unwrap();
        let design = &designs[&305];
        let mut low = Leg {
            spin: 22.,
            ..Leg::default()
        };
        let mut high = low;
        let (fx, _, draw) = low.drive(design, -95., 0., 2.2, 115., true, 10., true);
        high.drive(design, -95., 0., 2.2, 115., true, 100., true);
        assert_eq!(low.torque[2], high.torque[2]);
        assert!(fx < -40.);
        assert!(low.spin < 22.);
        assert!(draw > 0. && draw < 10.);
    }

    #[test]
    fn a_chassis_riding_on_its_leg_stops_keeps_its_tyres_on_the_floor() {
        for (slot, other) in [(3, 7), (7, 3)] {
            let mut m = scenario();
            let id = format!("red-{slot}");
            let i = m.robots.iter().position(|r| r.id == id).unwrap();
            m.apply_training_scenario(&json!({"robots":{
                id.clone():{"x":4.2,"y":5.45,"heading":0.},
                format!("red-{other}"):{"x":3.8,"y":2.9,"heading":0.},
            }}))
            .unwrap();
            let low = |speed: f64| json!({"red":{slot.to_string():{"move":[speed,0.],"heading":0.,"leg_height":0.12}}});
            for _ in 0..40 {
                m.advance(&low(0.));
            }
            let share = m.robots[i].chassis.mass_kg * 9.81 * 0.5;
            for t in 0..50 {
                m.advance(&low(if t < 25 { 0. } else { 1. }));
                for load in &m.robots[i].chassis.wheel_loads_n[..2] {
                    assert!(
                        (0.6..1.4).contains(&(load / share)),
                        "{id} tick {t}: wheel load {load:.0} N of {share:.0} N"
                    );
                }
            }
            assert!(m.robots[i].vx > 1.5 && (m.robots[i].y - 5.45).abs() < 0.05);
        }
    }

    #[test]
    fn jump_land_drive_and_brake_with_motor_feedback() {
        let mut m = scenario();
        let i = m.robots.iter().position(|r| r.id == "red-3").unwrap();
        let j = m.robots.iter().position(|r| r.id == "blue-3").unwrap();
        assert!(m.robots[j].wheel_legs.serial_leg_joints.is_none());
        verify(&m.robots[i]);
        for _ in 0..20 {
            m.advance(&json!({}));
        }
        let start = m.robots[i].clone();
        let mut peak = 0.0f64;
        let mut released = false;
        for t in 0..40 {
            m.advance(&json!({"red":{"3":{"jump":t==0}}}));
            let r = &m.robots[i];
            verify(r);
            peak = peak.max(r.z - start.z);
            if r.z > start.z + 0.25 {
                released |= !r.chassis.grounded && r.chassis.wheel_loads_n == [0.; 4];
            }
        }
        let landed = &m.robots[i];
        assert!(released && peak > 0.30 && peak < 0.8, "jump peak {peak}");
        assert!(landed.chassis.grounded && landed.chassis.upright > 0.98);
        assert!(landed.power.battery_remaining_wh < start.power.battery_remaining_wh - 0.02);
        for _ in 0..20 {
            m.advance(&json!({"red":{"3":{"move":[1.,0.],"heading":0.,"power":120.}}}));
            verify(&m.robots[i]);
        }
        let moving = &m.robots[i];
        assert!(moving.vx > 1.5 && moving.wheel_legs.wheel_angles.unwrap()[0] > 5.);
        for _ in 0..40 {
            m.advance(&json!({}));
        }
        let stopped = &m.robots[i];
        assert!(stopped.vx.abs() < 0.05 && stopped.chassis.wheel_angular_velocity[0].abs() < 0.5);
    }

    #[test]
    fn a_jump_lands_on_extended_legs_without_hitting_their_stops() {
        for (strength, height) in [(0.7, 0.2), (1., 0.2), (1., 0.245)] {
            let mut m = scenario();
            let i = m.robots.iter().position(|r| r.id == "red-3").unwrap();
            let order =
                |jump: f64| json!({"red":{"3":{"heading":0.,"leg_height":height,"jump":jump}}});
            for _ in 0..30 {
                m.advance(&order(0.));
            }
            let (mut flown, mut landed, mut before) = (false, false, 0.);
            for t in 0..40 {
                m.advance(&order(if t == 0 { strength } else { 0. }));
                let r = &m.robots[i];
                let load = r.chassis.wheel_loads_n[..2]
                    .iter()
                    .fold(0., |a: f64, b| a.max(*b));
                flown |= load == 0. && r.vz < 0.;
                let leg = r.wheel_legs.legs[0];
                if flown && load > 0. {
                    assert!(landed || before > 0.2, "touched down on legs of {before} m");
                    landed = true;
                }
                assert!(
                    !landed || leg > 0.111,
                    "strength {strength}: landed on the stops, {leg} m"
                );
                before = leg;
            }
            assert!(landed && m.robots[i].chassis.upright > 0.99);
        }
    }

    #[test]
    fn a_short_leg_settles_its_swing_without_torque_chatter() {
        // Little inertia is left about the hip near the end of the stroke, where a fixed servo
        // gain used to flip the full motor torque every step.
        let designs = crate::hardware::catalog(&crate::config().robot_designs).unwrap();
        for model in [305, 2772] {
            let design = &designs[&model];
            for length in [design.legs().leg_min_m, 0.16, 0.25, design.legs().leg_max_m] {
                let mut pair = Drive::new(design);
                pair.legs[0].length = length;
                pair.legs[0].swing = 0.3;
                let (mut flips, mut last) = (0, 0.);
                for _ in 0..120 {
                    pair.suspension(0, design, length, 0., 0., true, false, None);
                    let torque = pair.legs[0].torque[0];
                    flips += (torque * last < 0. && f64::min(torque.abs(), f64::abs(last)) > 2.)
                        as usize;
                    last = torque;
                }
                assert!(
                    flips <= 2 && pair.legs[0].swing.abs() < 0.02,
                    "model {model} length {length}: {flips} flips, swing {}",
                    pair.legs[0].swing
                );
            }
        }
    }

    #[test]
    fn serial_step_drive_reaches_the_top_of_three_real_risers() {
        // The start decides where the chassis meets each riser, so sweep it: a climb that works
        // from one distance only is not a climb a strategy can use.
        let heading = std::f64::consts::PI;
        for (slot, x, speed) in [3, 7].into_iter().flat_map(|slot| {
            [3.50, 3.55, 3.62, 3.70, 3.78, 3.85]
                .into_iter()
                .flat_map(move |x| [0.4, 0.8].map(|speed| (slot, x, speed)))
        }) {
            let mut m = scenario();
            let id = format!("red-{slot}");
            let i = m.robots.iter().position(|r| r.id == id).unwrap();
            let order = |action: Value| json!({"red":{slot.to_string():action}});
            m.apply_training_scenario(
                &json!({"robots":{id.clone():{"x":x,"y":2.9,"heading":heading}}}),
            )
            .unwrap();
            for _ in 0..30 {
                m.advance(&json!({}));
            }
            let start = m.robots[i].z;
            let (mut steps, mut upright) = (0, 1f64);
            for _ in 0..140 {
                m.advance(&order(
                    json!({"move":[-speed,0.],"heading":heading,"climb":1.}),
                ));
                steps += m
                    .events
                    .iter()
                    .filter(|e| e["type"] == "step_climb")
                    .count();
                assert!(!m.events.iter().any(|e| e["type"] == "jump"));
                verify(&m.robots[i]);
                upright = upright.min(m.robots[i].chassis.upright);
                if m.robots[i].x < 2.38 {
                    break;
                }
            }
            for _ in 0..40 {
                m.advance(&order(json!({"heading":heading})));
            }
            let r = &m.robots[i];
            assert!(
                (3..=5).contains(&steps)
                    && r.x < 2.5
                    && r.z > start + 0.55
                    && upright > 0.7
                    && r.chassis.upright > 0.9
                    && r.chassis.grounded,
                "{id} from {x} at {speed}: {steps} steps, x {} height {} up {} lowest {upright}",
                r.x,
                r.z - start,
                r.chassis.upright
            );
        }
    }

    #[test]
    fn serial_jump_and_step_land_on_the_highland_and_can_descend() {
        for jump in [true, false] {
            let mut m = scenario();
            let i = m.robots.iter().position(|r| r.id == "red-3").unwrap();
            m.apply_training_scenario(&json!({"robots":{"red-3":{"x":8.15,"y":7.3,"heading":0.}}}))
                .unwrap();
            for _ in 0..30 {
                m.advance(&json!({}));
            }
            let start = m.robots[i].z;
            let mut fired = false;
            for _ in 0..100 {
                let launch = jump && !fired && m.robots[i].x > 8.80;
                fired |= launch;
                m.advance(&json!({"red":{"3":{"move":[0.5,0.],"heading":0.,"climb":if jump{0.}else{1.},"jump":launch}}}));
                verify(&m.robots[i]);
                if m.robots[i].x >= 9.38 {
                    break;
                }
            }
            for _ in 0..45 {
                m.advance(&json!({"red":{"3":{"heading":0.}}}));
            }
            let r = &m.robots[i];
            assert!(
                r.x > 9.20 && r.z > start + 0.17 && r.chassis.grounded && r.chassis.upright > 0.95,
                "jump {jump}, top x {} dz {} up {}",
                r.x,
                r.z - start,
                r.chassis.upright
            );
            for _ in 0..80 {
                m.advance(&json!({"red":{"3":{"move":[-0.4,0.],"heading":0.}}}));
                if m.robots[i].x < 8.9 {
                    break;
                }
            }
            for _ in 0..50 {
                m.advance(&json!({"red":{"3":{"heading":0.}}}));
            }
            let r = &m.robots[i];
            assert!(
                r.x < 9.05
                    && (r.z - start).abs() < 0.06
                    && r.chassis.grounded
                    && r.chassis.upright > 0.95,
                "jump {jump}, bottom x {} dz {} up {}",
                r.x,
                r.z - start,
                r.chassis.upright
            );
        }
    }
}
