//! Check the public compiler boundary. No mesh loader, physics world or
//! renderer is needed to find a violation at a non-neutral joint angle.
use std::{fs, path::Path, process::Command};

#[test]
fn inspect_both_static_and_swept_limits_before_publishing_a_report() {
    let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../models/robots/4");
    let model = fs::read_to_string(source.join("robot.xml")).unwrap();
    let scratch = std::env::temp_dir().join(format!("rmuc-envelope-{}", std::process::id()));
    fs::create_dir(&scratch).unwrap();
    let xml = scratch.join("robot.xml");
    let report = scratch.join("envelope.json");
    let compile = |text: &str| {
        fs::write(&xml, text).unwrap();
        Command::new(env!("CARGO_BIN_EXE_rmuc-robot-compiler"))
            .arg("compile")
            .arg(&xml)
            .arg("--sidecar")
            .arg(source.join("rmuc.toml"))
            .arg("--report")
            .arg(&report)
            .output()
            .unwrap()
    };
    let valid = compile(&model);
    assert!(
        valid.status.success(),
        "{}",
        String::from_utf8_lossy(&valid.stderr)
    );
    let data: serde_json::Value = serde_json::from_slice(&fs::read(&report).unwrap()).unwrap();
    fs::remove_file(&report).unwrap();
    assert_eq!(data["armor"].as_array().unwrap().len(), 4);
    assert!(data["extended_samples"].as_u64().unwrap() >= 72);
    assert!(
        data["extended_fk_max_m"][2].as_f64().unwrap() > data["stowed_fk_m"][2].as_f64().unwrap()
    );

    // Two small weights fit opposite corners of the 600 mm stowed square.
    // At 45 degrees their 816 mm diameter exceeds the 800 mm swept limit.
    let pin = r#"<geom name="tube""#;
    let sweep = model.replacen(
        pin,
        &format!(
            r#"
            <geom class="visual" type="sphere" size="0.005" pos="0.285 0.285 0"/>
            <geom class="visual" type="sphere" size="0.005" pos="-0.285 -0.285 0"/>
            {pin}"#
        ),
        1,
    );
    let wide = model.replacen(
        pin,
        &format!(r#"<geom class="visual" type="box" size="0.32 0.05 0.02"/>{pin}"#),
        1,
    );
    let low = model
        .lines()
        .map(|s| {
            if !s.contains("name=\"armor_0\"") {
                return s.to_owned();
            }
            let (before, tail) = s.split_once("pos=\"").unwrap();
            let (_, after) = tail.split_once('"').unwrap();
            format!("{before}pos=\"0.26 0 0.05\"{after}")
        })
        .collect::<Vec<_>>()
        .join("\n");
    for (variant, reason) in [
        (sweep, "extended FK"),
        (wide, "stowed FK"),
        (low, "lower edge"),
    ] {
        let result = compile(&variant);
        let message = String::from_utf8_lossy(&result.stderr);
        assert!(
            !result.status.success() && message.contains(reason),
            "{reason}: {message}"
        );
        assert!(!report.exists());
    }
    fs::remove_dir_all(scratch).unwrap();
}
