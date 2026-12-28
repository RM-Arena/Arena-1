//! Compile the existing, flat robot catalogue at the configuration boundary.
//! The raw entries are retained for the public SDK, including descriptive
//! fields that have no bearing on the solver. No physics step parses JSON.
use crate::robot_geometry::{
    ArmLink, ArmMotor, ArmorPlateSpec, CollisionShape, SerialMotor, ARM_MOTORS, SERIAL_MOTORS,
};
use serde::Deserialize;
use serde_json::Value;
use std::{collections::BTreeMap, sync::Arc};

pub(crate) type Catalog = BTreeMap<u32, Arc<Hardware>>;

#[derive(Debug, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Chassis {
    Mecanum,
    Omni,
    Swerve,
    WheelLegged,
    Quadrotor,
    Hangar,
}

#[derive(Debug, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Linkage {
    FiveBar,
    Serial,
}

#[derive(Debug, Deserialize)]
pub(crate) struct Body {
    /// Position of the reader in chassis coordinates.
    pub rfid_site_m: Option<[f64; 3]>,
    pub hull_shapes: Option<Vec<CollisionShape>>,
    pub armor_plates: Option<[ArmorPlateSpec; 4]>,
    pub mass_kg: f64,
    pub bare_mass_kg: f64,
    pub chassis_size_m: [f64; 3],
    pub ground_clearance_m: f64,
    pub com_m: [f64; 3],
    pub inertia_kgm2: [f64; 3],
    pub contact_restitution: f64,
    pub drag_area_m2: f64,
    pub armor_center_z_m: f64,
    pub armor_side_center_z_m: Option<f64>,
    pub armor_inset_m: f64,
    pub armor_mount_offset_m: f64,
    pub armor_side_mount_offset_m: Option<f64>,
    pub armor_hit_face_offset_m: f64,
}

#[derive(Debug, Deserialize)]
pub(crate) struct Drive {
    /// Suspension ray origins, in rear-right, rear-left, front-right, front-left order.
    pub wheel_mounts: Option<[[f64; 3]; 4]>,
    pub chassis_type: Chassis,
    pub wheelbase_m: f64,
    pub track_m: f64,
    pub wheel_radius_m: f64,
    pub speed_reference_mps: f64,
    pub tire_friction: f64,
    pub lateral_friction_ratio: f64,
    pub drive_efficiency: f64,
    pub rolling_resistance: f64,
    pub motor_force_max_n: f64,
    pub brake_force_max_n: f64,
    pub yaw_torque_max_nm: f64,
    pub velocity_gain_per_s: f64,
    #[serde(default)]
    pub coast_friction: f64,
    #[serde(default)]
    pub turn_speed_loss_per_rad_s: f64,
    pub steer_rate_rad_s: Option<f64>,
    pub deploy_allowed: bool,
}

