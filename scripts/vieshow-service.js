const { logScrapeResult } = require("./scrape-log");

const SHOW_TIMES_PAGE = "https://www.vscinemas.com.tw/ShowTimes/";
const SHOW_TIMES_API =
  "https://www.vscinemas.com.tw/ShowTimes//ShowTimes/GetShowTimes";
const CINEMA_DICT_API = "https://www.vscinemas.com.tw/api/GetLstDicCinema";
const THEATER_INDEX_PAGES = [
  "https://www.vscinemas.com.tw/theater/index.aspx",
  "https://www.vscinemas.com.tw/theater/index2.aspx",
];

const SITE_ORIGIN = "https://www.vscinemas.com.tw";

// 帶上像真瀏覽器的 header，避免被 vieshow 反爬以「缺 header」為由回 403。
const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "Accept-Language": "zh-TW,zh;q=0.9,en;q=0.8",
  Referer: `${SITE_ORIGIN}/`,
};

// 在 BROWSER_HEADERS 之上疊加（或覆寫）額外 header，供個別請求使用。
function buildHeaders(extra = {}) {
  return { ...BROWSER_HEADERS, ...extra };
}

// vieshow 會封鎖機房（如 AWS）出口 IP 而回 403。設定 VIESHOW_PROXY（例如
// http://user:pass@host:port）即可讓所有請求改走 proxy 繞過被 ban 的 IP；
// 未設定時回傳 undefined，fetch 維持原本的直連行為。
let cachedDispatcher;
let dispatcherResolved = false;
function getDispatcher() {
  if (dispatcherResolved) return cachedDispatcher;
  dispatcherResolved = true;
  const proxyUrl = (process.env.VIESHOW_PROXY || "").trim();
  if (proxyUrl) {
    const { ProxyAgent } = require("undici");
    cachedDispatcher = new ProxyAgent(proxyUrl);
  }
  return cachedDispatcher;
}

// 包一層 fetch：自動帶上 proxy dispatcher（若有設定）。
function vsFetch(url, options = {}) {
  const dispatcher = getDispatcher();
  return dispatcher ? fetch(url, { ...options, dispatcher }) : fetch(url, options);
}

function cleanText(text) {
  return text.replace(/\s+/g, " ").trim();
}

function stripTags(text) {
  return text.replace(/<[^>]*>/g, "");
}

function normalizeCinemaName(name) {
  return cleanText(name)
    .toLowerCase()
    .replace(/[()（）\[\]【】\-_.:：]/g, "")
    .replace(/\s+/g, "");
}

function formatDate(date) {
  const y = String(date.getFullYear());
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function formatDateTime(date) {
  const ymd = formatDate(date);
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  const ss = String(date.getSeconds()).padStart(2, "0");
  return `${ymd} ${hh}:${mm}:${ss}`;
}

function resolveTargetDate(dateText = null) {
  if (!dateText) {
    const now = new Date();
    return { dateObj: now, scheduleDate: formatDate(now) };
  }
  const m = cleanText(dateText).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) {
    throw new Error("date 格式錯誤，請使用 yyyy-mm-dd");
  }
  const dateObj = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return { dateObj, scheduleDate: `${m[1]}-${m[2]}-${m[3]}` };
}

function parseDateEn(dateEn) {
  const match = cleanText(dateEn).match(/^(\d{2})\/(\d{2})/);
  if (!match) return null;
  return {
    month: Number(match[1]),
    day: Number(match[2]),
  };
}

function isTargetDateEn(dateEn, targetDate) {
  const parsed = parseDateEn(dateEn);
  if (!parsed) return false;
  return parsed.month === targetDate.getMonth() + 1 && parsed.day === targetDate.getDate();
}

function buildStartedAt(scheduleDate, timeText) {
  const match = cleanText(timeText).match(/^(\d{2}):(\d{2})$/);
  if (!match) return null;
  return `${scheduleDate} ${match[1]}:${match[2]}:00`;
}

