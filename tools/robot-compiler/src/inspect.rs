//! Static construction checks. This samples the kinematic tree, not the
//! decorative Blender vertices. It deliberately has no Rapier dependency.
use crate::ir::{Geom, Model, Pose};
use serde_json::{json, Value};
use std::{collections::BTreeMap, f64::consts::PI};

type V3 = [f64; 3];
const EPS: f64 = 1e-6;

struct Limits {
    stowed: V3,
    extended: V3,
    mass: Option<f64>,
}

// Same construction tables as scripts/robot_compliance.py. Do not read the
// generated rules.json here: the compiler is used to create that file.
fn limits(season: &str, role: &str) -> Result<Limits, String> {
    let (stowed, extended, mass) = match (season, role) {
        ("2026", "hero") => ([0.8; 3], [1.2; 3], Some(35.)),
        ("2026", "engineer") => ([0.6; 3], [1.2, 1.2, 1.1], Some(35.)),
        ("2026", "infantry") => ([0.6; 3], [0.8; 3], Some(25.)),
        ("2026", "aerial") => ([1.4, 1.4, 1.1], [1.7, 1.7, 0.8], Some(13.)),
        ("2027", "infantry" | "sentry") => ([0.6; 3], [0.8; 3], Some(28.)),
        ("2027", "heavy") => ([0.6; 3], [1.2, 1.2, 1.1], Some(36.)),
        ("2027", "aerial") => ([0.3, 0.3, 0.2], [0.6, 0.3, 0.4], None),
        _ => return Err(format!("no construction profile for {season} {role}")),
    };
    Ok(Limits {
        stowed,
        extended,
        mass,
    })
}

fn check_size(what: &str, measured: V3, limit: V3) -> Result<(), String> {
    if (0..3).any(|k| !measured[k].is_finite() || measured[k] <= 0. || measured[k] > limit[k] + EPS)
    {
        return Err(format!("{what} envelope {measured:?} outside {limit:?} m"));
    }
    Ok(())
}

fn vector(value: &Value, field: &str) -> Result<V3, String> {
    serde_json::from_value(value.clone()).map_err(|_| format!("expected xyz for {field}"))
}

#[derive(Clone, Copy)]
struct Bounds {
    min: V3,
    max: V3,
}

impl Bounds {
    fn empty() -> Self {
        Self {
            min: [f64::INFINITY; 3],
            max: [f64::NEG_INFINITY; 3],
        }
    }

    fn size(self) -> V3 {
        std::array::from_fn(|k| self.max[k] - self.min[k])
    }

    fn include(&mut self, center: V3, half: V3) {
        for k in 0..3 {
            self.min[k] = self.min[k].min(center[k] - half[k]);
            self.max[k] = self.max[k].max(center[k] + half[k]);
        }
    }

    fn prism(&mut self, frame: Pose, half: V3) {
        let [a, b, c] = [
            frame.rotate([half[0], 0., 0.]),
            frame.rotate([0., half[1], 0.]),
            frame.rotate([0., 0., half[2]]),
        ];
        self.include(
            frame.pos,
            std::array::from_fn(|k| a[k].abs() + b[k].abs() + c[k].abs()),
        );
    }

    fn primitive(&mut self, world: Pose, geom: &Geom) -> Result<(), String> {
        let frame = world.compose(geom.pose);
        let s = &geom.size;
        match (geom.kind.as_str(), s.as_slice()) {
            ("box" | "round_box" | "round_cuboid", [a, b, c, ..]) => {
                self.prism(frame, [*a, *b, *c])
            }
            ("sphere", [r, ..]) => self.include(frame.pos, [*r; 3]),
            ("cylinder" | "capsule", [radius, half, ..]) => {
                // Support of the circular rim, not the corners of a rotated box.
                let z = frame.rotate([0., 0., 1.]);
                self.include(
                    frame.pos,
                    std::array::from_fn(|k| {
                        let r = if geom.kind == "capsule" {
                            1.
                        } else {
                            (1. - z[k] * z[k]).max(0.).sqrt()
                        };
                        z[k].abs() * half + radius * r
                    }),
                );
            }
            ("mesh", _) => {} // Mesh vertices are inspected separately in Blender.
            _ => {
                return Err(format!(
                    "unsupported inspection primitive {} {:?}",
                    geom.kind, s
                ))
            }
        }
        Ok(())
    }
}

