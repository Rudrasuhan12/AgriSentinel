import pytest
from sqlalchemy import text
from sqlalchemy.pool import NullPool
from sqlalchemy.ext.asyncio import create_async_engine, async_sessionmaker, AsyncSession
from httpx import AsyncClient, ASGITransport

from app.main import app
from app.config import settings
from app.database import get_db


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


async def _get_farmer_headers(client: AsyncClient) -> dict:
    login_res = await client.post(
        "/api/auth/login",
        json={"identifier": "farmer@agrisentinel.local", "password": "FarmerPass@2026"},
    )
    assert login_res.status_code == 200, f"Farmer login failed: {login_res.text}"
    token = login_res.json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


@pytest.mark.asyncio
async def test_gps_lookup_unseeded_reverse_geocode_fallback():
    """Unseeded coordinate falls back to reverse_geocode and skips Ward labels."""
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        headers = await _get_farmer_headers(client)
        res = await client.get(
            "/api/cadastral/by-gps",
            params={"lat": 20.2758, "lon": 85.7766},
            headers=headers,
        )
        assert res.status_code == 200, res.text
        data = res.json()

        assert data["matched"] is False
        assert data["snapped"] is False
        assert data["source"] == "reverse_geocode"
        assert data["district"] == "Khordha"
        assert data["tahasil"] == "Bhubaneswar"
        assert data["mouza"] == "Khandagiri"
        assert data["boundary_geojson"] is None
        assert "tap 4 corner points" in (data["message"] or "").lower()


@pytest.mark.asyncio
async def test_by_gps_4point_save_without_khata_plot_and_re_lookup_and_10m_snap():
    """
    End-to-end dynamic workflow with zero seed data:
    1. /api/cadastral/by-gps at an unseeded location returns matched=false + Nominatim admin hierarchy.
    2. Farmer taps 4 corner points on the map and saves via POST /api/farmer/parcels WITHOUT Khata/Plot numbers.
    3. Backend auto-generates GPS-<hex> identifiers and stores the MultiPolygon in PostGIS.
    4. Subsequent GET /api/cadastral/by-gps inside the saved 4-point polygon returns matched=true with all saved details.
    5. A point ~6.7m outside the saved polygon's north edge snaps via 10m ST_DWithin fallback (snapped=true).
    """
    test_lat, test_lon = 20.3125, 85.8355
    saved_parcel_id = None
    saved_plot_no = None

    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            headers = await _get_farmer_headers(client)

            # 1. Confirm location is initially unseeded -> reverse_geocode fallback
            pre_res = await client.get(
                "/api/cadastral/by-gps",
                params={"lat": test_lat, "lon": test_lon},
                headers=headers,
            )
            assert pre_res.status_code == 200, pre_res.text
            pre_data = pre_res.json()
            assert pre_data["matched"] is False
            assert pre_data["district"] is not None

            # 2. Save 4-point quadrilateral around (test_lat, test_lon) WITHOUT khata_number or plot_number
            ring = [
                [85.8350, 20.3130],
                [85.8360, 20.3130],
                [85.8360, 20.3120],
                [85.8350, 20.3120],
                [85.8350, 20.3130],
            ]
            save_res = await client.post(
                "/api/farmer/parcels",
                headers=headers,
                json={
                    "state": "Odisha",
                    "district": pre_data["district"] or "Khordha",
                    "sub_district": pre_data["tahasil"] or "Bhubaneswar",
                    "village": pre_data["mouza"] or "Patia",
                    "primary_crop": "Paddy (Pooja CR-1018)",
                    "area_acres": 2.86,
                    "geojson_geometry": {
                        "type": "Polygon",
                        "coordinates": [ring],
                    },
                },
            )
            assert save_res.status_code == 201, save_res.text
            saved = save_res.json()
            saved_parcel_id = saved["id"]
            saved_plot_no = saved["plot_number"]
            assert saved["khata_number"].startswith("GPS-")
            assert saved["plot_number"].startswith("GPS-")
            assert len(saved["plot_number"]) == 12
            assert saved["area_acres"] > 0

            # 3. Re-query /api/cadastral/by-gps inside the newly saved 4-point polygon
            post_res = await client.get(
                "/api/cadastral/by-gps",
                params={"lat": test_lat, "lon": test_lon},
                headers=headers,
            )
            assert post_res.status_code == 200, post_res.text
            post_data = post_res.json()
            assert post_data["matched"] is True
            assert post_data["snapped"] is False
            assert post_data["source"] == "postgis_cadastral"
            assert post_data["district"] == saved["district"]
            assert post_data["tahasil"] == saved["sub_district"]
            assert post_data["mouza"] == saved["village"]
            assert post_data["khata_no"] == saved["khata_number"]
            assert post_data["plot_no"] == saved["plot_number"]
            assert post_data["crop_variety"] == "Paddy (Pooja CR-1018)"
            assert post_data["area_acres"] == pytest.approx(saved["area_acres"], rel=1e-2)
            assert post_data["boundary_geojson"] is not None

            # 4. Query ~6.7m outside north boundary (20.3130 + 0.00006) -> 10m ST_DWithin snap
            snap_res = await client.get(
                "/api/cadastral/by-gps",
                params={"lat": 20.31306, "lon": 85.8355},
                headers=headers,
            )
            assert snap_res.status_code == 200, snap_res.text
            snap_data = snap_res.json()
            assert snap_data["matched"] is True
            assert snap_data["snapped"] is True
            assert snap_data["plot_no"] == saved["plot_number"]
    finally:
        # Clean up temporary test records from Neon DB
        async with TestSessionLocal() as session:
            if saved_plot_no:
                await session.execute(
                    text("DELETE FROM cadastral_parcels WHERE plot_number = :p"),
                    {"p": saved_plot_no},
                )
            if saved_parcel_id:
                await session.execute(
                    text("DELETE FROM farmer_parcels WHERE id = CAST(:pid AS uuid)"),
                    {"pid": saved_parcel_id},
                )
            await session.commit()


@pytest.mark.asyncio
async def test_search_place_endpoint():
    """Verify forward geocoding place search helper returns Odisha candidates."""
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        headers = await _get_farmer_headers(client)
        res = await client.get(
            "/api/cadastral/search-place",
            params={"q": "Bhubaneswar"},
            headers=headers,
        )
        assert res.status_code == 200, res.text
        results = res.json()
        assert isinstance(results, list)
        assert len(results) >= 1
        assert "lat" in results[0] and "lon" in results[0]
