# AI Plot Layout v2 🗺️
**Automated Survey Plot Extraction, Calibration, and Export from Scanned Layout Plans**

AI Plot Layout v2 is a full-stack web system that processes scanned surveyor layout images to automatically detect, extract, and digitise individual plot boundaries. It runs a multi-stage AI pipeline covering preprocessing, OCR, computer vision detection, vision LLM analysis, geometry extraction, fusion, and validation — all accessible through an interactive browser-based studio.

Upload a survey scan. Detect plot boundaries. Review, edit, calibrate, and export.

---

## 📌 Overview

Surveyor layout plans are typically produced as physical drawings or low-resolution scans. Extracting structured plot data from these images manually is time-consuming and error-prone. AI Plot Layout v2 automates this process by running a detection pipeline that identifies individual plots, extracts their boundaries, associates OCR-detected labels, and produces calibrated, exportable results.

The system has been validated on approximately 30 survey images with around 85% unit test coverage across pipeline services.

### Core Objectives

- Automatically detect and extract plot boundaries from scanned survey layout images.
- Associate OCR-extracted plot numbers and labels with detected geometry.
- Allow users to review, correct, and validate pipeline results through an interactive studio UI.
- Calibrate extracted dimensions to real-world units using a scale reference.
- Export clean results in multiple formats for use in CAD tools and reporting.

---

## ✨ Features

| Feature | Description |
|---------|-------------|
| 🔍 Multi-stage Detection Pipeline | Combines OpenCV, PaddleOCR, and OpenRouter vision LLM for robust plot detection. |
| 🧠 Vision LLM Analysis | Uses an OpenRouter-hosted vision model to assist with complex layout interpretation. |
| 🖼️ Image Preprocessing | CLAHE contrast enhancement and Hough-based deskew for improved detection accuracy. |
| 📐 Geometry Extraction | Traces plot boundaries as vector polygons with vertex-level editing support. |
| 🔗 Detection Fusion | Merges results from multiple detectors using IoU-based fusion (threshold ≥ 0.74). |
| ♻️ Missed Plot Recovery | Secondary recovery pass to catch plots missed in the primary pipeline run. |
| 📏 Scale Calibration | Set a real-world reference distance to calibrate all extracted dimensions. |
| ✏️ Interactive Geometry Editor | Edit plot vertices, confirm or reject detections, and revise geometry in-browser. |
| 📊 Validation and Confidence Scoring | Each detected plot carries a confidence score and validation status. |
| 📤 Multi-format Export | Export results as PNG, PDF, DXF, or SVG. |
| 🗂️ Project Management | Organise multiple survey images as separate projects with full history. |
| 🧪 Test Suite | Pytest suite with ~85% coverage across pipeline and service layers. |

---

## 🏗️ Architecture

AI Plot Layout v2 follows a decoupled backend/frontend architecture. The FastAPI backend exposes a REST API consumed by the React frontend. All analysis runs asynchronously and results are persisted in SQLite.

### Analysis Pipeline

```
User Uploads Survey Image
           │
           ▼
    Image Preprocessing
    (CLAHE + Hough Deskew)
           │
           ▼
  ┌────────┴────────┐
  │                 │
OpenCV          PaddleOCR
Detection      Text Extraction
  │                 │
  └────────┬────────┘
           │
           ▼
   Vision LLM Analysis
   (OpenRouter API)
           │
           ▼
   Detection Fusion
   (IoU-based merging)
           │
           ▼
  Geometry Extraction
  (Polygon boundary tracing)
           │
           ▼
  Missed Plot Recovery
           │
           ▼
  Validation + Confidence Scoring
           │
           ▼
  Results stored in SQLite
           │
           ▼
  Frontend Studio — Review, Edit, Calibrate, Export
```

### Main Components

**Backend Services**

| Service | Role |
|---------|------|
| `pipeline.py` | Orchestrates the full analysis workflow |
| `preprocessing.py` | CLAHE contrast enhancement and Hough deskew |
| `opencv_service.py` | OpenCV-based plot boundary detection |
| `ocr_service.py` | PaddleOCR text and label extraction |
| `vision_service.py` | OpenRouter vision LLM for layout analysis |
| `yolo_service.py` | Optional YOLO deep learning detection |
| `fusion_service.py` | Merges detections from multiple sources |
| `recovery_service.py` | Recovers missed plots in a second pass |
| `geometry_service.py` | Polygon tracing and vertex operations |
| `calibration_service.py` | Real-world scale calibration |
| `validation_service.py` | Confidence scoring and validation |
| `annotation_service.py` | Annotated image generation |
| `export_service.py` | Export orchestration |
| `export_generators.py` | PNG, PDF, DXF, SVG generation |

