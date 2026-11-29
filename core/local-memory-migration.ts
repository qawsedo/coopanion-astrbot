import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, parse, relative, resolve, sep } from 'node:path';

const PERSONA_PROMPTS = ['ORIENTATION.md', 'FIRST_TURN_USER.md', 'FIRST_TURN_THINKING.md', 'FIRST_TURN_REPLY.md'] as const;
const MIGRATION_MARKER = 'local-memory-migration.json';
const MIGRATION_VERSION = 1;

interface DeploymentPaths {
  paths?: { memory?: unknown; data?: unknown };
}

export interface LocalMemoryMigrationOptions {
  deploymentDir: string;
  providersDir: string;
  remove?: (path: string) => void;
}

export interface LocalMemoryMigrationResult {
  failed: string[];
}

const within = (parent: string, child: string) => {
  const path = relative(parent, child);
  return path === '' || (!path.startsWith(`..${sep}`) && path !== '..' && !isAbsolute(path));
};

function deploymentPaths(deploymentDir: string): DeploymentPaths | null {
  const file = join(deploymentDir, 'config.json');
  if (!existsSync(file)) return {};
  try {
    const text = readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(text) as DeploymentPaths;
  } catch {
    return null;
  }
}

function configuredPath(deploymentDir: string, value: unknown, fallback: string): string | null {
  if (value === undefined) value = fallback;
  if (typeof value !== 'string' || value.trim() === '') return null;
  return isAbsolute(value) ? resolve(value) : resolve(deploymentDir, value);
}

function protectedMemoryPath(memoryDir: string, deploymentDir: string, dataDir: string, providersDir: string): boolean {
  if (memoryDir === parse(memoryDir).root || within(memoryDir, deploymentDir)) return true;
  const protectedPaths = [
    dataDir,
    providersDir,
    join(deploymentDir, 'config.json'),
    join(deploymentDir, 'deployment.json'),
    join(deploymentDir, 'avatar.png'),
    join(deploymentDir, 'prompts'),
    join(deploymentDir, 'worlds'),
  ];
  return protectedPaths.some((path) => within(memoryDir, path) || within(path, memoryDir));
}

/** Removes the configured legacy Cormini Memory and only its deployment Persona prompts. */
export function migrateLocalMemory(options: LocalMemoryMigrationOptions): LocalMemoryMigrationResult {
  const deploymentDir = resolve(options.deploymentDir);
  const providersDir = resolve(options.providersDir);
  const markerFile = join(deploymentDir, MIGRATION_MARKER);
  if (existsSync(markerFile)) {
    try {
      const marker = JSON.parse(readFileSync(markerFile, 'utf8')) as { version?: unknown };
      if (marker.version === MIGRATION_VERSION) return { failed: [] };
    } catch {}
  }

  const config = deploymentPaths(deploymentDir);
  const configFile = join(deploymentDir, 'config.json');
  const failed: string[] = config ? [] : [configFile];
  if (config) {
    const memoryDir = configuredPath(deploymentDir, config.paths?.memory, 'workspace');
    const dataDir = configuredPath(deploymentDir, config.paths?.data, 'data');
    if (!memoryDir || !dataDir || protectedMemoryPath(memoryDir, deploymentDir, dataDir, providersDir)) {
      failed.push(memoryDir ?? join(deploymentDir, 'workspace'));
    } else {
      try {
        (options.remove ?? ((path) => rmSync(path, { recursive: true, force: true })))(memoryDir);
      } catch {
        failed.push(memoryDir);
      }
    }
  }

  for (const name of PERSONA_PROMPTS) {
    const file = join(deploymentDir, 'prompts', name);
    try {
      (options.remove ?? ((path) => rmSync(path, { recursive: true, force: true })))(file);
    } catch {
      failed.push(file);
    }
  }
  if (!failed.length) {
    try {
      writeFileSync(markerFile, JSON.stringify({ version: MIGRATION_VERSION }) + '\n');
    } catch {
      failed.push(markerFile);
    }
  }
  return { failed };
}
