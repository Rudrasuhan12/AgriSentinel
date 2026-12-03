import io
import shutil
import uuid
from pathlib import Path
import pytest
from PIL import Image, ImageDraw
from sqlalchemy import select, text
from sqlalchemy.pool import NullPool
from sqlalchemy.ext.asyncio import create_async_engine, async_sessionmaker, AsyncSession
from httpx import AsyncClient, ASGITransport

from app.main import app
from app.config import settings
from app.database import get_db
from app.models.parcel import FarmerParcel
from app.models.survey import UAVSurvey, FlightStatus
from app.models.reconstruction import HeapReconstruction, ReconstructionJobStatus
from app.services.report_automation import finalize_reconstruction_and_generate_report


def _build_test_db_url() -> str:
    url = (settings.DATABASE_URL or "").strip().strip("'\"")
    if url.startswith("postgresql://"):
        url = url.replace("postgresql://", "postgresql+asyncpg://", 1)
    if "sslmode=require" in url:
        url = url.replace("sslmode=require", "ssl=require")
    url = (
        url.replace("&channel_binding=require", "")
        .replace("channel_binding=require&", "")
        .replace("channel_binding=require", "")
    )
    return url


test_engine = create_async_engine(_build_test_db_url(), poolclass=NullPool)
TestSessionLocal = async_sessionmaker(bind=test_engine, class_=AsyncSession, expire_on_commit=False)


async def override_get_db():
    async with TestSessionLocal() as session:
        yield session


@pytest.fixture(autouse=True)
def _override_db():
    prev = app.dependency_overrides.get(get_db)
    app.dependency_overrides[get_db] = override_get_db
    yield
    if prev is not None:
        app.dependency_overrides[get_db] = prev
    else:
        app.dependency_overrides.pop(get_db, None)


def _make_sample_jpeg_bytes(seed: int = 1) -> bytes:
    """Generates a sharp 640x480 textured image so sharpness/resolution checks pass."""
    img = Image.new("RGB", (640, 480), color=(210, 185, 130))
    draw = ImageDraw.Draw(img)
    for x in range(20, 620, 32):
        for y in range(20, 460, 32):
            tone = (x * 7 + y * 13 + seed * 29) % 140
            draw.rectangle([x, y, x + 20, y + 20], fill=(120 + tone % 90, 95 + tone % 60, 50))
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=90)
    return buf.getvalue()


async def _get_farmer_headers(client: AsyncClient) -> dict:
    login_res = await client.post(
        "/api/auth/login",
        json={"identifier": "farmer@agrisentinel.local", "password": "FarmerPass@2026"},
    )
    assert login_res.status_code == 200, f"Farmer login failed: {login_res.text}"
    token = login_res.json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


