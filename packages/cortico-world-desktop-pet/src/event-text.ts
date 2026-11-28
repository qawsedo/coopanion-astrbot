const EVENT_MARKERS = /\[(typed|voice|touch)\]/gi;

export function escapeDesktopMessage(text: string): string {
  return text.replace(EVENT_MARKERS, '\\[$1]');
}
