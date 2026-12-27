fn main() {
    tauri_build::build();
    windows_launcher();
}

/// Compiles `launcher/claude.rs`, which the app carries inside itself and
/// writes out when a folder is linked. See `src/windows_launcher.rs`.
fn windows_launcher() {
    let var = |name: &str| std::env::var(name).unwrap_or_default();
    println!("cargo:rerun-if-changed=launcher/claude.rs");
    if var("CARGO_CFG_TARGET_OS") != "windows" {
        return;
    }
    let out = std::path::PathBuf::from(var("OUT_DIR"));
    let mut rustc = std::process::Command::new(var("RUSTC"));
    rustc
        .args([
            "--edition=2021",
            "-Copt-level=s",
            "-Cpanic=abort",
            "-Cstrip=symbols",
        ])
        .args(["--target", &var("TARGET"), "-o"])
        .arg(out.join("claude-launcher.exe"))
        .arg("launcher/claude.rs");
    // The app's own icon, name and version, so the file says whose it is.
    let details = out.join("resource.lib");
    if details.exists() {
        rustc
            .arg("-C")
            .arg(format!("link-arg={}", details.display()));
    }
    let status = rustc.status().expect("rustc runs");
    assert!(status.success(), "launcher/claude.rs did not compile");
}