**Frontend Components**

| Component | Role |
|-----------|------|
| `StudioSidebar` | Project navigation and step control |
| `StudioTopbar` | Toolbar and workflow actions |
| `UploadAnalyzeStages` | Upload and analysis trigger UI |
| `PlotCanvasStage` | Interactive canvas for reviewing detected plots |
| `InspectorPanel` | Per-plot detail and attribute inspection |
| `GeometryEditor` | Vertex editing and revision history |
| `CalibrationPanel` | Scale calibration controls |
| `ExportPanel` | Export format selection and download |
| `ValidationPanel` | Validation status review |
| `AnalysisHealthPanel` | Pipeline health and confidence overview |
| `OCRResults` | Extracted text and label viewer |
| `VisionEvidencePanel` | LLM analysis evidence display |

---

## 🛠️ Tech Stack

### Backend

| Technology | Role |
|------------|------|
| Python 3.12 | Core language |
| FastAPI + Uvicorn | Web framework and ASGI server |
| SQLAlchemy + SQLite | ORM and database persistence |
| Pydantic-settings | Environment configuration management |
| OpenCV | Computer vision detection |
| PaddleOCR | Optical character recognition (optional) |
| Shapely | Geometric operations |
| OpenRouter API | Vision LLM for layout analysis |
| YOLO | Deep learning detection (optional) |
| Pytest | Test suite |

### Frontend

| Technology | Role |
|------------|------|
| React 18 | UI framework |
| TypeScript | Type-safe frontend development |
| Vite | Build tool and dev server |
| Tailwind CSS | Utility-first styling |
| oxlint | Fast JavaScript/TypeScript linter |

---

## 📁 Project Structure

