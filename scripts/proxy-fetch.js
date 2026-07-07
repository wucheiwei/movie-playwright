// 共用的 fetch 包裝。部分目標網站（如威秀 vieshow、新光影城 skcinemas）會封鎖
// 機房（例如 AWS）出口 IP 而回 403。設定 SCRAPER_PROXY（例如
// http://user:pass@host:port）即可讓所有請求改走 proxy，從非機房 IP 出去繞過被
// ban 的 IP；未設定時維持原本直連行為。
//
// 為相容既有部署，SCRAPER_PROXY 未設定時 fallback 到舊的 VIESHOW_PROXY。
let cachedDispatcher;
let dispatcherResolved = false;

function getDispatcher() {
  if (dispatcherResolved) return cachedDispatcher;
  dispatcherResolved = true;
  const proxyUrl = (
    process.env.SCRAPER_PROXY ||
    process.env.VIESHOW_PROXY ||
    ""
  ).trim();
  if (proxyUrl) {
    const { ProxyAgent } = require("undici");
    cachedDispatcher = new ProxyAgent(proxyUrl);
  }
  return cachedDispatcher;
}

// 包一層 fetch：自動帶上 proxy dispatcher（若有設定）。
function proxyFetch(url, options = {}) {
  const dispatcher = getDispatcher();
  return dispatcher
    ? fetch(url, { ...options, dispatcher })
    : fetch(url, options);
}

module.exports = { proxyFetch, getDispatcher };