#[derive(Debug, Deserialize)]
pub(crate) struct Suspension {
    pub suspension_rest_m: f64,
    pub suspension_travel_m: f64,
    pub suspension_static_compression_m: f64,
    pub suspension_stiffness_npm: f64,
    pub suspension_damping_nspm: f64,
    pub suspension_free_length_m: Option<f64>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct Power {
    pub voltage_v: f64,
    pub battery_wh: f64,
    pub supercap_nominal_j: f64,
    pub supercap_max_current_a: f64,
    pub charge_receiver: bool,
}

#[derive(Debug, Deserialize, Clone, Copy)]
pub(crate) struct Turret {
    /// Offset from the yaw pivot at muzzle height, or from the chassis for engineers.
    pub camera_site_m: Option<[f64; 3]>,
    pub turret_yaw_rate_rad_s: f64,
    pub turret_pitch_rate_rad_s: f64,
    pub pitch_limits_rad: [f64; 2],
    pub muzzle_z_m: f64,
    pub muzzle_reach_m: f64,
    pub muzzle_speed_mps: Option<f64>,
    pub trigger_interval_s: f64,
    pub crouched_muzzle_z_m: Option<f64>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct Telescope {
    pub transform_time_s: f64,
    pub folded_muzzle_z_m: f64,
}

#[derive(Debug, Deserialize)]
pub(crate) struct Launcher {
    pub launcher_module_kg: f64,
    pub launcher_module_stowed_m: [f64; 3],
    pub launcher_install_s: f64,
}

#[derive(Debug, Deserialize)]
pub(crate) struct Legs {
    pub leg_min_m: f64,
    pub leg_max_m: f64,
    pub leg_nominal_m: f64,
    pub leg_speed_mps: f64,
    pub leg_stiffness_npm: f64,
    pub leg_damping_nspm: f64,
    pub leg_passive_ratio: f64,
    pub leg_holding_power_w: f64,
    pub hip_height_m: f64,
    pub jump_duration_s: f64,
    pub jump_thrust_gain: f64,
    pub jump_cooldown_s: f64,
    pub jump_tuck_s: f64,
    pub balance_kp_nm_per_rad: f64,
    pub balance_kd_nms_per_rad: f64,
    pub balance_torque_max_nm: f64,
    pub air_torque_max_nm: f64,
    pub stand_torque_max_nm: f64,
    #[serde(default)]
    pub step_climb_m: f64,
    #[serde(skip)]
    pub serial: Option<Serial>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct Serial {
    pub serial_motors: Option<[SerialMotor; 3]>,
    pub leg_upper_m: f64,
    pub leg_lower_m: f64,
    pub hip_speed_rad_s: f64,
    pub self_right_delay_s: f64,
    pub self_right_torque_max_nm: f64,
    pub self_right_roll_torque_max_nm: f64,
}

#[derive(Debug, Deserialize)]
pub(crate) struct Flight {
    pub rotor_count: u32,
    pub rotor_radius_m: f64,
    pub guard_radius_m: f64,
    pub guard_center_z_m: f64,
    pub landing_skid_half_track_m: f64,
    pub mast_top_z_m: f64,
    pub thrust_max_n: f64,
    pub flight_tilt_limit_rad: f64,
    pub flight_power_max_w: f64,
}

#[derive(Debug, Deserialize)]
pub(crate) struct DroneSpec {
    pub mass_kg: f64,
    pub radius_m: f64,
    pub height_m: f64,
    pub speed_reference_mps: f64,
    pub climb_mps: f64,
    pub thrust_max_n: f64,
    pub tilt_limit_rad: f64,
    pub rotor_count: f64,
    pub rotor_radius_m: f64,
    pub hover_efficiency: f64,
    pub avionics_w: f64,
    pub battery_wh: f64,
    pub impact_integrity: f64,
}

#[derive(Debug, Deserialize)]
pub(crate) struct Hangar {
    pub dock_pad_m: f64,
    pub drone_count: usize,
    pub drone: DroneSpec,
}

#[derive(Debug, Deserialize, Clone)]
pub(crate) struct ArmSpec {
    pub links: Option<Box<[ArmLink; 8]>>,
    pub motors: Option<[ArmMotor; 7]>,
    joints: [String; 7],
    pub base_m: [f64; 3],
    pub shoulder_rest_z_m: f64,
    pub tool_length_m: f64,
    pub boom_tail_m: f64,
    pub jaw_travel_m: f64,
    pub mast_half_size_m: [f64; 3],
    pub stowed: [f64; 7],
    pub rates: [f64; 7],
    pub limits: [[f64; 2]; 7],
    pub grip_force_max_n: f64,
    pub grasp_tolerance_m: f64,
    pub rescue_upright_cos: f64,
    pub workspace_half_m: Option<f64>,
    pub moving_mass_kg: f64,
}

#[derive(Debug)]
pub(crate) struct Hardware {
    pub body: Body,
    pub drive: Drive,
    pub suspension: Suspension,
    pub power: Power,
    pub turret: Turret,
    pub telescope: Option<Telescope>,
    pub launcher: Option<Launcher>,
    pub legs: Option<Legs>,
    pub flight: Option<Flight>,
    pub hangar: Option<Hangar>,
    pub arms: Vec<ArmSpec>,
    pub role: String,
    pub name: String,
    pub asset: String,
    pub focus: String,
    pub hero_profile: String,
    pub weapon_profile: String,
    pub chassis_profile: String,
}

#[derive(Deserialize)]
struct Equipment {
    slot: u32,
    role: String,
    name: String,
    asset: String,
    focus: String,
    hero_profile: String,
    weapon_profile: String,
    chassis_profile: String,
    transform_allowed: bool,
    leg_type: Option<Linkage>,
    arm_count: usize,
    arm: Option<ArmSpec>,
    arm2: Option<ArmSpec>,
    launcher_module_kg: Option<f64>,
}

impl ArmSpec {
    pub fn drives(&self) -> &[ArmMotor; 7] {
        self.motors.as_ref().unwrap_or(&ARM_MOTORS)
    }
}
impl Serial {
    pub fn motors(&self) -> &[SerialMotor; 3] {
        self.serial_motors.as_ref().unwrap_or(&SERIAL_MOTORS)
    }
}

impl Hardware {
    pub fn serial(&self) -> Option<&Serial> {
        self.legs.as_ref()?.serial.as_ref()
    }

