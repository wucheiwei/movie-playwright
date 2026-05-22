const { request } = require("playwright");
const { logScrapeResult } = require("./scrape-log");

const AMBASSADOR_BASE = "https://www.ambassador.com.tw";
const AMBASSADOR_THEATER_LIST = `${AMBASSADOR_BASE}/home/TheaterList`;
const AMBASSADOR_MOVIE_CONTENT = "https://www.ambassador.com.tw/home/MovieContent";

function cleanText(text) {
  return text.replace(/\s+/g, " ").trim();
}

function stripTags(html) {
  return html.replace(/<[^>]+>/g, " ");
}

function formatDate(date) {
  const y = String(date.getFullYear());
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function formatDateForQuery(date = new Date()) {
  const y = String(date.getFullYear());
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}/${m}/${d}`;
}

function formatDateTime(date) {
  const day = formatDate(date);
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  const ss = String(date.getSeconds()).padStart(2, "0");
  return `${day} ${hh}:${mm}:${ss}`;
}

function resolveScheduleDate(dateText = null) {
  if (!dateText) {
    const now = new Date();
    return { scheduleDate: formatDate(now), listedAt: formatDateTime(now) };
  }
  const m = cleanText(dateText).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) {
    throw new Error("date 格式錯誤，請使用 yyyy-mm-dd");
  }
  return {
    scheduleDate: `${m[1]}-${m[2]}-${m[3]}`,
    listedAt: formatDateTime(new Date()),
  };
}

function parseDateInput(dateText) {
  if (!dateText) return formatDateForQuery(new Date());

  const value = cleanText(dateText);
  const slashMatch = value.match(/^(\d{4})\/(\d{2})\/(\d{2})$/);
  if (slashMatch) return value;

  const dashMatch = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dashMatch) return `${dashMatch[1]}/${dashMatch[2]}/${dashMatch[3]}`;

  throw new Error("date 格式錯誤，請使用 YYYY/MM/DD 或 YYYY-MM-DD");
}

function buildMovieContentUrl(movieId, dateForQuery) {
  return `${AMBASSADOR_MOVIE_CONTENT}?MID=${encodeURIComponent(movieId)}&DT=${encodeURIComponent(dateForQuery)}`;
}

function buildStartedAt(scheduleDate, timeText) {
  const match = cleanText(timeText).match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hh = String(Number(match[1])).padStart(2, "0");
  return `${scheduleDate} ${hh}:${match[2]}:00`;
}

function extractTheatersFromList(html) {
  const cellRegex = /<div class="cell"[\s\S]*?<\/div>\s*<\/a>\s*<\/div>/gi;
  const theaters = [];
  let cellMatch;

  while ((cellMatch = cellRegex.exec(html)) !== null) {
    const block = cellMatch[0];
    const hrefMatch = block.match(/<a[^>]*href="([^"]+)"/i);
    const nameMatch = block.match(/<div class="theater-info">[\s\S]*?<h6>([\s\S]*?)<\/h6>/i);
    const pMatches = [...block.matchAll(/<p>[\s\S]*?<\/p>/gi)];

    const name = cleanText(stripTags(nameMatch?.[1] || ""));
    const address = cleanText(stripTags(pMatches[0]?.[0] || ""));
    const phone = cleanText(stripTags(pMatches[1]?.[0] || ""));
    const href = hrefMatch?.[1] || "";
    if (!name || !href) continue;

    theaters.push({
      name,
      address: address || null,
      phone: phone || null,
      url: new URL(href, `${AMBASSADOR_BASE}/`).toString(),
    });
  }

  return theaters;
}

function extractSchedulesFromTheaterPage(html, scheduleDate, listedAt, keyword = null) {
  const boxRegex =
    /<div class=['"]theater-box['"][\s\S]*?(?=<div class=['"]theater-box['"]|<\/section>)/gi;
  const schedules = [];
  let boxMatch;

  while ((boxMatch = boxRegex.exec(html)) !== null) {
    const boxHtml = boxMatch[0];

    const movieAnchorMatch = boxHtml.match(/<h3>[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/i);
    const movieAnchorHtml = movieAnchorMatch?.[1] || "";
    const movieName = cleanText(stripTags(movieAnchorHtml.replace(/<span[\s\S]*?<\/span>/gi, "")));
    if (!movieName) continue;
    if (keyword && !movieName.toLowerCase().includes(keyword)) continue;

    const timeMatches = [...boxHtml.matchAll(/<li[^>]*>[\s\S]*?<h6>([\s\S]*?)<\/h6>/gi)];
    for (const timeMatch of timeMatches) {
      const startedAt = buildStartedAt(scheduleDate, timeMatch[1]);
      if (!startedAt) continue;
      schedules.push({
        listedAt,
        startedAt,
        movie_name: movieName,
      });
    }
  }

  return schedules;
}

async function fetchAmbassadorMovies({ keyword = null, date = null } = {}) {
  const apiContext = await request.newContext();

  try {
    const response = await apiContext.get(AMBASSADOR_THEATER_LIST);
    if (!response.ok()) {
      throw new Error(`取得國賓影城清單失敗: HTTP ${response.status()}`);
    }

    const { scheduleDate, listedAt } = resolveScheduleDate(date);
    const html = await response.text();
    const theaters = extractTheatersFromList(html);
    const key = keyword ? cleanText(keyword).toLowerCase() : null;

    const corporations = [];
    for (const theater of theaters) {
      const theaterPageResponse = await apiContext.get(theater.url);
      if (!theaterPageResponse.ok()) {
        corporations.push({
          source: "ambassador",
          schedule: scheduleDate,
          name: theater.name,
          address: theater.address,
          phone: theater.phone,
          schedules: [],
        });
        continue;
      }

      const theaterPageHtml = await theaterPageResponse.text();
      const schedules = extractSchedulesFromTheaterPage(
        theaterPageHtml,
        scheduleDate,
        listedAt,
        key
      );

      corporations.push({
        source: "ambassador",
        schedule: scheduleDate,
        name: theater.name,
        address: theater.address,
        phone: theater.phone,
        schedules,
      });
    }

    const payload = {
      source: "ambassador",
      schedule_date: scheduleDate,
      corporations,
    };
    logScrapeResult("ambassador", payload);
    return payload;
  } finally {
    await apiContext.dispose();
  }
}

function buildAmbassadorMovieContent({ movieId, date = null }) {
  const movieIdText = cleanText(movieId || "");
  if (!movieIdText) {
    throw new Error("movieId 為必填");
  }

  const dateForQuery = parseDateInput(date);

  return {
    source: "ambassador",
    movie_id: movieIdText,
    date: dateForQuery,
    movie_url: buildMovieContentUrl(movieIdText, dateForQuery),
  };
}

module.exports = {
  fetchAmbassadorMovies,
  buildAmbassadorMovieContent,
};
