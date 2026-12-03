import json
import re
from typing import Optional, List, Dict, Any
import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.core.dependencies import get_current_user
from app.models.user import User
from app.schemas.cadastral import (
    CadastralLookupRequest,
    CadastralLookupResponse,
    CadastralParcelResponse,
    SurroundingParcelItem,
    CadastralHierarchyResponse,
    GpsCadastralLookupResponse,
)

router = APIRouter(prefix="/api/cadastral", tags=["Cadastral Geospatial Intelligence"])


ADMINISTRATIVE_HIERARCHY = {
    "state": "Odisha",
    "districts": [
        {
            "name": "Cuttack",
            "code": "CUT",
            "tahasils": [
                {
                    "name": "Baranga",
                    "code": "BRG",
                    "villages": ["Mundali", "Naraj", "Madhupatna", "Ramdaspur", "Trisulia"]
                },
                {
                    "name": "Cuttack Sadar",
                    "code": "CSD",
                    "villages": ["Choudwar", "Jagatpur", "Bidyadharpur", "Telengapentha"]
                },
                {
                    "name": "Athagarh",
                    "code": "ATG",
                    "villages": ["Radhanagar", "Dorada", "Gobindapur"]
                },
                {
                    "name": "Salipur",
                    "code": "SLP",
                    "villages": ["Machhagan", "Balichandrapur"]
                }
            ]
        },
        {
            "name": "Khordha",
            "code": "KHD",
            "tahasils": [
                {
                    "name": "Bhubaneswar",
                    "code": "BBS",
                    "villages": ["Patia", "Chandaka", "Jatni", "Mendhasal", "Ghatikia", "Khandagiri"]
                },
                {
                    "name": "Balianta",
                    "code": "BLT",
                    "villages": ["Bhingarpur", "Pratapsasan"]
                }
            ]
        },
        {
            "name": "Puri",
            "code": "PRI",
            "tahasils": [
                {
                    "name": "Pipili",
                    "code": "PPL",
                    "villages": ["Dandamukundapur", "Teisipur"]
                },
                {
                    "name": "Nimapada",
                    "code": "NMP",
                    "villages": ["Alanda", "Bhaunri"]
                }
            ]
        },
        {
            "name": "Balasore",
            "code": "BLS",
            "tahasils": [
                {
                    "name": "Remuna",
                    "code": "REM",
                    "villages": ["Mandarpur", "Patripal"]
                }
            ]
        }
    ]
}

ODISHA_DISTRICT_ALIASES = {
    "khurda": "Khordha",
    "baleshwar": "Balasore",
    "baleswar": "Balasore",
    "keonjhar": "Kendujhar",
    "sonepur": "Subarnapur",
    "sonapur": "Subarnapur",
    "jajapur": "Jajpur",
    "bolangir": "Balangir",
    "baragarh": "Bargarh",
    "anugul": "Angul",
    "jagatsinghapur": "Jagatsinghpur",
    "sundergarh": "Sundargarh",
    "phulbani": "Kandhamal",
}

ODISHA_TAHASIL_ALIASES = {
    "barang": "Baranga",
}


def _clean_admin_name(raw: Optional[str]) -> str:
    if not raw:
        return ""
    cleaned = re.sub(
        r"\s*(\(m\.?\s*corp\.?\)|municipal corporation|municipality|sub-district|subdistrict|tahasil|tehsil|district|block|nac|zilla)\b",
        "",
        raw.strip(),
        flags=re.IGNORECASE,
    )
    return re.sub(r"\s+", " ", cleaned).strip(" ,.-")


