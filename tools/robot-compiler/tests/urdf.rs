//! Run the public compiler on the two representations of #4. The URDF
//! describes full dimensions and RPY, the MJCF half sizes and quaternions.
use serde_json::Value;
use std::path::Path;
use std::process::Command;

fn compile(source: &str, compact: bool) -> Vec<u8> {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_rmuc-robot-compiler"));
    cmd.arg("compile")
        .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join(source));
    if compact {
        cmd.arg("--compact");
    }
    let result = cmd.output().unwrap();
    assert!(
        result.status.success(),
        "{source}: {}",
        String::from_utf8_lossy(&result.stderr)
    );
    result.stdout
}

fn compare(a: &Value, b: &Value, path: &str) {
    match (a, b) {
        (Value::Array(v), Value::Array(w)) => {
            assert_eq!(v.len(), w.len(), "{path}");
            for (i, (x, y)) in v.iter().zip(w).enumerate() {
                compare(x, y, &format!("{path}[{i}]"));
            }
        }
        (Value::Object(v), Value::Object(w)) => {
            assert_eq!(v.len(), w.len(), "{path}");
            for (key, x) in v {
                compare(x, &w[key], &format!("{path}.{key}"));
            }
        }
        (Value::Number(x), Value::Number(y)) => assert!(
            (x.as_f64().unwrap() - y.as_f64().unwrap()).abs() <= 1e-12,
            "{path}: {x} != {y}"
        ),
        _ => assert_eq!(a, b, "{path}"),
    }
}

#[test]
fn urdf_and_mjcf_compile_to_the_same_vehicle() {
    let mjcf = "../../models/robots/4/robot.xml";
    let urdf = "examples/urdf/robot.urdf";
    let a: Value = serde_json::from_slice(&compile(mjcf, false)).unwrap();
    let b: Value = serde_json::from_slice(&compile(urdf, false)).unwrap();
    assert_eq!(b["hull_shapes"][0]["kind"], "round_cuboid");
    assert_eq!(b["armor_plates"].as_array().unwrap().len(), 4);
    assert_eq!(b["wheel_mounts"].as_array().unwrap().len(), 4);
    compare(&a, &b, "hardware");
    assert_eq!(compile(mjcf, true), compile(urdf, true));
}

#[test]
fn urdf_import_validates_physical_sources_before_emitting_hardware() {
    let here = Path::new(env!("CARGO_MANIFEST_DIR")).join("examples/urdf");
    let raw = std::fs::read_to_string(here.join("robot.urdf")).unwrap();
    let scratch = std::env::temp_dir().join(format!("rmuc-urdf-{}", std::process::id()));
    std::fs::create_dir(&scratch).unwrap();
    let file = scratch.join("vehicle.urdf");
    let compile_variant = |needle: &str, replacement: &str| {
        assert!(raw.contains(needle));
        std::fs::write(&file, raw.replacen(needle, replacement, 1)).unwrap();
        Command::new(env!("CARGO_BIN_EXE_rmuc-robot-compiler"))
            .arg("compile")
            .arg(&file)
            .arg("--sidecar")
            .arg(here.join("rmuc.toml"))
            .output()
            .unwrap()
    };
    let hull = r#"<box size="0.4536 0.4536 0.105" />"#;
    let resized = compile_variant(hull, r#"<box size="0.45 0.4536 0.105" />"#);
    let mesh = compile_variant(hull, r#"<mesh filename="skin.stl" />"#);
    let invalid_mass = compile_variant(r#"mass value="3.25""#, r#"mass value="-1""#);
    let tilt = compile_variant("0 -0.2617993877991494 0", "0 0 0");
    std::fs::remove_dir_all(scratch).unwrap();

    let hw: Value = serde_json::from_slice(&resized.stdout).unwrap();
    assert_eq!(hw["hull_shapes"][0]["half_extents"][0], 0.225);
    for result in [mesh, invalid_mass, tilt] {
        assert!(!result.status.success());
        assert!(result.stdout.is_empty());
        assert!(!result.stderr.is_empty());
    }
}
