from __future__ import annotations

from datetime import datetime
from typing import List, Optional

from sqlalchemy.orm import Session, joinedload

from ..models import (
    Delivery,
    DeliveryFile,
    Order,
    OrderItem,
    Product,
    ProductFile,
    ProductTier,
    ReadingBookmark,
    ReadingProgress,
)
from ..seed import load_settings
from .commission import is_commission_mode
from .delivery import random_id
from .files import delete_stored

EMPTY_DELIVERY_NOTE = "暂无发货内容，请联系客服"


def ensure_commission_delivery(db: Session, order: Order) -> Delivery:
    if order.deliveries:
        return order.deliveries[0]
    item = order.items[0] if order.items else None
    delivery = Delivery(
        id="d_" + random_id(),
        order_id=order.id,
        product_id=item.product_id if item else 0,
        product_name=item.name if item else "约稿",
        payload="",
        created_at=datetime.utcnow(),
    )
    db.add(delivery)
    db.flush()
    order.deliveries.append(delivery)
    return delivery


def add_commission_file(db: Session, order: Order, stored: str, original: str) -> DeliveryFile:
    delivery = ensure_commission_delivery(db, order)
    sort_order = max([f.sort_order for f in (delivery.files or [])], default=-1) + 1
    row = DeliveryFile(
        id="df_" + random_id(length=8),
        delivery_id=delivery.id,
        file_path=stored,
        file_name=original,
        sort_order=sort_order,
    )
    db.add(row)
    db.flush()
    if not delivery.file_path:
        delivery.file_path = stored
        delivery.file_name = original
    if order.status == "deposit_paid":
        order.status = "awaiting_balance"
    return row


def sync_commission_delivery_state(order: Order) -> None:
    delivery = order.deliveries[0] if order.deliveries else None
    remaining = list(delivery.files or []) if delivery else []
    if delivery:
        if remaining:
            delivery.file_path = remaining[0].file_path
            delivery.file_name = remaining[0].file_name
        else:
            delivery.file_path = None
            delivery.file_name = None
    if not remaining and order.status == "awaiting_balance":
        order.status = "deposit_paid"


def remove_commission_file_rows(db: Session, order: Order, rows: List[DeliveryFile]) -> int:
    delivery = order.deliveries[0] if order.deliveries else None
    if not delivery or not rows:
        sync_commission_delivery_state(order)
        return 0
    seen: set[str] = set()
    removed = 0
    for row in rows:
        if not row or row.id in seen:
            continue
        seen.add(row.id)
        delete_stored(row.file_path)
        if row in (delivery.files or []):
            delivery.files.remove(row)
        db.delete(row)
        removed += 1
    sync_commission_delivery_state(order)
    return removed


def delivery_files_for_meta(order: Order, meta: dict) -> List[DeliveryFile]:
    delivery = order.deliveries[0] if order.deliveries else None
    if not delivery:
        return []
    files = list(delivery.files or [])
    ids = [str(x) for x in (meta.get("file_ids") or []) if x]
    if ids:
        idset = set(ids)
        return [f for f in files if f.id in idset]
    try:
        count = int(meta.get("file_count") or 0)
    except (TypeError, ValueError):
        count = 0
    if count <= 0:
        return []
    ordered = sorted(files, key=lambda f: (f.sort_order, f.id))
    return ordered[:count]


def remaining_commission_files(order: Order) -> List[DeliveryFile]:
    delivery = order.deliveries[0] if order.deliveries else None
    return list(delivery.files or []) if delivery else []


def _product_sources(product: Product, tier_id: Optional[int] = None) -> tuple[list[tuple[str, str]], str]:
    all_files = sorted(list(product.files or []), key=lambda f: (f.sort_order, f.created_at or datetime.min))
    if tier_id is not None:
        tier = next((t for t in (product.tiers or []) if t.id == tier_id), None)
        tier_files = [f for f in all_files if getattr(f, "tier_id", None) == tier_id]
        sources = [(f.file_path, f.file_name or "已购文件") for f in tier_files if f.file_path]
        content = ((tier.delivery_content if tier else "") or "").strip()
        return sources, content

    unassigned = [f for f in all_files if getattr(f, "tier_id", None) is None]
    sources = [(f.file_path, f.file_name or "已购文件") for f in unassigned if f.file_path]
    legacy = getattr(product, "file_path", None)
    if not sources and legacy:
        sources = [(legacy, getattr(product, "file_name", None) or "已购文件")]
    content = (product.delivery_content or "").strip()
    return sources, content


