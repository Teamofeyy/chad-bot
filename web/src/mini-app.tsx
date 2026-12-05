'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ApiError, api, errorMessage, getTelegram, json, loadTelegram, localPreview, openExternal, upload } from './api';
import { searchCatalog } from './catalog-search';
import { guide } from './guide';
import type { AdminMembers, AppConfig, AppProfile, Field, FileCard, GuideCard, GuideLink, Subject as CatalogSubject } from './types';

const tabs = [
  ['catalog', 'Материалы', 'books'], ['guide', 'Новичкам', 'compass'], ['offer', 'Предложить', 'upload'],
] as const;

type Screen =
  | { name: 'catalog' | 'guide' | 'sent' | 'admin' | 'publish' | 'members' }
  | { name: 'offer'; subject?: string }
  | { name: 'subject'; subject: CatalogSubject }
  | { name: 'topic'; file: FileCard; target?: string }
  | { name: 'read'; file: FileCard }
  | { name: 'guideDetail'; item: GuideCard }
  | { name: 'proposal'; id: string };

type Navigate = (screen: Screen, replace?: boolean) => void;
type LoadState<T> = { status: 'loading' } | { status: 'failed'; error: string } | { status: 'ready'; data: T };
const screenRoot: Screen = { name: 'catalog' };