fn armor(frame: Pose, half: [f64; 2], face: usize) -> Result<(f64, Value), String> {
    let normal = frame.rotate([1., 0., 0.]);
    let right = frame.rotate([0., 1., 0.]);
    let up = frame.rotate([0., 0., 1.]);
    let tilt = normal[2].clamp(-1., 1.).acos().to_degrees();
    let yaw = normal[1].atan2(normal[0]) - face as f64 * PI * 0.5;
    let lower = frame.pos[2] - right[2].abs() * half[0] - up[2].abs() * half[1];
    if (tilt - 75.).abs() > 1e-5
        || right[2].abs() >= 5f64.to_radians().sin()
        || up[2] <= 0.
        || yaw.cos() < 5f64.to_radians().cos() - EPS
    {
        return Err(format!("armor_{face}: expected an outward, level plate at 75 degrees to +Z; got {tilt} degrees"));
    }
    if lower <= 0. || lower > 0.4 + EPS {
        return Err(format!(
            "armor_{face}: lower edge {lower} m outside (0, 0.4]"
        ));
    }
    if frame.pos[1 - face % 2].abs() > 0.05 + EPS
        || frame.pos[face % 2] * (if face < 2 { 1. } else { -1. }) <= 0.
    {
        return Err(format!(
            "armor_{face}: center outside chassis mounting limits"
        ));
    }
    Ok((
        lower,
        json!({"center_m":frame.pos,"normal":normal,"lower_edge_m":lower,"normal_to_up_deg":tilt}),
    ))
}

struct Rig<'a> {
    model: &'a Model,
    hardware: &'a Value,
    joints: BTreeMap<&'a str, usize>,
    stowed: Vec<f64>,
}

impl<'a> Rig<'a> {
    fn new(model: &'a Model, hardware: &'a Value) -> Result<Self, String> {
        let mut joints = BTreeMap::new();
        let mut stowed = vec![0.; model.links.len()];
        for (i, link) in model.links.iter().enumerate() {
            if let Some(j) = &link.joint {
                joints.insert(j.name.as_str(), i);
                let mut value = model
                    .actuators
                    .iter()
                    .find(|a| a.joint == j.name)
                    .and_then(|a| a.user.get(1))
                    .copied()
                    .unwrap_or(0.);
                if let Some((arm, jaw)) = j.name.split_once("_jaw_") {
                    // The SDK reports one normalized gap. The two FK sliders
                    // are signed distances in opposite directions.
                    let gap = hardware[arm]["stowed"][6]
                        .as_f64()
                        .ok_or("missing jaw gap")?;
                    let travel = hardware[arm]["jaw_travel_m"]
                        .as_f64()
                        .ok_or("missing jaw travel")?;
                    value = gap * travel * if jaw == "0" { 1. } else { -1. };
                }
                if let Some([lo, hi]) = j.range {
                    if value < lo - EPS || value > hi + EPS {
                        return Err(format!(
                            "{}: stowed coordinate {value} outside joint range",
                            j.name
                        ));
                    }
                }
                stowed[i] = value;
            }
        }
        Ok(Self {
            model,
            hardware,
            joints,
            stowed,
        })
    }

    fn pose(&self, q: &[f64], packed: bool) -> Result<Bounds, String> {
        let mut world: Vec<Pose> = Vec::with_capacity(q.len());
        let mut bounds = Bounds::empty();
        let mut excluded = vec![false; q.len()];
        for (i, link) in self.model.links.iter().enumerate() {
            let mut local = link.pose;
            if let Some(j) = &link.joint {
                local = local.compose(j.motion(q[i]));
            }
            let frame = match link.parent {
                Some(p) => world[p].compose(local),
                None => local,
            };
            world.push(frame);
            let key = link
                .joint
                .as_ref()
                .map_or(link.name.as_str(), |j| j.name.as_str());
            excluded[i] = link.parent.is_some_and(|p| excluded[p])
                || (packed
                    && self.hardware["role"] == "heavy"
                    && matches!(key, "launcher_module" | "gun_pitch"))
                || (self.hardware["chassis_type"] == "quadrotor" && link.name == "safety_mast");
            if excluded[i] {
                continue;
            }
            let visual = link
                .geoms
                .iter()
                .any(|g| g.class == "visual" && g.kind != "mesh");
            for g in &link.geoms {
                // The jaw capsule's round end is a conservative contact skin,
                // not part of the finger. Elsewhere keep solid colliders even
                // when a link also carries a smaller display shell.
                if g.class == "interlock_obstacle"
                    || (visual && key.contains("_jaw_") && g.class == "collision")
                    || (packed && self.hardware["role"] == "heavy" && g.name == "turret_hull")
                {
                    continue;
                }
                bounds.primitive(frame, g)?;
            }
            for site in &link.sites {
                let mut p = frame.compose(site.pose);
                if let Some(id) = site.name.strip_prefix("armor_") {
                    let half = site.size.as_slice();
                    if half.len() != 3 {
                        return Err(format!("{}: expected half extents", site.name));
                    }
                    if packed && matches!(id, "1" | "3") {
                        let travel = self.hardware["inspection_side_travel_m"]
                            .as_f64()
                            .unwrap_or(0.);
                        p.pos[1] -= p.pos[1].signum() * travel;
                    }
                    bounds.prism(p, [0., half[1], half[2]]);
                } else if site.name.starts_with("drone_bay_") {
                    let drone = &self.hardware["drone"];
                    let r = drone["radius_m"].as_f64().ok_or("missing drone radius")?;
                    let h = drone["height_m"].as_f64().ok_or("missing drone height")? / 2.;
                    p.pos[2] += h;
                    bounds.prism(p, [r, r, h]);
                } else if matches!(
                    site.name.as_str(),
                    "muzzle" | "grasp_datum" | "arm_grasp_datum" | "arm2_grasp_datum"
                ) {
                    bounds.include(p.pos, [0.; 3]);
                }
            }
        }
        Ok(bounds)
    }

