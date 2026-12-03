export interface Chapter {
  title: string;
  path: string;
  fragment?: string;
}

export interface Book {
  id: string;
  title: string;
  chapters: Chapter[];
  contents: Chapter[];
}

export interface Position {
  chapter: number;
  block: number;
  offset: number;
  fragment?: string;
}

export const defaults = {
  continuous: true, clean: true, wheelPaging: false, automatic: false,
  interval: 12, idle: 0, launch: 'restore', font: 'system', size: 20,
  line: 1.35, gap: 0.15, ink: '#e8dbc4', paper: '#211e1a', opacity: 1,
  previous: 'Ctrl+Alt+Left', next: 'Ctrl+Alt+Right', toggle: 'Ctrl+Alt+X'
};

export type Settings = typeof defaults;
export type Action = 'previous' | 'next' | 'toggle';
export type View = 'shelf' | 'reader' | 'contents' | 'settings';

export function startupView(hasBook: boolean, launch: string, visible: View[], last?: View): View | undefined {
  if (hasBook && (launch === 'show' || (launch === 'restore' && visible.includes('reader')))) return 'reader';
  const available = visible.filter(view => view !== 'reader' && (hasBook || view !== 'contents'));
  if (last && available.includes(last)) return last;
  return (['settings', 'contents', 'shelf'] as const).find(view => available.includes(view)) ??
    (hasBook ? undefined : 'shelf');
}
