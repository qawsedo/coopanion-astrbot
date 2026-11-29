import type { WebUiClientBundle } from 'cortico/web/shared/client-panel.ts';
import { mountAstrBotMemory } from './view.ts';

const bundle: WebUiClientBundle = {
  panels: {
    dashboard: {
      mount(ctx) {
        mountAstrBotMemory(ctx);
      },
    },
  },
};

export default bundle;
