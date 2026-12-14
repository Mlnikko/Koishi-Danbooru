import { Context, Schema } from 'koishi';

export const name: 'danbooru';
export const inject: { optional: ['http'] };

export type Rating = 'g' | 's' | 'q' | 'e';

export interface DailyPushRow {
  groupId: string;
  time?: string;
  count?: number;
  botId?: string;
}

export interface Config {
  aliases?: string[];
  ratings?: Rating[];
  excludedTags?: string[];
  enableBrowse?: boolean;
  allowedUsers?: string[];
  groupChat?: boolean;
  dailyPush?: DailyPushRow[];
  dataDir?: string;
  imagePreference?: 'sample' | 'original';
  /** Bytes, up to 5,000,000. */
  maxImageSize?: number;
  showArtist?: boolean;
  showSource?: boolean;
  showRating?: boolean;
  /** Milliseconds, 1,000–60,000. */
  requestTimeout?: number;
  maxConcurrency?: number;
}

export const Config: Schema<Config>;

export interface DanbooruPost {
  id: number;
  rating: Rating;
  tag_string?: string | null;
  tag_string_artist?: string;
  tag_string_character?: string;
  tag_string_copyright?: string;
  file_url?: string | null;
  large_file_url?: string | null;
  file_ext?: string;
  file_size?: number;
  image_width?: number;
  image_height?: number;
  score?: number;
  fav_count?: number;
  pixiv_id?: number | null;
  source?: string;
  created_at?: string;
  parent_id?: number | null;
  has_visible_children?: boolean;
  is_deleted?: boolean;
  is_banned?: boolean;
  is_pending?: boolean;
}

export interface ArtworkMedia {
  bytes: Buffer;
  mime: 'image/png' | 'image/jpeg';
  id: number;
  caption: string;
}

export type DanbooruErrorCode =
  | 'NOT_FOUND' | 'FILTERED' | 'RATE_LIMITED' | 'TIMEOUT' | 'INVALID_RESPONSE'
  | 'MEDIA_UNAVAILABLE' | 'FORBIDDEN' | 'INVALID_QUERY' | 'NETWORK_ERROR';

export class DanbooruError extends Error {
  readonly code: DanbooruErrorCode;
  readonly status?: number;
  constructor(code: DanbooruErrorCode, message?: string, options?: { status?: number; cause?: unknown });
}

export interface PageOptions {
  /** One-based, 1–1000. */
  page?: number;
  /** Defaults to 8, 1–100. */
  limit?: number;
}

export interface Page<T> {
  items: T[];
  page: number;
  limit: number;
  /** A full upstream page may have a successor even if filtering removed every item. */
  hasNext: boolean;
}

export interface PostItem extends DanbooruPost {
  tag_string: string;
  artist: string;
  /** One-based position in the original unfiltered list. */
  rank: number;
}

export interface ArtistCommentary {
  post_id?: number;
  original_title?: string | null;
  original_description?: string | null;
  translated_title?: string | null;
  translated_description?: string | null;
}

export interface DanbooruTag {
  id: number;
  name: string;
  category?: number;
  post_count?: number;
  is_deprecated?: boolean;
}

export interface DanbooruArtist {
  id: number;
  name: string;
  other_names?: string[] | null;
}

export interface DanbooruPool {
  id: number;
  name: string;
  category?: string;
  post_count?: number;
}

export interface WikiPage {
  id: number;
  title: string;
  body: string;
}

export interface HotSearch {
  term: string;
  count: number;
  rank: number;
}

export type TagQuery = string | readonly string[];
export type ChartScale = 'day' | 'week' | 'month';
export interface DirectoryQuery extends PageOptions { keyword?: string }
export interface RankingQuery extends PageOptions { date?: string }
export interface Ranking<T> extends Page<T> { date: string }

export interface DanbooruQueries {
  readonly posts: {
    search(options?: PageOptions & { tags?: TagQuery }): Promise<Page<PostItem>>;
    get(id: number): Promise<DanbooruPost>;
    /** Returns metadata only. Accepts at most two distinct draw tags. */
    random(options?: { tags?: readonly string[] }): Promise<DanbooruPost>;
    /** The site's count includes posts filtered by this plugin. */
    count(tags?: TagQuery): Promise<number>;
    commentary(id: number): Promise<ArtistCommentary | undefined>;
  };
  readonly tags: {
    search(options?: DirectoryQuery): Promise<Page<DanbooruTag>>;
    suggest(keyword: string): Promise<string[]>;
    related(query: string): Promise<string[]>;
  };
  readonly artists: {
    search(options?: DirectoryQuery): Promise<Page<DanbooruArtist>>;
    get(id: number, options?: PageOptions): Promise<DanbooruArtist & { urls: Page<string> }>;
  };
  readonly pools: {
    search(options?: DirectoryQuery): Promise<Page<DanbooruPool>>;
    get(id: number, options?: PageOptions): Promise<DanbooruPool & { posts: Page<PostItem> }>;
  };
  readonly rankings: {
    popular(options?: RankingQuery & { scale?: ChartScale }): Promise<Ranking<PostItem> & { scale: ChartScale }>;
    viewed(options?: RankingQuery): Promise<Ranking<PostItem>>;
    hot(options?: RankingQuery): Promise<Ranking<HotSearch>>;
  };
  readonly wiki: {
    get(titleOrId: string | number): Promise<WikiPage>;
  };
  readonly media: {
    /** Fetches current post metadata before downloading the file. */
    get(id: number): Promise<ArtworkMedia>;
    /** Uses an existing trusted metadata snapshot without refreshing it. */
    read(post: DanbooruPost): Promise<ArtworkMedia>;
  };
}

export interface DanbooruService extends DanbooruQueries {
  readonly config: {
    readonly ratings: readonly Rating[];
    readonly excludedTags: readonly string[];
    readonly enableBrowse: boolean;
  };
  readonly tagNamePattern: RegExp;
  /** Checks the content policy only. Does not require a publicly visible file URL. */
  isAllowed(post: DanbooruPost): boolean;
  lastClosedChart(scheduledAt: number): string;
  searchTags(keyword: string): Promise<string>;
  random(tags?: string[]): Promise<ArtworkMedia | string>;
  /** enableBrowse controls chat command registration. Consumers authorize their own callers. */
  browse(input: string): Promise<ArtworkMedia | string>;
  /** Refreshes metadata and returns only publicly visible posts allowed by this instance. */
  getPost(id: number): Promise<DanbooruPost | undefined>;
  /** Raw ranking in original order. Contains unfiltered posts. */
  popular(date?: string, scale?: ChartScale, limit?: number, page?: number): Promise<DanbooruPost[]>;
  /** deadline is an absolute performance.now() timestamp in milliseconds. */
  readArtwork(post: DanbooruPost, deadline?: number): Promise<ArtworkMedia | undefined>;
  formatError(err: unknown, allowSyntax?: boolean): string;
}

export function apply(ctx: Context, config?: Config): void;

declare module '@koishijs/core' {
  interface Context {
    danbooru: DanbooruService;
  }
}
