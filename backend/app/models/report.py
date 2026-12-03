from __future__ import annotations
import uuid
from datetime import datetime, timezone
from typing import TYPE_CHECKING, Optional
from sqlalchemy import String, Float, DateTime, ForeignKey, Text
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship
from app.database import Base

if TYPE_CHECKING:
    from app.models.user import User
    from app.models.parcel import FarmerParcel
    from app.models.survey import UAVSurvey
    from app.models.reconstruction import HeapReconstruction


class FieldReport(Base):
    """
    Auto-generated Volumetric Yield Report linking Cadastral Parcel metadata
    with completed 3D Photogrammetry Heap Metrics.
    """
    __tablename__ = "field_reports"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    farmer_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    report_code: Mapped[str] = mapped_column(String(100), unique=True, index=True)
    parcel_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("farmer_parcels.id", ondelete="CASCADE"), index=True
    )
    survey_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True), ForeignKey("uav_surveys.id", ondelete="SET NULL"), nullable=True, index=True
    )
    job_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True), ForeignKey("heap_reconstructions.id", ondelete="SET NULL"), nullable=True, unique=True, index=True
    )

    plot_no: Mapped[str] = mapped_column(String(100), nullable=False)
    khata_no: Mapped[str] = mapped_column(String(100), nullable=False)
    location_summary: Mapped[str] = mapped_column(String(300), nullable=False)
    recorded_area_acres: Mapped[float] = mapped_column(Float, nullable=False)
    crop_variety: Mapped[str] = mapped_column(String(150), default="Paddy (Swarna MTU)")

    heap_volume_m3: Mapped[float] = mapped_column(Float, nullable=False)
    estimated_yield_quintals: Mapped[float] = mapped_column(Float, nullable=False)
    scale_residual_pct: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    mesh_url: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    verification_hash: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)

    generated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), index=True
    )

    # Relationships
    farmer: Mapped[User] = relationship("User")
    parcel: Mapped[FarmerParcel] = relationship("FarmerParcel")
    survey: Mapped[Optional[UAVSurvey]] = relationship("UAVSurvey")
    job: Mapped[Optional[HeapReconstruction]] = relationship("HeapReconstruction")
