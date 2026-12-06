export interface Subject {
  id: string;
  title: string;
  topics: string[];
}

export type FileFormat = 'PDF' | 'PPTX' | 'DOCX' | 'TXT';
export type MaterialOrigin = 'proposal' | 'import' | 'manual';
export type AdminSection = 'queue' | 'catalog';

export interface FileCard {
  id: string;
  subject_id: string;
  subject: string;
  topic: string;
  filename: string;
  format: FileFormat;
  size: number;
  published: boolean;
  ever_published: boolean | null;
  origin: MaterialOrigin;
  preview?: boolean;
  has_note?: boolean;
}

export interface AppConfig {
  botUrl?: string;
  maxUploadBytes: number;
  maxNoteBytes?: number;
}

export interface AppProfile {
  isAdmin: boolean;
  canManageAdmins: boolean;
}

export interface AdminMembers {
  owner: string;
  members: string[];
}

export type Field = 'subject' | 'topic' | 'text' | 'file';
export type GuideLink = [label: string, url: string];

export interface GuideCard {
  title: string;
  heading?: string;
  subtitle: string;
  text: string;
  primary?: GuideLink;
  links?: GuideLink[];
  details?: { title: string; text: string; links: GuideLink[] }[];
}
