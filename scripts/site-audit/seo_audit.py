#!/usr/bin/env python3
"""Crawl every URL in a site's sitemap and check the on-page SEO basics.

Usage: python3 -I seo_audit.py https://www.example.com [out.json]
Standard library only. Read-only: plain GET requests, a dozen at a time.
"""
import collections
import concurrent.futures
import gzip
import html
import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

ORIGIN = sys.argv[1].rstrip("/")
OUT = sys.argv[2] if len(sys.argv) > 2 else None
UA = "Mozilla/5.0 (compatible; RecallDeskSiteAudit/1.0)"
NS = {"sm": "http://www.sitemaps.org/schemas/sitemap/0.9"}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


OPENER = urllib.request.build_opener(NoRedirect)


def fetch(url, accept="text/html,application/xhtml+xml"):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": accept, "Accept-Encoding": "gzip"})
    started = time.time()
    try:
        with OPENER.open(req, timeout=40) as res:
            body = res.read()
            if res.headers.get("Content-Encoding") == "gzip":
                body = gzip.decompress(body)
            return res.status, dict((k.lower(), v) for k, v in res.headers.items()), body, time.time() - started
    except urllib.error.HTTPError as err:
        body = err.read() or b""
        if err.headers.get("Content-Encoding") == "gzip":
            try:
                body = gzip.decompress(body)
            except OSError:
                pass
        return err.code, dict((k.lower(), v) for k, v in err.headers.items()), body, time.time() - started
    except Exception as err:  # noqa: BLE001
        return 0, {"x-error": str(err)[:120]}, b"", time.time() - started


def sitemap_urls():
    status, _, body, _ = fetch(ORIGIN + "/sitemap.xml", "application/xml")
    assert status == 200, f"sitemap index {status}"
    root = ET.fromstring(body)
    urls, files = [], []
    children = [n.text.strip() for n in root.findall("sm:sitemap/sm:loc", NS)]
    index_lastmods = sum(1 for _ in root.findall("sm:sitemap/sm:lastmod", NS))
    if not children:  # a plain urlset
        children = [ORIGIN + "/sitemap.xml"]
    for child in children:
        status, _, body, _ = fetch(child, "application/xml")
        doc = ET.fromstring(body)
        entries = doc.findall("sm:url", NS)
        files.append((child, status, len(entries), len(body)))
        for entry in entries:
            loc = entry.find("sm:loc", NS).text.strip()
            lastmod = entry.find("sm:lastmod", NS)
            urls.append((loc, lastmod.text.strip() if lastmod is not None else None))
    return urls, files, index_lastmods, len(children)


TAG = re.compile(r"<(title|meta|link|h1|h2|h3|a|img|html)\b([^>]*)>", re.I | re.S)
ATTR = re.compile(r'([a-zA-Z:-]+)\s*=\s*"([^"]*)"')


def text_of(fragment):
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", fragment))).strip()


