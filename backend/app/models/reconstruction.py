from __future__ import annotations
import uuid
import enum
from datetime import datetime, timezone
from typing import TYPE_CHECKING, Optional
from sqlalchemy import Float, Integer, Boolean, DateTime, ForeignKey, Text, String, Enum as SQLEnum
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship
from app.database import Base

if TYPE_CHECKING:
    from app.models.survey import UAVSurvey
    from app.models.certificate import YieldCertificate


class ReconstructionJobStatus(str, enum.Enum):
    PENDING = "PENDING"
    QUEUED = "QUEUED"
    EXTRACTING_FEATURES = "EXTRACTING_FEATURES"
    SPARSE_SFM = "SPARSE_SFM"
    SPARSE_RECONSTRUCTION = "SPARSE_RECONSTRUCTION"
    DENSE_MVS = "DENSE_MVS"
    DENSE_STEREO = "DENSE_STEREO"
    MESH_EXPORT = "MESH_EXPORT"
    COMPLETED_UNSCALED = "COMPLETED_UNSCALED"
    SCALE_CALIBRATION = "SCALE_CALIBRATION"
    COMPLETED_SCALED = "COMPLETED_SCALED"
    COMPUTING_VOLUME = "COMPUTING_VOLUME"
    COMPLETED_VERIFIED = "COMPLETED_VERIFIED"
    COMPLETED = "COMPLETED"
    FAILED = "FAILED"


class HeapReconstruction(Base):
    __tablename__ = "heap_reconstructions"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    parcel_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True), ForeignKey("farmer_parcels.id", ondelete="CASCADE"), nullable=True, index=True
    )
    survey_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("uav_surveys.id", ondelete="CASCADE"), unique=True, index=True
    )

    # Job Execution State
    job_status: Mapped[ReconstructionJobStatus] = mapped_column(
        SQLEnum(ReconstructionJobStatus, name="reconstruction_job_status_enum"),
        default=ReconstructionJobStatus.COMPLETED,
        index=True
    )
    pipeline_engine: Mapped[str] = mapped_column(String(100), default="PyCOLMAP + Open3D")
    error_message: Mapped[Optional[str]] = mapped_column(Text, nullable=True)

    # Metric Scale Recovery (Mandatory for Volume)
    scale_recovered: Mapped[bool] = mapped_column(Boolean, default=False)
    scale_status: Mapped[str] = mapped_column(String(50), default="UNSCALED")
    scale_method: Mapped[Optional[str]] = mapped_column(String(100), nullable=True)
    scale_factor: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    scale_marker_distance_m: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    scale_validation_residual_percent: Mapped[Optional[float]] = mapped_column(Float, nullable=True)

    # Volumetric & Mass (Nullable if scale not recovered or processing failed)
    volume_cubic_meters: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    bulk_density_kg_per_m3: Mapped[float] = mapped_column(Float, default=578.0)  # Standard Swarna paddy density
    bulk_density_calibrated: Mapped[bool] = mapped_column(Boolean, default=False)
    estimated_mass_quintals: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    footprint_area_sqm: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    heap_height_max_m: Mapped[Optional[float]] = mapped_column(Float, nullable=True)

    # Photogrammetry Statistics & Counts
    total_images_count: Mapped[int] = mapped_column(Integer, default=0)
    aligned_images_count: Mapped[int] = mapped_column(Integer, default=0)
    sparse_points_count: Mapped[int] = mapped_column(Integer, default=0)
    dense_points_count: Mapped[int] = mapped_column(Integer, default=0)
    mesh_vertex_count: Mapped[int] = mapped_column(Integer, default=0)
    mesh_face_count: Mapped[int] = mapped_column(Integer, default=0)
    point_cloud_count: Mapped[int] = mapped_column(Integer, default=0)  # Backward compatibility
    reprojection_error_px: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    rmse_vertical_cm: Mapped[float] = mapped_column(Float, default=1.4)
    error_margin_percent: Mapped[float] = mapped_column(Float, default=1.4)

    # Camera Calibration Parameters
    camera_model: Mapped[Optional[str]] = mapped_column(String(100), nullable=True)
    calibrated_focal_length_px: Mapped[Optional[float]] = mapped_column(Float, nullable=True)

    # File Artifact Storage Paths & URLs
    point_cloud_ply_path: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    point_cloud_ply_url: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    dense_points_ply_path: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    dense_points_ply_url: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    mesh_glb_path: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    mesh_glb_url: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    dense_points_scaled_ply_path: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    dense_points_scaled_ply_url: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    mesh_scaled_glb_path: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    mesh_scaled_glb_url: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    mesh_point_cloud_url: Mapped[Optional[str]] = mapped_column(Text, nullable=True)  # Backward compatibility

    # Boundary & ROI Selection
    roi_polygon_json: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    roi_validated: Mapped[bool] = mapped_column(Boolean, default=False)
    topdown_preview_path: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    topdown_preview_url: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    job_parameters_json: Mapped[Optional[str]] = mapped_column(Text, nullable=True)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(timezone.utc)
    )

    # Relationships
    survey: Mapped[UAVSurvey] = relationship("UAVSurvey", back_populates="reconstruction")
    certificates: Mapped[list[YieldCertificate]] = relationship("YieldCertificate", back_populates="reconstruction")

