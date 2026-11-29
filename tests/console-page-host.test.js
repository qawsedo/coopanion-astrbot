// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { ConsolePageHost } from '../console/advanced/console-pages/host.ts';
import { CONSOLE_PROTOCOL_VERSION } from '../console/base/protocol.ts';
import { S } from '../console/advanced/console-pages/strings.ts';

afterEach(() => { document.body.replaceChildren(); });

it('keeps a page\'s availability note when its panel replaces everything in its root', async () => {
  const root = document.createElement('div');
  document.body.append(root);
  const reason = 'Fixture World is not signed in.';
  const host = new ConsolePageHost({
    doc: document, root, overlayHost: document.body,
    loader: { resolvePanel: async () => ({ mount: (ctx) => { ctx.root.replaceChildren(ctx.ui.h('div', 'fixture-panel', 'Fixture panel')); } }) },
    router: { navigate() {}, addLeaveGuard: () => ({ dispose() {} }) },
    fetchManifest: async () => ({
      protocolVersion: CONSOLE_PROTOCOL_VERSION,
      framework: { capabilities: {} },
      providers: [{
        id: 'world:fixture', kind: 'world', label: 'Fixture World', availability: 'inactive', reason,
        panels: [{ id: 'main', title: 'Main' }], client: { js: 'fixture.js' },
      }],
    }),
    memo: { get: (_, fallback) => fallback, set() {} },
    createSocket: () => { throw new Error('no stream in this test'); },
    wsUrl: (path) => path,
    onError: (err) => { throw err; },
  });
  await host.load();
  await host.show('world:fixture');
  expect(root.querySelector('.fixture-panel')).not.toBeNull();
  expect(root.textContent).toContain(reason);
  expect(root.querySelector('.panelslot').textContent).not.toContain(reason);
  host.unmount();
});

it('uses the declared title and description for a memory page with its own panel description', async () => {
  const root = document.createElement('div');
  document.body.append(root);
  const host = new ConsolePageHost({
    doc: document, root, overlayHost: document.body,
    loader: { resolvePanel: async () => ({ mount: () => {} }) },
    router: { navigate() {}, addLeaveGuard: () => ({ dispose() {} }) },
    fetchManifest: async () => ({
      protocolVersion: CONSOLE_PROTOCOL_VERSION,
      framework: { capabilities: {} },
      providers: [{
        id: 'memory:astrbot', kind: 'memory', label: 'AstrBot 记忆', availability: 'active',
        panels: [{ id: 'dashboard', title: '总览', description: '查看 AstrBot 中保存的记忆。' }],
        client: { js: 'fixture.js' },
      }],
    }),
    memo: { get: (_, fallback) => fallback, set() {} },
    createSocket: () => { throw new Error('no stream in this test'); },
    wsUrl: (path) => path,
    onError: (err) => { throw err; },
  });
  await host.load();
  await host.show('memory:astrbot');
  expect(root.querySelector('.pagetitle').textContent).toBe('AstrBot 记忆');
  expect(root.querySelector('.pagetitle-name')).toBeNull();
  expect(root.querySelector('.pagedesc').textContent).toBe('查看 AstrBot 中保存的记忆。');
  host.unmount();
});

it('keeps the default title and description for memory pages without a panel description', async () => {
  const root = document.createElement('div');
  document.body.append(root);
  const host = new ConsolePageHost({
    doc: document, root, overlayHost: document.body,
    loader: { resolvePanel: async () => ({ mount: () => {} }) },
    router: { navigate() {}, addLeaveGuard: () => ({ dispose() {} }) },
    fetchManifest: async () => ({
      protocolVersion: CONSOLE_PROTOCOL_VERSION,
      framework: { capabilities: {} },
      providers: [{
        id: 'memory:local', kind: 'memory', label: 'GitMem', availability: 'active',
        panels: [{ id: 'dashboard', title: '记忆' }], client: { js: 'fixture.js' },
      }],
    }),
    memo: { get: (_, fallback) => fallback, set() {} },
    createSocket: () => { throw new Error('no stream in this test'); },
    wsUrl: (path) => path,
    onError: (err) => { throw err; },
  });
  await host.load();
  await host.show('memory:local');
  expect(root.querySelector('.pagetitle').textContent).toBe(`${S.memoryTitle}GitMem`);
  expect(root.querySelector('.pagedesc').textContent).toBe(S.memoryDesc);
  host.unmount();
});
