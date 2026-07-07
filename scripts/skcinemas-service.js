const crypto = require("crypto");
const { logScrapeResult } = require("./scrape-log");
// 共用 proxy fetch：skcinemas 同樣會封鎖機房（AWS）IP，走 SCRAPER_PROXY 繞過。
const { proxyFetch } = require("./proxy-fetch");

const SK_BASE = "https://www.skcinemas.com";
const API_GET_ALL = `${SK_BASE}/api/VistaDataV2/GetAllForApp`;
const API_GET_HOME = `${SK_BASE}/api/VistaDataV2/GetHomePageListForApps`;
const API_GET_SESSION_BY_CINEMA = `${SK_BASE}/api/VistaDataV2/GetSessionByCinemasIDForApp`;
const CINEMAS_PAGE = `${SK_BASE}/cinemas`;
const CINEMAS_CONTENT_PAGE = "https://api.skcinemas.com/Content/cinemas.html";

function cleanText(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}

function normalizeCinemaName(name) {
  return cleanText(name)
    .toLowerCase()
    .replace(/新光影城/g, "")
    .replace(/影城|影院|店/g, "")
    .replace(/[()（）\[\]【】\-_.:：\s]/g, "");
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
    return { targetDate: now, scheduleDate: formatDate(now) };
  }
  const m = cleanText(dateText).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) {
    throw new Error("date 格式錯誤，請使用 yyyy-mm-dd");
  }
  const targetDate = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return { targetDate, scheduleDate: `${m[1]}-${m[2]}-${m[3]}` };
}

