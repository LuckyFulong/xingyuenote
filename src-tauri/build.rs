fn main() {
    // Ensure the gitignored browser-extension/dist folder exists so standalone
    // `cargo test` on a fresh checkout succeeds even before `pnpm run ext:build`.
    let ext_dist = std::path::Path::new("../browser-extension/dist");
    if !ext_dist.exists() {
        let _ = std::fs::create_dir_all(ext_dist);
    }
    tauri_build::build()
}
