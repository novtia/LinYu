from __future__ import annotations

from typing import List, Optional

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session, joinedload

from ..database import get_db
from ..deps import get_admin_user, get_optional_user
from ..models import Category, Product, ProductFile, ProductTier, User
from ..schemas import AssetUploadOut, CoverUploadOut, MessageOut, ProductFileOut, ProductIn, ProductOut, ProductTierIn
from ..services.commission import SALE_COMMISSION, normalize_sale_mode, split_price
from ..services.delivery import random_id
from ..services.fulfillment import delete_stored_if_unreferenced
from ..services.files import (
    delete_stored,
    image_media_type,
    is_image_name,
    resolve_stored_path,
    save_asset,
    save_cover,
    save_upload,
)

router = APIRouter(prefix="/api/products", tags=["products"])


def _out(p: Product, *, include_delivery: bool = False) -> ProductOut:
    return ProductOut.from_orm_product(p, include_delivery=include_delivery)


def _get_product(db: Session, product_id: int) -> Product:
    product = (
        db.query(Product)
        .options(joinedload(Product.category), joinedload(Product.files), joinedload(Product.tiers))
        .filter(Product.id == product_id)
        .first()
    )
    if not product:
        raise HTTPException(status_code=404, detail="商品不存在")
    return product


def _sync_legacy_file(product: Product) -> None:
    files = sorted(
        [f for f in (product.files or []) if getattr(f, "tier_id", None) is None],
        key=lambda f: f.sort_order,
    )
    if files:
        product.file_path = files[0].file_path
        product.file_name = files[0].file_name
    else:
        product.file_path = None
        product.file_name = None


def _next_file_sort(product: Product, tier_id: Optional[int] = None) -> int:
    files = [f for f in (product.files or []) if getattr(f, "tier_id", None) == tier_id]
    if not files:
        return 0
    return max(f.sort_order for f in files) + 1


async def _add_product_file(
    db: Session,
    product: Product,
    file: UploadFile,
    tier_id: Optional[int] = None,
) -> ProductFile:
    if tier_id is not None:
        tier = next((t for t in (product.tiers or []) if t.id == tier_id), None)
        if not tier:
            raise HTTPException(status_code=404, detail="套餐不存在")
    try:
        stored, original = await save_upload(file, str(product.id))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    row = ProductFile(
        id="pf_" + random_id(length=8),
        product_id=product.id,
        tier_id=tier_id,
        file_path=stored,
        file_name=original,
        sort_order=_next_file_sort(product, tier_id),
    )
    db.add(row)
    product.files.append(row)
    if tier_id is None:
        _sync_legacy_file(product)
    db.commit()
    db.refresh(row)
    return row


def _validate_category(db: Session, category_id: Optional[int]) -> None:
    if category_id is None:
        return
    cat = db.query(Category).filter(Category.id == category_id).first()
    if not cat:
        raise HTTPException(status_code=400, detail="商品分类不存在")


def _validated_sale_mode(body: ProductIn) -> str:
    mode = normalize_sale_mode(body.sale_mode)
    if mode == SALE_COMMISSION:
        has_enabled_tier = any(t.enabled for t in (body.tiers or []))
        if not has_enabled_tier:
            deposit, balance = split_price(body.price)
            if deposit < 0.01 or balance < 0.01:
                raise HTTPException(status_code=400, detail="约稿单价须至少 0.02 元/千字，以便拆分定金与尾款")
        for t in body.tiers or []:
            if t.enabled:
                deposit, balance = split_price(t.price)
                if deposit < 0.01 or balance < 0.01:
                    raise HTTPException(status_code=400, detail=f"套餐「{t.name.strip() or '未命名'}」约稿单价须至少 0.02 元/千字")
    return mode


