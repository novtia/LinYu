"""前台流量采集、清洗与后台全维度客流统计服务。"""

from __future__ import annotations

import hashlib
import re
import threading
import time
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from typing import Dict, Iterable, List, Optional, Tuple
from urllib.parse import urlparse

from fastapi import Request
from sqlalchemy import func
from sqlalchemy.orm import Session, selectinload

from ..models import Order, OrderPayment, PageView, Product, User
from ..schemas import (
    DashboardTrafficOut,
    DashboardTrafficPeriodOut,
    TrafficBucketItemOut,
    TrafficFunnelStepOut,
    TrafficHitIn,
    TrafficKpisOut,
    TrafficOverviewOut,
    TrafficPageRankOut,
    TrafficProductRankOut,
    TrafficRecentHitOut,
    TrafficSeriesOut,
)
from .commission import SALE_COMMISSION, SALE_NORMAL, is_commission_mode
from .ratelimit import TRUST_PROXY_HEADERS

SHANGHAI = timezone(timedelta(hours=8))
RETENTION_DAYS = 90
ONLINE_WINDOW_MINUTES = 5
PAID_STATUSES = ("paid", "completed", "deposit_paid", "awaiting_balance")

_BOT_RE = re.compile(
    r"(?:bot|spider|crawler|slurp|\bcurl\b|\bwget\b|python-requests|python-urllib|"
    r"httpx|aiohttp|go-http-client|headlesschrome|phantomjs|lighthouse|pagespeed|"
    r"pingdom|uptimerobot|statuscake|censys|zgrab|masscan|nmap|bytespider|gptbot|"
    r"claudebot|oai-searchbot|perplexitybot|bingpreview|facebookexternalhit|"
    r"telegrambot|discordbot|slackbot|applebot|yandex|baiduspider|sogou|360spider|"
    r"semrush|ahrefs|mj12bot|dotbot)",
    re.IGNORECASE,
)

_STATIC_EXT_RE = re.compile(
    r"\.(?:js|mjs|css|map|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|eot|txt|xml|json)$",
    re.IGNORECASE,
)
_PRODUCT_PATH_RE = re.compile(r"^/product/(\d+)$")

_COUNTRY_NAMES: Dict[str, str] = {
    "CN": "中国大陆",
    "HK": "中国香港",
    "MO": "中国澳门",
    "TW": "中国台湾",
    "US": "美国",
    "JP": "日本",
    "SG": "新加坡",
    "KR": "韩国",
    "GB": "英国",
    "DE": "德国",
    "FR": "法国",
    "CA": "加拿大",
    "AU": "澳大利亚",
    "MY": "马来西亚",
    "TH": "泰国",
    "VN": "越南",
    "ID": "印度尼西亚",
    "PH": "菲律宾",
    "IN": "印度",
    "NL": "荷兰",
    "RU": "俄罗斯",
    "IT": "意大利",
    "ES": "西班牙",
    "CH": "瑞士",
    "SE": "瑞典",
    "BR": "巴西",
    "NZ": "新西兰",
}

_SEARCH_HOSTS = (
    "google.",
    "bing.com",
    "baidu.com",
    "sogou.com",
    "so.com",
    "sm.cn",
    "duckduckgo.com",
    "yahoo.",
    "yandex.",
)

_SOCIAL_HOSTS = (
    "weixin.qq.com",
    "qq.com",
    "weibo.com",
    "weibo.cn",
    "xiaohongshu.com",
    "xhslink.com",
    "bilibili.com",
    "b23.tv",
    "douyin.com",
    "tiktok.com",
    "t.co",
    "twitter.com",
    "x.com",
    "t.me",
    "telegram.org",
    "discord.com",
    "discord.gg",
    "zhihu.com",
    "douban.com",
    "tieba.baidu.com",
    "facebook.com",
    "instagram.com",
    "reddit.com",
)

_PAYMENT_RETURN_HOSTS = (
    "alipay.com",
    "alipaydev.com",
    "tenpay.com",
    "wx.tenpay.com",
)

_SOURCE_LABELS = {
    "direct": "直接访问",
    "search": "搜索引擎",
    "social": "社交分享",
    "external": "外部链接",
}

_DEVICE_LABELS = {
    "mobile": "手机",
    "desktop": "电脑",
    "tablet": "平板",
}