def _find_item_delivery(deliveries: List[Delivery], product_id: int, tier_id: Optional[int]) -> Optional[Delivery]:
    for d in deliveries:
        if d.product_id == product_id and getattr(d, "tier_id", None) == tier_id:
            return d
    if tier_id is None:
        return next((d for d in deliveries if d.product_id == product_id), None)
    return None


def fulfill_order(
    db: Session,
    order: Order,
    *,
    trade_no: Optional[str] = None,
    force: bool = False,
) -> List[Delivery]:
    """支付成功后发货（幂等）。返回本次关联的发放记录。"""
    if trade_no and not order.trade_no:
        order.trade_no = trade_no

    if order.status in ("completed", "paid") and order.deliveries:
        if order.status == "paid" and order.deliveries:
            order.status = "completed"
            db.commit()
        return list(order.deliveries)

    if not order.paid_at:
        order.paid_at = datetime.utcnow()

    settings = load_settings(db)
    deliveries: List[Delivery] = []

    if settings["sys"].autoDeliver or force:
        seen_keys: set[tuple[int, Optional[int]]] = set()
        for it in order.items:
            tier_id = getattr(it, "tier_id", None)
            tier_name = getattr(it, "tier_name", None)
            key = (it.product_id, tier_id)
            if key in seen_keys:
                continue
            seen_keys.add(key)

            exists = (
                db.query(Delivery)
                .filter(
                    Delivery.order_id == order.id,
                    Delivery.product_id == it.product_id,
                    Delivery.tier_id == tier_id if tier_id is not None else Delivery.tier_id.is_(None),
                )
                .first()
            )
            if exists:
                deliveries.append(exists)
                continue

            product = (
                db.query(Product)
                .options(joinedload(Product.files), joinedload(Product.tiers))
                .filter(Product.id == it.product_id)
                .first()
            )
            sources, payload = _product_sources(product, tier_id=tier_id) if product else ([], "")
            first_path = sources[0][0] if sources else None
            first_name = sources[0][1] if sources else None
            if not payload and not first_path:
                payload = EMPTY_DELIVERY_NOTE

            delivery = Delivery(
                id="d_" + random_id(),
                order_id=order.id,
                product_id=it.product_id,
                tier_id=tier_id,
                tier_name=tier_name,
                product_name=it.name,
                payload=payload,
                file_path=first_path,
                file_name=first_name,
                created_at=datetime.utcnow(),
            )
            db.add(delivery)
            for i, (fpath, fname) in enumerate(sources):
                db.add(
                    DeliveryFile(
                        id="df_" + random_id(length=8),
                        delivery_id=delivery.id,
                        file_path=fpath,
                        file_name=fname,
                        sort_order=i,
                    )
                )
            deliveries.append(delivery)
        order.status = "completed"
    else:
        order.status = "paid"

    db.commit()
    for d in deliveries:
        db.refresh(d)
    db.refresh(order)

    # 发货完成后发送邮件（失败不影响主流程）
    try:
        from .mail import notify_order_emails

        notify_order_emails(db, order)
    except Exception:
        pass

    return deliveries


