import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateLocalMemory } from '../core/local-memory-migration.ts';

const roots: string[] = [];
function deployment() {
  const root = mkdtempSync(join(tmpdir(), 'local-memory-migration-'));
  roots.push(root);
  const deploymentDir = join(root, 'companion');
  mkdirSync(deploymentDir);
  return { root, deploymentDir, providersDir: join(root, 'providers') };
}

function write(file: string, content = 'fixture') {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe('legacy local Memory migration', () => {
  it('deletes the configured workspace and Persona prompt files while preserving runtime data', () => {
    const paths = deployment();
    write(join(paths.deploymentDir, 'config.json'), JSON.stringify({ paths: { memory: 'workspace', data: 'data' } }));
    for (const file of ['CONSTITUTION.md', 'notes/a.md', 'blobs/image.png', '.git/config']) write(join(paths.deploymentDir, 'workspace', file));
    for (const file of ['ORIENTATION.md', 'FIRST_TURN_USER.md', 'FIRST_TURN_THINKING.md', 'FIRST_TURN_REPLY.md', 'operator-note.md']) write(join(paths.deploymentDir, 'prompts', file));
    write(join(paths.deploymentDir, 'data', 'session-main.jsonl'));
    write(join(paths.deploymentDir, 'worlds', 'console', 'ENV_PROMPT.md'));
    write(join(paths.providersDir, 'astrbot', 'config.json'));
    write(join(paths.deploymentDir, 'avatar.png'));

    const result = migrateLocalMemory(paths);

    expect(result.failed).toEqual([]);
    expect(existsSync(join(paths.deploymentDir, 'workspace'))).toBe(false);
    expect(existsSync(join(paths.deploymentDir, 'prompts', 'ORIENTATION.md'))).toBe(false);
    expect(existsSync(join(paths.deploymentDir, 'prompts', 'FIRST_TURN_USER.md'))).toBe(false);
    expect(existsSync(join(paths.deploymentDir, 'prompts', 'FIRST_TURN_THINKING.md'))).toBe(false);
    expect(existsSync(join(paths.deploymentDir, 'prompts', 'FIRST_TURN_REPLY.md'))).toBe(false);
    expect(readFileSync(join(paths.deploymentDir, 'prompts', 'operator-note.md'), 'utf8')).toBe('fixture');
    expect(readFileSync(join(paths.deploymentDir, 'data', 'session-main.jsonl'), 'utf8')).toBe('fixture');
    expect(readFileSync(join(paths.deploymentDir, 'worlds', 'console', 'ENV_PROMPT.md'), 'utf8')).toBe('fixture');
    expect(readFileSync(join(paths.providersDir, 'astrbot', 'config.json'), 'utf8')).toBe('fixture');
    expect(readFileSync(join(paths.deploymentDir, 'avatar.png'), 'utf8')).toBe('fixture');

    const laterWorkspaceFile = join(paths.deploymentDir, 'workspace', 'later.md');
    const laterPromptFile = join(paths.deploymentDir, 'prompts', 'ORIENTATION.md');
    write(laterWorkspaceFile, 'created after migration');
    write(laterPromptFile, 'created after migration');
    expect(migrateLocalMemory(paths).failed).toEqual([]);
    expect(readFileSync(laterWorkspaceFile, 'utf8')).toBe('created after migration');
    expect(readFileSync(laterPromptFile, 'utf8')).toBe('created after migration');
  });

  it('deletes a configured Memory directory outside the deployment', () => {
    const paths = deployment();
    const memoryDir = join(paths.root, 'private-memory');
    write(join(paths.deploymentDir, 'config.json'), JSON.stringify({ paths: { memory: memoryDir, data: 'data' } }));
    write(join(memoryDir, 'note.md'));

    expect(migrateLocalMemory(paths).failed).toEqual([]);
    expect(existsSync(memoryDir)).toBe(false);
  });

  it('reports a failed deletion and retries it on the next startup', () => {
    const paths = deployment();
    const workspace = join(paths.deploymentDir, 'workspace');
    write(join(workspace, 'note.md'));
    let failFirstWorkspaceRemoval = true;
    const remove = (path: string) => {
      if (path === workspace && failFirstWorkspaceRemoval) {
        failFirstWorkspaceRemoval = false;
        throw new Error('file is busy');
      }
      rmSync(path, { recursive: true, force: true });
    };

    expect(migrateLocalMemory({ ...paths, remove }).failed).toEqual([workspace]);
    expect(existsSync(workspace)).toBe(true);
    expect(migrateLocalMemory({ ...paths, remove }).failed).toEqual([]);
    expect(existsSync(workspace)).toBe(false);
  });

  it('preserves the deployment and Core data when config points Memory at a protected directory', () => {
    const paths = deployment();
    const dataDir = join(paths.deploymentDir, 'data');
    write(join(dataDir, 'session-main.jsonl'));
    write(join(paths.deploymentDir, 'config.json'), JSON.stringify({ paths: { memory: '.', data: 'data' } }));

    const result = migrateLocalMemory(paths);

    expect(result.failed).toContain(paths.deploymentDir);
    expect(readFileSync(join(dataDir, 'session-main.jsonl'), 'utf8')).toBe('fixture');
  });

  it('preserves deployment configuration and World prompts when Memory overlaps protected files', () => {
    const paths = deployment();
    const configFile = join(paths.deploymentDir, 'config.json');
    const worldPrompt = join(paths.deploymentDir, 'prompts', 'ORIENTATION.md');
    write(configFile, JSON.stringify({ paths: { memory: 'prompts', data: 'data' } }));
    write(worldPrompt);
    write(join(paths.deploymentDir, 'prompts', 'operator-note.md'));
    write(join(paths.deploymentDir, 'worlds', 'console', 'ENV_PROMPT.md'));

    const result = migrateLocalMemory(paths);

    expect(result.failed).toContain(join(paths.deploymentDir, 'prompts'));
    expect(readFileSync(configFile, 'utf8')).toContain('"memory":"prompts"');
    expect(existsSync(worldPrompt)).toBe(false);
    expect(readFileSync(join(paths.deploymentDir, 'prompts', 'operator-note.md'), 'utf8')).toBe('fixture');
    expect(readFileSync(join(paths.deploymentDir, 'worlds', 'console', 'ENV_PROMPT.md'), 'utf8')).toBe('fixture');
  });

  it('keeps an unknown workspace when config is unreadable and still removes named Persona prompts', () => {
    const paths = deployment();
    const configFile = join(paths.deploymentDir, 'config.json');
    const workspace = join(paths.deploymentDir, 'workspace');
    write(configFile, '{');
    write(join(workspace, 'note.md'));
    write(join(paths.deploymentDir, 'prompts', 'ORIENTATION.md'));

    const result = migrateLocalMemory(paths);

    expect(result.failed).toContain(configFile);
    expect(existsSync(workspace)).toBe(true);
    expect(existsSync(join(paths.deploymentDir, 'prompts', 'ORIENTATION.md'))).toBe(false);

    write(configFile, JSON.stringify({ paths: { memory: 'workspace', data: 'data' } }));
    expect(migrateLocalMemory(paths).failed).toEqual([]);
    expect(existsSync(workspace)).toBe(false);
  });
});