```
AI Plot Layout v2/
├── README.md
├── run-app.bat                        # One-click launcher (Windows)
├── Input Data/                        # Sample survey images for testing
│   ├── 1.png
│   ├── 2.jpeg
│   ├── 3.jpeg
│   ├── 4.jpeg
│   ├── 4.png
│   ├── 5.png
│   └── 6.png
│
├── backend/
│   ├── run.py                         # Server entrypoint
│   ├── requirements.txt               # Core Python dependencies
│   ├── requirements-dev.txt           # Dev and test dependencies
│   ├── requirements-ocr.txt           # PaddleOCR dependencies
│   ├── requirements-yolo.txt          # YOLO dependencies
│   ├── pytest.ini                     # Pytest configuration
│   ├── .env.example                   # Environment variable template
│   │
│   └── app/
│       ├── main.py                    # FastAPI app factory, CORS, routers
│       ├── config.py                  # Settings loaded from .env
│       │
│       ├── api/                       # Route handlers
│       │   ├── routes_upload.py       # Survey image upload
│       │   ├── routes_analysis.py     # Analysis trigger and polling
│       │   ├── routes_images.py       # Image serving
│       │   ├── routes_plots.py        # Plot listing and updates
│       │   ├── routes_features.py     # Survey features
│       │   ├── routes_geometry.py     # Boundary tracing and vertex edits
│       │   ├── routes_calibration.py  # Scale calibration
│       │   ├── routes_project.py      # Project management
│       │   └── routes_export.py       # Export endpoints
│       │
│       ├── database/
│       │   ├── engine.py              # DB connection and session
│       │   └── models.py              # SQLAlchemy ORM models
│       │
│       ├── schemas/                   # Pydantic request/response models
│       │   ├── analysis.py
│       │   ├── calibration.py
│       │   ├── correction.py
│       │   ├── geometry.py
│       │   └── project.py
│       │
│       ├── services/                  # Core pipeline logic
│       │   ├── pipeline.py
│       │   ├── preprocessing.py
│       │   ├── fusion_service.py
│       │   ├── recovery_service.py
│       │   ├── opencv_service.py
│       │   ├── ocr_service.py
│       │   ├── vision_service.py
│       │   ├── yolo_service.py
│       │   ├── geometry_service.py
│       │   ├── feature_service.py
│       │   ├── calibration_service.py
│       │   ├── validation_service.py
│       │   ├── revision_service.py
│       │   ├── annotation_service.py
│       │   ├── export_service.py
│       │   └── export_generators.py
│       │
│       └── utils/
│           ├── file_utils.py
│           ├── image_utils.py
│           ├── math_utils.py
│           └── response_builder.py
│
├── backend/tests/
│   ├── conftest.py
│   ├── test_config_paths.py
│   ├── test_end_to_end_pipeline.py
│   ├── test_fusion_service.py
│   ├── test_geometry_service.py
│   ├── test_geometry_association.py
│   ├── test_feature_service.py
│   ├── test_image_flow.py
│   ├── test_math_utils.py
│   ├── test_missed_plot_recovery.py
│   ├── test_export_png_pdf.py
│   ├── test_stress_adversarial.py
│   ├── test_vertex_simplification.py
│   ├── test_vision_grounding.py
│   ├── test_vision_model_discovery.py
│   ├── test_vision_parsing.py
│   ├── test_phase11.py
│   └── test_phase12.py
│
└── frontend/
    ├── index.html
    ├── package.json
    ├── vite.config.ts
    ├── tailwind.config.ts
    │
    └── src/
        ├── main.tsx
        ├── App.tsx                    # Studio shell — 6-step workflow
        ├── api/client.ts              # HTTP client for /api
        ├── store/analysisStore.ts     # Client-side state store
        ├── types/index.ts             # Shared TypeScript interfaces
        │
        └── components/
            ├── studio/
            │   ├── StudioSidebar.tsx
            │   ├── StudioTopbar.tsx
            │   ├── UploadAnalyzeStages.tsx
            │   ├── PlotCanvasStage.tsx
            │   ├── InspectorPanel.tsx
            │   ├── PlotDashboardView.tsx
            │   └── SecondaryViews.tsx
            ├── AnnotatedViewer/
            ├── OriginalViewer/
            ├── PreprocessedViewer/
            ├── DigitalRedraw/
            ├── DigitalCAD/
            ├── AnalysisHealthPanel/
            ├── AnalysisProgress/
            ├── AnalysisScreen/
            ├── AnalysisSummary/
            ├── CalibrationPanel/
            ├── ConfidencePanel/
            ├── ExportPanel/
            ├── GeometryEditor/
            ├── OCRResults/
            ├── Overview/
            ├── ProjectSidebar/
            ├── TabBar/
            ├── UploadPanel/
            ├── ValidationPanel/
            ├── ValidationScreen/
            ├── VisionEvidencePanel/
            ├── common/ErrorBoundary.tsx
            └── ui/button.tsx
```

---

## ⚙️ Prerequisites

- Python 3.12
- Node.js 18 or higher
- npm
- Git

---

## 🚀 Setup and Installation

### 1. Clone the repository

```bash
git clone https://github.com/raasikulemanshaik07/AI-PlotLayout-Management.git
cd "AI-PlotLayout-Management"
```

### 2. Backend setup

```bash
cd backend

# Create virtual environment
python -m venv .venv

# Activate — Windows
.venv\Scripts\activate

# Activate — macOS / Linux
source .venv/bin/activate

# Install core dependencies
pip install -r requirements.txt
```

### 3. Frontend setup

```bash
cd frontend
npm install
```

---

## 🔧 Environment Configuration

```bash
cd backend

# Windows
copy .env.example .env

# macOS / Linux
cp .env.example .env
```

Open `backend/.env` and configure:

```env
# Database
DATABASE_URL=sqlite:///./plotline.db

# Security
SECRET_KEY=your-secret-key-here

# OpenRouter Vision LLM (required for AI analysis)
OPENROUTER_API_KEY=your-openrouter-api-key-here
OPENROUTER_MODEL=google/gemma-3-4b-it

# Storage paths (optional — defaults shown)
UPLOAD_DIR=uploads
OUTPUT_DIR=outputs
```

Get your OpenRouter API key at https://openrouter.ai

---

## 🔌 Optional Components

