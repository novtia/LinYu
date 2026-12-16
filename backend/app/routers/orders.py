from __future__ import annotations

import os
from datetime import datetime
from typing import List, Optional
from urllib.parse import urljoin

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile
from pydantic import BaseModel
from sqlalchemy import or_
from sqlalchemy.orm import Session, joinedload, selectinload

from ..database import get_db
from ..deps import get_admin_user, get_current_user, get_optional_user
from ..models import CommissionThread, Delivery, Order, OrderItem, OrderPayment, Product, User
from ..payment.providers import get_provider
from ..payment.service import get_channel, list_public_methods, parse_config
from ..schemas import (
    CheckoutIn,
    CheckoutOut,
    DeliveryOut,
    MessageOut,
    OrderBatchDeleteIn,
    OrderDeliveryPayloadIn,
    OrderItemOut,
    OrderLookupIn,
    OrderOut,
    OrderPaymentOut,
    PayBalanceIn,
    ProductFileItemOut,
    ProductFileOut,
)
from ..seed import load_settings
from ..services.commission import (
    MAX_WORDS,
    MIN_WORDS,
    SALE_COMMISSION,
    SALE_NORMAL,
    commission_total,
    is_commission_mode,
    split_price,
)
from ..services.chat_push import emit_recalls
from ..services.order_expiry import delete_orders, order_took_money, purge_expired_unpaid_orders
from ..services.commission_chat import ensure_thread_for_order, notify_deposit_paid, recall_unused_delivery_notices
from ..services.delivery import random_id
from ..services.files import delete_stored, is_image_name, save_upload
from ..services.fulfillment import (
    add_commission_file,
    add_order_delivery_file,
    fulfill_order,
    remove_commission_file_rows,
    remove_order_delivery_file,
    replenish_order,
    sync_all_orders_to_latest,
    update_order_delivery_payload,
)
from ..services.mail import is_valid_email
from ..services.ratelimit import rate_limit

router = APIRouter(prefix="/api/orders", tags=["orders"])


def _normalize_email(value: str | None) -> str:
    return (value or "").strip().lower()


def _resolve_checkout_email(db: Session, user: User | None, submitted: str | None) -> str:
    if user:
        email = _normalize_email(user.email)
        if email:
            if not is_valid_email(email):
                raise HTTPException(status_code=400, detail="账号邮箱无效，请先在设置中更新")
            return email
        email = _normalize_email(submitted)
        if not email:
            raise HTTPException(status_code=400, detail="请填写收货邮箱")
        if not is_valid_email(email):
            raise HTTPException(status_code=400, detail="请填写有效的邮箱")
        taken = db.query(User).filter(User.email == email, User.id != user.id).first()
        if taken:
            raise HTTPException(status_code=400, detail="该邮箱已被其他账号使用")
        user.email = email
        db.add(user)
        return email

    email = _normalize_email(submitted)
    if not email:
        raise HTTPException(status_code=400, detail="请填写收货邮箱")
    if not is_valid_email(email):
        raise HTTPException(status_code=400, detail="请填写有效的邮箱")
    return email


def _can_access_order(order: Order, user: User | None, email: str | None) -> bool:
    if user and user.role == "admin":
        return True
    if user:
        if order.user_id and order.user_id == user.id:
            return True
        user_email = _normalize_email(user.email)
        if user_email and user_email == _normalize_email(order.email):
            return True
    guest = _normalize_email(email)
    return bool(guest and guest == _normalize_email(order.email))


def _deny_order_access(user: User | None, email: str | None, *, action: str = "查看") -> None:
    if not user and not _normalize_email(email):
        raise HTTPException(status_code=403, detail="请填写购买邮箱")
    raise HTTPException(status_code=403, detail=f"无权{action}该订单")


def _delivery_out(d, *, include_url: bool = True) -> DeliveryOut:
    files = ProductFileItemOut.list_from_delivery(d, include_url=include_url)
    return DeliveryOut(
        id=d.id,
        order_id=d.order_id,
        product_id=d.product_id,
        tier_id=getattr(d, "tier_id", None),
        tier_name=getattr(d, "tier_name", None),
        product_name=d.product_name,
        payload=d.payload,
        file_name=files[0].file_name if files else d.file_name,
        download_url=files[0].download_url if files else None,
        files=files,
        created_at=d.created_at,
    )


def _match_delivery(order: Order, item: OrderItem):
    tier_id = getattr(item, "tier_id", None)
    for d in order.deliveries:
        if d.product_id == item.product_id and getattr(d, "tier_id", None) == tier_id:
            return d
    if tier_id is None:
        return next((d for d in order.deliveries if d.product_id == item.product_id), None)
    return None


