// Compute the same source fingerprint on the build host for native and web.
// Embedding the sources in arena.wasm just to hash them would also ship all
// validation and fallback code as a second, uncompressed copy.
use sha2::{Digest, Sha256};

fn main() {
    let mut hash = Sha256::new();
    for file in [
        "src/lib.rs",
        "src/rulebook.rs",
        "src/physics.rs",
        "src/hardware.rs",
        "src/robot_geometry.rs",
        "src/robot.rs",
        "src/physics/serial_legs.rs",
        "src/physics/arms.rs",
        "src/interlocks.rs",
        "src/penalties.rs",
        "src/structures.rs",
        "src/pickup.rs",
        "src/season2027.rs",
        "src/vision.rs",
        "src/training_scenario.rs",
        "Cargo.lock",
    ] {
        println!("cargo:rerun-if-changed={file}");
        hash.update(std::fs::read(file).unwrap_or_else(|e| panic!("{file}: {e}")));
    }
    println!("cargo:rustc-env=RMUC_ENGINE_HASH={:x}", hash.finalize());
}
