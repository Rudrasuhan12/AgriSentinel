from __future__ import annotations

import hashlib
import logging
import uuid
from datetime import datetime, timezone
from typing import Optional

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.certificate import CertificateStatus, YieldCertificate
from app.models.notification import FarmerNotification, NotificationType
from app.models.parcel import FarmerParcel
from app.models.reconstruction import HeapReconstruction, ReconstructionJobStatus
from app.models.report import FieldReport
from app.models.survey import FlightStatus, UAVSurvey

logger = logging.getLogger("agrisentinel.report_automation")


async def mark_schedule_survey_notifications_read(
    session: AsyncSession,
    parcel_id: Optional[uuid.UUID],
) -> None:
    """Marks open SCHEDULE_SURVEY notifications for a parcel as read once imagery/jobs progress."""
    if not parcel_id:
        return
    await session.execute(
        update(FarmerNotification)
        .where(
            FarmerNotification.parcel_id == parcel_id,
            FarmerNotification.notification_type == NotificationType.SCHEDULE_SURVEY,
            FarmerNotification.is_read == False,  # noqa: E712
        )
        .values(is_read=True)
    )


async def sync_survey_status_on_failure(
    session: AsyncSession,
    recon: HeapReconstruction,
) -> None:
    """Marks linked UAVSurvey as FAILED when a reconstruction job fails."""
    if not recon.survey_id:
        return
    res = await session.execute(select(UAVSurvey).where(UAVSurvey.id == recon.survey_id))
    survey = res.scalar_one_or_none()
    if survey:
        survey.flight_status = FlightStatus.FAILED
        survey.job_id = recon.id


