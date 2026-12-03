from __future__ import annotations
import uuid
from datetime import datetime, timezone
from sqlalchemy import String, Float, DateTime, Index, JSON
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column
from geoalchemy2 import Geometry
from app.database import Base


class CadastralParcel(Base):
    """
    Official Master Cadastral Parcel Boundaries
    Originating from Revenue & Disaster Management Department / Odisha Bhulekh Cadastral Survey.
    Provides authoritative spatial MultiPolygon geometries (SRID 4326), plot IDs, and recorded acreages.
    """
    __tablename__ = "cadastral_parcels"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    state: Mapped[str] = mapped_column(String(100), default="Odisha")
    state_code: Mapped[str] = mapped_column(String(10), default="OD", index=True)
    district_name: Mapped[str] = mapped_column(String(100), nullable=False, index=True)
    district_code: Mapped[str | None] = mapped_column(String(50), nullable=True)
    tahasil_name: Mapped[str] = mapped_column(String(100), nullable=False, index=True)
    tahasil_code: Mapped[str | None] = mapped_column(String(50), nullable=True)
    village_name: Mapped[str] = mapped_column(String(100), nullable=False, index=True)
    village_code: Mapped[str | None] = mapped_column(String(50), nullable=True)

    khata_number: Mapped[str] = mapped_column(String(100), nullable=False, index=True)
    plot_number: Mapped[str] = mapped_column(String(100), nullable=False, index=True)  # Dag / Khesra No.
    owner_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    kisam: Mapped[str | None] = mapped_column(String(100), nullable=True)  # Land classification e.g. Sarad-I
    crop_variety: Mapped[str | None] = mapped_column(String(150), nullable=True)
    recorded_area_acres: Mapped[float] = mapped_column(Float, nullable=False)

    # PostGIS MultiPolygon Geometry (SRID 4326 - WGS84) with GIST index
    geom = mapped_column(Geometry(geometry_type="MULTIPOLYGON", srid=4326, spatial_index=True), nullable=False)
    geojson_geometry = mapped_column(JSON, nullable=False)

    source: Mapped[str] = mapped_column(
        String(255), default="Odisha Cadastral Survey Dataset (Revenue & Disaster Management Dept)"
    )
    source_reference: Mapped[str | None] = mapped_column(String(100), nullable=True)
    verification_status: Mapped[str] = mapped_column(String(50), default="OFFICIAL_CADASTRAL")

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(timezone.utc)
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc)
    )

    __table_args__ = (
        Index("idx_cadastral_hierarchy_plot", "district_name", "tahasil_name", "village_name", "plot_number"),
        Index("idx_cadastral_hierarchy_khata_plot", "district_name", "tahasil_name", "village_name", "khata_number", "plot_number"),
    )

    # Convenience aliases matching KYL-Odisha / Bhulekh field naming
    @property
    def district(self) -> str:
        return self.district_name

    @property
    def tahasil(self) -> str:
        return self.tahasil_name

    @property
    def mouza(self) -> str:
        return self.village_name

    @property
    def khata_no(self) -> str:
        return self.khata_number

    @property
    def plot_no(self) -> str:
        return self.plot_number

    @property
    def area_acres(self) -> float:
        return self.recorded_area_acres
