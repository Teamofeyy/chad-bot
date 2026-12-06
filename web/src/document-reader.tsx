'use client';

import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { PDFDocumentLoadingTask } from 'pdfjs-dist';
import type { EventBus, PDFViewer } from 'pdfjs-dist/types/web/pdf_viewer.component';
import { getTelegram, localPreview } from './api';
import { Icon } from './icon';
import type { FileCard } from './types';
import 'pdfjs-dist/legacy/web/pdf_viewer.css';

type View = { status: 'loading' | 'failed' } | { status: 'ready'; pages: number };

export async function loadReader() {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  // The legacy viewer reads the global installed by the core module.
  const viewer = await import('pdfjs-dist/legacy/web/pdf_viewer.mjs');
  return { pdfjs, viewer };
}

export function DocumentReader({ file, admin = false }: { file: FileCard; admin?: boolean }) {
  const [view, setView] = useState<View>({ status: 'loading' });
  const [page, setPage] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const [attempt, setAttempt] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const pagesRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<PDFViewer | null>(null);
  const busRef = useRef<EventBus | null>(null);
  const [search, setSearch] = useState('');
  const [searchable, setSearchable] = useState(false);
  const [matches, setMatches] = useState('');

  useEffect(() => {
    let active = true;
    let loading: PDFDocumentLoadingTask | undefined;
    let viewer: PDFViewer | undefined;
    let resize: ResizeObserver | undefined;
    let objectUrl: string | undefined;
    async function open() {
      try {
        const { pdfjs, viewer: { EventBus, FindState, PDFViewer, PDFLinkService, PDFFindController } } = await loadReader();
        const container = containerRef.current;
        const pages = pagesRef.current;
        if (!active || !container || !pages) return;
        const asset = `/pdfjs/${pdfjs.version}/`;
        pdfjs.GlobalWorkerOptions.workerSrc = `${asset}pdf.worker.mjs`;
        const eventBus = new EventBus();
        const links = new PDFLinkService({ eventBus });
        links.externalLinkEnabled = false;
        const finder = new PDFFindController({ linkService: links, eventBus });
        viewer = new PDFViewer({
          container, viewer: pages, eventBus, linkService: links, findController: finder,
          annotationMode: pdfjs.AnnotationMode.ENABLE,
        });
        links.setViewer(viewer);
        const url = localPreview
          ? await (await import('./preview')).documentSource(file.id, admin)
          : `/api/materials/${file.id}/document${admin ? '?admin=true' : ''}`;
        if (url.startsWith('blob:')) objectUrl = url;
        if (!active) {
          if (objectUrl) URL.revokeObjectURL(objectUrl);
          return;
        }
        const initData = localPreview ? undefined : getTelegram()?.initData;
        loading = pdfjs.getDocument({
          url,
          httpHeaders: initData ? { Authorization: `tma ${initData}` } : undefined,
          cMapUrl: `${asset}cmaps/`,
          standardFontDataUrl: `${asset}standard_fonts/`,
          wasmUrl: `${asset}wasm/`,
          iccUrl: `${asset}iccs/`,
          enableXfa: false,
          disableStream: true,
          disableAutoFetch: true,
        });
        const document = await loading.promise;
        if (!active) return;
        viewerRef.current = viewer;
        busRef.current = eventBus;
        eventBus.on('pagesinit', () => {
          if (!active || !viewer) return;
          viewer.currentScaleValue = 'page-width';
          setView({ status: 'ready', pages: document.numPages });
        });
        eventBus.on('pagechanging', ({ pageNumber }: { pageNumber: number }) => {
          if (!active) return;
          setPage(pageNumber);
          setPageInput(String(pageNumber));
        });
        eventBus.on('updatefindmatchescount', ({ matchesCount }: { matchesCount: { current: number; total: number } }) => {
          if (active && matchesCount.total > 0) setMatches(`${matchesCount.current} из ${matchesCount.total}`);
        });
        eventBus.on('updatefindcontrolstate', ({ state }: { state: number }) => {
          if (active && state === FindState.NOT_FOUND) setMatches('Совпадений нет');
        });
        links.setDocument(document);
        viewer.setDocument(document);
        resize = new ResizeObserver(() => {
          if (viewer?.currentScaleValue === 'page-width') viewer.currentScaleValue = 'page-width';
        });
        resize.observe(container);
      } catch {
        if (active) setView({ status: 'failed' });
      }
    }
    void open();
    return () => {
      active = false;
      resize?.disconnect();
      viewer?.setDocument(null);
      void loading?.destroy().catch(() => {});
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      viewerRef.current = null;
      busRef.current = null;
    };
  }, [file.id, admin, attempt]);

  function goto(nextPage: number) {
    if (view.status === 'ready' && viewerRef.current && Number.isInteger(nextPage)
      && nextPage >= 1 && nextPage <= view.pages) {
      viewerRef.current.currentPageNumber = nextPage;
    } else {
      setPageInput(String(page));
    }
  }

  function find(event: FormEvent) {
    event.preventDefault();
    if (!search.trim()) return;
    busRef.current?.dispatch('find', {
      source: null, type: 'again', query: search.trim(), caseSensitive: false,
      entireWord: false, highlightAll: true, findPrevious: false, matchDiacritics: false,
    });
  }

  const unit = file.format === 'PPTX' ? 'Слайд' : 'Страница';
  return <section className="full-reader" aria-label="Читалка">
    {view.status === 'loading' && <p className="notice loading" role="status">
      {file.format === 'PDF' ? 'Открываем PDF…' : 'Готовим страницы для просмотра…'}
    </p>}
    {view.status === 'failed' && <div className="notice notice-error">
      <p role="alert">Документ не открылся. Можно скачать оригинал.</p>
      <button className="button secondary" onClick={() => {
        setView({ status: 'loading' });
        setAttempt((current) => current + 1);
      }}>Повторить</button>
    </div>}
    {view.status === 'ready' && <>
      <div className="reader-controls">
        <button type="button" className="button secondary reader-control" aria-label="Назад на одну страницу"
          disabled={page === 1} onClick={() => goto(page - 1)}><Icon name="back" /></button>
        <form className="reader-page" onSubmit={(event) => { event.preventDefault(); goto(Number(pageInput)); }}>
          <input type="text" inputMode="numeric" aria-label={unit} value={pageInput} onChange={(event) => setPageInput(event.target.value)} />
          <span aria-label={`Всего ${view.pages}`}>/ {view.pages}</span>
        </form>
        <button type="button" className="button secondary reader-control" aria-label="Вперёд на одну страницу"
          disabled={page === view.pages} onClick={() => goto(page + 1)}><Icon name="next" /></button>
        <button type="button" className="button secondary reader-control" aria-label="Уменьшить"
          onClick={() => viewerRef.current?.decreaseScale()}><Icon name="zoomOut" /></button>
        <button type="button" className="button secondary reader-control" aria-label="Увеличить"
          onClick={() => viewerRef.current?.increaseScale()}><Icon name="zoomIn" /></button>
        <button type="button" className="button secondary reader-control" aria-label="Поиск по документу" aria-expanded={searchable}
          onClick={() => setSearchable(!searchable)}><Icon name="search" /></button>
      </div>
      {searchable && <>
        <form className="reader-search" onSubmit={find}>
          <input type="search" aria-label="Текст для поиска" placeholder="Текст в документе"
            value={search} onChange={(event) => { setSearch(event.target.value); setMatches(''); }} />
          <button className="button secondary" type="submit">Найти</button>
        </form>
        {matches && <p className="meta" role="status">{matches}</p>}
      </>}
    </>}
    <div className="reader-frame" data-ready={view.status === 'ready'}>
      <div className="reader-viewport" ref={containerRef} tabIndex={view.status === 'ready' ? 0 : -1}
        aria-label="Страницы документа"><div className="pdfViewer" ref={pagesRef} /></div>
    </div>
  </section>;
}
