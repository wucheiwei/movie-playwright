const http = require("http");
const { URL } = require("url");
const { fetchVieshowShowtimes } = require("./scripts/vieshow-service");
const { fetchSkcinemasSchedules } = require("./scripts/skcinemas-service");
const { fetchIn89Showtimes } = require("./scripts/in89-service");
const { fetchCenturyasiaShowtimes } = require("./scripts/centuryasia-service");
const { fetchMiranewShowtimes } = require("./scripts/miranew-service");
const { fetchMiramarShowtimes } = require("./scripts/miramar-service");
const {
  fetchAmbassadorMovies,
  buildAmbassadorMovieContent,
} = require("./scripts/ambassador-service");

const PORT = Number(process.env.PORT || 3000);

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
  });
  res.end(JSON.stringify(payload, null, 2));
}

function getQueryValue(urlObj, key) {
  const raw = urlObj.searchParams.get(key);
  if (!raw) return null;
  const value = raw.trim();
  return value || null;
}

function parseCodesFromQuery(urlObj) {
  const raw = getQueryValue(urlObj, "codes");
  if (!raw) return null;
  const list = raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  return list.length > 0 ? list : null;
}

function parseScheduleDateFromQuery(urlObj) {
  const date = getQueryValue(urlObj, "date");
  if (!date) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error("date 格式錯誤，請使用 yyyy-mm-dd");
  }
  return date;
}

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url, `http://${req.headers.host}`);

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    });
    res.end();
    return;
  }

  if (req.method !== "GET") {
    sendJson(res, 405, {
      message: "Method Not Allowed",
      usage: [
        "GET /api/vieshow?codes=TP,QS",
        "GET /api/ambassador?keyword=電影名",
        "GET /api/skcinemas",
        "GET /api/in89",
        "GET /api/centuryasia",
        "GET /api/miranewcinemas",
        "GET /api/miramarcinemas",
        "GET /api/ambassador/movie-content-url?movieId=xxx&date=2026/03/30",
      ],
    });
    return;
  }

  if (urlObj.pathname === "/api/vieshow") {
    let date = null;
    try {
      date = parseScheduleDateFromQuery(urlObj);
    } catch (error) {
      sendJson(res, 400, { message: error.message });
      return;
    }
    try {
      const codes = parseCodesFromQuery(urlObj);
      const data = await fetchVieshowShowtimes(codes, date);
      sendJson(res, 200, data);
    } catch (error) {
      sendJson(res, 500, { message: error.message });
    }
    return;
  }

  if (urlObj.pathname === "/api/ambassador") {
    let date = null;
    try {
      date = parseScheduleDateFromQuery(urlObj);
    } catch (error) {
      sendJson(res, 400, { message: error.message });
      return;
    }
    try {
      const keyword = getQueryValue(urlObj, "keyword");
      const data = await fetchAmbassadorMovies({ keyword, date });
      sendJson(res, 200, data);
    } catch (error) {
      sendJson(res, 500, { message: error.message });
    }
    return;
  }

  if (urlObj.pathname === "/api/skcinemas") {
    let date = null;
    try {
      date = parseScheduleDateFromQuery(urlObj);
    } catch (error) {
      sendJson(res, 400, { message: error.message });
      return;
    }
    try {
      const data = await fetchSkcinemasSchedules(date);
      sendJson(res, 200, data);
    } catch (error) {
      sendJson(res, 500, { message: error.message });
    }
    return;
  }

  if (urlObj.pathname === "/api/in89") {
    let date = null;
    try {
      date = parseScheduleDateFromQuery(urlObj);
    } catch (error) {
      sendJson(res, 400, { message: error.message });
      return;
    }
    try {
      const data = await fetchIn89Showtimes(date);
      sendJson(res, 200, data);
    } catch (error) {
      sendJson(res, 500, { message: error.message });
    }
    return;
  }

  if (urlObj.pathname === "/api/centuryasia") {
    let date = null;
    try {
      date = parseScheduleDateFromQuery(urlObj);
    } catch (error) {
      sendJson(res, 400, { message: error.message });
      return;
    }
    try {
      const data = await fetchCenturyasiaShowtimes(date);
      sendJson(res, 200, data);
    } catch (error) {
      sendJson(res, 500, { message: error.message });
    }
    return;
  }

  if (urlObj.pathname === "/api/miranewcinemas") {
    let date = null;
    try {
      date = parseScheduleDateFromQuery(urlObj);
    } catch (error) {
      sendJson(res, 400, { message: error.message });
      return;
    }
    try {
      const data = await fetchMiranewShowtimes(date);
      sendJson(res, 200, data);
    } catch (error) {
      sendJson(res, 500, { message: error.message });
    }
    return;
  }

  if (urlObj.pathname === "/api/miramarcinemas") {
    let date = null;
    try {
      date = parseScheduleDateFromQuery(urlObj);
    } catch (error) {
      sendJson(res, 400, { message: error.message });
      return;
    }
    try {
      const data = await fetchMiramarShowtimes({ date });
      sendJson(res, 200, data);
    } catch (error) {
      sendJson(res, 500, { message: error.message });
    }
    return;
  }

  if (urlObj.pathname === "/api/ambassador/movie-content-url") {
    try {
      const movieId = getQueryValue(urlObj, "movieId");
      const date = getQueryValue(urlObj, "date");
      const data = buildAmbassadorMovieContent({ movieId, date });
      sendJson(res, 200, data);
    } catch (error) {
      sendJson(res, 400, { message: error.message });
    }
    return;
  }

  sendJson(res, 404, {
    message: "Not Found",
    usage: [
      "GET /api/vieshow?codes=TP,QS",
      "GET /api/ambassador?keyword=電影名",
      "GET /api/skcinemas",
      "GET /api/in89",
      "GET /api/centuryasia",
      "GET /api/miranewcinemas",
      "GET /api/miramarcinemas",
      "GET /api/ambassador/movie-content-url?movieId=xxx&date=2026/03/30",
    ],
  });
});

server.listen(PORT, () => {
  console.log(`Cinema API listening on http://localhost:${PORT}`);
});