def _order_out(order: Order, include_payload: bool = False, *, unlock_download: bool = False) -> OrderOut:
    commission = is_commission_mode(getattr(order, "sale_mode", None))
    deposit_amount = balance_amount = None
    if commission:
        deposit_amount, balance_amount = split_price(order.total)

    include_url = False
    attach_delivery = False
    if include_payload:
        if commission:
            attach_delivery = order.status in ("deposit_paid", "awaiting_balance", "completed")
            include_url = unlock_download or order.status == "completed"
        else:
            attach_delivery = order.status in ("paid", "completed")
            include_url = attach_delivery

    items = []
    for it in order.items:
        d = _match_delivery(order, it) if attach_delivery else None
        payload = None
        file_name = None
        download_url = None
        files = []
        if include_payload and d:
            if not commission or include_url:
                payload = d.payload
            files = ProductFileItemOut.list_from_delivery(d, include_url=include_url)
            file_name = files[0].file_name if files else d.file_name
            download_url = files[0].download_url if files else None
        items.append(
            OrderItemOut(
                product_id=it.product_id,
                tier_id=getattr(it, "tier_id", None),
                tier_name=getattr(it, "tier_name", None),
                name=it.name,
                price=it.price,
                payload=payload,
                file_name=file_name,
                download_url=download_url,
                files=files,
            )
        )
    payments = [
        OrderPaymentOut(
            id=p.id,
            kind=p.kind,
            amount=p.amount,
            status=p.status,
            paid_at=p.paid_at,
        )
        for p in sorted(list(order.payments or []), key=lambda x: x.created_at or datetime.min)
    ]
    return OrderOut(
        id=order.id,
        user_id=order.user_id,
        username=order.username,
        email=order.email or "",
        total=order.total,
        status=order.status,
        sale_mode=SALE_COMMISSION if commission else SALE_NORMAL,
        deposit_amount=deposit_amount,
        balance_amount=balance_amount,
        word_count=getattr(order, "word_count", None),
        payment_method=order.payment_method,
        payment_provider=order.payment_provider,
        trade_no=order.trade_no,
        paid_at=order.paid_at,
        created_at=order.created_at,
        items=items,
        payments=payments,
    )


def _public_base(request: Request) -> str:
    # 生产环境优先使用固定配置，避免伪造 Host / X-Forwarded-Host 污染支付回调地址
    fixed = (os.getenv("PUBLIC_BASE_URL") or "").strip().rstrip("/")
    if fixed:
        return fixed
    # 优先 X-Forwarded-*，便于反向代理；否则用请求自身
    proto = request.headers.get("x-forwarded-proto") or request.url.scheme
    host = request.headers.get("x-forwarded-host") or request.headers.get("host")
    if host:
        return f"{proto}://{host}".rstrip("/")
    return str(request.base_url).rstrip("/")


def _resolve_payment(db: Session, payment_method_id: str):
    methods = list_public_methods(db).methods
    hit = next((m for m in methods if m.id == payment_method_id), None)
    if not hit:
        raise HTTPException(status_code=400, detail="支付方式不可用，请重新选择")
    channel = get_channel(db, hit.channel_id)
    if not channel.enabled:
        raise HTTPException(status_code=400, detail="支付渠道已停用")
    adapter = get_provider(channel.provider)
    if not adapter:
        raise HTTPException(status_code=400, detail="暂不支持该支付渠道")
    config = parse_config(channel.config_json)
    if not adapter.is_ready(config):
        raise HTTPException(status_code=400, detail="支付渠道配置不完整")
    return hit, channel, adapter, config


def _make_order(
    *,
    order_id: str,
    user: User | None,
    email: str,
    total: float,
    status: str = "pending",
    sale_mode: str = SALE_NORMAL,
    payment_channel_id: str | None = None,
    payment_method: str | None = None,
    payment_provider: str | None = None,
    trade_no: str | None = None,
    paid_at: datetime | None = None,
    word_count: int | None = None,
) -> Order:
    return Order(
        id=order_id,
        user_id=user.id if user else None,
        username=user.username if user else "访客",
        email=email,
        total=total,
        status=status,
        sale_mode=sale_mode,
        payment_channel_id=payment_channel_id,
        payment_method=payment_method,
        payment_provider=payment_provider,
        trade_no=trade_no,
        paid_at=paid_at,
        created_at=datetime.utcnow(),
        word_count=word_count,
    )


def _payment_id(order_id: str, kind: str) -> str:
    if kind == "full":
        return order_id
    if kind == "deposit":
        return f"{order_id}D"
    if kind == "balance":
        return f"{order_id}B"
    return f"{order_id}P"


