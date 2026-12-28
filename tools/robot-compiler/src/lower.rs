//! Lower supported motion chains, never copy a joint graph into the step loop.
use crate::ir::*;
use serde_json::{json, Value};
use std::{
    cell::RefCell,
    collections::{BTreeMap, BTreeSet},
};
type R<T> = Result<T, String>;
const X: Vec3 = [1., 0., 0.];
const Y: Vec3 = [0., 1., 0.];
const Z: Vec3 = [0., 0., 1.];
fn num(d: &Value, key: &str) -> R<f64> {
    d[key]
        .as_f64()
        .ok_or_else(|| format!("missing number {key}"))
}
fn close(a: f64, b: f64) -> bool {
    (a - b).abs() < 1e-8
}
fn equal(a: Vec3, b: Vec3) -> bool {
    dot(sub(a, b), sub(a, b)) < 1e-14
}
fn size(s: &[f64], label: &str) -> R<Vec3> {
    s.try_into()
        .map_err(|_| format!("{label}: expected half sizes X Y Z"))
}
fn diagonal(body: &Inertial, frame: Pose) -> Vec3 {
    // e_i^T R I R^T e_i, retaining the products of inertia until projection.
    let inv = frame.inverse();
    [X, Y, Z].map(|e| {
        let v = inv.rotate(e);
        dot(v, body.inertia.map(|row| dot(row, v)))
    })
}
fn shape(g: &Geom, pose: Pose, follow: bool) -> R<Value> {
    let p = pose.compose(g.pose);
    let mut value = json!({"pos":p.pos,"quat":p.quat,"follow_muzzle":follow});
    match g.kind.as_str() {
        "box" => {
            value["half_extents"] = json!(g.size);
            if g.margin > 0. {
                value["kind"] = json!("round_cuboid");
                value["radius"] = json!(g.margin)
            } else {
                value["kind"] = json!("cuboid")
            }
        }
        "cylinder" | "capsule" | "sphere" => {
            value["kind"] = json!(g.kind);
            value["radius"] = json!(g.size[0]);
            if let ("capsule", Some([a, b, c, x, y, z])) = (g.kind.as_str(), g.fromto) {
                value["pos"] = json!([0, 0, 0]);
                value["quat"] = json!([1, 0, 0, 0]);
                value["from"] = json!(pose.point([a, b, c]));
                value["to"] = json!(pose.point([x, y, z]));
            } else if g.size.len() == 2 {
                value["half_length"] = json!(g.size[1])
            }
        }
        _ => return Err(format!("unsupported collider {}", g.name)),
    }
    Ok(value)
}

struct Tree<'a> {
    m: &'a Model,
    poses: Vec<Pose>,
    used: RefCell<BTreeSet<usize>>,
    sites: BTreeMap<&'a str, (Pose, &'a Site)>,
    joints: BTreeMap<&'a str, usize>,
    motors: BTreeMap<&'a str, &'a Actuator>,
}
impl<'a> Tree<'a> {
    fn new(m: &'a Model) -> R<Self> {
        let mut poses = m.poses();
        let root = poses[0].inverse();
        let mut sites = BTreeMap::new();
        let mut joints = BTreeMap::new();
        for (i, l) in m.links.iter().enumerate() {
            poses[i] = root.compose(poses[i]);
            for s in &l.sites {
                sites.insert(s.name.as_str(), (poses[i].compose(s.pose), s));
            }
            if let Some(j) = &l.joint {
                joints.insert(j.name.as_str(), i);
            }
        }
        let motors = m.actuators.iter().map(|a| (a.joint.as_str(), a)).collect();
        Ok(Self {
            m,
            poses,
            sites,
            joints,
            motors,
            used: RefCell::default(),
        })
    }
    fn site(&self, name: &str) -> R<(Pose, &Site)> {
        self.sites
            .get(name)
            .copied()
            .ok_or_else(|| format!("missing site {name}"))
    }
    fn joint(&self, name: &str) -> R<(usize, &Joint)> {
        let i = *self
            .joints
            .get(name)
            .ok_or_else(|| format!("missing joint {name}"))?;
        Ok((i, self.m.links[i].joint.as_ref().unwrap()))
    }
    fn axis(&self, name: &str, kind: &str, axis: Vec3) -> R<(usize, &Joint)> {
        let (i, j) = self.joint(name)?;
        if j.kind != kind || !equal(self.poses[i].rotate(j.axis), axis) {
            return Err(format!("{name}: expected {kind} along {axis:?}"));
        }
        self.used.borrow_mut().insert(i);
        Ok((i, j))
    }
    fn motor(&self, key: &str) -> R<&Actuator> {
        self.motors
            .get(key)
            .copied()
            .ok_or_else(|| format!("missing actuator {key}"))
    }
    fn rate(&self, key: &str) -> R<f64> {
        let v = self
            .motors
            .get(key)
            .and_then(|a| a.user.first().copied())
            .or(self.joint(key)?.1.velocity);
        v.filter(|v| *v >= 0.)
            .ok_or_else(|| format!("{key}: missing rate"))
    }

