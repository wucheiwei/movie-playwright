const { logScrapeResult } = require("./scrape-log");

const IN89_BASE = "https://www.in89cinemax.com";
const IN89_INDEX_URL = `${IN89_BASE}/index.aspx?TheaterId=-1`;
const IN89_THEATER_META_API = `${IN89_BASE}/api/theater.aspx`;

function cleanText(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}

function formatDate(date) {
  const y = String(date.getFullYear());
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function formatDateTime(date) {
  const day = formatDate(date);
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  const ss = String(date.getSeconds()).padStart(2, "0");
  return `${day} ${hh}:${mm}:${ss}`;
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
    .replace(/_in89/g, "")
    .replace(/in89|豪華影城|駁二電影院|電影院|影城/g, "")
    .replace(/[()（）\[\]【】\-_.:：\s]/g, "");
}

function extractTheatersFromIndexHtml(html) {
  const selectMatch = html.match(
    /<select[^>]*id=["']dropTheater["'][^>]*>([\s\S]*?)<\/select>/i
  );
  if (!selectMatch) {
    throw new Error("找不到 dropTheater 選單");
  }

  const theaters = [];
  const optionRegex = /<option[^>]*value=["']([^"']*)["'][^>]*>([\s\S]*?)<\/option>/gi;
  let match;
  while ((match = optionRegex.exec(selectMatch[1])) !== null) {
    const theaterGroupId = cleanText(match[1]);
    const theaterName = cleanText(match[2]);
    if (!theaterGroupId || !theaterName || theaterName === "請選擇影城") continue;
    theaters.push({ theaterGroupId, theaterName });
  }

  return theaters;
}

async function fetchIndexTheaters() {
  const response = await fetch(IN89_INDEX_URL);
  if (!response.ok) {
    throw new Error(`取得 in89 影城清單失敗: HTTP ${response.status}`);
  }
  const html = await response.text();
  return extractTheatersFromIndexHtml(html);
}

async function fetchIn89TheaterMetaRows() {
  const response = await fetch(IN89_THEATER_META_API);
  if (!response.ok) {
    throw new Error(`取得 in89 影城資訊失敗: HTTP ${response.status}`);
  }
  const json = await response.json();
  if (cleanText(json?.errorcode) !== "0") {
    throw new Error(`取得 in89 影城資訊失敗: ${json?.desc || "unknown error"}`);
  }
  return Array.isArray(json?.detail?.rows) ? json.detail.rows : [];
}

async function fetchSessionId(theaterApiHost) {
  const response = await fetch(`https://${theaterApiHost}/api/api_member.php`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
    },
    body: new URLSearchParams({ method: "getSessionID" }),
  });
  if (!response.ok) {
    throw new Error(`取得 in89 session 失敗: HTTP ${response.status}`);
  }
  const json = await response.json();
  if (cleanText(json?.code) !== "0000" || !json?.data) {
    throw new Error("取得 in89 session 失敗: 無有效 session_id");
  }
  return cleanText(json.data);
}

async function fetchStagesByDate(theaterApiHost, sessionId) {
  const response = await fetch(
    `https://${theaterApiHost}/api/api_movie.php?method=getStagesByDate`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      },
      body: new URLSearchParams({
        method: "getStagesByDate",
        session_id: sessionId,
        tk: String(Date.now()),
      }),
    }
  );
  if (!response.ok) {
    throw new Error(`取得 in89 場次失敗: HTTP ${response.status}`);
  }
  return response.json();
}

function extractSchedulesFromStageJson(stageJson, scheduleDate, listedAt) {
  const schedules = [];
  const stagesByDate = stageJson?.stages || {};
  const movies = stageJson?.movies || {};

  const dateGroups = Object.values(stagesByDate);
  for (const timeGroup of dateGroups) {
    for (const movieGroupByName of Object.values(timeGroup || {})) {
      for (const movieIdMap of Object.values(movieGroupByName || {})) {
        for (const stageList of Object.values(movieIdMap || {})) {
          for (const stage of stageList || []) {
            const startedRaw = cleanText(stage?.movie_show_time || "");
            if (!startedRaw.startsWith(`${scheduleDate} `)) continue;

            const movieId = cleanText(stage?.movie_id || "");
            const movieName =
              cleanText(movies?.[movieId]?.movie_group_name || "") ||
              cleanText(stage?.movie_cn_name || "");
            if (!movieName) continue;

            schedules.push({
              listedAt,
              startedAt: startedRaw,
              movie_name: movieName,
            });
          }
        }
      }
    }
  }

  schedules.sort((a, b) => (a.startedAt < b.startedAt ? -1 : a.startedAt > b.startedAt ? 1 : 0));
  return schedules;
}

async function fetchIn89Showtimes(date = null) {
  const now = new Date();
  const taipeiNow = getTaipeiNowParts();
  const scheduleDate = resolveScheduleDate(date) || taipeiNow.date;
  const listedAt = taipeiNow.dateTime || formatDateTime(now);

  const [indexTheaters, theaterMetaRows] = await Promise.all([
    fetchIndexTheaters(),
    fetchIn89TheaterMetaRows(),
  ]);

  const metaByGroupId = new Map();
  for (const row of theaterMetaRows) {
    const groupId =
      cleanText(row?.theater_group_id || "") ||
      cleanText(row?.theater_group_id1 || "");
    if (!groupId) continue;
    metaByGroupId.set(groupId, row);
  }

  const corporations = [];

  for (const theater of indexTheaters) {
    const meta = metaByGroupId.get(theater.theaterGroupId);
    const theaterApiHost = cleanText(meta?.theater_api || "");
    const address = cleanText(meta?.theater_address || "") || null;
    const phone = cleanText(meta?.theater_phone || "") || null;
    const nameFromMeta = cleanText(meta?.theater_title || "");
    const displayName = nameFromMeta || theater.theaterName;

    let schedules = [];
    if (theaterApiHost) {
      try {
        const sessionId = await fetchSessionId(theaterApiHost);
        const stageJson = await fetchStagesByDate(theaterApiHost, sessionId);
        schedules = extractSchedulesFromStageJson(stageJson, scheduleDate, listedAt);
      } catch {
        schedules = [];
      }
    }

    corporations.push({
      source: "in89",
      schedule: scheduleDate,
      name: displayName,
      address,
      phone,
      schedules,
    });
  }

  corporations.sort((a, b) => {
    const an = normalizeCinemaName(a.name);
    const bn = normalizeCinemaName(b.name);
    return an < bn ? -1 : an > bn ? 1 : 0;
  });

  const payload = {
    source: "in89",
    schedule_date: scheduleDate,
    corporations,
  };
  logScrapeResult("in89", payload);
  return payload;
}

module.exports = {
  fetchIn89Showtimes,
};
