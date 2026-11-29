// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { mountAstrBotMemory } from '../console/features/astrbot-memory/view.ts';

let life;
afterEach(() => { life?.abort(); document.body.replaceChildren(); vi.restoreAllMocks(); });

function mount(invoke, language = 'zh') {
  life = new AbortController();
  const root = document.createElement('div');
  document.body.append(root);
  mountAstrBotMemory({ root, language, signal: life.signal, invoke });
  return root;
}

it('shows the missing-token state without exposing write actions', async () => {
  const invoke = vi.fn(async () => ({ status: 'not_configured' }));
  const root = mount(invoke);
  await vi.waitFor(() => expect(root.querySelector('[role="status"]').textContent).toContain('尚未配置'));
  expect(invoke.mock.calls.map(([method]) => method)).toEqual(['overview', 'maintenance']);
  expect([...root.querySelectorAll('button')].map((button) => button.textContent)).toEqual([
    '刷新', '搜索', '总览', '记忆', '标签', '笔记', '画像', '过程记录',
  ]);
});

it('loads each read-only section through the panel data surface', async () => {
  const invoke = vi.fn(async (method) => method === 'overview'
    ? { memory_count: 3, global_tag_count: 2, note_index_count: 1 }
    : method === 'maintenance' ? { state: {} } : { items: [], total: 0, nextCursor: null });
  const root = mount(invoke);
  await vi.waitFor(() => expect(root.textContent).toContain('记忆数量'));
  const tabs = [...root.querySelectorAll('[role="tab"]')];
  for (const [index, method] of ['overview', 'memories', 'tags', 'notes', 'profiles', 'traces'].entries()) {
    tabs[index].click();
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith(method, expect.any(Array)));
  }
  expect(invoke.mock.calls.map(([method]) => method)).toEqual(expect.arrayContaining([
    'overview', 'maintenance', 'memories', 'tags', 'notes', 'profiles', 'traces',
  ]));
  expect(invoke.mock.calls.some(([method]) => /delete|update|write|import|export/i.test(method))).toBe(false);
});

it('shows overview metadata and maintenance backup entries', async () => {
  const invoke = vi.fn(async (method) => method === 'overview'
    ? {
      memory_count: 3, global_tag_count: 2, note_index_count: 1, scopes: ['public'],
      provider_id: 'embedding-provider', llm_provider_id: 'language-provider', has_providers: true,
    }
    : method === 'maintenance'
      ? { state: { status: 'ready' }, backups: [{ name: 'memory.zip', size: 2048, modified_at: 1_700_000_000 }] }
      : { items: [], total: 0, nextCursor: null });
  const root = mount(invoke);

  await vi.waitFor(() => expect(root.textContent).toContain('memory.zip'));

  for (const value of ['public', 'embedding-provider', 'language-provider', 'memory.zip', '2,048 B']) {
    expect(root.textContent).toContain(value);
  }
});

it('passes search text and the next-page cursor to the read endpoint', async () => {
  const invoke = vi.fn(async (_method, [params] = []) => ({
    items: [], total: 21, nextCursor: params?.cursor ? null : 'cursor-2',
  }));
  const root = mount(invoke);
  await vi.waitFor(() => expect(root.textContent).toContain('记忆数量'));
  root.querySelector('[role="tab"]:nth-child(2)').click();
  await vi.waitFor(() => expect(root.querySelector('.astrbot-memory-pager button')).not.toBeNull());
  const search = root.querySelector('input[type="search"]');
  search.value = '旅行';
  root.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(invoke).toHaveBeenLastCalledWith('memories', [expect.objectContaining({ keyword: '旅行', cursor: null })]));
  root.querySelector('.astrbot-memory-pager button').click();
  await vi.waitFor(() => expect(invoke).toHaveBeenLastCalledWith('memories', [expect.objectContaining({ keyword: '旅行', cursor: 'cursor-2' })]));
});
