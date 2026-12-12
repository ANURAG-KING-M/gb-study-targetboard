export interface Course {
  id: string;
  name: string;
  title?: string;
  group?: string;
  enrollments?: number;
  total_folders?: number;
  total_videos?: number;
  total_pdfs?: number;
  total_tests?: number;
  total_content?: number;
  api_url?: string;
  thumbnail?: string;
  examLogo?: string;
  teacherName?: string;
  isPaid?: boolean;
  price?: number;
  mrp?: number;
  enrolled?: boolean;
  synced?: boolean;
  unlockedForAll?: boolean;
  description?: string;
  features?: string[];
  validity?: string;
}

export interface LectureVideo {
  title: string;
  asset: string;
  isLive?: boolean;
  isDemo?: boolean;
  thumbnail?: string;
  duration?: string;
  dateAndTime?: string;
  pdfLink?: string;
  streamUrl?: string;
  streamType?: 'hls' | 'mp4' | 'youtube' | 'direct' | 'tpstreams';
  fallbackUrls?: string[];
}

export interface ActiveVideoState {
  assetId: string;
  title: string;
  courseTitle?: string;
  index?: number;
  embedUrl?: string;
  videoUrl?: string;
  fallbackUrls?: string[];
  streamType?: 'hls' | 'mp4' | 'youtube' | 'direct' | 'tpstreams';
  loading?: boolean;
  error?: string;
  requiresAuth?: boolean;
}

export interface LecturePdf {
  title: string;
  link?: string;
  url?: string;
  thumbnail?: string;
  dateAndTime?: string;
}

export interface TreeNode {
  id: string;
  name: string;
  thumbnail?: string;
  dateAndTime?: string;
  children?: TreeNode[];
  videos?: LectureVideo[];
  pdfs?: LecturePdf[];
  tests?: any[];
  total_items?: number;
}

export interface BatchDailyNotice {
  id: string;
  title: string;
  author?: string;
  addedOn?: string;
  summary?: string;
  links: string[];
}

export interface CourseDetailResponse {
  status: string;
  code: number;
  action: string;
  course_id: string;
  course: Course;
  tree: TreeNode[];
  raw_tree?: any;
  catalog?: Record<string, any>;
  folder_content?: any;
  liveClasses?: LiveClassItem[];
  dailyUpdates?: BatchDailyNotice[];
}

export interface SearchIndexItem {
  id: string;
  name: string;
  title?: string;
  group?: string;
  enrollments?: number;
  total_videos?: number;
  total_pdfs?: number;
  thumbnail: string;
  lecturesCount: number;
  sampleLectures?: Array<{
    title: string;
    asset?: string;
    path: string;
    type: 'video' | 'pdf';
  }>;
}

export interface LiveClassItem {
  id: string;
  title: string;
  courseId: string;
  courseName: string;
  chapterName?: string;
  thumbnail?: string;
  asset: string;
  pdfLink?: string;
  startTime?: string;
  status: 'live' | 'upcoming' | 'recorded';
  isLive?: boolean;
  streamUrl?: string;
  streamType?: 'hls' | 'mp4' | 'youtube' | 'direct' | 'tpstreams';
  fallbackUrls?: string[];
  liveStatus?: 'live' | 'upcoming' | 'recorded';
  dateAndTime?: string;
  duration?: string;
}

export interface DailyUpdateCA {
  id: string;
  title: string;
  date?: string;
  thumbnail?: string;
  pdfLink: string;
}

export interface DailyUpdateMagazine {
  id: string;
  title: string;
  description?: string;
  thumbnail?: string;
  pdfLink: string;
  isSample?: boolean;
}

export interface DailyUpdateNotice {
  id: string;
  title: string;
  date?: string;
  description?: string;
  pdfLink?: string;
}

export interface DailyUpdatesResponse {
  status: string;
  currentAffairs: DailyUpdateCA[];
  magazines: DailyUpdateMagazine[];
  notices: DailyUpdateNotice[];
}

