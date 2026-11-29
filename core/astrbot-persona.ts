import type { BlobStore, Persona, RoundCaps, SessionDecl, SystemPrefixContext } from 'cortico/core/types.ts';

const NO_MEMORY_BLOBS: BlobStore = {
  put: () => { throw new Error('AstrBot Persona does not support persistent Memory attachments'); },
  get: () => null,
  list: () => [],
};

export interface AstrBotPersonaOptions {
  memoryDir: string;
  rounds?: () => RoundCaps;
}

export class AstrBot implements Persona {
  readonly memoryDir: string;
  readonly blobs = NO_MEMORY_BLOBS;
  private readonly rounds: () => RoundCaps;

  constructor(options: AstrBotPersonaOptions) {
    this.memoryDir = options.memoryDir;
    this.rounds = options.rounds ?? (() => ({ soft: 20, hard: 40 }));
  }

  attach(): void {}

  async systemSegments(_ctx: SystemPrefixContext) {
    return [];
  }

  declareSessions(): SessionDecl[] {
    return [{
      id: 'main',
      label: 'main',
      rounds: this.rounds,
      persistent: true,
      receivesEvents: true,
      tools: () => [],
    }];
  }
}