export default function MiniApp() {
  const [config, setConfig] = useState<AppConfig>({ maxUploadBytes: 150_000_000 });
  const [{ isAdmin, canManageAdmins }, setProfile] = useState<AppProfile>({ isAdmin: false, canManageAdmins: false });
  const [auth, setAuth] = useState<'waiting' | 'outside' | 'failed' | 'ready'>('waiting');
  const [subjects, setSubjects] = useState<CatalogSubject[]>([]);
  const [materials, setMaterials] = useState<FileCard[]>([]);
  const [catalog, setCatalog] = useState<'waiting' | 'failed' | 'ready'>('waiting');
  const [stack, setStack] = useState<Screen[]>([screenRoot]);
  const [search, setSearch] = useState('');
  const scroll = useRef(new WeakMap<Screen, number>());
  const active = stack.at(-1) ?? screenRoot;
  const parent = stack.at(-2);
  const canRestoreScroll = auth === 'ready' && (active.name !== 'catalog' || catalog === 'ready');

  const loadConfig = useCallback(() => {
    json<AppConfig>('/config').then(setConfig).catch(() => {});
  }, []);

  const loadCatalog = useCallback(async () => {
    setCatalog('waiting');
    try {
      const [nextSubjects, nextFiles] = await Promise.all([json<CatalogSubject[]>('/subjects'), json<FileCard[]>('/materials')]);
      setSubjects(nextSubjects);
      setMaterials(nextFiles);
      setCatalog('ready');
    } catch (error) {
      setCatalog('failed');
      if (error instanceof ApiError && error.status === 401) setAuth('outside');
    }
  }, []);

  const signIn = useCallback(async () => {
    setAuth('waiting');
    try {
      const profile = await json<AppProfile>('/me');
      setProfile(profile);
      setAuth('ready');
      const initialProposal = new URLSearchParams(window.location.search).get('proposal');
      if (initialProposal && profile.isAdmin) setStack([screenRoot, { name: 'proposal', id: initialProposal }]);
      await loadCatalog();
    } catch (error) {
      setAuth(error instanceof ApiError && error.status === 401 ? 'outside' : 'failed');
    }
  }, [loadCatalog]);

  useEffect(() => {
    let mounted = true;
    let keyboardFrame = 0;
    const root = document.documentElement;
    const viewport = window.visualViewport;
    const updateInsets = () => {
      const telegram = getTelegram();
      for (const edge of ['top', 'bottom', 'left', 'right'] as const) {
        const inset = (telegram?.safeAreaInset?.[edge] || 0) + (telegram?.contentSafeAreaInset?.[edge] || 0);
        root.style.setProperty(`--safe-${edge}`, `${inset}px`);
      }
    };
    const updateTheme = () => {
      const telegram = getTelegram();
      if (telegram?.initData && telegram.colorScheme) root.dataset.theme = telegram.colorScheme;
    };
    const updateKeyboard = () => {
      cancelAnimationFrame(keyboardFrame);
      keyboardFrame = requestAnimationFrame(() => {
        const telegram = getTelegram();
        const visibleHeight = viewport ? viewport.height * viewport.scale : window.innerHeight;
        const telegramReduction = (telegram?.viewportStableHeight ?? 0) - (telegram?.viewportHeight ?? 0);
        const editing = document.activeElement?.matches('input[type="search"], input[type="text"]');
        root.toggleAttribute('data-keyboard', Boolean(editing && Math.max(window.innerHeight - visibleHeight, telegramReduction) > 100));
      });
    };
    viewport?.addEventListener('resize', updateKeyboard);
    document.addEventListener('focusin', updateKeyboard);
    document.addEventListener('focusout', updateKeyboard);
    loadConfig();
    void loadTelegram().then((telegram) => {
      if (!mounted) return;
      telegram?.ready();
      telegram?.expand();
      updateInsets();
      updateTheme();
      telegram?.onEvent?.('safeAreaChanged', updateInsets);
      telegram?.onEvent?.('contentSafeAreaChanged', updateInsets);
      telegram?.onEvent?.('themeChanged', updateTheme);
      telegram?.onEvent?.('viewportChanged', updateKeyboard);
      if (localPreview || telegram?.initData) void signIn();
      else setAuth('outside');
    });
    return () => {
      mounted = false;
      const telegram = getTelegram();
      telegram?.offEvent?.('safeAreaChanged', updateInsets);
      telegram?.offEvent?.('contentSafeAreaChanged', updateInsets);
      telegram?.offEvent?.('themeChanged', updateTheme);
      telegram?.offEvent?.('viewportChanged', updateKeyboard);
      viewport?.removeEventListener('resize', updateKeyboard);
      document.removeEventListener('focusin', updateKeyboard);
      document.removeEventListener('focusout', updateKeyboard);
      cancelAnimationFrame(keyboardFrame);
      delete root.dataset.theme;
      root.removeAttribute('data-keyboard');
    };
  }, [loadConfig, signIn]);

  const back = useCallback(() => {
    setStack((current) => current.length > 1 ? current.slice(0, -1) : [screenRoot]);
  }, []);

  useEffect(() => {
    const button = getTelegram()?.BackButton;
    if (!parent || !button) return;
    button.onClick(back);
    button.show();
    return () => { button.offClick(back); button.hide(); };
  }, [parent, back]);

  useLayoutEffect(() => {
    if (!canRestoreScroll) return;
    const position = scroll.current.get(active);
    const target = active.name === 'topic' && active.target && position === undefined
      ? document.getElementById(`file-${active.target}`) : null;
    if (target) {
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'nearest' });
    } else {
      document.querySelector<HTMLElement>('#content h1')?.focus({ preventScroll: true });
      window.scrollTo(0, position ?? 0);
    }
  }, [active, canRestoreScroll]);

  function navigate(next: Screen, replace = false) {
    if (replace && stack.length === 1 && active.name === next.name) return;
    scroll.current.set(active, window.scrollY);
    setStack((current) => replace ? [next] : [...current, next]);
  }

  if (auth === 'outside') return <main className="gate">
    <Brand />
    <h1>Открой приложение через Telegram</h1>
    {config.botUrl ? <a className="button primary" href={config.botUrl}>Открыть бота</a> : <button className="button secondary" onClick={loadConfig}>Загрузить ссылку на бота</button>}
  </main>;

  if (auth !== 'ready') return <main className="gate">
    <Brand />
    {auth === 'waiting' ? <Loading /> : <Retry action={signIn} text="Не удалось открыть приложение." />}
  </main>;

  const selectedTab = stack[0].name;
  const formProps = { subjects, maxBytes: config.maxUploadBytes, retry: loadCatalog, loading: catalog === 'waiting' };
  const inAdmin = active.name === 'admin' || active.name === 'publish' || active.name === 'proposal' || active.name === 'members';
  return <>
    <header className="top">
      <div className="shell top-inner">
        <Brand />
        {isAdmin && !inAdmin && <button className="button secondary" onClick={() => navigate({ name: 'admin' })}>Админка</button>}
      </div>
    </header>
    <main className="shell content" id="content">
      {parent && <button className="back" onClick={back}>
        <Icon name="back" />{parent.name === 'catalog' ? search.trim() ? 'К результатам' : 'К материалам'
          : parent.name === 'subject' ? 'К темам' : parent.name === 'topic' ? 'К теме'
          : parent.name === 'guide' ? 'К справочнику' : parent.name === 'admin' ? active.name === 'members' ? 'К админке' : 'К списку материалов' : 'Назад'}
      </button>}
      {active.name === 'catalog' && <>
        <div className="catalog-header">
          <Heading title="Материалы" subtitle="Лекции, конспекты и учебники" />
          <SearchBox search={search} setSearch={setSearch} />
        </div>
        {catalog === 'waiting' ? <Loading text="Загружаем материалы…" /> : catalog === 'failed' ? <Retry action={loadCatalog} /> :
          <Catalog subjects={subjects} materials={materials} search={search} setSearch={setSearch} navigate={navigate} />}
      </>}
      {active.name === 'subject' && <Subject screen={active} materials={materials} navigate={navigate} />}
      {active.name === 'topic' && <Topic screen={active} materials={materials} navigate={navigate} />}
      {active.name === 'read' && <Reader file={active.file} />}
      {active.name === 'guide' && <>
        <Heading title="Новичкам" />
        <div className="guide-highlights">{guide.slice(0, 2).map((item, index) => <Row key={item.title} featured
          icon={index === 0 ? 'calendar' : 'compass'} tone={index === 0 ? 'blue' : 'gold'} title={item.title}
          detail={item.subtitle} action={() => navigate({ name: 'guideDetail', item })} />)}</div>
        <div className="stack-list">{guide.slice(2).map((item) => <Row key={item.title} icon="compass" title={item.title}
          detail={item.subtitle} action={() => navigate({ name: 'guideDetail', item })} />)}</div>
      </>}
      {active.name === 'guideDetail' && <GuideDetail item={active.item} />}
      {active.name === 'offer' && <>
        <Heading title="Предложить файл" subtitle="После проверки файл появится в каталоге." />
        <FileForm key="proposal-upload" {...formProps} preset={active.subject} onDone={() => navigate({ name: 'sent' }, true)} />
      </>}
      {active.name === 'sent' && <div className="notice success" role="status">
        <Heading title={localPreview ? 'Форма проверена' : 'Файл отправлен'}
          subtitle={localPreview ? 'Тестовый файл остался в браузере.' : 'Администратор получил предложение в Telegram.'} />
        <button className="button primary" onClick={() => navigate(screenRoot, true)}>К материалам</button>
      </div>}
      {active.name === 'admin' && isAdmin && <>
        <Heading title="Админка" subtitle="Публикация материалов в общем каталоге." />
        <div className="actions mb-4">
          <button className="button primary" onClick={() => navigate({ name: 'publish' })}><Icon name="plus" />Добавить материал</button>
          {canManageAdmins && <button className="button secondary" onClick={() => navigate({ name: 'members' })}><Icon name="people" />Администраторы</button>}
        </div>
        <AdminMaterials navigate={navigate} />
      </>}
      {active.name === 'members' && canManageAdmins && <AdminAccess />}
      {active.name === 'publish' && isAdmin && <>
        <Heading title="Добавить материал" />
        <FileForm key="admin-upload" admin {...formProps} onDone={() => { void loadCatalog(); back(); }} />
      </>}
      {active.name === 'proposal' && isAdmin && <Publication id={active.id} onChange={loadCatalog} />}
      {localPreview && <div className="preview-note">
        <span>Демо · данные в этой вкладке</span>
        <a href={isAdmin ? './' : '?admin=1'}>{isAdmin ? 'Режим студента' : 'Режим администратора'}</a>
      </div>}
    </main>
    <nav className="tabs" aria-label="Разделы">
      <div className="shell nav-inner">
        {tabs.map(([name, label, icon]) => <button key={name} onClick={() => navigate(name === 'catalog' ? screenRoot : { name }, true)}
          aria-current={selectedTab === name || (name === 'offer' && selectedTab === 'sent') ? 'page' : undefined}>
          <Icon name={icon} />{label}
        </button>)}
      </div>
    </nav>
  </>;
}

