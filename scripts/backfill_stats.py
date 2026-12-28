"""2026년 공고 통계용 과거 공고 모으기 (읽기 전용, 저장소 데이터는 바꾸지 않음).

페이지를 거슬러 읽을 수 있는 주요 출처에서 2026년에 올라온 공고를 모아,
평소 수집과 같은 키워드 기준으로 거른 뒤 out/stats_2026.json 으로 저장한다.
"""
import json, os, re, sys, time
from datetime import date, timedelta
from urllib.parse import urlencode
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import collect as C  # noqa: E402
from bs4 import BeautifulSoup  # noqa: E402

YEAR = int(os.environ.get("YEAR", "2026"))
START, END = date(YEAR, 1, 1), date(YEAR, 12, 31)
ROOT = C.ROOT
out, status = [], []


def in_year(d):
    return bool(d) and START.isoformat() <= d[:10] <= END.isoformat()


def ice_board(base, mi, bbs, name, max_pages=400):
    """교육청 게시판(채용공고·늘봄 개인위탁)을 100건씩 거슬러 올라가며 읽는다."""
    got = []
    for page in range(1, max_pages + 1):
        q = urlencode({"mi": mi, "bbsId": bbs, "listCo": 100, "currPage": page})
        try:
            soup = BeautifulSoup(C.fetch(f"{base}selectNttList.do?{q}"), "html.parser")
        except Exception as e:  # noqa: BLE001
            print("  page", page, "error", e, flush=True); time.sleep(5); continue
        rows = soup.select("tbody tr")
        if not rows:
            break
        oldest = None
        for tr in rows:
            a = tr.select_one("a.nttInfoBtn") or tr.find("a")
            if not a:
                continue
            tds = [C.clean(td.get_text(" ")) for td in tr.find_all("td")]
            dates = [C.to_date(t) for t in tds if C.to_date(t)]
            posted = dates[0].isoformat() if dates else None
            oldest = posted or oldest
            nid = a.get("data-id")
            title = C.clean(a.get("title") or a.get_text(" "))
            org = re.sub(r"\((공립|사립)\)", "", tds[2]).strip() if len(tds) > 5 and "1981" == str(bbs) else ""
            got.append({"title": title, "org": org, "kind": tds[3] if len(tds) > 5 and str(bbs) == "1981" else "",
                        "via": name, "url": f"{base}selectNttInfo.do?" + urlencode({"mi": mi, "bbsId": bbs, "nttSn": nid}),
                        "posted": posted, "deadline": (dates[-1].isoformat() if len(dates) > 1 else None)})
        print(f"  {name} p{page} oldest={oldest} n={len(got)}", flush=True)
        if oldest and oldest < START.isoformat():
            break
        time.sleep(0.6)
    return got


def run(name, fn):
    t = time.time()
    try:
        items = fn()
        status.append({"name": name, "ok": True, "raw": len(items), "sec": round(time.time() - t)})
        return items
    except Exception as e:  # noqa: BLE001
        status.append({"name": name, "ok": False, "error": str(e)[:200]})
        print("ERR", name, e, flush=True)
        return []


srcs = {s["id"]: s for s in C.load_yaml("sources.yaml")}
kw = C.load_yaml("keywords.yaml")

raw = []
raw += run("인천광역시교육청 채용공고", lambda: ice_board("https://www.ice.go.kr/ice/na/ntt/", 10997, 1981, "인천광역시교육청 채용공고"))
raw += run("인천교육청 늘봄지원센터 개인위탁공고", lambda: ice_board("https://www.ice.go.kr/afterschool/na/ntt/", 10571, 1534, "인천교육청 늘봄지원센터 개인위탁공고(외부강사)", 60))
z = dict(srcs["zighang"]); z["pages"] = 15
raw += run("직행 채용공고", lambda: C.parse_zighang(z))
g = dict(srcs["gojobs"]); g["pages"] = 40
raw += run("나라일터", lambda: C.parse_gojobs(g))


def neulbom_year():
    C.TODAY = date(YEAR, 7, 1)  # 늘봄허브는 오늘 기준 앞뒤 기간을 묻는다: 연중 기준으로 바꿔 넓게 조회
    items = []
    for mid in (date(YEAR, 2, 15), date(YEAR, 6, 15), date(YEAR, 10, 15)):
        C.TODAY = mid
        items += C.parse_neulbom(srcs["neulbom-hub"] if "neulbom-hub" in srcs else [s for s in srcs.values() if s["type"] == "neulbom"][0])
    return items
raw += run("늘봄허브 학교별 요청", neulbom_year)

seen, instr = set(), []
for it in raw:
    if not in_year(it.get("posted")):
        continue
    c = C.classify(it, kw)
    if not c:
        continue
    k = C.norm_title(it["title"])
    if k in seen:
        continue
    seen.add(k)
    instr.append({**it, "category": c["name"] if isinstance(c, dict) else str(c), "mine": bool(c.get("mine")) if isinstance(c, dict) else False, "group": "강사 공고"})

# 지금까지 쌓인 데이터(11월 말~)도 합치기
for f, grp in [("data/postings.json", "강사 공고"), ("data/grants.json", "지원사업"), ("data/bids.json", "입찰")]:
    for it in json.load(open(ROOT / f, encoding="utf-8")).values():
        if not in_year(it.get("posted") or it.get("first_seen")):
            continue
        k = C.norm_title(it["title"])
        if k in seen:
            continue
        seen.add(k)
        instr.append({**{x: it.get(x) for x in ("title", "org", "via", "url", "posted", "deadline", "category", "mine")},
                      "posted": it.get("posted") or it.get("first_seen"), "group": grp})

# 지원사업: 예고용으로 과거 게시판을 거슬러 읽어 둔 기록
hist = json.load(open(ROOT / "data/grants_history.json", encoding="utf-8"))
for it in hist["items"]:
    if not in_year(it.get("posted")):
        continue
    k = C.norm_title(it["title"])
    if k in seen:
        continue
    seen.add(k)
    instr.append({**{x: it.get(x) for x in ("title", "org", "via", "url", "posted", "deadline")}, "category": "", "mine": False, "group": "지원사업"})

(ROOT / "out").mkdir(exist_ok=True)
(ROOT / "out/stats_2026.json").write_text(json.dumps({"year": YEAR, "made": C.NOW.isoformat(), "status": status, "items": instr}, ensure_ascii=False, indent=1), encoding="utf-8")
print(json.dumps(status, ensure_ascii=False, indent=1))
print("total", len(instr))