def _add_payment(
    *,
    order_id: str,
    kind: str,
    amount: float,
    channel_id: str | None,
    method: str | None,
    provider: str | None,
    status: str = "pending",
) -> OrderPayment:
    return OrderPayment(
        id=_payment_id(order_id, kind),
        order_id=order_id,
        kind=kind,
        amount=round(float(amount), 2),
        status=status,
        payment_channel_id=channel_id,
        payment_method=method,
        payment_provider=provider,
        created_at=datetime.utcnow(),
    )


def _notify_return_urls(request: Request, adapter, config: dict) -> tuple[str, str]:
    base = _public_base(request)
    notify_path = adapter.default_notify_path() if hasattr(adapter, "default_notify_path") else "api/pay/ezpay/notify"
    return_path = adapter.default_return_path() if hasattr(adapter, "default_return_path") else "api/pay/ezpay/return"
    notify_url = (config.get("notify_url") or "").strip() or urljoin(base + "/", notify_path)
    return_url = (config.get("return_url") or "").strip() or urljoin(base + "/", return_path)
    return notify_url, return_url


def _build_pay_url(adapter, config, *, money: float, name: str, out_trade_no: str, pay_type: str, notify_url: str, return_url: str) -> str:
    if not hasattr(adapter, "build_pay_url"):
        raise HTTPException(status_code=400, detail="该渠道暂不支持在线支付")
    return adapter.build_pay_url(
        config,
        money=money,
        name=name[:120],
        out_trade_no=out_trade_no,
        pay_type=pay_type,
        notify_url=notify_url,
        return_url=return_url,
    )


def _complete_without_payment(
    db: Session,
    *,
    order_id: str,
    user: User | None,
    email: str,
    total: float,
    lines: list,
    method: str,
) -> CheckoutOut:
    order = _make_order(
        order_id=order_id,
        user=user,
        email=email,
        total=total,
        sale_mode=SALE_NORMAL,
        payment_method=method,
        payment_provider=method,
        trade_no=f"{method.upper()}-{order_id}",
    )
    db.add(order)
    for item in lines:
        p = item["product"]
        db.add(
            OrderItem(
                order_id=order_id,
                product_id=p.id,
                tier_id=item["tier_id"],
                tier_name=item["tier_name"],
                name=p.name,
                price=item["price"],
            )
        )
    db.commit()
    db.refresh(order)
    deliveries = fulfill_order(db, order, trade_no=order.trade_no, force=True)
    return CheckoutOut(
        order=_order_out(order, include_payload=True),
        pay_url="",
        deliveries=[_delivery_out(d) for d in deliveries],
    )