function Brand() {
  return <div className="brand">
    <span className="brand-mark">ДГТУ</span>
    <span>Мировые языки и культуры<small>Кафедра · 1 курс</small></span>
  </div>;
}

function Heading({ title, subtitle, context }: { title: string; subtitle?: string; context?: string }) {
  return <div className="heading">
    {context && <p className="context">{context}</p>}
    <h1 tabIndex={-1}>{title}</h1>
    {subtitle && <p className="subtitle">{subtitle}</p>}
  </div>;
}

const icons = {
  books: 'M3 19V5a1 1 0 0 1 1-1h4v15zm5 0V6h5v13zm5-13 4.5-2L22 17l-4.5 2zM3 15h5m0-3h5',
  compass: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18m3 6-2 4-4 2 2-4z',
  upload: 'M12 16V4m-5 5 5-5 5 5M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4',
  search: 'm15.5 15.5 4 4M17 11a6 6 0 1 1-12 0 6 6 0 0 1 12 0',
  close: 'm6 6 12 12M6 18 18 6',
  back: 'm10 6-6 6 6 6m-6-6h16',
  next: 'm9 6 6 6-6 6',
  folder: 'M4 7a1 1 0 0 1 1-1h5l2 2h7a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z',
  file: 'M7 3h7l4 4v13a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1m6 0v5h5m-8 4h4m-4 4h4',
  download: 'M12 4v12m-5-5 5 5 5-5M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3',
  read: 'M12 6v14m0-14c-3-2-6-2-9-1v13c3-1 6-1 9 2 3-3 6-3 9-2V5c-3-1-6-1-9 1',
  plus: 'M12 5v14M5 12h14',
  letters: 'm3 17 4-10 4 10m-7-3h6m4-2a3 3 0 0 1 6 0v5m0-4h-3a2 2 0 0 0 0 4h3',
  globe: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M3 12h18m-9-9c4 4 4 14 0 18-4-4-4-14 0-18',
  sound: 'M3 10v4m4-7v10m5-13v16m5-13v10m4-7v4',
  people: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m11-12a4 4 0 1 1-8 0 4 4 0 0 1 8 0m5 6a4 4 0 0 1 4 4v2m-5-16a4 4 0 0 1 0 8',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0m-9-5v5l3 2',
  chat: 'M4 5h16v12h-9l-5 3v-3H4zm4 5h8m-8 3h6',
  shield: 'M12 3 5 6v5c0 5 4 8 7 10 3-2 7-5 7-10V6zm-3 9 2 2 4-4',
  calendar: 'M4 6h16v14H4zm0 4h16M8 3v6m8-6v6m-8 5h2m4 0h2m-8 3h2',
} as const;