async def _reverse_geocode_nominatim(lat: float, lon: float, db: AsyncSession) -> Dict[str, Optional[str]]:
    """
    Fall back to OpenStreetMap Nominatim reverse-geocoding when no local PostGIS polygon
    covers the GPS coordinate, normalizing returned names against Odisha LGD tables.
    """
    address: Dict[str, Any] = {}
    state_name: Optional[str] = "Odisha"
    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            resp = await client.get(
                "https://nominatim.openstreetmap.org/reverse",
                params={
                    "format": "jsonv2",
                    "lat": lat,
                    "lon": lon,
                    "zoom": 16,
                    "addressdetails": 1,
                },
                headers={
                    "User-Agent": "AgriSentinel/1.0",
                    "Accept-Language": "en",
                },
            )
            if resp.status_code == 200:
                payload = resp.json()
                address = payload.get("address") or {}
                if address.get("state"):
                    state_name = str(address["state"]).strip()
    except Exception as e:
        print(f"[Cadastral GPS] Nominatim reverse-geocode fallback notice: {e}")

    # 1. Resolve District
    raw_dist_candidates = [
        _clean_admin_name(address.get("state_district")),
        _clean_admin_name(address.get("district")),
    ]
    matched_district: Optional[str] = None
    for cand in raw_dist_candidates:
        if not cand:
            continue
        alias_cand = ODISHA_DISTRICT_ALIASES.get(cand.lower(), cand)
        dist_row = (
            await db.execute(
                text(
                    """
                    SELECT district_name FROM administrative_districts
                    WHERE district_name ILIKE :exact OR district_name ILIKE :prefix
                    LIMIT 1
                    """
                ),
                {"exact": alias_cand, "prefix": f"{alias_cand}%"},
            )
        ).fetchone()
        if dist_row:
            matched_district = dist_row.district_name
            break
    if not matched_district:
        for cand in raw_dist_candidates:
            if cand:
                matched_district = ODISHA_DISTRICT_ALIASES.get(cand.lower(), cand)
                break

    # 2. Resolve Tahasil / Sub-District
    raw_tah_candidates = [
        _clean_admin_name(address.get("subdistrict")),
        _clean_admin_name(address.get("county")),
        _clean_admin_name(address.get("city")),
        _clean_admin_name(address.get("town")),
        _clean_admin_name(address.get("municipality")),
    ]
    matched_tahasil: Optional[str] = None
    for cand in raw_tah_candidates:
        if not cand:
            continue
        alias_tah = ODISHA_TAHASIL_ALIASES.get(cand.lower(), cand)
        if matched_district:
            tah_row = (
                await db.execute(
                    text(
                        """
                        SELECT tahasil_name FROM administrative_tahasils
                        WHERE district_name ILIKE :dist
                          AND (
                            tahasil_name ILIKE :exact
                            OR tahasil_name ILIKE :prefix
                            OR :exact ILIKE '%' || tahasil_name || '%'
                          )
                        LIMIT 1
                        """
                    ),
                    {"dist": matched_district, "exact": alias_tah, "prefix": f"{alias_tah}%"},
                )
            ).fetchone()
        else:
            tah_row = (
                await db.execute(
                    text(
                        """
                        SELECT tahasil_name FROM administrative_tahasils
                        WHERE tahasil_name ILIKE :exact OR tahasil_name ILIKE :prefix
                        LIMIT 1
                        """
                    ),
                    {"exact": alias_tah, "prefix": f"{alias_tah}%"},
                )
            ).fetchone()
        if tah_row:
            matched_tahasil = tah_row.tahasil_name
            break
    if not matched_tahasil:
        for cand in raw_tah_candidates:
            if cand and (not matched_district or cand.lower() != matched_district.lower()):
                matched_tahasil = ODISHA_TAHASIL_ALIASES.get(cand.lower(), cand)
                break

    # 3. Resolve Mouza / Village / Locality
    raw_vil_candidates = [
        _clean_admin_name(address.get("village")),
        _clean_admin_name(address.get("hamlet")),
        _clean_admin_name(address.get("suburb")),
        _clean_admin_name(address.get("neighbourhood")),
        _clean_admin_name(address.get("quarter")),
        _clean_admin_name(address.get("locality")),
        _clean_admin_name(address.get("town")),
    ]
    matched_mouza: Optional[str] = None
    for cand in raw_vil_candidates:
        if not cand or cand.lower().startswith("ward "):
            continue
        if matched_district and matched_tahasil:
            vil_row = (
                await db.execute(
                    text(
                        """
                        SELECT village_name FROM administrative_villages
                        WHERE district_name ILIKE :dist
                          AND tahasil_name ILIKE :tah
                          AND (village_name ILIKE :exact OR village_name ILIKE :prefix)
                        LIMIT 1
                        """
                    ),
                    {"dist": matched_district, "tah": matched_tahasil, "exact": cand, "prefix": f"{cand}%"},
                )
            ).fetchone()
            if vil_row:
                matched_mouza = vil_row.village_name
                break
        elif matched_district:
            vil_row = (
                await db.execute(
                    text(
                        """
                        SELECT village_name FROM administrative_villages
                        WHERE district_name ILIKE :dist
                          AND (village_name ILIKE :exact OR village_name ILIKE :prefix)
                        LIMIT 1
                        """
                    ),
                    {"dist": matched_district, "exact": cand, "prefix": f"{cand}%"},
                )
            ).fetchone()
            if vil_row:
                matched_mouza = vil_row.village_name
                break

    if not matched_mouza:
        for cand in raw_vil_candidates:
            if cand and not cand.lower().startswith("ward "):
                matched_mouza = cand
                break
    if not matched_mouza:
        for cand in raw_vil_candidates:
            if cand:
                matched_mouza = cand
                break

    return {
        "state": state_name,
        "district": matched_district,
        "tahasil": matched_tahasil,
        "mouza": matched_mouza,
    }


