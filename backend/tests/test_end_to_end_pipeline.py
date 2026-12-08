import os
import json
import pytest
import uuid
from pathlib import Path
from sqlalchemy import select
from httpx import AsyncClient, ASGITransport

from app.main import app
from app.database.engine import get_db
from app.database.models import Document, AnalysisResult, Plot, Geometry, ManualCorrection
from app.services.opencv_service import detect_geometry_candidates
from app.services.feature_service import extract_survey_features
from app.services.fusion_service import run_evidence_fusion
from app.services.geometry_service import reconstruct_geometry
from app.services.calibration_service import calibrate_coordinates, apply_calibration
from app.services.export_service import fetch_authoritative_survey, validate_export
from app.services.export_generators import generate_svg, generate_pdf, generate_geojson, generate_dxf

SURVEY_IMG_PATH = Path("backend/uploads/Surveyor_Plot_Layout_35ab85f3-d9ae-4cd0-8446-839944c45d07.png")
if not SURVEY_IMG_PATH.exists():
    SURVEY_IMG_PATH = Path("uploads/Surveyor_Plot_Layout_35ab85f3-d9ae-4cd0-8446-839944c45d07.png")

@pytest.mark.asyncio
async def test_end_to_end_geometry_and_exports(db_session):
    if not SURVEY_IMG_PATH.exists():
        pytest.skip("Reference survey image not found on disk")

    # 1. Create Document and Analysis
    doc_id = str(uuid.uuid4())
    analysis_id = str(uuid.uuid4())
    doc = Document(
        id=doc_id,
        original_filename="Surveyor_Plot_Layout.png",
        safe_filename="Surveyor_Plot_Layout.png",
        file_path=str(SURVEY_IMG_PATH.resolve()),
        file_type="png",
        file_size=SURVEY_IMG_PATH.stat().st_size,
        status="uploaded"
    )
    analysis = AnalysisResult(
        id=analysis_id,
        document_id=doc_id,
        status="pending"
    )
    db_session.add(doc)
    db_session.add(analysis)
    await db_session.flush()

    # 2. OpenCV Candidate Detection
    candidates = await detect_geometry_candidates(str(SURVEY_IMG_PATH.resolve()), analysis_id, db_session)
    assert len(candidates) > 10, "OpenCV should detect candidates on the real survey layout"

    # 3. Simulate OCR results matching the 16 plots in the survey
    # Plot numbers 101-116
    ocr_items = []
    # Find candidate centroids to place OCR labels inside real candidate boxes
    for idx, c in enumerate(candidates[:16]):
        pts = c["pixel_coordinates"]
        cx = sum(p[0] for p in pts) / len(pts)
        cy = sum(p[1] for p in pts) / len(pts)
        pnum = str(101 + idx)
        ocr_items.append({
            "text": f"Plot {pnum}",
            "confidence": 0.95,
            "center": [cx, cy],
            "bbox": [cx - 20, cy - 10, cx + 20, cy + 10]
        })

    # Add road and park features
    ocr_items.append({
        "text": "12 M WIDE ROAD",
        "confidence": 0.92,
        "center": [100.0, 100.0],
        "bbox": [80.0, 90.0, 120.0, 110.0]
    })
    ocr_items.append({
        "text": "PARK",
        "confidence": 0.88,
        "center": [200.0, 200.0],
        "bbox": [180.0, 190.0, 220.0, 210.0]
    })

    # 4. Feature Extraction (runs BEFORE geometry reconstruction)
    features = await extract_survey_features(analysis_id, ocr_items, None, db_session)
    assert len(features) >= 2, "Should extract ROAD and PARK features"
    feature_types = [f["feature_type"] for f in features]
    assert "road" in feature_types
    assert "park_green_area" in feature_types

    # 5. Evidence Fusion
    fusion_result = await run_evidence_fusion(
        analysis_id=analysis_id,
        ocr_results=ocr_items,
        cv_candidates=candidates,
        yolo_detections=[],
        llm_result=None,
        target_plot_number=None,
        db=db_session
    )
    assert fusion_result is not None
    assert len(fusion_result.get("plot_labels", [])) >= 10, "Fusion should recognize multiple plots"

    # 6. Geometry Reconstruction
    geom_result = await reconstruct_geometry(analysis_id, fusion_result, db_session)
    assert geom_result is not None

    # Verify plots in database
    db_plots = (await db_session.execute(
        select(Plot).where(Plot.analysis_id == analysis_id)
    )).scalars().all()
    assert len(db_plots) >= 10

    # 7. Coordinate Calibration
    calib = await calibrate_coordinates(analysis_id, db_session)
    assert calib is not None
    await apply_calibration(analysis_id, db_session)

    # 8. Export Validation and Generation
    auth_survey = await fetch_authoritative_survey(analysis_id, db_session)
    val = validate_export(auth_survey)
    assert val["status"] in ("ready", "warning"), f"Export should not be blocked: {val}"

    # Generate all 4 export formats
    svg = generate_svg(auth_survey)
    assert "<svg" in svg
    assert "</svg>" in svg

    pdf = generate_pdf(auth_survey)
    assert isinstance(pdf, bytes)
    assert pdf.startswith(b"%PDF")

    geojson = generate_geojson(auth_survey)
    assert geojson["type"] == "FeatureCollection"
    assert len(geojson["features"]) >= 10

    dxf = generate_dxf(auth_survey)
    assert isinstance(dxf, bytes)
    assert len(dxf) > 200

    # 9. Test Manual Correction Persistence & Propagation
    target_plot = next(p for p in auth_survey.plots if p.geometry and p.geometry.pixel_coordinates_json)
    assert target_plot is not None, "At least one plot must have reconstructed geometry"
    initial_geom = json.loads(target_plot.geometry.pixel_coordinates_json)
    # Modify one vertex
    new_geom = [list(pt) for pt in initial_geom]
    new_geom[0] = [new_geom[0][0] + 5.0, new_geom[0][1] + 5.0]

    # Apply manual correction
    target_plot.geometry.pixel_coordinates_json = json.dumps(new_geom)
    target_plot.status = "manual"
    correction = ManualCorrection(
        id=str(uuid.uuid4()),
        analysis_id=analysis_id,
        plot_id=target_plot.id,
        operation="geometry_edit",
        previous_geometry_json=json.dumps({"pixel_coordinates": initial_geom}),
        new_geometry_json=json.dumps({"pixel_coordinates": new_geom}),
        correction_source="user"
    )
    db_session.add(correction)
    await db_session.flush()

    # Re-fetch authoritative survey
    updated_survey = await fetch_authoritative_survey(analysis_id, db_session)
    updated_plot = next(p for p in updated_survey.plots if p.id == target_plot.id)
    assert updated_plot.status == "manual"
    assert json.loads(updated_plot.geometry.pixel_coordinates_json) == new_geom

    # Ensure export reflects the corrected geometry
    updated_geojson = generate_geojson(updated_survey)
    target_feat = next(
        f for f in updated_geojson["features"]
        if f["properties"].get("plot_number") == target_plot.plot_number
    )
    assert target_feat["properties"]["review_status"] == "MANUALLY_CORRECTED"