const subjectStyles: Record<string, [keyof typeof icons, string]> = {
  linguistics: ['books', 'blue'], grammar: ['letters', 'violet'], phonetics: ['sound', 'teal'],
  military: ['shield', 'blue'], teamwork: ['people', 'teal'], ancient: ['globe', 'gold'],
  communication: ['chat', 'violet'], history: ['clock', 'gold'],
};

function Icon({ name }: { name: keyof typeof icons }) {
  return <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icons[name]} /></svg>;
}

function Loading({ text = 'Загрузка…' }: { text?: string }) {
  return <p className="notice loading" role="status">{text}</p>;
}

function Retry({ action, text = 'Не удалось загрузить материалы.' }: { action: () => void; text?: string }) {
  return <div className="notice notice-error"><p role="alert">{text}</p><button className="button secondary" onClick={action}>Повторить</button></div>;
}

function Row({ title, detail, action, icon, tone, featured, published }: {
  title: string; detail?: string; action: () => void; icon: keyof typeof icons; tone?: string; featured?: boolean; published?: boolean;
}) {
  return <button className="row" type="button" data-featured={featured || undefined} data-tone={tone} onClick={action}>
    <span className="icon-tile" data-tone={tone}><Icon name={icon} /></span>
    <span className="row-text">
      <strong>{title}</strong>{detail && <small>{detail}</small>}
      {published !== undefined && <PublicationStatus published={published} />}
    </span>
    <span className="row-arrow"><Icon name="next" /></span>
  </button>;
}

function SearchBox({ search, setSearch }: Pick<CatalogProps, 'search' | 'setSearch'>) {
  const input = useRef<HTMLInputElement>(null);
  return <div className="search-box" role="search">
    <Icon name="search" />
    <input id="catalog-search" ref={input} type="search" aria-label="Найти предмет, тему или файл" placeholder="Предмет, тема или файл"
      value={search} onChange={(event) => setSearch(event.target.value)} />
    {search && <button className="clear-search" type="button" aria-label="Очистить запрос" onClick={() => {
      setSearch('');
      input.current?.focus();
    }}><Icon name="close" /></button>}
  </div>;
}

interface CatalogProps {
  subjects: CatalogSubject[];
  materials: FileCard[];
  search: string;
  setSearch: (search: string) => void;
  navigate: Navigate;
}

function Catalog({ subjects, materials, search, setSearch, navigate }: CatalogProps) {
  const query = search.trim();
  const matches = searchCatalog(subjects, materials, search);
  const counts = new Map<string, number>();
  for (const file of materials) counts.set(file.subject_id, (counts.get(file.subject_id) ?? 0) + 1);
  const total = matches.subjects.length + matches.topics.length + matches.files.length;
  return <>
    <span className="sr-only" role="status">{query && `Результатов поиска: ${total}`}</span>
    {query && !total && <div className="notice">
      <p>Ничего не нашли. Попробуй другое название.</p><button className="button secondary" onClick={() => {
        setSearch('');
        document.getElementById('catalog-search')?.focus();
      }}>Очистить поиск</button>
    </div>}
    {Boolean(matches.subjects.length) && <section className="catalog-section">
      <h2 className="section-title">Предметы</h2>
      <div className="stack-list">{matches.subjects.map((subject) => {
        const [icon, tone] = subjectStyles[subject.id] ?? ['folder', 'blue'];
        return <Row key={subject.id} icon={icon} tone={tone} title={subject.title}
          detail={fileCount(counts.get(subject.id) ?? 0)} action={() => navigate({ name: 'subject', subject })} />;
      })}</div>
    </section>}
    {Boolean(matches.topics.length) && <section className="catalog-section">
      <h2 className="section-title">Темы</h2>
      <div className="card-list">{matches.topics.map((file) => <Row key={file.id} icon="books" title={file.topic} detail={file.subject}
        action={() => navigate({ name: 'topic', file })} />)}</div>
    </section>}
    {Boolean(matches.files.length) && <section className="catalog-section">
      <h2 className="section-title">Файлы</h2>
      <div className="card-list">{matches.files.map((file) => <Row key={file.id} icon="file" title={file.filename}
        detail={`${file.format} · ${sizeLabel(file.size)} · ${file.subject} · ${file.topic}`}
        action={() => navigate({ name: 'topic', file, target: file.id })} />)}</div>
    </section>}
    {!query && !materials.length && <div className="notice mt-4"><p>Здесь пока нет материалов.</p>
      <button className="button secondary" onClick={() => navigate({ name: 'offer' }, true)}>Предложить материал</button>
    </div>}
  </>;
}