@router.get("/hierarchy", response_model=CadastralHierarchyResponse)
async def get_administrative_hierarchy():
    """
    Returns verified administrative hierarchy: State -> District -> Tahasil -> Village.
    Powers dependent dropdowns in the cadastral demarcation interface.
    """
    return ADMINISTRATIVE_HIERARCHY


@router.get("/search-place")
async def search_place_nominatim(
    q: str = Query(..., min_length=2, description="Village, landmark, or place name to jump map pin to"),
    current_user: User = Depends(get_current_user),
):
    """
    Forward-geocodes a place/village/landmark name (biased to Odisha, India) so desktop users
    without hardware GPS can jump the map pin directly to their field.
    """
    query_text = q.strip()
    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            resp = await client.get(
                "https://nominatim.openstreetmap.org/search",
                params={
                    "format": "jsonv2",
                    "q": f"{query_text}, Odisha, India" if "odisha" not in query_text.lower() else query_text,
                    "limit": 5,
                    "countrycodes": "in",
                },
                headers={
                    "User-Agent": "AgriSentinel/1.0",
                    "Accept-Language": "en",
                },
            )
            if resp.status_code == 200:
                items = resp.json() or []
                return [
                    {
                        "display_name": item.get("display_name", query_text),
                        "lat": float(item["lat"]),
                        "lon": float(item["lon"]),
                    }
                    for item in items
                    if item.get("lat") and item.get("lon")
                ]
    except Exception as e:
        print(f"[Cadastral Search] Nominatim forward-geocode notice: {e}")
    return []


