import type { Language } from 'cortico/core/language.ts';

const text: Record<Language, { title: string; description: string }> = {
  zh: { title: 'AstrBot', description: '通过 AstrBot 使用桌面端共享对话。' },
  'zh-Hant': { title: 'AstrBot', description: '透過 AstrBot 使用桌面端共用對話。' },
  en: { title: 'AstrBot', description: 'Use the shared desktop conversation through AstrBot.' },
  ja: { title: 'AstrBot', description: 'AstrBot を通じてデスクトップ共通の会話を使用します。' },
  ko: { title: 'AstrBot', description: 'AstrBot을 통해 데스크톱 공용 대화를 사용합니다.' },
  fr: { title: 'AstrBot', description: 'Utilisez la conversation commune du bureau via AstrBot.' },
  de: { title: 'AstrBot', description: 'Verwenden Sie das gemeinsame Desktop-Gespräch über AstrBot.' },
  'es-419': { title: 'AstrBot', description: 'Usa la conversación compartida del escritorio mediante AstrBot.' },
  'pt-BR': { title: 'AstrBot', description: 'Use a conversa compartilhada do desktop pelo AstrBot.' },
  it: { title: 'AstrBot', description: 'Usa la conversazione condivisa del desktop tramite AstrBot.' },
  ru: { title: 'AstrBot', description: 'Используйте общий разговор настольного приложения через AstrBot.' },
};

export const astrbotText = (language: Language) => text[language];
