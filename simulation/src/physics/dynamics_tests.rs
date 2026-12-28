// Integrated checks at the boundary between articulated machines and the
// rest of the match. Slots are deliberately unrelated to the model numbers.
use super::*;

fn fixture() -> Engine {
    let sides = ["red", "blue"]
        .map(|team| {
            (
                team.into(),
                vec![
                    Deployment {
                        slot: 8,
                        model: 2712,
                    },
                    Deployment {
                        slot: 9,
                        model: 305,
                    },
                ],
            )
        })
        .into();
    Engine::new_with_lineups(42, 5., "rmuc2027", Some(sides)).unwrap()
}

#[test]
fn stowed_inertia_does_not_depend_on_spawn_or_heading() {
    for arena in ["rmuc2026", "rmuc2027"] {
        let game = Engine::new(42, 5., arena).unwrap();
        let world = game.physics.as_ref().unwrap();
        let mut checked = 0;
        for (i, red) in game.robots.iter().enumerate() {
            if red.team != "red" || red.arms.arm_count == 0 {
                continue;
            }
            let j = game
                .robots
                .iter()
                .position(|blue| blue.team == "blue" && blue.design_slot() == red.design_slot())
                .unwrap();
            let body = |k: usize| {
                world.bodies[world.handles[k]]
                    .mass_properties()
                    .local_mprops
            };
            assert_eq!(body(i), body(j), "model {}", red.design_slot());
            checked += 1;
        }
        assert!(checked > 0);
    }
}

#[test]
fn the_arm_blocks_other_robots_but_never_its_own_camera_or_projectiles() {
    let mut engine = fixture();
    for _ in 0..45 {
        engine.advance(&json!({"red":{"8":{"arm":{"joints":[0.,0.44,0.29,0.,0.,0.,0.]}}}}));
    }
    let i = engine.robots.iter().position(|r| r.id == "red-8").unwrap();
    let viewer = engine.robots.iter().position(|r| r.id == "blue-9").unwrap();
    let world = engine.physics.as_ref().unwrap();
    let root = world.handles[i];
    let mut links = 0;
    for handle in world.arm_body_handles(i) {
        assert_eq!(world.robot_owner(handle), Some(i));
        let body = &world.bodies[handle];
        let Some(&collider) = body.colliders().first() else {
            continue;
        };
        let center = world.colliders[collider].compute_aabb().center();
        if (center - world.bodies[root].translation()).z < 0.40 {
            continue;
        }
        // Start in a moving link far above the floor, clear of the chassis.
        let probe = Vector::Z * 0.01;
        let from = center.to_array();
        let to = (center + probe).to_array();
        assert_eq!(world.solid_hit(i, from, probe.to_array()), None);
        assert!(world.visible_point(i, from, to));
        assert!(world.solid_hit(viewer, from, probe.to_array()).is_some());
        assert!(world.visible(viewer, i, from, to));
        assert!(!world.visible_point(viewer, from, to));
        links += 1;
    }
    assert!(links > 0, "no raised arm shapes to probe");
}

#[test]
fn articulated_mass_is_counted_once_and_commands_repeat_after_rebuild() {
    let mut engine = fixture();
    let setup = json!({"robots":{"red-8":{"x":6.4,"y":1.6,"heading":0.2}}});
    let run = |engine: &mut Engine| {
        engine.apply_training_scenario(&setup).unwrap();
        let i = engine.robots.iter().position(|r| r.id == "red-8").unwrap();
        let world = engine.physics.as_ref().unwrap();
        let mass = world.bodies[world.handles[i]].mass()
            + world
                .arm_body_handles(i)
                .map(|h| world.bodies[h].mass())
                .sum::<f64>();
        assert!(
            (mass - engine.robots[i].chassis.mass_kg).abs() < 1e-6,
            "total mass: {mass}"
        );
        let mut frames = Vec::new();
        for tick in 0..60 {
            let cmd = json!({"red":{
                "8":{"arm":{"joints":[0.0,0.42,0.30,0.0,0.12,0.15,0.7]},
                     "arm2":{"joints":[0.0,0.35,0.27,0.0,-0.15,-0.1,0.25]}},
                "9":{"move":[0.55,0.0],"leg_height":0.26,"jump":if tick==20 {0.5} else {0.0}}
            }});
            engine.advance(&cmd);
            frames.push(engine.dynamic_snapshot());
        }
        frames
    };
    let first = run(&mut engine);
    let mut other = fixture();
    assert_eq!(first, run(&mut other));
    assert_eq!(engine.digest(), other.digest());
}