def analyse(url, status, headers, body, seconds):
    page = {"url": url, "status": status, "seconds": round(seconds, 3), "bytes": len(body), "problems": []}
    add = page["problems"].append
    if status != 200:
        add(f"status {status}")
        return page
    ctype = headers.get("content-type", "")
    if "text/html" not in ctype:
        add(f"content-type {ctype}")
        return page
    doc = body.decode("utf-8", "replace")
    head_end = doc.find("</head>")
    head = doc[:head_end] if head_end != -1 else doc
    rest = re.sub(r"<script\b.*?</script>|<style\b.*?</style>|<noscript\b.*?</noscript>", " ", doc[head_end:], flags=re.S | re.I)

    m = re.search(r"<title[^>]*>(.*?)</title>", head, re.S | re.I)
    title = html.unescape(m.group(1)).strip() if m else ""
    metas, links = {}, []
    for tag, raw in TAG.findall(head):
        attrs = dict((k.lower(), html.unescape(v)) for k, v in ATTR.findall(raw))
        if tag.lower() == "meta":
            key = attrs.get("name") or attrs.get("property")
            if key:
                metas[key.lower()] = attrs.get("content", "")
        elif tag.lower() == "link":
            links.append(attrs)
    canonical = next((l.get("href") for l in links if l.get("rel") == "canonical"), None)
    desc = metas.get("description", "")
    h1s = [text_of(x) for x in re.findall(r"<h1\b[^>]*>(.*?)</h1>", rest, re.S | re.I)]
    heads = re.findall(r"<(h[1-6])\b", rest, re.I)
    lang = re.search(r'<html[^>]*\blang="([^"]+)"', doc[:400], re.I)

    page.update(title=title, description=desc, canonical=canonical, h1=h1s[:2], robots=metas.get("robots", ""),
                words=len(text_of(rest).split()), cache=headers.get("cache-control", ""),
                og_image=metas.get("og:image", ""), og_type=metas.get("og:type", ""))

    if not title:
        add("no title")
    elif len(title) > 65:
        add(f"title too long ({len(title)})")
    elif len(title) < 15:
        add(f"title too short ({len(title)})")
    if "……" in title or "... |" in title or "… …" in title:
        add("title has a doubled ellipsis")
    if not desc:
        add("no meta description")
    elif len(desc) > 160:
        add(f"description too long ({len(desc)})")
    elif len(desc) < 70:
        add(f"description too short ({len(desc)})")
    if desc.rstrip().endswith("…"):
        add("description cut with an ellipsis")
    if canonical != url:
        add(f"canonical differs: {canonical}")
    if "noindex" in metas.get("robots", "") or "noindex" in headers.get("x-robots-tag", ""):
        add("noindex on a sitemap URL")
    if len(h1s) != 1:
        add(f"{len(h1s)} h1 elements")
    elif re.search(r"[a-z)][.!?][A-Z]", h1s[0]):
        add("h1 sentences run together without a space")
    # heading order: no jump of more than one level going down
    prev = 0
    for h in heads:
        level = int(h[1])
        if prev and level > prev + 1:
            add(f"heading jumps h{prev} -> h{level}")
            break
        prev = level
    if not lang or lang.group(1) != "en":
        add("html lang missing")
    if "viewport" not in metas:
        add("no viewport meta")
    for key in ("og:title", "og:description", "og:url", "og:image", "og:type", "twitter:card"):
        if not metas.get(key):
            add(f"missing {key}")
    if metas.get("og:url") and metas["og:url"] != url:
        add("og:url differs from the URL")
    if metas.get("og:image") and not metas.get("og:image:width"):
        add("og:image without width/height")
    if metas.get("og:image") and not metas.get("og:image:alt"):
        add("og:image without alt")

    types = []
    for block in re.findall(r'<script type="application/ld\+json">(.*?)</script>', doc, re.S):
        try:
            data = json.loads(block)
        except ValueError:
            add("JSON-LD does not parse")
            continue
        stack = [data]
        while stack:
            item = stack.pop()
            if isinstance(item, list):
                stack.extend(item)
            elif isinstance(item, dict):
                t = item.get("@type")
                if isinstance(t, str):
                    types.append(t)
                    if t in ("Article", "NewsArticle"):
                        for need in ("headline", "datePublished", "dateModified", "author", "publisher", "image"):
                            if need not in item:
                                add(f"Article JSON-LD without {need}")
                        if len(str(item.get("headline", ""))) > 110:
                            add("Article headline over 110 chars")
                stack.extend(v for v in item.values() if isinstance(v, (dict, list)))
    page["ld_types"] = sorted(set(types))
    if not types:
        add("no JSON-LD")

    hrefs = []
    for raw in re.findall(r"<a\b([^>]*)>", rest, re.I | re.S):
        attrs = dict((k.lower(), html.unescape(v)) for k, v in ATTR.findall(raw))
        href = attrs.get("href")
        if not href or href.startswith(("#", "mailto:", "tel:", "javascript:")):
            continue
        absolute = urllib.parse.urljoin(url, href)
        if absolute.startswith(ORIGIN + "/") or absolute == ORIGIN:
            hrefs.append(urllib.parse.urldefrag(absolute)[0])
        elif attrs.get("target") == "_blank" and "noopener" not in attrs.get("rel", ""):
            add("external target=_blank link without rel=noopener")
    page["links"] = sorted(set(hrefs))
    imgs = re.findall(r"<img\b([^>]*)>", rest, re.I | re.S)
    page["imgs"] = len(imgs)
    if any("alt=" not in i for i in imgs):
        add("img without alt")
    if any(("width=" not in i or "height=" not in i) for i in imgs):
        add("img without width/height")
    return page


