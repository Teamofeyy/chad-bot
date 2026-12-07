import type { UploadPath } from './api';
import type { FileCard, Subject } from './types';

const subjects: Subject[] = [
  { id: 'linguistics', title: 'Основы языкознания', topics: ['Лекция 1. Языкознание как наука', 'Лекция 2. Знаковая природа языка'] },
  { id: 'grammar', title: 'Практическая грамматика английского языка', topics: ['Порядок слов в предложении'] },
  { id: 'teamwork', title: 'Психология командной работы и лидерства', topics: ['Коллективы, команды в социальной психологии'] },
  { id: 'history', title: 'История России', topics: ['Лекции 2–3', 'Лекция 4'] },
  { id: 'phonetics', title: 'Практическая фонетика английского языка', topics: [] },
  { id: 'ancient', title: 'Древние языки и культуры', topics: ['Лекция 1. Язык и мир древнего земледельца'] },
  { id: 'communication', title: 'Деловая коммуникация', topics: ['Деловые коммуникации'] },
];
const options = new URLSearchParams(location.search);
const isOwner = options.get('admin') === '1';
const isAdmin = isOwner || options.get('admin') === 'member';
const adminMembers = new Set(['1001']);
let failUpload = options.get('failUpload') === '1';
const entries = new Map<string, { card: FileCard; source: File | string; note: string }>();
const deleted = new Set<string>();
const fixtures: [id: string, subject: string, topicIndex: number, filename: string, text: string, published: boolean][] = [
  ['demo-linguistics', 'linguistics', 0, 'Языкознание.txt', 'Языкознание как наука\n\nЯзыкознание изучает устройство языка, его развитие и употребление. Вводная лекция знакомит с тем, какие вопросы задают лингвисты.\n\nДля обсуждения на занятии\n\nЧем язык отличается от отдельного высказывания? Какие данные помогают сравнивать языки?', true],
  ['demo-notes', 'linguistics', 0, 'Языкознание как наука — конспект вводной лекции и вопросы для самостоятельной подготовки.txt', 'Вопросы для подготовки\n\nКак различаются описательный и исторический подходы к языку? Что можно узнать из сравнения речевых примеров?', true],
  ['demo-teamwork', 'teamwork', 0, 'Работа в команде.txt', 'Коллективы и команды\n\nНа занятии обсудим, как общая цель влияет на взаимодействие в группе.\n\nЗадание\n\nВспомни пример совместной работы и опиши, как участники распределяли задачи.', true],
  ['demo-proposal', 'linguistics', 1, 'Знаки и их значение.txt', 'Примеры знаков для обсуждения на семинаре.', false],
  ['demo-pending', 'linguistics', 1, 'Задания — знаки и символы.txt', 'Подбери три примера условных знаков и объясни, что каждый обозначает.', false],
];

for (const [id, subject, topicIndex, filename, text, published] of fixtures) {
  const topic = subjects.find((entry) => entry.id === subject)?.topics[topicIndex];
  if (!topic) throw new Error('Не найдена тема демонстрационного материала.');
  const file = new File([text], filename, { type: 'text/plain; charset=utf-8' });
  save({
    ...fileCard(id, subject, topic, file, published),
    ever_published: id === 'demo-proposal' ? null : published,
    origin: published ? 'import' : 'proposal',
  }, file);
}

function fileCard(id: string, subjectId: string, topic: string, file: Pick<File, 'name' | 'size'>, published: boolean): FileCard {
  const subject = subjects.find((entry) => entry.id === subjectId);
  if (!subject) throw new Error('Выбери предмет.');
  const format = file.name.split('.').at(-1)?.toUpperCase();
  if (format !== 'PDF' && format !== 'PPTX' && format !== 'DOCX' && format !== 'TXT') {
    throw new Error('Поддерживаются PDF, PPTX, DOCX и TXT.');
  }
  return {
    id, subject_id: subjectId, subject: subject.title, topic, filename: file.name,
    format, size: file.size, published, ever_published: published, origin: published ? 'manual' : 'proposal',
  };
}

function save(card: FileCard, source: File | string, note = '') {
  const saved = { ...card, has_note: Boolean(note) };
  entries.set(card.id, { card: saved, source, note });
  const subject = subjects.find(({ id }) => id === card.subject_id);
  if (card.published && subject && !subject.topics.includes(card.topic)) subject.topics.push(card.topic);
  return saved;
}

save({
  ...fileCard('demo-pdf', 'ancient', 'Лекция 1. Язык и мир древнего земледельца',
    { name: 'Лекция 1 — Язык и мир древнего земледельца.pdf', size: 24_326 }, true),
  preview: true,
  origin: 'import',
}, '/demo/lecture.pdf');
save({
  ...fileCard('demo-docx', 'ancient', 'Морфология глагола', { name: 'Задания — морфология глагола.docx', size: 1_129 }, true),
  preview: true,
  origin: 'import',
}, '/demo/exercises.docx');
save({
  ...fileCard('demo-pptx', 'linguistics', 'Лекция 2. Знаковая природа языка',
    { name: 'Знаки и символы.pptx', size: 10_723 }, true),
  preview: true,
  origin: 'import',
}, '/demo/slides.pptx');