The core pipeline runs with OpenCV only. The following modules extend detection capability.

### PaddleOCR — text extraction from survey images

```bash
pip install -r requirements-ocr.txt
```

Add to `.env`:
```env
OCR_ENABLED=true
```

### YOLO — deep learning plot detection

```bash
pip install -r requirements-yolo.txt
```

Add to `.env`:
```env
YOLO_ENABLED=true
YOLO_MODEL_PATH=path/to/your/model.pt
```

If neither is enabled, the pipeline runs with OpenCV and vision LLM only.

---

## ▶️ Running the Application

### Option 1 — Windows one-click launcher

Double-click `run-app.bat` from the project root. This opens the backend on port 8000 and the frontend on port 5173 in separate terminals and launches the browser.

### Option 2 — Manual

**Backend:**
```bash
cd backend
.venv\Scripts\activate        # Windows
source .venv/bin/activate     # macOS / Linux
python run.py
```

**Frontend (separate terminal):**
```bash
cd frontend
npm run dev
```

---

## 🌐 Accessing the App

| Service | URL |
|---------|-----|
| Frontend Studio | http://localhost:5173 |
| Backend API | http://localhost:8000 |
| Swagger API Docs | http://localhost:8000/docs |
| ReDoc API Docs | http://localhost:8000/redoc |

---

## 📡 API Reference

All routes are prefixed with `/api`.

| Method | Route | Description |
|--------|-------|-------------|
| POST | `/api/upload` | Upload a survey image |
| POST | `/api/analysis/run` | Trigger analysis pipeline |
| GET | `/api/analysis/{id}` | Poll analysis status |
| GET | `/api/images/original/{id}` | Serve original image |
| GET | `/api/images/preprocessed/{id}` | Serve preprocessed image |
| GET | `/api/images/annotated/{id}` | Serve annotated output |
| GET | `/api/plots/{project_id}` | List detected plots |
| PUT | `/api/plots/{plot_id}` | Update plot attributes |
| GET | `/api/features/{project_id}` | List survey features |
| POST | `/api/geometry/trace` | Trace a plot boundary |
| PUT | `/api/geometry/vertex` | Edit a vertex |
| POST | `/api/calibration/set` | Set scale calibration |
| GET | `/api/projects` | List all projects |
| POST | `/api/projects` | Create a project |
| POST | `/api/export/{project_id}` | Export results |

Full interactive documentation is available at http://localhost:8000/docs when the backend is running.

---

## 🧪 Running Tests

```bash
cd backend
.venv\Scripts\activate

# Run full test suite
pytest

# Run with coverage
pytest --cov=app tests/

# Run a specific file
pytest tests/test_end_to_end_pipeline.py -v

# Verbose output
pytest -v
```

Expected coverage: approximately 85% across pipeline services.

---

## 📤 Export Formats

| Format | Description |
|--------|-------------|
| PNG | Annotated image with plot boundaries overlaid |
| PDF | Report with layout and extracted data |
| DXF | AutoCAD-compatible vector drawing |
| SVG | Scalable vector format for web or print |

---

## ⚠️ Limitations

- Detection accuracy depends on scan quality and layout complexity.
- Very low resolution or heavily distorted scans may produce incomplete detections.
- OCR accuracy is affected by handwritten labels and poor contrast.
- Vision LLM analysis requires an active OpenRouter API key and internet access.
- The SQLite database is suitable for local use. High-concurrency or multi-user deployments would require a production database.
- YOLO detection requires a separately trained model file not included in this repository.

---

## 🔮 Potential Future Improvements

- Docker containerisation for consistent cross-platform deployment.
- CI/CD pipeline with automated testing on push.
- Support for batch processing of multiple survey images.
- Improved handwritten label recognition.
- PostgreSQL support for production deployments.
- Role-based access for multi-user environments.
- Georeferencing support for GPS-coordinate-linked exports.

---

## 📄 License

This project was developed as a final-year B.Tech project at Kalasalingam Academy of Research and Education, Department of Computer Science and Engineering (Cybersecurity).

---

## ⚠️ Disclaimer

AI Plot Layout v2 is a research and academic project. Detection results are probabilistic. The system is not a replacement for professional surveying software or legally verified land records. Always verify extracted plot data against original source documents before use in any official or legal context.