@router.post(
    "/checkout",
    response_model=CheckoutOut,
    dependencies=[Depends(rate_limit("checkout", limit=30, window=300))],
)
def checkout(
    body: CheckoutIn,
    request: Request,
    user: Optional[User] = Depends(get_optional_user),
    db: Session = Depends(get_db),
):
    settings = load_settings(db)
    if settings["sys"].maintain:
        raise HTTPException(status_code=400, detail="站点维护中，暂停下单")

    # 调试模式跳过真实支付，仅限管理员，避免被当成零元购入口
    debug_mode = bool(settings["sys"].debugMode) and bool(user and user.role == "admin")
    payment_method_id = (body.payment_method_id or "").strip()

    # 以服务端商品与套餐为准计价
    lines = []
    for raw in body.items:
        product = (
            db.query(Product)
            .options(joinedload(Product.tiers))
            .filter(Product.id == raw.id)
            .first()
        )
        if not product or product.status != "on":
            raise HTTPException(status_code=400, detail=f"商品不可用：{raw.name or raw.id}")
        enabled_tiers = [t for t in (product.tiers or []) if t.enabled]
        if enabled_tiers:
            if raw.tier_id is None:
                raise HTTPException(status_code=400, detail=f"请选择「{product.name}」的套餐")
            tier = next((t for t in enabled_tiers if t.id == raw.tier_id), None)
            if not tier:
                raise HTTPException(status_code=400, detail=f"所选套餐不可用：{product.name}")
            lines.append({
                "product": product,
                "tier_id": tier.id,
                "tier_name": tier.name,
                "price": float(tier.price),
            })
        else:
            if raw.tier_id is not None:
                raise HTTPException(status_code=400, detail=f"商品「{product.name}」未配置该套餐")
            lines.append({
                "product": product,
                "tier_id": None,
                "tier_name": None,
                "price": float(product.price),
            })

    if not lines:
        raise HTTPException(status_code=400, detail="请选择商品")
    if any((it["price"] or 0) < 0 for it in lines):
        raise HTTPException(status_code=400, detail="商品价格异常")

    commission_lines = [it for it in lines if is_commission_mode(getattr(it["product"], "sale_mode", None))]
    if commission_lines and len(commission_lines) != len(lines):
        raise HTTPException(status_code=400, detail="约稿商品请单独下单，不能与普通商品一起结算")
    sale_mode = SALE_COMMISSION if commission_lines else SALE_NORMAL
    word_count = None
    deposit_amount = balance_amount = 0.0
    if sale_mode == SALE_COMMISSION:
        if not user:
            raise HTTPException(status_code=401, detail="约稿商品请先登录后再购买")
        if len(lines) != 1:
            raise HTTPException(status_code=400, detail="约稿商品每次只能购买一种，请按字数下单")
        word_count = body.word_count
        if word_count is None or int(word_count) < MIN_WORDS:
            raise HTTPException(status_code=400, detail=f"约稿至少 {MIN_WORDS} 字")
        if int(word_count) > MAX_WORDS:
            raise HTTPException(status_code=400, detail="字数超出范围")
        word_count = int(word_count)
        total = commission_total(lines[0]["price"], word_count)
        deposit_amount, balance_amount = split_price(total)
        if deposit_amount < 0.01 or balance_amount < 0.01:
            raise HTTPException(status_code=400, detail="按当前字数计算后金额过低，请增加字数")
    else:
        total = round(sum(it["price"] for it in lines), 2)

    email = _resolve_checkout_email(db, user, body.email)
    # 时间戳 + 随机后缀：避免同毫秒并发下单撞主键，也降低订单号可预测性
    order_id = "LX" + str(int(datetime.utcnow().timestamp() * 1000)) + random_id(length=4)

    if sale_mode == SALE_COMMISSION and debug_mode:
        order = _make_order(
            order_id=order_id,
            user=user,
            email=email,
            total=total,
            status="deposit_paid",
            sale_mode=SALE_COMMISSION,
            payment_method="debug",
            payment_provider="debug",
            trade_no=f"DEBUG-{order_id}",
            paid_at=datetime.utcnow(),
            word_count=word_count,
        )
        db.add(order)
        for item in lines:
            p = item["product"]
            db.add(
                OrderItem(
                    order_id=order_id,
                    product_id=p.id,
                    tier_id=item["tier_id"],
                    tier_name=item["tier_name"],
                    name=p.name,
                    price=item["price"],
                )
            )
        db.add(
            _add_payment(
                order_id=order_id,
                kind="deposit",
                amount=deposit_amount,
                channel_id=None,
                method="debug",
                provider="debug",
                status="paid",
            )
        )
        db.commit()
        db.refresh(order)
        ensure_thread_for_order(db, order)
        notify_deposit_paid(db, order)
        db.refresh(order)
        return CheckoutOut(order=_order_out(order, include_payload=True, unlock_download=True), pay_url="", deliveries=[])

    if debug_mode or (sale_mode == SALE_NORMAL and total == 0):
        return _complete_without_payment(
            db,
            order_id=order_id,
            user=user,
            email=email,
            total=total,
            lines=lines,
            method="debug" if debug_mode else "free",
        )

    if not payment_method_id:
        raise HTTPException(status_code=400, detail="请选择支付方式")

    hit, channel, adapter, config = _resolve_payment(db, payment_method_id)

    order = _make_order(
        order_id=order_id,
        user=user,
        email=email,
        total=total,
        sale_mode=sale_mode,
        payment_channel_id=channel.id,
        payment_method=hit.method,
        payment_provider=channel.provider,
        word_count=word_count,
    )
    db.add(order)
    for item in lines:
        p = item["product"]
        db.add(
            OrderItem(
                order_id=order_id,
                product_id=p.id,
                tier_id=item["tier_id"],
                tier_name=item["tier_name"],
                name=p.name,
                price=item["price"],
            )
        )
    first_title = f"{lines[0]['product'].name}（{lines[0]['tier_name']}）" if lines[0]["tier_name"] else lines[0]["product"].name
    if sale_mode == SALE_COMMISSION:
        pay_kind = "deposit"
        pay_amount = deposit_amount
        pay_name = f"{first_title} 定金"
    else:
        pay_kind = "full"
        pay_amount = total
        pay_name = first_title if len(lines) == 1 else f"{first_title} 等{len(lines)}件"
    payment = _add_payment(
        order_id=order_id,
        kind=pay_kind,
        amount=pay_amount,
        channel_id=channel.id,
        method=hit.method,
        provider=channel.provider,
    )
    db.add(payment)
    db.commit()
    db.refresh(order)
    if sale_mode == SALE_COMMISSION:
        ensure_thread_for_order(db, order)
        db.commit()

    notify_url, return_url = _notify_return_urls(request, adapter, config)
    pay_url = _build_pay_url(
        adapter,
        config,
        money=pay_amount,
        name=pay_name,
        out_trade_no=payment.id,
        pay_type=hit.method,
        notify_url=notify_url,
        return_url=return_url,
    )

    return CheckoutOut(order=_order_out(order, include_payload=False), pay_url=pay_url, deliveries=[])