export function documentSource(id: string, admin: boolean) {
  const entry = entries.get(id);
  if (!entry || (!entry.card.published && !(admin && isAdmin))) {
    throw new Error('Материал сейчас недоступен.');
  }
  if (id === 'demo-docx') return '/demo/exercises.pdf';
  if (id === 'demo-pptx') return '/demo/slides.pdf';
  if (entry.card.format === 'PDF') {
    return typeof entry.source === 'string' ? entry.source : URL.createObjectURL(entry.source);
  }
  throw new Error('Материал сейчас недоступен.');
}

export async function upload(path: UploadPath, subject: string, topic: string, file: File, note: string, key: string, onProgress: (progress: number) => void) {
  if (path === '/materials' && !isAdmin) throw new Error('Доступ только для администратора.');
  await new Promise((resolve) => setTimeout(resolve, 350));
  onProgress(60);
  await new Promise((resolve) => setTimeout(resolve, 500));
  onProgress(100);
  await new Promise((resolve) => setTimeout(resolve, 850));
  if (deleted.has(key)) throw new Error('Материал сейчас недоступен.');
  const card = entries.get(key)?.card ?? save(fileCard(key, subject, topic, file, path === '/materials'), file, note);
  if (path === '/proposals' && failUpload) {
    failUpload = false;
    throw new Error('Не удалось отправить. Попробуй ещё раз.');
  }
  return card;
}

export async function request(path: string, requestOptions: RequestInit) {
  const route = new URL(path, location.origin);
  switch (route.pathname) {
    case '/config': return Response.json({ maxUploadBytes: 150_000_000, maxNoteBytes: 128 * 1024 });
    case '/me': return Response.json({ isAdmin, canManageAdmins: isOwner });
    case '/subjects': return Response.json(subjects);
    case '/materials': return Response.json([...entries.values()].map(({ card }) => card).filter(({ published }) => published));
    case '/admin/materials': {
      if (!isAdmin) return Response.json({ message: 'Доступ только для администратора.' }, { status: 403 });
      const section = route.searchParams.get('section');
      const cards = [...entries.values()].map(({ card }) => card);
      if (section === 'queue') return Response.json(cards.filter(onReview).reverse());
      if (section === 'catalog') return Response.json(cards.filter((card) => !onReview(card)));
      return Response.json(cards);
    }
    case '/admin/members': return isOwner
      ? Response.json({ owner: '42', members: [...adminMembers] })
      : Response.json({ message: 'Списком управляет главный администратор.' }, { status: 403 });
  }
  const [, area, id, action] = route.pathname.split('/');
  if (area === 'admin' && id === 'members' && requestOptions.method === 'PUT') {
    if (!isOwner) return Response.json({ message: 'Списком управляет главный администратор.' }, { status: 403 });
    if (action === '42') return Response.json({ message: 'Главный администратор задаётся в настройках сервера.' }, { status: 400 });
    const { enabled } = JSON.parse(typeof requestOptions.body === 'string' ? requestOptions.body : '{}');
    if (enabled) adminMembers.add(action);
    else adminMembers.delete(action);
    return new Response(null, { status: 204 });
  }
  const entry = entries.get(area === 'admin' ? action : id);
  if (area === 'admin' && id === 'materials' && isAdmin && requestOptions.method === 'DELETE') {
    if (entry && !onReview(entry.card)) {
      entries.delete(action);
      deleted.add(action);
    }
    if (deleted.has(action)) return new Response(null, { status: 204 });
  }
  if (entry && area === 'admin' && id === 'materials' && isAdmin) {
    if (requestOptions.method === 'PUT') {
      const { published } = JSON.parse(typeof requestOptions.body === 'string' ? requestOptions.body : '{}');
      if (typeof published !== 'boolean') return Response.json({ message: 'Не удалось сохранить изменения.' }, { status: 400 });
      const card = { ...entry.card, published, ever_published: published ? true : entry.card.ever_published };
      return Response.json(save(card, entry.source, entry.note));
    }
    return Response.json({ file: entry.card, sender: 'Локальный просмотр' });
  }
  const privileged = route.searchParams.get('admin') === 'true';
  if (area === 'materials' && privileged && !isAdmin) {
    return Response.json({ message: 'Доступ только для администратора.' }, { status: 403 });
  }
  if (area === 'materials' && entry && (entry.card.published || privileged)) {
    if (action === 'note' && entry.note) return new Response(entry.note);
    if (action === 'text' && entry.card.format === 'TXT' && typeof entry.source !== 'string') return new Response(entry.source);
    if (action === 'link') {
      const url = typeof entry.source === 'string' ? entry.source : URL.createObjectURL(entry.source);
      return Response.json({ url, filename: entry.card.filename });
    }
    if (action === 'preview' && entry.card.preview) {
      const page = route.searchParams.get('page');
      const fragment = id === 'demo-pdf' && (page === '1' || page === '2') ? `/demo/lecture-${page}.png`
        : id === 'demo-docx' && page === null ? '/demo/exercises.txt' : null;
      if (fragment) return fetch(fragment, { signal: requestOptions.signal });
    }
  }
  return Response.json({ message: 'Материал сейчас недоступен.' }, { status: 404 });
}

function onReview(file: FileCard) {
  return file.origin === 'proposal' && file.ever_published === false && !file.published;
}