def replenish_order(db: Session, order: Order) -> int:
    """把商品当前的文件和发货内容补到已支付、但当时没货的订单上。"""
    if is_commission_mode(getattr(order, "sale_mode", None)):
        raise ValueError("约稿订单请在对话里交稿")
    if order.status not in ("paid", "completed"):
        raise ValueError("订单还未支付，不能补货")

    saw_goods = False
    attached = 0
    for it in order.items:
        tier_id = getattr(it, "tier_id", None)
        tier_name = getattr(it, "tier_name", None)
        product = (
            db.query(Product)
            .options(joinedload(Product.files), joinedload(Product.tiers))
            .filter(Product.id == it.product_id)
            .first()
        )
        if not product:
            continue
        sources, content = _product_sources(product, tier_id=tier_id)
        if not sources and not content:
            continue
        saw_goods = True
        delivery = _find_item_delivery(order.deliveries, it.product_id, tier_id)
        if not delivery:
            delivery = Delivery(
                id="d_" + random_id(),
                order_id=order.id,
                product_id=it.product_id,
                tier_id=tier_id,
                tier_name=tier_name,
                product_name=it.name,
                payload=content,
                created_at=datetime.utcnow(),
            )
            db.add(delivery)
            order.deliveries.append(delivery)
            db.flush()
            attached += 1
        known = {f.file_path for f in (delivery.files or []) if f.file_path}
        if delivery.file_path:
            known.add(delivery.file_path)
        sort_order = max((f.sort_order for f in (delivery.files or [])), default=-1) + 1
        added_paths: list[tuple[str, str]] = []
        for path, name in sources:
            if path in known:
                continue
            db.add(
                DeliveryFile(
                    id="df_" + random_id(length=8),
                    delivery_id=delivery.id,
                    file_path=path,
                    file_name=name,
                    sort_order=sort_order,
                )
            )
            known.add(path)
            added_paths.append((path, name))
            sort_order += 1
            attached += 1
        if added_paths and not delivery.file_path:
            delivery.file_path, delivery.file_name = added_paths[0]
        current = (delivery.payload or "").strip()
        if content and current in ("", EMPTY_DELIVERY_NOTE):
            delivery.payload = content
            attached += 1
        elif added_paths and current == EMPTY_DELIVERY_NOTE:
            delivery.payload = ""
            attached += 1

    if not saw_goods:
        raise ValueError("商品还没有可发放的文件，请先上传后再补货")
    if attached == 0:
        raise ValueError("这份订单已经有当前商品的文件，无需补货")

    order.status = "completed"
    db.commit()
    db.expire_all()

    try:
        from .mail import notify_order_emails

        fresh = db.query(Order).filter(Order.id == order.id).first()
        if fresh:
            notify_order_emails(db, fresh)
    except Exception:
        pass

    return attached


def _is_order_own_file(order: Order, file_path: Optional[str]) -> bool:
    """管理员在订单详情里单独上传的文件（save_upload 以订单号为前缀），同步时保留。"""
    if not file_path:
        return False
    return file_path.replace("\\", "/").startswith(f"files/{order.id}_")


def _delivery_signature(delivery: Delivery) -> tuple:
    files = sorted(
        ((f.file_path, f.file_name, f.sort_order) for f in (delivery.files or [])),
        key=lambda x: (x[2], x[0] or ""),
    )
    return (delivery.payload or "", delivery.file_path, tuple(files))


def sync_order_to_latest(
    db: Session,
    order: Order,
    *,
    product_cache: Optional[dict] = None,
) -> tuple[bool, List[str]]:
    """把一笔成品订单的发货文件/文案替换为商品当前的最新数据。

    - 商品当前文件：保留已有记录（保持阅读进度），缺的补上
    - 已不在商品里的旧文件：从订单移除
    - 管理员为该订单单独上传的文件：保留
    - 商品已删除或当前没有任何文件和文案：跳过，不清空订单
    返回 (是否有改动, 被移除的文件路径列表)。磁盘清理交给调用方。
    """
    cache = product_cache if product_cache is not None else {}
    changed = False
    removed_paths: List[str] = []
    seen: set[tuple[int, Optional[int]]] = set()

    for it in order.items or []:
        tier_id = getattr(it, "tier_id", None)
        key = (it.product_id, tier_id)
        if key in seen:
            continue
        seen.add(key)

        if it.product_id not in cache:
            cache[it.product_id] = (
                db.query(Product)
                .options(joinedload(Product.files), joinedload(Product.tiers))
                .filter(Product.id == it.product_id)
                .first()
            )
        product = cache[it.product_id]
        if not product:
            continue
        sources, content = _product_sources(product, tier_id=tier_id)
        if not sources and not content:
            continue

        delivery = _find_item_delivery(list(order.deliveries or []), it.product_id, tier_id)
        if not delivery:
            delivery = Delivery(
                id="d_" + random_id(),
                order_id=order.id,
                product_id=it.product_id,
                tier_id=tier_id,
                tier_name=getattr(it, "tier_name", None),
                product_name=it.name,
                payload="",
                created_at=datetime.utcnow(),
            )
            db.add(delivery)
            order.deliveries.append(delivery)
            db.flush()
            changed = True

        before = _delivery_signature(delivery)

        # 历史单文件记录（只有 delivery.file_path，没有 DeliveryFile 行）先转成行再统一处理
        if not (delivery.files or []) and delivery.file_path:
            delivery.files.append(
                DeliveryFile(
                    id="df_" + random_id(length=8),
                    file_path=delivery.file_path,
                    file_name=delivery.file_name or "已购文件",
                    sort_order=0,
                )
            )

        source_index = {}
        for i, (path, name) in enumerate(sources):
            source_index.setdefault(path, (i, name))

        kept_source_paths: set[str] = set()
        own_rows: List[DeliveryFile] = []
        for row in sorted(list(delivery.files or []), key=lambda f: (f.sort_order, f.id)):
            path = row.file_path
            if path in source_index and path not in kept_source_paths:
                idx, name = source_index[path]
                row.sort_order = idx
                row.file_name = name
                kept_source_paths.add(path)
            elif _is_order_own_file(order, path) and path not in kept_source_paths:
                own_rows.append(row)
            else:
                db.query(ReadingProgress).filter(ReadingProgress.file_id == row.id).delete(synchronize_session=False)
                db.query(ReadingBookmark).filter(ReadingBookmark.file_id == row.id).delete(synchronize_session=False)
                delivery.files.remove(row)
                db.delete(row)
                if path:
                    removed_paths.append(path)

        for path, (idx, name) in source_index.items():
            if path in kept_source_paths:
                continue
            delivery.files.append(
                DeliveryFile(
                    id="df_" + random_id(length=8),
                    file_path=path,
                    file_name=name,
                    sort_order=idx,
                )
            )

        for j, row in enumerate(own_rows):
            row.sort_order = len(source_index) + j

        has_files = bool(delivery.files)
        delivery.payload = content or ("" if has_files else EMPTY_DELIVERY_NOTE)
        _sync_delivery_head(delivery)

        if _delivery_signature(delivery) != before:
            changed = True

    return changed, removed_paths


