from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy.orm import Session

from ..database import get_db
from ..deps import get_admin_user, get_optional_user
from ..models import User
from ..schemas import TrafficHitIn, TrafficOverviewOut
from ..services.ratelimit import limiter
from ..services.traffic import build_traffic_overview, extract_client_ip, record_page_view

router = APIRouter(prefix="/api/traffic", tags=["traffic"])


@router.post("/hit")
def traffic_hit(
    body: TrafficHitIn,
    request: Request,
    viewer: Optional[User] = Depends(get_optional_user),
    db: Session = Depends(get_db),
):
    ip = extract_client_ip(request)
    # 单 IP 每分钟最多写入 90 次浏览事件，超出静默丢弃而不抛 429 干扰前台
    if limiter.hit(f"traffic_hit:{ip}", 90, 60.0) > 0:
        return {"ok": True, "recorded": False}
    recorded = record_page_view(db, request, body, viewer)
    return {"ok": True, "recorded": recorded}


@router.get("/overview", response_model=TrafficOverviewOut)
def traffic_overview(
    period: str = Query(default="30"),
    _: User = Depends(get_admin_user),
    db: Session = Depends(get_db),
):
    return build_traffic_overview(db, period=period)
