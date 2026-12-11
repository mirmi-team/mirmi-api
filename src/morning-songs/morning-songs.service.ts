// src/morning-songs/morning-songs.service.ts
import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
  InternalServerErrorException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import { MorningSong } from './entities/morning-song.entity';
import { CreateMorningSongDto } from './dto/create-morning-song.dto';

export interface YoutubeSearchResult {
  title: string;
  youtube_url: string;
  thumbnail: string;
  channel: string;
  // 영상 길이(초)
  duration: number;
}

interface YoutubeSearchApiItem {
  id: { videoId: string };
  snippet: {
    title: string;
    channelTitle: string;
    thumbnails: { default: { url: string } };
  };
}

interface YoutubeSearchApiResponse {
  items?: YoutubeSearchApiItem[];
}

interface YoutubeVideosApiResponse {
  items?: { id: string; contentDetails?: { duration?: string } }[];
}

const SEARCH_CANDIDATES = 25;
const MAX_RESULTS = 5;
const MIN_DURATION_SEC = 120;
const MAX_DURATION_SEC = 600;

// ISO 8601 duration(PT#H#M#S, 일 단위 포함)을 초로 변환. 파싱 불가면 null
export function parseIsoDuration(iso: string | undefined): number | null {
  if (!iso) return null;
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(iso);
  if (!m) return null;
  const [, d, h, min, sec] = m;
  return (
    Number(d ?? 0) * 86400 +
    Number(h ?? 0) * 3600 +
    Number(min ?? 0) * 60 +
    Number(sec ?? 0)
  );
}

@Injectable()
export class MorningSongsService {
  constructor(
    @InjectRepository(MorningSong)
    private morningSongRepository: Repository<MorningSong>,
    private configService: ConfigService,
  ) {}

  // 유튜브 노래 검색
  // YouTube Data API 쿼터: search.list 호출당 100, videos.list 호출당 1 (일일 기본 10,000)
  // 검색 1회 = search.list 1회 + videos.list 1회 = 101 쿼터
  async search(q: string): Promise<YoutubeSearchResult[]> {
    if (!q) {
      throw new BadRequestException('검색어를 입력해주세요.');
    }

    const apiKey = this.configService.get<string>('YOUTUBE_API_KEY') ?? '';

    // 1단계: 후보 25건 검색 (퍼갈 수 있는 영상만)
    const searchUrl = new URL('https://www.googleapis.com/youtube/v3/search');
    searchUrl.searchParams.set('part', 'snippet');
    searchUrl.searchParams.set('type', 'video');
    searchUrl.searchParams.set('videoEmbeddable', 'true');
    searchUrl.searchParams.set('maxResults', String(SEARCH_CANDIDATES));
    searchUrl.searchParams.set('q', q);
    searchUrl.searchParams.set('key', apiKey);

    const searchRes = await fetch(searchUrl.toString());
    if (!searchRes.ok) {
      throw new InternalServerErrorException('유튜브 검색에 실패했습니다.');
    }
    const searchData = (await searchRes.json()) as YoutubeSearchApiResponse;
    const candidates = searchData.items ?? [];
    if (candidates.length === 0) {
      return [];
    }

    // 2단계: 후보 전체의 길이를 videos.list 1회로 조회
    const videosUrl = new URL('https://www.googleapis.com/youtube/v3/videos');
    videosUrl.searchParams.set('part', 'contentDetails');
    videosUrl.searchParams.set(
      'id',
      candidates.map((item) => item.id.videoId).join(','),
    );
    videosUrl.searchParams.set('key', apiKey);

    const videosRes = await fetch(videosUrl.toString());
    if (!videosRes.ok) {
      throw new InternalServerErrorException('유튜브 검색에 실패했습니다.');
    }
    const videosData = (await videosRes.json()) as YoutubeVideosApiResponse;

    const durationById = new Map<string, number>();
    for (const video of videosData.items ?? []) {
      const seconds = parseIsoDuration(video.contentDetails?.duration);
      if (seconds !== null) durationById.set(video.id, seconds);
    }

    // 검색 순위를 유지한 채 120~600초(라이브 P0D 등 파싱 불가/0초 제외)만 앞에서 5건
    const results: YoutubeSearchResult[] = [];
    for (const item of candidates) {
      const duration = durationById.get(item.id.videoId);
      if (
        duration === undefined ||
        duration < MIN_DURATION_SEC ||
        duration > MAX_DURATION_SEC
      ) {
        continue;
      }
      results.push({
        title: item.snippet.title,
        youtube_url: `https://www.youtube.com/watch?v=${item.id.videoId}`,
        thumbnail: item.snippet.thumbnails.default.url,
        channel: item.snippet.channelTitle,
        duration,
      });
      if (results.length === MAX_RESULTS) break;
    }
    return results;
  }