def _sync_product_tiers(db: Session, product: Product, tiers_in: Optional[List[ProductTierIn]]) -> None:
    if tiers_in is None:
        return
    existing_by_id = {t.id: t for t in (product.tiers or [])}
    kept_ids: set[int] = set()
    for idx, item in enumerate(tiers_in):
        name = (item.name or "").strip()
        if not name:
            raise HTTPException(status_code=400, detail="套餐名称不能为空")
        subtitle = (item.subtitle or "").strip()
        sort_order = item.sort_order if item.sort_order is not None else idx
        if item.id is not None and item.id in existing_by_id:
            tier = existing_by_id[item.id]
            tier.name = name[:64]
            tier.subtitle = subtitle[:128]
            tier.price = float(item.price)
            tier.delivery_content = item.delivery_content or ""
            tier.sort_order = sort_order
            tier.enabled = bool(item.enabled)
            kept_ids.add(tier.id)
        else:
            tier = ProductTier(
                product_id=product.id,
                name=name[:64],
                subtitle=subtitle[:128],
                price=float(item.price),
                delivery_content=item.delivery_content or "",
                sort_order=sort_order,
                enabled=bool(item.enabled),
            )
            db.add(tier)
            product.tiers.append(tier)
    orphan_paths: List[str] = []
    for old in list(product.tiers or []):
        if old.id is not None and old.id not in kept_ids:
            for f in [pf for pf in list(product.files or []) if getattr(pf, "tier_id", None) == old.id]:
                orphan_paths.append(f.file_path)
                product.files.remove(f)
                db.delete(f)
            product.tiers.remove(old)
            db.delete(old)
    # 已售订单仍可能引用这些文件，只有无人引用时才删除磁盘文件
    delete_stored_if_unreferenced(db, orphan_paths)


@router.get("", response_model=List[ProductOut])
def list_products(
    category_id: Optional[int] = Query(None),
    all: bool = Query(False, description="包含下架商品，仅管理员可用"),
    viewer: Optional[User] = Depends(get_optional_user),
    db: Session = Depends(get_db),
):
    q = db.query(Product).options(joinedload(Product.category), joinedload(Product.tiers))
    include_off = all and bool(viewer and viewer.role == "admin")
    if not include_off:
        q = q.filter(Product.status == "on")
    if category_id is not None:
        q = q.filter(Product.category_id == category_id)
    return [_out(p) for p in q.all()]


@router.get("/admin", response_model=List[ProductOut])
def admin_list_products(
    _: User = Depends(get_admin_user),
    db: Session = Depends(get_db),
):
    products = db.query(Product).options(joinedload(Product.category), joinedload(Product.tiers)).all()
    return [_out(p) for p in products]


@router.get("/admin/{product_id}", response_model=ProductOut)
def admin_get_product(
    product_id: int,
    _: User = Depends(get_admin_user),
    db: Session = Depends(get_db),
):
    return _out(_get_product(db, product_id), include_delivery=True)


@router.get("/{product_id}", response_model=ProductOut)
def get_product(
    product_id: int,
    db: Session = Depends(get_db),
):
    product = _get_product(db, product_id)
    if product.status != "on":
        raise HTTPException(status_code=404, detail="商品已下架")
    return _out(product)


@router.post("/assets", response_model=AssetUploadOut)
async def upload_delivery_asset(
    file: UploadFile = File(...),
    _: User = Depends(get_admin_user),
):
    """Upload image/file for markdown delivery content."""
    try:
        stored, original = await save_asset(file)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return AssetUploadOut(url="/uploads/" + stored, file_name=original)


@router.post("", response_model=ProductOut)
def create_product(
    body: ProductIn,
    _: User = Depends(get_admin_user),
    db: Session = Depends(get_db),
):
    _validate_category(db, body.category_id)
    sale_mode = _validated_sale_mode(body)
    product = Product(
        name=body.name,
        price=body.price,
        desc=body.desc,
        delivery_content=body.delivery_content or "",
        cover=body.cover or "p1",
        status=body.status or "on",
        category_id=body.category_id,
        sale_mode=sale_mode,
    )
    db.add(product)
    db.flush()
    _sync_product_tiers(db, product, body.tiers)
    db.commit()
    db.refresh(product)
    return _out(_get_product(db, product.id), include_delivery=True)


@router.put("/{product_id}", response_model=ProductOut)
def update_product(
    product_id: int,
    body: ProductIn,
    _: User = Depends(get_admin_user),
    db: Session = Depends(get_db),
):
    product = _get_product(db, product_id)
    _validate_category(db, body.category_id)
    sale_mode = _validated_sale_mode(body)
    product.name = body.name
    product.price = body.price
    product.desc = body.desc
    product.delivery_content = body.delivery_content or ""
    product.cover = body.cover or "p1"
    product.status = body.status or "on"
    product.category_id = body.category_id
    product.sale_mode = sale_mode
    _sync_product_tiers(db, product, body.tiers)
    db.commit()
    return _out(_get_product(db, product.id), include_delivery=True)


