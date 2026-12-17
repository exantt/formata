import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkgPath = resolve(root, 'package.json');
const tauriConfPath = resolve(root, 'src-tauri', 'tauri.conf.json');
const cargoTomlPath = resolve(root, 'src-tauri', 'Cargo.toml');

const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
const explicit = process.argv[2];

let nextVersion;
if (explicit) {
  if (!/^\d+\.\d+\.\d+$/.test(explicit)) {
    console.error(`Invalid version "${explicit}". Expected X.Y.Z`);
    process.exit(1);
  }
  nextVersion = explicit;
} else {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(pkg.version);
  if (!match) {
    console.error(`Cannot parse current version "${pkg.version}"`);
    process.exit(1);
  }
  nextVersion = `${match[1]}.${match[2]}.${Number.parseInt(match[3], 10) + 1}`;
}

pkg.version = nextVersion;
writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');

const tauriConf = JSON.parse(readFileSync(tauriConfPath, 'utf8'));
tauriConf.version = nextVersion;
writeFileSync(tauriConfPath, `${JSON.stringify(tauriConf, null, 2)}\n`, 'utf8');

const cargoToml = readFileSync(cargoTomlPath, 'utf8');
const updatedCargo = cargoToml.replace(
  /^version\s*=\s*"[^"]+"/m,
  `version = "${nextVersion}"`,
);
writeFileSync(cargoTomlPath, updatedCargo, 'utf8');

console.log(`Updated Formata version to ${nextVersion}`);
