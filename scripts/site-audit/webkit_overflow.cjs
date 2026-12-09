// Load pages in WebKit (Safari's engine) at iPhone sizes and report anything
// that makes a page wider than the screen. Usage:
//   node webkit_overflow.cjs <path-to-playwright-core> <origin> [path ...]
const [, , lib, origin, ...paths] = process.argv;
const { webkit } = require(lib);

const UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

async function measure(page) {
  return await page.evaluate(async () => {
    const vw = window.innerWidth;
    const worst = new Map();
    let maxDoc = 0;
    let maxPan = 0;
    const describe = (el) => {
      const c = typeof el.className === "string" ? el.className : (el.className && el.className.baseVal) || "";
      return el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (c ? "." + c.trim().split(/\s+/).slice(0, 2).join(".") : "");
    };
    const clipper = (el) => {
      for (let n = el.parentElement; n; n = n.parentElement) {
        const o = getComputedStyle(n).overflowX;
        if (/(hidden|clip|auto|scroll)/.test(o)) return describe(n) + "(" + o + ")";
      }
      return "nothing";
    };
    const height = document.documentElement.scrollHeight;
    for (let y = 0; y <= height; y += 450) {
      window.scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 70));
      maxDoc = Math.max(maxDoc, document.documentElement.scrollWidth, document.body.scrollWidth);
      window.scrollTo(300, y);
      maxPan = Math.max(maxPan, window.scrollX);
      window.scrollTo(0, y);
      for (const el of document.querySelectorAll("body *")) {
        const b = el.getBoundingClientRect();
        if (b.width === 0 || b.height === 0) continue;
        const over = Math.max(b.right - vw, -b.left);
        if (over > 1) {
          const k = describe(el);
          const prev = worst.get(k);
          if (!prev || over > prev.over) {
            worst.set(k, { over: Math.round(over), left: Math.round(b.left), right: Math.round(b.right), clip: clipper(el) });
          }
        }
      }
    }
    window.scrollTo(0, 0);
    return {
      vw,
      client: document.documentElement.clientWidth,
      maxDoc,
      maxPan,
      worst: [...worst.entries()].sort((a, b) => b[1].over - a[1].over).slice(0, 8),
    };
  });
}

(async () => {
  const browser = await webkit.launch();
  console.log("WebKit", browser.version());
  let bad = 0;
  for (const width of [320, 375, 393, 402, 430]) {
    const context = await browser.newContext({
      viewport: { width, height: 800 },
      deviceScaleFactor: 3,
      isMobile: true,
      hasTouch: true,
      userAgent: UA,
    });
    const page = await context.newPage();
    for (const path of paths) {
      try {
        await page.goto(origin + path, { waitUntil: "load", timeout: 45000 });
        if (path === "/") await page.waitForSelector(".recall-card", { timeout: 30000 }).catch(() => {});
        await page.waitForTimeout(900);
        const r = await measure(page);
        const wide = r.maxDoc > r.vw + 1 || r.maxPan > 0 || r.worst.some(([, v]) => v.clip === "nothing");
        if (wide) {
          bad++;
          console.log(`${width}px ${path}: screen ${r.vw}, widest document ${r.maxDoc}, can pan ${r.maxPan}px`);
          for (const [k, v] of r.worst) console.log(`     ${k}: ${v.over}px past [${v.left}..${v.right}] clipped by ${v.clip}`);
        }
      } catch (error) {
        bad++;
        console.log(`${width}px ${path}: ERROR ${String(error).slice(0, 120)}`);
      }
    }
    await context.close();
  }
  await browser.close();
  console.log(bad === 0 ? "no page is wider than the screen at any width" : `${bad} page/width combinations are wider than the screen`);
})();
