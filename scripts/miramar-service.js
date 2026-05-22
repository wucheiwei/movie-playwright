const { logScrapeResult } = require("./scrape-log");

const MIRAMAR_BASE = "https://www.miramarcinemas.tw";
const MIRAMAR_HOME_URL = `${MIRAMAR_BASE}/Home`;
const MIRAMAR_TIMETABLE_URL = `${MIRAMAR_BASE}/Timetable/Index?cinema=standard#!`;

function cleanText(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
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

function resolveScheduleDate(date = null) {
  if (!date) return null;
  const m = cleanText(date).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) {
    throw new Error("date 格式錯誤，請使用 yyyy-mm-dd");
  }
  return `${m[1]}-${m[2]}-${m[3]}`;
}

function toMiramarDateLabel(scheduleDate) {
  const m = cleanText(scheduleDate).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return "";
  return `${Number(m[2])}月${Number(m[3])}日`;
}

function parseCinemaInfoFromHome(html) {
  const nameLine = cleanText(
    (html.match(/<li>\s*(美麗華影城[^<]*?)\s*<\/li>/i)?.[1] || "")
      .replace(/<[^>]+>/g, " ")
  );
  const phone = cleanText((nameLine.match(/(0\d[\d\-]{7,})/) || [])[1] || "");
  const name = cleanText(nameLine.replace(/\s*0\d[\d\-]{7,}\s*$/, "")) || "美麗華影城";

  const addressLineRaw = cleanText(
    (html.match(/<li>\s*(104[\s\S]*?)<\/li>/i)?.[1] || "")
  );
  const addressLine = cleanText(
    addressLineRaw
      .split(/<br\s*\/?>/i)[0]
      .replace(/<[^>]+>/g, " ")
  );

  return {
    name,
    phone: phone || null,
    address: addressLine || null,
  };
}

function parseMovieSections(html, scheduleDate, listedAt) {
  const dateLabel = toMiramarDateLabel(scheduleDate);
  const blocks =
    html.match(/<div class="timetable_list row">[\s\S]*?<\/section>/gi) || [];
  const schedules = [];

  for (const block of blocks) {
    const movieName = cleanText(
      (block.match(/<div class="movie_info">[\s\S]*?<div class="title">([\s\S]*?)<\/div>/i)?.[1] || "")
        .replace(/<[^>]+>/g, " ")
    );
    if (!movieName) continue;

    const escapedDate = dateLabel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const dateBlockRegex = new RegExp(
      `<div class="block\\s+[^"]*\\s+${escapedDate}"[\\s\\S]*?<\\/div>\\s*<\\/div>`,
      "gi"
    );
    const dateBlocks = block.match(dateBlockRegex) || [];

    for (const dateBlock of dateBlocks) {
      const timeMatches = [...dateBlock.matchAll(/<a[^>]*class="booking_time"[^>]*>([\s\S]*?)<\/a>/gi)];
      for (const tm of timeMatches) {
        const timeText = cleanText(tm[1]);
        if (!/^\d{1,2}:\d{2}$/.test(timeText)) continue;
        const [h, m] = timeText.split(":");
        schedules.push({
          listedAt,
          startedAt: `${scheduleDate} ${String(Number(h)).padStart(2, "0")}:${m}:00`,
          movie_name: movieName,
        });
      }
    }
  }

  schedules.sort((a, b) => (a.startedAt < b.startedAt ? -1 : a.startedAt > b.startedAt ? 1 : 0));
  return schedules;
}

async function fetchMiramarShowtimes({ date = null } = {}) {
  const now = getTaipeiNowParts();
  const scheduleDate = resolveScheduleDate(date) || now.date;
  const listedAt = now.dateTime;

  const [homeRes, tableRes] = await Promise.all([
    fetch(MIRAMAR_HOME_URL),
    fetch(MIRAMAR_TIMETABLE_URL),
  ]);
  if (!homeRes.ok) {
    throw new Error(`取得美麗華首頁失敗: HTTP ${homeRes.status}`);
  }
  if (!tableRes.ok) {
    throw new Error(`取得美麗華場次頁失敗: HTTP ${tableRes.status}`);
  }

  const [homeHtml, tableHtml] = await Promise.all([homeRes.text(), tableRes.text()]);
  const cinema = parseCinemaInfoFromHome(homeHtml);
  const schedules = parseMovieSections(tableHtml, scheduleDate, listedAt);

  const payload = {
    source: "miramarcinemas",
    schedule_date: scheduleDate,
    corporations: [
      {
        source: "miramarcinemas",
        schedule: scheduleDate,
        name: cinema.name,
        address: cinema.address,
        phone: cinema.phone,
        schedules,
      },
    ],
  };
  logScrapeResult("miramarcinemas", payload);
  return payload;
}

module.exports = {
  fetchMiramarShowtimes,
};
