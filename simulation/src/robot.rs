//! Live state is grouped by mechanism. Serde flattens each component at
//! the boundary so strategies, telemetry and saved frames retain API v3.
use super::*;

#[derive(Clone, Serialize, Deserialize)]
pub struct ChassisState {
    pub radius: f64,
    pub mass_kg: f64,
    pub bare_mass_kg: f64,
    pub chassis_size_m: [f64; 3],
    pub speed_reference_mps: f64,
    #[serde(default)]
    pub chassis_type: String,
    pub grounded: bool,
    /// Body z axis against world up; a ground robot below 0.5 has tipped over.
    #[serde(default)]
    pub upright: f64,
    #[serde(default)]
    pub tipped: bool,
    pub crouched: bool,
    #[serde(default)]
    pub transform_allowed: bool,
    #[serde(default)]
    pub transform_progress: f64,
    pub suspension: [f64; 4],
    #[serde(default)]
    pub steering_angles: [f64; 4],
    pub wheel_loads_n: [f64; 4],
    pub wheel_angular_velocity: [f64; 4],
}

#[derive(Clone, Serialize, Deserialize)]
pub struct PowerState {
    pub energy: f64,
    pub power_limit: f64,
    pub power_w: f64,
    pub buffer_energy_j: f64,
    pub power_cutoff_until: f64,
    pub power_boost_until: f64,
    pub motor_power_w: f64,
    pub battery_remaining_wh: f64,
    pub supercap_energy_j: f64,
    pub charging_power_w: f64,
    /// False while the referee has cut chassis power (destroyed, over-power, flat battery).
    #[serde(default = "powered_default")]
    pub powered: bool,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct ArmState {
    #[serde(default)]
    pub arm_count: u32,
    pub arm_extension: f64,
    /// Engineer arm joints: slew, lift, reach, wrist yaw/pitch/roll, grip.
    #[serde(default, skip_serializing_if = "zeros")]
    pub arm_joints: [f64; 7],
    #[serde(default, skip_serializing_if = "zeros")]
    pub arm_tip: [f64; 3],
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub arm_mode: String,
    /// Measured manipulator axes in arm_joints order. Rates are rad/s, m/s, and grip fraction/s.
    /// Efforts are N·m or N. Arm electrical power is separate from drive power.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub arm_joint_velocities: Option<[f64; 7]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub arm_joint_efforts: Option<[f64; 7]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub arm_motor_power_w: Option<f64>,
    #[serde(default, skip_serializing_if = "zeros")]
    pub arm2_joints: [f64; 7],
    #[serde(default, skip_serializing_if = "zeros")]
    pub arm2_tip: [f64; 3],
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub arm2_mode: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub arm2_joint_velocities: Option<[f64; 7]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub arm2_joint_efforts: Option<[f64; 7]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub arm2_motor_power_w: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rescue_target: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub rescue_contact: bool,
    pub carried_units: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit_pickup: Option<pickup::PickupState>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct WheelLegState {
    /// Wheel-legged leg lengths (right, left), hip axle to wheel axle, metres.
    #[serde(default, skip_serializing_if = "zeros")]
    pub legs: [f64; 2],
    /// Tallest step the legs can mount, metres (0: the chassis cannot step-climb).
    #[serde(default, skip_serializing_if = "is_zero")]
    pub step_climb_m: f64,
    /// Serial-leg hip angle about the body's lateral axis (0 = legs straight down, + swings
    /// the wheels rearward), unwrapped: flipping back from the roof turns it a full revolution.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hip_angle: Option<f64>,
    /// A serial-leg robot is swinging its legs round to flip itself back upright.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub self_righting: bool,
    /// Serial-leg output angles in radians, sides -Y/+Y. Hip relative to the body,
    /// knee relative to the thigh, wheel relative to the body. Positive about +Y.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub serial_leg_joints: Option<[[f64; 2]; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wheel_angles: Option<[f64; 2]>,
    /// Hip, knee and hub motor shafts, per side (N·m, rad/s).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub serial_motor_torques: Option<[[f64; 3]; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub serial_motor_speeds: Option<[[f64; 3]; 2]>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct AerialState {
    pub support_active: bool,
    pub support_time: f64,
    pub support_paid_fraction: f64,
    /// S79 safety receiver. Autonomous flight commands never clear its stop latch.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub rotors_stopped: bool,
    /// Aerial robots carried by a 2027 aerial system's hangar.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub drones: Vec<season2027::Drone>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct SentryState {
    /// 2027 sentry posture (attack, defense, move) and its cumulative timers.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub posture: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub posture_enhanced: bool,
    #[serde(default, skip_serializing_if = "zeros")]
    pub posture_time: [f64; 3],
    #[serde(default, skip_serializing_if = "zeros")]
    pub posture_enhanced_time: [f64; 3],
    #[serde(default, skip_serializing_if = "is_zero")]
    pub posture_ready_at: f64,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct WeaponState {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub camera_site_m: Option<[f64; 3]>,
    pub ammo: u32,
    pub cooldown: f64,
    pub heat: f64,
    pub overheated: bool,
    pub max_heat: f64,
    pub cooling_rate: f64,
    pub heat_permanent_lock: bool,
    #[serde(default)]
    pub overspeed_lock_until: f64,
    #[serde(default)]
    pub overspeed_permanent_lock: bool,
    #[serde(default)]
    pub overspeed_locked: bool,
    #[serde(default)]
    pub launcher_fault: bool,
    pub last_shot_time: f64,
    pub deployed: bool,
    pub deploy_at: Option<f64>,
    #[serde(default)]
    pub deploy_allowed: bool,
    /// 2027 heavy robot's modular 42 mm launcher: locked, unlocked, installing, fitted
    /// (on the robot, waiting for its first detected shot) or installed.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub launcher: String,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub launcher_progress: f64,
    /// An arm is obstructing the requested gimbal motion. Never fire while yielding.
    #[serde(default)]
    pub launcher_interlock: bool,
    pub muzzle_height_m: f64,
    pub muzzle_reach_m: f64,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct RefereeState {
    #[serde(default)]
    pub yellow_cards: u32,
    #[serde(default)]
    pub last_yellow_time: f64,
    #[serde(default)]
    pub yellow_damage_ratio: f64,
    #[serde(default)]
    pub fpv_blocked_until: f64,
    #[serde(default)]
    pub red_card: bool,
    pub last_damage_time: f64,
    pub death_time: f64,
    pub invulnerable_until: f64,
    pub invulnerable: bool,
    pub weak: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weak_until: Option<f64>,
    pub respawn_progress: f64,
    pub respawn_required: f64,
    pub instant_revives: u32,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub respawned_at: f64,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct SupplyState {
    pub pending_ammo: Vec<(f64, u32)>,
    pub pending_heal: Option<f64>,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub supply_grants_taken: u32,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct BuffState {
    pub attack_multiplier: f64,
    pub defense_buff: f64,
    pub vulnerability: f64,
    pub cooling_multiplier: f64,
    pub cooling_bonus: f64,
    pub assembly_invulnerable_spent: f64,
    pub zone_contacts: BTreeMap<String, f64>,
    pub last_raw_zones: Vec<String>,
    pub crossings: BTreeMap<String, f64>,
    pub crossing_firsts: Vec<String>,
    pub crossing_defense: f64,
    pub crossing_defense_until: f64,
    pub crossing_cooling_until: f64,
    pub road_cooldown_until: f64,
    /// R58 fly-slope run: 1 after the low end, 2 after reaching the crest from it (may
    /// then enter the highway no-go area); cleared off the ramp and outside that area.
    #[serde(skip)]
    pub fly_pass: u8,
    pub fortress_hold: f64,
    pub fortress_last_contact: f64,
    /// 2027 terrain-crossing buffs held, by kind, until the given time.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub crossing_buffs: BTreeMap<String, f64>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct ArmorPlateState {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub armor_planes: Option<Box<[crate::robot_geometry::ArmorPlateSpec; 4]>>,
    pub armor_hit_times: Vec<f64>,
    pub armor_center_z_m: f64,
    /// Side (left/right) plate height when it differs from the front/rear plates.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub armor_side_center_z_m: Option<f64>,
    pub armor_inset_m: f64,
    pub armor_mount_offset_m: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub armor_side_mount_offset_m: Option<f64>,
    pub armor_hit_face_offset_m: f64,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct ProgressionState {
    pub experience: f64,
    pub upgrades: BTreeMap<String, u32>,
    pub level: u32,
    pub profile: String,
    pub chassis_profile: String,
    pub weapon_profile: String,
    pub profile_locked: bool,
}

// Native replay JSON keeps decimal tokens verbatim. Serde buffers flattened
// fields with deserialize_any(), so these arrive as number maps. Let serde_json
// decode those maps before the component asks for e.g. an f64 or [f64; 3].
#[cfg(not(target_arch = "wasm32"))]
fn read_robot_component<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    D: serde::Deserializer<'de>,
    T: serde::de::DeserializeOwned,
{
    let fields = Value::deserialize(deserializer)?;
    serde_json::from_value(fields).map_err(serde::de::Error::custom)
}

/// In-memory components share the flat API v3 and replay field names.
#[derive(Clone, Serialize, Deserialize)]
pub struct Robot {
    pub id: String,
    pub slot: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_slot: Option<u32>,
    pub team: String,
    pub role: String,
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub vx: f64,
    pub vy: f64,
    pub vz: f64,
    pub hp: f64,
    pub max_hp: f64,
    pub aim: f64,
    pub pitch: f64,
    pub heading: f64,
    pub skill_cooldown: f64,
    pub shield: f64,
    pub dash: f64,
    pub armor: f64,
    pub kills: u32,
    pub damage: f64,
    pub alive: bool,
    pub design_name: String,
    pub design_focus: String,
    pub model_asset: String,
    pub quaternion: [f64; 4],
    pub angular_velocity: [f64; 3],
    #[serde(flatten)]
    #[cfg_attr(
        not(target_arch = "wasm32"),
        serde(deserialize_with = "read_robot_component")
    )]
    pub chassis: ChassisState,
    #[serde(flatten)]
    #[cfg_attr(
        not(target_arch = "wasm32"),
        serde(deserialize_with = "read_robot_component")
    )]
    pub power: PowerState,
    #[serde(flatten)]
    #[cfg_attr(
        not(target_arch = "wasm32"),
        serde(deserialize_with = "read_robot_component")
    )]
    pub arms: ArmState,
    #[serde(flatten)]
    #[cfg_attr(
        not(target_arch = "wasm32"),
        serde(deserialize_with = "read_robot_component")
    )]
    pub wheel_legs: WheelLegState,
    #[serde(flatten)]
    #[cfg_attr(
        not(target_arch = "wasm32"),
        serde(deserialize_with = "read_robot_component")
    )]
    pub aerial: AerialState,
    #[serde(flatten)]
    #[cfg_attr(
        not(target_arch = "wasm32"),
        serde(deserialize_with = "read_robot_component")
    )]
    pub sentry: SentryState,
    #[serde(flatten)]
    #[cfg_attr(
        not(target_arch = "wasm32"),
        serde(deserialize_with = "read_robot_component")
    )]
    pub weapon: WeaponState,
    #[serde(flatten)]
    #[cfg_attr(
        not(target_arch = "wasm32"),
        serde(deserialize_with = "read_robot_component")
    )]
    pub referee: RefereeState,
    #[serde(flatten)]
    #[cfg_attr(
        not(target_arch = "wasm32"),
        serde(deserialize_with = "read_robot_component")
    )]
    pub supply: SupplyState,
    #[serde(flatten)]
    #[cfg_attr(
        not(target_arch = "wasm32"),
        serde(deserialize_with = "read_robot_component")
    )]
    pub buffs: BuffState,
    #[serde(flatten)]
    #[cfg_attr(
        not(target_arch = "wasm32"),
        serde(deserialize_with = "read_robot_component")
    )]
    pub armor_plates: ArmorPlateState,
    #[serde(flatten)]
    #[cfg_attr(
        not(target_arch = "wasm32"),
        serde(deserialize_with = "read_robot_component")
    )]
    pub progression: ProgressionState,
}
impl Robot {
    pub fn design_slot(&self) -> u32 {
        self.model_slot.unwrap_or(self.slot)
    }
    /// The third energy unit a heavy robot carries in its gripper once both storage bays are full.
    pub fn gripper_unit(&self) -> bool {
        self.arms
            .unit_pickup
            .as_ref()
            .is_some_and(|s| s.stage == "carrying")
    }
    /// Units on board, stowed bays plus the one clamped in the gripper.
    pub fn units_on_board(&self) -> u32 {
        self.arms.carried_units + u32::from(self.gripper_unit())
    }
    /// A heavy robot has two bays and a gripper; every other arm carrier only has the bays.
    pub fn unit_capacity(&self) -> u32 {
        if self.role == "heavy" {
            3
        } else {
            2
        }
    }
}