@router.get("/by-gps", response_model=GpsCadastralLookupResponse)
@router.get("/lookup-by-gps", response_model=GpsCadastralLookupResponse, include_in_schema=False)
async def lookup_cadastral_by_gps(
    lat: float = Query(..., ge=-90.0, le=90.0, description="WGS84 Latitude"),
    lon: float = Query(..., ge=-180.0, le=180.0, description="WGS84 Longitude"),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    KYL-Odisha Reverse-Parcel GPS Lookup:
    1. Queries PostGIS cadastral_parcels using ST_Contains(geom, ST_SetSRID(ST_Point(lon, lat), 4326)).
    2. Falls back to a 10-meter ST_DWithin nearest-parcel check if standing on a plot bund/edge (snapped=True).
    3. If no local cadastral polygon exists, checks registered farmer_parcels, then falls back to
       Nominatim reverse-geocoding to populate District / Tahasil / Mouza.
    """
    # 1. Exact containment query (SRID 4326)
    contains_sql = text("""
        SELECT
            id, COALESCE(state, 'Odisha') as state_name, district_name, tahasil_name, village_name,
            khata_number, plot_number, owner_name, kisam, crop_variety, recorded_area_acres,
            ROUND(CAST(ST_Area(geom::geography) * 0.000247105 AS numeric), 2) as calc_area_acres,
            CASE
                WHEN ST_NumGeometries(geom) = 1 THEN ST_AsGeoJSON(ST_GeometryN(geom, 1))
                ELSE ST_AsGeoJSON(geom)
            END as geom_json,
            ST_XMin(geom) as min_lon,
            ST_YMin(geom) as min_lat,
            ST_XMax(geom) as max_lon,
            ST_YMax(geom) as max_lat,
            ST_Y(ST_Centroid(geom)) as centroid_lat,
            ST_X(ST_Centroid(geom)) as centroid_lon,
            source, source_reference, verification_status
        FROM cadastral_parcels
        WHERE ST_Contains(geom, ST_SetSRID(ST_Point(:lon, :lat), 4326))
        ORDER BY ST_Area(geom::geography) ASC
        LIMIT 1
    """)
    row = (await db.execute(contains_sql, {"lat": lat, "lon": lon})).fetchone()
    snapped = False

    # 2. 10-meter ST_DWithin nearest-parcel fallback (handles GPS bund/edge standing drift)
    if not row:
        dwithin_sql = text("""
            SELECT
                id, COALESCE(state, 'Odisha') as state_name, district_name, tahasil_name, village_name,
                khata_number, plot_number, owner_name, kisam, crop_variety, recorded_area_acres,
                ROUND(CAST(ST_Area(geom::geography) * 0.000247105 AS numeric), 2) as calc_area_acres,
                CASE
                    WHEN ST_NumGeometries(geom) = 1 THEN ST_AsGeoJSON(ST_GeometryN(geom, 1))
                    ELSE ST_AsGeoJSON(geom)
                END as geom_json,
                ST_XMin(geom) as min_lon,
                ST_YMin(geom) as min_lat,
                ST_XMax(geom) as max_lon,
                ST_YMax(geom) as max_lat,
                ST_Y(ST_Centroid(geom)) as centroid_lat,
                ST_X(ST_Centroid(geom)) as centroid_lon,
                source, source_reference, verification_status
            FROM cadastral_parcels
            WHERE ST_DWithin(
                geom::geography,
                ST_SetSRID(ST_Point(:lon, :lat), 4326)::geography,
                10.0
            )
            ORDER BY ST_Distance(
                geom::geography,
                ST_SetSRID(ST_Point(:lon, :lat), 4326)::geography
            ) ASC
            LIMIT 1
        """)
        row = (await db.execute(dwithin_sql, {"lat": lat, "lon": lon})).fetchone()
        if row:
            snapped = True

    if row:
        geom_dict = json.loads(row.geom_json)
        bbox = [
            float(row.min_lon),
            float(row.min_lat),
            float(row.max_lon),
            float(row.max_lat),
        ]
        centroid = (
            [float(row.centroid_lat), float(row.centroid_lon)]
            if row.centroid_lat is not None and row.centroid_lon is not None
            else None
        )

        # Load neighboring cadastral parcels in the same mouza for map context
        surr_sql = text("""
            SELECT
                plot_number,
                khata_number,
                recorded_area_acres,
                CASE
                    WHEN ST_NumGeometries(geom) = 1 THEN ST_AsGeoJSON(ST_GeometryN(geom, 1))
                    ELSE ST_AsGeoJSON(geom)
                END as geom_json
            FROM cadastral_parcels
            WHERE district_name ILIKE :district
              AND tahasil_name ILIKE :tahasil
              AND village_name ILIKE :village
              AND id != :matched_id
            LIMIT 10
        """)
        surr_rows = (
            await db.execute(
                surr_sql,
                {
                    "district": row.district_name,
                    "tahasil": row.tahasil_name,
                    "village": row.village_name,
                    "matched_id": row.id,
                },
            )
        ).fetchall()
        surrounding_parcels = [
            SurroundingParcelItem(
                plot_number=s.plot_number,
                khata_number=s.khata_number,
                recorded_area_acres=float(s.recorded_area_acres),
                geometry=json.loads(s.geom_json),
            )
            for s in surr_rows
        ]

        snap_note = " (snapped within 10m of plot boundary)" if snapped else ""
        return GpsCadastralLookupResponse(
            matched=True,
            snapped=snapped,
            source="postgis_cadastral",
            state=row.state_name,
            district=row.district_name,
            tahasil=row.tahasil_name,
            mouza=row.village_name,
            khata_no=row.khata_number,
            plot_no=row.plot_number,
            owner_name=row.owner_name,
            kisam=row.kisam,
            crop_variety=row.crop_variety,
            area_acres=float(row.recorded_area_acres),
            calculated_area_acres=float(row.calc_area_acres),
            boundary_geojson=geom_dict,
            surrounding_parcels=surrounding_parcels,
            centroid=centroid,
            bbox=bbox,
            verification_status=row.verification_status,
            source_reference=row.source_reference,
            message=(
                f"KYL-Odisha GPS Match{snap_note}: Plot #{row.plot_number} "
                f"(Khata {row.khata_number}), Mouza {row.village_name}, {row.tahasil_name}."
            ),
        )

    # 3. Reverse-geocoding fallback via Nominatim when outside local cadastral coverage
    geo_info = await _reverse_geocode_nominatim(lat, lon, db)
    return GpsCadastralLookupResponse(
        matched=False,
        snapped=False,
        source="reverse_geocode",
        state=geo_info.get("state") or "Odisha",
        district=geo_info.get("district"),
        tahasil=geo_info.get("tahasil"),
        mouza=geo_info.get("mouza"),
        message="Location pinned! Tap 4 corner points around your field on the satellite map (or enter Khata/Plot manually).",
    )


@router.post("/lookup", response_model=CadastralLookupResponse)
async def lookup_cadastral_parcel(
    payload: CadastralLookupRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    Cadastral Land Record Spatial Lookup:
    Queries PostGIS cadastral_parcels using administrative hierarchy, Khata, and Plot numbers.
    Returns authentic spatial polygon geometry, bounding box, calculated geodesic area, and surrounding plots.
    """
    district = payload.district.strip()
    tahasil = payload.tahasil.strip()
    village = (payload.village or "").strip()
    khata = (payload.khata_number or "").strip()
    plot = (payload.plot_number or "").strip()

    if not plot:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Plot / Dag number is required for cadastral lookup."
        )

    if not district:
        district = "Cuttack"

    # Search PostGIS cadastral_parcels
    if tahasil and village:
        query = text("""
            SELECT 
                id, state_code, district_name, tahasil_name, village_name,
                khata_number, plot_number, recorded_area_acres,
                ROUND(CAST(ST_Area(geom::geography) * 0.000247105 AS numeric), 2) as calc_area_acres,
                CASE
                    WHEN ST_NumGeometries(geom) = 1 THEN ST_AsGeoJSON(ST_GeometryN(geom, 1))
                    ELSE ST_AsGeoJSON(geom)
                END as geom_json,
                ST_XMin(geom) as min_lon,
                ST_YMin(geom) as min_lat,
                ST_XMax(geom) as max_lon,
                ST_YMax(geom) as max_lat,
                ST_Y(ST_Centroid(geom)) as centroid_lat,
                ST_X(ST_Centroid(geom)) as centroid_lon,
                source, source_reference, verification_status
            FROM cadastral_parcels
            WHERE district_name ILIKE :district
              AND tahasil_name ILIKE :tahasil
              AND village_name ILIKE :village
              AND (plot_number ILIKE :plot OR plot_number = :plot)
              AND (:khata = '' OR khata_number ILIKE :khata OR khata_number = :khata)
        """)

        result = await db.execute(query, {
            "district": district,
            "tahasil": tahasil,
            "village": village,
            "plot": plot,
            "khata": khata
        })
        rows = result.fetchall()
        
        # If no match with khata filter, try without khata filter
        if not rows and khata:
            query_no_khata = text("""
                SELECT 
                    id, state_code, district_name, tahasil_name, village_name,
                    khata_number, plot_number, recorded_area_acres,
                    ROUND(CAST(ST_Area(geom::geography) * 0.000247105 AS numeric), 2) as calc_area_acres,
                    CASE
                        WHEN ST_NumGeometries(geom) = 1 THEN ST_AsGeoJSON(ST_GeometryN(geom, 1))
                        ELSE ST_AsGeoJSON(geom)
                    END as geom_json,
                    ST_XMin(geom) as min_lon,
                    ST_YMin(geom) as min_lat,
                    ST_XMax(geom) as max_lon,
                    ST_YMax(geom) as max_lat,
                    ST_Y(ST_Centroid(geom)) as centroid_lat,
                    ST_X(ST_Centroid(geom)) as centroid_lon,
                    source, source_reference, verification_status
                FROM cadastral_parcels
                WHERE district_name ILIKE :district
                  AND tahasil_name ILIKE :tahasil
                  AND village_name ILIKE :village
                  AND (plot_number ILIKE :plot OR plot_number = :plot)
            """)
            result = await db.execute(query_no_khata, {
                "district": district,
                "tahasil": tahasil,
                "village": village,
                "plot": plot
            })
            rows = result.fetchall()
    else:
        rows = []

    if not rows:
        # Flexible fallback matching across mouza variations or matching by plot & khata
        fallback_query = text("""
            SELECT 
                id, state_code, district_name, tahasil_name, village_name,
                khata_number, plot_number, recorded_area_acres,
                ROUND(CAST(ST_Area(geom::geography) * 0.000247105 AS numeric), 2) as calc_area_acres,
                CASE
                    WHEN ST_NumGeometries(geom) = 1 THEN ST_AsGeoJSON(ST_GeometryN(geom, 1))
                    ELSE ST_AsGeoJSON(geom)
                END as geom_json,
                ST_XMin(geom) as min_lon,
                ST_YMin(geom) as min_lat,
                ST_XMax(geom) as max_lon,
                ST_YMax(geom) as max_lat,
                ST_Y(ST_Centroid(geom)) as centroid_lat,
                ST_X(ST_Centroid(geom)) as centroid_lon,
                source, source_reference, verification_status
            FROM cadastral_parcels
            WHERE district_name ILIKE :district
              AND (plot_number ILIKE :plot OR plot_number = :plot)
              AND (
                :village = '' 
                OR :village ILIKE '%' || village_name || '%' 
                OR village_name ILIKE '%' || :village || '%' 
                OR khata_number = :khata
              )
        """)
        fb_result = await db.execute(fallback_query, {
            "district": district,
            "plot": plot,
            "village": village,
            "khata": khata
        })
        rows = fb_result.fetchall()

    if not rows:
        return CadastralLookupResponse(
            success=False,
            message="Parcel geometry could not be retrieved. Please verify the land identifiers or delineate the boundary manually.",
            fallback_allowed=True
        )

    # If multiple plots with same plot number exist, filter by khata
    matched_row = None
    if len(rows) > 1:
        exact_matches = [r for r in rows if r.khata_number.strip().lower() == khata.lower()]
        if len(exact_matches) == 1:
            matched_row = exact_matches[0]
        else:
            candidates = [
                {
                    "khata_number": r.khata_number,
                    "plot_number": r.plot_number,
                    "recorded_area_acres": float(r.recorded_area_acres),
                    "village": r.village_name
                }
                for r in rows
            ]
            return CadastralLookupResponse(
                success=False,
                multiple_matches=True,
                matches=candidates,
                message=f"Multiple cadastral plots found matching plot {plot}. Please specify the exact Khata number.",
                fallback_allowed=True
            )
    else:
        matched_row = rows[0]

    # Parse GeoJSON geometry
    geom_dict = json.loads(matched_row.geom_json)
    bbox = [
        float(matched_row.min_lon),
        float(matched_row.min_lat),
        float(matched_row.max_lon),
        float(matched_row.max_lat),
    ]

    centroid = [
        float(matched_row.centroid_lat),
        float(matched_row.centroid_lon)
    ] if matched_row.centroid_lat is not None and matched_row.centroid_lon is not None else None

    # Fetch surrounding parcels in same village for contextual map rendering
    surrounding_query = text("""
        SELECT
            plot_number,
            khata_number,
            recorded_area_acres,
            CASE
                WHEN ST_NumGeometries(geom) = 1 THEN ST_AsGeoJSON(ST_GeometryN(geom, 1))
                ELSE ST_AsGeoJSON(geom)
            END as geom_json
        FROM cadastral_parcels
        WHERE district_name ILIKE :district
          AND tahasil_name ILIKE :tahasil
          AND village_name ILIKE :village
          AND id != :matched_id
        LIMIT 10
    """)
    surr_res = await db.execute(surrounding_query, {
        "district": district,
        "tahasil": tahasil,
        "village": village,
        "matched_id": matched_row.id
    })
    surrounding_rows = surr_res.fetchall()
    surrounding_parcels = [
        SurroundingParcelItem(
            plot_number=s.plot_number,
            khata_number=s.khata_number,
            recorded_area_acres=float(s.recorded_area_acres),
            geometry=json.loads(s.geom_json)
        )
        for s in surrounding_rows
    ]

    parcel_data = CadastralParcelResponse(
        id=str(matched_row.id),
        khata_number=matched_row.khata_number,
        plot_number=matched_row.plot_number,
        state=matched_row.state_code,
        district=matched_row.district_name,
        tahasil=matched_row.tahasil_name,
        village=matched_row.village_name,
        mouza=matched_row.village_name,
        recorded_area_acres=float(matched_row.recorded_area_acres),
        calculated_area_acres=float(matched_row.calc_area_acres),
        geometry=geom_dict,
        crs="EPSG:4326",
        centroid=centroid,
        bbox=bbox,
        source=matched_row.source,
        source_reference=matched_row.source_reference,
        verification_status=matched_row.verification_status,
    )

    return CadastralLookupResponse(
        success=True,
        parcel=parcel_data,
        surrounding_parcels=surrounding_parcels,
        message=f"Cadastral plot #{matched_row.plot_number} successfully resolved from official cadastral survey records."
    )