#[test]
fn a_new_catalogue_key_uses_the_components_not_the_identifier() {
    // Install a serial drive and an arm on arbitrary, non-catalogue model
    // numbers. Selecting the solver must not depend on model or team slots.
    let mut m = fixture();
    let mut designs = crate::config().robot_designs;
    for (i, new_id) in [(0, 9101u32), (1, 9102)] {
        let robot = &mut m.robots[i];
        let mut entry = designs[&robot.design_slot().to_string()].clone();
        entry["slot"] = json!(new_id);
        robot.model_slot = Some(new_id);
        designs.insert(new_id.to_string(), entry);
    }
    m.hardware = crate::hardware::catalog(&designs).unwrap();
    m.rebuild_physics();
    let world = m.physics.as_ref().unwrap();
    assert_eq!(world.arm_body_handles(0).count(), 16);
    assert!(world.leg_controls[1].serial_drive.is_some());
    assert!(world.leg_controls[0].serial_drive.is_none());
    assert_eq!(world.arm_body_handles(1).count(), 0);
    m.advance(
        &json!({"red":{"8":{"arm":{"joints":[0.,0.44,0.29,0.,0.,0.,0.]}},
        "9":{"move":[0.5,0.],"heading":0.}}}),
    );
    assert!(m.robots[0].arms.arm_motor_power_w.unwrap() > 0.);
    assert!(m.robots[1]
        .wheel_legs
        .serial_motor_torques
        .unwrap()
        .iter()
        .any(|axis| axis[2].abs() > 0.));
}

#[test]
fn a_no_go_edge_stops_a_robot_but_not_its_fall() {
    let mut m = fixture();
    let i = m.robots.iter().position(|r| r.id == "red-9").unwrap();
    let zone = m
        .arena
        .forbidden
        .iter()
        .find(|z| crate::forbidden_for(z, "red", 0) && z.x > 1.)
        .unwrap()
        .clone();
    let (x, y) = (zone.x - 0.05, zone.y + zone.h * 0.5);
    let floor = height_at(&m.arena, x, y);
    m.apply_training_scenario(&json!({"robots":{"red-9":{"x":x,"y":y,"heading":0.}}}))
        .unwrap();
    let world = m.physics.as_mut().unwrap();
    let h = world.handles[i];
    world.bodies[h].set_translation(Vector::new(x, y, floor + 1.2), true);
    let mut held = 0;
    for _ in 0..20 {
        let world = m.physics.as_mut().unwrap();
        let mut v = world.bodies[h].linvel();
        v.x = 1.5;
        world.bodies[h].set_linvel(v, true);
        m.advance(&json!({}));
        held += (m.robots[i].x < zone.x + 0.01) as usize;
    }
    assert!(held == 20, "the robot crossed the no-go edge");
    let height = m.robots[i].z - floor;
    assert!(height < 0.3, "still airborne {height} m up");
}

#[test]
fn a_beached_legged_chassis_reaches_down_and_drives_off() {
    // Belly on the edge of a 200 mm riser with short legs and no tyre on the floor.
    for past_lip in [-0.2, 0., 0.04, 0.08] {
        let mut m = fixture();
        let i = m.robots.iter().position(|r| r.id == "red-9").unwrap();
        let (lip, y, heading) = (3.13, 2.9, std::f64::consts::PI);
        m.apply_training_scenario(
            &json!({"robots":{"red-9":{"x":lip + past_lip,"y":y,"heading":heading}}}),
        )
        .unwrap();
        let tread = height_at(&m.arena, lip - 0.13, y);
        assert!((tread - height_at(&m.arena, lip + 0.13, y) - 0.2).abs() < 0.01);
        let world = m.physics.as_mut().unwrap();
        let h = world.handles[i];
        world.bodies[h].set_translation(Vector::new(lip + past_lip, y, tread + 0.03), true);
        for _ in 0..60 {
            m.advance(&json!({"red":{"9":{"heading":heading,"leg_height":0.13}}}));
        }
        for _ in 0..60 {
            m.advance(&json!({"red":{"9":{"move":[0.5,0.],"heading":heading,"leg_height":0.13}}}));
        }
        let r = &m.robots[i];
        assert!(
            r.x > lip + 0.5 && r.chassis.grounded && r.chassis.upright > 0.95,
            "start {past_lip}: x {} up {}",
            r.x - lip,
            r.chassis.upright
        );
    }
}