impl ArmState {
    pub(crate) fn new(d: &hardware::Hardware) -> Self {
        ArmState {
            arm_count: d.arms.len() as u32,
            arm_extension: 0.0,
            arm_joints: d.arms.first().map_or([0.; 7], |a| a.stowed),
            arm_tip: [0.; 3],
            arm_mode: if d.arms.is_empty() {
                String::new()
            } else {
                "stow".into()
            },
            arm_joint_velocities: d.arms.first().map(|_| [0.; 7]),
            arm_joint_efforts: d.arms.first().map(|_| [0.; 7]),
            arm_motor_power_w: d.arms.first().map(|_| 0.),
            arm2_joints: d.arms.get(1).map_or([0.; 7], |a| a.stowed),
            arm2_tip: [0.; 3],
            arm2_mode: if d.arms.len() == 2 {
                "stow".into()
            } else {
                String::new()
            },
            arm2_joint_velocities: d.arms.get(1).map(|_| [0.; 7]),
            arm2_joint_efforts: d.arms.get(1).map(|_| [0.; 7]),
            arm2_motor_power_w: d.arms.get(1).map(|_| 0.),
            rescue_target: None,
            rescue_contact: false,
            carried_units: 0,
            unit_pickup: None,
        }
    }
}

impl WheelLegState {
    pub(crate) fn new(d: &hardware::Hardware) -> Self {
        WheelLegState {
            legs: d.legs.as_ref().map_or([0.; 2], |legs| {
                [if legs.serial.is_some() {
                    physics::serial_legs::initial_length(d)
                } else {
                    legs.leg_nominal_m
                }; 2]
            }),
            step_climb_m: d.legs.as_ref().map_or(0., |legs| legs.step_climb_m),
            hip_angle: d.serial().map(|_| 0.),
            self_righting: false,
            serial_leg_joints: d.serial().map(|_| physics::serial_legs::initial_joints(d)),
            wheel_angles: d.serial().map(|_| [0.; 2]),
            serial_motor_torques: d.serial().map(|_| [[0.; 3]; 2]),
            serial_motor_speeds: d.serial().map(|_| [[0.; 3]; 2]),
        }
    }
}
