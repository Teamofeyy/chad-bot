import type { CSSProperties } from 'react';

const icons = {
  books: 'books', compass: 'compass', upload: 'upload-simple',
  search: 'magnifying-glass', close: 'x', back: 'arrow-left', next: 'caret-right',
  download: 'download-simple', read: 'book-open', plus: 'plus', people: 'users',
  zoomIn: 'magnifying-glass-plus', zoomOut: 'magnifying-glass-minus', view: 'eye',
} as const;

export function Icon({ name }: { name: keyof typeof icons }) {
  return <span className="icon" aria-hidden="true"
    style={{ '--icon-image': `url(/assets/${icons[name]}-regular.svg)` } as CSSProperties} />;
}
