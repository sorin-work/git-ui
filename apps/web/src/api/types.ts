// Shapes returned by the server.

export interface CommitBrief {
  sha: string;
  subject: string;
  author: string;
  date: string;
}

/** What the server allows; writes need WRITE_ACCESS. */
export interface Settings {
  writeAccess: boolean;
}

export interface RepoSummary {
  name: string;
  description: string | null;
  bare: boolean;
  defaultBranch: string | null;
  lastCommit: CommitBrief | null;
}

export interface Repo extends RepoSummary {
  branches: number;
  tags: number;
}

export type EntryType = 'tree' | 'blob' | 'commit';

export interface TreeEntry {
  name: string;
  path: string;
  type: EntryType;
  mode: string;
  sha: string;
  size: number | null;
}

export interface Tree {
  ref: string;
  commit: string;
  path: string;
  entries: TreeEntry[];
}

export interface Blob {
  ref: string;
  commit: string;
  path: string;
  name: string;
  language: string | null;
  image: boolean;
  size: number;
  binary: boolean;
  truncated: boolean;
  content: string | null;
}

export interface Person {
  name: string;
  email: string;
  date: string;
}

export interface CommitSummary {
  sha: string;
  shortSha: string;
  parents: string[];
  author: Person;
  committer: Person;
  subject: string;
}

export interface CommitDetail extends CommitSummary {
  body: string;
  coAuthors: { name: string; email: string }[];
}

export interface CommitPage {
  ref: string;
  commit: string;
  page: number;
  pageSize: number;
  hasMore: boolean;
  items: CommitSummary[];
}

export interface DiffLine {
  type: 'context' | 'add' | 'del';
  content: string;
  oldLine: number | null;
  newLine: number | null;
  noNewline?: boolean;
}

export interface Hunk {
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  section: string;
  lines: DiffLine[];
}

export interface FileDiff {
  path: string;
  oldPath: string | null;
  status: 'added' | 'deleted' | 'modified' | 'renamed' | 'copied';
  binary: boolean;
  additions: number;
  deletions: number;
  similarity: number | null;
  oldMode: string | null;
  newMode: string | null;
  hunks: Hunk[];
}

export interface DiffStats {
  files: number;
  additions: number;
  deletions: number;
}

export interface CommitWithDiff {
  commit: CommitDetail;
  files: FileDiff[];
  stats: DiffStats;
}

export interface BlameLine {
  number: number;
  content: string;
  sha: string;
  originalNumber: number;
}

export interface BlameCommit {
  author: string;
  email: string;
  date: string;
  summary: string;
}

export interface Blame {
  ref: string;
  commit: string;
  path: string;
  lines: BlameLine[];
  commits: Record<string, BlameCommit>;
}

export interface Comparison {
  base: { ref: string; commit: string };
  head: { ref: string; commit: string };
  mergeBase: string | null;
  aheadBy: number;
  behindBy: number;
  commits: CommitSummary[];
  truncated: boolean;
  files: FileDiff[];
  stats: DiffStats;
}

export interface SearchMatch {
  path: string;
  line: number;
  text: string;
}

export interface SearchResult {
  ref: string;
  commit: string;
  query: string;
  matches: SearchMatch[];
  truncated: boolean;
}

export interface Contributor {
  name: string;
  email: string;
  commits: number;
}

export interface WeekActivity {
  start: string;
  commits: number;
}

export interface Insights {
  ref: string;
  commit: string;
  contributors: Contributor[];
  activity: WeekActivity[];
}

export interface LanguageShare {
  name: string;
  color: string;
  bytes: number;
  percent: number;
}

export interface Branch {
  name: string;
  sha: string;
  date: string;
  subject: string;
  author: string;
  isDefault: boolean;
  ahead: number;
  behind: number;
}

export interface Tag {
  name: string;
  sha: string;
  date: string;
  annotated: boolean;
  subject: string;
}
