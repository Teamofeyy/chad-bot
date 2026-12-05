import assert from 'node:assert/strict';
import { test } from 'node:test';
import { searchCatalog } from './catalog-search.ts';

test('поиск по предмету, теме и имени файла без учёта регистра', () => {
  const subject = { id: 'linguistics', title: 'Основы языкознания', topics: ['Знаки'] };
  const lecture = { id: '1', subject_id: subject.id, topic: 'Знаки', filename: 'Лекция.DOCX' };
  const transcript = { ...lecture, id: '2', filename: 'Расшифровка.txt' };
  const files = [lecture, transcript];
  assert.deepEqual(searchCatalog([subject], files, ' ЯЗЫКОЗНАНИЯ ').subjects, [subject]);
  assert.deepEqual(searchCatalog([subject], files, 'ЗНАКИ').topics, [{ file: lecture, count: 2 }]);
  assert.deepEqual(searchCatalog([subject], files, 'лекция.docx').files, [lecture]);
  assert.deepEqual(searchCatalog([subject], files, ' '), { subjects: [subject], topics: [], files: [], exactFile: false });
  assert.deepEqual(searchCatalog([subject], files, 'несуществующее'), { subjects: [], topics: [], files: [], exactFile: false });
});

test('поиск по всем словам и приоритет точного имени файла', () => {
  const lecture = { id: '1', subject_id: 'linguistics', topic: 'Лекция 1. Языкознание как наука', filename: 'Языкознание.txt' };
  const notes = { ...lecture, id: '2', filename: 'Конспект — языкознание.txt' };
  const other = { ...lecture, id: '3', subject_id: 'other' };
  const files = [notes, lecture, other];
  for (const query of ['языкознание наука', 'наука  ЯЗЫКОЗНАНИЕ']) {
    assert.deepEqual(searchCatalog([], files, query).topics, [{ file: notes, count: 2 }, { file: other, count: 1 }]);
  }
  assert.deepEqual(searchCatalog([], files, 'языкознание химия').topics, []);
  const exact = searchCatalog([], files, 'ЯЗЫКОЗНАНИЕ.TXT');
  assert.equal(exact.exactFile, true);
  assert.deepEqual(exact.files, [lecture, other, notes]);
});
