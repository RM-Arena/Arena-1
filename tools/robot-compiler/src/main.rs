//! Offline only. Share the simulator's decoding boundary without linking Rapier.
#[allow(dead_code)]
#[path = "../../../simulation/src/hardware.rs"]
mod hardware;
mod inspect;
mod ir;
mod lower;
mod parse;
#[allow(dead_code)]
#[path = "../../../simulation/src/robot_geometry.rs"]
mod robot_geometry;
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    env, fs,
    path::{Path, PathBuf},
};

fn read(file: &Path) -> Result<String, String> {
    let size = fs::metadata(file)
        .map_err(|e| format!("{}: {e}", file.display()))?
        .len();
    if size > 4 * 1024 * 1024 {
        return Err("model source too large".into());
    }
    fs::read_to_string(file).map_err(|e| format!("{}: {e}", file.display()))
}
fn save(path: &Path, v: &Value) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?
    }
    let body = serde_json::to_string_pretty(v).map_err(|e| e.to_string())? + "\n";
    fs::write(path, body).map_err(|e| format!("{}: {e}", path.display()))
}
fn compile(
    path: &Path,
    sidecar: Option<&Path>,
    compact: bool,
    ir: Option<&Path>,
    report: Option<&Path>,
) -> Result<Value, String> {
    let default_path = path.with_file_name("rmuc.toml");
    let toml = match sidecar {
        Some(file) => read(file)?,
        None if default_path.exists() => read(&default_path)?,
        _ => String::new(),
    };
    let model = parse::parse(&read(path)?, &toml)?;
    let mut design = lower::lower(&model)?;
    let slot = design["slot"]
        .as_u64()
        .ok_or("slot must be a positive integer")?;
    if slot == 0 {
        return Err("slot must be positive".into());
    }
    hardware::catalog(&BTreeMap::from([(slot.to_string(), design.clone())]))?;
    let envelope = inspect::inspect(&model, &design)?;
    if let Some(file) = ir {
        save(file, &json!({"model":model,"hardware":design}))?
    }
    if let Some(file) = report {
        save(file, &envelope)?
    }
    if compact {
        robot_geometry::omit_defaults(&mut design)?;
        if model.meta["migration"]["implicit_leg_lengths"] == true
            && design["leg_type"] == "five_bar"
            && (design["leg_upper_m"].as_f64().unwrap() - 0.15).abs() < 1e-12
            && (design["leg_lower_m"].as_f64().unwrap() - 0.29).abs() < 1e-12
        {
            for key in ["leg_upper_m", "leg_lower_m"] {
                design.as_object_mut().unwrap().remove(key);
            }
        }
    }
    Ok(design)
}
fn run() -> Result<(), String> {
    let mut args = env::args().skip(1);
    let cmd = args.next().unwrap_or_default();
    let usage="rmuc-robot-compiler compile <robot.xml|robot.urdf> [--sidecar rmuc.toml] [--compact] [--ir PATH] [--report PATH] [--out PATH]\nrmuc-robot-compiler catalog <models/robots> [--compact] [--artifacts DIR] [--out PATH]\nrmuc-robot-compiler defaults <rules.json>";
    if cmd == "--help" || cmd == "-h" {
        println!("{usage}");
        return Ok(());
    }
    let path = PathBuf::from(args.next().ok_or(usage)?);
    let mut compact = false;
    let (mut out, mut artifacts, mut ir, mut report, mut sidecar) = (None, None, None, None, None);
    while let Some(flag) = args.next() {
        if flag == "--compact" {
            compact = true;
            continue;
        }
        let value = Some(PathBuf::from(args.next().ok_or(usage)?));
        match flag.as_str() {
            "--out" => out = value,
            "--artifacts" if cmd == "catalog" => artifacts = value,
            "--ir" if cmd == "compile" => ir = value,
            "--report" if cmd == "compile" => report = value,
            "--sidecar" if cmd == "compile" => sidecar = value,
            _ => return Err(format!("unexpected {flag}\n{usage}")),
        }
    }
    let value = match cmd.as_str() {
        "compile" => compile(
            &path,
            sidecar.as_deref(),
            compact,
            ir.as_deref(),
            report.as_deref(),
        )?,
        "catalog" => {
            let mut designs = json!({});
            let mut failures = vec![];
            let mut models = fs::read_dir(&path)
                .map_err(|e| e.to_string())?
                .map(|v| v.map(|e| e.path()))
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?;
            models.sort();
            for dir in models.into_iter().filter(|p| p.is_dir()) {
                let id = dir
                    .file_name()
                    .unwrap()
                    .to_str()
                    .ok_or("invalid model name")?;
                let slot: u32 = id
                    .parse()
                    .map_err(|_| format!("invalid model directory {id}"))?;
                if slot == 0
                    || id.starts_with('0')
                    || dir.join("robot.urdf").is_file() && dir.join("robot.xml").is_file()
                {
                    return Err(format!(
                        "{id}: expected one robot source per positive model number"
                    ));
                }
                let ir = artifacts.as_ref().map(|p| p.join(id).join("ir.json"));
                let report = artifacts
                    .as_ref()
                    .map(|p| p.join(id).join(format!("robot-{id}-envelope.json")));
                let file = if dir.join("robot.urdf").exists() {
                    dir.join("robot.urdf")
                } else {
                    dir.join("robot.xml")
                };
                match compile(&file, None, compact, ir.as_deref(), report.as_deref()) {
                    Ok(d) if d["slot"] == slot => designs[id] = d,
                    Ok(_) => failures.push(format!("{id}: directory and slot disagree")),
                    Err(e) => failures.push(format!("{}: {e}", file.display())),
                }
            }
            if !failures.is_empty() {
                return Err(failures.join("\n"));
            }
            if designs == json!({}) {
                return Err("empty catalogue".into());
            }
            designs
        }
        "defaults" => {
            let config: Value = serde_json::from_str(&read(&path)?).map_err(|e| e.to_string())?;
            let mut values = json!({});
            for (id, design) in config["robot_designs"]
                .as_object()
                .ok_or("no robot_designs")?
            {
                values[id] = robot_geometry::defaults(design)?;
            }
            values
        }
        _ => return Err(usage.into()),
    };
    if let Some(path) = out {
        save(&path, &value)?
    } else {
        println!("{value}")
    }
    Ok(())
}
fn main() {
    if let Err(e) = run() {
        eprintln!("robot compiler: {e}");
        std::process::exit(1);
    }
}
