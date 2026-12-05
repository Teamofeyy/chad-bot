import type { FileCard } from './types';

const exercises = /(?:^|[^\p{L}])(?:задани[еяй]|упражнени[еяй]|вопросы|дз)(?=$|[^\p{L}])/iu;
const notes = /(?:^|[^\p{L}])конспект(?=$|[^\p{L}])/iu;
const lecture = /(?:^|[^\p{L}])лекци[яи](?=$|[^\p{L}])/iu;
const lectureNumber = /^лекци[яи]\s*\d+(?:\s*[-–]\s*\d+)?[.\s:–—-]+/iu;

export function fileLabel(file: FileCard) {
  const stem = file.filename.replace(/\.[^.]+$/, '').replace(/_+/g, ' ').trim();
  const questionTitle = stem.match(/вопросы для .+$/iu)?.[0];
  const topicTitle = file.topic.replace(lectureNumber, '') || file.topic;
  const nameInTopic = stem.length >= 8 && `${topicTitle.toLocaleLowerCase('ru')} `.startsWith(`${stem.toLocaleLowerCase('ru')} `);
  const kind = exercises.test(stem) ? 'Задания'
    : notes.test(stem) ? 'Конспект'
    : lecture.test(stem) || (nameInTopic && lecture.test(file.topic)) ? 'Лекция'
    : 'Материал';
  const useTopic = kind === 'Лекция' && lecture.test(file.topic)
    && (stem.length > 58 || /^лекци[яи]\s*\d+\p{L}/iu.test(stem));
  const name = useTopic ? topicTitle : stem.replace(lectureNumber, '').replace(/^(?:конспект|задани[еяй])\s*[:–—-]\s*/iu, '');
  const title = questionTitle ?? (name || topicTitle);
  const short = title.length > 62 ? `${title.slice(0, 60).replace(/\s+\S*$/, '')}…` : title;
  return { kind, title: short[0].toLocaleUpperCase('ru') + short.slice(1) };
}
