export type CritCommentScope = 'line' | 'file' | 'review';

export type CritReply = {
  id: string;
  body: string;
  author?: string;
};

export type CritComment = {
  id: string;
  scope: CritCommentScope;
  path?: string;
  start_line?: number;
  end_line?: number;
  body: string;
  quote?: string;
  anchor?: string;
  drifted?: boolean;
  author?: string;
  resolved?: boolean;
  replies?: CritReply[];
};

export type CritSessionInfo = {
  id: string;
  args: string[] | null;
  branch: string;
  pid: number;
  port: number;
  review_file: string;
};

export type CritStatusJson = {
  branch: string;
  daemon: {
    running: boolean;
    pid?: number;
    port?: number;
  };
  review_file: string;
  review_file_exists: boolean;
  sessions: CritSessionInfo[];
  vcs: string;
};

export type CritReviewFileData = {
  branch?: string;
  base_ref?: string;
  updated_at?: string;
  review_round?: number;
  share_url?: string;
  share_base_url?: string;
  review_comments?: Array<{
    id: string;
    body: string;
    author?: string;
    resolved?: boolean;
    replies?: CritReply[];
  }>;
  files?: Record<
    string,
    {
      status?: string;
      comments?: Array<{
        id: string;
        start_line?: number;
        end_line?: number;
        body: string;
        quote?: string;
        anchor?: string;
        drifted?: boolean;
        author?: string;
        resolved?: boolean;
        replies?: CritReply[];
      }>;
    }
  >;
};

export type CritRunningSessionFile = {
  pid: number;
  port: number;
  host: string;
  cwd: string;
  branch: string;
  review_path: string;
  started_at: string;
};

export type StoredReviewSummary = {
  id: string;
  branch: string;
  directory: string | null;
  age: string;
  openCount: number;
  round: number;
  reviewFile: string;
  running: boolean;
  port: number | null;
  url: string | null;
};

export type CritProjectState = {
  directory: string | null;
  critAvailable: boolean;
  vcs: string;
  branch: string;
  daemonRunning: boolean;
  daemonPort: number | null;
  daemonUrl: string | null;
  sessionId: string | null;
  reviewFile: string;
  reviewFileExists: boolean;
  round: number;
  shareUrl: string | null;
  comments: CritComment[];
  unresolvedCount: number;
  resolvedCount: number;
  lastError: string | null;
};

export type CritServicePrefs = {
  allowUnauthenticatedNetwork: boolean;
};

export type CritPanelState = {
  project: CritProjectState;
  storedReviews: StoredReviewSummary[];
  prefs: CritServicePrefs;
};