@router.get("/mine", response_model=List[OrderOut])
def my_orders(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    purge_expired_unpaid_orders(db)
    user_email = _normalize_email(user.email)
    cond = [Order.user_id == user.id]
    if user_email:
        cond.append(Order.email == user_email)
    orders = (
        db.query(Order)
        .options(
            selectinload(Order.items),
            selectinload(Order.payments),
            selectinload(Order.deliveries).selectinload(Delivery.files),
        )
        .filter(or_(*cond))
        .order_by(Order.created_at.desc())
        .all()
    )
    return [_order_out(o, include_payload=True) for o in orders]


@router.get("/mine/for-product/{product_id}", response_model=Optional[OrderOut])
def my_order_for_product(
    product_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    purge_expired_unpaid_orders(db)
    user_email = _normalize_email(user.email)
    cond = [Order.user_id == user.id]
    if user_email:
        cond.append(Order.email == user_email)
    order = (
        db.query(Order)
        .join(OrderItem, OrderItem.order_id == Order.id)
        .options(
            selectinload(Order.items),
            selectinload(Order.payments),
            selectinload(Order.deliveries).selectinload(Delivery.files),
        )
        .filter(or_(*cond), OrderItem.product_id == product_id)
        .order_by(Order.created_at.desc())
        .first()
    )
    if not order:
        return None
    return _order_out(order, include_payload=True)


@router.get("/mine/for-product/{product_id}/all", response_model=List[OrderOut])
def my_orders_for_product(
    product_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    purge_expired_unpaid_orders(db)
    user_email = _normalize_email(user.email)
    cond = [Order.user_id == user.id]
    if user_email:
        cond.append(Order.email == user_email)
    orders = (
        db.query(Order)
        .join(OrderItem, OrderItem.order_id == Order.id)
        .options(
            selectinload(Order.items),
            selectinload(Order.payments),
            selectinload(Order.deliveries).selectinload(Delivery.files),
        )
        .filter(
            or_(*cond),
            OrderItem.product_id == product_id,
            Order.status.in_(("paid", "completed")),
        )
        .order_by(Order.created_at.desc())
        .distinct()
        .all()
    )
    return [_order_out(o, include_payload=True) for o in orders]


@router.post(
    "/lookup",
    response_model=List[OrderOut],
    dependencies=[Depends(rate_limit("order_lookup", limit=8, window=300))],
)
def lookup_orders(
    body: OrderLookupIn,
    db: Session = Depends(get_db),
):
    email = _normalize_email(body.email)
    if not email or not is_valid_email(email):
        raise HTTPException(status_code=400, detail="请填写有效的邮箱")
    purge_expired_unpaid_orders(db)
    orders = (
        db.query(Order)
        .options(
            selectinload(Order.items),
            selectinload(Order.payments),
            selectinload(Order.deliveries).selectinload(Delivery.files),
        )
        .filter(Order.email == email)
        .order_by(Order.created_at.desc())
        .all()
    )
    return [_order_out(o, include_payload=True) for o in orders]


@router.post("/batch-delete", response_model=MessageOut)
def batch_delete_orders(
    body: OrderBatchDeleteIn,
    _: User = Depends(get_admin_user),
    db: Session = Depends(get_db),
):
    ids = [oid.strip() for oid in (body.ids or []) if oid and oid.strip()]
    if not ids:
        raise HTTPException(status_code=400, detail="请选择要删除的订单")
    count = delete_orders(db, ids)
    if not count:
        raise HTTPException(status_code=404, detail="未找到可删除的订单")
    return MessageOut(message=f"已删除 {count} 笔订单")


@router.post("/sync-latest-deliveries", response_model=MessageOut)
def sync_latest_deliveries(
    _: User = Depends(get_admin_user),
    db: Session = Depends(get_db),
):
    """一键把所有已完成的成品订单的发货文件和文案更新为商品当前数据。"""
    result = sync_all_orders_to_latest(db)
    return MessageOut(
        message=f"已检查 {result['scanned']} 笔订单，更新 {result['updated']} 笔"
        + (f"，清理无用文件 {result['cleaned']} 个" if result["cleaned"] else "")
    )


@router.get("/{order_id}", response_model=OrderOut)
def get_order(
    order_id: str,
    email: str = Query(default=""),
    user: Optional[User] = Depends(get_optional_user),
    db: Session = Depends(get_db),
):
    purge_expired_unpaid_orders(db)
    order = (
        db.query(Order)
        .options(
            selectinload(Order.items),
            selectinload(Order.payments),
            selectinload(Order.deliveries).selectinload(Delivery.files),
        )
        .filter(Order.id == order_id)
        .first()
    )
    if not order:
        raise HTTPException(status_code=404, detail="订单不存在")
    if not _can_access_order(order, user, email):
        _deny_order_access(user, email)
    unlock = bool(user and user.role == "admin")
    return _order_out(order, include_payload=True, unlock_download=unlock)


@router.delete("/{order_id}", response_model=MessageOut)
def delete_order(
    order_id: str,
    email: str = Query(default=""),
    user: Optional[User] = Depends(get_optional_user),
    db: Session = Depends(get_db),
):
    order = _get_order_or_404(db, order_id)
    if not _can_access_order(order, user, email):
        _deny_order_access(user, email, action="删除")
    is_admin = bool(user and user.role == "admin")
    if not is_admin and order_took_money(order):
        raise HTTPException(status_code=400, detail="已付款的订单不能删除")
    delete_orders(db, [order.id])
    return MessageOut(message="订单已删除")


def _get_order_or_404(db: Session, order_id: str) -> Order:
    order = (
        db.query(Order)
        .options(
            selectinload(Order.items),
            selectinload(Order.payments),
            selectinload(Order.deliveries).selectinload(Delivery.files),
        )
        .filter(Order.id == order_id)
        .first()
    )
    if not order:
        raise HTTPException(status_code=404, detail="订单不存在")
    return order


@router.post("/{order_id}/pay-balance", response_model=CheckoutOut)
def pay_balance(
    order_id: str,
    body: PayBalanceIn,
    request: Request,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    order = _get_order_or_404(db, order_id)
    if user.role != "admin" and order.user_id != user.id:
        raise HTTPException(status_code=403, detail="无权支付该订单尾款")
    if not is_commission_mode(order.sale_mode):
        raise HTTPException(status_code=400, detail="该订单不是约稿订单")
    if order.status != "awaiting_balance":
        raise HTTPException(status_code=400, detail="当前还不能支付尾款")

    settings = load_settings(db)
    if settings["sys"].maintain:
        raise HTTPException(status_code=400, detail="站点维护中，暂停下单")

    _deposit, balance_amount = split_price(order.total)
    debug_mode = bool(settings["sys"].debugMode) and user.role == "admin"
    if debug_mode:
        existing = next((p for p in order.payments if p.kind == "balance"), None)
        if existing:
            existing.status = "paid"
            existing.paid_at = datetime.utcnow()
            existing.trade_no = existing.trade_no or f"DEBUG-{order.id}B"
        else:
            row = _add_payment(
                order_id=order.id,
                kind="balance",
                amount=balance_amount,
                channel_id=None,
                method="debug",
                provider="debug",
                status="paid",
            )
            row.paid_at = datetime.utcnow()
            row.trade_no = f"DEBUG-{order.id}B"
            db.add(row)
        order.status = "completed"
        db.commit()
        db.refresh(order)
        return CheckoutOut(order=_order_out(order, include_payload=True, unlock_download=True), pay_url="", deliveries=[])

    payment_method_id = (body.payment_method_id or "").strip()
    if not payment_method_id:
        raise HTTPException(status_code=400, detail="请选择支付方式")
    hit, channel, adapter, config = _resolve_payment(db, payment_method_id)

    payment = next((p for p in order.payments if p.kind == "balance" and p.status == "pending"), None)
    if not payment:
        payment = _add_payment(
            order_id=order.id,
            kind="balance",
            amount=balance_amount,
            channel_id=channel.id,
            method=hit.method,
            provider=channel.provider,
        )
        db.add(payment)
        db.commit()
        db.refresh(payment)
    else:
        payment.payment_channel_id = channel.id
        payment.payment_method = hit.method
        payment.payment_provider = channel.provider
        payment.amount = balance_amount
        db.commit()

    notify_url, return_url = _notify_return_urls(request, adapter, config)
    item_name = order.items[0].name if order.items else "约稿"
    pay_url = _build_pay_url(
        adapter,
        config,
        money=payment.amount,
        name=f"{item_name} 尾款",
        out_trade_no=payment.id,
        pay_type=hit.method,
        notify_url=notify_url,
        return_url=return_url,
    )
    return CheckoutOut(order=_order_out(order, include_payload=True), pay_url=pay_url, deliveries=[])


@router.post("/{order_id}/files", response_model=ProductFileOut)
async def upload_order_manuscript(
    order_id: str,
    file: UploadFile = File(...),
    _: User = Depends(get_admin_user),
    db: Session = Depends(get_db),
):
    order = _get_order_or_404(db, order_id)
    if not is_commission_mode(order.sale_mode):
        raise HTTPException(status_code=400, detail="仅约稿订单可上传稿件")
    if order.status == "completed":
        raise HTTPException(status_code=400, detail="尾款已收，订单已锁定")
    if order.status not in ("deposit_paid", "awaiting_balance"):
        raise HTTPException(status_code=400, detail="请等待买家支付定金后再交稿")

    try:
        stored, original = await save_upload(file, order.id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    row = add_commission_file(db, order, stored, original)
    db.commit()
    db.refresh(row)
    return ProductFileOut(id=row.id, file_name=row.file_name, is_image=is_image_name(row.file_name), message="稿件已上传")


@router.delete("/{order_id}/files/{file_id}", response_model=MessageOut)
def delete_order_manuscript(
    order_id: str,
    file_id: str,
    _: User = Depends(get_admin_user),
    db: Session = Depends(get_db),
):
    order = _get_order_or_404(db, order_id)
    if not is_commission_mode(order.sale_mode):
        raise HTTPException(status_code=400, detail="仅约稿订单可管理稿件")
    if order.status == "completed":
        raise HTTPException(status_code=400, detail="尾款已收，订单已锁定")
    delivery = order.deliveries[0] if order.deliveries else None
    if not delivery:
        raise HTTPException(status_code=404, detail="文件不存在")
    row = next((f for f in delivery.files if f.id == file_id), None)
    if not row:
        raise HTTPException(status_code=404, detail="文件不存在")
    remove_commission_file_rows(db, order, [row])
    recalled = recall_unused_delivery_notices(db, order, notify_user=True)
    db.commit()
    if recalled:
        thread = db.query(CommissionThread).filter(CommissionThread.order_id == order.id).first()
        if thread:
            emit_recalls(db, thread, recalled)
    return MessageOut(message="已删除稿件")


@router.post("/{order_id}/recall-delivery", response_model=OrderOut)
def recall_order_delivery(
    order_id: str,
    _: User = Depends(get_admin_user),
    db: Session = Depends(get_db),
):
    order = _get_order_or_404(db, order_id)
    if not is_commission_mode(order.sale_mode):
        raise HTTPException(status_code=400, detail="仅约稿订单可撤回发货")
    if order.status == "completed":
        raise HTTPException(status_code=400, detail="尾款已收，订单已锁定，不能撤回发货")
    if order.status not in ("deposit_paid", "awaiting_balance"):
        raise HTTPException(status_code=400, detail="当前订单无法撤回发货")
    delivery = order.deliveries[0] if order.deliveries else None
    rows = list(delivery.files or []) if delivery else []
    if not rows:
        raise HTTPException(status_code=400, detail="还没有发货")
    remove_commission_file_rows(db, order, rows)
    recalled = recall_unused_delivery_notices(db, order, notify_user=True)
    db.commit()
    db.refresh(order)
    if recalled:
        thread = db.query(CommissionThread).filter(CommissionThread.order_id == order.id).first()
        if thread:
            emit_recalls(db, thread, recalled)
    return _order_out(order, include_payload=True, unlock_download=True)


ALLOWED_ORDER_STATUSES = {
    "pending",
    "deposit_paid",
    "awaiting_balance",
    "paid",
    "completed",
    "failed",
    "cancelled",
}


class AdminOrderStatusIn(BaseModel):
    status: str
    deliver: bool = True
    trade_no: Optional[str] = None


def _ensure_payment_paid(
    db: Session,
    order: Order,
    *,
    kind: str,
    amount: float,
    trade_no: str,
    now: datetime,
) -> None:
    hit = next((p for p in (order.payments or []) if p.kind == kind and p.status == "paid"), None)
    if hit:
        return
    pending = next((p for p in (order.payments or []) if p.kind == kind and p.status != "paid"), None)
    if pending:
        pending.status = "paid"
        pending.paid_at = pending.paid_at or now
        pending.trade_no = pending.trade_no or trade_no
        return
    db.add(
        OrderPayment(
            id="pay_" + random_id(length=10),
            order_id=order.id,
            kind=kind,
            amount=amount,
            status="paid",
            channel_id=order.channel_id,
            provider_code=order.provider_code or "manual",
            method=order.payment_method or "manual",
            trade_no=trade_no,
            created_at=now,
            paid_at=now,
        )
    )


@router.put("/{order_id}/status", response_model=OrderOut)
def admin_update_order_status(
    order_id: str,
    body: AdminOrderStatusIn,
    _: User = Depends(get_admin_user),
    db: Session = Depends(get_db),
):
    """管理员人工补单或直接修改订单状态。"""
    target = (body.status or "").strip()
    if target not in ALLOWED_ORDER_STATUSES:
        raise HTTPException(status_code=400, detail="不支持的订单状态")

    order = _get_order_or_404(db, order_id)
    now = datetime.utcnow()
    manual_trade = (body.trade_no or "").strip() or f"MANUAL-{order.id[-6:]}"
    commission = is_commission_mode(order.sale_mode)

    if commission:
        deposit_amt, balance_amt = split_price(order.total)
        if target in ("deposit_paid", "awaiting_balance", "completed"):
            _ensure_payment_paid(db, order, kind="deposit", amount=deposit_amt, trade_no=manual_trade, now=now)
            if not order.paid_at:
                order.paid_at = now
            if not order.trade_no:
                order.trade_no = manual_trade
            thread = ensure_thread_for_order(db, order)
            if target == "deposit_paid" and order.status == "pending":
                notify_deposit_paid(db, thread, order)
        if target == "completed":
            _ensure_payment_paid(db, order, kind="balance", amount=balance_amt, trade_no=manual_trade, now=now)
        order.status = target
        db.commit()
    else:
        if target in ("paid", "completed"):
            _ensure_payment_paid(db, order, kind="full", amount=order.total, trade_no=manual_trade, now=now)
            if not order.paid_at:
                order.paid_at = now
            if not order.trade_no:
                order.trade_no = manual_trade
            if body.deliver:
                fulfill_order(db, order, trade_no=manual_trade, force=True)
                if target == "paid" and order.status != "paid":
                    order.status = "paid"
                    db.commit()
            else:
                order.status = target
                db.commit()
        else:
            order.status = target
            db.commit()

    order = _get_order_or_404(db, order_id)
    return _order_out(order, include_payload=True, unlock_download=True)


@router.post("/{order_id}/replenish", response_model=OrderOut)
def replenish_order_delivery(
    order_id: str,
    _: User = Depends(get_admin_user),
    db: Session = Depends(get_db),
):
    order = _get_order_or_404(db, order_id)
    try:
        replenish_order(db, order)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    order = _get_order_or_404(db, order_id)
    return _order_out(order, include_payload=True, unlock_download=True)


@router.put("/{order_id}/delivery/payload", response_model=OrderOut)
def update_normal_delivery_payload(
    order_id: str,
    body: OrderDeliveryPayloadIn,
    _: User = Depends(get_admin_user),
    db: Session = Depends(get_db),
):
    order = _get_order_or_404(db, order_id)
    try:
        update_order_delivery_payload(
            db,
            order,
            payload=body.payload,
            product_id=body.product_id,
            tier_id=body.tier_id,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    order = _get_order_or_404(db, order_id)
    return _order_out(order, include_payload=True, unlock_download=True)


@router.post("/{order_id}/delivery/files", response_model=OrderOut)
async def upload_normal_delivery_file(
    order_id: str,
    file: UploadFile = File(...),
    product_id: Optional[int] = Form(default=None),
    tier_id: Optional[int] = Form(default=None),
    _: User = Depends(get_admin_user),
    db: Session = Depends(get_db),
):
    order = _get_order_or_404(db, order_id)
    if is_commission_mode(order.sale_mode):
        raise HTTPException(status_code=400, detail="约稿订单请使用稿件上传")
    if order.status not in ("paid", "completed"):
        raise HTTPException(status_code=400, detail="订单尚未付款，不能修改发货内容")
    try:
        stored, original = await save_upload(file, order.id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    try:
        add_order_delivery_file(
            db,
            order,
            stored,
            original,
            product_id=product_id,
            tier_id=tier_id,
        )
    except ValueError as e:
        delete_stored(stored)
        raise HTTPException(status_code=400, detail=str(e))
    order = _get_order_or_404(db, order_id)
    return _order_out(order, include_payload=True, unlock_download=True)


@router.delete("/{order_id}/delivery/files/{file_id}", response_model=OrderOut)
def delete_normal_delivery_file(
    order_id: str,
    file_id: str,
    _: User = Depends(get_admin_user),
    db: Session = Depends(get_db),
):
    order = _get_order_or_404(db, order_id)
    try:
        remove_order_delivery_file(db, order, file_id)
    except ValueError as e:
        code = 404 if str(e) == "文件不存在" else 400
        raise HTTPException(status_code=code, detail=str(e))
    order = _get_order_or_404(db, order_id)
    return _order_out(order, include_payload=True, unlock_download=True)


@router.get("", response_model=List[OrderOut])
def admin_orders(
    _: User = Depends(get_admin_user),
    db: Session = Depends(get_db),
):
    purge_expired_unpaid_orders(db)
    orders = (
        db.query(Order)
        .options(
            selectinload(Order.items),
            selectinload(Order.payments),
            selectinload(Order.deliveries).selectinload(Delivery.files),
        )
        .order_by(Order.created_at.desc())
        .all()
    )
    return [_order_out(o, include_payload=True, unlock_download=True) for o in orders]