    fn fold(&self, d: &mut Value) -> R<Vec3> {
        let mut total = 0.;
        let mut referee = 0.;
        let mut weighted = [0.; 3];
        let mut parts = vec![];
        let mut hull = vec![];
        let mut classes: Vec<&str> = vec![];
        for (i, l) in self.m.links.iter().enumerate() {
            let parent = l.parent.map(|p| classes[p]).unwrap_or("");
            let class = if l.name.starts_with("arm_")
                || l.name.starts_with("arm2_")
                || l.joint
                    .as_ref()
                    .is_some_and(|j| j.name.starts_with("arm_") || j.name.starts_with("arm2_"))
            {
                "arm"
            } else if l.name == "drone_template" {
                "drone"
            } else if l.name == "referee" || l.name.starts_with("referee_") {
                "referee"
            } else if l.class.is_empty() {
                parent
            } else {
                l.class.as_str()
            };
            classes.push(class);
            // Hardware.mass_kg is the locked assembly. Rapier subtracts the
            // moving arm masses before attaching its eight independent links.
            if class == "drone" {
                continue;
            }
            if let Some(b) = &l.inertial {
                let p = self.poses[i].compose(b.pose);
                total += b.mass;
                if class == "referee" {
                    referee += b.mass
                }
                weighted = add(weighted, scale(p.pos, b.mass));
                parts.push((p.pos, b.mass, diagonal(b, p)));
            }
            if class == "arm" {
                // Include the link in the locked mass budget, but keep its
                // shape and individual mass properties on the moving chain.
                continue;
            }
            for g in &l.geoms {
                match g.class.as_str() {
                    "collision" | "interlock_obstacle" => hull.push(shape(
                        g,
                        self.poses[i],
                        g.name == "turret_hull" && self.joints.contains_key("gun_elevator"),
                    )?),
                    "wheel" | "visual" => (),
                    _ => return Err(format!("unknown geometry class {}", g.class)),
                }
            }
        }
        if total <= referee || !total.is_finite() {
            return Err("no bare chassis mass".into());
        }
        let com = scale(weighted, 1. / total);
        let mut inertia = [0.; 3];
        for (pos, m, diag) in parts {
            let r = sub(pos, com);
            for k in 0..3 {
                inertia[k] += diag[k] + m * (dot(r, r) - r[k] * r[k]);
            }
        }
        if hull.is_empty() || hull.len() > 32 {
            return Err("chassis needs 1..32 primitive colliders".into());
        }
        d["mass_kg"] = json!(total);
        d["bare_mass_kg"] = json!(total - referee);
        d["referee_mass_kg"] = json!(referee);
        d["com_m"] = json!(com);
        d["inertia_kgm2"] = json!(inertia);
        // The envelope datum need not coincide with the Rapier impact proxy.
        let (base, half) = if let Some((p, s)) = self.sites.get("chassis_box") {
            (p.pos, size(&s.size, "chassis_box")?)
        } else {
            let g = self.m.links[0]
                .geoms
                .iter()
                .find(|g| g.class == "collision" && g.kind == "box")
                .ok_or("provide chassis_box or a root box collider")?;
            (g.pose.pos, size(&g.size, "chassis box")?)
        };
        d["chassis_size_m"] = json!(scale(half, 2.));
        d["ground_clearance_m"] = json!(base[2] - half[2]);
        d["hull_shapes"] = Value::Array(hull);
        Ok(half)
    }

