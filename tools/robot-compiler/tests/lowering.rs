use serde_json::Value;
use std::{fs, path::Path, process::Command};

fn compile(slot: &str, rewrite: impl FnOnce(String) -> String) -> Result<Value, String> {
    let src = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../models/robots")
        .join(slot);
    let file = std::env::temp_dir().join(format!("rmuc-model-{slot}-{}.xml", std::process::id()));
    fs::write(
        &file,
        rewrite(fs::read_to_string(src.join("robot.xml")).unwrap()),
    )
    .unwrap();
    let out = Command::new(env!("CARGO_BIN_EXE_rmuc-robot-compiler"))
        .arg("compile")
        .arg(&file)
        .arg("--sidecar")
        .arg(src.join("rmuc.toml"))
        .arg("--compact")
        .output()
        .unwrap();
    fs::remove_file(file).unwrap();
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).into_owned());
    }
    Ok(serde_json::from_slice(&out.stdout).unwrap())
}

#[test]
fn rotated_fixed_carrier_moves_the_center_inertia_collider_and_sensor_together() {
    let bare = compile("4", |xml| xml).unwrap();
    let d = compile("4", |xml| {
        xml.replacen(
            "<freejoint",
            r#"
        <body name="payload" childclass="referee" pos="0.1 0 0.215" euler="0 0 1.5707963267948966">
          <inertial pos="0.1 0 0" mass="1" diaginertia="0.001 0.002 0.0025"/>
          <geom type="sphere" class="collision" pos="0.1 0 0" size=".01"/>
          <site name="rfid" pos=".1 0 -.1"/>
        </body><freejoint"#,
            1,
        )
        .replace(
            "name=\"rfid\" type=\"sphere\"",
            "name=\"original_reader\" type=\"sphere\"",
        )
    })
    .unwrap();
    let near = |a: &Value, b: f64| assert!((a.as_f64().unwrap() - b).abs() < 1e-12, "{a} vs {b}");
    near(&d["mass_kg"], 27.65);
    near(&d["bare_mass_kg"], 23.4);
    near(&d["referee_mass_kg"], 4.25);
    for axis in [0, 1] {
        near(&d["com_m"][axis], 0.1 / 27.65);
        near(
            &d["hull_shapes"].as_array().unwrap().last().unwrap()["pos"][axis],
            0.1,
        );
        near(&d["rfid_site_m"][axis], 0.1);
    }
    // The revised power tray lowers the centre. Include the vertical
    // offset too, rather than assuming a fixed catalogue inertia.
    let dz = 0.215 - bare["com_m"][2].as_f64().unwrap();
    let reduced_mass = 26.65 / 27.65;
    let initial = |axis: usize| bare["inertia_kgm2"][axis].as_f64().unwrap();
    let shift = reduced_mass * (0.01 + dz * dz);
    near(&d["inertia_kgm2"][0], initial(0) + 0.002 + shift);
    near(&d["inertia_kgm2"][1], initial(1) + 0.001 + shift);
    near(
        &d["inertia_kgm2"][2],
        initial(2) + 0.0025 + 0.02 * reduced_mass,
    );
}

#[test]
fn only_non_default_motor_groups_survive_and_uncoupled_jaws_are_rejected() {
    let d = compile("305", |xml| {
        xml.replace("42.0 30.0 720.0", "39.0 30.0 720.0")
    })
    .unwrap();
    assert_eq!(d["serial_motors"][0]["stall"], 39.);
    assert!(d.get("hull_shapes").is_none());
    let arm = compile("2712", |xml| {
        xml.replacen("gear=\"140.0\"", "gear=\"130.0\"", 1)
    })
    .unwrap();
    assert_eq!(arm["arm"]["motors"][0]["ratio"], 130.);
    assert!(arm["arm"].get("links").is_none() && arm["arm2"].get("motors").is_none());
    let err = compile("2712", |xml| xml.replace("0 -1 0 0 0", "0 1 0 0 0")).unwrap_err();
    assert!(err.contains("coupling"));
}

#[test]
fn invalid_geometry_fails_at_the_source_boundary() {
    let bad = compile("7", |xml| {
        xml.replacen("<inertial ", "<inertial fullinertia=\"1 1 1 2 0 0\" ", 1)
    })
    .unwrap_err();
    assert!(bad.contains("positive definite"));
    let bad = compile("3", |xml| {
        xml.replacen(
            "<worldbody>",
            "<include file=\"external.xml\"/><worldbody>",
            1,
        )
    })
    .unwrap_err();
    assert!(bad.contains("includes"));
}
