import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import '../src/style.css';

export const metadata: Metadata = {
  title: '1 курс · Мировые языки и культуры · ДГТУ',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  colorScheme: 'light dark',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="ru"><body>{children}</body></html>;
}