type CatalogScreenProps<Name extends 'subject' | 'topic'> = {
  screen: Extract<Screen, { name: Name }>;
  materials: FileCard[];
  navigate: Navigate;
};

function Subject({ screen, materials, navigate }: CatalogScreenProps<'subject'>) {
  const subject = screen.subject;
  const topics = new Map<string, FileCard[]>();
  for (const file of materials) {
    if (file.subject_id !== subject.id) continue;
    const files = topics.get(file.topic);
    if (files) files.push(file);
    else topics.set(file.topic, [file]);
  }
  return <>
    <Heading title={subject.title} />
    {topics.size ? <section>
      <h2 className="section-title">Темы</h2>
      <div className="stack-list">{[...topics].map(([title, files]) => <Row key={title} icon="books" title={title}
        detail={[fileCount(files.length), ...new Set(files.map((file) => file.format))].join(' · ')}
        action={() => navigate({ name: 'topic', file: files[0] })} />)}</div>
    </section> : <div className="notice">
      <p>Здесь пока нет материалов.</p><button className="button secondary" onClick={() => navigate({ name: 'offer', subject: subject.id })}>Предложить материал</button>
    </div>}
  </>;
}

function Topic({ screen, materials, navigate }: CatalogScreenProps<'topic'>) {
  const { file } = screen;
  const files = materials.filter((entry) => entry.subject_id === file.subject_id && entry.topic === file.topic);
  return <>
    <Heading title={file.topic} context={file.subject} />
    <h2 className="section-title">Файлы к теме</h2>
    {!files.length && <p className="notice" role="status">Материал сейчас недоступен.</p>}
    <div className="card-list">{files.map((entry) => <section key={entry.id} id={`file-${entry.id}`} tabIndex={-1}
      aria-label={entry.filename} className="panel file-card">
      <FileSummary file={entry} />
      <div className="actions">
        {entry.format === 'TXT' && <button className="button primary" onClick={() => navigate({ name: 'read', file: entry })}><Icon name="read" />Читать</button>}
        <Download file={entry} primary={entry.format !== 'TXT'} />
      </div>
    </section>)}</div>
  </>;
}

function FileSummary({ file }: { file: FileCard }) {
  return <div className="file-summary">
    <span className="file-kind" data-format={file.format}>{file.format}</span>
    <div className="min-w-0">
      <strong>{file.filename}</strong>
      <p className="meta mt-1">{sizeLabel(file.size)}</p>
    </div>
  </div>;
}

function Reader({ file }: { file: FileCard }) {
  const [state, setState] = useState<LoadState<string>>({ status: 'loading' });
  const load = useCallback(() => {
    setState({ status: 'loading' });
    api(`/materials/${file.id}/text`).then((response) => response.text()).then((data) => setState({ status: 'ready', data }))
      .catch((error) => setState({ status: 'failed', error: errorMessage(error, 'Не удалось загрузить расшифровку.') }));
  }, [file.id]);
  useEffect(load, [load]);
  return <>
    <Heading title={file.topic} context={file.subject} />
    <div className="reader-tools">
      <p className="meta">Расшифровка · TXT · {sizeLabel(file.size)}</p>
      <Download file={file} />
    </div>
    {state.status === 'loading' ? <Loading text="Загружаем расшифровку…" /> : state.status === 'failed' ? <Retry action={load} text={state.error} /> :
      <article className="panel reader">{state.data.split(/\r?\n\s*\r?\n/).map((part, index) => <p key={index}>{part}</p>)}</article>}
  </>;
}

