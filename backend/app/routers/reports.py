import uuid
from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.dependencies import get_current_user
from app.database import get_db
from app.models.report import FieldReport
from app.models.user import User, UserRole

router = APIRouter(prefix="/api/reports", tags=["Field Volumetric Yield Reports"])


def _serialize_report(r: FieldReport) -> dict:
    parcel_code = r.parcel.parcel_code if r.parcel else None
    survey_code = r.survey.survey_code if r.survey else None
    yield_q_per_acre = (
        round(float(r.estimated_yield_quintals) / float(r.recorded_area_acres), 2)
        if r.recorded_area_acres and float(r.recorded_area_acres) > 0
        else None
    )
    return {
        "id": str(r.id),
        "report_code": r.report_code,
        "parcel_id": str(r.parcel_id),
        "parcel_code": parcel_code,
        "survey_id": str(r.survey_id) if r.survey_id else None,
        "survey_code": survey_code,
        "job_id": str(r.job_id) if r.job_id else None,
        "plot_no": r.plot_no,
        "khata_no": r.khata_no,
        "location_summary": r.location_summary,
        "recorded_area_acres": round(float(r.recorded_area_acres), 2),
        "crop_variety": r.crop_variety,
        "heap_volume_m3": round(float(r.heap_volume_m3), 2),
        "estimated_yield_quintals": round(float(r.estimated_yield_quintals), 2),
        "yield_quintals_per_acre": yield_q_per_acre,
        "scale_residual_pct": round(float(r.scale_residual_pct), 2) if r.scale_residual_pct is not None else None,
        "mesh_url": r.mesh_url,
        "verification_hash": r.verification_hash,
        "generated_at": r.generated_at.isoformat(),
    }


@router.get("")
async def list_field_reports(
    parcel_id: Optional[uuid.UUID] = Query(None, description="Optional filter by parcel UUID"),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Returns all structured FieldReport yield records for the farmer (or all if official/admin)."""
    stmt = (
        select(FieldReport)
        .options(selectinload(FieldReport.parcel), selectinload(FieldReport.survey))
        .order_by(desc(FieldReport.generated_at))
    )
    if current_user.role == UserRole.FARMER:
        stmt = stmt.where(FieldReport.farmer_id == current_user.id)
    if parcel_id:
        stmt = stmt.where(FieldReport.parcel_id == parcel_id)

    reports = (await db.execute(stmt)).scalars().all()
    return [_serialize_report(r) for r in reports]


@router.get("/{report_id}")
async def get_field_report(
    report_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Returns full structured report details for a single FieldReport."""
    stmt = (
        select(FieldReport)
        .options(selectinload(FieldReport.parcel), selectinload(FieldReport.survey))
        .where(FieldReport.id == report_id)
    )
    if current_user.role == UserRole.FARMER:
        stmt = stmt.where(FieldReport.farmer_id == current_user.id)

    report = (await db.execute(stmt)).scalar_one_or_none()
    if not report:
        raise HTTPException(status_code=404, detail="Field report not found or access denied.")
    return _serialize_report(report)