function simplifyMovieName(name) {
  return cleanText(name)
    .replace(/^\([^)]*\)\s*/g, "")
    .replace(/\s*\([^)]*級\)\s*$/g, "")
    .replace(/^[.\-_:：、，。!！?？"']+/g, "")
    .trim();
}

function extractCinemaList(html) {
  const selectMatch = html.match(
    /<select[^>]*id=["']CinemaNameTWInfoF["'][^>]*>([\s\S]*?)<\/select>/i
  );

  if (!selectMatch) {
    throw new Error("找不到 id=CinemaNameTWInfoF 的元素");
  }

  const optionRegex = /<option\s+value="([^"]*)">([\s\S]*?)<\/option>/gi;
  const cinemas = [];
  let match;

  while ((match = optionRegex.exec(selectMatch[1])) !== null) {
    const code = cleanText(match[1]);
    const name = cleanText(match[2]);
    if (!code) continue;

    cinemas.push({ code, name });
  }

  return cinemas;
}

function parseMovieInfo(html) {
  const movieRegex =
    /<strong class="col-xs-12 LangTW MovieName">\s*([\s\S]*?)\s*<\/strong>\s*<strong class="col-xs-12 LangEN MovieName">\s*([\s\S]*?)\s*<\/strong>([\s\S]*?)(?=<strong class="col-xs-12 LangTW MovieName">|$)/gi;

  const dateRegex =
    /<strong class="col-xs-12 LangTW RealShowDate">\s*([\s\S]*?)\s*<\/strong>\s*<strong class="col-xs-12 LangEN RealShowDate">\s*([\s\S]*?)\s*<\/strong>([\s\S]*?)(?=<strong class="col-xs-12 LangTW RealShowDate">|$)/gi;

  const movies = [];
  let movieMatch;

  while ((movieMatch = movieRegex.exec(html)) !== null) {
    const movieNameTw = cleanText(movieMatch[1]);
    const movieNameEn = cleanText(movieMatch[2]);
    const movieBody = movieMatch[3];

    const showDates = [];
    let dateMatch;

    while ((dateMatch = dateRegex.exec(movieBody)) !== null) {
      const dateTw = cleanText(dateMatch[1]);
      const dateEn = cleanText(dateMatch[2]);
      const dateSectionHtml = dateMatch[3];
      const times = (dateSectionHtml.match(/\d{2}:\d{2}/g) || []).map(cleanText);

      showDates.push({ dateTw, dateEn, times });
    }

    movies.push({
      movieNameTw,
      movieNameEn,
      showDates,
    });
  }

  return movies;
}

async function getAllCinemas() {
  const pageResponse = await vsFetch(SHOW_TIMES_PAGE, {
    headers: buildHeaders(),
  });
  if (!pageResponse.ok) {
    throw new Error(`取得戲院清單失敗: HTTP ${pageResponse.status}`);
  }

  const html = await pageResponse.text();
  return extractCinemaList(html);
}

async function getCinemaMovies(cinema) {
  const response = await vsFetch(SHOW_TIMES_API, {
    method: "POST",
    headers: buildHeaders({
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      "X-Requested-With": "XMLHttpRequest",
      Origin: SITE_ORIGIN,
      Referer: SHOW_TIMES_PAGE,
    }),
    body: new URLSearchParams({ CinemaCode: cinema.code }).toString(),
  });

  if (!response.ok) {
    throw new Error(`取得 ${cinema.code} 場次失敗: HTTP ${response.status}`);
  }

  const html = await response.text();
  const movies = parseMovieInfo(html);

  return {
    cinemaCode: cinema.code,
    cinemaName: cinema.name,
    movieCount: movies.length,
    movies,
  };
}