function Download({ file, admin = false, primary = false }: { file: FileCard; admin?: boolean; primary?: boolean }) {
  const [waiting, setWaiting] = useState(false);
  const [fallback, setFallback] = useState<{ url: string; filename: string } | null>(null);
  const [error, setError] = useState('');
  const trigger = useRef<HTMLButtonElement>(null);
  const fallbackLink = useRef<HTMLAnchorElement>(null);
  const label = file.format === 'TXT' ? 'Скачать оригинал' : 'Скачать';

  useEffect(() => {
    if (fallback && (document.activeElement === trigger.current || document.activeElement === document.body)) {
      fallbackLink.current?.focus({ preventScroll: true });
    }
  }, [fallback]);

  async function prepare() {
    setWaiting(true);
    setError('');
    setFallback(null);
    try {
      const link = await json<{ url: string; filename: string }>(`/materials/${file.id}/link${admin ? '?admin=true' : ''}`, { method: 'PUT' });
      const telegram = getTelegram();
      if (link.url.startsWith('https://') && telegram?.downloadFile && telegram.isVersionAtLeast?.('8.0')) {
        try {
          telegram.downloadFile({ url: link.url, file_name: link.filename }, (accepted) => { if (!accepted) setFallback(link); });
          return;
        } catch {
          // A client can expose the method before its download dialog is available.
        }
      }
      setFallback(link);
    } catch {
      setError('Не удалось открыть скачивание. Попробуй ещё раз.');
    } finally {
      setWaiting(false);
    }
  }
  return <div className="download">
    <button ref={trigger} className={`button ${primary && !fallback ? 'primary' : 'secondary'}`} disabled={waiting} onClick={prepare}>
      <Icon name="download" />{waiting ? 'Готовим файл…' : error ? 'Повторить скачивание' : fallback ? 'Обновить ссылку' : label}
    </button>
    {fallback && <a ref={fallbackLink} href={fallback.url} download={fallback.filename} target="_blank" rel="noreferrer"
      className={`button ${primary ? 'primary' : 'secondary'}`} onClick={(event) => openExternal(event, fallback.url)}>Открыть ссылку на файл</a>}
    {error && <span className="field-error" role="alert">{error}</span>}
  </div>;
}

interface FileFormProps {
  subjects: CatalogSubject[];
  preset?: string;
  maxBytes: number;
  onDone: () => void;
  admin?: boolean;
  retry: () => void;
  loading: boolean;
}

function FileForm({ subjects, preset = '', maxBytes, onDone, admin = false, retry, loading }: FileFormProps) {
  const [subject, setSubject] = useState(preset);
  const [choice, setChoice] = useState('');
  const [title, setTitle] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<{ message: string; field?: Field } | null>(null);
  const key = useRef<string | undefined>(undefined);
  const form = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const topics = subjects.find((entry) => entry.id === subject)?.topics || [];
  const topic = choice === '__new' ? title.trim() : choice.replace(/^topic:/, '');
  const busy = progress !== null;

  useEffect(() => {
    if (!error?.field) return;
    const target = error.field === 'file' ? 'choose-file' : error.field === 'topic' && choice === '__new' ? 'topic-name' : error.field;
    document.getElementById(target)?.focus();
  }, [error, choice]);

  function changed() {
    key.current = undefined;
    setError(null);
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (!subject) return setError({ field: 'subject', message: 'Выбери предмет.' });
    if (!topic) return setError({ field: 'topic', message: 'Выбери или укажи тему.' });
    if (!file) return setError({ field: 'file', message: 'Прикрепи файл.' });
    if (!/\.(pdf|pptx|docx|txt)$/i.test(file.name)) return setError({ field: 'file', message: 'Поддерживаются PDF, PPTX, DOCX и TXT.' });
    if (file.size === 0) return setError({ field: 'file', message: 'Файл пустой. Выбери другой файл.' });
    if (file.size > maxBytes) return setError({ field: 'file', message: `Файл больше ${sizeLabel(maxBytes)}. Выбери файл меньшего размера.` });
    key.current ||= crypto.randomUUID();
    setProgress(0);
    setError(null);
    try {
      await upload(admin ? '/materials' : '/proposals', subject, topic, file, key.current, setProgress);
      if (form.current) onDone();
    } catch (failure) {
      setError(failure instanceof ApiError ? failure : { message: errorMessage(failure, 'Не удалось отправить. Проверь интернет и попробуй ещё раз.') });
    } finally {
      setProgress(null);
    }
  }

  function fieldError(field: Field) {
    return error?.field === field && <span id={`${field}-error`} className="field-error" role="alert">{error.message}</span>;
  }

  if (!subjects.length) return loading ? <Loading text="Загружаем предметы…" /> : <Retry action={retry} text="Не удалось загрузить предметы." />;
  return <form ref={form} className="panel form" onSubmit={send} noValidate>
    <fieldset disabled={busy}>
      <div className="form-group">
        <label htmlFor="subject">Предмет</label>
        <select id="subject" required value={subject} aria-invalid={error?.field === 'subject'} aria-describedby={error?.field === 'subject' ? 'subject-error' : undefined}
          onChange={(event) => { setSubject(event.target.value); setChoice(''); setTitle(''); changed(); }}>
          <option value="">Выбери предмет</option>
          {subjects.map((entry) => <option key={entry.id} value={entry.id}>{entry.title}</option>)}
        </select>
        {fieldError('subject')}
      </div>
      <div className="form-group">
        <label htmlFor="topic">Тема</label>
        <select id="topic" required value={choice} disabled={!subject} aria-invalid={error?.field === 'topic' && choice !== '__new'}
          aria-describedby={error?.field === 'topic' && choice !== '__new' ? 'topic-error' : undefined} onChange={(event) => { setChoice(event.target.value); changed(); }}>
          <option value="">{subject ? 'Выбери тему' : 'Сначала выбери предмет'}</option>
          {topics.map((item) => <option key={item} value={`topic:${item}`}>{item}</option>)}
          <option value="__new">Указать новую тему</option>
        </select>
        {choice === '__new' && <>
          <label htmlFor="topic-name" className="mt-1">Название темы</label>
          <input id="topic-name" type="text" required maxLength={200} placeholder="Например, Лекция 3" value={title}
            aria-invalid={error?.field === 'topic'} aria-describedby={error?.field === 'topic' ? 'topic-error' : undefined}
            onChange={(event) => { setTitle(event.target.value); changed(); }} />
        </>}
        {fieldError('topic')}
      </div>
      <div className="form-group">
        <label htmlFor="attachment">Файл</label>
        <div className="file-picker" data-invalid={error?.field === 'file'}>
          <span className="meta" id="file-types">PDF, PPTX, DOCX или TXT · до {sizeLabel(maxBytes)}</span>
          <input id="attachment" ref={input} hidden type="file" accept=".pdf,.pptx,.docx,.txt"
            onChange={(event) => { setFile(event.target.files?.[0] ?? null); changed(); }} />
          {file && <div className="picked-file" id="picked-file"><Icon name="file" /><strong>{file.name}</strong><span className="meta">{sizeLabel(file.size)}</span></div>}
          <div className="actions">
            <button type="button" id="choose-file" className="button secondary"
              aria-describedby={['file-types', file && 'picked-file', error?.field === 'file' && 'file-error'].filter(Boolean).join(' ')}
              onClick={() => input.current?.click()}><Icon name="plus" />{file ? 'Заменить файл' : 'Выбрать файл'}</button>
            {file && <button type="button" className="quiet" onClick={() => { if (input.current) input.current.value = ''; setFile(null); changed(); }}>Убрать файл</button>}
          </div>
          {fieldError('file')}
        </div>
      </div>
      {error && !error.field && <p className="field-error" role="alert">{error.message}</p>}
      <button type="submit" className="button primary submit">
        <Icon name="upload" />{busy ? 'Отправляем…' : error && !error.field ? 'Повторить отправку' : admin ? 'Опубликовать' : 'Отправить на проверку'}
      </button>
    </fieldset>
    {busy && <div className="upload-status" role="status">
      {progress >= 100 ? 'Отправляем…' : `Загружаем файл… ${progress}%`}
      <progress max={100} value={progress} aria-label="Загрузка файла" />
    </div>}
  </form>;
}