  // 아침 노래 신청
  async create(dto: CreateMorningSongDto, userId: number) {
    const play_date = this.getTomorrowKst();

    const count = await this.morningSongRepository.count({
      where: { play_date },
    });

    if (count >= 10) {
      throw new BadRequestException(
        '해당 날짜의 기상송이 모두 마감되었습니다.',
      );
    }

    const lastSong = await this.morningSongRepository.findOne({
      where: { play_date },
      order: { play_order: 'DESC' },
    });
    const nextPlayOrder = (lastSong?.play_order ?? 0) + 1;

    const morningSong = this.morningSongRepository.create({
      user_id: userId,
      song_name: dto.song_name,
      youtube_url: dto.youtube_url,
      thumbnail: dto.thumbnail,
      play_date,
      play_order: nextPlayOrder,
    });

    return await this.morningSongRepository.save(morningSong);
  }

  // 내 신청 내역 조회
  async findMine(userId: number) {
    return await this.morningSongRepository.find({
      where: { user_id: userId },
      order: { play_date: 'DESC', play_order: 'ASC' },
    });
  }

  // 내 신청 삭제
  async remove(id: number, userId: number) {
    const morningSong = await this.morningSongRepository.findOne({
      where: { id },
    });
    if (!morningSong) {
      throw new NotFoundException('신청 내역을 찾을 수 없습니다.');
    }
    if (morningSong.user_id !== userId) {
      throw new ForbiddenException('본인이 신청한 곡만 삭제할 수 있습니다.');
    }

    await this.morningSongRepository.delete(id);
    return { message: '신청이 삭제되었습니다.' };
  }

  // 오늘 신청곡 조회 (KST 기준)
  async findToday() {
    const todayKst = this.getTodayKst();
    return await this.morningSongRepository.find({
      where: { play_date: todayKst },
      order: { play_order: 'ASC' },
    });
  }

  // 내일 신청곡 조회 (KST 기준)
  async findTomorrow() {
    const tomorrowKst = this.getTomorrowKst();
    return await this.morningSongRepository.find({
      where: { play_date: tomorrowKst },
      order: { play_order: 'ASC' },
    });
  }

  // 관리자 - 날짜별 신청 목록 조회
  async findByDateForAdmin(date: string) {
    if (!date) {
      throw new BadRequestException('date 파라미터가 필요합니다.');
    }

    return await this.morningSongRepository.find({
      where: { play_date: date },
      order: { play_order: 'ASC' },
    });
  }

  // 관리자 - 삭제
  async removeByAdmin(id: number) {
    const morningSong = await this.morningSongRepository.findOne({
      where: { id },
    });
    if (!morningSong) {
      throw new NotFoundException('신청 내역을 찾을 수 없습니다.');
    }

    await this.morningSongRepository.delete(id);
    return { message: '신청이 삭제되었습니다.' };
  }

  private getTodayKst(): string {
    const now = new Date();
    const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
    return kst.toISOString().slice(0, 10);
  }

  private getTomorrowKst(): string {
    const tomorrow = new Date();
    tomorrow.setHours(tomorrow.getHours() + 9); // KST
    tomorrow.setDate(tomorrow.getDate() + 1);
    return tomorrow.toISOString().split('T')[0];
  }
}
