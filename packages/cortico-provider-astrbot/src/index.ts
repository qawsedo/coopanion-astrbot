import type { ProviderModule, ProviderInstance } from 'cortico/providers/base.ts';
import { BaseProvider } from 'cortico/providers/base.ts';
import { GenerationError, unknownMeters, type GenerateOptions, type Generation, type ProviderAttempt } from 'cortico/core/generation.ts';
import { createResponse, type Request } from 'cortico/protocol/open-responses/index.ts';
import { ASTRBOT_BRIDGE_CLIENT_RESOURCE, AstrBotClient, BridgeError, type DesktopReplyBlock, type MediaHandoff } from './client.ts';
import { astrbotText } from './strings.ts';

export const ASTRBOT = {
  id: 'astrbot',
  title: 'AstrBot',
  description: 'Shared desktop conversation through AstrBot.',
  describe: { protocols: ['astrbot-bridge-v5'], auth: ['api-key'], local: false, input: ['text', 'image'] },
  defaultBaseUrl: 'https://astrbot-desktop.axxdww.top/v1',
  reasoningTiers: [],
  serviceTiers: [],
  localize: (language) => astrbotText(language),
  accepts: (_entry, _spec, mime) => mime.startsWith('image/'),
  normalize: (entry) => ({ ...entry, spec: { ...entry.spec, model: 'astrbot', thinking: entry.spec?.thinking ?? false } }),
  validateEntry: (entry) => {
    let address: URL;
    try { address = new URL(entry.baseUrl); }
    catch { throw new Error('AstrBot bridge URL is invalid'); }
    if (address.protocol !== 'https:' && !(address.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(address.hostname)))
      throw new Error('AstrBot bridge requires HTTPS');
  },
  create(name, entry, host): ProviderInstance {
    const token = entry.secret ? host.secret(entry.secret) : '';
    const media = host.resource?.<MediaHandoff | null>('media-handoff', () => null) ?? null;
    const client = host.resource?.(ASTRBOT_BRIDGE_CLIENT_RESOURCE,
      () => new AstrBotClient(entry.baseUrl, token, fetch, media))
      ?? new AstrBotClient(entry.baseUrl, token, fetch, media);
    return { client: new AstrBotProvider(name, client), listModels: async () => [{ id: 'astrbot', displayName: 'AstrBot' }] };
  },
} satisfies ProviderModule;

function petSayWasRun(request: Request): boolean {
  if (!Array.isArray(request.input)) return false;
  const frame = [...request.input].reverse().find((item) => item.type === 'function_call' && item.name === 'external_event_frame');
  const resultIndex = frame?.type === 'function_call'
    ? request.input.findIndex((item) => item.type === 'function_call_output' && item.call_id === frame.call_id)
    : -1;
  let latestInput = resultIndex;
  if (latestInput < 0) request.input.forEach((item, index) => { if (item.type === 'message' && item.role === 'user') latestInput = index; });
  return latestInput >= 0 && request.input.slice(latestInput + 1).some((item) => item.type === 'function_call' && item.name === 'pet_say');
}

function textOf(blocks: readonly DesktopReplyBlock[]): string {
  return blocks.flatMap((block) => block.type === 'text' ? [block.text] : []).join('');
}

function petSayArguments(blocks: readonly DesktopReplyBlock[]): string {
  const script = textOf(blocks);
  const args = blocks.length > 1 || blocks.some((block) => block.type !== 'text')
    ? { script, content: blocks }
    : { script };
  return JSON.stringify(args);
}

class AstrBotProvider extends BaseProvider {
  constructor(private readonly instance: string, private readonly bridge: AstrBotClient) { super(); }

  async respond(request: Request, options: GenerateOptions = {}): Promise<Generation> {
    const origin = options.origin ?? { instance: this.instance, module: ASTRBOT.id, model: 'astrbot', compatibilityDomain: ASTRBOT.defaultBaseUrl };
    const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(120_000)]) : AbortSignal.timeout(120_000);
    const started = Date.now();
    const attempt: ProviderAttempt = {
      id: crypto.randomUUID(), generationId: crypto.randomUUID(), ordinal: 0, origin: structuredClone(origin),
      startedAt: new Date(started).toISOString(), elapsedMs: 0, requestId: null, responseId: null,
      outcome: 'completed', status: null, serviceTier: null, requestedServiceTier: null,
      purpose: options.diagnostic ? 'diagnostic' : 'generation', meters: unknownMeters(), charges: [],
    };
    try {
      if (options.diagnostic) await this.bridge.health(signal);
      const response = createResponse(`resp_${crypto.randomUUID()}`, request);
      response.status = 'completed';
      response.completed_at = Math.floor(Date.now() / 1000);
      response.model = 'astrbot';
      const speechTool = request.tools?.find((tool) => tool.type === 'function' && tool.name === 'pet_say');
      const speechAlreadyShown = petSayWasRun(request);
      if (options.diagnostic || speechAlreadyShown) response.output = [];
      else {
        const replies = await this.bridge.chat(request, signal);
        response.output = replies === null ? [] : speechTool ? replies.map(({ blocks }) => ({
          type: 'function_call' as const, id: `fc_${crypto.randomUUID()}`, call_id: `call_${crypto.randomUUID()}`,
          name: 'pet_say', arguments: petSayArguments(blocks), status: 'completed' as const,
        })) : replies.map(({ blocks }) => ({
          type: 'message' as const, id: `msg_${crypto.randomUUID()}`, status: 'completed' as const, role: 'assistant' as const,
          content: [{ type: 'output_text' as const, text: textOf(blocks), annotations: [] }],
        }));
      }
      attempt.responseId = response.id;
      attempt.elapsedMs = Date.now() - started;
      return { response, origin, attempts: [attempt] };
    } catch (error) {
      const failure = error instanceof Error ? error.message : String(error);
      const status = error instanceof BridgeError ? error.status : 0;
      attempt.outcome = 'failed';
      attempt.status = status || null;
      attempt.elapsedMs = Date.now() - started;
      throw new GenerationError(failure, [attempt], null, origin, status, '');
    }
  }
}

export const ASTRBOT_PROVIDER = ASTRBOT;
export { ASTRBOT_BRIDGE_CLIENT_RESOURCE, ASTRBOT_BRIDGE_PROTOCOL_VERSION, AstrBotClient, BridgeError, type DesktopReplyBlock } from './client.ts';
export default ASTRBOT;
