//! Portable robot parameters. Shared by the offline compiler and the simulator.
//! SI units, +X forward, +Y left, +Z up, quaternions in MJCF (w,x,y,z) order.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub type Point = [f64; 3];
pub const IDENTITY: [f64; 4] = [1., 0., 0., 0.];
fn identity() -> [f64; 4] {
    IDENTITY
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
pub struct CollisionShape {
    #[serde(default)]
    pub pos: Point,
    #[serde(default = "identity")]
    pub quat: [f64; 4],
    #[serde(default)]
    pub follow_muzzle: bool,
    #[serde(flatten)]
    pub primitive: Primitive,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Primitive {
    Cuboid {
        half_extents: Point,
    },
    RoundCuboid {
        half_extents: Point,
        radius: f64,
    },
    Cylinder {
        half_length: f64,
        radius: f64,
    },
    Capsule {
        radius: f64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        half_length: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from: Option<Point>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        to: Option<Point>,
    },
    Sphere {
        radius: f64,
    },
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct ArmorPlateSpec {
    pub center: Point,
    pub normal: Point,
    pub right: Point,
    pub up: Point,
    pub half_w: f64,
    pub half_h: f64,
}

/// Output-side inertia, stall torque, unloaded angular speed, power and efficiency.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct SerialMotor {
    pub inertia: f64,
    pub stall: f64,
    pub no_load: f64,
    pub watts: f64,
    pub efficiency: f64,
}

/// Transmission in rad/rad or rad/m, rotor inertia, output damping,
/// velocity-loop gain and current limit. The gripper is a single shared drive.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct ArmMotor {
    pub ratio: f64,
    pub rotor: f64,
    pub drag: f64,
    pub gain: f64,
    pub amps: f64,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct ArmLink {
    pub mass_kg: f64,
    pub com_m: Point,
    pub inertia_kgm2: Point,
    pub collider: CollisionShape,
}

// v0.8.1 defaults are engineering estimates. Keep a single definition for
// old replays, compact built-ins and migration of existing catalogues.
pub const SERIAL_MOTORS: [SerialMotor; 3] = [
    SerialMotor {
        inertia: 0.024,
        stall: 42.,
        no_load: 30.,
        watts: 720.,
        efficiency: 0.8,
    },
    SerialMotor {
        inertia: 0.018,
        stall: 88.,
        no_load: 80.,
        watts: 1650.,
        efficiency: 0.8,
    },
    SerialMotor {
        inertia: 0.006,
        stall: 11.,
        no_load: 60.,
        watts: 150.,
        efficiency: 0.8,
    },
];

impl ArmMotor {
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
pub const ARM_MOTORS: [ArmMotor; 7] = [
    ArmMotor::new(140., 4.0e-6, 0.10, 9.0, 3.5),
    ArmMotor::new(800., 2.2e-6, 4.00, 165., 5.0),
    ArmMotor::new(650., 2.2e-6, 3.00, 115., 4.0),
    ArmMotor::new(85., 1.6e-6, 0.01, 0.95, 2.0),
    ArmMotor::new(85., 1.6e-6, 0.01, 0.95, 2.5),
    ArmMotor::new(65., 1.1e-6, 0.005, 0.25, 1.5),
    ArmMotor::new(4000., 0.25e-6, 5.0, 255., 4.0),
];

impl CollisionShape {
    fn at(pos: Point, primitive: Primitive) -> Self {
        Self {
            pos,
            primitive,
            quat: IDENTITY,
            follow_muzzle: false,
        }
    }
    fn cuboid(pos: Point, half_extents: Point) -> Self {
        Self::at(pos, Primitive::Cuboid { half_extents })
    }
    fn sphere(pos: Point, radius: f64) -> Self {
        Self::at(pos, Primitive::Sphere { radius })
    }
    fn along_x(x0: f64, x1: f64, radius: f64) -> Self {
        Self::at(
            [0.; 3],
            Primitive::Capsule {
                radius,
                from: Some([x0, 0., 0.]),
                to: Some([x1, 0., 0.]),
                half_length: None,
            },
        )
    }
}

pub fn arm_parts(tool: f64) -> [(f64, Point, Point); 8] {
    [
        (0.16, [0.; 3], [0.09, 0.09, 0.04]),
        (0.49, [0.05, 0., 0.], [0.22, 0.04, 0.046]),
        (0.46, [-0.085, 0., 0.], [0.18, 0.038, 0.038]),
        (0.15, [0.; 3], [0.055; 3]),
        (0.14, [0.; 3], [0.051; 3]),
        (0.22, [tool * 0.25, 0., 0.], [tool * 0.5, 0.06, 0.04]),
        (0.09, [tool * 0.75, 0., 0.], [tool * 0.5, 0.02, 0.025]),
        (0.09, [tool * 0.75, 0., 0.], [tool * 0.5, 0.02, 0.025]),
    ]
}

pub fn arm_links(moving: f64, tool: f64, tail: f64, reach: f64) -> [ArmLink; 8] {
    let parts = arm_parts(tool);
    std::array::from_fn(|i| {
        let (kg, com_m, size) = parts[i];
        let mass_kg = moving * kg / 1.8;
        let squared = size.map(|v| v * v);
        let sum = squared[0] + squared[1] + squared[2];
        let inertia_kgm2 = squared.map(|s| (sum - s) * (mass_kg / 12.));
        let collider = match i {
            0 => CollisionShape::sphere([0.; 3], 0.035),
            1 => CollisionShape::along_x(-tail, 0.135, 0.022),
            2 => CollisionShape::along_x(0.135 - reach, 0., 0.019),
            3 => CollisionShape::sphere([0.; 3], 0.026),
            4 => CollisionShape::sphere([0.; 3], 0.025),
            5 => CollisionShape::along_x(0., tool * 0.49, 0.025),
            _ => CollisionShape::along_x(tool * 0.49, tool, 0.014),
        };
        ArmLink {
            mass_kg,
            com_m,
            inertia_kgm2,
            collider,
        }
    })
}

pub fn plate(face: usize, distance: f64, z: f64, offset: f64, half_w: f64) -> ArmorPlateSpec {
    let tilt = 15.0_f64.to_radians();
    let a = face as f64 * std::f64::consts::FRAC_PI_2;
    let (nx, ny) = (libm::cos(a), libm::sin(a));
    let normal = [nx * libm::cos(tilt), ny * libm::cos(tilt), libm::sin(tilt)];
    let center = [
        nx * distance + normal[0] * offset,
        ny * distance + normal[1] * offset,
        z + normal[2] * offset,
    ];
    ArmorPlateSpec {
        center,
        normal,
        right: [-ny, nx, 0.],
        up: [
            -nx * libm::sin(tilt),
            -ny * libm::sin(tilt),
            libm::cos(tilt),
        ],
        half_w,
        half_h: 0.0625,
    }
}

/// Inputs shared by the runtime fallback and offline comparison. The moving
/// leg tips are deliberately outside this list since they follow the 2R solve.
pub enum BaseHull {
    Hangar {
        pad: f64,
    },
    Flight {
        rotors: u32,
        guard: f64,
        radius: f64,
        skid: f64,
    },
    Legs {
        hip: f64,
        muzzle: f64,
    },
    Wheels {
        clearance: f64,
        muzzle: f64,
        telescope: bool,
        crouch: bool,
        engineer: bool,
    },
}

pub fn legacy_hull([x, y, z]: Point, base: BaseHull) -> Vec<CollisionShape> {
    let mut hull = Vec::new();
    let trunk = |z0, rx| {
        CollisionShape::at(
            [0., 0., z0],
            Primitive::RoundCuboid {
                half_extents: [x * rx, y * 0.42, z / 2.],
                radius: 0.012,
            },
        )
    };
    let head = |height| CollisionShape::cuboid([0., 0., height], [0.09, 0.10, 0.06]);
    match base {
        BaseHull::Hangar { pad } => {
            // The four dock cells are open. The pad is half a millimetre
            // below the kinematic landing height to avoid a release impulse.
            let rim = (z - pad) * 0.5;
            let bed = pad - 0.0005;
            hull.push(CollisionShape::cuboid(
                [0., 0., bed / 2.],
                [x / 2., y / 2., bed / 2.],
            ));
            for p in [-0.1485, 0., 0.1485] {
                hull.push(CollisionShape::cuboid(
                    [p, 0., pad + rim],
                    [0.0015, 0.147, rim],
                ));
                hull.push(CollisionShape::cuboid(
                    [0., p, pad + rim],
                    [0.15, 0.0015, rim],
                ));
            }
        }
        BaseHull::Flight {
            rotors,
            guard,
            radius,
            skid,
        } => {
            hull.push(trunk(guard, 0.42));
            let centers = if rotors == 6 {
                (0..6)
                    .map(|k| {
                        let a = k as f64 * std::f64::consts::TAU / 6.;
                        [0.46 * libm::cos(a), 0.46 * libm::sin(a)]
                    })
                    .collect::<Vec<_>>()
            } else {
                vec![[-0.33, -0.33], [-0.33, 0.33], [0.33, -0.33], [0.33, 0.33]]
            };
            for [x, y] in centers {
                hull.push(CollisionShape::at(
                    [x, y, guard],
                    Primitive::Cylinder {
                        half_length: 0.08,
                        radius,
                    },
                ));
            }
            for y in [-skid, skid] {
                hull.push(CollisionShape::cuboid([0., y, 0.018], [0.14, 0.012, 0.018]));
            }
        }
        BaseHull::Legs { hip, muzzle } => {
            hull.push(trunk(hip, 0.45));
            hull.push(head(muzzle - 0.07));
        }
        BaseHull::Wheels {
            clearance,
            muzzle,
            telescope,
            crouch,
            engineer,
        } => {
            hull.push(trunk(clearance + z / 2., 0.42));
            if !engineer {
                let mut gimbal = head(if telescope {
                    muzzle + 0.005
                } else {
                    muzzle.max(0.40) - 0.07
                });
                gimbal.follow_muzzle = telescope || crouch;
                hull.push(gimbal);
            }
            for dx in [-x / 2., x / 2.] {
                for dy in [-y / 2., y / 2.] {
                    hull.push(CollisionShape::sphere([dx, dy, clearance + 0.03], 0.018));
                }
            }
        }
    }
    hull
}

pub fn mast([x, y, z]: Point, half: Point) -> CollisionShape {
    CollisionShape::cuboid([x, y, z + half[2]], half)
}

/// Extract the old solver's implicit geometry for migration, and as the
/// reference for stripping redundant extensions at build time.
#[allow(dead_code)] // Used by the standalone compiler and migration tests.
pub fn defaults(d: &Value) -> Result<Value, String> {
    let num = |key: &str| {
        d[key]
            .as_f64()
            .ok_or_else(|| format!("expected number: {key}"))
    };
    let point = |p: &Value| <[f64; 3]>::deserialize(p).map_err(|e| e.to_string());
    let [x, y, height] = point(&d["chassis_size_m"])?;
    let mut out = json!({});
    let muzzle = num("muzzle_z_m")?;
    let base = match d["chassis_type"].as_str().ok_or("missing chassis_type")? {
        "hangar" => BaseHull::Hangar {
            pad: num("dock_pad_m")?,
        },
        "quadrotor" => BaseHull::Flight {
            rotors: num("rotor_count")? as u32,
            guard: num("guard_center_z_m")?,
            radius: num("guard_radius_m")?,
            skid: num("landing_skid_half_track_m")?,
        },
        "wheel_legged" => {
            if d["leg_type"] == "serial" {
                out["serial_motors"] = json!(SERIAL_MOTORS);
            }
            BaseHull::Legs {
                hip: num("hip_height_m")?,
                muzzle,
            }
        }
        _ => {
            let (a, b, c) = (
                num("wheelbase_m")? / 2.,
                num("track_m")? / 2.,
                num("wheel_radius_m")? + num("suspension_rest_m")?,
            );
            out["wheel_mounts"] = json!([[-a, -b, c], [-a, b, c], [a, -b, c], [a, b, c]]);
            BaseHull::Wheels {
                clearance: num("ground_clearance_m")?
                    + num("suspension_static_compression_m")?
                    + 0.012,
                muzzle,
                telescope: d["transform_allowed"] == true,
                crouch: d["crouched_muzzle_z_m"].is_number(),
                engineer: d["role"] == "engineer",
            }
        }
    };
    let mut hull = legacy_hull([x, y, height], base);
    if d["role"] != "aerial" {
        let z = num("armor_center_z_m")?;
        let offset = num("armor_mount_offset_m")?;
        let inset = num("armor_inset_m")?;
        let face_offset = num("armor_hit_face_offset_m")?;
        let half_w = if d["role"] == "hero" {
            0.23 / 2.
        } else {
            0.135 / 2.
        };
        let plates: [_; 4] = std::array::from_fn(|i| {
            if i % 2 == 0 {
                plate(i, x / 2. - inset + offset, z, face_offset, half_w)
            } else {
                plate(
                    i,
                    y / 2. - inset + d["armor_side_mount_offset_m"].as_f64().unwrap_or(offset),
                    d["armor_side_center_z_m"].as_f64().unwrap_or(z),
                    face_offset,
                    half_w,
                )
            }
        });
        out["armor_plates"] = json!(plates);
    }
    for name in ["arm", "arm2"] {
        let arm = &d[name];
        if arm.is_null() {
            continue;
        }
        let [x, y, z] = point(&arm["base_m"])?;
        let half = point(&arm["mast_half_size_m"])?;
        hull.push(mast([x, y, z], half));
        let number = |v: &Value| v.as_f64().ok_or_else(|| format!("invalid {name} number"));
        let links = arm_links(
            number(&arm["moving_mass_kg"])?,
            number(&arm["tool_length_m"])?,
            number(&arm["boom_tail_m"])?,
            number(&arm["stowed"][2])?,
        );
        out[name] = json!({"links":links,"motors":ARM_MOTORS});
    }
    out["hull_shapes"] = json!(hull);
    Ok(out)
}

/// Only strip redundant fields. Preserve shape order (contact pair ordering
/// affects replays) and leave any meaningful change to an individual motor
/// or face explicit. The tolerance covers floating-point frame conversions.
#[allow(dead_code)] // Used by the standalone compiler and migration tests.
pub fn omit_defaults(design: &mut Value) -> Result<(), String> {
    fn matches(a: &Value, b: &Value) -> bool {
        match (a, b) {
            (Value::Number(x), Value::Number(y)) => match (x.as_f64(), y.as_f64()) {
                (Some(x), Some(y)) => (x - y).abs() <= 1e-12 * x.abs().max(y.abs()).max(1.),
                _ => false,
            },
            (Value::Array(xs), Value::Array(ys)) => {
                xs.len() == ys.len() && xs.iter().zip(ys).all(|(x, y)| matches(x, y))
            }
            (Value::Object(xs), Value::Object(ys)) => {
                xs.len() == ys.len()
                    && ys
                        .iter()
                        .all(|(k, y)| xs.get(k).is_some_and(|x| matches(x, y)))
            }
            _ => a == b,
        }
    }
    fn strip<T: serde::de::DeserializeOwned + Serialize>(
        entry: &mut Value,
        expected: &Value,
        key: &str,
    ) -> Result<(), String> {
        if let Some(value) = entry.get(key) {
            let typed = T::deserialize(value).map_err(|e| format!("{key}: {e}"))?;
            if matches(&json!(typed), &expected[key]) {
                entry.as_object_mut().unwrap().remove(key);
            }
        }
        Ok(())
    }
    let expected = defaults(design)?;
    strip::<Vec<CollisionShape>>(design, &expected, "hull_shapes")?;
    strip::<[ArmorPlateSpec; 4]>(design, &expected, "armor_plates")?;
    strip::<[Point; 4]>(design, &expected, "wheel_mounts")?;
    strip::<[SerialMotor; 3]>(design, &expected, "serial_motors")?;
    for name in ["arm", "arm2"] {
        if let Some(entry) = design.get_mut(name) {
            strip::<[ArmLink; 8]>(entry, &expected[name], "links")?;
            strip::<[ArmMotor; 7]>(entry, &expected[name], "motors")?;
        }
    }
    Ok(())
}

fn unit(v: &[f64]) -> bool {
    (v.iter().map(|n| n * n).sum::<f64>() - 1.).abs() <= 1e-8
}
fn positive(v: f64) -> bool {
    v.is_finite() && v > 0.
}
fn point_ok(p: Point) -> bool {
    p.into_iter().all(f64::is_finite)
}

impl CollisionShape {
    pub fn valid(&self) -> bool {
        if !point_ok(self.pos) || !unit(&self.quat) {
            return false;
        }
        match self.primitive {
            Primitive::Cuboid { half_extents } => half_extents.into_iter().all(positive),
            Primitive::RoundCuboid {
                half_extents,
                radius,
            } => half_extents.into_iter().all(positive) && positive(radius),
            Primitive::Sphere { radius } => positive(radius),
            Primitive::Cylinder {
                half_length,
                radius,
            } => positive(half_length) && positive(radius),
            Primitive::Capsule {
                half_length,
                radius,
                from,
                to,
            } => {
                positive(radius)
                    && match (half_length, from, to) {
                        (Some(h), None, None) => positive(h),
                        (None, Some(a), Some(b)) => point_ok(a) && point_ok(b) && a != b,
                        _ => false,
                    }
            }
        }
    }
}
impl ArmorPlateSpec {
    pub fn valid(&self) -> bool {
        let dot = |a: Point, b: Point| a.into_iter().zip(b).map(|(u, v)| u * v).sum::<f64>();
        let [x, y, z] = self.right;
        let [u, v, w] = self.up;
        let cross = [y * w - z * v, z * u - x * w, x * v - y * u];
        point_ok(self.center)
            && positive(self.half_w)
            && positive(self.half_h)
            && unit(&self.normal)
            && unit(&self.right)
            && unit(&self.up)
            && dot(self.right, self.up).abs() < 1e-8
            && (dot(cross, self.normal) - 1.).abs() < 1e-8
    }
}
impl ArmLink {
    pub fn valid(&self) -> bool {
        positive(self.mass_kg)
            && point_ok(self.com_m)
            && self.inertia_kgm2.into_iter().all(positive)
            && self.collider.valid()
            && !self.collider.follow_muzzle
    }
}
impl ArmMotor {
    pub fn valid(&self) -> bool {
        [self.ratio, self.rotor, self.amps, self.gain]
            .into_iter()
            .all(positive)
            && self.drag.is_finite()
            && self.drag >= 0.
    }
}
impl SerialMotor {
    pub fn valid(&self) -> bool {
        [
            self.inertia,
            self.stall,
            self.no_load,
            self.watts,
            self.efficiency,
        ]
        .into_iter()
        .all(positive)
            && self.efficiency <= 1.
    }
}
