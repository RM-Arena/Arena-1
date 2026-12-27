//! Internal clearances are evaluated in the robot frame, before the new pose
//! is sent to the collider, telemetry, gripper and muzzle solution. Rapier
//! does not collide two parts of a compound collider with one another.
use super::{
    approach,
    hardware::{ArmSpec, Hardware},
    physics::arm_points,
    turn, Robot,
};
use rapier3d::math::Vector;
use rapier3d::parry::{
    query::{details::closest_points_segment_segment, ClosestPoints},
    shape::Segment,
};

type Joints = [f64; 7];

#[derive(Clone, Copy)]
struct Link(Vector, Vector, f64);

impl Link {
    fn touches(self, other: Self) -> bool {
        let radius = self.2 + other.2;
        // Most opposing links occupy separate vertical layers.
        if self.0.z.min(self.1.z) > other.0.z.max(other.1.z) + radius
            || other.0.z.min(other.1.z) > self.0.z.max(self.1.z) + radius
        {
            return false;
        }
        !matches!(
            closest_points_segment_segment(
                &Default::default(),
                &Segment::new(self.0, self.1),
                &Segment::new(other.0, other.1),
                radius,
            ),
            ClosestPoints::Disjoint
        )
    }

    /// Slab test in the part's local frame, enlarged by the link radius.
    fn hits(self, low: Vector, high: Vector) -> bool {
        let (mut start, mut end) = (0.0_f64, 1.0_f64);
        for i in 0..3 {
            let a = self.0[i];
            let d = self.1[i] - a;
            let (lo, hi) = (low[i] - self.2, high[i] + self.2);
            if d.abs() < 1e-10 {
                if a < lo || a > hi {
                    return false;
                }
            } else {
                let p = (lo - a) / d;
                let q = (hi - a) / d;
                start = start.max(p.min(q));
                end = end.min(p.max(q));
                if start > end {
                    return false;
                }
            }
        }
        true
    }
}

/// Stem, beam and end effector. The fingers are separated across the tool
/// axis. Account for roll when they are spread far enough to pass a neighbour.
fn links(arm: &ArmSpec, joints: &Joints, load: bool) -> [Link; 7] {
    let [tail, shoulder, wrist, tip] = arm_points(arm, joints);
    let mut lower = shoulder;
    lower.z = arm.base_m[2];
    let mut upper = shoulder;
    // The post is wide sideways, but only the 21 mm shoe sits above the
    // boom. Inset the capsule ends so a depressed muzzle clears the stowed
    // upper carriage without losing the lateral guard around both rails.
    upper.z = upper.z.max(lower.z + 0.195) - 0.028;
    lower.z += 0.037;
    let end = if load { tip + (tip - wrist) } else { tip };
    // Wrist yaw, pitch and roll rotate the separating axis of the jaws.
    // A single wide cylinder would also fill the free space between them.
    let (sy, cy) = libm::sincos(joints[0] + joints[3]);
    let (sp, cp) = libm::sincos(joints[4]);
    let (sr, cr) = libm::sincos(joints[5]);
    let span = Vector::new(cy * sp * sr - sy * cr, sy * sp * sr + cy * cr, cp * sr);
    let offset = span * (0.028 + 0.032 * joints[6]);
    let palm = wrist + (tip - wrist) * 0.49;
    [
        Link(lower, upper, 0.061),
        Link(tail, wrist, 0.034),
        Link(wrist, palm, 0.030),
        Link(palm, tip, 0.018),
        Link(palm - offset, tip - offset, 0.016),
        Link(palm + offset, tip + offset, 0.016),
        Link(tip, end, if load { 0.049 } else { 0.0 }),
    ]
}

fn carrying(r: &Robot, second: bool) -> bool {
    r.arms
        .unit_pickup
        .as_ref()
        .is_some_and(|p| p.held && p.arm == second as u32 && p.stage != "stowing")
}

