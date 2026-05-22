function logScrapeResult(source, payload) {
  const corps = Array.isArray(payload?.corporations) ? payload.corporations : [];
  const totalSchedules = corps.reduce(
    (n, c) => n + (Array.isArray(c?.schedules) ? c.schedules.length : 0),
    0
  );
  console.log(
    `[scrape:${source}] schedule_date=${payload.schedule_date} corporations=${corps.length} schedules=${totalSchedules}`
  );
  console.log(`[scrape:${source}] ${JSON.stringify(payload)}`);
}

module.exports = { logScrapeResult };
