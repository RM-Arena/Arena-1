use crate::hardware::{catalog, Chassis, Hardware};
use serde_json::json;
use serde_json::Value;
use std::collections::BTreeMap;
use std::sync::Arc;

#[test]
fn rejects_incomplete_or_inconsistent_mechanisms_before_world_creation() {
    let config = crate::config();
    for (source, key, value) in [
        ("305", "leg_type", json!("unknown")),
        ("305", "leg_lower_m", json!(0.001)),
        ("305", "hip_speed_rad_s", Value::Null),
        ("2772", "chassis_type", json!("omni")),
        ("2712", "arm_count", json!(1)),
        ("201", "arm2", Value::Null),
        ("202", "arm", Value::Null),
        ("2761", "drone_count", json!(5)),
        ("2711", "mass_kg", json!(1.0)),
    ] {
        let mut entry = config.robot_designs[source].clone();
        entry[key] = value;
        let design = BTreeMap::from([(source.into(), entry)]);
        let err = catalog(&design).unwrap_err();
        assert!(err.contains(source), "{source} {key}: {err}");
    }
}

#[test]
fn hardware_alone_controls_both_joint_groups() {
    let cfg = crate::config();
    let mut d = cfg.robot_designs["305"].clone();
    d["slot"] = json!(999);
    let builtin = Hardware::read("999", &d).unwrap();
    assert!(builtin.serial().is_some());
    assert!(builtin.arms.is_empty());
    d["leg_type"] = json!("five_bar");
    d["arm"] = cfg.robot_designs["2"]["arm"].clone();
    d["arm_count"] = json!(1);
    let swapped = Hardware::read("999", &d).unwrap();
    assert!(swapped.serial().is_none());
    assert!(swapped.legs.is_some());
    assert_eq!(swapped.arms.len(), 1);
}

fn expanded(entry: &Value) -> Value {
    let mut design = entry.clone();
    let explicit = crate::robot_geometry::defaults(entry).unwrap();
    for (key, value) in explicit.as_object().unwrap() {
        if matches!(key.as_str(), "arm" | "arm2") {
            for (k, v) in value.as_object().unwrap() {
                design[key][k] = v.clone();
            }
        } else {
            design[key] = value.clone();
        }
    }
    // Exercise serde_json's native arbitrary-precision number path.
    serde_json::from_slice(&serde_json::to_vec(&design).unwrap()).unwrap()
}

#[test]
fn explicit_geometry_round_trips_every_catalogue_entry() {
    for (id, entry) in crate::config().robot_designs {
        let mut explicit = expanded(&entry);
        let d = Hardware::read(&id, &explicit).unwrap_or_else(|e| panic!("{id}: {e}"));
        assert!(d.body.hull_shapes.is_some());
        if !matches!(d.drive.chassis_type, Chassis::Hangar | Chassis::Quadrotor) {
            assert!(d.body.armor_plates.is_some());
        }
        for arm in &d.arms {
            assert!(arm.links.is_some() && arm.motors.is_some());
        }
        crate::robot_geometry::omit_defaults(&mut explicit).unwrap();
        assert_eq!(explicit, entry, "{id}: compact legacy design changed");
    }
}

#[test]
fn malformed_explicit_components_fail_before_allocation_of_a_physics_world() {
    let designs = crate::config().robot_designs;
    for (slot, path, invalid) in [
        ("4", "/hull_shapes/0/kind", json!("mesh")),
        ("4", "/hull_shapes/0/half_extents/1", json!(0)),
        ("4", "/hull_shapes/0/quat", json!([0, 0, 0, 0])),
        ("4", "/armor_plates/0/up", json!([0, 1, 0])),
        (
            "4",
            "/wheel_mounts",
            json!([[1, 0, 0], [1, 0, 0], [1, 0, 0], [1, 0, 0]]),
        ),
        ("305", "/serial_motors/2/efficiency", json!(1.1)),
        ("2712", "/arm/links/0/mass_kg", json!(2.)),
        ("2712", "/arm2/links/3/inertia_kgm2/2", json!(-1.)),
        ("2712", "/arm/motors/6/ratio", json!(0.)),
    ] {
        let mut d = expanded(&designs[slot]);
        *d.pointer_mut(path).unwrap() = invalid;
        assert!(Hardware::read(slot, &d).is_err(), "{path}");
    }
}

fn fixture() -> crate::Engine {
    use crate::{Deployment, Engine};
    let teams = ["red", "blue"]
        .map(|team| {
            (
                team.into(),
                vec![
                    Deployment {
                        slot: 1,
                        model: 2712,
                    },
                    Deployment {
                        slot: 3,
                        model: 305,
                    },
                    Deployment { slot: 4, model: 4 },
                ],
            )
        })
        .into();
    Engine::new_with_lineups(42, 10., "rmuc2027", Some(teams)).unwrap()
}

#[test]
fn lowered_four_wheels_serial_legs_and_dual_arms_preserve_every_tick() {
    let (mut legacy, mut explicit) = (fixture(), fixture());
    let designs = crate::config().robot_designs;
    for id in ["4", "305", "2712"] {
        let hardware = Hardware::read(id, &expanded(&designs[id])).unwrap();
        explicit
            .hardware
            .insert(id.parse().unwrap(), Arc::new(hardware));
    }
    explicit.rebuild_physics();
    let commands = json!({"red":{
        "1":{"arm":{"joints":[0.,0.47,0.27,0.,0.,0.6,1.]},"arm2":{"joints":[-0.35,0.47,0.24,0.1,-0.2,-0.6,1.]},"brake":true},
        "3":{"move":[0.75,0.],"leg_height":0.14,"brake":true},
        "4":{"move":[0.3,0.6],"yaw_rate":0.75}
    }});
    for tick in 0..20 {
        legacy.advance(&commands);
        explicit.advance(&commands);
        assert_eq!(
            legacy.dynamic_snapshot(),
            explicit.dynamic_snapshot(),
            "tick {tick}"
        );
    }
}