fn clear_body(segments: &[Link; 7], heavy: bool, bays: usize) -> bool {
    // The fixed mast belongs to its own deck mount. Check only what moves past it.
    for &link in &segments[1..] {
        if link.2 == 0.0 {
            continue;
        }
        if link.0.z.min(link.1.z) < 0.352 + link.2 {
            // Four A-frame supports, including the back braces. A low target
            // outside a plate is still reachable from the side.
            // At the bevel, the diagonal gap between the plates admits a
            // low rescue reach. The narrower truss only spans the two posts.
            for (near, far, half) in [(0.210, 0.275, 0.085), (0.171, 0.229, 0.054)] {
                for (a, b) in [(-far, -near), (near, far)] {
                    if link.hits(Vector::new(a, -half, 0.19), Vector::new(b, half, 0.352))
                        || link.hits(Vector::new(-half, a, 0.19), Vector::new(half, b, 0.352))
                    {
                        return false;
                    }
                }
            }
        }
        if link.hits(
            Vector::new(-0.26, -0.26, 0.09),
            Vector::new(0.26, 0.26, 0.25),
        ) {
            return false;
        }
        // Cradles are behind the turntable. The first one is on +Y after GLB conversion.
        for &y in [0.095, -0.095].iter().take(bays) {
            if link.touches(Link(
                Vector::new(-0.143, y, 0.267),
                Vector::new(-0.143, y, 0.397),
                0.048,
            )) {
                return false;
            }
        }
        if heavy
            && (link.hits(
                Vector::new(-0.266, -0.274, 0.239),
                Vector::new(-0.221, -0.208, 0.976),
            ) || link.hits(
                Vector::new(-0.218, -0.145, 0.349),
                Vector::new(-0.185, 0.145, 0.394),
            ))
        {
            return false;
        }
        if heavy
            && (link.hits(
                Vector::new(-0.058, -0.058, 0.245),
                Vector::new(0.058, 0.058, 0.526),
            ) || link.hits(
                Vector::new(-0.105, -0.036, 0.472),
                Vector::new(0., 0.036, 0.516),
            ) || link.hits(
                Vector::new(-0.121, -0.121, 0.516),
                Vector::new(0.121, 0.121, 0.581),
            ))
        {
            return false;
        }
    }
    true
}

fn installed(r: &Robot) -> bool {
    matches!(r.weapon.launcher.as_str(), "fitted" | "installed")
}

/// Rotate the boom into launcher coordinates. The barrel, the wide sensor on
/// its end and the ammunition cassette have different clearances. Testing
/// just the muzzle point misses the arm passing through the middle of the tube.
fn hits_gun(parts: &[Link; 7], z: f64, yaw: f64, pitch: f64) -> bool {
    let (s, c) = libm::sincos(yaw);
    let (sp, cp) = libm::sincos(pitch);
    let local = |p: Vector| Vector::new(p.x * c + p.y * s, -p.x * s + p.y * c, p.z - z);
    let tilted = |p: Vector| Vector::new(p.x * cp + p.z * sp, p.y, -p.x * sp + p.z * cp);
    for &Link(a, b, radius) in parts {
        if radius == 0.0 || a.z.max(b.z) + radius < z - 0.120 {
            continue;
        }
        let (u, v) = (local(a), local(b));
        let fixed = Link(u, v, radius);
        if fixed.hits(
            Vector::new(-0.085, -0.134, -0.084),
            Vector::new(0.075, 0.134, -0.060),
        ) || fixed.hits(
            Vector::new(-0.057, -0.156, -0.070),
            Vector::new(0.057, 0.146, 0.054),
        ) {
            return true;
        }
        let moving = Link(tilted(u), tilted(v), radius);
        if moving.hits(
            Vector::new(-0.084, -0.120, -0.030),
            Vector::new(0.132, 0.120, 0.072),
        ) || moving.hits(
            Vector::new(-0.084, -0.098, 0.070),
            Vector::new(0.069, 0.098, 0.179),
        ) || moving.hits(
            Vector::new(0.123, -0.028, -0.028),
            Vector::new(0.182, 0.028, 0.028),
        ) || moving.hits(
            Vector::new(0.177, -0.040, -0.038),
            Vector::new(0.302, 0.040, 0.038),
        ) {
            return true;
        }
    }
    false
}

