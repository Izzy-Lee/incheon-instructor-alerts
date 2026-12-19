"""Read-only probe: fetch candidate URLs, print status/title and board-like links."""
import os, re, sys, requests, urllib3
from bs4 import BeautifulSoup
urllib3.disable_warnings()
H = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36"}
KW = re.compile(os.environ.get("KW", "채용|공지|모집|강사|공고"))
for u in os.environ["URLS"].split():
    print("=" * 80, "\n", u)
    for verify in (True, False):
        try:
            r = requests.get(u, headers=H, timeout=25, verify=verify)
            break
        except Exception as e:
            print("  ERR verify=%s %s" % (verify, str(e)[:160]))
            r = None
    if r is None:
        continue
    r.encoding = r.apparent_encoding if not r.encoding or r.encoding.lower() == "iso-8859-1" else r.encoding
    t = r.text
    s = BeautifulSoup(t, "html.parser")
    print("  status", r.status_code, "final", r.url, "len", len(t), "bot", "pageViewChk" in t)
    print("  title", (s.title.string or "").strip()[:80] if s.title else "")
    sel = os.environ.get("SEL")
    if sel:
        for el in s.select(sel)[:3]:
            print("  SEL>", str(el)[:1500])
    seen = 0
    for a in s.find_all("a"):
        tx = " ".join(a.get_text(" ").split())[:60]
        if KW.search(tx) and seen < 25:
            print("   ", tx, "->", a.get("href"), (a.get("onclick") or "")[:80])
            seen += 1
