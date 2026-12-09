import { Context, Schema } from 'koishi';

export const name: 'danbooru';

export type Rating = 'g' | 's' | 'q' | 'e';

export interface DailyPushRow {
  groupId: string;
  time?: string;
  count?: number;
  botId?: string;
}

export interface Config {
  ratings?: Rating[];
  excludedTags?: string[];
  enableBrowse?: boolean;
  allowedUsers?: string[];
  groupChat?: boolean;
  dailyPush?: DailyPushRow[];
  dataDir?: string;
}

export const Config: Schema<Config>;

export interface DanbooruPost {
  id: number;
  rating: Rating;
  tag_string?: string;
  tag_string_artist?: string;
  tag_string_character?: string;
  tag_string_copyright?: string;
  file_url?: string;
  large_file_url?: string;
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

export interface DanbooruService {
  readonly config: {
    readonly ratings: readonly Rating[];
    readonly excludedTags: readonly string[];
    readonly enableBrowse: boolean;
  };
  readonly tagNamePattern: RegExp;
  isAllowed(post: DanbooruPost): boolean;
  lastClosedChart(scheduledAt: number): string;
  searchTags(keyword: string): Promise<string>;
  random(tags?: string[]): Promise<ArtworkMedia | string>;
  browse(input: string): Promise<ArtworkMedia | string>;
  getPost(id: number): Promise<DanbooruPost | undefined>;
  popular(date?: string, scale?: 'day' | 'week' | 'month', limit?: number, page?: number): Promise<DanbooruPost[]>;
  readArtwork(post: DanbooruPost, deadline?: number): Promise<ArtworkMedia | undefined>;
  formatError(err: Error, allowSyntax?: boolean): string;
}

export function apply(ctx: Context, config?: Config): void;

declare module '@koishijs/core' {
  interface Context {
    danbooru: DanbooruService;
  }
}