pub(super) fn gun_clear(d: &Hardware, r: &Robot, yaw: f64, pitch: f64) -> bool {
    if r.role != "heavy" {
        return true;
    }
    for second in [false, true].into_iter().take(r.arms.arm_count as usize) {
        let arm = &d.arms[usize::from(second)];
        let joints = if second {
            &r.arms.arm2_joints
        } else {
            &r.arms.arm_joints
        };
        if hits_gun(
            &links(arm, joints, carrying(r, second)),
            r.weapon.muzzle_height_m,
            yaw,
            pitch,
        ) {
            return false;
        }
    }
    true
}

pub(super) fn guard_aim(d: &Hardware, r: &mut Robot, previous: (f64, f64)) {
    r.weapon.launcher_interlock = false;
    if !installed(r) || gun_clear(d, r, r.aim - r.heading, r.pitch) {
        return;
    }
    r.weapon.launcher_interlock = true;
    // Slide along the limit when one axis still has room to move.
    if gun_clear(d, r, r.aim - r.heading, previous.1) {
        r.pitch = previous.1;
    } else if gun_clear(d, r, previous.0, r.pitch) {
        r.aim = r.heading + previous.0;
    } else {
        r.aim = r.heading + previous.0;
        r.pitch = previous.1;
    }
}

/// The head can turn behind a guard without the projectile having a free path.
/// Keep this separate from mechanical travel, so the pilot can still traverse
/// a blocked sector. Body axes are simulation axes (Blender Y is reflected).
pub(super) fn obstructed_exit(r: &Robot) -> bool {
    let low = r.chassis.crouched;
    if !low && !(r.role == "heavy" && installed(r)) {
        return false;
    }
    let (s, c) = libm::sincos(r.aim - r.heading);
    let (sp, cp) = libm::sincos(r.pitch);
    let along = |x: f64| Vector::new(x * cp * c, x * cp * s, r.weapon.muzzle_height_m + x * sp);
    if !low {
        return Link(along(0.300), along(0.42), 0.021).hits(
            Vector::new(-0.254, -0.262, 0.24),
            Vector::new(-0.234, -0.218, 0.96),
        );
    }
    let ray = Link(along(0.144), along(0.4), 0.0085);
    // The front, rear and side panels lean back from their bottom edges.
    // At the top edge the support catches extend to 192 mm above the datum.
    for sign in [-1.0, 1.0] {
        let (inner, outer) = if sign < 0.0 {
            (-0.289, -0.216)
        } else {
            (0.216, 0.289)
        };
        if ray.hits(
            Vector::new(inner, -0.085, 0.058),
            Vector::new(outer, 0.085, 0.192),
        ) || ray.hits(
            Vector::new(-0.085, inner, 0.058),
            Vector::new(0.085, outer, 0.192),
        ) {
            return true;
        }
    }
    // Side electronics shelves, the rear light bar, camera and locator.
    ray.hits(
        Vector::new(-0.060, 0.151, 0.13),
        Vector::new(0.060, 0.221, 0.231),
    ) || ray.hits(
        Vector::new(-0.060, -0.223, 0.13),
        Vector::new(0.060, -0.155, 0.226),
    ) || ray.hits(
        Vector::new(-0.249, -0.143, 0.202),
        Vector::new(-0.221, 0.143, 0.234),
    ) || ray.hits(
        Vector::new(-0.214, -0.038, 0.196),
        Vector::new(-0.149, 0.038, 0.213),
    ) || ray.hits(
        Vector::new(0.176, 0.082, 0.174),
        Vector::new(0.257, 0.142, 0.228),
    ) || ray.hits(
        Vector::new(-0.105, -0.206, 0.179),
        Vector::new(-0.057, -0.160, 0.233),
    )
}