@pytest.mark.asyncio
async def test_survey_isolation_guarantee(db_session):
    # Survey A
    doc_a = Document(
        id="doc-a", original_filename="a.png", safe_filename="a.png",
        file_path="uploads/a.png", file_type="png", file_size=1000
    )
    analysis_a = AnalysisResult(id="analysis-a", document_id="doc-a")
    plot_a = Plot(id="plot-a1", analysis_id="analysis-a", plot_number="A1", status="detected")
    geom_a = Geometry(id="geom-a1", plot_id="plot-a1", pixel_coordinates_json="[[0,0],[10,0],[10,10],[0,10]]")
    plot_a.geometry = geom_a
    db_session.add_all([doc_a, analysis_a, plot_a, geom_a])

    # Survey B
    doc_b = Document(
        id="doc-b", original_filename="b.png", safe_filename="b.png",
        file_path="uploads/b.png", file_type="png", file_size=1000
    )
    analysis_b = AnalysisResult(id="analysis-b", document_id="doc-b")
    plot_b = Plot(id="plot-b1", analysis_id="analysis-b", plot_number="B1", status="detected")
    geom_b = Geometry(id="geom-b1", plot_id="plot-b1", pixel_coordinates_json="[[50,50],[60,50],[60,60],[50,60]]")
    plot_b.geometry = geom_b
    db_session.add_all([doc_b, analysis_b, plot_b, geom_b])
    await db_session.flush()

    survey_a = await fetch_authoritative_survey("analysis-a", db_session)
    survey_b = await fetch_authoritative_survey("analysis-b", db_session)

    assert len(survey_a.plots) == 1
    assert survey_a.plots[0].plot_number == "A1"
    assert len(survey_b.plots) == 1
    assert survey_b.plots[0].plot_number == "B1"

    # Verify plot_id fallback in fetch_authoritative_survey
    survey_from_plot_id = await fetch_authoritative_survey("plot-a1", db_session)
    assert survey_from_plot_id.id == "analysis-a"
