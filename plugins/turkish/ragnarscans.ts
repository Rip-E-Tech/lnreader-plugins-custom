import { fetchApi } from '@libs/fetch';
import { Plugin } from '@/types/plugin';
import { load as parseHTML } from 'cheerio';
import { NovelStatus } from '@libs/novelStatus';

class RagnarScans implements Plugin.PluginBase {
  id = 'ragnarscans';
  name = 'Ragnar Scans';
  icon = 'src/tr/ragnarscans/icon.png';
  site = 'https://ragnarscans2.com';
  version = '1.1.0';

  private toPath(href: string): string {
    const value = (href || '').trim();
    if (!value) return '';
    const withoutOrigin = value.replace(/^https?:\/\/[^/]+/i, '');
    const path = withoutOrigin.split(/[?#]/, 1)[0];
    return path.startsWith('/') ? path : `/${path}`;
  }

  private parseList(html: string): Plugin.NovelItem[] {
    const $ = parseHTML(html);
    const novels: Plugin.NovelItem[] = [];
    const seen = new Set<string>();

    $('a[href*="/novel/"]').each((_, el) => {
      const a = $(el);
      const href = this.toPath(a.attr('href') || '');

      if (
        !/^\/novel\/[^/]+\/?$/.test(href) ||
        href.startsWith('/novel/page/')
      ) {
        return;
      }

      const img = a.find('img').first();
      if (!img.length || seen.has(href)) return;

      const cover =
        img.attr('data-src') || img.attr('data-lazy-src') || img.attr('src');

      const name = (img.attr('alt') || a.attr('title') || a.text() || '')
        .replace(/için kapak görseli/i, '')
        .replace(/\s+/g, ' ')
        .trim();

      if (!name) return;

      const novelPath = href.endsWith('/') ? href : `${href}/`;
      seen.add(novelPath);
      novels.push({ name, path: novelPath, cover });
    });

    return novels;
  }

  async popularNovels(
    pageNo: number,
    _options: Plugin.PopularNovelsOptions,
  ): Promise<Plugin.NovelItem[]> {
    const url =
      pageNo > 1 ? `${this.site}/novel/page/${pageNo}/` : `${this.site}/novel/`;

    const html = await fetchApi(url).then(r => r.text());
    return this.parseList(html);
  }

  async parseNovel(novelPath: string): Promise<Plugin.SourceNovel> {
    const url = this.site + novelPath;
    const res = await fetchApi(url);
    const html = await res.text();
    const $ = parseHTML(html);

    const novel: Plugin.SourceNovel = {
      path: novelPath,
      name: $('h1').first().text().trim() || 'Untitled',
      cover: $('meta[property="og:image"]').attr('content'),
    };

    const ozet = $('h2')
      .filter((_, el) => $(el).text().trim() === 'Özet')
      .first();

    if (ozet.length) {
      const parts: string[] = [];
      let node = ozet.next();

      while (node.length && !/^h[1-6]$/i.test(node.prop('tagName') || '')) {
        parts.push(node.text().trim());
        node = node.next();
      }

      novel.summary = parts.filter(Boolean).join('\n\n');
    }

    if (!novel.summary) {
      novel.summary = $('meta[property="og:description"]').attr('content');
    }

    const bodyText = $('body').text();

    if (/Tamamland/i.test(bodyText) && !/Devam Edi/i.test(bodyText)) {
      novel.status = NovelStatus.Completed;
    } else if (/Devam Edi/i.test(bodyText)) {
      novel.status = NovelStatus.Ongoing;
    }

    const genres: string[] = [];

    $('a[href*="/genre/"]').each((_, el) => {
      const g = $(el).text().trim();
      if (g && !genres.includes(g)) genres.push(g);
    });

    if (genres.length) novel.genres = genres.join(',');

    const chapters: Plugin.ChapterItem[] = [];
    const seenChapters = new Set<string>();

    $('a[href*="/bolum-"]').each((_, el) => {
      const a = $(el);
      const href = this.toPath(a.attr('href') || '');
      const match = href.match(/\/bolum-(\d+(?:[.,]\d+)?)(?:\/|$)/i);

      if (!href || !match || !href.includes('/novel/')) return;
      if (seenChapters.has(href)) return;

      const number = Number(match[1].replace(',', '.'));
      const label = a.text().replace(/\s+/g, ' ').trim();

      seenChapters.add(href);

      chapters.push({
        name: label || `Bölüm ${number}`,
        path: href.endsWith('/') ? href : `${href}/`,
        chapterNumber: Number.isFinite(number) ? number : undefined,
      });
    });

    chapters.sort((a, b) => (a.chapterNumber ?? 0) - (b.chapterNumber ?? 0));

    if (!chapters.length) {
      throw new Error(
        'Bolum bulunamadi: http=' +
          res.status +
          ' baslik=' +
          ($('title').first().text() || '').slice(0, 60) +
          ' uzunluk=' +
          html.length,
      );
    }

    novel.chapters = chapters;
    return novel;
  }

  async parseChapter(chapterPath: string): Promise<string> {
    const path = this.toPath(String(chapterPath || ''));

    if (!path.includes('/novel/') || !path.includes('/bolum-')) {
      throw new Error('Gecersiz bolum yolu: ' + chapterPath);
    }

    const res = await fetchApi(this.site + path);
    const html = await res.text();
    const $ = parseHTML(html);

    $(
      'script, style, noscript, ins, iframe, form, button, nav, header, footer',
    ).remove();
    $(
      '[class*="share"], [id*="share"], [class*="social"], [id*="social"]',
    ).remove();
    $(
      '[class*="comment"], [id*="comment"], [class*="related"], [id*="related"]',
    ).remove();

    const contentSelectors = [
      '#chapter-content',
      '.chapter-content',
      '.reading-content',
      '.reading-area',
      '.reading-container',
      '.entry-content',
      '.post-content',
      '.chapter-body',
      '.text-left',
      'article',
      'main',
    ];

    for (const selector of contentSelectors) {
      const candidate = $(selector).first();
      if (!candidate.length) continue;

      const text = candidate.text().replace(/\s+/g, ' ').trim();
      const paragraphs = candidate.find('p').length;

      if (
        text.length > 200 &&
        (paragraphs >= 1 || selector === '#chapter-content')
      ) {
        return candidate.html() || '';
      }
    }

    let bestHtml = '';
    let bestScore = 0;

    $('div, section').each((_, el) => {
      const candidate = $(el);
      const text = candidate.text().replace(/\s+/g, ' ').trim();
      const paragraphs = candidate.find('p').length;

      if (text.length < 200 || text.length > 100000 || paragraphs < 2) return;

      const score = paragraphs * 100 + Math.min(text.length, 20000);

      if (score > bestScore) {
        bestScore = score;
        bestHtml = candidate.html() || '';
      }
    });

    if (bestHtml) return bestHtml;

    const title = $('title')
      .first()
      .text()
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80);
    const bodyText = $('body').text().replace(/\s+/g, ' ').trim();

    throw new Error(
      'Bolum metni bulunamadi: http=' +
        res.status +
        ' baslik=' +
        title +
        ' uzunluk=' +
        html.length +
        ' p=' +
        $('p').length +
        ' govde=' +
        bodyText.slice(0, 180),
    );
  }

  async searchNovels(
    searchTerm: string,
    pageNo: number,
  ): Promise<Plugin.NovelItem[]> {
    const page = pageNo > 1 ? `page/${pageNo}/` : '';
    const url = `${this.site}/${page}?s=${encodeURIComponent(searchTerm)}`;
    const html = await fetchApi(url).then(r => r.text());

    return this.parseList(html);
  }
}

export default new RagnarScans();
