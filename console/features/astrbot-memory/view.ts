import type { WebUiPanelContext } from 'cortico/web/shared/client-panel.ts';
import { memoryText } from './strings.ts';
import './astrbot-memory.css';

type Section = 'overview' | 'memories' | 'tags' | 'notes' | 'profiles' | 'traces';
type PageResult = { items?: Record<string, unknown>[]; total?: number | null; nextCursor?: string | null };

const sections: Section[] = ['overview', 'memories', 'tags', 'notes', 'profiles', 'traces'];
const labels: Record<Section, keyof ReturnType<typeof memoryText>> = {
  overview: 'overview', memories: 'memories', tags: 'tags', notes: 'notes', profiles: 'profiles', traces: 'traces',
};

export function mountAstrBotMemory(ctx: WebUiPanelContext): void {
  const t = memoryText(ctx.language);
  const doc = ctx.root.ownerDocument;
  const root = doc.createElement('section');
  root.className = 'astrbot-memory';
  const heading = doc.createElement('header');
  heading.className = 'astrbot-memory-head';
  const title = doc.createElement('h2');
  title.textContent = t.title;
  const refresh = doc.createElement('button');
  refresh.type = 'button';
  refresh.textContent = t.refresh;
  heading.append(title, refresh);
  const tabs = doc.createElement('nav');
  tabs.className = 'astrbot-memory-tabs';
  tabs.setAttribute('aria-label', t.title);
  const status = doc.createElement('p');
  status.className = 'astrbot-memory-status';
  status.setAttribute('role', 'status');
  const body = doc.createElement('div');
  body.className = 'astrbot-memory-body';
  root.append(heading, tabs, status, body);
  ctx.root.append(root);

  let section: Section = 'overview';
  let cursor: string | null = null;
  let query = '';
  let selectedPath = '';

  const showError = (code: string) => {
    const key = ({
      not_configured: 'notConfigured', unauthorized: 'unauthorized', plugin_unavailable: 'pluginUnavailable',
      service_unavailable: 'serviceUnavailable', unavailable: 'unavailable', timeout: 'timeout',
      invalid_request: 'invalidRequest',
    } as const)[code as 'not_configured'] ?? 'unavailable';
    status.textContent = t[key];
  };

  const invoke = async <T,>(method: string, params?: Record<string, unknown>): Promise<T | null> => {
    status.textContent = t.loading;
    try {
      const result = await ctx.invoke<T>(method, params ? [params] : []);
      const state = result as { status?: string; code?: string } | null;
      if (state?.status === 'not_configured') {
        showError('not_configured');
        return null;
      }
      if (state?.status === 'error') {
        showError(state.code ?? 'unavailable');
        return null;
      }
      status.textContent = '';
      return result;
    } catch {
      showError('unavailable');
      return null;
    }
  };

  const element = (tag: string, className = '', text = '') => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  };

  const field = (name: string, value: unknown) => {
    const row = element('div', 'astrbot-memory-field');
    row.append(element('dt', '', name), element('dd', '', value == null ? '' : String(value)));
    return row;
  };

  const drawOverview = async () => {
    const [overview, maintenance] = await Promise.all([
      invoke<Record<string, unknown>>('overview'), invoke<Record<string, unknown>>('maintenance'),
    ]);
    if (!overview) return;
    body.replaceChildren();
    const stats = element('dl', 'astrbot-memory-stats');
    stats.append(
      field(t.memoryCount, overview.memory_count),
      field(t.tagCount, overview.global_tag_count),
      field(t.noteCount, overview.note_index_count),
    );
    body.append(stats);
    const providers = element('dl', 'astrbot-memory-meta');
    providers.append(
      field(t.memoryScopes, Array.isArray(overview.scopes) ? overview.scopes.join(', ') : ''),
      field(t.embeddingProvider, overview.provider_id),
      field(t.llmProvider, overview.llm_provider_id),
      field(t.providersAvailable, overview.has_providers ? t.yes : t.no),
    );
    body.append(providers);
    if (maintenance) {
      const details = element('section', 'astrbot-memory-section');
      details.append(element('h3', '', t.maintenance));
      const pre = element('pre', 'astrbot-memory-json', JSON.stringify(maintenance.state ?? {}, null, 2));
      details.append(pre, element('h4', '', t.backups));
      const backups = element('div', 'astrbot-memory-list');
      const items = Array.isArray(maintenance.backups) ? maintenance.backups as Record<string, unknown>[] : [];
      if (!items.length) backups.append(element('p', 'astrbot-memory-empty', t.empty));
      for (const backup of items) {
        const row = element('article', 'astrbot-memory-row astrbot-memory-backup');
        row.append(element('h5', '', String(backup.name ?? '')));
        const meta = element('dl', 'astrbot-memory-meta');
        meta.append(
          field(t.backupSize, `${new Intl.NumberFormat(ctx.language).format(Number(backup.size) || 0)} B`),
          field(t.backupModified, new Date(Number(backup.modified_at) * 1000).toLocaleString(ctx.language)),
        );
        row.append(meta);
        backups.append(row);
      }
      details.append(backups);
      body.append(details);
    }
  };

  const drawList = async (method: string, render: (item: Record<string, unknown>) => HTMLElement) => {
    const page = await invoke<PageResult>(method, { limit: 20, cursor, keyword: query });
    if (!page) return;
    body.replaceChildren();
    const list = element('div', 'astrbot-memory-list');
    for (const item of page.items ?? []) list.append(render(item));
    if (!list.childElementCount) list.append(element('p', 'astrbot-memory-empty', t.empty));
    body.append(list);
    const footer = element('footer', 'astrbot-memory-pager');
    footer.append(element('span', '', page.total == null ? '' : String(page.total)));
    if (page.nextCursor) {
      const next = element('button', '', t.next) as HTMLButtonElement;
      next.type = 'button';
      next.addEventListener('click', () => { cursor = page.nextCursor ?? null; void draw(); }, { signal: ctx.signal });
      footer.append(next);
    }
    body.append(footer);
  };

  const drawMemories = () => drawList('memories', (item) => {
    const article = element('article', 'astrbot-memory-row');
    article.append(element('h3', '', String(item.judgment ?? '')));
    article.append(element('p', 'astrbot-memory-copy', String(item.reasoning ?? '')));
    const meta = element('dl', 'astrbot-memory-meta');
    meta.append(field(t.scope, item.memory_scope), field(t.strength, item.strength), field(t.created, item.created_at), field(t.updated, item.updated_at));
    article.append(meta);
    if (Array.isArray(item.tags)) article.append(element('p', 'astrbot-memory-tags', item.tags.join(', ')));
    return article;
  });

  const drawTags = () => drawList('tags', (item) => {
    const row = element('article', 'astrbot-memory-row astrbot-memory-tag');
    row.append(element('strong', '', String(item.name ?? '')));
    row.append(element('span', '', String(item.memory_refs ?? 0)));
    return row;
  });

  const drawNotes = async () => {
    if (selectedPath) {
      const result = await invoke<{ content?: string; path?: string }>('note_file_content', { path: selectedPath });
      if (!result) return;
      body.replaceChildren();
      const back = element('button', '', t.back) as HTMLButtonElement;
      back.type = 'button';
      back.addEventListener('click', () => { selectedPath = ''; void drawNotes(); }, { signal: ctx.signal });
      body.append(back, element('h3', '', result.path ?? selectedPath), element('pre', 'astrbot-memory-content', result.content ?? ''));
      return;
    }
    await drawList('notes', (item) => {
      const row = element('article', 'astrbot-memory-row astrbot-memory-note');
      row.append(element('strong', '', String(item.title ?? item.path ?? '')));
      row.append(element('span', '', String(item.path ?? '')));
      const open = element('button', '', t.open) as HTMLButtonElement;
      open.type = 'button';
      open.addEventListener('click', () => { selectedPath = String(item.path ?? ''); void drawNotes(); }, { signal: ctx.signal });
      row.append(open);
      return row;
    });
  };

  const drawProfiles = () => drawList('profiles', (item) => {
    const row = element('article', 'astrbot-memory-row astrbot-memory-note');
    row.append(element('strong', '', String(item.user_id ?? '')));
    row.append(element('span', '', `${item.memory_count ?? 0}`));
    const open = element('button', '', t.open) as HTMLButtonElement;
    open.type = 'button';
    open.addEventListener('click', async () => {
      const profile = await invoke<Record<string, unknown>>('profile', { profile_id: String(item.user_id ?? '') });
      if (!profile) return;
      body.replaceChildren(element('h3', '', `${t.userId}: ${profile.user_id ?? ''}`));
      for (const memory of (profile.memories as Record<string, unknown>[] | undefined) ?? []) {
        const article = element('article', 'astrbot-memory-row');
        article.append(element('h4', '', String(memory.judgment ?? '')));
        article.append(element('p', 'astrbot-memory-copy', String(memory.reasoning ?? '')));
        body.append(article);
      }
    }, { signal: ctx.signal });
    row.append(open);
    return row;
  });

  const drawTraces = () => drawList('traces', (item) => {
    const article = element('article', 'astrbot-memory-row');
    article.append(element('h3', '', `${item.type ?? ''} · ${item.time ?? item.timestamp ?? ''}`));
    article.append(element('pre', 'astrbot-memory-json', JSON.stringify(item, null, 2)));
    return article;
  });

  const draw = async () => {
    if (section === 'overview') return drawOverview();
    if (section === 'memories') return drawMemories();
    if (section === 'tags') return drawTags();
    if (section === 'notes') return drawNotes();
    if (section === 'profiles') return drawProfiles();
    return drawTraces();
  };

  const drawTabs = () => {
    tabs.replaceChildren();
    for (const item of sections) {
      const button = element('button', '', t[labels[item]]) as HTMLButtonElement;
      button.type = 'button';
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-selected', String(section === item));
      button.addEventListener('click', () => {
        section = item;
        cursor = null;
        selectedPath = '';
        drawTabs();
        void draw();
      }, { signal: ctx.signal });
      tabs.append(button);
    }
  };

  const searchForm = element('form', 'astrbot-memory-search') as HTMLFormElement;
  const searchInput = element('input') as HTMLInputElement;
  searchInput.type = 'search';
  searchInput.placeholder = t.keyword;
  searchInput.setAttribute('aria-label', t.keyword);
  const searchButton = element('button', '', t.search) as HTMLButtonElement;
  searchButton.type = 'submit';
  searchForm.append(searchInput, searchButton);
  heading.after(searchForm);
  searchForm.addEventListener('submit', (event) => {
    event.preventDefault();
    query = searchInput.value.trim();
    cursor = null;
    void draw();
  }, { signal: ctx.signal });
  refresh.addEventListener('click', () => { cursor = null; void draw(); }, { signal: ctx.signal });
  drawTabs();
  void draw();
}