#[test]
fn serial_power_loss_dissipates_swing_on_the_highland() {
    let mut m = fixture();
    let i = m.robots.iter().position(|r| r.id == "red-9").unwrap();
    m.apply_training_scenario(&json!({"robots":{"red-9":{"x":17.17,"y":7.36,"heading":1.25}}}))
        .unwrap();
    for _ in 0..20 {
        m.advance(&json!({}));
    }
    let r = &mut m.robots[i];
    r.alive = false;
    r.hp = 0.;
    r.referee.respawn_required = 10.;
    for _ in 0..70 {
        m.advance(&json!({}));
    }
    let r = &m.robots[i];
    assert!(!r.power.powered && !r.alive);
    assert_eq!(r.wheel_legs.serial_motor_torques.unwrap(), [[0.; 3]; 2]);
    assert!(r
        .wheel_legs
        .serial_motor_speeds
        .unwrap()
        .iter()
        .all(|s| s[0].abs() < 0.1));
    assert!(r.wheel_legs.hip_angle.unwrap().abs() < std::f64::consts::PI);
}

#[test]
fn serial_recovers_with_one_wheel_under_the_highland_surface() {
    // A side fall on the highland leaves the lower axle under the top
    // face at revival. The wheel must cross back out and accept load.
    let mut m = fixture();
    let i = m.robots.iter().position(|r| r.id == "red-9").unwrap();
    let (x, y) = (17.55, 6.19);
    let r = &mut m.robots[i];
    r.x = x;
    r.y = y;
    r.z = height_at(&m.arena, x, y) + 0.163;
    let h = std::f64::consts::FRAC_1_SQRT_2;
    r.quaternion = [0., h, h, 0.];
    let mut recovered = false;
    for _ in 0..90 {
        m.advance(&json!({}));
        recovered |= m
            .events
            .iter()
            .any(|e| e["type"] == "self_righted" && e["robot"] == "red-9");
    }
    let r = &m.robots[i];
    assert!(recovered && !r.wheel_legs.self_righting && r.chassis.upright > 0.98);
    assert!(r.chassis.wheel_loads_n[..2].iter().all(|&load| load > 1.));
    assert!(r.chassis.suspension[..2].iter().all(|&l| l > 0.1));
}

#[test]
fn serial_can_back_away_after_jumping_against_the_highland_rim() {
    // Push into the 200 mm lip with the legs tucked, jump, then reverse.
    // A trapped wheel stays at zero ray travel under maximum load.
    let heading = std::f64::consts::PI;
    for (y, launch) in [(6.88, 13), (7.6, 25)] {
        let mut m = fixture();
        let i = m.robots.iter().position(|r| r.id == "red-9").unwrap();
        m.apply_training_scenario(&json!({"robots":{
            "red-9":{"x":18.25,"y":y,"heading":heading}
        }}))
        .unwrap();
        let mut jumped = false;
        for tick in 0..launch + 60 {
            let approach = tick < launch + 16;
            m.advance(&json!({"red":{"9":{
                "heading":heading,"jump":tick == launch,"power":180,
                "move":[if approach {-0.5} else {0.5},0.],
                "leg_height":if approach {0.12} else {0.245}
            }}}));
            jumped |= m
                .events
                .iter()
                .any(|e| e["type"] == "jump" && e["robot"] == "red-9");
        }
        let r = &m.robots[i];
        assert!(
            jumped && r.x > 19.0 && r.chassis.upright > 0.9,
            "y {y}, x {}, up {}, jumped {jumped}",
            r.x,
            r.chassis.upright
        );
    }
}
