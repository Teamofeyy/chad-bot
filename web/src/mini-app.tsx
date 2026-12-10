'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { preload } from 'react-dom';
import { ApiError, api, errorMessage, getTelegram, json, loadTelegram, localPreview, openExternal, telegramSdkUrl, upload } from './api';
import { searchCatalog } from './catalog-search';
import { fileLabel } from './file-label';
import { guide } from './guide';
import { Icon } from './icon';
import { DocumentReader, loadReader } from './document-reader';
import type { AdminMembers, AdminSection, AppConfig, AppProfile, Field, FileCard, GuideCard, GuideLink, MaterialOrigin, Subject as CatalogSubject } from './types';

const tabs = [
  ['catalog', 'Материалы', 'books'], ['guide', 'Новичкам', 'compass'], ['offer', 'Предложить', 'upload'],
] as const;

type Screen =
  | { name: 'catalog' | 'guide' | 'publish' | 'members' }
  | { name: 'admin'; section: AdminSection }
  | { name: 'offer'; subject?: string }
  | { name: 'subject'; subject: CatalogSubject }
  | { name: 'topic'; file: FileCard; target?: string }
  | { name: 'read'; file: FileCard; admin?: boolean }
  | { name: 'document'; file: FileCard; admin?: boolean }
  | { name: 'proposal'; id: string };

type Navigate = (screen: Screen, replace?: boolean) => void;
type LoadState<T> = { status: 'loading' } | { status: 'failed'; error: string } | { status: 'ready'; data: T };
const screenRoot: Screen = { name: 'catalog' };
const adminRoot: Screen = { name: 'admin', section: 'queue' };
const originNames: Record<MaterialOrigin, string> = { proposal: 'Заявка', import: 'Импорт', manual: 'Добавлено вручную' };

