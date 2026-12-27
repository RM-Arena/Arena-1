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
            (mass - engine.robots[i].mass_kg).abs() < 1e-6,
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