    fn set(&self, q: &mut [f64], name: &str, value: f64) {
        if let Some(&i) = self.joints.get(name) {
            let range = self.model.links[i].joint.as_ref().unwrap().range;
            q[i] = match range {
                Some([lo, hi]) => value.clamp(lo, hi),
                None => value,
            };
        }
    }

    // Enforce the same horizontal wrist workspace as bounded_arm_pose in
    // assets/blender/robot_specs.py. A geometric joint limit alone is not a
    // reachable simultaneous extension for the two outboard manipulators.
    fn extend_arm(
        &self,
        q: &mut [f64],
        name: &str,
        slew: f64,
        lift: usize,
        pitch: f64,
    ) -> Result<(), String> {
        let arm = &self.hardware[name];
        if arm.is_null() {
            return Ok(());
        }
        let base = vector(&arm["base_m"], "arm.base_m")?;
        let limits = &arm["limits"];
        let tool = arm["tool_length_m"]
            .as_f64()
            .ok_or("missing arm.tool_length_m")?;
        let mut reach = limits[2][1].as_f64().ok_or("missing arm reach limit")?;
        if let Some(half) = arm["workspace_half_m"].as_f64() {
            for (a, c) in [(base[0], slew.cos()), (base[1], slew.sin())] {
                if c.abs() > EPS {
                    reach = reach.min((half.copysign(c) - a) / c - tool * pitch.cos());
                }
            }
        }
        let height = limits[1][lift].as_f64().ok_or("missing arm lift limits")?;
        let jaw = arm["jaw_travel_m"].as_f64().ok_or("missing jaw travel")?;
        for (axis, value) in [
            ("slew", slew),
            ("lift", height),
            ("reach", reach),
            ("wrist_yaw", 0.),
            ("wrist_pitch", pitch),
            ("wrist_roll", 0.),
            ("jaw_0", jaw),
            ("jaw_1", -jaw),
        ] {
            self.set(q, &format!("{name}_{axis}"), value);
        }
        Ok(())
    }
}

