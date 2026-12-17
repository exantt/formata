# Versioning Rule

After every code update, bug fix, or new feature in this repository:

1. Increment the patch version by `+1` (`1.0.0` → `1.0.1` → `1.0.2`, etc.) using:
   ```powershell
   npm run version:bump
   ```
   This atomically updates `package.json`, `src-tauri/tauri.conf.json`, and `src-tauri/Cargo.toml`.
2. Verify `package.json`, `src-tauri/tauri.conf.json`, and `src-tauri/Cargo.toml` share the exact same version before committing or tagging a release (`git tag -a v<VERSION> -m "Formata v<VERSION>"`).