    fn equipment(&self, d: &mut Value, half: Vec3) -> R<()> {
        if d["role"] != "aerial" {
            let mut plates = vec![];
            let offset = num(d, "armor_hit_face_offset_m")?;
            let inset = num(d, "armor_inset_m")?;
            for i in 0..4 {
                let (p, s) = self.site(&format!("armor_{i}"))?;
                let [_, w, h] = size(&s.size, "armor")?;
                let n = p.rotate(X);
                plates.push(json!({"center":p.pos,"normal":n,"right":p.rotate(Y),"up":p.rotate(Z),"half_w":w,"half_h":h}));
                let mount = sub(p.pos, scale(n, offset));
                let distance = mount[i % 2] - half[i % 2] + inset;
                if i == 0 {
                    d["armor_center_z_m"] = json!(mount[2]);
                    d["armor_mount_offset_m"] = json!(distance);
                    d["armor_width_m"] = json!(2. * w);
                    d["armor_height_m"] = json!(2. * h);
                    d["armor_normal_to_up_deg"] = json!(n[2].acos().to_degrees());
                } else if i == 1 {
                    if d["chassis_type"] == "wheel_legged"
                        || !matches!(d["role"].as_str(), Some("hero" | "engineer"))
                        || !close(distance, num(d, "armor_mount_offset_m")?)
                    {
                        d["armor_side_mount_offset_m"] = json!(distance);
                    }
                    if d["chassis_type"] == "wheel_legged" && d["role"] != "hero"
                        || !close(mount[2], num(d, "armor_center_z_m")?)
                    {
                        d["armor_side_center_z_m"] = json!(mount[2]);
                    }
                }
            }
            d["armor_count"] = json!(4);
            d["armor_plates"] = Value::Array(plates);
        }
        // Store camera offsets in neutral gimbal coordinates. A hangar's
        // monitoring camera belongs to the visual rig; pilots see the drones.
        if let Some((p, _)) = self.sites.get("camera") {
            if d["chassis_type"] != "hangar" {
                let (point, default) = if d["role"] == "engineer" {
                    (p.pos, [0., 0., 0.5])
                } else {
                    let pivot = self
                        .joints
                        .get("gun_pitch")
                        .ok_or("camera requires gun_pitch")?;
                    (self.poses[*pivot].inverse().point(p.pos), [0., 0., 0.08])
                };
                if !equal(point, default) {
                    d["camera_site_m"] = json!(point)
                }
            }
        }
        if let Some((p, _)) = self.sites.get("rfid") {
            if !equal(p.pos, [0., 0., num(d, "ground_clearance_m")?]) {
                d["rfid_site_m"] = json!(p.pos)
            }
        }
        if let Some((p, s)) = self.sites.get("coil") {
            let [x, y, _] = size(&s.size, "coil")?;
            d["coil_offset_m"] = json!(p.pos);
            d["coil_size_m"] = json!([2. * x, 2. * y]);
        }
        if let Some((_, s)) = self.sites.get("launcher_module") {
            d["launcher_module_stowed_m"] = json!(scale(size(&s.size, "launcher_module")?, 2.));
        }
        let (muzzle, _) = self.site("muzzle")?;
        d["muzzle_z_m"] = json!(muzzle.pos[2]);
        d["muzzle_reach_m"] = json!(muzzle.pos[0]);
        if self.joints.contains_key("turret_yaw") || self.joints.contains_key("gun_pitch") {
            self.axis("turret_yaw", "hinge", Z)?;
            let (_, pitch) = self.axis("gun_pitch", "hinge", scale(Y, -1.))?;
            d["turret_yaw_rate_rad_s"] = json!(self.rate("turret_yaw")?);
            d["turret_pitch_rate_rad_s"] = json!(self.rate("gun_pitch")?);
            d["pitch_limits_rad"] = json!(pitch.range.ok_or("gun_pitch needs limits")?);
        }
        if self.joints.contains_key("gun_elevator") {
            let (_, e) = self.axis("gun_elevator", "slide", Z)?;
            let key = if d["transform_allowed"] == true {
                "folded_muzzle_z_m"
            } else {
                "crouched_muzzle_z_m"
            };
            d[key] = json!(muzzle.pos[2] + e.range.ok_or("gun_elevator needs limits")?[0]);
        }
        Ok(())
    }
    fn wheel(&self, suffix: &str) -> R<(usize, f64, f64)> {
        let (i, _) = self.axis(&format!("wheel_{suffix}"), "hinge", Y)?;
        let g = self.m.links[i]
            .geoms
            .iter()
            .find(|g| g.class == "wheel" && g.kind == "cylinder")
            .ok_or_else(|| format!("wheel_{suffix} needs a cylinder"))?;
        let axis = self.poses[i].compose(g.pose).rotate(Z);
        if !close(axis[1].abs(), 1.) {
            return Err(format!("wheel_{suffix}: cylinder must align with axle"));
        }
        Ok((i, g.size[0], 2. * g.size[1]))
    }
    fn drive(&self, d: &mut Value) -> R<()> {
        let mut mounts = vec![];
        let mut values = None;
        let swerve = d["chassis_type"] == "swerve";
        for suffix in ["rr", "rl", "fr", "fl"] {
            let (i, r, w) = self.wheel(suffix)?;
            let (a, j) = self.axis(&format!("suspension_{suffix}"), "slide", Z)?;
            let [lo, hi] = j.range.ok_or("suspension needs stroke limits")?;
            let wheel = self.poses[i].pos;
            let mount = self
                .sites
                .get(format!("wheel_mount_{suffix}").as_str())
                .map(|(p, _)| p.pos)
                .unwrap_or_else(|| {
                    add(
                        wheel,
                        scale(Z, d["suspension_rest_m"].as_f64().unwrap_or(-lo)),
                    )
                });
            if !close(mount[0], wheel[0]) || !close(mount[1], wheel[1]) || mount[2] <= r {
                return Err(format!("wheel_mount_{suffix} must be above the wheel"));
            }
            let (steer, parent) = if swerve {
                let key = format!("steer_{suffix}");
                let (b, _) = self.axis(&key, "hinge", Z)?;
                if self.m.links[b].parent != Some(a) {
                    return Err(format!("invalid {key} parent"));
                }
                (self.rate(&key)?, b)
            } else {
                (0., a)
            };
            if self.m.links[i].parent != Some(parent) {
                return Err(format!(
                    "wheel_{suffix} must follow its suspension/steer joint"
                ));
            }
            let speed = self.rate(&format!("wheel_{suffix}"))? * r;
            if speed <= 0. || j.stiffness <= 0. {
                return Err(format!("{suffix}: non-positive wheel rate or spring"));
            }
            let row = [r, w, hi - lo, j.stiffness, j.damping, steer, speed];
            if values.is_some_and(|old| old != row) {
                return Err("mismatched wheel, steering or spring specifications".into());
            }
            values = Some(row);
            mounts.push(mount);
        }
        let [r, w, travel, k, c, steer, speed] = values.unwrap();
        d["speed_reference_mps"] = json!(speed);
        let span = |axis: usize| {
            mounts
                .iter()
                .map(|m| m[axis])
                .fold(f64::NEG_INFINITY, f64::max)
                - mounts.iter().map(|m| m[axis]).fold(f64::INFINITY, f64::min)
        };
        d["wheelbase_m"] = json!(span(0));
        d["track_m"] = json!(span(1));
        d["wheel_mounts"] = json!(mounts);
        d["wheel_radius_m"] = json!(r);
        d["wheel_width_m"] = json!(w);
        d["suspension_rest_m"] = json!(mounts[0][2] - r);
        d["suspension_travel_m"] = json!(travel);
        d["suspension_stiffness_npm"] = json!(k);
        d["suspension_damping_nspm"] = json!(c);
        if swerve {
            d["steer_rate_rad_s"] = json!(steer)
        }
        Ok(())
    }
    fn legs(&self, d: &mut Value) -> R<()> {
        let serial = self.joints.contains_key("hip_r");
        d["leg_type"] = json!(if serial { "serial" } else { "five_bar" });
        let mut geometry = None;
        for side in ["r", "l"] {
            let (wheel, r, w) = self.wheel(side)?;
            let hip = self.site(&format!("wheel_mount_{side}"))?.0.pos;
            let suffix = if serial {
                side.to_string()
            } else {
                format!("{side}f")
            };
            let (h, _) = self.axis(&format!("hip_{suffix}"), "hinge", Y)?;
            let (k, _) = self.axis(&format!("knee_{suffix}"), "hinge", Y)?;
            let length = |a: usize, b: usize| -> R<f64> {
                if self.m.links[b].parent != Some(a) {
                    return Err("invalid 2R hierarchy".into());
                }
                let delta = sub(self.poses[b].pos, self.poses[a].pos);
                if !equal(delta, [0., 0., delta[2]]) || delta[2] >= 0. {
                    return Err("2R links must extend down local Z".into());
                }
                Ok(-delta[2])
            };
            let (upper, lower) = (length(h, k)?, length(k, wheel)?);
            if serial {
                if !equal(self.poses[h].pos, hip) {
                    return Err("hip pivot and mount disagree".into());
                }
                let mut motors = vec![];
                for base in ["hip", "knee", "wheel"] {
                    let name = format!("{base}_{side}");
                    let a = self.motor(&name)?;
                    if a.gear != 1. {
                        return Err(format!(
                            "{name}: 2R curves must use output-side units (gear=1)"
                        ));
                    }
                    let [_, _, inertia, stall, no_load, watts, efficiency] = a.user[..] else {
                        return Err(format!("expected 2R motor curve: {name}"));
                    };
                    motors.push(json!({"inertia":inertia,"stall":stall,"no_load":no_load,"watts":watts,"efficiency":efficiency}));
                }
                if !d["serial_motors"].is_null() && d["serial_motors"].as_array() != Some(&motors) {
                    return Err("2R motors must match across sides".into());
                }
                d["serial_motors"] = Value::Array(motors);
                d["hip_speed_rad_s"] = json!(self.rate(&format!("hip_{side}"))?);
            } else {
                let (b, _) = self.axis(&format!("hip_{side}b"), "hinge", Y)?;
                let (j, _) = self.axis(&format!("knee_{side}b"), "hinge", Y)?;
                if !close(length(b, j)?, upper) {
                    return Err("unequal five-bar arms".into());
                }
            }
            if (side == "r") != (hip[1] < 0.) {
                return Err(format!("wrong hip side {side}"));
            }
            let speed = self.rate(&format!("wheel_{side}"))? * r;
            if speed <= 0. {
                return Err("non-positive wheel rate".into());
            }
            let dimensions = [hip[1].abs(), hip[2], upper, lower, r, w, speed];
            if geometry.is_some_and(|old| old != dimensions) {
                return Err("asymmetric legs unsupported".into());
            }
            geometry = Some(dimensions);
        }
        let [half, height, upper, lower, r, w, speed] = geometry.unwrap();
        d["speed_reference_mps"] = json!(speed);
        d["track_m"] = json!(half * 2.);
        d["hip_height_m"] = json!(height);
        d["wheelbase_m"] = json!(0);
        d["leg_upper_m"] = json!(upper);
        d["leg_lower_m"] = json!(lower);
        d["wheel_radius_m"] = json!(r);
        d["wheel_width_m"] = json!(w);
        Ok(())
    }

