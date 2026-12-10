import { InternalServerErrorException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Repository } from 'typeorm';
import { MorningSong } from './entities/morning-song.entity';
import { MorningSongsService, parseIsoDuration } from './morning-songs.service';

// 실제 YouTube API는 호출하지 않고 global fetch를 mock한다.
describe('MorningSongsService.search', () => {
  let service: MorningSongsService;
  let fetchMock: jest.Mock<Promise<unknown>, [string]>;
  const originalFetch = global.fetch;

  const searchItem = (videoId: string) => ({
    id: { videoId },
    snippet: {
      title: `title-${videoId}`,
      channelTitle: `channel-${videoId}`,
      thumbnails: { default: { url: `https://img/${videoId}.jpg` } },
    },
  });

  const jsonRes = (body: unknown, ok = true) => ({
    ok,
    json: () => Promise.resolve(body),
  });

  // 후보 id와 ISO duration 목록으로 search/videos 응답을 순서대로 mock
  const mockYoutube = (videos: [string, string][]) => {
    fetchMock
      .mockResolvedValueOnce(
        jsonRes({ items: videos.map(([id]) => searchItem(id)) }),
      )
      .mockResolvedValueOnce(
        jsonRes({
          items: videos.map(([id, duration]) => ({
            id,
            contentDetails: { duration },
          })),
        }),
      );
  };

  beforeEach(() => {
    fetchMock = jest.fn<Promise<unknown>, [string]>();
    global.fetch = fetchMock as unknown as typeof fetch;
    service = new MorningSongsService(
      {} as Repository<MorningSong>,
      { get: () => 'test-key' } as unknown as ConfigService,
    );
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  it('119초는 제외, 120초/600초는 포함, 601초는 제외한다', async () => {
    mockYoutube([
      ['a119', 'PT1M59S'],
      ['b120', 'PT2M'],
      ['c600', 'PT10M'],
      ['d601', 'PT10M1S'],
    ]);

    const result = await service.search('노래');

    expect(result.map((r) => r.youtube_url)).toEqual([
      'https://www.youtube.com/watch?v=b120',
      'https://www.youtube.com/watch?v=c600',
    ]);
  });

  it('라이브(P0D)나 파싱 불가 값은 제외한다', async () => {
    mockYoutube([
      ['live', 'P0D'],
      ['bad', 'garbage'],
      ['ok', 'PT3M'],
    ]);

    const result = await service.search('노래');

    expect(result.map((r) => r.youtube_url)).toEqual([
      'https://www.youtube.com/watch?v=ok',
    ]);
  });

  it('검색 순위를 유지한 채 앞에서 5건만 반환하고 duration(초)을 포함한다', async () => {
    const ids = ['v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7'];
    // v1은 너무 짧아 제외 -> v2~v6이 남는다
    mockYoutube(
      ids.map((id, i): [string, string] =>
        id === 'v1' ? [id, 'PT30S'] : [id, `PT${i + 2}M1S`],
      ),
    );

    const result = await service.search('노래');

    expect(result.map((r) => r.youtube_url)).toEqual(
      ['v2', 'v3', 'v4', 'v5', 'v6'].map(
        (id) => `https://www.youtube.com/watch?v=${id}`,
      ),
    );
    expect(result[0]).toEqual({
      title: 'title-v2',
      youtube_url: 'https://www.youtube.com/watch?v=v2',
      thumbnail: 'https://img/v2.jpg',
      channel: 'channel-v2',
      duration: 3 * 60 + 1,
    });
    expect(result.map((r) => r.duration)).toEqual([181, 241, 301, 361, 421]);
  });

  it('search.list는 필터 파라미터로, videos.list는 후보 id를 콤마로 1번만 호출한다', async () => {
    mockYoutube([
      ['x1', 'PT3M'],
      ['x2', 'PT3M'],
    ]);

    await service.search('노래');

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const searchUrl = new URL(fetchMock.mock.calls[0][0]);
    expect(searchUrl.pathname).toBe('/youtube/v3/search');
    expect(Object.fromEntries(searchUrl.searchParams)).toMatchObject({
      part: 'snippet',
      type: 'video',
      videoEmbeddable: 'true',
      maxResults: '25',
      q: '노래',
    });
    expect(searchUrl.searchParams.has('videoCategoryId')).toBe(false);

    const videosUrl = new URL(fetchMock.mock.calls[1][0]);
    expect(videosUrl.pathname).toBe('/youtube/v3/videos');
    expect(videosUrl.searchParams.get('part')).toBe('contentDetails');
    expect(videosUrl.searchParams.get('id')).toBe('x1,x2');
  });

  it('검색 결과가 0건이면 videos.list를 호출하지 않고 빈 배열을 반환한다', async () => {
    fetchMock.mockResolvedValueOnce(jsonRes({ items: [] }));

    await expect(service.search('노래')).resolves.toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('search.list가 실패하면 500', async () => {
    fetchMock.mockResolvedValueOnce(jsonRes({}, false));

    await expect(service.search('노래')).rejects.toThrow(
      new InternalServerErrorException('유튜브 검색에 실패했습니다.'),
    );
  });

  it('videos.list가 실패하면 500', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonRes({ items: [searchItem('a')] }))
      .mockResolvedValueOnce(jsonRes({}, false));

    await expect(service.search('노래')).rejects.toThrow(
      new InternalServerErrorException('유튜브 검색에 실패했습니다.'),
    );
  });
});

describe('parseIsoDuration', () => {
  it.each([
    ['PT1H2M3S', 3723],
    ['PT10M', 600],
    ['PT45S', 45],
    ['P0D', 0],
    ['P1DT1S', 86401],
  ])('%s -> %d초', (iso, sec) => {
    expect(parseIsoDuration(iso)).toBe(sec);
  });

  it.each(['', 'abc', undefined])('%s -> null', (iso) => {
    expect(parseIsoDuration(iso)).toBeNull();
  });
});
