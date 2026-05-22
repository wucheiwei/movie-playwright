const { logScrapeResult } = require("./scrape-log");

const CENTURY_BASE = "https://www.centuryasia.com.tw";
const API_GET_THEATER = `${CENTURY_BASE}/Movie/GetTheater`;
const API_GET_BRANCH_INFO = `${CENTURY_BASE}/News/GetBranchsInfo`;
const API_GET_MOVIE_NOW = `${CENTURY_BASE}/Movie/GetMovieNow`;
const API_GET_MOVIE_DATE = `${CENTURY_BASE}/Movie/GetMovieDate`;
const API_GET_MOVIE_TIME = `${CENTURY_BASE}/Movie/GetMovieTime`;

function cleanText(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}

function formatDate(date) {
  const y = String(date.getFullYear());
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function getTaipeiNowParts() {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const parts = formatter.formatToParts(new Date());
  const map = {};
  for (const part of parts) {
    if (part.type !== "literal") map[part.type] = part.value;
  }
  return {
    date: `${map.year}-${map.month}-${map.day}`,
    dateTime: `${map.year}-${map.month}-${map.day} ${map.hour}:${map.minute}:${map.second}`,
  };
}

function resolveScheduleDate(dateText = null) {
  if (!dateText) return null;
  const m = cleanText(dateText).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) {
    throw new Error("date 格式錯誤，請使用 yyyy-mm-dd");
  }
  return `${m[1]}-${m[2]}-${m[3]}`;
}

function buildCinemaName(theaterItem) {
  const main = cleanText(theaterItem?.Title_Main || "");
  const sub = cleanText(theaterItem?.Title_2nd || "");
  const title = cleanText([main, sub].filter(Boolean).join(" "));
  if (!title) return "喜樂時代影城";
  return /喜樂時代影城/.test(title) ? title : `喜樂時代影城${title}`;
}

async function getTheaters() {
  const response = await fetch(API_GET_THEATER);
  if (!response.ok) {
    throw new Error(`取得喜樂時代影城清單失敗: HTTP ${response.status}`);
  }
  const json = await response.json();
  const list = Array.isArray(json?.Data) ? json.Data : [];
  return list.filter((item) => cleanText(item?.SiteID));
}

async function getBranchInfo(siteId) {
  const response = await fetch(`${API_GET_BRANCH_INFO}/${encodeURIComponent(siteId)}`);
  if (!response.ok) return null;
  const json = await response.json();
  const row = Array.isArray(json?.Data) ? json.Data[0] : null;
  return row || null;
}

async function getMoviesNow(siteId) {
  const response = await fetch(`${API_GET_MOVIE_NOW}/${encodeURIComponent(siteId)}`);
  if (!response.ok) return [];
  const json = await response.json();
  if (!json?.status || !Array.isArray(json?.Data)) return [];
  return json.Data.filter((item) => cleanText(item?.item_value));
}

async function getMovieDates(siteId, movieId) {
  const response = await fetch(
    `${API_GET_MOVIE_DATE}/${encodeURIComponent(siteId)}/${encodeURIComponent(movieId)}`
  );
  if (!response.ok) return [];
  const json = await response.json();
  if (!json?.status || !Array.isArray(json?.Data)) return [];
  return json.Data.filter((item) => cleanText(item?.item_value));
}

async function getMovieTimes(siteId, movieId, dateText) {
  const response = await fetch(
    `${API_GET_MOVIE_TIME}/${encodeURIComponent(siteId)}/${encodeURIComponent(movieId)}/${encodeURIComponent(dateText)}`
  );
  if (!response.ok) return [];
  const json = await response.json();
  if (!json?.status || !Array.isArray(json?.Data)) return [];
  return json.Data.filter((item) => cleanText(item?.hall));
}

async function fetchCenturyasiaShowtimes(date = null) {
  const now = getTaipeiNowParts();
  const scheduleDate = resolveScheduleDate(date) || now.date;
  const listedAt = now.dateTime;

  const theaters = await getTheaters();
  const corporations = [];

  for (const theater of theaters) {
    const siteId = cleanText(theater?.SiteID);
    const name = buildCinemaName(theater);
    const phone = cleanText(theater?.Telephone) || null;

    const branchInfo = await getBranchInfo(siteId);
    const address = cleanText(branchInfo?.CinemaAddress) || null;

    const schedules = [];
    const movies = await getMoviesNow(siteId);
    for (const movie of movies) {
      const movieId = cleanText(movie?.item_value);
      const movieName = cleanText(movie?.item_name);
      if (!movieId || !movieName) continue;

      const dates = await getMovieDates(siteId, movieId);
      const hasToday = dates.some((item) => cleanText(item?.item_value) === scheduleDate);
      if (!hasToday) continue;

      const times = await getMovieTimes(siteId, movieId, scheduleDate);
      for (const timeItem of times) {
        const showDate = cleanText(timeItem?.ShowDate) || scheduleDate;
        const showTime = cleanText(timeItem?.ShowTime);
        if (!showTime) continue;
        schedules.push({
          listedAt,
          startedAt: `${showDate} ${showTime}:00`,
          movie_name: movieName,
        });
      }
    }

    schedules.sort((a, b) => (a.startedAt < b.startedAt ? -1 : a.startedAt > b.startedAt ? 1 : 0));

    corporations.push({
      source: "centuryasia",
      schedule: scheduleDate,
      name,
      address,
      phone,
      schedules,
    });
  }

  const payload = {
    source: "centuryasia",
    schedule_date: scheduleDate,
    corporations,
  };
  logScrapeResult("centuryasia", payload);
  return payload;
}

module.exports = {
  fetchCenturyasiaShowtimes,
};
