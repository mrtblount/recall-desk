// How fast pages load on a mid-range phone on a slow connection.
//
//   node scripts/site-audit/page_speed.cjs <path-to-playwright-core> <origin> [path ...]
//
// Loads each path in Chromium the way Lighthouse's mobile test does: a
// phone-sized screen, the processor slowed four times, and a slow 4G line
// (1.6 Mbps down, 750 kbps up, 150 ms round trip). Each page is loaded three
// times with an empty cache and the middle run is reported. Read-only.
//
// These are lab numbers from this machine. They say whether a page is light
// or heavy and what is slow about it; the Core Web Vitals that Google uses
// for ranking are measured on real visitors' phones (Search Console, "Core
// Web Vitals"), and take about a month of traffic to appear.
//
// "Good" limits (web.dev): first paint 1.8 s, largest paint 2.5 s, layout
// shift 0.1, blocked main thread 200 ms.

const [, , corePath, originArg, ...pathArgs] = process.argv;
if (!corePath || !originArg) {
  console.error("usage: node page_speed.cjs <path-to-playwright-core> <origin> [path ...]");
  process.exit(2);
}
const { chromium } = require(corePath);
const origin = originArg.replace(/\/+$/, "");
const paths = pathArgs.length > 0 ? pathArgs : ["/", "/recalls", "/pricing"];
const RUNS = 3;

const PHONE = {
  viewport: { width: 412, height: 823 },
  deviceScaleFactor: 1.75,
  isMobile: true,
  hasTouch: true,
  userAgent:
    "Mozilla/5.0 (Linux; Android 11; moto g power (2022)) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
};

// Lighthouse's "applied" slow-4G numbers.
const LINE = {
  offline: false,
  latency: 562.5,
  downloadThroughput: (1.6 * 1024 * 1024 * 0.9) / 8,
  uploadThroughput: (750 * 1024 * 0.9) / 8,
};

// Runs in the page before anything else: records paints, shifts and long tasks.
const RECORDER = `(() => {
  const m = (window.__speed = { fcp: null, lcp: null, lcpWhat: "", cls: 0, blocked: 0, longTasks: 0 });
  const watch = (type, each) => {
    try {
      new PerformanceObserver((list) => list.getEntries().forEach(each)).observe({ type, buffered: true });
    } catch (e) {}
  };
  watch("paint", (e) => { if (e.name === "first-contentful-paint") m.fcp = e.startTime; });
  watch("largest-contentful-paint", (e) => {
    m.lcp = e.startTime;
    const el = e.element;
    m.lcpWhat = el ? el.tagName.toLowerCase() + (el.tagName === "IMG" ? " " + (el.currentSrc || el.src || "").split("/").pop().slice(0, 40) : " \\"" + (el.textContent || "").trim().slice(0, 40) + "\\"") : (e.url || "").split("/").pop().slice(0, 40);
  });
  watch("layout-shift", (e) => { if (!e.hadRecentInput) m.cls += e.value; });
  watch("longtask", (e) => { m.longTasks++; if (m.fcp !== null && e.startTime >= m.fcp) m.blocked += Math.max(0, e.duration - 50); });
})();`;

const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
const secs = (ms) => (ms === null || ms === undefined ? "  n/a" : `${(ms / 1000).toFixed(2)}s`);
const kb = (bytes) => `${Math.round(bytes / 1024)}`.padStart(5);

async function load(browser, url) {
  const context = await browser.newContext(PHONE);
  const page = await context.newPage();
  await page.addInitScript(RECORDER);
  const client = await context.newCDPSession(page);
  await client.send("Network.enable");
  await client.send("Network.setCacheDisabled", { cacheDisabled: true });
  await client.send("Network.emulateNetworkConditions", LINE);
  await client.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  const sizes = new Map();
  const kinds = new Map();
  client.on("Network.responseReceived", (e) => kinds.set(e.requestId, e.type));
  client.on("Network.loadingFinished", (e) => sizes.set(e.requestId, e.encodedDataLength));
  const response = await page.goto(url, { waitUntil: "load", timeout: 120000 });
  // Let late paints, fonts and scripts settle.
  await page.waitForTimeout(4000);
  const m = await page.evaluate(() => {
    const nav = performance.getEntriesByType("navigation")[0];
    return {
      ...window.__speed,
      ttfb: nav ? nav.responseStart : null,
      loaded: nav ? nav.loadEventEnd : null,
      nodes: document.getElementsByTagName("*").length,
    };
  });
  const byKind = {};
  let total = 0;
  for (const [id, bytes] of sizes) {
    const kind = kinds.get(id) || "Other";
    byKind[kind] = (byKind[kind] || 0) + bytes;
    total += bytes;
  }
  await context.close();
  return { status: response ? response.status() : 0, ...m, total, byKind, requests: sizes.size };
}

(async () => {
  const browser = await chromium.launch();
  console.log(`${origin}: phone screen, processor slowed 4x, slow 4G, empty cache, middle of ${RUNS} loads\n`);
  console.log("first    largest  shift  blocked  first   fully    total  requests  page");
  console.log("paint    paint           thread   byte    loaded   KB");
  const verdicts = [];
  for (const path of paths) {
    const runs = [];
    for (let i = 0; i < RUNS; i++) {
      try {
        runs.push(await load(browser, origin + path));
      } catch (error) {
        console.log(`  failed to load ${path}: ${String(error).slice(0, 120)}`);
      }
    }
    if (runs.length === 0) continue;
    const pick = (key) => median(runs.map((r) => r[key] ?? 0));
    const mid = [...runs].sort((a, b) => (a.lcp ?? 0) - (b.lcp ?? 0))[Math.floor(runs.length / 2)];
    const row = { fcp: pick("fcp"), lcp: pick("lcp"), cls: pick("cls"), blocked: pick("blocked"), ttfb: pick("ttfb"), loaded: pick("loaded") };
    console.log(
      `${secs(row.fcp)}   ${secs(row.lcp)}   ${row.cls.toFixed(3)}  ${String(Math.round(row.blocked)).padStart(4)}ms  ${secs(row.ttfb)}  ${secs(row.loaded)}  ${kb(mid.total)}  ${String(mid.requests).padStart(5)}     ${path}`,
    );
    const kinds = Object.entries(mid.byKind)
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `${k.toLowerCase()} ${Math.round(v / 1024)} KB`)
      .join(", ");
    console.log(`         largest paint is: ${mid.lcpWhat || "n/a"} | ${kinds} | ${mid.nodes} elements | status ${mid.status}`);
    const over = [];
    if (row.fcp > 1800) over.push(`first paint ${secs(row.fcp)} (good is 1.80s)`);
    if (row.lcp > 2500) over.push(`largest paint ${secs(row.lcp)} (good is 2.50s)`);
    if (row.cls > 0.1) over.push(`layout shift ${row.cls.toFixed(3)} (good is 0.100)`);
    if (row.blocked > 200) over.push(`main thread blocked ${Math.round(row.blocked)}ms (good is 200ms)`);
    verdicts.push({ path, over });
  }
  await browser.close();
  console.log("");
  const slow = verdicts.filter((v) => v.over.length > 0);
  if (slow.length === 0) console.log(`All ${verdicts.length} pages are inside every "good" limit.`);
  for (const v of slow) console.log(`OVER  ${v.path}: ${v.over.join("; ")}`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