function parseSlashDate(text) {
  const m = cleanText(text).match(/^(\d{4})\/(\d{2})\/(\d{2})$/);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function isSameDate(a, b) {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function decodeDefs(str, e, t = 126) {
  const shift = t - e;
  return [...str]
    .map((ch) => {
      const code = ch.charCodeAt(0);
      if (code > t) return ch;
      return String.fromCharCode((code + shift) % t);
    })
    .join("");
}

const SK_HASH_KEY = decodeDefs("guRt^V]B\tCEwD{uNyX@c_w?{@br>Q\x04[X", 13);

function buildSkToken(timestamp, did, customerId = "", mobile = "") {
  let mid = SK_HASH_KEY;
  switch (Number(timestamp) % 3) {
    case 0:
      mid = SK_HASH_KEY.substring(7) + SK_HASH_KEY.substring(3, 18);
      break;
    case 1:
      mid = SK_HASH_KEY.substring(4, 12) + SK_HASH_KEY.substring(5);
      break;
    default:
      mid = SK_HASH_KEY.substring(3) + SK_HASH_KEY.substring(6, 19);
      break;
  }

  let raw = "";
  switch (Number(timestamp) % 6) {
    case 0:
      raw = `${timestamp}${mobile}${mid}${did}${customerId}${SK_HASH_KEY}${mobile}`;
      break;
    case 1:
      raw = `${SK_HASH_KEY}${customerId}${mobile}${customerId}${mid}${timestamp}`;
      break;
    case 2:
      raw = `${did}${mobile}${mid}${customerId}${timestamp}${SK_HASH_KEY}`;
      break;
    case 3:
      raw = `${customerId}${SK_HASH_KEY}${mobile}${mid}${timestamp}${did}`;
      break;
    case 4:
      raw = `${mobile}${timestamp}${SK_HASH_KEY}${timestamp}${customerId}${did}`;
      break;
    default:
      raw = `${did}${mid}${timestamp}${mobile}${customerId}${timestamp}`;
      break;
  }

  return crypto
    .createHmac("sha512", SK_HASH_KEY)
    .update(raw)
    .digest("hex")
    .toUpperCase();
}

async function skPost(url, body) {
  const customerId = cleanText(body.CustomerID);
  const mobile = cleanText(body.Mobile);
  const maxAttempts = 5;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const did = crypto.randomUUID();
    const timestamp = Date.now();
    const token = buildSkToken(timestamp, did, customerId, mobile);

    const response = await proxyFetch(url, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        timestamp: String(timestamp),
        DID: did,
        token,
      },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      if (attempt === maxAttempts) {
        throw new Error(`SK API 連線失敗: HTTP ${response.status}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 120 * attempt));
      continue;
    }

    const json = await response.json();
    if (json?.result) {
      return json.data;
    }

    const code = cleanText(json?.messagecode);
    const retryable = code === "9002" || code === "9003";
    if (!retryable || attempt === maxAttempts) {
      throw new Error(`SK API 回傳失敗: ${json?.message || "unknown error"}`);
    }

    await new Promise((resolve) => setTimeout(resolve, 120 * attempt));
  }

  throw new Error("SK API 呼叫失敗");
}

function toStartedAt(scheduleDate, showTime) {
  const m = cleanText(showTime).match(/^(\d{2}):(\d{2}):(\d{2})$/);
  if (!m) return null;
  return `${scheduleDate} ${m[1]}:${m[2]}:${m[3]}`;
}

async function fetchOfficialAddressMapFromCinemasPage() {
  const response = await proxyFetch(CINEMAS_CONTENT_PAGE, {
    headers: { Referer: CINEMAS_PAGE },
  });
  if (!response.ok) {
    return { nameMap: new Map(), indexMap: new Map() };
  }
  const html = await response.text();

  const tabIndexList = [...html.matchAll(/id="tab(\d+)"/gi)].map((m) => ({
    tabNo: Number(m[1]),
    idx: m.index,
  }));
  tabIndexList.sort((a, b) => a.idx - b.idx);
  if (tabIndexList.length === 0) {
    return { nameMap: new Map(), indexMap: new Map() };
  }

  const nameMap = new Map();
  const indexMap = new Map();
  for (let i = 0; i < tabIndexList.length; i += 1) {
    const start = tabIndexList[i].idx;
    const end = i + 1 < tabIndexList.length ? tabIndexList[i + 1].idx : html.length;
    const block = html.slice(start, end);

    const name = cleanText(
      (block.match(/<h3\s+class="title"[^>]*>([\s\S]*?)<\/h3>/i)?.[1] || "")
        .replace(/<[^>]*>/g, "")
    );
    if (!name) continue;

    const pTexts = [...block.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)]
      .map((m) => cleanText(m[1].replace(/<[^>]*>/g, "")))
      .filter(Boolean);

    let address = null;
    for (const text of pTexts) {
      if (!/地址/.test(text)) continue;
      const byLabel = text.match(/地址\s*[:：]\s*(.*?)(?:\s*電話\s*[:：]|$)/);
      if (byLabel?.[1]) {
        address = cleanText(byLabel[1]);
        break;
      }
      const fallback = cleanText(
        text
          .replace(/^.*?地址\s*[:：]?\s*/, "")
          .replace(/\s*電話\s*[:：].*$/, "")
      );
      if (fallback && !/電話/.test(fallback)) {
        address = fallback;
        break;
      }
    }

    if (!address) {
      address =
        pTexts.find(
          (text) =>
            /[縣市區鄉鎮路街段巷弄號樓]/.test(text) &&
            !/統一編號|客服|營業時間|影城|電話/.test(text)
        ) || null;
    }

    nameMap.set(normalizeCinemaName(name), address);
    if (tabIndexList[i].tabNo > 0 && address) {
      indexMap.set(tabIndexList[i].tabNo, address);
    }
  }

  return { nameMap, indexMap };
}

async function fetchSkcinemasSchedules(date = null) {
  const { targetDate, scheduleDate } = resolveTargetDate(date);
  const listedAt = formatDateTime(new Date());

  const allData = await skPost(
    API_GET_ALL,
    { CustomerID: "", Mobile: "", FilmType: "" }
  );
  const homeData = await skPost(
    API_GET_HOME,
    { CustomerID: "", Mobile: "" }
  );

  const cinemas = Array.isArray(allData) ? allData : [];
  const films =
    homeData?.newestMovie?.Film ||
    homeData?.newsmovie?.film ||
    [];
  const addressData = await fetchOfficialAddressMapFromCinemasPage();

  const allowedFilmIds = new Set(
    films
      .filter((film) => {
        const d = parseSlashDate(film?.OpenDate);
        return d && d <= targetDate;
      })
      .map((film) => cleanText(film?.FilmNameID))
      .filter(Boolean)
  );

  const corporations = [];

  for (let i = 0; i < cinemas.length; i += 1) {
    const cinema = cinemas[i];
    const cinemaId = cleanText(cinema?.CinemasID);
    const cinemaName = cleanText(cinema?.CinemasName);
    const cinemaPhone = cleanText(cinema?.CinemasTel);
    if (!cinemaId || !cinemaName) continue;

    let sessionData = null;
    try {
      sessionData = await skPost(
        API_GET_SESSION_BY_CINEMA,
        { CustomerID: "", Mobile: "", CinemasID: cinemaId }
      );
    } catch {
      sessionData = { SessionFilm: [], Session: [] };
    }

    const filmNameMap = new Map();
    for (const filmItem of sessionData?.SessionFilm || []) {
      const fid = cleanText(filmItem?.FilmNameID);
      const fname = cleanText(filmItem?.FilmName);
      if (fid && fname && !filmNameMap.has(fid)) {
        filmNameMap.set(fid, fname);
      }
    }

    const schedules = [];
    for (const sess of sessionData?.Session || []) {
      const filmId = cleanText(sess?.FilmNameID);
      if (!allowedFilmIds.has(filmId)) continue;

      const businessDate = parseSlashDate(sess?.BusinessDate);
      if (!businessDate || !isSameDate(businessDate, targetDate)) continue;

      const startedAt = toStartedAt(scheduleDate, sess?.ShowTime);
      if (!startedAt) continue;

      schedules.push({
        listedAt,
        startedAt,
        movie_name: filmNameMap.get(filmId) || cleanText(sess?.FilmName) || "",
      });
    }

    const normalizedCinemaName = normalizeCinemaName(cinemaName);
    let matchedAddress = addressData.nameMap.get(normalizedCinemaName) || null;
    if (!matchedAddress) {
      for (const [candidateName, candidateAddress] of addressData.nameMap.entries()) {
        if (
          candidateAddress &&
          (candidateName.includes(normalizedCinemaName) ||
            normalizedCinemaName.includes(candidateName))
        ) {
          matchedAddress = candidateAddress;
          break;
        }
      }
    }
    if (!matchedAddress) {
      matchedAddress = addressData.indexMap.get(i + 1) || null;
    }

    corporations.push({
      source: "skcinemas",
      schedule: scheduleDate,
      name: cinemaName,
      address: matchedAddress,
      phone: cinemaPhone || null,
      schedules,
    });
  }

  const payload = {
    source: "skcinemas",
    schedule_date: scheduleDate,
    corporations,
  };
  logScrapeResult("skcinemas", payload);
  return payload;
}

module.exports = {
  fetchSkcinemasSchedules,
};