    fn arm(&self, d: &mut Value, key: &str) -> R<()> {
        let mut arm = d[key].take();
        if !arm.is_object() {
            return Err(format!("missing rules.{key}"));
        }
        let (base, site) = self.site(&format!("{key}_base"))?;
        arm["base_m"] = json!(base.pos);
        arm["mast_half_size_m"] = json!(size(&site.size, key)?);
        let (mut links, mut motors, mut limits, mut stowed, mut rates) =
            (vec![], vec![], vec![], vec![], vec![]);
        let mut mass = 0.;
        let mut parent = 0;
        let mut jaw = 0.;
        let axes = [Z, Z, X, Z, Y, X, Y, Y];
        for (k, suffix) in [
            "slew",
            "lift",
            "reach",
            "wrist_yaw",
            "wrist_pitch",
            "wrist_roll",
            "jaw_0",
            "jaw_1",
        ]
        .iter()
        .enumerate()
        {
            let name = format!("{key}_{suffix}");
            let kind = if matches!(k, 1 | 2 | 6 | 7) {
                "slide"
            } else {
                "hinge"
            };
            let (i, j) = self.axis(&name, kind, axes[k])?;
            let link = &self.m.links[i];
            if link.parent != Some(parent)
                || !equal(j.pos, [0.; 3])
                || !close(link.pose.quat[0].abs(), 1.)
            {
                return Err(format!("incompatible joint frame for {name}"));
            }
            if k == 0 {
                arm["shoulder_rest_z_m"] = json!(link.pose.pos[2]);
                if !close(base.pos[0], link.pose.pos[0]) || !close(base.pos[1], link.pose.pos[1]) {
                    return Err(format!("{key}: mast and slew pivot must align"));
                }
            } else {
                let offset = match k {
                    6 => 0.028,
                    7 => -0.028,
                    _ => 0.,
                };
                if !equal(link.pose.pos, [0., offset, 0.]) {
                    return Err(format!("{name}: unsupported link offset"));
                }
            }
            if k < 6 {
                parent = i
            }
            if k == 5 {
                let tip = self.site(&format!("{key}_grasp_datum"))?.0;
                let point = self.poses[i].inverse().point(tip.pos);
                if point[0] <= 0. || !equal(point, [point[0], 0., 0.]) {
                    return Err("grasp datum must lie on +X".into());
                }
                arm["tool_length_m"] = json!(point[0]);
            }
            let b = link
                .inertial
                .as_ref()
                .ok_or_else(|| format!("{name}: no inertia"))?;
            let parts: Vec<_> = link
                .geoms
                .iter()
                .filter(|g| g.class == "collision")
                .collect();
            if parts.len() != 1 {
                return Err(format!("{name}: each arm link needs one collider"));
            }
            let collider = shape(parts[0], Pose::default(), false)?;
            links.push(json!({"mass_kg":b.mass,"com_m":b.pose.pos,"inertia_kgm2":diagonal(b,b.pose),"collider":collider}));
            mass += b.mass;
            let range = j.range.ok_or_else(|| format!("{name}: missing travel"))?;
            if k == 7 {
                let sibling = format!("{key}_jaw_0");
                if !self
                    .m
                    .couplings
                    .iter()
                    .any(|(a, b, _)| (a == &name && b == &sibling) || (b == &name && a == &sibling))
                    || range != [-jaw, 0.]
                    || self.motors.contains_key(name.as_str())
                {
                    return Err(format!(
                        "{key} requires symmetric jaws with one coupled drive"
                    ));
                }
                continue;
            }
            if k == 6 {
                if range[0] != 0. {
                    return Err("jaw travel must start at zero".into());
                }
                jaw = range[1];
            }
            limits.push(if k == 6 { [0., 1.] } else { range });
            let a = self.motor(&name)?;
            let [rate, rest, rotor, drag, gain, amps] = a.user[..] else {
                return Err(format!("{name}: incomplete arm motor"));
            };
            rates.push(rate);
            stowed.push(rest);
            motors.push(json!({"ratio":a.gear,"rotor":rotor,"drag":drag,"gain":gain,"amps":amps}));
        }
        arm["links"] = json!(links);
        arm["motors"] = json!(motors);
        arm["moving_mass_kg"] = json!(mass);
        arm["rates"] = json!(rates);
        arm["stowed"] = json!(stowed);
        arm["limits"] = json!(limits);
        arm["jaw_travel_m"] = json!(jaw);
        arm["joints"] = json!([
            "slew",
            "lift",
            "reach",
            "wrist_yaw",
            "wrist_pitch",
            "wrist_roll",
            "grip"
        ]);
        d[key] = arm;
        Ok(())
    }
    fn air(&self, d: &mut Value) -> R<()> {
        if d["chassis_type"] == "hangar" {
            let bays = self
                .sites
                .keys()
                .filter(|k| k.starts_with("drone_bay_"))
                .count();
            let pad = self.site("drone_bay_0")?.0.pos[2];
            for k in 0..bays {
                let (p, s) = self.site(&format!("drone_bay_{k}"))?;
                let grid = [
                    if k < 2 { 0.075 } else { -0.075 },
                    if k % 2 == 0 { 0.075 } else { -0.075 },
                    pad,
                ];
                if !equal(p.pos, grid) || !close(size(&s.size, "bay")?[0] * 2., pad) {
                    return Err("inconsistent hangar bays".into());
                }
            }
            d["drone_count"] = json!(bays);
            d["dock_pad_m"] = json!(pad);
            let link = self
                .m
                .links
                .iter()
                .find(|l| l.name == "drone_template")
                .ok_or("missing drone_template")?;
            let guard = link
                .geoms
                .iter()
                .find(|g| g.kind == "cylinder" && g.name == "drone_guard")
                .ok_or("missing drone_guard")?;
            if !d["drone"].is_object() {
                return Err("expected [rules.drone] parameters".into());
            }
            d["drone"]["mass_kg"] =
                json!(link.inertial.as_ref().ok_or("drone inertia missing")?.mass);
            d["drone"]["radius_m"] = json!(guard.size[0]);
            d["drone"]["height_m"] = json!(2. * guard.size[1]);
        } else {
            let count = self
                .sites
                .keys()
                .filter(|s| s.starts_with("rotor_"))
                .count();
            if !matches!(count, 4 | 6) {
                return Err("flight requires 4 or 6 rotors".into());
            }
            let (p, s) = self.site("rotor_0")?;
            let radius = *s.size.first().ok_or("missing rotor radius")?;
            for k in 1..count {
                let (q, t) = self.site(&format!("rotor_{k}"))?;
                if !close(q.pos[2], p.pos[2]) || s.size != t.size {
                    return Err("inconsistent rotor planes or radii".into());
                }
            }
            d["rotor_count"] = json!(count);
            d["rotor_radius_m"] = json!(radius);
            d["rotor_plane_z_m"] = json!(p.pos[2]);
            d["mast_top_z_m"] = json!(self.site("rope_anchor")?.0.pos[2]);
        }
        Ok(())
    }
}