_PAGE_KIND_TITLES = {
    "home": "商城首页",
    "product": "商品详情",
    "checkout": "收银结算",
    "orders": "订单查询",
    "commissions": "我的约稿",
    "shelf": "我的书架",
    "reader": "在线阅读器",
    "other": "其他页面",
}

_DEDUP_WINDOW_SEC = 3.0
_dedup_lock = threading.Lock()
_dedup_hits: Dict[Tuple[str, str], float] = {}
_dedup_last_sweep = 0.0


def _now_utc() -> datetime:
    return datetime.utcnow()


def _as_utc_naive(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt
    return dt.astimezone(timezone.utc).replace(tzinfo=None)


def _to_shanghai(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(SHANGHAI)


def _midnight_utc(day: date) -> datetime:
    return _as_utc_naive(datetime(day.year, day.month, day.day, tzinfo=SHANGHAI))


def _last_day_of_month(year: int, month: int) -> int:
    if month == 12:
        nxt = date(year + 1, 1, 1)
    else:
        nxt = date(year, month + 1, 1)
    return (nxt - timedelta(days=1)).day


def _is_trusted_proxy(request: Request) -> bool:
    if TRUST_PROXY_HEADERS:
        return True
    host = request.client.host if request.client else ""
    return host in ("127.0.0.1", "::1", "localhost")


def extract_client_ip(request: Request) -> str:
    if _is_trusted_proxy(request):
        for header in ("cf-connecting-ip", "x-real-ip"):
            val = (request.headers.get(header) or "").strip()
            if val:
                return val
        forwarded = (request.headers.get("x-forwarded-for") or "").strip()
        if forwarded:
            first = forwarded.split(",")[0].strip()
            if first:
                return first
    return (request.client.host if request.client else "") or "unknown"


def mask_ip(ip: str) -> str:
    raw = (ip or "").strip()
    if not raw or raw == "unknown":
        return "未知"
    if raw in ("127.0.0.1", "::1", "localhost"):
        return "127.0.0.*"
    if "." in raw and ":" not in raw:
        parts = raw.split(".")
        if len(parts) == 4:
            return f"{parts[0]}.{parts[1]}.{parts[2]}.*"
        return raw[:15]
    if ":" in raw:
        segs = [s for s in raw.split(":") if s]
        head = ":".join(segs[:3]) if segs else raw[:12]
        return f"{head}:*:*"
    return raw[:16]


def extract_country(request: Request, raw_ip: str) -> str:
    if _is_trusted_proxy(request):
        code = (request.headers.get("cf-ipcountry") or "").strip().upper()
        if code and code not in ("XX", "T1"):
            return _COUNTRY_NAMES.get(code, code)
    if raw_ip in ("127.0.0.1", "::1", "localhost"):
        return "本地网络"
    return "未知"


def is_bot_ua(ua: str) -> bool:
    text = (ua or "").strip()
    if len(text) < 8:
        return True
    return bool(_BOT_RE.search(text))


def parse_ua(ua: str, screen_w: Optional[int] = None) -> Tuple[str, str, str]:
    """返回 (device, browser, os)。"""
    u = ua or ""
    ul = u.lower()

    if "micromessenger" in ul:
        browser = "微信内置"
    elif "alipayclient" in ul:
        browser = "支付宝内置"
    elif "qq/" in ul or "mqqbrowser" in ul:
        browser = "QQ内置"
    elif "edg/" in ul or "edga/" in ul or "edgios/" in ul:
        browser = "Edge"
    elif "firefox/" in ul or "fxios/" in ul:
        browser = "Firefox"
    elif "opr/" in ul or "opera" in ul:
        browser = "Opera"
    elif "chrome/" in ul or "crios/" in ul:
        browser = "Chrome"
    elif "safari/" in ul:
        browser = "Safari"
    else:
        browser = "其他"

    if any(k in ul for k in ("iphone", "ipad", "ipod", "cpu os", "cpu iphone os")):
        os_name = "iOS"
    elif "android" in ul:
        os_name = "Android"
    elif "windows nt" in ul or "windows" in ul:
        os_name = "Windows"
    elif "mac os x" in ul or "macintosh" in ul:
        os_name = "macOS"
    elif "linux" in ul:
        os_name = "Linux"
    else:
        os_name = "其他"

    if "ipad" in ul or "tablet" in ul or ("android" in ul and "mobile" not in ul):
        device = "tablet"
    elif (
        any(k in ul for k in ("mobile", "iphone", "ipod", "android", "micromessenger", "alipayclient"))
        or (screen_w is not None and 0 < screen_w < 768)
    ):
        device = "mobile"
    else:
        device = "desktop"

    return device, browser, os_name


def normalize_and_classify_path(raw_path: str) -> Optional[Tuple[str, str, Optional[int]]]:
    """规范化路由并识别页面类别与商品 ID。后台或静态资源返回 None。"""
    p = (raw_path or "").strip()
    if not p:
        return None
    if "://" in p:
        p = urlparse(p).path or "/"
    p = p.split("?", 1)[0].split("#", 1)[0].strip()
    if not p.startswith("/"):
        p = "/" + p
    p = re.sub(r"/{2,}", "/", p)
    if len(p) > 1 and p.endswith("/"):
        p = p.rstrip("/")

    lowered = p.lower()
    if (
        lowered == "/admin"
        or lowered.startswith("/admin/")
        or lowered.startswith("/api/")
        or lowered.startswith("/uploads/")
        or _STATIC_EXT_RE.search(lowered)
    ):
        return None

    if p == "/":
        return "/", "home", None

    m_prod = _PRODUCT_PATH_RE.match(p)
    if m_prod:
        pid = int(m_prod.group(1))
        return f"/product/{pid}", "product", pid

    if p == "/checkout":
        return "/checkout", "checkout", None
    if p.startswith("/pay/usdt/"):
        return "/pay/usdt/:id", "checkout", None

    if p == "/orders":
        return "/orders", "orders", None
    if p.startswith("/orders/"):
        return "/orders/:id", "orders", None

    if p == "/commissions" or p.startswith("/commissions/"):
        return "/commissions", "commissions", None

    if p == "/shelf" or p.startswith("/shelf/"):
        return "/shelf", "shelf", None

    if p.startswith("/read/"):
        return "/read/:id", "reader", None

    return p[:180], "other", None


def classify_referrer(referrer: str, request_host: str) -> Tuple[str, str]:
    """返回 (ref_source, referrer_host)。同域或支付回跳归为 direct。"""
    raw = (referrer or "").strip()
    if not raw:
        return "direct", ""
    try:
        parsed = urlparse(raw)
        host = (parsed.hostname or "").strip().lower()
    except Exception:
        return "direct", ""
    if not host:
        return "direct", ""

    req_host = (request_host or "").split(":", 1)[0].strip().lower()
    clean_host = host[4:] if host.startswith("www.") else host
    clean_req = req_host[4:] if req_host.startswith("www.") else req_host

    if clean_host in ("localhost", "127.0.0.1", "xinx.shop") or (clean_req and clean_host == clean_req):
        return "direct", ""
    if any(clean_host == h or clean_host.endswith("." + h) for h in _PAYMENT_RETURN_HOSTS):
        return "direct", ""
    if any(h in clean_host for h in _SEARCH_HOSTS):
        return "search", clean_host[:120]
    if any(clean_host == h or clean_host.endswith("." + h) for h in _SOCIAL_HOSTS):
        return "social", clean_host[:120]
    return "external", clean_host[:120]


def _clean_token(raw: str, fallback_seed: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9_-]", "", (raw or "").strip())
    if 8 <= len(cleaned) <= 64:
        return cleaned
    digest = hashlib.sha256(fallback_seed.encode("utf-8", errors="ignore")).hexdigest()[:24]
    return f"v_{digest}"


def _is_duplicate_hit(visitor_id: str, path: str) -> bool:
    global _dedup_last_sweep
    now = time.monotonic()
    key = (visitor_id, path)
    with _dedup_lock:
        if now - _dedup_last_sweep > 60.0 or len(_dedup_hits) > 4000:
            _dedup_last_sweep = now
            stale = [k for k, ts in _dedup_hits.items() if now - ts > 30.0]
            for k in stale:
                _dedup_hits.pop(k, None)
        prev = _dedup_hits.get(key)
        if prev is not None and now - prev < _DEDUP_WINDOW_SEC:
            return True
        _dedup_hits[key] = now
        return False


def record_page_view(
    db: Session,
    request: Request,
    body: TrafficHitIn,
    viewer: Optional[User] = None,
) -> bool:
    """记录一次前台浏览。若属于管理员、后台路径、爬虫或短时重复则返回 False。"""
    if viewer and viewer.role == "admin":
        return False

    ua = request.headers.get("user-agent") or ""
    if is_bot_ua(ua):
        return False

    classified = normalize_and_classify_path(body.path)
    if not classified:
        return False
    norm_path, page_kind, product_id = classified

    raw_ip = extract_client_ip(request)
    today_salt = datetime.now(SHANGHAI).strftime("%Y-%m")
    visitor_id = _clean_token(body.visitor_id, f"{raw_ip}|{ua}|{today_salt}")
    session_id = _clean_token(body.session_id, f"{visitor_id}|{datetime.now(SHANGHAI).strftime('%Y-%m-%d-%H')}")

    if _is_duplicate_hit(visitor_id, norm_path):
        return False

    device, browser, os_name = parse_ua(ua, body.screen_w)
    req_host = request.headers.get("x-forwarded-host") or request.headers.get("host") or ""
    ref_source, referrer_host = classify_referrer(body.referrer, req_host)
    country = extract_country(request, raw_ip)
    ip_masked = mask_ip(raw_ip)

    row = PageView(
        visitor_id=visitor_id,
        session_id=session_id,
        user_id=viewer.id if viewer else None,
        path=norm_path,
        page_kind=page_kind,
        product_id=product_id,
        ref_source=ref_source,
        referrer_host=referrer_host,
        device=device,
        browser=browser,
        os=os_name,
        country=country,
        ip_masked=ip_masked,
        created_at=_now_utc(),
    )
    db.add(row)
    db.commit()
    return True


def purge_expired_page_views(db: Session, retention_days: int = RETENTION_DAYS) -> int:
    cutoff = _now_utc() - timedelta(days=retention_days)
    deleted = (
        db.query(PageView)
        .filter(PageView.created_at < cutoff)
        .delete(synchronize_session=False)
    )
    if deleted:
        db.commit()
    return int(deleted or 0)


class _PeriodWindow:
    def __init__(
        self,
        period: str,
        label: str,
        unit: str,
        from_utc: datetime,
        to_utc: datetime,
        prev_from_utc: datetime,
        prev_to_utc: datetime,
        keys: List[str],
        labels: List[str],
    ) -> None:
        self.period = period
        self.label = label
        self.unit = unit
        self.from_utc = from_utc
        self.to_utc = to_utc
        self.prev_from_utc = prev_from_utc
        self.prev_to_utc = prev_to_utc
        self.keys = keys
        self.labels = labels


def _resolve_period(period: str, now_utc: Optional[datetime] = None) -> _PeriodWindow:
    now = now_utc or _now_utc()
    now_sh = _to_shanghai(now)
    today = now_sh.date()
    today_0 = _midnight_utc(today)
    elapsed = max(timedelta(0), now - today_0)

    if period == "today":
        yest = today - timedelta(days=1)
        yest_0 = _midnight_utc(yest)
        keys = [str(h) for h in range(24)]
        labels = [f"{h}时" for h in range(24)]
        return _PeriodWindow(
            period="today",
            label="今日",
            unit="hour",
            from_utc=today_0,
            to_utc=now,
            prev_from_utc=yest_0,
            prev_to_utc=yest_0 + elapsed,
            keys=keys,
            labels=labels,
        )

    if period == "month":
        start_day = date(today.year, today.month, 1)
        if today.month == 1:
            pm_y, pm_m = today.year - 1, 12
        else:
            pm_y, pm_m = today.year, today.month - 1
        clamp = min(today.day, _last_day_of_month(pm_y, pm_m))
        prev_start = date(pm_y, pm_m, 1)
        prev_clamp = date(pm_y, pm_m, clamp)
        keys: List[str] = []
        labels: List[str] = []
        for d in range(1, today.day + 1):
            cur_d = date(today.year, today.month, d)
            keys.append(cur_d.isoformat())
            labels.append(f"{cur_d.month}/{cur_d.day}")
        return _PeriodWindow(
            period="month",
            label="本月",
            unit="day",
            from_utc=_midnight_utc(start_day),
            to_utc=now,
            prev_from_utc=_midnight_utc(prev_start),
            prev_to_utc=_midnight_utc(prev_clamp) + elapsed,
            keys=keys,
            labels=labels,
        )

    n = 7 if period == "7" else 30
    pid = "7" if n == 7 else "30"
    start_day = today - timedelta(days=n - 1)
    prev_end_day = start_day - timedelta(days=1)
    prev_start_day = prev_end_day - timedelta(days=n - 1)
    keys = []
    labels = []
    for i in range(n):
        d = start_day + timedelta(days=i)
        keys.append(d.isoformat())
        labels.append(f"{d.month}/{d.day}")
    return _PeriodWindow(
        period=pid,
        label="近 7 日" if n == 7 else "近 30 日",
        unit="day",
        from_utc=_midnight_utc(start_day),
        to_utc=now,
        prev_from_utc=_midnight_utc(prev_start_day),
        prev_to_utc=_midnight_utc(prev_end_day) + elapsed,
        keys=keys,
        labels=labels,
    )


def _session_metrics(rows: Iterable[PageView]) -> Tuple[int, int, int, float]:
    """返回 (pv, uv, sessions, bounce_rate_pct)。"""
    pv = 0
    visitors = set()
    session_counts: Dict[str, int] = defaultdict(int)
    for r in rows:
        pv += 1
        visitors.add(r.visitor_id)
        sid = r.session_id or r.visitor_id
        session_counts[sid] += 1
    uv = len(visitors)
    sessions = len(session_counts)
    bounced = sum(1 for c in session_counts.values() if c == 1)
    bounce_rate = round((bounced / sessions) * 100, 1) if sessions else 0.0
    return pv, uv, sessions, bounce_rate


def _paid_orders_in_window(
    orders: List[Order],
    start_utc: datetime,
    end_utc: datetime,
) -> Tuple[int, Dict[int, Tuple[set, float]]]:
    """统计时间窗内已付款订单数，以及按商品维度的 (成单集合, 实收金额)。"""
    paid_order_ids = set()
    prod_stats: Dict[int, List] = {}

    def _add_prod(pid: Optional[int], oid: str, amount: float) -> None:
        if not pid:
            return
        slot = prod_stats.get(pid)
        if slot is None:
            slot = [set(), 0.0]
            prod_stats[pid] = slot
        slot[0].add(oid)
        slot[1] += amount

    for o in orders:
        first_item = o.items[0] if o.items else None
        pid = first_item.product_id if first_item else None
        paid_pays = [p for p in (o.payments or []) if p.status == "paid" and p.paid_at]
        if paid_pays:
            for p in paid_pays:
                at = _as_utc_naive(p.paid_at)
                if start_utc <= at <= end_utc:
                    paid_order_ids.add(o.id)
                    _add_prod(pid, o.id, float(p.amount or 0))
            continue
        if o.status in PAID_STATUSES and (o.paid_at or o.created_at):
            at = _as_utc_naive(o.paid_at or o.created_at)
            if start_utc <= at <= end_utc:
                paid_order_ids.add(o.id)
                _add_prod(pid, o.id, float(o.total or 0))

    formatted = {k: (v[0], round(float(v[1]), 2)) for k, v in prod_stats.items()}
    return len(paid_order_ids), formatted


def _page_title(path: str, kind: str, product_id: Optional[int], prod_names: Dict[int, str]) -> str:
    if kind == "product" and product_id:
        pname = prod_names.get(product_id)
        return f"商品 · {pname}" if pname else f"商品 #{product_id}"
    if path == "/pay/usdt/:id":
        return "USDT 收银台"
    if path == "/orders/:id":
        return "订单详情"
    return _PAGE_KIND_TITLES.get(kind, path)


def _build_buckets(
    pairs: Iterable[Tuple[str, str, str]],
    total_pv: int,
    limit: int = 8,
) -> List[TrafficBucketItemOut]:
    """pairs: (key, label, visitor_id)。"""
    pv_map: Dict[str, int] = defaultdict(int)
    uv_map: Dict[str, set] = defaultdict(set)
    labels: Dict[str, str] = {}
    for key, label, vid in pairs:
        pv_map[key] += 1
        uv_map[key].add(vid)
        labels[key] = label
    denom = max(1, total_pv)
    ranked = sorted(pv_map.keys(), key=lambda k: (pv_map[k], len(uv_map[k])), reverse=True)[:limit]
    return [
        TrafficBucketItemOut(
            key=k,
            label=labels[k],
            pv=pv_map[k],
            uv=len(uv_map[k]),
            pct=round((pv_map[k] / denom) * 100, 1),
        )
        for k in ranked
    ]


def count_online_visitors(db: Session, now_utc: Optional[datetime] = None) -> int:
    now = now_utc or _now_utc()
    since = now - timedelta(minutes=ONLINE_WINDOW_MINUTES)
    return int(
        db.query(func.count(func.distinct(PageView.visitor_id)))
        .filter(PageView.created_at >= since)
        .scalar()
        or 0
    )


def build_dashboard_traffic(db: Session) -> DashboardTrafficOut:
    """一次性计算概览页 4 个周期的 PV/UV 与实时在线人数。"""
    now = _now_utc()
    windows = {pid: _resolve_period(pid, now) for pid in ("today", "7", "30", "month")}
    earliest = min(w.prev_from_utc for w in windows.values())

    rows = (
        db.query(PageView.created_at, PageView.visitor_id)
        .filter(PageView.created_at >= earliest)
        .all()
    )

    periods_out: Dict[str, DashboardTrafficPeriodOut] = {}
    for pid, win in windows.items():
        cur_pv = 0
        prev_pv = 0
        cur_uv = set()
        prev_uv = set()
        for created_at, vid in rows:
            if not created_at:
                continue
            at = _as_utc_naive(created_at)
            if win.from_utc <= at <= win.to_utc:
                cur_pv += 1
                cur_uv.add(vid)
            elif win.prev_from_utc <= at <= win.prev_to_utc:
                prev_pv += 1
                prev_uv.add(vid)
        periods_out[pid] = DashboardTrafficPeriodOut(
            pv=cur_pv,
            prev_pv=prev_pv,
            uv=len(cur_uv),
            prev_uv=len(prev_uv),
        )

    online_since = now - timedelta(minutes=ONLINE_WINDOW_MINUTES)
    online_visitors = {
        vid
        for created_at, vid in rows
        if created_at and _as_utc_naive(created_at) >= online_since
    }
    return DashboardTrafficOut(online_now=len(online_visitors), periods=periods_out)


def build_traffic_overview(db: Session, period: str = "30") -> TrafficOverviewOut:
    now = _now_utc()
    win = _resolve_period(period if period in ("today", "7", "30", "month") else "30", now)

    all_views: List[PageView] = (
        db.query(PageView)
        .filter(PageView.created_at >= win.prev_from_utc)
        .order_by(PageView.created_at.desc())
        .all()
    )

    cur_views: List[PageView] = []
    prev_views: List[PageView] = []
    for v in all_views:
        if not v.created_at:
            continue
        at = _as_utc_naive(v.created_at)
        if win.from_utc <= at <= win.to_utc:
            cur_views.append(v)
        elif win.prev_from_utc <= at <= win.prev_to_utc:
            prev_views.append(v)

    pv, uv, sessions, bounce_rate = _session_metrics(cur_views)
    prev_pv, prev_uv, prev_sessions, prev_bounce_rate = _session_metrics(prev_views)
    avg_pages = round(pv / sessions, 2) if sessions else 0.0
    online_now = count_online_visitors(db, now)

    # 同期订单数据（用于整站转化率、5步漏斗与商品浏览转化榜）
    orders: List[Order] = (
        db.query(Order)
        .options(selectinload(Order.payments), selectinload(Order.items))
        .filter(Order.created_at >= win.prev_from_utc - timedelta(days=30))
        .all()
    )
    paid_orders, prod_order_map = _paid_orders_in_window(orders, win.from_utc, win.to_utc)
    prev_paid_orders, _ = _paid_orders_in_window(orders, win.prev_from_utc, win.prev_to_utc)
    created_orders = sum(
        1
        for o in orders
        if o.created_at and win.from_utc <= _as_utc_naive(o.created_at) <= win.to_utc
    )

    conv_rate = round(min(100.0, (paid_orders / uv) * 100), 2) if uv else 0.0
    prev_conv_rate = round(min(100.0, (prev_paid_orders / prev_uv) * 100), 2) if prev_uv else 0.0

    # 时间序列走势 & 24 小时节律
    pv_buckets: Dict[str, int] = {k: 0 for k in win.keys}
    uv_buckets: Dict[str, set] = {k: set() for k in win.keys}
    hours_24 = [0] * 24

    for v in cur_views:
        sh = _to_shanghai(v.created_at)
        hours_24[sh.hour] += 1
        bkey = str(sh.hour) if win.unit == "hour" else sh.date().isoformat()
        if bkey in pv_buckets:
            pv_buckets[bkey] += 1
            uv_buckets[bkey].add(v.visitor_id)

    series = TrafficSeriesOut(
        unit=win.unit,
        labels=win.labels,
        pv=[pv_buckets[k] for k in win.keys],
        uv=[len(uv_buckets[k]) for k in win.keys],
        hours_24=hours_24,
    )

    # 5 步转化漏斗
    product_uv = len({v.visitor_id for v in cur_views if v.page_kind == "product"})
    checkout_uv = len({v.visitor_id for v in cur_views if v.page_kind == "checkout"})
    raw_steps = [
        ("uv", "整站独立访客", "进站浏览 UV", uv),
        ("product", "浏览商品详情", "查看商品页 UV", product_uv),
        ("checkout", "进入收银结算", "抵达结算/支付页 UV", checkout_uv),
        ("order", "提交创建订单", "本期新建订单数", created_orders),
        ("paid", "完成付款入账", "本期已付款订单数", paid_orders),
    ]
    top_base = max(1, uv)
    funnel: List[TrafficFunnelStepOut] = []
    for idx, (key, label, hint, cnt) in enumerate(raw_steps):
        prev_cnt = raw_steps[idx - 1][3] if idx > 0 else cnt
        rate_top = 100.0 if idx == 0 and cnt > 0 else (round(min(100.0, (cnt / top_base) * 100), 1) if uv else 0.0)
        rate_prev = (
            100.0
            if idx == 0 and cnt > 0
            else (round(min(100.0, (cnt / prev_cnt) * 100), 1) if prev_cnt > 0 else 0.0)
        )
        funnel.append(
            TrafficFunnelStepOut(
                key=key,
                label=label,
                hint=hint,
                count=cnt,
                rate_from_top=rate_top,
                rate_from_prev=rate_prev,
            )
        )

    # 商品字典
    products = db.query(Product).all()
    prod_dict = {p.id: p for p in products}
    prod_names = {p.id: p.name for p in products}

    # 热门商品浏览 & 转化榜
    prod_pv: Dict[int, int] = defaultdict(int)
    prod_uv: Dict[int, set] = defaultdict(set)
    for v in cur_views:
        if v.product_id:
            prod_pv[v.product_id] += 1
            prod_uv[v.product_id].add(v.visitor_id)

    candidate_pids = set(prod_pv.keys()) | set(prod_order_map.keys())
    top_products: List[TrafficProductRankOut] = []
    for pid in candidate_pids:
        p = prod_dict.get(pid)
        p_pv = prod_pv.get(pid, 0)
        p_uv = len(prod_uv.get(pid, set()))
        ord_set, rev = prod_order_map.get(pid, (set(), 0.0))
        ord_n = len(ord_set)
        p_conv = round(min(100.0, (ord_n / p_uv) * 100), 1) if p_uv > 0 else 0.0
        top_products.append(
            TrafficProductRankOut(
                product_id=pid,
                name=p.name if p else f"商品 #{pid}",
                sale_mode=SALE_COMMISSION if (p and is_commission_mode(p.sale_mode)) else SALE_NORMAL,
                status=p.status if p else "off",
                pv=p_pv,
                uv=p_uv,
                paid_orders=ord_n,
                revenue=rev,
                conversion_rate=p_conv,
            )
        )
    top_products.sort(key=lambda x: (x.uv, x.pv, x.revenue), reverse=True)
    top_products = top_products[:10]

    # 受访页面排行
    page_pv: Dict[str, int] = defaultdict(int)
    page_uv: Dict[str, set] = defaultdict(set)
    page_meta: Dict[str, Tuple[str, Optional[int]]] = {}
    for v in cur_views:
        page_pv[v.path] += 1
        page_uv[v.path].add(v.visitor_id)
        page_meta[v.path] = (v.page_kind, v.product_id)

    ranked_paths = sorted(page_pv.keys(), key=lambda k: (page_pv[k], len(page_uv[k])), reverse=True)[:10]
    denom_pv = max(1, pv)
    top_pages = [
        TrafficPageRankOut(
            path=path,
            title=_page_title(path, page_meta[path][0], page_meta[path][1], prod_names),
            kind=page_meta[path][0],
            pv=page_pv[path],
            uv=len(page_uv[path]),
            share_pct=round((page_pv[path] / denom_pv) * 100, 1),
        )
        for path in ranked_paths
    ]

    # 来源、外链域名、终端、浏览器、OS、地区
    sources = _build_buckets(
        ((v.ref_source or "direct", _SOURCE_LABELS.get(v.ref_source or "direct", "其他"), v.visitor_id) for v in cur_views),
        pv,
        limit=4,
    )
    top_referrers = _build_buckets(
        (
            (v.referrer_host, v.referrer_host, v.visitor_id)
            for v in cur_views
            if v.referrer_host
        ),
        pv,
        limit=6,
    )
    devices = _build_buckets(
        ((v.device or "desktop", _DEVICE_LABELS.get(v.device or "desktop", v.device), v.visitor_id) for v in cur_views),
        pv,
        limit=4,
    )
    browsers = _build_buckets(
        ((v.browser or "其他", v.browser or "其他", v.visitor_id) for v in cur_views),
        pv,
        limit=6,
    )
    os_list = _build_buckets(
        ((v.os or "其他", v.os or "其他", v.visitor_id) for v in cur_views),
        pv,
        limit=6,
    )
    countries = _build_buckets(
        ((v.country or "未知", v.country or "未知", v.visitor_id) for v in cur_views),
        pv,
        limit=8,
    )

    # 最近 40 条实时访问明细（不受周期过短限制，优先展示最新全站实时轨迹）
    recent_rows: List[PageView] = (
        cur_views[:40]
        if len(cur_views) >= 40
        else db.query(PageView).order_by(PageView.created_at.desc()).limit(40).all()
    )
    user_ids = {r.user_id for r in recent_rows if r.user_id}
    user_map = (
        {u.id: u.username for u in db.query(User).filter(User.id.in_(user_ids)).all()}
        if user_ids
        else {}
    )

    recent_hits: List[TrafficRecentHitOut] = []
    for r in recent_rows:
        short_hash = hashlib.sha1((r.visitor_id or "").encode("utf-8")).hexdigest()[:6]
        uname = user_map.get(r.user_id) if r.user_id else None
        recent_hits.append(
            TrafficRecentHitOut(
                id=r.id,
                at=_to_shanghai(r.created_at),
                path=r.path,
                title=_page_title(r.path, r.page_kind, r.product_id, prod_names),
                kind=r.page_kind,
                product_id=r.product_id,
                visitor_tag=f"#{short_hash}",
                username=uname,
                ref_source=r.ref_source or "direct",
                ref_label=_SOURCE_LABELS.get(r.ref_source or "direct", "直接访问"),
                referrer_host=r.referrer_host or "",
                device=r.device or "desktop",
                device_label=_DEVICE_LABELS.get(r.device or "desktop", "电脑"),
                browser=r.browser or "其他",
                os=r.os or "其他",
                country=r.country or "未知",
                ip_masked=r.ip_masked or "—",
            )
        )

    return TrafficOverviewOut(
        period=win.period,
        period_label=win.label,
        kpis=TrafficKpisOut(
            pv=pv,
            prev_pv=prev_pv,
            uv=uv,
            prev_uv=prev_uv,
            sessions=sessions,
            prev_sessions=prev_sessions,
            online_now=online_now,
            bounce_rate=bounce_rate,
            prev_bounce_rate=prev_bounce_rate,
            avg_pages=avg_pages,
            paid_orders=paid_orders,
            prev_paid_orders=prev_paid_orders,
            conversion_rate=conv_rate,
            prev_conversion_rate=prev_conv_rate,
        ),
        series=series,
        funnel=funnel,
        top_products=top_products,
        top_pages=top_pages,
        sources=sources,
        top_referrers=top_referrers,
        devices=devices,
        browsers=browsers,
        os_list=os_list,
        countries=countries,
        recent_hits=recent_hits,
    )
