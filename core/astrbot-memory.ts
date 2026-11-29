const READ_ROUTES: Readonly<Record<string, string>> = {
  health: 'health',
  overview: 'overview',
  maintenance: 'maintenance',
  memories: 'memories',
  tags: 'tags',
  notes: 'notes',
  note_files: 'notes/files',
  note_file_content: 'notes/file-content',
  profiles: 'profiles',
  traces: 'traces',
};

const PAGE_LABELS: Record<string, string> = {
  zh: 'AstrBot 记忆', en: 'AstrBot memory', 'zh-Hant': 'AstrBot 記憶', ja: 'AstrBot の記憶',
  ko: 'AstrBot 메모리', fr: 'Mémoire AstrBot', de: 'AstrBot-Speicher', 'es-419': 'Memoria de AstrBot',
  'pt-BR': 'Memória do AstrBot', it: 'Memoria AstrBot', ru: 'Память AstrBot',
};

const PAGE_DESCRIPTIONS: Record<string, string> = {
  zh: '查看 AstrBot 中保存的记忆。', en: 'View memories stored in AstrBot.', 'zh-Hant': '查看儲存在 AstrBot 中的記憶。',
  ja: 'AstrBot に保存された記憶を表示します。', ko: 'AstrBot에 저장된 기억을 봅니다.', fr: 'Consultez les mémoires enregistrées dans AstrBot.',
  de: 'In AstrBot gespeicherte Erinnerungen anzeigen.', 'es-419': 'Consulta los recuerdos guardados en AstrBot.',
  'pt-BR': 'Veja as memórias salvas no AstrBot.', it: 'Visualizza i ricordi salvati in AstrBot.',
  ru: 'Просмотр воспоминаний, сохранённых в AstrBot.',
};

export class AstrBotMemoryError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'AstrBotMemoryError';
  }
}

export interface AstrBotMemoryClientOptions {
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export class AstrBotMemoryClient {
  private readonly baseUrl: string;
  private readonly requestFetch: typeof fetch;
  private readonly timeoutMs: number;

  constructor(baseUrl: string, private readonly token: string, options: AstrBotMemoryClientOptions = {}) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.requestFetch = options.fetch ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 10_000;
  }

  async read<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const route = READ_ROUTES[method];
    if (!route && method !== 'profile') throw new AstrBotMemoryError('unsupported_read');
    if (!this.token) throw new AstrBotMemoryError('not_configured');

    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value === undefined || value === null || value === '') continue;
      query.set(key, String(value));
    }
    let path = route;
    if (method === 'profile') {
      const id = params.profile_id;
      if (typeof id !== 'string' || id === '') throw new AstrBotMemoryError('invalid_request');
      path = `profiles/${encodeURIComponent(id)}`;
      query.delete('profile_id');
    }
    const suffix = query.size ? `?${query}` : '';

    let response: Response;
    try {
      response = await this.requestFetch(`${this.baseUrl}/${path}${suffix}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${this.token}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'TimeoutError') throw new AstrBotMemoryError('timeout');
      if (error instanceof Error && error.name === 'AbortError') throw new AstrBotMemoryError('timeout');
      throw new AstrBotMemoryError('unavailable');
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new AstrBotMemoryError('invalid_response');
    }
    if (!response.ok) {
      const code = (body as { error?: { code?: unknown } } | null)?.error?.code;
      throw new AstrBotMemoryError(typeof code === 'string' && /^[a-z_]+$/.test(code) ? code : `http_${response.status}`);
    }
    return body as T;
  }
}

export function createAstrBotMemoryPage(readSecret: () => string, language: string) {
  return {
    id: 'memory:astrbot',
    kind: 'memory' as const,
    label: PAGE_LABELS[language] ?? PAGE_LABELS.en,
    panels: [{
      id: 'dashboard',
      title: PAGE_LABELS[language] ?? PAGE_LABELS.en,
      description: PAGE_DESCRIPTIONS[language] ?? PAGE_DESCRIPTIONS.en,
    }],
    invoke: async (panel: string, method: string, args: unknown[]): Promise<unknown> => {
      if (panel !== 'dashboard' || (method !== 'profile' && !(method in READ_ROUTES))) {
        return { status: 'error', code: 'unsupported_read' };
      }
      if (args.length > 1) return { status: 'error', code: 'invalid_request' };
      const params = args[0] ?? {};
      if (!params || typeof params !== 'object' || Array.isArray(params)) return { status: 'error', code: 'invalid_request' };
      const values = params as Record<string, unknown>;
      if (values.limit !== undefined && (!Number.isInteger(values.limit) || Number(values.limit) < 1 || Number(values.limit) > 100)) {
        return { status: 'error', code: 'invalid_request' };
      }
      if (values.cursor !== undefined && values.cursor !== null && (typeof values.cursor !== 'string' || values.cursor.length > 2048)) {
        return { status: 'error', code: 'invalid_request' };
      }
      const token = readSecret();
      if (!token) return { status: 'not_configured' };
      try {
        return await new AstrBotMemoryClient('https://astrbot-desktop.axxdww.top/memory/v1', token).read(method, values);
      } catch (error) {
        return { status: 'error', code: error instanceof AstrBotMemoryError ? error.code : 'unavailable' };
      }
    },
  };
}