def sync_all_orders_to_latest(db: Session) -> dict:
    """一键把所有已完成的成品订单同步为商品当前的最新发货数据。"""
    from sqlalchemy.orm import selectinload

    orders = (
        db.query(Order)
        .options(
            selectinload(Order.items),
            selectinload(Order.deliveries).selectinload(Delivery.files),
        )
        .filter(Order.status == "completed")
        .all()
    )
    cache: dict = {}
    scanned = 0
    updated = 0
    removed_paths: List[str] = []
    for order in orders:
        if is_commission_mode(getattr(order, "sale_mode", None)):
            continue
        scanned += 1
        changed, removed = sync_order_to_latest(db, order, product_cache=cache)
        if changed:
            updated += 1
        removed_paths.extend(removed)

    db.flush()
    db.commit()
    cleaned = delete_stored_if_unreferenced(db, removed_paths)
    db.commit()
    return {"scanned": scanned, "updated": updated, "cleaned": cleaned}


def _resolve_target_item(order: Order, product_id: Optional[int], tier_id: Optional[int]) -> OrderItem:
    items = list(order.items or [])
    if not items:
        raise ValueError("订单没有商品明细")
    if product_id is None:
        if len(items) == 1:
            return items[0]
        raise ValueError("多商品订单请指定要修改的商品")
    for it in items:
        if it.product_id == product_id and getattr(it, "tier_id", None) == tier_id:
            return it
    if tier_id is None:
        hit = next((it for it in items if it.product_id == product_id), None)
        if hit:
            return hit
    raise ValueError("订单中不存在对应的商品明细")


def _ensure_normal_delivery(db: Session, order: Order, item: OrderItem) -> Delivery:
    tier_id = getattr(item, "tier_id", None)
    delivery = _find_item_delivery(list(order.deliveries or []), item.product_id, tier_id)
    if delivery:
        return delivery
    delivery = Delivery(
        id="d_" + random_id(),
        order_id=order.id,
        product_id=item.product_id,
        tier_id=tier_id,
        tier_name=getattr(item, "tier_name", None),
        product_name=item.name,
        payload="",
        created_at=datetime.utcnow(),
    )
    db.add(delivery)
    db.flush()
    order.deliveries.append(delivery)
    return delivery


def _is_shared_file_path(db: Session, file_path: Optional[str], *, exclude_df_id: Optional[str] = None) -> bool:
    if not file_path:
        return True
    if db.query(ProductFile.id).filter(ProductFile.file_path == file_path).first():
        return True
    if db.query(Product.id).filter(Product.file_path == file_path).first():
        return True
    q = db.query(DeliveryFile.id).filter(DeliveryFile.file_path == file_path)
    if exclude_df_id:
        q = q.filter(DeliveryFile.id != exclude_df_id)
    if q.first():
        return True
    if db.query(Delivery.id).filter(Delivery.file_path == file_path).first():
        return True
    return False


def delete_stored_if_unreferenced(db: Session, file_paths) -> int:
    """仅在商品与任何订单都不再引用时才删除磁盘文件。调用前须先删除/flush 对应数据库记录。"""
    db.flush()
    removed = 0
    for path in dict.fromkeys(p for p in (file_paths or []) if p):
        if not _is_shared_file_path(db, path):
            delete_stored(path)
            removed += 1
    return removed