impl Rig<'_> {
    // Drive the hip and knee as a pair. Independent extrema would sample
    // broken five-bar loops, or serial configurations outside suspension travel.
    fn legs(&self, q: &mut [f64], length: f64, swing: f64) -> Result<(), String> {
        let serial = self.hardware["leg_type"] == "serial";
        let a = self.hardware["leg_upper_m"].as_f64().unwrap_or(0.15);
        let b = self.hardware["leg_lower_m"].as_f64().unwrap_or(0.29);
        let bend = |distance: f64| {
            ((a * a + distance * distance - b * b) / (2. * a * distance))
                .clamp(-1., 1.)
                .acos()
        };
        for (joint, i) in &self.joints {
            let Some(side) = joint.strip_prefix("hip_") else {
                continue;
            };
            let Some(knee) = self.joints.get(format!("knee_{side}").as_str()) else {
                continue;
            };
            let pivot = self.model.links[*i].pose.pos;
            let x = -length * swing.sin() - pivot[0];
            let z = self.hardware["hip_height_m"]
                .as_f64()
                .ok_or("missing leg hip")?
                - length * swing.cos()
                - pivot[2];
            let distance = x.hypot(z);
            if distance > a + b + EPS || distance < (a - b).abs() - EPS || distance < EPS {
                return Err(format!("{joint}: stroke outside two-link workspace"));
            }
            let hip = (-x).atan2(-z)
                + if serial || side.ends_with('b') {
                    bend(distance)
                } else {
                    -bend(distance)
                };
            q[*i] = hip;
            q[*knee] = (-(x + a * hip.sin())).atan2(-(z + a * hip.cos())) - hip;
        }
        Ok(())
    }

    fn extended(&self) -> Result<(V3, usize), String> {
        let mut rest = self.stowed.clone();
        let mut maximum = [0f64; 3];
        let mut count = 0;
        let mut sample = |q: &[f64]| -> Result<(), String> {
            let measured = self.pose(q, false)?.size();
            for i in 0..3 {
                maximum[i] = maximum[i].max(measured[i]);
            }
            count += 1;
            Ok(())
        };
        for (name, i) in &self.joints {
            if name.starts_with("suspension_") || *name == "gun_elevator" {
                rest[*i] = 0.;
            }
        }
        let mut bases = vec![];
        if self.hardware["chassis_type"] == "wheel_legged" {
            for k in ["leg_min_m", "leg_nominal_m", "leg_max_m"] {
                let length = self.hardware[k].as_f64().ok_or(format!("missing {k}"))?;
                let steps = if self.hardware["leg_type"] == "serial" && k != "leg_max_m" {
                    8
                } else {
                    1
                };
                for i in 0..steps {
                    let mut q = rest.clone();
                    self.legs(&mut q, length, i as f64 * PI / 4.)?;
                    bases.push(q);
                }
            }
        } else {
            bases.push(rest.clone());
        }
        for mut q in bases {
            sample(&q)?;
            if let Some(&pitch) = self.joints.get("gun_pitch") {
                let [lo, hi] = self.model.links[pitch]
                    .joint
                    .as_ref()
                    .unwrap()
                    .range
                    .unwrap_or([0., 0.]);
                for yaw in 0..24 {
                    self.set(&mut q, "turret_yaw", yaw as f64 * PI / 12.);
                    for value in [lo, 0., hi] {
                        self.set(&mut q, "gun_pitch", value);
                        sample(&q)?;
                    }
                }
            }
        }
        if !self.hardware["arm"].is_null() {
            let lim = &self.hardware["arm"]["limits"];
            let axis = |i: usize, j: usize| lim[i][j].as_f64().ok_or("missing arm joint limit");
            for slew in [axis(0, 0)?, -PI / 2., 0., PI / 2., axis(0, 1)?] {
                for lift in [0, 1] {
                    for pitch in [axis(4, 0)?, 0., axis(4, 1)?] {
                        let mut q = rest.clone();
                        self.extend_arm(&mut q, "arm", slew, lift, pitch)?;
                        self.extend_arm(&mut q, "arm2", -slew, lift, pitch)?;
                        sample(&q)?;
                    }
                }
            }
        }
        // Also exercise non-leg ancillary axes (folding and suspension).
        for (i, link) in self.model.links.iter().enumerate() {
            let Some(j) = &link.joint else { continue };
            if ["hip_", "knee_", "arm_", "arm2_"]
                .iter()
                .any(|s| j.name.starts_with(*s))
            {
                continue;
            }
            if let Some(range) = j.range {
                for value in range {
                    let mut q = rest.clone();
                    q[i] = value;
                    sample(&q)?;
                }
            }
        }
        Ok((maximum, count))
    }
}