    pub(crate) fn read(key: &str, raw: &Value) -> Result<Self, String> {
        // Read each component from the same source entry. In particular, a
        // partially specified serial leg or wrist is an error, not zero torque.
        fn read<'a, T: Deserialize<'a>>(raw: &'a Value) -> Result<T, String> {
            T::deserialize(raw).map_err(|err| err.to_string())
        }
        let eq: Equipment = read(raw)?;
        let drive: Drive = read(raw)?;
        let body: Body = read(raw)?;
        let turret: Turret = read(raw)?;
        if [body.rfid_site_m, turret.camera_site_m]
            .iter()
            .flatten()
            .flatten()
            .any(|v| !v.is_finite())
        {
            return Err("invalid camera or RFID site".into());
        }
        if eq.slot.to_string() != key {
            return Err("slot differs from catalogue key".into());
        }
        if body.mass_kg <= 0. || body.inertia_kgm2.iter().any(|v| *v <= 0.) {
            return Err("invalid mass or inertia".into());
        }
        if let Some(shapes) = &body.hull_shapes {
            if !(1..=32).contains(&shapes.len()) || shapes.iter().any(|s| !s.valid()) {
                return Err("invalid hull_shapes: expected 1..32 collision primitives".into());
            }
        }
        if let Some(plates) = &body.armor_plates {
            if plates.iter().any(|p| !p.valid()) {
                return Err("invalid armor_plates: require right-handed orthonormal frames".into());
            }
        }
        if let Some(mounts) = &drive.wheel_mounts {
            if !matches!(
                drive.chassis_type,
                Chassis::Mecanum | Chassis::Omni | Chassis::Swerve
            ) || mounts.iter().flatten().any(|n| !n.is_finite())
                || (0..4).any(|i| mounts[..i].contains(&mounts[i]))
            {
                return Err("wheel_mounts require four distinct suspension anchors".into());
            }
        }
        if raw.get("serial_motors").is_some_and(|m| !m.is_null())
            && eq.leg_type != Some(Linkage::Serial)
        {
            return Err("serial_motors require serial legs".into());
        }
        if (drive.chassis_type == Chassis::WheelLegged) != eq.leg_type.is_some() {
            return Err("wheel_legged chassis and leg_type must be configured together".into());
        }
        if drive.chassis_type == Chassis::Swerve && !drive.steer_rate_rad_s.is_some_and(|v| v > 0.)
        {
            return Err("swerve chassis requires steer_rate_rad_s".into());
        }
        let legs = if let Some(kind) = eq.leg_type {
            let mut legs: Legs = read(raw)?;
            if !(drive.track_m > 0.
                && drive.wheel_radius_m > 0.
                && legs.leg_min_m > 0.
                && legs.leg_min_m < legs.leg_nominal_m
                && legs.leg_nominal_m <= legs.leg_max_m)
            {
                return Err("invalid wheel or leg dimensions".into());
            }
            if kind == Linkage::Serial {
                let s: Serial = read(raw)?;
                if s.motors().iter().any(|m| !m.valid()) {
                    return Err("invalid serial motor".into());
                }
                let rest = legs.hip_height_m - drive.wheel_radius_m;
                if !(s.leg_upper_m > 0.
                    && s.leg_lower_m > 0.
                    && (s.leg_upper_m - s.leg_lower_m).abs() < legs.leg_min_m - 0.01
                    && legs.leg_max_m < s.leg_upper_m + s.leg_lower_m
                    && (legs.leg_min_m..=legs.leg_max_m).contains(&rest))
                {
                    return Err("serial leg stroke outside two-link workspace".into());
                }
                legs.serial = Some(s);
            }
            Some(legs)
        } else {
            None
        };
        if eq.arm2.is_some() && eq.arm.is_none() {
            return Err("arm2 requires arm".into());
        }
        let arms: Vec<_> = eq.arm.into_iter().chain(eq.arm2).collect();
        if eq.arm_count != arms.len() {
            return Err("arm_count disagrees with arm and arm2".into());
        }
        if arms.iter().map(|a| a.moving_mass_kg).sum::<f64>() >= body.mass_kg {
            return Err("arm mass exceeds body mass".into());
        }
        for arm in &arms {
            if arm.drives().iter().any(|m| !m.valid()) {
                return Err("invalid arm motor".into());
            }
            if let Some(links) = &arm.links {
                let mass: f64 = links.iter().map(|l| l.mass_kg).sum();
                if links.iter().any(|l| !l.valid()) || (mass - arm.moving_mass_kg).abs() > 1e-8 {
                    return Err("invalid arm link inertial, collider or total moving mass".into());
                }
            }
            if arm.joints
                != [
                    "slew",
                    "lift",
                    "reach",
                    "wrist_yaw",
                    "wrist_pitch",
                    "wrist_roll",
                    "grip",
                ]
                || arm.jaw_travel_m <= 0.
                || arm.moving_mass_kg <= 0.
                || arm.tool_length_m <= 0.
                || (0..7).any(|i| {
                    arm.rates[i] <= 0.
                        || !(arm.limits[i][0]..=arm.limits[i][1]).contains(&arm.stowed[i])
                })
            {
                return Err("invalid arm axes, travel, mass or stowed pose".into());
            }
        }
        let flight = (drive.chassis_type == Chassis::Quadrotor)
            .then(|| read(raw))
            .transpose()?;
        let hangar: Option<Hangar> = (drive.chassis_type == Chassis::Hangar)
            .then(|| read(raw))
            .transpose()?;
        if hangar
            .as_ref()
            .is_some_and(|h| !(1..=4).contains(&h.drone_count))
        {
            return Err("hangar capacity must be 1..=4".into());
        }
        Ok(Self {
            body,
            drive,
            arms,
            legs,
            flight,
            hangar,
            suspension: read(raw)?,
            power: read(raw)?,
            turret,
            telescope: eq.transform_allowed.then(|| read(raw)).transpose()?,
            launcher: eq.launcher_module_kg.map(|_| read(raw)).transpose()?,
            role: eq.role,
            name: eq.name,
            asset: eq.asset,
            focus: eq.focus,
            hero_profile: eq.hero_profile,
            weapon_profile: eq.weapon_profile,
            chassis_profile: eq.chassis_profile,
        })
    }
}

pub(crate) fn catalog(designs: &BTreeMap<String, Value>) -> Result<Catalog, String> {
    designs
        .iter()
        .map(|(id, raw)| {
            let hw =
                Hardware::read(id, raw).map_err(|e| format!("Invalid robot design {id}: {e}"))?;
            Ok((
                id.parse().map_err(|_| format!("Invalid model ID {id}"))?,
                Arc::new(hw),
            ))
        })
        .collect()
}

impl Hardware {
    pub fn legs(&self) -> &Legs {
        self.legs.as_ref().expect("wheel-legged chassis")
    }
    pub fn serial_spec(&self) -> &Serial {
        self.serial().expect("serial linkage")
    }
    pub fn hangar(&self) -> &Hangar {
        self.hangar.as_ref().expect("aerial system")
    }
}

impl Chassis {
    pub fn name(self) -> &'static str {
        match self {
            Self::Mecanum => "mecanum",
            Self::Omni => "omni",
            Self::Swerve => "swerve",
            Self::WheelLegged => "wheel_legged",
            Self::Quadrotor => "quadrotor",
            Self::Hangar => "hangar",
        }
    }
}