function AdminMaterials({ navigate }: { navigate: Navigate }) {
  const [state, setState] = useState<LoadState<FileCard[]>>({ status: 'loading' });
  const load = useCallback(() => {
    setState({ status: 'loading' });
    json<FileCard[]>('/admin/materials').then((data) => setState({ status: 'ready', data }))
      .catch((error) => setState({ status: 'failed', error: errorMessage(error, 'Не удалось загрузить материалы.') }));
  }, []);
  useEffect(load, [load]);

  if (state.status === 'loading') return <Loading text="Загружаем список материалов…" />;
  if (state.status === 'failed') return <Retry action={load} text={state.error} />;
  if (!state.data.length) return <p className="muted">Здесь пока нет материалов.</p>;
  return <div className="card-list">{state.data.map((file) =>
    <Row key={file.id} icon="file" title={file.topic} detail={`${file.filename} · ${file.format} · ${sizeLabel(file.size)}`} published={file.published}
      action={() => navigate({ name: 'proposal', id: file.id })} />
  )}</div>;
}

function AdminAccess() {
  const [state, setState] = useState<LoadState<AdminMembers>>({ status: 'loading' });
  const [id, setId] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const load = useCallback(() => {
    setState({ status: 'loading' });
    json<AdminMembers>('/admin/members').then((data) => setState({ status: 'ready', data }))
      .catch((error) => setState({ status: 'failed', error: errorMessage(error, 'Не удалось загрузить список администраторов.') }));
  }, []);
  useEffect(load, [load]);

  async function change(member: string, enabled: boolean) {
    if (busy || state.status !== 'ready') return;
    if (!/^[1-9]\d{0,15}$/.test(member) || Number(member) >= 2 ** 52) {
      setNotice({ text: 'Укажи числовой Telegram ID.', error: true });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/members/${member}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled }),
      });
      const { owner, members } = state.data;
      setState({ status: 'ready', data: { owner, members: enabled
        ? [...new Set([...members, member])].sort((a, b) => Number(a) - Number(b)) : members.filter((id) => id !== member) } });
      if (enabled) setId('');
      setNotice({ text: enabled ? `Доступ выдан для ${member}.` : `Доступ снят для ${member}.` });
    } catch (error) {
      setNotice({ text: errorMessage(error, 'Не удалось изменить доступ. Повтори попытку.'), error: true });
    } finally {
      setBusy(false);
    }
  }

  return <>
    <Heading title="Администраторы" />
    {state.status === 'loading' ? <Loading /> : state.status === 'failed' ? <Retry action={load} text={state.error} /> : <>
      <form className="panel form mb-4" noValidate onSubmit={(event) => { event.preventDefault(); void change(id.trim(), true); }}>
        <fieldset disabled={busy}>
          <div className="form-group">
            <label htmlFor="admin-id">Telegram ID нового администратора</label>
            <input id="admin-id" type="text" inputMode="numeric" value={id} onChange={(event) => {
              setId(event.target.value);
              setNotice(null);
            }} aria-describedby="admin-id-help" />
            <p className="meta" id="admin-id-help">Попроси человека отправить боту команду <code>/id</code> и прислать число.</p>
          </div>
          <button type="submit" className="button primary"><Icon name="plus" />Добавить администратора</button>
        </fieldset>
      </form>
      {notice && <p className={notice.error ? 'notice notice-error mb-4' : 'notice success mb-4'} role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
      <ul className="stack-list member-list" aria-label="У кого есть доступ">
        <li><div><strong>Главный администратор</strong><p className="meta">Telegram ID {state.data.owner}</p></div></li>
        {state.data.members.map((member) => <li key={member}>
          <div><strong>Администратор</strong><p className="meta">Telegram ID {member}</p></div>
          <button type="button" className="button secondary" disabled={busy} aria-label={`Снять доступ у ${member}`}
            onClick={() => void change(member, false)}>Снять доступ</button>
        </li>)}
      </ul>
    </>}
  </>;
}