pub fn inspect(model: &Model, hardware: &Value) -> Result<Value, String> {
    let season = hardware["season"].as_str().unwrap_or("2026");
    let role = hardware["role"].as_str().ok_or("missing role")?;
    let spec = limits(season, role)?;
    let number = |k: &str| {
        hardware[k]
            .as_f64()
            .filter(|v| v.is_finite())
            .ok_or_else(|| format!("missing or invalid {k}"))
    };
    let mass = number("mass_kg")?;
    let bare = number("bare_mass_kg")?;
    let referee = number("referee_mass_kg")?;
    let weighed = if season == "2026" { bare } else { mass };
    if bare <= 0.
        || referee < 0.
        || (bare + referee - mass).abs() > EPS
        || spec.mass.is_some_and(|max| weighed > max + EPS)
    {
        return Err(format!(
            "{season} {role}: invalid mass or mass limit exceeded ({weighed} kg)"
        ));
    }
    if role == "heavy" {
        let module = number("launcher_module_kg")?;
        if module <= 0. || module > 6. + EPS || mass + module > 41. + EPS {
            return Err("launcher or installed mass exceeds limit".into());
        }
        check_size(
            "launcher",
            vector(
                &hardware["launcher_module_stowed_m"],
                "launcher_module_stowed_m",
            )?,
            [0.4; 3],
        )?;
    }
    if role == "aerial" && season == "2027" {
        // S75–S83 apply to each flying vehicle, independently of its dock.
        let drone = &hardware["drone"];
        let m = drone["mass_kg"].as_f64().ok_or("missing drone mass")?;
        if m <= 0. || m > 0.249 + EPS {
            return Err(format!("drone mass {m} kg outside (0, 0.249]"));
        }
        let limit = if m < 0.15 {
            0.141
        } else {
            ((0.3225 - m) / 0.001225).round() / 1000.
        };
        let diameter = drone["radius_m"].as_f64().ok_or("missing guard radius")? * 2.;
        let height = drone["height_m"].as_f64().ok_or("missing drone height")?;
        check_size("drone", [diameter, diameter, height], [limit; 3])?;
    }
    for (field, limit) in [("stowed_m", spec.stowed), ("extended_m", spec.extended)] {
        if !hardware[field].is_null() {
            check_size(field, vector(&hardware[field], field)?, limit)?;
        }
    }
    let com = vector(&hardware["com_m"], "com_m")?;
    let inertia = vector(&hardware["inertia_kgm2"], "inertia_kgm2")?;
    if inertia.iter().any(|v| *v <= 0. || !v.is_finite()) {
        return Err("non-positive inertia".into());
    }

    let mut plates = BTreeMap::new();
    let mut low = f64::INFINITY;
    let mut high = f64::NEG_INFINITY;
    for (link, world) in model.links.iter().zip(model.poses()) {
        for site in &link.sites {
            let Some(id) = site.name.strip_prefix("armor_") else {
                continue;
            };
            let face: usize = id
                .parse()
                .map_err(|_| format!("invalid armor site {}", site.name))?;
            let s = &site.size;
            if face >= 4 || s.len() != 3 || !(s[1] > 0. && s[2] > 0.) || plates.contains_key(&face)
            {
                return Err(format!("invalid armor site {}", site.name));
            }
            let (edge, report) = armor(world.compose(site.pose), [s[1], s[2]], face)?;
            plates.insert(face, report);
            low = low.min(edge);
            high = high.max(edge);
        }
    }
    if role != "aerial" && plates.len() != 4 {
        return Err("ground robot requires armor_0..3".into());
    }
    if high - low > 0.1 + EPS {
        return Err("armor lower edges differ by over 100 mm".into());
    }
    let rig = Rig::new(model, hardware)?;
    let mut packed = rig.stowed.clone();
    if hardware["chassis_type"] == "wheel_legged" {
        // The unpowered transport posture used in pose_inspection and
        // robotRig.transportPose is distinct from the nominal spring length.
        let serial = hardware["leg_type"] == "serial";
        let length: f64 = if serial {
            0.16
        } else if role == "hero" {
            0.29
        } else if hardware["leg_lower_m"].as_f64().unwrap_or(0.29) > 0.30 {
            0.236
        } else {
            0.218
        };
        let (lo, hi) = (number("leg_min_m")?, number("leg_max_m")?);
        if lo <= 0. || hi <= lo {
            return Err("invalid leg travel".into());
        }
        rig.legs(
            &mut packed,
            length.clamp(lo, hi),
            if serial { PI } else { 0. },
        )?;
    }
    let stowed = rig.pose(&packed, true)?;
    check_size("stowed FK", stowed.size(), spec.stowed)?;
    let (extended, count) = rig.extended()?;
    check_size("extended FK", extended, spec.extended)?;
    if (0..3).any(|k| {
        !com[k].is_finite() || com[k] < stowed.min[k] - EPS || com[k] > stowed.max[k] + EPS
    }) {
        return Err(format!(
            "center of mass {com:?} outside stowed bounds {:?}..{:?}",
            stowed.min, stowed.max
        ));
    }
    Ok(json!({
        "slot":hardware["slot"],"season":season,"role":role,"mass_kg":mass,
        "bare_mass_kg":bare,"referee_mass_kg":referee,"com_m":com,"inertia_kgm2":inertia,
        "stowed_limit_m":spec.stowed,"extended_limit_m":spec.extended,
        "stowed_fk_m":stowed.size(),"extended_fk_max_m":extended,"extended_samples":count,
        "armor":plates.into_values().collect::<Vec<_>>(),
        "method":"sampled primitive FK",
        "mesh_references_excluded":model.links.iter().flat_map(|l|&l.geoms).filter(|g|g.mesh.is_some()).count(),
        "issues":[]
    }))
}
