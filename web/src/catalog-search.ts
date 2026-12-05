import type { FileCard, Subject } from './types';

export function searchCatalog(subjects: Subject[], materials: FileCard[], search: string) {
  const normalize = (value: string) => value.trim().normalize('NFC').toLocaleLowerCase('ru').replace(/\s+/g, ' ');
  const query = normalize(search);
  const words = query.split(' ');
  const matches = (value: string) => {
    const text = normalize(value);
    return words.every((word) => text.includes(word));
  };
  const topics = new Map<string, { file: FileCard; count: number }>();
  const exactFiles: FileCard[] = [];
  const files: FileCard[] = [];
  if (query) for (const file of materials) {
    if (matches(file.topic)) {
      const key = JSON.stringify([file.subject_id, file.topic]);
      const topic = topics.get(key);
      if (topic) topic.count += 1;
      else topics.set(key, { file, count: 1 });
    }
    if (normalize(file.filename) === query) exactFiles.push(file);
    else if (matches(file.filename)) files.push(file);
  }
  return {
    subjects: subjects.filter(({ title }) => matches(title)),
    topics: [...topics.values()],
    files: [...exactFiles, ...files],
    exactFile: exactFiles.length > 0,
  };
}