@pytest.mark.asyncio
async def test_closed_loop_parcel_survey_report_notifications():
    """
    End-to-end closed-loop workflow verification:
      1. Register parcel -> emits SCHEDULE_SURVEY notification deep-linking /uav-surveys?parcelId=<id>.
      2. Schedule UAV survey via POST /api/surveys -> status SCHEDULED; filterable via GET /api/surveys?parcel_id=...
      3. Upload survey images -> sets status IMAGES_UPLOADED & marks SCHEDULE_SURVEY notification read.
      4. Complete linked HeapReconstruction -> finalize_reconstruction_and_generate_report sets survey COMPLETED,
         creates FieldReport readable via GET /api/reports & GET /api/reports/{id}, and emits unread REPORT_READY
         notification deep-linking /reports?reportId=<report.id>.
      5. PATCH /api/notifications/{id}/read & POST /api/notifications/mark-all-read update unread count cleanly.
    """
    parcel_id = None
    plot_no = f"TEST-PLOT-{uuid.uuid4().hex[:6].upper()}"
    survey_id = None
    recon_id = None
    report_id = None

    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            headers = await _get_farmer_headers(client)

            # 1. Register Parcel
            ring = [
                [85.8100, 20.2900],
                [85.8110, 20.2900],
                [85.8110, 20.2890],
                [85.8100, 20.2890],
                [85.8100, 20.2900],
            ]
            p_res = await client.post(
                "/api/farmer/parcels",
                headers=headers,
                json={
                    "state": "Odisha",
                    "district": "Cuttack",
                    "sub_district": "Baranga",
                    "village": "Mundali",
                    "khata_number": "299/TEST",
                    "plot_number": plot_no,
                    "primary_crop": "Paddy (Swarna MTU-7029)",
                    "area_acres": 2.45,
                    "geojson_geometry": {"type": "Polygon", "coordinates": [ring]},
                },
            )
            assert p_res.status_code == 201, p_res.text
            parcel = p_res.json()
            parcel_id = parcel["id"]

            # 2. Verify SCHEDULE_SURVEY notification emitted
            n_res = await client.get("/api/notifications", headers=headers)
            assert n_res.status_code == 200, n_res.text
            n_data = n_res.json()
            assert n_data["unread_count"] >= 1
            sched_notif = next(
                (n for n in n_data["notifications"] if n["parcel_id"] == parcel_id and n["type"] == "SCHEDULE_SURVEY"),
                None,
            )
            assert sched_notif is not None, f"Missing SCHEDULE_SURVEY notification: {n_data}"
            assert sched_notif["is_read"] is False
            assert sched_notif["action_url"] == f"/uav-surveys?parcelId={parcel_id}"

            # 3. Schedule UAV survey via POST /api/surveys
            s_res = await client.post(
                "/api/surveys",
                headers=headers,
                json={"parcel_id": parcel_id},
            )
            assert s_res.status_code == 201, s_res.text
            survey = s_res.json()
            survey_id = survey["id"]
            assert survey["parcel_id"] == parcel_id
            assert survey["flight_status"] == "SCHEDULED"

            list_s_res = await client.get("/api/surveys", params={"parcel_id": parcel_id}, headers=headers)
            assert list_s_res.status_code == 200, list_s_res.text
            assert any(s["id"] == survey_id for s in list_s_res.json())

            # 4. Upload survey images -> marks IMAGES_UPLOADED & marks SCHEDULE_SURVEY notification read
            img_res = await client.post(
                "/api/images/upload",
                headers=headers,
                data={"survey_id": survey_id, "parcel_id": parcel_id, "source_type": "UAV captured"},
                files=[
                    ("files", ("heap_01.jpg", _make_sample_jpeg_bytes(1), "image/jpeg")),
                    ("files", ("heap_02.jpg", _make_sample_jpeg_bytes(2), "image/jpeg")),
                ],
            )
            assert img_res.status_code in (200, 201), img_res.text

            s_after_upload = await client.get("/api/surveys", params={"parcel_id": parcel_id}, headers=headers)
            assert s_after_upload.status_code == 200
            matched_srv = next(s for s in s_after_upload.json() if s["id"] == survey_id)
            assert matched_srv["flight_status"] == "IMAGES_UPLOADED"
            assert matched_srv["image_count"] >= 2

            n_after_upload = (await client.get("/api/notifications", headers=headers)).json()
            sched_after = next(n for n in n_after_upload["notifications"] if n["id"] == sched_notif["id"])
            assert sched_after["is_read"] is True

            # 5. Simulate worker completion of parcel- & survey-linked reconstruction job
            async with TestSessionLocal() as session:
                parcel_row = (
                    await session.execute(select(FarmerParcel).where(FarmerParcel.id == uuid.UUID(parcel_id)))
                ).scalar_one()
                survey_row = (
                    await session.execute(select(UAVSurvey).where(UAVSurvey.id == uuid.UUID(survey_id)))
                ).scalar_one()

                recon = HeapReconstruction(
                    survey_id=survey_row.id,
                    parcel_id=parcel_row.id,
                    job_status=ReconstructionJobStatus.COMPLETED_VERIFIED,
                    scale_recovered=True,
                    scale_status="SCALED",
                    volume_cubic_meters=14.85,
                    estimated_mass_quintals=92.07,
                    scale_validation_residual_percent=1.18,
                    mesh_scaled_glb_url=f"/uploads/surveys/{survey_row.id}/mesh_scaled.glb",
                    dense_points_scaled_ply_url=f"/uploads/surveys/{survey_row.id}/dense_scaled.ply",
                )
                session.add(recon)
                await session.flush()
                recon_id = str(recon.id)

                report = await finalize_reconstruction_and_generate_report(session, recon)
                assert report is not None
                report_id = str(report.id)
                await session.commit()

                await session.refresh(survey_row)
                assert survey_row.flight_status == FlightStatus.COMPLETED
                assert str(survey_row.job_id) == recon_id

            # 6. Verify Reports API + REPORT_READY notification + mark read APIs
            r_list = await client.get("/api/reports", params={"parcel_id": parcel_id}, headers=headers)
            assert r_list.status_code == 200, r_list.text
            reports = r_list.json()
            assert len(reports) == 1
            rpt = reports[0]
            assert rpt["id"] == report_id
            assert rpt["plot_no"] == plot_no
            assert rpt["khata_no"] == "299/TEST"
            assert rpt["heap_volume_m3"] == pytest.approx(14.85, rel=1e-2)
            assert rpt["estimated_yield_quintals"] == pytest.approx(92.07, rel=1e-2)
            assert rpt["scale_residual_pct"] == pytest.approx(1.18, rel=1e-2)
            assert "Mundali" in rpt["location_summary"]

            r_single = await client.get(f"/api/reports/{report_id}", headers=headers)
            assert r_single.status_code == 200, r_single.text
            assert r_single.json()["report_code"] == rpt["report_code"]

            n_final = (await client.get("/api/notifications", headers=headers)).json()
            ready_notif = next(
                (n for n in n_final["notifications"] if n["parcel_id"] == parcel_id and n["type"] == "REPORT_READY"),
                None,
            )
            assert ready_notif is not None, f"Missing REPORT_READY notification: {n_final}"
            assert ready_notif["is_read"] is False
            assert ready_notif["action_url"] == f"/reports?reportId={report_id}"
            assert plot_no in ready_notif["message"]

            patch_res = await client.patch(f"/api/notifications/{ready_notif['id']}/read", headers=headers)
            assert patch_res.status_code == 200, patch_res.text
            assert patch_res.json()["notification"]["is_read"] is True

            mark_all_res = await client.post("/api/notifications/mark-all-read", headers=headers)
            assert mark_all_res.status_code == 200, mark_all_res.text
            assert mark_all_res.json()["unread_count"] == 0

            # 7. Delete Parcel via API -> verifies cascaded deletion + cadastral_parcels & upload dir cleanup
            del_res = await client.delete(f"/api/farmer/parcels/{parcel_id}", headers=headers)
            assert del_res.status_code == 200, del_res.text
            del_data = del_res.json()
            assert del_data["deleted"] is True
            assert del_data["parcel_id"] == parcel_id
            assert del_data["removed_surveys"] >= 1

            parcels_after = (await client.get("/api/farmer/parcels", headers=headers)).json()
            assert all(p["id"] != parcel_id for p in parcels_after)

            reports_after = (await client.get("/api/reports", params={"parcel_id": parcel_id}, headers=headers)).json()
            assert reports_after == []

            surveys_after = (await client.get("/api/surveys", params={"parcel_id": parcel_id}, headers=headers)).json()
            assert surveys_after == []

            upload_dir = Path("C:/Users/rudra/Agrisentinnel/backend/uploads/surveys") / survey_id
            assert not upload_dir.exists()
            parcel_id = None
    finally:
        if survey_id:
            upload_dir = Path("C:/Users/rudra/Agrisentinnel/backend/uploads/surveys") / survey_id
            if upload_dir.exists():
                shutil.rmtree(upload_dir, ignore_errors=True)
        async with TestSessionLocal() as session:
            if parcel_id:
                await session.execute(
                    text("DELETE FROM cadastral_parcels WHERE plot_number = :p"),
                    {"p": plot_no},
                )
                await session.execute(
                    text("DELETE FROM farmer_parcels WHERE id = CAST(:pid AS uuid)"),
                    {"pid": parcel_id},
                )
            await session.commit()
