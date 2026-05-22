const { logScrapeResult } = require("./scrape-log");

const MIRANEW_BASE = "https://www.miranewcinemas.com";
const HOME_URL = `${MIRANEW_BASE}/`;
const NOW_SHOWING_URL = `${MIRANEW_BASE}/Movie/Index?type=NowShowing`;
const vm = require("vm");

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

function normalizeCinemaName(name) {
  return cleanText(name)
    .toLowerCase()
    .replace(/美麗新影城|美麗新皇家影城|皇家影城|美麗新/g, "")
    .replace(/[()（）\[\]【】\-_.:：\s]/g, "");
}

function extractAboutUsTypes(html) {
  const types = [...html.matchAll(/\/AboutUs\/Index\?type=([^'")\s]+)/gi)].map((m) =>
    cleanText(m[1])
  );
  return [...new Set(types.filter(Boolean))];
}

function parseAddressBlocks(html) {
  const results = [];
  const addrRegex = /<p class="title">\s*地址\s*<\/p>\s*<p>\s*([\s\S]*?)\s*<\/p>/gi;
  let match;
  while ((match = addrRegex.exec(html)) !== null) {
    const prefix = html.slice(0, match.index);
    const h4Matches = [...prefix.matchAll(/<h4>\s*([\s\S]*?)\s*<\/h4>/gi)];
    const nearestH4 = h4Matches.length > 0 ? h4Matches[h4Matches.length - 1][1] : "";
    const maybeName = cleanText(String(nearestH4 || "").replace(/<[^>]+>/g, ""));
    const title =
      /^(Contact Us|Traffic Information|聯絡方式|交通資訊)$/i.test(maybeName) ? "" : maybeName;

    const address = cleanText(
      cleanText(match[1] || "")
        .replace(/<br\s*\/?>/gi, " ")
        .replace(/<[^>]+>/g, "")
    );
    const suffix = html.slice(match.index);
    const phoneMatch = suffix.match(
      /<p class="title">\s*服務電話\s*<\/p>\s*<p>\s*([\s\S]*?)\s*<\/p>/i
    );
    const phone = cleanText(cleanText(phoneMatch?.[1] || "").replace(/<[^>]+>/g, ""));
    if (!address) continue;
    results.push({
      name: title || null,
      address,
      phone: phone || null,
    });
  }
  return results;
}

async function fetchCinemaContactMap() {
  const homeRes = await fetch(HOME_URL);
  if (!homeRes.ok) throw new Error(`取得美麗新首頁失敗: HTTP ${homeRes.status}`);
  const homeHtml = await homeRes.text();
  const types = extractAboutUsTypes(homeHtml);

  const nameMap = new Map();
  for (const type of types) {
    const url = `${MIRANEW_BASE}/AboutUs/Index?type=${encodeURIComponent(type)}`;
    const res = await fetch(url);
    if (!res.ok) continue;
    const html = await res.text();
    const rows = parseAddressBlocks(html);
    for (const row of rows) {
      if (!row.name) continue;
      const key = normalizeCinemaName(row.name);
      if (!key) continue;
      nameMap.set(key, { address: row.address, phone: row.phone });
    }
  }
  return nameMap;
}

function parseMovieListPayload(html) {
  const m = html.match(/var\s+MovieList\s*=\s*'[\s\S]*?';/);
  if (!m) throw new Error("找不到 MovieList 資料");

  const sandbox = { MovieList: "", result: "" };
  vm.runInNewContext(`${m[0]}; result = MovieList;`, sandbox);
  const normalized = sandbox.result
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t");
  return JSON.parse(normalized);
}

async function fetchMiranewShowtimes(date = null) {
  const now = getTaipeiNowParts();
  const scheduleDate = resolveScheduleDate(date) || now.date;
  const listedAt = now.dateTime;

  const [contactMap, moviePageRes] = await Promise.all([
    fetchCinemaContactMap(),
    fetch(NOW_SHOWING_URL),
  ]);
  if (!moviePageRes.ok) {
    throw new Error(`取得美麗新電影列表失敗: HTTP ${moviePageRes.status}`);
  }
  const moviePageHtml = await moviePageRes.text();
  const movieListPayload = parseMovieListPayload(moviePageHtml);
  const movies = Array.isArray(movieListPayload?.Data?.MovieList)
    ? movieListPayload.Data.MovieList
    : [];

  const cinemaMap = new Map();

  for (const movie of movies) {
    const movieName = cleanText(movie?.MovieCName).replace(/\(.*?\)\s*$/g, "");
    if (!movieName) continue;

    for (const cinema of movie?.CinemaList || []) {
      const cinemaName = cleanText(cinema?.CinemaCName);
      if (!cinemaName) continue;

      const key = normalizeCinemaName(cinemaName);
      if (!cinemaMap.has(key)) {
        const contact =
          contactMap.get(key) ||
          [...contactMap.entries()].find(
            ([k]) => k.includes(key) || key.includes(k)
          )?.[1] ||
          { address: null, phone: null };
        cinemaMap.set(key, {
          source: "miranewcinemas",
          schedule: scheduleDate,
          name: cinemaName,
          address: contact?.address || null,
          phone: contact?.phone || null,
          schedules: [],
        });
      }

      for (const showDate of cinema?.ShowDateList || []) {
        const dateIso = cleanText(showDate?.ShowDateISO).slice(0, 10);
        if (dateIso !== scheduleDate) continue;

        for (const hall of showDate?.ShowTimeList || []) {
          for (const session of hall?.SessionList || []) {
            const timeText = cleanText(session?.ShowTime);
            if (!timeText) continue;
            cinemaMap.get(key).schedules.push({
              listedAt,
              startedAt: `${scheduleDate} ${timeText}:00`,
              movie_name: movieName,
            });
          }
        }
      }
    }
  }

  const corporations = [...cinemaMap.values()]
    .map((corp) => ({
      ...corp,
      schedules: corp.schedules.sort((a, b) =>
        a.startedAt < b.startedAt ? -1 : a.startedAt > b.startedAt ? 1 : 0
      ),
    }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const payload = {
    source: "miranewcinemas",
    schedule_date: scheduleDate,
    corporations,
  };
  logScrapeResult("miranewcinemas", payload);
  return payload;
}

module.exports = {
  fetchMiranewShowtimes,
};
