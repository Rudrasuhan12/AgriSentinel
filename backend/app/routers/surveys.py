import uuid
import os
import cv2
import numpy as np
from datetime import datetime, timezone
from typing import List, Optional
from fastapi import APIRouter, Body, Depends, HTTPException, Query, UploadFile, File, Form, status
from pydantic import BaseModel
from sqlalchemy import select, desc, func
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.database import get_db
from app.models.user import User
from app.models.parcel import FarmerParcel
from app.models.survey import UAVSurvey, FlightStatus, SurveyImage, ImageSourceType
from app.schemas.farmer import UAVSurveyResponse
from app.core.dependencies import get_current_user
from app.services.storage_service import storage_service
from app.services.report_automation import mark_schedule_survey_notifications_read

router = APIRouter(tags=["UAV Surveys & Imagery"])

BASE_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
UPLOAD_SURVEY_DIR = os.path.join(BASE_DIR, "uploads", "surveys")
os.makedirs(UPLOAD_SURVEY_DIR, exist_ok=True)


class SurveyCreateBody(BaseModel):
    parcel_id: Optional[uuid.UUID] = None
    scheduled_datetime: Optional[datetime] = None
    scheduled_date: Optional[datetime] = None
    drone_model: str = "AgriSentinel Survey UAV X-4"
    altitude_meters: float = 35.0


def _serialize_survey(s: UAVSurvey, image_count: int = 0) -> UAVSurveyResponse:
    p = s.parcel
    loc = ", ".join(filter(None, [p.village, p.sub_district, p.district])) if p else None
    return UAVSurveyResponse(
        id=str(s.id),
        survey_code=s.survey_code,
        parcel_id=str(s.parcel_id),
        parcel_code=p.parcel_code if p else "UNKNOWN",
        plot_number=p.plot_number if p else None,
        location_summary=loc,
        area_acres=round(float(p.area_acres), 2) if p else None,
        primary_crop=p.primary_crop if p else None,
        scheduled_datetime=s.scheduled_datetime.isoformat(),
        actual_flight_datetime=s.actual_flight_datetime.isoformat() if s.actual_flight_datetime else None,
        altitude_meters=s.altitude_meters,
        front_overlap_percent=s.front_overlap_percent,
        side_overlap_percent=s.side_overlap_percent,
        ground_sampling_distance_cm=s.ground_sampling_distance_cm,
        flight_status=s.flight_status.value,
        status=s.flight_status.value,
        drone_model=s.drone_model,
        job_id=str(s.job_id) if s.job_id else None,
        image_count=image_count,
    )


