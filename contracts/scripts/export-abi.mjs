import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..', '..');

const artifactPath = path.join(
  repoRoot,
  'contracts',
  'artifacts',
  'contracts',
  'TraderRegistry.sol',
  'TraderRegistry.json'
);
const targetPath = path.join(
  repoRoot,
  'frontend',
  'src',
  'contracts',
  'TraderRegistry.abi.json'
);

if (!fs.existsSync(artifactPath)) {
  console.error(`Compiled artifact not found at ${artifactPath}. Run "npm --prefix contracts run compile" first.`);
  process.exit(1);
}

const artifact = JSON.parse(fs.readFileSync(artifactPath, 'utf8'));
if (!Array.isArray(artifact.abi)) {
  console.error(`Artifact at ${artifactPath} does not contain a valid abi array.`);
  process.exit(1);
}

fs.mkdirSync(path.dirname(targetPath), { recursive: true });
fs.writeFileSync(targetPath, JSON.stringify(artifact.abi, null, 2) + '\n', 'utf8');
console.log(`Exported ${artifact.abi.length} ABI entries to ${path.relative(repoRoot, targetPath)}`);