@router.post("/{product_id}/files", response_model=ProductFileOut)
async def upload_product_files(
    product_id: int,
    tier_id: Optional[int] = Query(default=None),
    file: UploadFile = File(...),
    _: User = Depends(get_admin_user),
    db: Session = Depends(get_db),
):
    """上传一个付费文件，可连续调用多次；指定 tier_id 时绑定到对应套餐。"""
    product = _get_product(db, product_id)
    row = await _add_product_file(db, product, file, tier_id=tier_id)
    return ProductFileOut(id=row.id, file_name=row.file_name, is_image=is_image_name(row.file_name))


@router.delete("/{product_id}/files/{file_id}", response_model=MessageOut)
def delete_product_file_item(
    product_id: int,
    file_id: str,
    _: User = Depends(get_admin_user),
    db: Session = Depends(get_db),
):
    product = _get_product(db, product_id)
    row = next((f for f in product.files if f.id == file_id), None)
    if not row:
        raise HTTPException(status_code=404, detail="文件不存在")
    old_paths = [row.file_path, product.file_path]
    product.files.remove(row)
    db.delete(row)
    _sync_legacy_file(product)
    delete_stored_if_unreferenced(db, old_paths)
    db.commit()
    return MessageOut(message="已删除商品文件")


@router.get("/{product_id}/files/{file_id}/preview")
def preview_product_file(
    product_id: int,
    file_id: str,
    _: User = Depends(get_admin_user),
    db: Session = Depends(get_db),
):
    product = _get_product(db, product_id)
    row = next((f for f in product.files if f.id == file_id), None)
    if not row:
        raise HTTPException(status_code=404, detail="文件不存在")
    try:
        path = resolve_stored_path(row.file_path)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="文件已丢失")
    inline = is_image_name(row.file_name)
    return FileResponse(
        path=str(path),
        filename=row.file_name,
        media_type=image_media_type(row.file_name) if inline else "application/octet-stream",
        content_disposition_type="inline" if inline else "attachment",
    )


@router.post("/{product_id}/file", response_model=ProductFileOut)
async def upload_product_file(
    product_id: int,
    file: UploadFile = File(...),
    _: User = Depends(get_admin_user),
    db: Session = Depends(get_db),
):
    """兼容旧单文件接口：追加一个付费文件。"""
    product = _get_product(db, product_id)
    row = await _add_product_file(db, product, file)
    return ProductFileOut(id=row.id, file_name=row.file_name, is_image=is_image_name(row.file_name))


@router.delete("/{product_id}/file", response_model=MessageOut)
def delete_product_file(
    product_id: int,
    _: User = Depends(get_admin_user),
    db: Session = Depends(get_db),
):
    product = _get_product(db, product_id)
    old_paths = [row.file_path for row in (product.files or [])] + [product.file_path]
    for row in list(product.files or []):
        product.files.remove(row)
        db.delete(row)
    product.file_path = None
    product.file_name = None
    delete_stored_if_unreferenced(db, old_paths)
    db.commit()
    return MessageOut(message="已删除商品文件")


@router.post("/{product_id}/cover", response_model=CoverUploadOut)
async def upload_product_cover(
    product_id: int,
    file: UploadFile = File(...),
    _: User = Depends(get_admin_user),
    db: Session = Depends(get_db),
):
    product = _get_product(db, product_id)
    try:
        stored, _original = await save_cover(file, str(product_id))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    delete_stored(product.cover_image)
    product.cover_image = stored
    db.commit()
    db.refresh(product)
    out = _out(product)
    return CoverUploadOut(cover_url=out.cover_url or "")


@router.delete("/{product_id}/cover", response_model=MessageOut)
def delete_product_cover(
    product_id: int,
    _: User = Depends(get_admin_user),
    db: Session = Depends(get_db),
):
    product = _get_product(db, product_id)
    delete_stored(product.cover_image)
    product.cover_image = None
    db.commit()
    return MessageOut(message="已删除封面")


@router.patch("/{product_id}/toggle", response_model=ProductOut)
def toggle_product(
    product_id: int,
    _: User = Depends(get_admin_user),
    db: Session = Depends(get_db),
):
    product = _get_product(db, product_id)
    product.status = "off" if product.status == "on" else "on"
    db.commit()
    return _out(_get_product(db, product.id))


@router.delete("/{product_id}", response_model=MessageOut)
def delete_product(
    product_id: int,
    _: User = Depends(get_admin_user),
    db: Session = Depends(get_db),
):
    product = _get_product(db, product_id)
    delete_stored(product.cover_image)
    old_paths = [row.file_path for row in (product.files or [])] + [product.file_path]
    db.delete(product)
    delete_stored_if_unreferenced(db, old_paths)
    db.commit()
    return MessageOut(message="已删除")