def _validate_image_quality(file_bytes: bytes) -> tuple[int, int, float, bool, str]:
    """
    Validate image:
    1. Decode image safely
    2. Check resolution >= 300x300
    3. Measure Laplacian variance using downsampled float32 to prevent memory spikes on cloud instances
    """
    nparr = np.frombuffer(file_bytes, np.uint8)
    img = cv2.imdecode(nparr, cv2.IMREAD_COLOR)
    del nparr
    if img is None:
        return 0, 0, 0.0, False, "Corrupted or unsupported image file format."

    h, w = img.shape[:2]
    if h < 300 or w < 300:
        del img
        return w, h, 0.0, False, f"Resolution {w}x{h} px is below minimum threshold (300x300 px)."

    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    del img

    max_dim = max(h, w)
    if max_dim > 1024:
        scale = 1024.0 / max_dim
        small_gray = cv2.resize(gray, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
        del gray
    else:
        small_gray = gray

    blur_score = float(cv2.Laplacian(small_gray, cv2.CV_32F).var())
    del small_gray

    is_valid = blur_score >= 25.0
    reason = "Image meets quality criteria" if is_valid else f"Image is blurry (Laplacian variance {blur_score:.1f} < 25.0)."

    return w, h, blur_score, is_valid, reason


@router.get("/api/surveys", response_model=List[UAVSurveyResponse])
async def list_surveys(
    parcel_id: Optional[uuid.UUID] = None,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """List UAV surveys for the authenticated farmer, optionally filtered by parcel_id."""
    stmt = (
        select(UAVSurvey)
        .join(FarmerParcel, UAVSurvey.parcel_id == FarmerParcel.id)
        .where(FarmerParcel.farmer_id == current_user.id)
        .options(selectinload(UAVSurvey.parcel))
        .order_by(desc(UAVSurvey.scheduled_datetime))
    )
    if parcel_id:
        stmt = stmt.where(UAVSurvey.parcel_id == parcel_id)

    result = await db.execute(stmt)
    surveys = result.scalars().all()

    survey_ids = [s.id for s in surveys]
    counts_map = {}
    if survey_ids:
        stmt_counts = (
            select(SurveyImage.survey_id, func.count(SurveyImage.id))
            .where(SurveyImage.survey_id.in_(survey_ids))
            .group_by(SurveyImage.survey_id)
        )
        res_counts = await db.execute(stmt_counts)
        for s_id, cnt in res_counts.all():
            counts_map[str(s_id)] = cnt

    return [_serialize_survey(s, counts_map.get(str(s.id), 0)) for s in surveys]


@router.post("/api/surveys", response_model=UAVSurveyResponse, status_code=status.HTTP_201_CREATED)
async def create_survey(
    parcel_id: Optional[uuid.UUID] = Query(None),
    scheduled_datetime: Optional[datetime] = Query(None),
    drone_model: str = Query("AgriSentinel Survey UAV X-4"),
    altitude_meters: float = Query(35.0),
    body: Optional[SurveyCreateBody] = Body(None),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Schedule a new UAV survey mission for a specific parcel (supports query params or JSON body)."""
    target_parcel_id = parcel_id or (body.parcel_id if body else None)
    if not target_parcel_id:
        raise HTTPException(status_code=400, detail="parcel_id is required to schedule a UAV survey.")

    stmt = select(FarmerParcel).where(
        FarmerParcel.id == target_parcel_id,
        FarmerParcel.farmer_id == current_user.id
    )
    res = await db.execute(stmt)
    parcel = res.scalar_one_or_none()
    if not parcel:
        raise HTTPException(status_code=404, detail="Parcel not found or unauthorized.")

    flight_time = (
        scheduled_datetime
        or (body.scheduled_datetime if body else None)
        or (body.scheduled_date if body else None)
        or datetime.now(timezone.utc)
    )
    resolved_drone = (body.drone_model if body and body.drone_model else None) or drone_model
    resolved_alt = (body.altitude_meters if body and body.altitude_meters else None) or altitude_meters
    survey_code = f"SRV-OD-{uuid.uuid4().hex[:6].upper()}"

    survey = UAVSurvey(
        parcel_id=target_parcel_id,
        survey_code=survey_code,
        scheduled_datetime=flight_time,
        actual_flight_datetime=None,
        altitude_meters=resolved_alt,
        front_overlap_percent=80.0,
        side_overlap_percent=75.0,
        ground_sampling_distance_cm=1.12,
        flight_status=FlightStatus.SCHEDULED,
        drone_model=resolved_drone,
        pilot_in_command=f"Field UAV Pilot, {parcel.district} Unit"
    )
    db.add(survey)
    await db.commit()
    await db.refresh(survey)
    survey.parcel = parcel

    return _serialize_survey(survey, 0)


@router.get("/api/surveys/{survey_id}", response_model=UAVSurveyResponse)
async def get_survey(
    survey_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """Get single survey details."""
    stmt = (
        select(UAVSurvey)
        .join(FarmerParcel, UAVSurvey.parcel_id == FarmerParcel.id)
        .where(UAVSurvey.id == survey_id, FarmerParcel.farmer_id == current_user.id)
        .options(selectinload(UAVSurvey.parcel))
    )
    res = await db.execute(stmt)
    survey = res.scalar_one_or_none()
    if not survey:
        raise HTTPException(status_code=404, detail="Survey not found.")

    cnt_res = await db.execute(
        select(func.count(SurveyImage.id)).where(SurveyImage.survey_id == survey_id)
    )
    img_count = int(cnt_res.scalar() or 0)
    return _serialize_survey(survey, img_count)


@router.post("/api/images/upload", status_code=status.HTTP_201_CREATED)
async def upload_survey_images(
    survey_id: uuid.UUID = Form(...),
    parcel_id: Optional[uuid.UUID] = Form(None),
    source_type: ImageSourceType = Form(ImageSourceType.USER_UPLOADED),
    files: List[UploadFile] = File(...),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """
    Upload imagery for a field-bound UAV survey mission.
    Validates resolution (>= 300x300), format, and blur score (Laplacian var >= 25.0).
    Updates survey status to IMAGES_UPLOADED and marks any SCHEDULE_SURVEY notification read.
    """
    stmt = (
        select(UAVSurvey)
        .join(FarmerParcel, UAVSurvey.parcel_id == FarmerParcel.id)
        .where(UAVSurvey.id == survey_id, FarmerParcel.farmer_id == current_user.id)
    )
    if parcel_id:
        stmt = stmt.where(UAVSurvey.parcel_id == parcel_id)

    res = await db.execute(stmt)
    survey = res.scalar_one_or_none()
    if not survey:
        raise HTTPException(status_code=404, detail="UAV Survey not found or unauthorized.")

    survey_target_dir = os.path.join(UPLOAD_SURVEY_DIR, str(survey_id))
    os.makedirs(survey_target_dir, exist_ok=True)

    results = []
    for f in files:
        contents = await f.read()
        file_size = float(len(contents))
        w, h, blur_score, is_valid, msg = _validate_image_quality(contents)

        raw_filename = f.filename or "image.jpg"
        safe_name = f"{uuid.uuid4().hex[:8]}_{raw_filename.replace(' ', '_')}"
        file_path = os.path.join(survey_target_dir, safe_name)
        with open(file_path, "wb") as out_file:
            out_file.write(contents)
        del contents

        remote_key = f"surveys/{survey_id}/{safe_name}"
        try:
            file_url = storage_service.upload_file(file_path, remote_key)
        except Exception:
            file_url = f"/uploads/surveys/{survey_id}/{safe_name}"

        img_record = SurveyImage(
            survey_id=survey_id,
            filename=raw_filename,
            file_path=file_path,
            file_url=file_url,
            source_type=source_type,
            resolution_width=float(w),
            resolution_height=float(h),
            blur_score=blur_score,
            is_valid=is_valid,
            file_size_bytes=file_size
        )
        db.add(img_record)

        results.append({
            "filename": f.filename,
            "width": w,
            "height": h,
            "blur_score": round(blur_score, 2),
            "is_valid": is_valid,
            "validation_message": msg,
            "source_type": source_type.value,
            "url": file_url
        })

    if survey.flight_status in (FlightStatus.SCHEDULED, FlightStatus.FAILED):
        survey.flight_status = FlightStatus.IMAGES_UPLOADED
        survey.actual_flight_datetime = datetime.now(timezone.utc)

    await mark_schedule_survey_notifications_read(db, survey.parcel_id)
    await db.commit()

    return {
        "survey_id": str(survey_id),
        "parcel_id": str(survey.parcel_id),
        "flight_status": survey.flight_status.value,
        "total_uploaded": len(files),
        "valid_images": sum(1 for r in results if r["is_valid"]),
        "images": results
    }


@router.get("/api/surveys/{survey_id}/images")
async def list_survey_images(
    survey_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """List images for a specific survey mission."""
    stmt = (
        select(SurveyImage)
        .join(UAVSurvey, SurveyImage.survey_id == UAVSurvey.id)
        .join(FarmerParcel, UAVSurvey.parcel_id == FarmerParcel.id)
        .where(SurveyImage.survey_id == survey_id, FarmerParcel.farmer_id == current_user.id)
        .order_by(SurveyImage.created_at)
    )
    res = await db.execute(stmt)
    images = res.scalars().all()

    return [
        {
            "id": str(img.id),
            "filename": img.filename,
            "file_url": img.file_url,
            "source_type": img.source_type.value,
            "width": img.resolution_width,
            "height": img.resolution_height,
            "blur_score": round(img.blur_score, 2),
            "is_valid": img.is_valid,
            "created_at": img.created_at.isoformat()
        }
        for img in images
    ]