#[test]
fn arm_current_hub_torque_and_wheel_origin_are_independent_inputs() {
    let mut m = fixture();
    let designs = crate::config().robot_designs;
    for id in ["4", "305", "2712"] {
        let mut d = expanded(&designs[id]);
        match id {
            "4" => d["wheel_mounts"][1][2] = json!(2.),
            "305" => d["serial_motors"][2]["stall"] = json!(0.1),
            _ => d["arm"]["motors"][0]["amps"] = json!(0.1),
        }
        crate::robot_geometry::omit_defaults(&mut d).unwrap();
        m.hardware.insert(
            id.parse().unwrap(),
            Arc::new(Hardware::read(id, &d).unwrap()),
        );
    }
    m.rebuild_physics();
    m.advance(&json!({"red":{
        "3":{"move":[1.,0.]},
        "1":{"arm":{"joints":[0.,0.47,0.27,0.,0.,0.6,1.]}}
    }}));
    let r = |slot| {
        m.robots
            .iter()
            .find(|r| r.team == "red" && r.slot == slot)
            .unwrap()
    };
    let loads = r(4).chassis.wheel_loads_n;
    assert_eq!(loads[1], 0.);
    assert!(loads[0] + loads[2] + loads[3] > 0.);
    let slew = r(1).arms.arm_joint_efforts.unwrap()[0].abs();
    assert!(
        slew > 0. && slew <= 0.1 * 140. * 0.025 * 0.8 + 1e-8,
        "{slew}"
    );
    for leg in r(3).wheel_legs.serial_motor_torques.unwrap() {
        assert!(leg[2].abs() > 0. && leg[2].abs() <= 0.1, "{leg:?}");
    }
}

#[test]
fn asymmetric_armor_planes_preserve_face_identity_on_hit() {
    use crate::physics::{armor_hit, armor_normal, face_at_point};
    let mut m = fixture();
    let mut d = expanded(&crate::config().robot_designs["4"]);
    d["armor_plates"].as_array_mut().unwrap().swap(0, 2);
    d["armor_plates"][2]["center"] = json!([0.5, 0.11, 0.28]);
    crate::robot_geometry::omit_defaults(&mut d).unwrap();
    let hw = Hardware::read("4", &d).unwrap();
    let r = &mut m.robots[2];
    r.armor_plates.armor_planes = hw.body.armor_plates.map(Box::new);
    r.quaternion = [0., 0., 0., 1.];
    let point = [r.x + 0.5, r.y + 0.11, r.z + 0.28];
    let (time, side) = armor_hit(r, [point[0] + 0.1, point[1], point[2]], [-0.2, 0., 0.]).unwrap();
    assert!((time - 0.5).abs() < 1e-9);
    assert_eq!(side, 2);
    assert_eq!(face_at_point(r, point), side);
    assert!(armor_normal(r, side).x > 0.96);
}
#[test]
fn camera_and_rfid_sites_use_their_own_coordinate_frames() {
    use crate::Engine;
    let mut m = fixture();
    let mut d = crate::config().robot_designs["4"].clone();
    d["camera_site_m"] = json!([0.08, -0.02, 0.05]);
    d["rfid_site_m"] = json!([0.13, -0.04, 0.07]);
    let hw = Hardware::read("4", &d).unwrap();
    let i = m.robots.iter().position(|r| r.id == "red-4").unwrap();
    let r = &mut m.robots[i];
    r.weapon.camera_site_m = hw.turret.camera_site_m;
    r.x = 4.;
    r.y = 5.;
    r.z = 0.4;
    r.heading = std::f64::consts::FRAC_PI_2;
    r.aim = std::f64::consts::PI;
    r.quaternion = [
        0.,
        0.,
        std::f64::consts::FRAC_1_SQRT_2,
        std::f64::consts::FRAC_1_SQRT_2,
    ];
    let close = |actual: [f64; 3], expected: [f64; 3]| {
        assert!(
            actual
                .into_iter()
                .zip(expected)
                .all(|(a, b)| (a - b).abs() < 1e-10),
            "{actual:?}"
        );
    };
    close(
        Engine::eye(r),
        [3.92, 5.02, r.z + r.weapon.muzzle_height_m + 0.05],
    );
    r.role = "engineer".into();
    close(Engine::eye(r), [4.02, 5.08, 0.45]);

    let mut zone = m.arena.zones[0].clone();
    zone.kind = "test_reader".into();
    zone.polygon.clear();
    zone.radius = 0.005;
    zone.x = 4.04;
    zone.y = 5.13;
    zone.card_z_m = Some(0.47);
    m.arena.zones.push(zone);
    assert!(!m.raw_zone_2027(i, "test_reader", None));
    m.hardware.insert(4, Arc::new(hw));
    assert!(m.raw_zone_2027(i, "test_reader", None));
    m.robots[i].z += 0.106;
    assert!(!m.raw_zone_2027(i, "test_reader", None));
}
