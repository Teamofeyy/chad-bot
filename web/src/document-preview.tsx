import { useEffect, useState } from 'react';
import { ApiError, api } from './api';
import { Icon } from './icon';
import type { FileCard } from './types';

type Fragment = { status: 'loading' } | { status: 'failed'; message: string; retry: boolean }
  | { status: 'ready'; content: string };

export function DocumentPreview({ file, admin = false }: { file: FileCard; admin?: boolean }) {
  const [secondPage, setSecondPage] = useState(false);
  const pdf = file.format === 'PDF';
  return <section className="document-preview" aria-label="Предпросмотр">
    <PreviewFragment file={file} admin={admin} page={pdf ? 1 : undefined} />
    {pdf && <button className="button secondary" aria-expanded={secondPage}
      onClick={() => setSecondPage(!secondPage)}>{secondPage ? 'Свернуть страницу 2' : 'Показать страницу 2'}</button>}
    {secondPage && <PreviewFragment file={file} admin={admin} page={2} />}
  </section>;
}

function PreviewFragment({ file, admin, page }: { file: FileCard; admin: boolean; page?: number }) {
  const [state, setState] = useState<Fragment>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [zoomed, setZoomed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams();
    if (admin) query.set('admin', 'true');
    if (page) query.set('page', String(page));
    let url: string | undefined;
    async function load() {
      try {
        const response = await api(`/materials/${file.id}/preview?${query}`, { signal: controller.signal });
        const fragment = page ? await response.blob() : await response.text();
        if (controller.signal.aborted) return;
        const content = typeof fragment === 'string' ? fragment : (url = URL.createObjectURL(fragment));
        setState({ status: 'ready', content });
      } catch (error) {
        if (controller.signal.aborted) return;
        const unavailable = error instanceof ApiError && (error.status === 404 || error.status === 422);
        setState({
          status: 'failed',
          message: unavailable ? error.message : 'Не удалось загрузить фрагмент.',
          retry: !unavailable,
        });
      }
    }
    void load();
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [file.id, admin, page, attempt]);

  const title = page ? `Страница ${page}` : 'Начало документа';
  return <section className="panel preview-fragment">
    <div className="preview-toolbar">
      <h2>{title}</h2>
      {page && state.status === 'ready' && <button className="button secondary" aria-pressed={zoomed}
        onClick={() => setZoomed(!zoomed)}>
        <Icon name={zoomed ? 'zoomOut' : 'zoomIn'} />{zoomed ? 'Уменьшить' : 'Увеличить'}
      </button>}
    </div>
    {state.status === 'loading' && <p className="loading" role="status">Загружаем фрагмент…</p>}
    {state.status === 'failed' && <div className="preview-error">
      <p className="field-error" role="alert">{state.message}</p>
      {state.retry && <button className="button secondary" onClick={() => {
        setState({ status: 'loading' });
        setAttempt((current) => current + 1);
      }}>Повторить</button>}
    </div>}
    {state.status === 'ready' && (page
      ? <div className="preview-image" data-zoomed={zoomed} role="region" aria-label={`Изображение · ${title.toLowerCase()}`}
        tabIndex={zoomed ? 0 : undefined}><img src={state.content} alt={`${title} файла «${file.filename}»`} /></div>
      : <article className="reader">{state.content.split(/\r?\n\s*\r?\n/).map((text, index) => <p key={index}>{text}</p>)}</article>)}
  </section>;
}