/// On a dual heavy the lower boom is parked under its opposite number.
/// Move through the clear front quadrant to change levels. On the parallel
/// engineer lift first, so an occupied gripper can remain at the other side.
fn transfer_waypoint(r: &Robot, second: bool, q: Joints, mut target: Joints) -> Joints {
    if r.arms.arm_count != 2 {
        return target;
    }
    if r.role == "heavy" && !second {
        let raising = target[1] >= 0.266 && q[1] < 0.264;
        let lowering = target[1] <= 0.095 && q[1] > 0.096;
        if raising || lowering {
            let outside = q[0] <= 0.57;
            let lift = if !outside {
                q[1]
            } else if raising {
                0.268
            } else {
                target[1]
            };
            target = [0.53, lift, 0.18, 0., 0., 0., 0.];
        }
    } else if r.role == "engineer"
        && r.arms
            .unit_pickup
            .as_ref()
            .is_some_and(|p| p.arm == second as u32)
    {
        if target[1] > 0.286 && q[1] < 0.283 {
            target = [0., 0.29, 0.22, 0., 0., 0., 0.];
        } else if target[1] <= 0.101 && (q[0].abs() > 0.01 || (q[2] - 0.22).abs() > 0.01) {
            target[1] = q[1].max(0.29);
        }
    }
    target
}

/// Respect every actuator's normal speed. When a proposed substep is blocked,
/// other degrees of freedom may still move, e.g. slewing out before lifting.
pub(super) fn advance(
    d: &Hardware,
    r: &mut Robot,
    second: bool,
    target: Joints,
    rates: &[f64],
    dt: f64,
    previous: (f64, f64),
) -> Joints {
    let q = if second {
        r.arms.arm2_joints
    } else {
        r.arms.arm_joints
    };
    let target = transfer_waypoint(r, second, q, target);
    let next: Joints = std::array::from_fn(|k| approach(q[k], target[k], rates[k] * dt));
    guard_motion(d, r, second, next, previous)
}

/// Recheck the physical links after the solver. Contact or momentum can push
/// a joint away from the commanded motion.
pub(super) fn guard_motion(
    d: &Hardware,
    r: &mut Robot,
    second: bool,
    next: Joints,
    previous: (f64, f64),
) -> Joints {
    let (arm, q) = if second {
        (&d.arms[1], r.arms.arm2_joints)
    } else {
        (&d.arms[0], r.arms.arm_joints)
    };
    if next == q {
        return q;
    }
    let other = if r.arms.arm_count == 2 {
        let (design, joints) = if second {
            (&d.arms[0], &r.arms.arm_joints)
        } else {
            (&d.arms[1], &r.arms.arm2_joints)
        };
        Some(links(design, joints, carrying(r, !second)))
    } else {
        None
    };
    let (heavy, has_gun, load) = (r.role == "heavy", installed(r), carrying(r, second));
    let (bays, z) = (r.arms.carried_units as usize, r.weapon.muzzle_height_m);
    let clear = |joints: &Joints, aim: f64, pitch: f64| {
        let moving = links(arm, joints, load);
        if !clear_body(&moving, heavy, bays) {
            return (false, false);
        }
        if let Some(held) = &other {
            if moving
                .iter()
                .any(|&a| a.2 > 0. && held.iter().any(|&b| b.2 > 0. && a.touches(b)))
            {
                return (false, false);
            }
        }
        if has_gun && hits_gun(&moving, z, aim, pitch) {
            return (false, true);
        }
        (true, false)
    };
    let (free, gun) = clear(&next, r.aim - r.heading, r.pitch);
    if free {
        return next;
    }
    if gun {
        // Yield the gun at the normal servo rate. Never shoot a round in the
        // automatically chosen clearance direction.
        r.weapon.launcher_interlock = true;
        let yaw_step = d.turret.turret_yaw_rate_rad_s * super::physics::PHYSICS_DT;
        let pitch_step = d.turret.turret_pitch_rate_rad_s * super::physics::PHYSICS_DT;
        let park = turn(previous.0, std::f64::consts::PI, yaw_step);
        let level = approach(previous.1, 0., pitch_step);
        for (y, p) in [(park, level), (park, previous.1), (previous.0, level)] {
            if gun_clear(d, r, y, p) {
                r.aim = r.heading + y;
                r.pitch = p;
                break;
            }
        }
    }
    let mut result = q;
    for k in [0, 2, 3, 4, 1, 5, 6] {
        if q[k] == next[k] {
            continue;
        }
        let mut candidate = result;
        candidate[k] = next[k];
        if clear(&candidate, r.aim - r.heading, r.pitch).0 {
            result = candidate;
        }
    }
    result
}

#[cfg(test)]
#[path = "interlock_tests.rs"]
mod tests;