async def finalize_reconstruction_and_generate_report(
    session: AsyncSession,
    recon: HeapReconstruction,
) -> Optional[FieldReport]:
    """
    Idempotent closed-loop completion handler:
    When a parcel-linked reconstruction job completes with valid scaled volume:
      1. Updates UAVSurvey.status = COMPLETED and links survey.job_id = recon.id.
      2. Generates/updates a FieldReport combining PostGIS parcel metadata & 3D heap metrics.
      3. Issues/syncs YieldCertificate for legacy PDF downloads.
      4. Emits a REPORT_READY notification deep-linking to /reports?reportId=<report.id>.
    """
    completed_statuses = {
        ReconstructionJobStatus.COMPLETED,
        ReconstructionJobStatus.COMPLETED_VERIFIED,
        ReconstructionJobStatus.COMPLETED_SCALED,
    }
    if recon.job_status not in completed_statuses:
        return None
    if recon.volume_cubic_meters is None or float(recon.volume_cubic_meters) <= 0.0:
        return None

    # Resolve linked survey and parcel
    survey: Optional[UAVSurvey] = None
    if recon.survey_id:
        s_res = await session.execute(select(UAVSurvey).where(UAVSurvey.id == recon.survey_id))
        survey = s_res.scalar_one_or_none()

    resolved_parcel_id = recon.parcel_id or (survey.parcel_id if survey else None)
    if not resolved_parcel_id:
        logger.warning("Reconstruction %s has no linked parcel_id; skipping FieldReport automation.", recon.id)
        return None

    if recon.parcel_id is None:
        recon.parcel_id = resolved_parcel_id

    p_res = await session.execute(select(FarmerParcel).where(FarmerParcel.id == resolved_parcel_id))
    parcel = p_res.scalar_one_or_none()
    if not parcel:
        logger.warning("Parcel %s not found for reconstruction %s.", resolved_parcel_id, recon.id)
        return None

    # 1. Update UAVSurvey status -> COMPLETED
    if survey:
        survey.flight_status = FlightStatus.COMPLETED
        survey.job_id = recon.id
        if not survey.actual_flight_datetime:
            survey.actual_flight_datetime = datetime.now(timezone.utc)

    # Mark any outstanding SCHEDULE_SURVEY notification read
    await mark_schedule_survey_notifications_read(session, parcel.id)

    # 2. Compute yield metrics
    vol_m3 = round(float(recon.volume_cubic_meters), 2)
    density = float(recon.bulk_density_kg_per_m3 or 578.0)
    if recon.estimated_mass_quintals is not None and float(recon.estimated_mass_quintals) > 0:
        yield_qtl = round(float(recon.estimated_mass_quintals), 2)
    else:
        yield_qtl = round((vol_m3 * density) / 100.0, 2)
        recon.estimated_mass_quintals = yield_qtl

    scale_residual = (
        round(float(recon.scale_validation_residual_percent), 2)
        if recon.scale_validation_residual_percent is not None
        else None
    )
    mesh_url = recon.mesh_scaled_glb_url or recon.mesh_glb_url
    location_summary = ", ".join(
        part for part in [parcel.village, parcel.sub_district, parcel.district, parcel.state] if part
    )

    # 3. Check if FieldReport already exists for this reconstruction job (idempotency)
    existing_res = await session.execute(
        select(FieldReport).where(FieldReport.job_id == recon.id)
    )
    existing_report = existing_res.scalar_one_or_none()

    if existing_report:
        existing_report.heap_volume_m3 = vol_m3
        existing_report.estimated_yield_quintals = yield_qtl
        existing_report.scale_residual_pct = scale_residual
        existing_report.mesh_url = mesh_url
        existing_report.generated_at = datetime.now(timezone.utc)
        await session.flush()
        return existing_report

    # Generate sequential report code: RPT-<parcel_code>-001
    cnt_res = await session.execute(
        select(func.count(FieldReport.id)).where(FieldReport.parcel_id == parcel.id)
    )
    seq = int(cnt_res.scalar() or 0) + 1
    report_code = f"RPT-{parcel.parcel_code}-{seq:03d}"

    now_utc = datetime.now(timezone.utc)
    raw_hash = (
        f"{report_code}:{parcel.parcel_code}:{parcel.plot_number}:"
        f"{vol_m3}:{yield_qtl}:{now_utc.isoformat()}"
    )
    verification_hash = hashlib.sha256(raw_hash.encode()).hexdigest()

    report = FieldReport(
        farmer_id=parcel.farmer_id,
        report_code=report_code,
        parcel_id=parcel.id,
        survey_id=survey.id if survey else None,
        job_id=recon.id,
        plot_no=parcel.plot_number,
        khata_no=parcel.khata_number,
        location_summary=location_summary,
        recorded_area_acres=round(float(parcel.area_acres), 2),
        crop_variety=parcel.primary_crop or "Paddy (Swarna MTU)",
        heap_volume_m3=vol_m3,
        estimated_yield_quintals=yield_qtl,
        scale_residual_pct=scale_residual,
        mesh_url=mesh_url,
        verification_hash=verification_hash,
        generated_at=now_utc,
    )
    session.add(report)
    await session.flush()

    # 4. Sync YieldCertificate for legacy PDF download compatibility
    cert_res = await session.execute(
        select(YieldCertificate).where(YieldCertificate.reconstruction_id == recon.id)
    )
    if not cert_res.scalar_one_or_none():
        cert_number = f"CRT-OD-{now_utc.year}-{uuid.uuid4().hex[:6].upper()}"
        cert_hash = hashlib.sha256(f"{cert_number}:{raw_hash}".encode()).hexdigest()
        cert = YieldCertificate(
            farmer_id=parcel.farmer_id,
            parcel_id=parcel.id,
            reconstruction_id=recon.id,
            certificate_number=cert_number,
            season="Kharif 2026",
            crop_variety=parcel.primary_crop or "Paddy (Swarna MTU)",
            verified_yield_quintals=yield_qtl,
            issuing_authority="AgriSentinel Technical Assessment System",
            authorized_signatory="AgriSentinel Automated Engine",
            status=CertificateStatus.ISSUED,
            verification_hash=cert_hash,
            issue_date=now_utc,
        )
        session.add(cert)

    # 5. Create REPORT_READY notification deep-linking to /reports?reportId=<report.id>
    notif = FarmerNotification(
        farmer_id=parcel.farmer_id,
        parcel_id=parcel.id,
        survey_id=survey.id if survey else None,
        job_id=recon.id,
        notification_type=NotificationType.REPORT_READY,
        title="Volumetric Yield Report Generated",
        message=(
            f"3D reconstruction complete for {parcel.plot_number}: "
            f"{vol_m3:.2f} m³ ({yield_qtl:.2f} qtl). View report."
        ),
        action_url=f"/reports?reportId={report.id}",
        is_read=False,
        created_at=now_utc,
    )
    session.add(notif)
    await session.flush()

    logger.info(
        "Generated FieldReport %s & REPORT_READY notification for parcel %s (%.2f m³, %.2f qtl).",
        report.report_code,
        parcel.parcel_code,
        vol_m3,
        yield_qtl,
    )
    return report
