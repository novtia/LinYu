from __future__ import annotations

from datetime import datetime
from typing import List, Optional

from pydantic import BaseModel, Field, field_validator


class TokenOut(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: "UserOut"


class UserOut(BaseModel):
    id: str
    username: str
    email: Optional[str] = None
    role: str
    disabled: bool
    created_at: datetime

    class Config:
        from_attributes = True


class LoginIn(BaseModel):
    username: str  # 用户名或邮箱
    password: str
    captcha_id: str
    captcha: str


class SendLoginCodeIn(BaseModel):
    email: str
    captcha_id: str
    captcha: str


class LoginByCodeIn(BaseModel):
    email: str
    code: str


class RegisterIn(BaseModel):
    username: str
    email: str
    password: str
    code: str


class SendRegisterCodeIn(BaseModel):
    email: str
    username: str = ""
    captcha_id: str
    captcha: str


class AccountUpdateIn(BaseModel):
    current_password: str
    username: Optional[str] = None
    email: Optional[str] = None
    new_password: Optional[str] = None


class ForgotPasswordIn(BaseModel):
    account: str  # username or email
    captcha_id: str
    captcha: str


class ResetPasswordIn(BaseModel):
    account: str
    code: str
    new_password: str


class CaptchaOut(BaseModel):
    captcha_id: str
    image: str


class CategoryOut(BaseModel):
    id: int
    name: str
    sort_order: int
    enabled: bool
    created_at: datetime

    class Config:
        from_attributes = True


class CategoryIn(BaseModel):
    name: str
    sort_order: int = 0
    enabled: bool = True


class ProductFileItemOut(BaseModel):
    id: str
    file_name: str
    is_image: bool = False
    download_url: Optional[str] = None

    @classmethod
    def list_from_delivery(cls, d, *, include_url: bool = True) -> List["ProductFileItemOut"]:
        from .services.files import is_image_name

        items: List[ProductFileItemOut] = []
        for f in getattr(d, "files", None) or []:
            items.append(
                cls(
                    id=f.id,
                    file_name=f.file_name,
                    is_image=is_image_name(f.file_name),
                    download_url=f"/api/downloads/files/{f.id}" if include_url else None,
                )
            )
        if not items and getattr(d, "file_path", None):
            name = getattr(d, "file_name", None) or "已购文件"
            items.append(
                cls(
                    id=d.id,
                    file_name=name,
                    is_image=is_image_name(name),
                    download_url=f"/api/downloads/{d.id}" if include_url else None,
                )
            )
        return items


class ProductTierIn(BaseModel):
    id: Optional[int] = None
    name: str
    subtitle: str = ""
    price: float = Field(ge=0)
    delivery_content: str = ""
    sort_order: int = 0
    enabled: bool = True


class ProductTierOut(BaseModel):
    id: int
    name: str
    subtitle: str = ""
    price: float
    sort_order: int = 0
    enabled: bool = True
    delivery_content: Optional[str] = None
    files: List[ProductFileItemOut] = Field(default_factory=list)

    class Config:
        from_attributes = True


class ProductOut(BaseModel):
    id: int
    name: str
    price: float
    desc: str
    cover: str
    cover_url: Optional[str] = None
    status: str
    category_id: Optional[int] = None
    category_name: Optional[str] = None
    delivery_content: Optional[str] = None
    file_name: Optional[str] = None
    files: List[ProductFileItemOut] = Field(default_factory=list)
    tiers: List[ProductTierOut] = Field(default_factory=list)
    sale_mode: str = "normal"
    deposit_amount: Optional[float] = None
    balance_amount: Optional[float] = None

    class Config:
        from_attributes = True

    @classmethod
    def from_orm_product(cls, p, *, include_delivery: bool = False) -> "ProductOut":
        from .services.commission import is_commission_mode
        from .services.files import cover_public_url, is_image_name

        cat = getattr(p, "category", None)
        all_files = list(getattr(p, "files", None) or [])
        files: List[ProductFileItemOut] = []
        if include_delivery:
            for f in all_files:
                if getattr(f, "tier_id", None) is not None:
                    continue
                files.append(
                    ProductFileItemOut(
                        id=f.id,
                        file_name=f.file_name,
                        is_image=is_image_name(f.file_name),
                    )
                )
        tiers_out: List[ProductTierOut] = []
        raw_tiers = sorted(
            list(getattr(p, "tiers", None) or []),
            key=lambda t: (t.sort_order, t.id),
        )
        for t in raw_tiers:
            if not include_delivery and not t.enabled:
                continue
            tier_files: List[ProductFileItemOut] = []
            if include_delivery:
                for f in all_files:
                    if getattr(f, "tier_id", None) != t.id:
                        continue
                    tier_files.append(
                        ProductFileItemOut(
                            id=f.id,
                            file_name=f.file_name,
                            is_image=is_image_name(f.file_name),
                        )
                    )
            tiers_out.append(
                ProductTierOut(
                    id=t.id,
                    name=t.name,
                    subtitle=t.subtitle or "",
                    price=t.price,
                    sort_order=t.sort_order,
                    enabled=bool(t.enabled),
                    delivery_content=(t.delivery_content or "") if include_delivery else None,
                    files=tier_files,
                )
            )
        enabled_tiers = [t for t in raw_tiers if t.enabled]
        effective_price = min((t.price for t in enabled_tiers), default=p.price) if enabled_tiers else p.price
        sale_mode = "commission" if is_commission_mode(getattr(p, "sale_mode", None)) else "normal"
        return cls(
            id=p.id,
            name=p.name,
            price=effective_price,
            desc=p.desc or "",
            cover=p.cover or "p1",
            cover_url=cover_public_url(getattr(p, "cover_image", None)),
            status=p.status,
            category_id=p.category_id,
            category_name=cat.name if cat else None,
            delivery_content=(p.delivery_content or "") if include_delivery else None,
            file_name=(files[0].file_name if files else getattr(p, "file_name", None)) if include_delivery else None,
            files=files,
            tiers=tiers_out,
            sale_mode=sale_mode,
            deposit_amount=None,
            balance_amount=None,
        )


class ProductIn(BaseModel):
    name: str
    price: float = Field(ge=0)
    desc: str = ""
    delivery_content: str = ""
    cover: str = "p1"
    status: str = "on"
    category_id: Optional[int] = None
    sale_mode: str = "normal"
    tiers: Optional[List[ProductTierIn]] = None


class CoverUploadOut(BaseModel):
    cover_url: str
    message: str = "封面已上传"


class AssetUploadOut(BaseModel):
    url: str
    file_name: str
    message: str = "上传成功"


class ProductFileOut(BaseModel):
    id: Optional[str] = None
    file_name: str
    is_image: bool = False
    message: str = "商品文件已上传"


class CartItemIn(BaseModel):
    id: int
    name: str
    price: float
    tier_id: Optional[int] = None


class CheckoutIn(BaseModel):
    items: List[CartItemIn] = Field(min_length=1)
    payment_method_id: str = Field(default="", description="公开支付方式 ID：{channel_id}:{method}；调试模式可留空")
    email: Optional[str] = Field(default=None, description="收货邮箱；游客必填，已登录则使用账号邮箱")
    word_count: Optional[int] = Field(default=None, description="约稿字数，最少 1000")


class OrderLookupIn(BaseModel):
    email: str = Field(min_length=1, description="购买时填写的收货邮箱")


class DeliveryOut(BaseModel):
    id: str
    order_id: str
    product_id: int
    tier_id: Optional[int] = None
    tier_name: Optional[str] = None
    product_name: str
    payload: str
    file_name: Optional[str] = None
    download_url: Optional[str] = None
    files: List[ProductFileItemOut] = Field(default_factory=list)
    created_at: datetime
    username: str = ""
    email: str = ""
    sale_mode: str = "normal"

    class Config:
        from_attributes = True


class OrderItemOut(BaseModel):
    product_id: int
    tier_id: Optional[int] = None
    tier_name: Optional[str] = None
    name: str
    price: float
    payload: Optional[str] = None
    file_name: Optional[str] = None
    download_url: Optional[str] = None
    files: List[ProductFileItemOut] = Field(default_factory=list)


class OrderPaymentOut(BaseModel):
    id: str
    kind: str
    amount: float
    status: str
    paid_at: Optional[datetime] = None


class OrderOut(BaseModel):
    id: str
    user_id: Optional[str] = None
    username: str
    email: str = ""
    total: float
    status: str
    sale_mode: str = "normal"
    deposit_amount: Optional[float] = None
    balance_amount: Optional[float] = None
    word_count: Optional[int] = None
    payment_method: Optional[str] = None
    payment_provider: Optional[str] = None
    trade_no: Optional[str] = None
    paid_at: Optional[datetime] = None
    created_at: datetime
    items: List[OrderItemOut]
    payments: List[OrderPaymentOut] = Field(default_factory=list)


class PayBalanceIn(BaseModel):
    payment_method_id: str = Field(default="", description="公开支付方式 ID：{channel_id}:{method}")


class OrderDeliveryPayloadIn(BaseModel):
    product_id: Optional[int] = None
    tier_id: Optional[int] = None
    payload: str = ""


class CheckoutOut(BaseModel):
    order: OrderOut
    pay_url: str
    deliveries: List[DeliveryOut] = Field(default_factory=list)


class DashboardTrendPoint(BaseModel):
    date: str  # YYYY-MM-DD（上海时区）
    orders: int
    revenue: float


class DashboardTodoOut(BaseModel):
    key: str
    label: str
    count: int
    hint: str
    to: str
    urgent: bool = False


class DashboardConvOut(BaseModel):
    id: str
    user_id: str
    username: str
    product_id: int
    product_name: str
    order_id: Optional[str] = None
    preview: str = ""
    last_at: Optional[datetime] = None
    unread: int = 0


class DashboardSystemOut(BaseModel):
    payments: str
    mail_ok: bool
    mail_label: str
    db_name: str
    db_size: str
    users: int
    products_on: int


class DashboardTrafficPeriodOut(BaseModel):
    pv: int = 0
    prev_pv: int = 0
    uv: int = 0
    prev_uv: int = 0


class DashboardTrafficOut(BaseModel):
    online_now: int = 0
    periods: dict[str, DashboardTrafficPeriodOut] = Field(default_factory=dict)


class DashboardOut(BaseModel):
    today_orders: int
    yesterday_orders: int
    today_revenue: float
    yesterday_revenue: float
    pending: int
    pending_overdue: int
    unread_threads: int
    unread_users: int
    users: int
    products_on: int
    deliveries: int
    recent_orders: List[OrderOut]
    trend: List[DashboardTrendPoint] = Field(default_factory=list)
    todos: List[DashboardTodoOut] = Field(default_factory=list)
    conversations: List[DashboardConvOut] = Field(default_factory=list)
    system: DashboardSystemOut
    traffic: Optional[DashboardTrafficOut] = None


class TrafficHitIn(BaseModel):
    path: str = Field(min_length=1, max_length=512)
    referrer: str = Field(default="", max_length=1024)
    visitor_id: str = Field(default="", max_length=64)
    session_id: str = Field(default="", max_length=64)
    screen_w: Optional[int] = Field(default=None, ge=0, le=20000)


class TrafficKpisOut(BaseModel):
    pv: int
    prev_pv: int
    uv: int
    prev_uv: int
    sessions: int
    prev_sessions: int
    online_now: int
    bounce_rate: float
    prev_bounce_rate: float
    avg_pages: float
    paid_orders: int
    prev_paid_orders: int
    conversion_rate: float
    prev_conversion_rate: float


class TrafficSeriesOut(BaseModel):
    unit: str  # hour | day
    labels: List[str]
    pv: List[int]
    uv: List[int]
    hours_24: List[int]


class TrafficFunnelStepOut(BaseModel):
    key: str
    label: str
    hint: str
    count: int
    rate_from_top: float
    rate_from_prev: float


class TrafficProductRankOut(BaseModel):
    product_id: int
    name: str
    sale_mode: str
    status: str
    pv: int
    uv: int
    paid_orders: int
    revenue: float
    conversion_rate: float


class TrafficPageRankOut(BaseModel):
    path: str
    title: str
    kind: str
    pv: int
    uv: int
    share_pct: float


class TrafficBucketItemOut(BaseModel):
    key: str
    label: str
    pv: int
    uv: int
    pct: float


class TrafficRecentHitOut(BaseModel):
    id: int
    at: datetime
    path: str
    title: str
    kind: str
    product_id: Optional[int] = None
    visitor_tag: str
    username: Optional[str] = None
    ref_source: str
    ref_label: str
    referrer_host: str = ""
    device: str
    device_label: str
    browser: str
    os: str
    country: str
    ip_masked: str


class TrafficOverviewOut(BaseModel):
    period: str
    period_label: str
    kpis: TrafficKpisOut
    series: TrafficSeriesOut
    funnel: List[TrafficFunnelStepOut] = Field(default_factory=list)
    top_products: List[TrafficProductRankOut] = Field(default_factory=list)
    top_pages: List[TrafficPageRankOut] = Field(default_factory=list)
    sources: List[TrafficBucketItemOut] = Field(default_factory=list)
    top_referrers: List[TrafficBucketItemOut] = Field(default_factory=list)
    devices: List[TrafficBucketItemOut] = Field(default_factory=list)
    browsers: List[TrafficBucketItemOut] = Field(default_factory=list)
    os_list: List[TrafficBucketItemOut] = Field(default_factory=list)
    countries: List[TrafficBucketItemOut] = Field(default_factory=list)
    recent_hits: List[TrafficRecentHitOut] = Field(default_factory=list)


class LedgerRowOut(BaseModel):
    order_id: str
    at: datetime
    kind: str  # full | deposit | balance
    ok: bool
    channel: str
    amount: float
    buyer: str
    item: str
    sale_mode: str
    product_id: Optional[int] = None
    payment_channel_id: Optional[str] = None


class AnalyticsStockOut(BaseModel):
    writing: int
    writing_late: int
    balance_count: int
    balance_money: float
    balance_late: int
    pending_pay: int
    users: int
    paying_users: int
    repeat_users: int
    products_on: int
    products_off: int
    commission_on: int


class AnalyticsOut(BaseModel):
    rows: List[LedgerRowOut]
    stock: AnalyticsStockOut


class MailSettings(BaseModel):
    """腾讯云邮件推送（SES）配置。模板变量见系统设置页说明。"""

    enabled: bool = False
    secret_id: str = ""
    secret_key: str = ""
    region: str = "ap-guangzhou"  # ap-guangzhou | ap-hongkong
    from_email: str = ""
    from_alias: str = "领匣"
    reply_to: str = ""
    template_buyer: str = ""  # 买家发货通知（数字模板 ID）
    template_reset: str = ""  # 找回密码（数字模板 ID）
    template_register: str = ""  # 注册验证码（数字模板 ID）
    template_login: str = ""  # 登录验证码（数字模板 ID）


class SysSettings(BaseModel):
    name: str = "领匣"
    email: str = "support@lingxia.com"
    notify: str = ""
    autoDeliver: bool = True
    allowReg: bool = True
    maintain: bool = False
    debugMode: bool = False
    mail: MailSettings = Field(default_factory=MailSettings)


class SiteSettings(BaseModel):
    title: str = "领匣 · 虚拟商品在线售卖"
    keywords: str = "虚拟商品,自动发货"
    desc: str = "虚拟商品一站售卖。付款成功后自动发货，订单内随时查看。"
    notice: str = "欢迎选购。支付成功后将自动发货，内容可在「我的订单」查看。"
    domain: str = "xinx.shop"

    @field_validator("domain")
    @classmethod
    def normalize_domain(cls, value: str) -> str:
        host = (value or "").strip()
        lowered = host.lower()
        for prefix in ("https://", "http://"):
            if lowered.startswith(prefix):
                host = host[len(prefix) :]
                break
        host = host.split("/")[0].strip()
        return host or "xinx.shop"


class SettingsOut(BaseModel):
    sys: SysSettings
    site: SiteSettings


class PublicSettingsOut(BaseModel):
    title: str
    notice: str
    allowReg: bool
    maintain: bool
    name: str
    domain: str = "xinx.shop"
    debugMode: bool = False
    mailEnabled: bool = False


class OrderBatchDeleteIn(BaseModel):
    ids: List[str] = Field(default_factory=list)


class MessageOut(BaseModel):
    message: str


class ResetPasswordOut(BaseModel):
    password: str
    message: str


class CommissionMessageIn(BaseModel):
    body: str = Field(default="", max_length=4000)
    type: str = Field(default="text")


class CommissionMessageOut(BaseModel):
    id: int
    role: str
    type: str
    body: str = ""
    file_name: Optional[str] = None
    file_size: Optional[int] = None
    file_url: Optional[str] = None
    created_at: datetime
    recalled_at: Optional[datetime] = None
    can_recall: bool = False
    order_status: Optional[str] = None


class CommissionMessagesOut(BaseModel):
    messages: List[CommissionMessageOut] = Field(default_factory=list)
    unread: int = 0
    has_more: bool = False
    order_status: Optional[str] = None


class CommissionThreadOut(BaseModel):
    id: str
    user_id: str
    username: str
    product_id: int
    product_name: str
    order_id: Optional[str] = None
    unread_admin: int = 0
    unread_user: int = 0
    last_preview: Optional[str] = None
    last_at: Optional[datetime] = None
    last_kind: Optional[str] = None
    has_deposit: bool = False
    order_status: Optional[str] = None
    word_count: Optional[int] = None
    deposit_amount: Optional[float] = None
    balance_amount: Optional[float] = None
    created_at: datetime
    updated_at: datetime


class CommissionThreadListOut(BaseModel):
    items: List[CommissionThreadOut] = Field(default_factory=list)
    total: int = 0


TokenOut.model_rebuild()