type PublicationDetails = { file: FileCard; sender: string };

function PublicationStatus({ published }: { published: boolean }) {
  return <span className="publication-status" data-published={published}>{published ? 'Опубликован' : 'Скрыт'}</span>;
}

function Publication({ id, onChange }: { id: string; onChange: () => void }) {
  const [state, setState] = useState<LoadState<PublicationDetails>>({ status: 'loading' });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const load = useCallback(() => {
    setState({ status: 'loading' });
    json<PublicationDetails>(`/admin/materials/${id}`).then((data) => setState({ status: 'ready', data }))
      .catch((error) => setState({ status: 'failed', error: errorMessage(error, 'Не удалось загрузить материал.') }));
  }, [id]);
  useEffect(load, [load]);
  async function toggle() {
    if (state.status !== 'ready' || busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const file = await json<FileCard>(`/admin/materials/${id}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ published: !state.data.file.published }),
      });
      setState({ status: 'ready', data: { ...state.data, file } });
      setNotice({ text: file.published ? 'Материал опубликован' : 'Материал скрыт' });
      onChange();
    } catch {
      setNotice({ text: 'Не удалось сохранить изменения. Повтори попытку.', error: true });
    } finally {
      setBusy(false);
    }
  }
  if (state.status === 'loading') return <Loading text="Загружаем материал…" />;
  if (state.status === 'failed') return <Retry action={load} text={state.error} />;
  const { file, sender } = state.data;
  return <>
    <Heading title={file.topic} context={file.subject} />
    <section className="panel file-card">
      <FileSummary file={file} />
      <div className="flex flex-wrap items-center gap-2">
        <PublicationStatus published={file.published} /><span className="meta">Автор: {sender}</span>
      </div>
      <div className="actions">
        <Download file={file} admin />
        <button className="button primary" disabled={busy} onClick={toggle}>{busy ? 'Сохраняем…' : file.published ? 'Скрыть материал' : 'Опубликовать'}</button>
      </div>
      {notice && <p className={notice.error ? 'field-error' : 'meta'} role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
    </section>
  </>;
}

function GuideDetail({ item }: { item: GuideCard }) {
  return <>
    <Heading title={item.heading || item.title} subtitle={item.subtitle} />
    <div className="panel prose">
      <p>{item.text}</p>
      {item.links && <GuideLinks links={item.links} />}
      {item.details?.map((detail) => <details key={detail.title}>
        <summary>{detail.title}</summary><p>{detail.text}</p><GuideLinks links={detail.links} />
      </details>)}
    </div>
  </>;
}

function GuideLinks({ links }: { links: GuideLink[] }) {
  return <div className="actions">{links.map(([label, url]) => <a key={label} className="button secondary" href={url}
    onClick={(event) => openExternal(event, url)}>{label}</a>)}</div>;
}

function sizeLabel(size: number) {
  if (size < 1000) return `${size} Б`;
  const unit = size >= 1_000_000 ? 'МБ' : 'КБ';
  const amount = new Intl.NumberFormat('ru', { maximumFractionDigits: 1 }).format(size / (unit === 'МБ' ? 1_000_000 : 1000));
  return `${amount} ${unit}`;
}

const filePlural = new Intl.PluralRules('ru');

function fileCount(count: number) {
  const form = filePlural.select(count);
  return `${count} ${form === 'one' ? 'файл' : form === 'few' ? 'файла' : 'файлов'}`;
}