async function getCinemaMetaMap() {
  const [cinemaDictResponse, ...theaterPageResponses] = await Promise.all([
    vsFetch(CINEMA_DICT_API, {
      headers: buildHeaders({ "X-Requested-With": "XMLHttpRequest" }),
    }),
    ...THEATER_INDEX_PAGES.map((url) => vsFetch(url, { headers: buildHeaders() })),
  ]);

  if (!cinemaDictResponse.ok) {
    throw new Error(`取得戲院字典失敗: HTTP ${cinemaDictResponse.status}`);
  }

  for (const pageResponse of theaterPageResponses) {
    if (!pageResponse.ok) {
      throw new Error(`取得影城頁面失敗: HTTP ${pageResponse.status}`);
    }
  }

  const dictItems = await cinemaDictResponse.json();
  const theaterHtmlPages = await Promise.all(
    theaterPageResponses.map((item) => item.text())
  );

  const theaterNameToMeta = new Map();
  const theaterRegex =
    /<h2><a href="detail2?\.aspx\?id=\d+">([\s\S]*?)<\/a><\/h2>[\s\S]*?<p class="icon-marker">影城地址：([\s\S]*?)<\/p>[\s\S]*?<p class="icon-phone">服務專線：([\s\S]*?)<\/p>/gi;

  for (const theaterHtml of theaterHtmlPages) {
    let theaterMatch;
    while ((theaterMatch = theaterRegex.exec(theaterHtml)) !== null) {
      const theaterName = cleanText(theaterMatch[1]);
      const address = cleanText(theaterMatch[2]);
      const phone = cleanText(stripTags(theaterMatch[3]));
      theaterNameToMeta.set(normalizeCinemaName(theaterName), { address, phone });
    }
  }

  const codeToMeta = new Map();
  for (const item of dictItems) {
    const text = cleanText(item?.strText || "");
    const value = cleanText(item?.strValue || "");
    const [cinemaIdRaw, cinemaCodeRaw] = value.split("|");
    const cinemaId = cleanText(cinemaIdRaw || "");
    const cinemaCode = cleanText(cinemaCodeRaw || "");
    if (!cinemaCode) continue;
    const cinemaNameNormalized = normalizeCinemaName(text);

    codeToMeta.set(cinemaCode, {
      cinemaId: cinemaId || null,
      cinemaNameFromApi: text || null,
      cinemaAddress: theaterNameToMeta.get(cinemaNameNormalized)?.address || null,
      cinemaPhone: theaterNameToMeta.get(cinemaNameNormalized)?.phone || null,
    });
  }

  const addressByCinemaId = new Map();
  const phoneByCinemaId = new Map();
  for (const meta of codeToMeta.values()) {
    if (!meta.cinemaId) continue;
    if (meta.cinemaAddress) {
      addressByCinemaId.set(meta.cinemaId, meta.cinemaAddress);
    }
    if (meta.cinemaPhone) {
      phoneByCinemaId.set(meta.cinemaId, meta.cinemaPhone);
    }
  }

  for (const meta of codeToMeta.values()) {
    if (!meta.cinemaAddress && meta.cinemaId && addressByCinemaId.has(meta.cinemaId)) {
      meta.cinemaAddress = addressByCinemaId.get(meta.cinemaId);
    }
    if (!meta.cinemaPhone && meta.cinemaId && phoneByCinemaId.has(meta.cinemaId)) {
      meta.cinemaPhone = phoneByCinemaId.get(meta.cinemaId);
    }
  }

  return codeToMeta;
}

async function fetchVieshowShowtimes(codes = null, date = null) {
  const { dateObj: targetDate, scheduleDate } = resolveTargetDate(date);
  const listedAt = formatDateTime(new Date());
  const cinemas = await getAllCinemas();
  const cinemaMetaMap = await getCinemaMetaMap();
  const codeFilter = codes ? new Set(codes) : null;
  const targetCinemas = codeFilter
    ? cinemas.filter((cinema) => codeFilter.has(cinema.code))
    : cinemas;

  if (targetCinemas.length === 0) {
    throw new Error("沒有符合條件的戲院代碼");
  }

  const results = [];
  for (const cinema of targetCinemas) {
    const data = await getCinemaMovies(cinema);
    const meta = cinemaMetaMap.get(cinema.code);

    const schedules = [];
    for (const movie of data.movies) {
      const movieName = simplifyMovieName(movie.movieNameTw);
      for (const showDate of movie.showDates) {
        if (!isTargetDateEn(showDate.dateEn, targetDate)) continue;
        for (const time of showDate.times) {
          const startedAt = buildStartedAt(scheduleDate, time);
          if (!startedAt) continue;
          schedules.push({
            listedAt,
            startedAt,
            movie_name: movieName,
          });
        }
      }
    }

    results.push({
      source: "vieshow",
      schedule: scheduleDate,
      name: cinema.name,
      address: meta?.cinemaAddress || null,
      phone: meta?.cinemaPhone || null,
      schedules,
    });
  }

  const payload = {
    source: "vieshow",
    schedule_date: scheduleDate,
    corporations: results,
  };
  logScrapeResult("vieshow", payload);
  return payload;
}

module.exports = {
  fetchVieshowShowtimes,
};