export default function MiniApp() {
  if (!localPreview) preload(telegramSdkUrl, { as: 'script' });

  const [config, setConfig] = useState<AppConfig>({ maxUploadBytes: 150_000_000 });
  const [{ isAdmin, canManageAdmins }, setProfile] = useState<AppProfile>({ isAdmin: false, canManageAdmins: false });
  const [auth, setAuth] = useState<'waiting' | 'outside' | 'failed' | 'ready'>('waiting');
  const [subjects, setSubjects] = useState<CatalogSubject[]>([]);
  const [materials, setMaterials] = useState<FileCard[]>([]);
  const [catalog, setCatalog] = useState<'waiting' | 'outside' | 'failed' | 'ready'>('waiting');
  const [stack, setStack] = useState<Screen[]>([screenRoot]);
  const [search, setSearch] = useState('');
  const [adminSearch, setAdminSearch] = useState('');
  const [adminOrigin, setAdminOrigin] = useState<MaterialOrigin | ''>('');
  const scroll = useRef(new WeakMap<Screen, number>());
  const active = stack.at(-1) ?? screenRoot;
  const parent = stack.at(-2);
  const canRestoreScroll = auth === 'ready' && catalog !== 'outside' && (active.name !== 'catalog' || catalog === 'ready');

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
      setCatalog(error instanceof ApiError && error.status === 401 ? 'outside' : 'failed');
    }
  }, []);

  const signIn = useCallback(async () => {
    setAuth('waiting');
    const profileRequest = json<AppProfile>('/me');
    void loadCatalog();
    try {
      const profile = await profileRequest;
      setProfile(profile);
      setAuth('ready');
      const initialProposal = new URLSearchParams(window.location.search).get('proposal');
      if (initialProposal && profile.isAdmin) setStack([screenRoot, adminRoot, { name: 'proposal', id: initialProposal }]);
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
    const updateKeyboard = () => {
      cancelAnimationFrame(keyboardFrame);
      keyboardFrame = requestAnimationFrame(() => {
        const telegram = getTelegram();
        const visibleHeight = viewport ? viewport.height * viewport.scale : window.innerHeight;
        const telegramReduction = (telegram?.viewportStableHeight ?? 0) - (telegram?.viewportHeight ?? 0);
        const editing = document.activeElement?.matches('input[type="search"], input[type="text"], textarea');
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
      telegram?.onEvent?.('safeAreaChanged', updateInsets);
      telegram?.onEvent?.('contentSafeAreaChanged', updateInsets);
      telegram?.onEvent?.('viewportChanged', updateKeyboard);
      if (localPreview || telegram?.initData) void signIn();
      else setAuth('outside');
    });
    return () => {
      mounted = false;
      const telegram = getTelegram();
      telegram?.offEvent?.('safeAreaChanged', updateInsets);
      telegram?.offEvent?.('contentSafeAreaChanged', updateInsets);
      telegram?.offEvent?.('viewportChanged', updateKeyboard);
      viewport?.removeEventListener('resize', updateKeyboard);
      document.removeEventListener('focusin', updateKeyboard);
      document.removeEventListener('focusout', updateKeyboard);
      cancelAnimationFrame(keyboardFrame);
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

  if (auth === 'outside' || catalog === 'outside') return <main className="gate">
    <Brand />
    <h1>Открой приложение через Telegram</h1>
    {config.botUrl ? <a className="button primary" href={config.botUrl}>Открыть бота</a> : <button className="button secondary" onClick={loadConfig}>Загрузить ссылку на бота</button>}
  </main>;

  if (auth !== 'ready') return <main className="gate">
    <Brand />
    {auth === 'waiting' ? <Loading /> : <Retry action={signIn} text="Не удалось открыть приложение." />}
  </main>;

  const selectedTab = stack[0].name;
  const formProps = {
    subjects, maxBytes: config.maxUploadBytes, maxNoteBytes: config.maxNoteBytes ?? 128 * 1024,
    retry: loadCatalog, loading: catalog === 'waiting',
  };
  return <>
    <main className="shell content" id="content" data-document={active.name === 'document' || undefined}>
      {parent && <button className="back" onClick={back}>
        <Icon name="back" />{parent.name === 'catalog' ? search.trim() ? 'К результатам' : 'К материалам'
          : parent.name === 'subject' ? 'К темам' : parent.name === 'topic' ? 'К теме'
          : parent.name === 'proposal' ? 'К модерации'
          : parent.name === 'admin' ? parent.section === 'queue' ? 'К заявкам' : 'К каталогу' : 'Назад'}
      </button>}
      {active.name === 'catalog' && <>
        <div className="catalog-header">
          <div className="catalog-title">
            <Heading title="Материалы" />
            {isAdmin && <button className="button secondary" onClick={() => navigate(adminRoot)}>Админка</button>}
          </div>
          <p className="catalog-identity">
            <img src="/assets/dstu-emblem.png" alt="ДГТУ" width="23" height="24" />
            <span>Мировые языки и культуры · 1 курс</span>
          </p>
          <SearchBox search={search} setSearch={setSearch} />
        </div>
        {catalog === 'waiting' ? <Loading text="Загружаем материалы…" /> : catalog === 'failed' ? <Retry action={loadCatalog} /> :
          <Catalog subjects={subjects} materials={materials} search={search} setSearch={setSearch} navigate={navigate} />}
      </>}
      {active.name === 'subject' && <Subject screen={active} materials={materials} navigate={navigate} />}
      {active.name === 'topic' && <Topic screen={active} materials={materials} navigate={navigate} />}
      {active.name === 'read' && <Reader file={active.file} admin={active.admin} />}
      {active.name === 'document' && <>
        <div className="document-heading">
          <Heading title={fileLabel(active.file).title} />
          <Download file={active.file} admin={active.admin} />
        </div>
        <DocumentReader file={active.file} admin={active.admin} />
      </>}
      {active.name === 'guide' && <NewcomerGuide />}
      <FileForm key="proposal-upload" {...formProps} visible={active.name === 'offer'}
        preset={active.name === 'offer' ? active.subject : undefined} />
      {active.name === 'admin' && isAdmin && <>
        <Heading title="Админка" subtitle={canManageAdmins
          ? 'Главный администратор' : 'Администратор · доступом управляет главный администратор'} />
        <nav className="admin-sections" aria-label="Разделы админки">
          {([['queue', 'Новые заявки'], ['catalog', 'Управление каталогом']] as const).map(([section, title]) =>
            <button type="button" className="button secondary" aria-current={active.section === section ? 'page' : undefined}
              key={section} onClick={() => {
                if (active.section !== section) setStack((current) => [...current.slice(0, -1), { name: 'admin', section }]);
              }}>{title}</button>)}
        </nav>
        {(active.section === 'catalog' || canManageAdmins) && <div className="actions mb-4">
          {active.section === 'catalog' && <button className="button primary" onClick={() => navigate({ name: 'publish' })}>
            <Icon name="plus" />Добавить материал</button>}
          {canManageAdmins && <button className="button secondary" onClick={() => navigate({ name: 'members' })}>
            <Icon name="people" />Администраторы</button>}
        </div>}
        <AdminMaterials key={active.section} section={active.section} navigate={navigate}
          search={adminSearch} setSearch={setAdminSearch} origin={adminOrigin} setOrigin={setAdminOrigin} />
      </>}
      {active.name === 'members' && canManageAdmins && <AdminAccess />}
      {isAdmin && <FileForm key="admin-upload" admin visible={active.name === 'publish'} {...formProps} onDone={() => {
        void loadCatalog();
        setStack((current) => current.at(-1)?.name === 'publish' ? current.slice(0, -1) : current);
      }} />}
      {active.name === 'proposal' && isAdmin && <Publication id={active.id} navigate={navigate} onChange={loadCatalog} onRemoved={() => {
        void loadCatalog();
        setStack((current) => current.at(-1) === active ? current.slice(0, -1) : current);
      }} />}
      {localPreview && <div className="preview-note">
        <span>Демо · данные в этой вкладке</span>
        <a href={isAdmin ? './' : '?admin=1'}>{isAdmin ? 'Режим студента' : 'Режим администратора'}</a>
      </div>}
    </main>
    <nav className="tabs" aria-label="Разделы">
      <div className="shell nav-inner">
        {tabs.map(([name, label, icon]) => <button key={name} onClick={() => navigate(name === 'catalog' ? screenRoot : { name }, true)}
          aria-current={selectedTab === name ? 'page' : undefined}>
          <Icon name={icon} /><span>{label}</span>
        </button>)}
      </div>
    </nav>
  </>;
}

function Brand() {
  return <div className="brand">
    <span className="brand-mark"><img src="/assets/dstu-emblem.png" alt="ДГТУ" width="38" height="40" /></span>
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

function Loading({ text = 'Загрузка…' }: { text?: string }) {
  return <p className="notice loading" role="status">{text}</p>;
}

function Retry({ action, text = 'Не удалось загрузить материалы.' }: { action: () => void; text?: string }) {
  return <div className="notice notice-error"><p role="alert">{text}</p><button className="button secondary" onClick={action}>Повторить</button></div>;
}

function Row({ title, detail, filename, action, publication }: {
  title: string; detail?: string; filename?: string; action: () => void; publication?: FileCard;
}) {
  return <button className="row" type="button" onClick={action}>
    <span className="row-text">
      <strong>{title}</strong>{detail && <small>{detail}</small>}
      {filename && <small className="search-filename">{filename}</small>}
      {publication && <PublicationStatus file={publication} />}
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
  const orderedSubjects = matches.subjects.sort((a, b) => Number(counts.has(b.id)) - Number(counts.has(a.id)));
  const total = matches.subjects.length + matches.topics.length + matches.files.length;
  const fileResults = Boolean(matches.files.length) && <section className="catalog-section">
    <h2 className="section-title">Файлы</h2>
    <div className="stack-list">{matches.files.map((file) => {
      const { kind, title } = fileLabel(file);
      return <Row key={file.id} title={title} detail={`${kind} · ${file.format} · ${file.subject}`} filename={file.filename}
        action={() => navigate({ name: 'topic', file, target: file.id })} />;
    })}</div>
  </section>;
  return <>
    <span className="sr-only" role="status">{query && `Результатов поиска: ${total}`}</span>
    {query && !total && <div className="notice">
      <p>Ничего не нашли. Попробуй другое название.</p><button className="button secondary" onClick={() => {
        setSearch('');
        document.getElementById('catalog-search')?.focus();
      }}>Очистить поиск</button>
    </div>}
    {matches.exactFile && fileResults}
    {Boolean(orderedSubjects.length) && <section className="catalog-section">
      <h2 className={query ? 'section-title' : 'sr-only'}>Предметы</h2>
      <ul className="subject-list">{orderedSubjects.map((subject) => <li key={subject.id}>
        <button type="button" className="subject-card" data-tone={subjects.indexOf(subject) % 8}
          onClick={() => navigate({ name: 'subject', subject })}>
          <span className="subject-card-body">
            <strong>{subject.title}</strong>
            <span className="subject-card-meta">
              <small>{fileCount(counts.get(subject.id) ?? 0)}</small>
              <Icon name="next" />
            </span>
          </span>
        </button>
      </li>)}</ul>
    </section>}
    {Boolean(matches.topics.length) && <section className="catalog-section">
      <h2 className="section-title">Темы</h2>
      <div className="stack-list">{matches.topics.map(({ file, count }) => <Row key={file.id} title={file.topic} detail={`${file.subject} · ${fileCount(count)}`}
        action={() => navigate({ name: 'topic', file })} />)}</div>
    </section>}
    {!matches.exactFile && fileResults}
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
      <div className="stack-list">{[...topics].map(([title, files]) => <Row key={title} title={title}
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
  const hasDocument = files.some((entry) => entry.format !== 'TXT' && canRead(entry));
  useEffect(() => {
    if (hasDocument) void loadReader().catch(() => {});
  }, [hasDocument]);
  return <>
    <Heading title={file.topic} context={file.subject} />
    <h2 className="section-title">Файлы к теме</h2>
    {!files.length && <p className="notice" role="status">Материал сейчас недоступен.</p>}
    <div className="card-list">{files.map((entry) => <section key={entry.id} id={`file-${entry.id}`} tabIndex={-1}
      aria-label={entry.filename} className="panel file-card">
      <FileSummary file={entry} />
      {entry.has_note && <MaterialNote id={entry.id} />}
      <div className="file-actions">
        <OpenFile file={entry} navigate={navigate} />
        <Download file={entry} primary={!canRead(entry)} />
      </div>
    </section>)}</div>
  </>;
}

function FileSummary({ file }: { file: FileCard }) {
  return <div className="file-summary">
    <h3>{fileLabel(file).title}</h3>
    <FileMetadata file={file} />
  </div>;
}

function FileMetadata({ file }: { file: FileCard }) {
  return <div className="file-meta">
    <p>{fileLabel(file).kind} · {file.format} · {sizeLabel(file.size)}</p>
    <p className="meta">{file.filename}</p>
  </div>;
}

function MaterialNote({ id, admin = false }: { id: string; admin?: boolean }) {
  const [open, setOpen] = useState(admin);
  const [state, setState] = useState<LoadState<string> | null>(null);
  const load = useCallback(() => {
    setState({ status: 'loading' });
    api(`/materials/${id}/note${admin ? '?admin=true' : ''}`)
      .then((response) => response.text())
      .then((data) => setState({ status: 'ready', data }))
      .catch((error) => setState({ status: 'failed', error: errorMessage(error, 'Не удалось загрузить текст.') }));
  }, [id, admin]);
  useEffect(() => {
    if (open && !state) load();
  }, [open, state, load]);
  return <details className="material-note" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>Текст материала</summary>
    {!state || state.status === 'loading' ? <Loading text="Загружаем текст…" />
      : state.status === 'failed' ? <Retry action={load} text={state.error} />
        : <p className="reader">{state.data}</p>}
  </details>;
}

function canRead(file: FileCard) {
  return !localPreview || file.format === 'TXT' || file.format === 'PDF' || Boolean(file.preview);
}

function OpenFile({ file, navigate, admin }: { file: FileCard; navigate: Navigate; admin?: boolean }) {
  if (!canRead(file)) return null;
  const text = file.format === 'TXT';
  return <button className="button primary" onClick={() => navigate({ name: text ? 'read' : 'document', file, admin })}>
    <Icon name={text ? 'read' : 'view'} />{admin ? 'Просмотреть файл' : file.format === 'PPTX' ? 'Открыть слайды' : 'Читать'}
  </button>;
}

function Reader({ file, admin = false }: { file: FileCard; admin?: boolean }) {
  const [state, setState] = useState<LoadState<string>>({ status: 'loading' });
  const load = useCallback(() => {
    setState({ status: 'loading' });
    api(`/materials/${file.id}/text${admin ? '?admin=true' : ''}`).then((response) => response.text()).then((data) => setState({ status: 'ready', data }))
      .catch((error) => setState({ status: 'failed', error: errorMessage(error, 'Не удалось загрузить текст.') }));
  }, [file.id, admin]);
  useEffect(load, [load]);
  return <>
    <Heading title={fileLabel(file).title} context={file.subject} />
    <div className="reader-tools">
      <FileMetadata file={file} />
      <Download file={file} admin={admin} />
    </div>
    {state.status === 'loading' ? <Loading text="Загружаем текст…" /> : state.status === 'failed' ? <Retry action={load} text={state.error} /> :
      <article className="panel reader">{state.data.split(/\r?\n\s*\r?\n/).map((part, index) => <p key={index}>{part}</p>)}</article>}
  </>;
}

function Download({ file, admin = false, primary = false, label = 'Скачать оригинал' }: {
  file: FileCard; admin?: boolean; primary?: boolean; label?: string;
}) {
  const [waiting, setWaiting] = useState(false);
  const [fallback, setFallback] = useState<{ url: string; filename: string } | null>(null);
  const [error, setError] = useState('');
  const trigger = useRef<HTMLButtonElement>(null);
  const fallbackLink = useRef<HTMLAnchorElement>(null);

  useEffect(() => {
    if (fallback && (document.activeElement === trigger.current || document.activeElement === document.body)) {
      fallbackLink.current?.focus({ preventScroll: true });
    }
    return () => {
      if (fallback?.url.startsWith('blob:')) URL.revokeObjectURL(fallback.url);
    };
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
      className={`button ${primary ? 'primary' : 'secondary'}`} onClick={(event) => openExternal(event, fallback.url)}>Скачать по ссылке</a>}
    {error && <span className="field-error" role="alert">{error}</span>}
  </div>;
}

interface FileFormProps {
  subjects: CatalogSubject[];
  preset?: string;
  maxBytes: number;
  maxNoteBytes: number;
  onDone?: () => void;
  admin?: boolean;
  visible?: boolean;
  retry: () => void;
  loading: boolean;
}

function FileForm({ subjects, preset = '', maxBytes, maxNoteBytes, onDone, admin = false, visible = true, retry, loading }: FileFormProps) {
  const [subject, setSubject] = useState(preset);
  const [choice, setChoice] = useState('');
  const [title, setTitle] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [text, setText] = useState('');
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<{ message: string; field?: Field } | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const keys = useRef(new WeakMap<File, Map<string, string>>());
  const pasted = useRef<{ text: string; topic: string; file: File } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const success = useRef<HTMLDivElement>(null);
  const topics = subjects.find((entry) => entry.id === subject)?.topics || [];
  const topic = choice === '__new' ? title.trim() : choice.replace(/^topic:/, '');
  const busy = progress !== null;

  useEffect(() => {
    if (preset) setSubject((current) => current || preset);
  }, [preset]);

  useEffect(() => {
    if (!visible || !error?.field) return;
    const target = error.field === 'file' ? 'choose-file' : error.field === 'text' ? 'pasted-text'
      : error.field === 'topic' && choice === '__new' ? 'topic-name' : error.field;
    document.getElementById(target)?.focus();
  }, [error, choice, visible]);

  useEffect(() => {
    if (submitted && visible) success.current?.querySelector('h1')?.focus({ preventScroll: true });
  }, [submitted, visible]);

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (!subject) return setError({ field: 'subject', message: 'Выбери предмет.' });
    if (!topic) return setError({ field: 'topic', message: 'Выбери или укажи тему.' });
    const hasText = !admin && Boolean(text.trim());
    const note = file && hasText ? text : '';
    if (note && new Blob([note]).size > maxNoteBytes) {
      return setError({ field: 'text', message: `Текст больше ${sizeLabel(maxNoteBytes)}. Сократи его.` });
    }
    let attachment = file;
    if (!attachment && hasText) {
      if (pasted.current?.text !== text || pasted.current.topic !== topic) {
        const plainName = topic.replace(/[<>:"/\\|?*\p{Cc}]/gu, ' ').replace(/\s+/gu, ' ').trim();
        const stem = Array.from(plainName).slice(0, 60).join('').replace(/[\s.]+$/u, '');
        const txt = new File([text], `${stem || 'Материал'}.txt`, { type: 'text/plain;charset=utf-8' });
        pasted.current = { text, topic, file: txt };
      }
      attachment = pasted.current.file;
    }
    if (!attachment) return setError(admin
      ? { field: 'file', message: 'Прикрепи файл.' }
      : { field: 'text', message: 'Напиши текст или прикрепи файл.' });
    if (!/\.(pdf|pptx|docx|txt)$/i.test(attachment.name)) return setError({ field: 'file', message: 'Поддерживаются PDF, PPTX, DOCX и TXT.' });
    if (attachment.size === 0) return setError({ field: 'file', message: 'Файл пустой. Выбери другой файл.' });
    if (attachment.size > maxBytes) return setError({ field: file ? 'file' : 'text', message: !file
      ? `Текст больше ${sizeLabel(maxBytes)}. Сократи его.` : `Файл больше ${sizeLabel(maxBytes)}. Выбери файл меньшего размера.` });
    const fields = JSON.stringify([subject, topic, note]);
    const fileKeys = keys.current.get(attachment) ?? new Map<string, string>();
    const key = fileKeys.get(fields) ?? crypto.randomUUID();
    fileKeys.set(fields, key);
    keys.current.set(attachment, fileKeys);
    setProgress(0);
    setError(null);
    try {
      await upload(admin ? '/materials' : '/proposals', subject, topic, attachment, note, key, setProgress);
      keys.current = new WeakMap();
      pasted.current = null;
      setSubject('');
      setChoice('');
      setTitle('');
      setFile(null);
      setText('');
      if (admin) onDone?.();
      else setSubmitted(true);
    } catch (failure) {
      if (failure instanceof ApiError) {
        setError({ message: failure.message, field: !file && failure.field === 'file' ? 'text' : failure.field });
      } else {
        setError({ message: errorMessage(failure, 'Не удалось отправить. Проверь интернет и попробуй ещё раз.') });
      }
    } finally {
      setProgress(null);
    }
  }

  function fieldError(field: Field) {
    return error?.field === field && <span id={`${field}-error`} className="field-error" role="alert">{error.message}</span>;
  }

  if (!visible) return null;
  if (submitted) return <div className="notice success">
    <div ref={success} role="status"><Heading title="На проверке" subtitle="Материал принят. После публикации он появится в каталоге." /></div>
    <button className="button primary" onClick={() => { setSubject(preset); setSubmitted(false); }}>Предложить ещё</button>
  </div>;
  return <>
    {admin ? <Heading title="Добавить материал" /> : <Heading title="Предложить материал" subtitle="После проверки материал появится в каталоге." />}
    {!subjects.length ? loading ? <Loading text="Загружаем предметы…" /> : <Retry action={retry} text="Не удалось загрузить предметы." />
      : <form className="panel form" onSubmit={send} noValidate>
        <fieldset disabled={busy}>
          <div className="form-group">
            <label htmlFor="subject">Предмет</label>
            <select id="subject" required value={subject} aria-invalid={error?.field === 'subject'} aria-describedby={error?.field === 'subject' ? 'subject-error' : undefined}
              onChange={(event) => { setSubject(event.target.value); setChoice(''); setTitle(''); setError(null); }}>
              <option value="">Выбери предмет</option>
              {subjects.map((entry) => <option key={entry.id} value={entry.id}>{entry.title}</option>)}
            </select>
            {fieldError('subject')}
          </div>
          <div className="form-group">
            <label htmlFor="topic">Тема</label>
            <select id="topic" required value={choice} disabled={!subject} aria-invalid={error?.field === 'topic' && choice !== '__new'}
              aria-describedby={error?.field === 'topic' && choice !== '__new' ? 'topic-error' : undefined} onChange={(event) => { setChoice(event.target.value); setError(null); }}>
              <option value="">{subject ? 'Выбери тему' : 'Сначала выбери предмет'}</option>
              {topics.map((item) => <option key={item} value={`topic:${item}`}>{item}</option>)}
              <option value="__new">Указать новую тему</option>
            </select>
            {choice === '__new' && <>
              <label htmlFor="topic-name" className="mt-1">Название темы</label>
              <input id="topic-name" type="text" required maxLength={200} placeholder="Например, Лекция 3" value={title}
                aria-invalid={error?.field === 'topic'} aria-describedby={error?.field === 'topic' ? 'topic-error' : undefined}
                onChange={(event) => { setTitle(event.target.value); setError(null); }} />
            </>}
            {fieldError('topic')}
          </div>
          {!admin && <div className="form-group">
            <label htmlFor="pasted-text">Текст материала</label>
            <textarea id="pasted-text" rows={4} value={text} placeholder="Напиши или вставь конспект"
              aria-invalid={error?.field === 'text'}
              aria-describedby={error?.field === 'text' ? 'text-error' : undefined}
              onChange={(event) => { setText(event.target.value); setError(null); }} />
            {fieldError('text')}
          </div>}
          <div className="form-group">
            <label htmlFor="attachment">Файл{!admin && <span className="meta font-normal"> · можно отправить отдельно</span>}</label>
            <div className="file-picker" data-invalid={error?.field === 'file'}>
              <span className="meta" id="file-types">PDF, PPTX, DOCX или TXT · до {sizeLabel(maxBytes)}</span>
              <input id="attachment" ref={input} hidden type="file" accept=".pdf,.pptx,.docx,.txt"
                onChange={(event) => { setFile(event.target.files?.[0] ?? null); setError(null); }} />
              {file && <div className="picked-file" id="picked-file"><strong>{file.name}</strong><span className="meta">{sizeLabel(file.size)}</span></div>}
              <div className="actions">
                <button type="button" id="choose-file" className="button secondary"
                  aria-describedby={['file-types', file && 'picked-file', error?.field === 'file' && 'file-error'].filter(Boolean).join(' ')}
                  onClick={() => input.current?.click()}><Icon name="plus" />{file ? 'Заменить файл' : 'Прикрепить файл'}</button>
                {file && <button type="button" className="quiet" onClick={() => { if (input.current) input.current.value = ''; setFile(null); setError(null); }}>Убрать файл</button>}
              </div>
              {fieldError('file')}
            </div>
          </div>
          {error && !error.field && <p className="field-error" role="alert">{error.message}</p>}
          <button type="submit" className="button primary submit">
            <Icon name="upload" />{busy ? progress >= 100 ? 'Ждём подтверждения…' : 'Загружаем файл…'
              : error && !error.field ? 'Повторить отправку' : admin ? 'Опубликовать' : 'Отправить на проверку'}
          </button>
        </fieldset>
        {busy && <div className="upload-status" role="status">
          {progress >= 100 ? 'Файл загружен. Ждём подтверждения приёма.' : `Загружаем файл… ${progress}%`}
          <progress max={100} value={progress} aria-label="Загрузка файла" />
        </div>}
      </form>}
  </>;
}

function AdminMaterials({ section, navigate, search, setSearch, origin, setOrigin }: {
  section: AdminSection;
  navigate: Navigate;
  search: string;
  setSearch: (search: string) => void;
  origin: MaterialOrigin | '';
  setOrigin: (origin: MaterialOrigin | '') => void;
}) {
  const [state, setState] = useState<LoadState<FileCard[]>>({ status: 'loading' });
  const load = useCallback(() => {
    setState({ status: 'loading' });
    json<FileCard[]>(`/admin/materials?section=${section}`).then((data) => setState({ status: 'ready', data }))
      .catch((error) => setState({ status: 'failed', error: errorMessage(error, 'Не удалось загрузить материалы.') }));
  }, [section]);
  useEffect(load, [load]);

  if (state.status === 'loading') return <Loading text="Загружаем список материалов…" />;
  if (state.status === 'failed') return <Retry action={load} text={state.error} />;
  const matches = section === 'queue' ? state.data : state.data.filter((file) => {
    const words = search.trim().toLocaleLowerCase('ru').split(/\s+/);
    const text = `${file.subject} ${file.topic} ${file.filename}`.toLocaleLowerCase('ru');
    return (!origin || file.origin === origin) && words.every((word) => text.includes(word));
  });
  return <>
    {section === 'catalog' && <div className="admin-filters form mb-4">
      <input type="search" aria-label="Поиск по каталогу" placeholder="Предмет, тема или файл"
        value={search} onChange={(event) => setSearch(event.target.value)} />
      <select aria-label="Источник материала" value={origin}
        onChange={(event) => setOrigin(event.target.value as MaterialOrigin | '')}>
        <option value="">Все источники</option>
        <option value="import">Импорт</option>
        <option value="proposal">Заявки студентов</option>
        <option value="manual">Добавлено вручную</option>
      </select>
    </div>}
    {matches.length ? <div className="stack-list">{matches.map((file) =>
      <Row key={file.id} title={fileLabel(file).title} filename={file.filename}
        detail={section === 'catalog' ? `${file.subject} · ${originNames[file.origin]}` : file.subject}
        publication={section === 'catalog' ? file : undefined} action={() => navigate({ name: 'proposal', id: file.id })} />
    )}</div> : <p className="notice" role="status">{section === 'queue' ? 'Новых заявок нет.' : 'Материалы не найдены.'}</p>}
  </>;
}

function AdminAccess() {
  const [state, setState] = useState<LoadState<AdminMembers>>({ status: 'loading' });
  const [id, setId] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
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
        <dl className="role-list">
          <div><dt>Администратор</dt><dd>Проверяет заявки и управляет файлами в каталоге, включая удаление.</dd></div>
          <div><dt>Главный администратор</dt><dd>Модерирует материалы, получает уведомления о заявках и управляет доступом.</dd></div>
        </dl>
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
            onClick={() => setRemoving(member)}>Снять доступ</button>
        </li>)}
      </ul>
    </>}
    {removing && <ConfirmDialog title="Снять доступ?"
      description={`Telegram ID ${removing} потеряет доступ к управлению материалами.`}
      label="Снять доступ" onDismiss={() => setRemoving(null)} onConfirm={() => void change(removing, false)} />}
  </>;
}

function ConfirmDialog({ title, description, label, onDismiss, onConfirm }: {
  title: string; description: string; label: string; onDismiss: () => void; onConfirm: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
    cancel.current?.focus();
  }, []);
  return <dialog ref={dialog} className="panel confirm-dialog" aria-labelledby="confirm-title"
    aria-describedby="confirm-description" onClose={onDismiss}>
      <h2 id="confirm-title">{title}</h2>
      <p id="confirm-description">{description}</p>
      <div className="actions">
        <button ref={cancel} className="button secondary" onClick={() => dialog.current?.close()}>Отмена</button>
        <button className="button danger" onClick={() => { dialog.current?.close(); onConfirm(); }}>{label}</button>
      </div>
    </dialog>;
}

type PublicationDetails = { file: FileCard; sender: string };

function PublicationStatus({ file }: { file: FileCard }) {
  const status = file.published ? 'В каталоге'
    : file.ever_published === true ? 'Снят с публикации'
    : file.ever_published === false ? 'На проверке' : 'Скрыт';
  return <span className="publication-status" data-published={file.published}>{status}</span>;
}

function Publication({ id, onChange, onRemoved, navigate }: {
  id: string; onChange: () => void; onRemoved: () => void; navigate: Navigate;
}) {
  const [state, setState] = useState<LoadState<PublicationDetails>>({ status: 'loading' });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const [confirmRemoval, setConfirmRemoval] = useState(false);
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
  async function remove() {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/materials/${id}`, { method: 'DELETE' });
      onRemoved();
    } catch (error) {
      setNotice({ text: errorMessage(error, 'Не удалось удалить материал. Повтори попытку.'), error: true });
    } finally {
      setBusy(false);
    }
  }
  if (state.status === 'loading') return <Loading text="Загружаем материал…" />;
  if (state.status === 'failed') return <Retry action={load} text={state.error} />;
  const { file, sender } = state.data;
  const pending = file.origin === 'proposal' && file.ever_published === false && !file.published;
  return <>
    <Heading title={file.topic} context={file.subject} />
    <section key={file.id} className="panel file-card">
      <FileSummary file={file} />
      <div className="flex flex-wrap items-center gap-2">
        <PublicationStatus file={file} />
        <span className="meta">{originNames[file.origin]}{file.origin !== 'import' ? ` · ${sender}` : ''}</span>
      </div>
      <p className="visibility" role="status">{file.published ? 'Файл виден студентам в каталоге.' : 'Файл скрыт от студентов.'}</p>
      <div className="file-actions">
        <OpenFile file={file} navigate={navigate} admin />
        <Download file={file} admin primary={!canRead(file)}
          label={!canRead(file) ? 'Скачать файл для проверки' : undefined} />
        <button className="button secondary" disabled={busy} onClick={toggle}>{file.published ? 'Снять с публикации' : 'Опубликовать'}</button>
      </div>
      {file.has_note && <MaterialNote id={file.id} admin />}
      {!pending && <div className="remove-material">
        <button className="button danger" disabled={busy} onClick={() => setConfirmRemoval(true)}>Удалить из каталога</button>
      </div>}
      {busy && <p className="meta" role="status">Сохраняем…</p>}
      {notice && <p className={notice.error ? 'field-error' : 'meta'} role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
    </section>
    {confirmRemoval && <ConfirmDialog title="Удалить материал?"
      description={`«${file.filename}» исчезнет из каталога и админки. Скачать его по прежней ссылке больше не получится.`}
      label="Удалить" onDismiss={() => setConfirmRemoval(false)} onConfirm={() => void remove()} />}
  </>;
}

function NewcomerGuide() {
  return <>
    <Heading title="Новичкам" />
    <div className="guide-sections">
      {guide.map(({ icon, title, quick, items }) => <section key={icon} className="guide-section" data-tone={icon}>
        <h2><Icon name={icon} />{title}</h2>
        {quick && <div className="guide-quick panel">
          <div>
            <h3>{quick.title}</h3>
            <p>{quick.text}</p>
          </div>
          <GuideAction link={quick.link} primary />
        </div>}
        {items.map((item) => <GuideEntry key={item.title} item={item} />)}
      </section>)}
    </div>
  </>;
}

function GuideEntry({ item }: { item: GuideCard }) {
  const [lead, ...paragraphs] = item.text?.split('\n\n') ?? [];
  return <details className="guide-entry" name="newcomer-guide">
    <summary>
      <span><strong>{item.title}</strong><small>{item.subtitle}</small></span>
      <Icon name="next" />
    </summary>
    <div className="guide-content prose">
      {lead && <p>{lead}</p>}
      {item.primary && <GuideAction link={item.primary} primary />}
      {paragraphs.map((text) => <p key={text}>{text}</p>)}
      {item.links && <GuideLinks links={item.links} />}
      {item.details?.map((detail) => <details key={detail.title} name="newcomer-pass">
        <summary>{detail.title}</summary><p>{detail.text}</p><GuideLinks links={detail.links} />
      </details>)}
    </div>
  </details>;
}

function GuideLinks({ links }: { links: GuideLink[] }) {
  return <ul className="guide-links">{links.map((link) => <li key={link[0]}><GuideAction link={link} /></li>)}</ul>;
}

function GuideAction({ link: [label, url], primary = false }: { link: GuideLink; primary?: boolean }) {
  const webLink = url.startsWith('https://');
  return <a className={primary ? 'button primary guide-primary' : 'guide-link'} href={url}
    target={webLink ? '_blank' : undefined} rel={webLink ? 'noopener noreferrer' : undefined}
    onClick={(event) => openExternal(event, url)}>{label}</a>;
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
