# AgriSentinel

## UAV Photogrammetry & Spatial Intelligence for Agricultural Field Assessment and Paddy Yield Estimation

[![Frontend Deployment](https://img.shields.io/badge/Frontend-Vercel-black?logo=vercel)](https://agri-sentinel-drone.vercel.app)
[![Backend Deployment](https://img.shields.io/badge/Backend-Render-46E3B7?logo=render)](https://agrisentinel-backend-ztjw.onrender.com)
[![Database](https://img.shields.io/badge/PostGIS-Neon_Serverless-00E599?logo=postgresql)](https://neon.tech)
[![Python](https://img.shields.io/badge/Python-3.11+-3776AB?logo=python&logoColor=white)](https://python.org)
[![React](https://img.shields.io/badge/React-18_TypeScript-61DAFB?logo=react&logoColor=black)](https://react.dev)
[![Three.js](https://img.shields.io/badge/Three.js-WebGL_3D-black?logo=threedotjs)](https://threejs.org)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

---

## Overview

**AgriSentinel** is an aerial intelligence and photogrammetry platform engineered for non-destructive, rapid post-harvest grain quantification. It replaces subjective visual sizing and error-prone Crop Cutting Experiments (CCEs) by combining autonomous UAV survey workflows, 3D point-cloud reconstruction, spatial ground-plane segmentation, and agronomic bulk-density modeling.

Farmers, agronomists, and government agriculture officials can demarcate cadastral land parcels, ingest geotagged drone imagery, reconstruct millimeter-accurate 3D surface meshes of harvested paddy heaps, delineate custom Regions of Interest (ROI) on aerial orthomosaics, and generate SHA-256 cryptographically verified yield audit certificates.

---

## Live Deployments & Cloud Infrastructure

| Component | Platform / Service | Endpoint / Reference | Status |
| :--- | :--- | :--- | :--- |
| **Frontend UI** | Vercel | [agri-sentinel-drone.vercel.app](https://agri-sentinel-drone.vercel.app) | Production |
| **Backend API** | Render Cloud | [agrisentinel-backend-ztjw.onrender.com](https://agrisentinel-backend-ztjw.onrender.com) | Production |
| **Spatial Database** | Neon Serverless PostgreSQL | PostgreSQL 16 + PostGIS 3.5 (SRID: 4326 / 3857) | Production |
| **Object Storage** | Neon Cloud Storage (S3-compatible) | `agrisentinel-storage` (Point clouds, PLY, orthomosaics) | Production |

---

## Core Capabilities

### 1. Cadastral Parcel Demarcation & GIS
- Interactive satellite mapping powered by Leaflet and OpenStreetMap basemaps.
- Boundary delineation tool supporting multi-vertex polygon geometries with real-time acreage, perimeter, and centroid calculations.
- PostGIS spatial indexing for containment and proximity queries across administrative hierarchies (District &rarr; Block &rarr; Village).

### 2. UAV Aerial Surveys & Ingestion
- Flight mission logging: telemetry parameters, flight altitude (AGL), ground sampling distance (GSD), and forward/side overlap percentages.
- Multi-view oblique and nadir drone image upload pipeline with thumbnailing and inspection galleries.
- Automated flight lifecycle tracking (`SCHEDULED` &rarr; `IN_PROGRESS` &rarr; `COMPLETED`).

### 3. Photogrammetric 3D Reconstruction & WebGL Viewer
- Structure-from-Motion (SfM) and Multi-View Stereo (MVS) pipeline generating dense point clouds, digital surface models (DSMs), and 3D triangle meshes (`.ply` format).
- In-browser interactive 3D renderer built on Three.js:
  - Dynamic elevation false-color gradients (apex peak &rarr; slope &rarr; ground plane).
  - Hybrid display modes: dense point cloud, wireframe mesh, and shaded surface.
  - Interactive camera orbit, pan, zoom, and assembly animations.

### 4. Interactive ROI Footprint Demarcation & Volumetric Engine
- Square, 1:1 photorealistic top-down orthomosaic preview with true camera RGB point splatting and percentile-filtered heap centering.
- Direct-canvas polygon drawing tool with real-time vertex tracking, guideline previews, and coordinate normalization.
- RANSAC base-ring ground plane fitting and numerical integration (trapezoidal slice and Delaunay TIN volume extraction) calculating net heap volume in cubic meters ($m^3$).

### 5. Agronomic Mass & Yield Quantification
- Crop-specific grain bulk density models ($\rho_{bulk}$ in $\text{kg/m}^3$) with standardized moisture normalization (e.g., Swarna MTU 7029 paddy standard $\rho = 578\text{ kg/m}^3$ at 14% moisture content).
- Mass estimation formulas:
  $$\text{Mass (kg)} = V_{\text{heap}} \times \rho_{\text{bulk}} \times C_{\text{moisture}}$$
  $$\text{Yield (Q/Acre)} = \frac{\text{Mass (Quintals)}}{\text{Parcel Area (Acres)}}$$
- Comparison against empirical Odisha State CCE benchmark ranges (15.4 &ndash; 18.2 Q/Acre) for physical plausibility auditing.

### 6. Verifiable Cryptographic Field Reports
- Automated generation of production-ready PDF harvest assessment reports with ReportLab.
- Embedded SHA-256 cryptographic digest ensuring tamper-evident spatial and volumetric verification.
- Direct authenticated binary streaming downloads for farmers and regulatory reviewers.

### 7. Multi-Tenant Role-Based Access Control (RBAC)
- **Farmer:** Parcel registration, UAV survey scheduling, 3D heap viewing, and harvest certificate download.
- **Government Official:** Regional oversight, crop yield auditing, cadastral inspection, and formal validation.
- **Admin:** Administrative dashboard for reviewing and approving official credentials, system governance, and audit trails.

---

## System Architecture

```
+-----------------------------------------------------------------------------------+
|                                Client Applications                                |
|  - React 18 + TypeScript + Vite SPA                                               |
|  - Leaflet GIS Boundary Demarcation                                               |
|  - Three.js WebGL 3D Point Cloud & Mesh Engine                                    |
|  - HTML5 Canvas Interactive ROI Orthomosaic Delineator                            |
+-----------------------------------------+-----------------------------------------+
                                          | REST API / JWT Auth
                                          v
+-----------------------------------------------------------------------------------+
|                            FastAPI Backend Application                            |
|  - Async Routers: Auth, Parcels, Surveys, Reconstructions, Yields, Farmer, Admin  |
|  - Pydantic v2 Schema Validation & Rate Limiting                                  |
|  - JWT Access (HS256) & SHA-256 Hashed Refresh Token Rotation                     |
+-------------------+---------------------+--------------------+--------------------+
                    |                     |                    |
                    v                     v                    v
+-----------------------+ +-----------------------+ +-----------------------+
|  PostgreSQL + PostGIS | | Photogrammetry Engine | |  Cloud Storage (S3)   |
|  (Neon Serverless)    | |  - Open3D / SciPy     | |  - Dense Point Clouds |
|  - Spatial Polygons   | |  - RANSAC Plane Fit   | |  - Textured 3D Meshes |
|  - Flight Telemetry   | |  - Delaunay Volume    | |  - Orthomosaics       |
|  - Yield Quant Audit  | |  - ReportLab PDF Gen  | |  - Raw UAV Images     |
+-----------------------+ +-----------------------+ +-----------------------+
```

---

## Technology Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend** | React 18, TypeScript, Vite, Tailwind CSS, Lucide Icons |
| **GIS & 3D Visualization** | Three.js, React-Leaflet, Leaflet, HTML5 Canvas 2D |
| **Backend Service** | Python 3.11+, FastAPI, Uvicorn, SQLAlchemy 2.0 (Async), Alembic |
| **Spatial & Relational DB** | PostgreSQL 16, PostGIS 3.5, GeoAlchemy2, Shapely |
| **Photogrammetry & Math** | Open3D, NumPy, SciPy (Spatial & Convex Hull), Pillow |
| **Security & Auth** | Passlib (Bcrypt), PyJWT, CORS Middleware, Rate Limiting |
| **Reporting & Export** | ReportLab, Cryptography (SHA-256) |
| **Cloud & Deployment** | Vercel (Frontend), Render (API), Neon (Postgres + PostGIS & S3 Storage) |

---

## Repository Structure

```text
AgriSentinel/
├── frontend/                     # React + TypeScript + Vite web client
│   ├── src/
│   │   ├── api/                 # Axios/Fetch API client with JWT interceptors
│   │   ├── components/          # Reusable UI, 3D Heap Viewer, ROI Drawing Canvas
│   │   ├── pages/               # Landing, Auth, Dashboards (Farmer, Official, Admin)
│   │   ├── types/               # TypeScript interface declarations
│   │   └── App.tsx              # Application route definitions
│   ├── package.json
│   └── vite.config.ts
├── backend/                      # FastAPI asynchronous application
│   ├── app/
│   │   ├── core/
│   │   │   ├── config.py        # Pydantic BaseSettings & environment loading
│   │   │   ├── security.py      # Bcrypt hashing & JWT token management
│   │   │   └── photogrammetry/  # RANSAC plane fitting, volume calc & orthomosaic
│   │   ├── db/                  # Async database session & PostGIS base model
│   │   ├── models/              # SQLAlchemy ORM models (Users, Parcels, Surveys, etc.)
│   │   ├── routers/             # API route controllers (auth, farmer, yields, etc.)
│   │   ├── schemas/             # Pydantic v2 input/output schemas
│   │   └── main.py              # Application factory & CORS initialization
│   ├── requirements.txt
│   └── alembic.ini
├── datasets/                     # Directory for photogrammetry inputs & outputs
├── docker-compose.yml            # Local PostgreSQL + PostGIS service container
├── .env.example                  # Environment configuration template
├── README.md                     # Project documentation
└── LICENSE                       # MIT License
```

---

## Core API Endpoints

### Authentication & Profiles
| Method | Endpoint | Description | Access |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/auth/register/farmer` | Register farmer with Odisha administrative profile | Public |
| `POST` | `/api/auth/register/official-request` | Submit government official access application | Public |
| `POST` | `/api/auth/login` | Authenticate with credentials & receive JWT token pair | Public |
| `POST` | `/api/auth/refresh` | Rotate single-use refresh token | Public |
| `GET` | `/api/auth/me` | Fetch authenticated user profile and roles | Authenticated |

### Parcels & GIS
| Method | Endpoint | Description | Access |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/parcels` | List registered land parcels for the current user | Farmer / Official |
| `POST` | `/api/parcels` | Register parcel with GeoJSON boundary polygon | Farmer / Official |
| `GET` | `/api/parcels/{id}` | Retrieve parcel details and spatial properties | Authenticated |

### UAV Surveys & Imagery
| Method | Endpoint | Description | Access |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/surveys` | List UAV flight surveys with image counts | Authenticated |
| `POST` | `/api/surveys` | Schedule new UAV flight mission | Farmer / Official |
| `POST` | `/api/surveys/{id}/images` | Upload multi-view drone survey images | Farmer / Official |
| `GET` | `/api/surveys/{id}/images` | Fetch survey image metadata and asset URLs | Authenticated |

### 3D Photogrammetry & Volumetric Yields
| Method | Endpoint | Description | Access |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/reconstructions/{survey_id}` | Fetch 3D point cloud & orthomosaic metadata | Authenticated |
| `POST` | `/api/reconstructions/{id}/calculate-roi-volume` | Compute volume & mass for delineated polygon ROI | Authenticated |
| `GET` | `/api/yield-estimates` | List historical yield assessments | Authenticated |
| `POST` | `/api/yield-estimates/estimate-from-heap` | Finalize yield estimate from heap reconstruction | Authenticated |
| `GET` | `/api/yield-estimates/{id}/pdf` | Stream SHA-256 cryptographically verified PDF report | Authenticated |

---

## Local Development Setup

### Prerequisites
- Python 3.11+
- Node.js 18+ and `npm`
- Docker & Docker Compose (optional for local database; Neon cloud database supported)

### 1. Environment Configuration

Clone the repository and copy the environment template:
```bash
git clone https://github.com/Rudrasuhan12/AgriSentinel.git
cd AgriSentinel
cp .env.example .env
```

Configure your `.env` file with your database and JWT credentials:
```env
SECRET_KEY=your-secure-jwt-secret
POSTGRES_HOST=127.0.0.1
POSTGRES_PORT=5432
POSTGRES_DB=agrisentinel_db
POSTGRES_USER=agrisentinel_admin
POSTGRES_PASSWORD=your_password
```

### 2. Database Setup (Docker)

To run PostgreSQL 16 with PostGIS locally:
```bash
docker compose up -d
```

### 3. Backend Setup (FastAPI)

```bash
cd backend
python -m venv .venv

# On Linux/macOS:
source .venv/bin/activate
# On Windows PowerShell:
.\.venv\Scripts\Activate.ps1

pip install -r requirements.txt
uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

The API documentation will be available at:
- Swagger UI: `http://localhost:8000/docs`
- ReDoc: `http://localhost:8000/redoc`

### 4. Frontend Setup (React + Vite)

```bash
cd frontend
npm install
npm run dev
```

Open `http://localhost:5173` in your browser.

---

## License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.
