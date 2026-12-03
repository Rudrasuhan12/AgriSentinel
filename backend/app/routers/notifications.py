import uuid
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import desc, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.dependencies import get_current_user
from app.database import get_db
from app.models.notification import FarmerNotification
from app.models.user import User

router = APIRouter(prefix="/api/notifications", tags=["Farmer Notifications"])


def _serialize_notification(n: FarmerNotification) -> dict:
    return {
        "id": str(n.id),
        "parcel_id": str(n.parcel_id) if n.parcel_id else None,
        "survey_id": str(n.survey_id) if n.survey_id else None,
        "job_id": str(n.job_id) if n.job_id else None,
        "type": n.notification_type.value,
        "notification_type": n.notification_type.value,
        "title": n.title,
        "message": n.message,
        "action_url": n.action_url,
        "is_read": n.is_read,
        "created_at": n.created_at.isoformat(),
    }


async def _get_unread_count(db: AsyncSession, user_id: uuid.UUID) -> int:
    res = await db.execute(
        select(func.count(FarmerNotification.id)).where(
            FarmerNotification.farmer_id == user_id,
            FarmerNotification.is_read == False,  # noqa: E712
        )
    )
    return int(res.scalar() or 0)


@router.get("")
async def list_notifications(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Returns unread count and notifications ordered newest first."""
    stmt = (
        select(FarmerNotification)
        .where(FarmerNotification.farmer_id == current_user.id)
        .order_by(desc(FarmerNotification.created_at))
        .limit(50)
    )
    rows = (await db.execute(stmt)).scalars().all()
    unread_count = await _get_unread_count(db, current_user.id)
    return {
        "unread_count": unread_count,
        "notifications": [_serialize_notification(n) for n in rows],
    }


@router.patch("/{notification_id}/read")
async def mark_notification_read(
    notification_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Marks a single notification as read and returns the updated unread count."""
    stmt = select(FarmerNotification).where(
        FarmerNotification.id == notification_id,
        FarmerNotification.farmer_id == current_user.id,
    )
    notif = (await db.execute(stmt)).scalar_one_or_none()
    if not notif:
        raise HTTPException(status_code=404, detail="Notification not found.")

    if not notif.is_read:
        notif.is_read = True
        await db.commit()
        await db.refresh(notif)

    unread_count = await _get_unread_count(db, current_user.id)
    return {
        "unread_count": unread_count,
        "notification": _serialize_notification(notif),
    }


@router.post("/mark-all-read")
async def mark_all_notifications_read(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Marks all notifications for the current user as read."""
    result = await db.execute(
        update(FarmerNotification)
        .where(
            FarmerNotification.farmer_id == current_user.id,
            FarmerNotification.is_read == False,  # noqa: E712
        )
        .values(is_read=True)
    )
    await db.commit()
    return {
        "updated_count": result.rowcount or 0,
        "unread_count": 0,
    }