pub fn lower(m: &Model) -> R<Value> {
    let t = Tree::new(m)?;
    let mut d = m.meta["rules"].clone();
    if !d.is_object() {
        return Err("provide [rules] in rmuc.toml or MJCF <custom>".into());
    }
    for k in [
        "hull_shapes",
        "armor_plates",
        "wheel_mounts",
        "serial_motors",
        "seasons",
        "construction_inspection",
        "camera_site_m",
        "rfid_site_m",
        "mass_kg",
        "com_m",
        "bare_mass_kg",
        "inertia_kgm2",
        "referee_mass_kg",
    ] {
        if d.get(k).is_some() {
            return Err(format!("derived field {k} cannot be supplied"));
        }
    }
    let half = t.fold(&mut d)?;
    t.equipment(&mut d, half)?;
    match d["chassis_type"].as_str() {
        Some("quadrotor" | "hangar") => t.air(&mut d)?,
        Some("wheel_legged") => t.legs(&mut d)?,
        Some("mecanum" | "swerve" | "omni") => t.drive(&mut d)?,
        _ => return Err("invalid chassis_type".into()),
    }
    let mut count = 0;
    for key in ["arm", "arm2"] {
        if t.joints.contains_key(format!("{key}_slew").as_str()) || d.get(key).is_some() {
            t.arm(&mut d, key)?;
            count += 1;
        }
    }
    for (key, idx) in &t.joints {
        if !t.used.borrow().contains(idx) {
            return Err(format!("unsupported moving joint {key} for this chassis"));
        }
    }
    d["arm_count"] = json!(count);
    let mut caps = json!({"deployment":d["deploy_allowed"],"transformation":d["transform_allowed"],
        "jump":d["chassis_type"]=="wheel_legged","self_righting":d["leg_type"]=="serial",
        "tunnel":d["folded_height_m"].as_f64().is_some_and(|h|h>0.&&h<=0.25),"arms":count,"drive":d["chassis_type"]});
    if d["season"] == "2027" {
        caps["launcher"] = d.get("launcher").cloned().unwrap_or(json!("none"));
        caps["drones"] = d.get("drone_count").cloned().unwrap_or(json!(0));
        caps["step_climb_m"] = json!(0);
    }
    if let Some(step) = d.get("step_climb_m") {
        caps["step_climb_m"] = step.clone()
    }
    d["capabilities"] = caps;
    Ok(d)
}
