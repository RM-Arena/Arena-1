use super::*;
use crate::{config, Deployment, Engine};
use serde_json::json;

fn robot(model: u32) -> (Engine, std::sync::Arc<Hardware>) {
    let lineup = vec![Deployment { slot: 1, model }];
    let sides = Some([("red".into(), lineup.clone()), ("blue".into(), lineup)].into());
    let mut m = Engine::new_with_lineups(42, 420., "rmuc2027", sides).unwrap();
    let d = crate::hardware::catalog(&config().robot_designs).unwrap()[&model].clone();
    m.robots[0].weapon.launcher = "installed".into();
    (m, d)
}

fn assert_pose(d: &Hardware, r: &Robot) {
    assert!(
        gun_clear(d, r, r.aim - r.heading, r.pitch),
        "barrel at {:.3} {:.3}, arm: {:?}",
        r.aim - r.heading,
        r.pitch,
        r.arms.arm_joints
    );
    let first = links(&d.arms[0], &r.arms.arm_joints, carrying(r, false));
    assert!(
        clear_body(&first, true, r.arms.carried_units as usize),
        "body: {:?}",
        r.arms.arm_joints
    );
    if r.arms.arm_count == 2 {
        let other = links(&d.arms[1], &r.arms.arm2_joints, carrying(r, true));
        assert!(clear_body(&other, true, r.arms.carried_units as usize));
        assert!(
            !first
                .iter()
                .any(|&a| a.2 > 0. && other.iter().any(|&b| b.2 > 0. && a.touches(b))),
            "collision {:?} vs {:?}",
            r.arms.arm_joints,
            r.arms.arm2_joints
        );
    }
}

#[test]
fn stowed_arms_leave_a_full_firing_circle() {
    for model in [2711, 2712, 2713] {
        let (m, d) = robot(model);
        let r = &m.robots[0];
        assert_pose(&d, r);
        for yaw in (0..360).step_by(2) {
            for pitch in (-15..=45).step_by(5) {
                assert!(
                    gun_clear(
                        &d,
                        r,
                        (yaw as f64).to_radians(),
                        (pitch as f64).to_radians()
                    ),
                    "stowed {model} blocks yaw {yaw} pitch {pitch}"
                );
            }
        }
    }
}

#[test]
fn lift_and_disputed_aim_do_not_drive_through_each_other() {
    for model in [2711, 2712, 2713] {
        let (mut m, d) = robot(model);
        let yaw = (-0.21_f64).atan2(0.18);
        let raised = json!({"red":{"1":{"aim":yaw,"pitch":0.0,
            "arm":{"joints":[0.0,0.47,0.29,0.0,0.0,0.0,0.0]}}}});
        let mut warned = false;
        for _ in 0..100 {
            m.step(&raised);
            let r = &m.robots[0];
            assert_pose(&d, r);
            warned |= r.weapon.launcher_interlock;
        }
        let r = &m.robots[0];
        assert!(warned, "a raised mast should obstruct the bore on {model}");
        assert!(
            r.arms.arm_joints[1] > 0.45,
            "{model} failed to reach the raised pose {:?}",
            r.arms.arm_joints
        );
        assert!(!gun_clear(&d, r, yaw, 0.));
        // Range is clear and the launcher has ammunition. It must still
        // hold fire while yielding, without debiting ammo or barrel heat.
        m.teams
            .get_mut("red")
            .unwrap()
            .completed_difficulties
            .push(3);
        m.robots[0].weapon.ammo = 4;
        let mut fire = raised.clone();
        fire["red"]["1"]["fire"] = json!(true);
        for _ in 0..10 {
            m.step(&fire);
            assert_eq!(m.robots[0].weapon.ammo, 4);
            assert_pose(&d, &m.robots[0]);
        }
        for _ in 0..90 {
            m.step(&json!({"red":{"1":{"aim":yaw,"pitch":0.0}}}));
            assert_pose(&d, &m.robots[0]);
        }
        let r = &m.robots[0];
        assert!(!r.weapon.launcher_interlock);
        assert_eq!(r.arms.arm_joints, d.arms[0].stowed);
        m.step(&json!({"red":{"1":{"aim":yaw,"pitch":0.0,"fire":true}}}));
        assert_eq!(m.robots[0].weapon.ammo, 3);
    }
}

#[test]
fn blocked_low_sweep_stops_above_the_front_plate_and_can_retract() {
    let (mut m, d) = robot(2711);
    let stow = d.arms[0].stowed;
    for _ in 0..40 {
        m.step(&json!({"red":{"1":{"arm":{"joints":[1.50,0.0,0.28,0.,0.,0.,0.]}}}}));
        assert_pose(&d, &m.robots[0]);
    }
    assert!(m.robots[0].arms.arm_joints[1] > 0.08);
    for _ in 0..28 {
        m.step(&json!({}));
    }
    assert_eq!(m.robots[0].arms.arm_joints, stow);
}

#[test]
fn opposing_fingers_cannot_share_the_same_space() {
    let (mut m, d) = robot(2712);
    let clash = json!({"red":{"1":{"arm":{"joints":[0.784,0.32,0.296,0.,0.,0.,1.]},
        "arm2":{"joints":[-0.784,0.32,0.296,0.,0.,0.,1.]}}}});
    for _ in 0..100 {
        m.step(&clash);
        assert_pose(&d, &m.robots[0]);
    }
    for _ in 0..120 {
        m.step(&json!({}));
        assert_pose(&d, &m.robots[0]);
    }
    assert_eq!(m.robots[0].arms.arm_joints, d.arms[0].stowed);
    assert_eq!(m.robots[0].arms.arm2_joints, d.arms[1].stowed);
}

#[test]
fn folded_receiver_does_not_fire_through_its_own_panels() {
    let sides = Some(
        ["red", "blue"]
            .map(|t| {
                (
                    t.into(),
                    vec![Deployment {
                        slot: 3,
                        model: 2732,
                    }],
                )
            })
            .into(),
    );
    let mut m = Engine::new_with_lineups(42, 420., "rmuc2027", sides).unwrap();
    let r = &mut m.robots[0];
    r.chassis.crouched = true;
    r.chassis.transform_progress = 1.0;
    r.weapon.muzzle_height_m = 0.184;
    for angle in [
        0.,
        std::f64::consts::FRAC_PI_2,
        std::f64::consts::PI,
        -std::f64::consts::FRAC_PI_2,
    ] {
        r.aim = r.heading + angle;
        r.pitch = 0.;
        assert!(obstructed_exit(r));
    }
    r.aim = r.heading;
    r.pitch = 0.139626;
    assert!(!obstructed_exit(r));
    r.chassis.crouched = false;
    r.chassis.transform_progress = 0.;
    r.weapon.muzzle_height_m = 0.4;
    r.pitch = 0.;
    assert!(!obstructed_exit(r));
}