def _sync_delivery_head(delivery: Delivery) -> None:
    remaining = sorted(list(delivery.files or []), key=lambda f: (f.sort_order, f.id))
    if remaining:
        delivery.file_path = remaining[0].file_path
        delivery.file_name = remaining[0].file_name
    else:
        delivery.file_path = None
        delivery.file_name = None


def update_order_delivery_payload(
    db: Session,
    order: Order,
    *,
    payload: str,
    product_id: Optional[int] = None,
    tier_id: Optional[int] = None,
) -> Delivery:
    if is_commission_mode(getattr(order, "sale_mode", None)):
        raise ValueError("约稿订单请在稿件交付区上传稿件")
    if order.status not in ("paid", "completed"):
        raise ValueError("订单尚未付款，不能修改发货内容")
    item = _resolve_target_item(order, product_id, tier_id)
    delivery = _ensure_normal_delivery(db, order, item)
    delivery.payload = (payload or "").strip()
    if order.status == "paid":
        order.status = "completed"
    db.commit()
    db.refresh(delivery)
    return delivery


def add_order_delivery_file(
    db: Session,
    order: Order,
    stored: str,
    original: str,
    *,
    product_id: Optional[int] = None,
    tier_id: Optional[int] = None,
) -> DeliveryFile:
    if is_commission_mode(getattr(order, "sale_mode", None)):
        raise ValueError("约稿订单请使用稿件上传")
    if order.status not in ("paid", "completed"):
        raise ValueError("订单尚未付款，不能修改发货内容")
    item = _resolve_target_item(order, product_id, tier_id)
    delivery = _ensure_normal_delivery(db, order, item)
    # 迁移历史仅存在 delivery.file_path 的单文件记录，避免新增文件后丢失旧文件
    if not (delivery.files or []) and delivery.file_path:
        legacy = DeliveryFile(
            id="df_" + random_id(length=8),
            delivery_id=delivery.id,
            file_path=delivery.file_path,
            file_name=delivery.file_name or "已购文件",
            sort_order=0,
        )
        db.add(legacy)
        db.flush()
        delivery.files.append(legacy)
    sort_order = max([f.sort_order for f in (delivery.files or [])], default=-1) + 1
    row = DeliveryFile(
        id="df_" + random_id(length=8),
        delivery_id=delivery.id,
        file_path=stored,
        file_name=original,
        sort_order=sort_order,
    )
    db.add(row)
    db.flush()
    if (delivery.payload or "").strip() == EMPTY_DELIVERY_NOTE:
        delivery.payload = ""
    _sync_delivery_head(delivery)
    if order.status == "paid":
        order.status = "completed"
    db.commit()
    db.refresh(row)
    return row


def remove_order_delivery_file(db: Session, order: Order, file_id: str) -> None:
    if is_commission_mode(getattr(order, "sale_mode", None)):
        raise ValueError("约稿订单请使用稿件删除")
    target_delivery: Optional[Delivery] = None
    target_row: Optional[DeliveryFile] = None
    for d in order.deliveries or []:
        for f in d.files or []:
            if f.id == file_id:
                target_delivery = d
                target_row = f
                break
        if target_row:
            break

    if target_row and target_delivery:
        db.query(ReadingProgress).filter(ReadingProgress.file_id == target_row.id).delete(synchronize_session=False)
        db.query(ReadingBookmark).filter(ReadingBookmark.file_id == target_row.id).delete(synchronize_session=False)
        file_path = target_row.file_path
        if target_row in (target_delivery.files or []):
            target_delivery.files.remove(target_row)
        db.delete(target_row)
        db.flush()
        _sync_delivery_head(target_delivery)
        if not _is_shared_file_path(db, file_path, exclude_df_id=target_row.id):
            delete_stored(file_path)
        db.commit()
        return

    # 兼容仅存在 Delivery.file_path 且无 DeliveryFile 行的历史记录
    legacy_delivery = next((d for d in (order.deliveries or []) if d.id == file_id and d.file_path), None)
    if legacy_delivery:
        file_path = legacy_delivery.file_path
        legacy_delivery.file_path = None
        legacy_delivery.file_name = None
        db.flush()
        if not _is_shared_file_path(db, file_path):
            delete_stored(file_path)
        db.commit()
        return

    raise ValueError("文件不存在")