def main():
    urls, files, index_lastmods, n_children = sitemap_urls()
    print(f"sitemap: {len(files)} files, {len(urls)} URLs, index entries with lastmod: {index_lastmods}/{n_children}")
    for name, status, count, size in files:
        flag = "" if status == 200 and count > 0 else "  <-- check"
        if count == 0 or status != 200 or count > 45000:
            print(f"  {name} status {status} urls {count}{flag}")
    locs = [u for u, _ in urls]
    dupes = [u for u, c in collections.Counter(locs).items() if c > 1]
    print(f"duplicate sitemap URLs: {len(dupes)} | not on the canonical origin: {sum(1 for u in locs if not u.startswith(ORIGIN))} | without lastmod: {sum(1 for _, l in urls if not l)}")

    pages = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as pool:
        futures = {pool.submit(fetch, u): u for u in dict.fromkeys(locs)}
        for done in concurrent.futures.as_completed(futures):
            u = futures[done]
            pages[u] = analyse(u, *done.result())

    # internal link targets that are not sitemap URLs: check each once
    targets = collections.Counter()
    for p in pages.values():
        for link in p.get("links", []):
            targets[link] += 1
    extra = [t for t in targets if t not in pages]
    extra_status = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as pool:
        futures = {pool.submit(fetch, t): t for t in extra}
        for done in concurrent.futures.as_completed(futures):
            t = futures[done]
            status, headers, _, _ = done.result()
            extra_status[t] = (status, headers.get("location", ""))

    problems = collections.defaultdict(list)
    for p in pages.values():
        for prob in p["problems"]:
            problems[re.sub(r"\(\d+\)|: .*$|\d+ h1", lambda m: "(n)" if "(" in m.group(0) else (": …" if ":" in m.group(0) else "n h1"), prob)].append(p["url"])
    titles = collections.defaultdict(list)
    descs = collections.defaultdict(list)
    for p in pages.values():
        if p.get("title"):
            titles[p["title"]].append(p["url"])
        if p.get("description"):
            descs[p["description"]].append(p["url"])
    dup_titles = {t: u for t, u in titles.items() if len(u) > 1}
    dup_descs = {d: u for d, u in descs.items() if len(u) > 1}
    inbound = collections.Counter()
    for p in pages.values():
        for link in p.get("links", []):
            if link != p["url"]:
                inbound[link] += 1
    orphans = [u for u in pages if inbound[u] == 0 and u.rstrip("/") != ORIGIN]
    broken = {t: s for t, s in extra_status.items() if s[0] != 200}

    ok = [p for p in pages.values() if p["status"] == 200]
    secs = sorted(p["seconds"] for p in ok)
    print(f"pages fetched: {len(pages)} | 200: {len(ok)} | median {secs[len(secs)//2] if secs else 0}s | p95 {secs[int(len(secs)*0.95)] if secs else 0}s | slowest {secs[-1] if secs else 0}s")
    print(f"pages with no problems: {sum(1 for p in pages.values() if not p['problems'])}")
    print("--- problems by kind (count, two examples)")
    for kind, where in sorted(problems.items(), key=lambda kv: -len(kv[1])):
        print(f"  {len(where):5d}  {kind}")
        for example in where[:2]:
            print(f"           {example[len(ORIGIN):] or '/'}")
    print(f"--- duplicate titles: {len(dup_titles)} groups covering {sum(len(u) for u in dup_titles.values())} pages")
    for t, u in sorted(dup_titles.items(), key=lambda kv: -len(kv[1]))[:5]:
        print(f"  x{len(u)}  {t[:90]}")
        for example in u[:2]:
            print(f"           {example[len(ORIGIN):]}")
    print(f"--- duplicate descriptions: {len(dup_descs)} groups covering {sum(len(u) for u in dup_descs.values())} pages")
    for d, u in sorted(dup_descs.items(), key=lambda kv: -len(kv[1]))[:5]:
        print(f"  x{len(u)}  {d[:110]}")
    print(f"--- sitemap pages with no inbound internal link: {len(orphans)}")
    for example in orphans[:6]:
        print(f"           {example[len(ORIGIN):]}")
    print(f"--- internal links to non-sitemap URLs: {len(extra)} | not 200: {len(broken)}")
    for t, s in list(broken.items())[:12]:
        print(f"  {s[0]} {t[len(ORIGIN):]} {('-> ' + s[1]) if s[1] else ''}  (linked from {targets[t]} pages)")
    print("--- non-sitemap link targets that are 200 (sample)")
    for t in sorted(t for t, s in extra_status.items() if s[0] == 200)[:25]:
        print(f"           {t[len(ORIGIN):] or '/'}")
    lens = sorted(len(p.get("title", "")) for p in ok)
    dlens = sorted(len(p.get("description", "")) for p in ok)
    words = sorted(p.get("words", 0) for p in ok)
    print(f"--- title length min/median/max: {lens[0]}/{lens[len(lens)//2]}/{lens[-1]} | description: {dlens[0]}/{dlens[len(dlens)//2]}/{dlens[-1]} | words: {words[0]}/{words[len(words)//2]}/{words[-1]}")
    print("--- thinnest pages")
    for p in sorted(ok, key=lambda p: p.get("words", 0))[:5]:
        print(f"  {p.get('words')} words  {p['url'][len(ORIGIN):] or '/'}")
    print("--- structured data types in use:", dict(collections.Counter(t for p in ok for t in p.get("ld_types", [])).most_common()))
    if OUT:
        with open(OUT, "w") as handle:
            json.dump({"pages": pages, "extra": extra_status}, handle)


if __name__ == "__main__":
    main()
