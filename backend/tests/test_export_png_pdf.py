import io
import json
import uuid

import pytest
from PIL import Image

from app.database.models import AnalysisResult, Document, Geometry, Plot, SurveyFeature, Validation
from app.services.export_generators import generate_pdf, generate_png, generate_svg
from app.services.export_service import validate_export


def _build_mixed_analysis():
    """Create an analysis with an AI-detected plot on the left, a manual plot on the right, and a road."""
    analysis_id = str(uuid.uuid4())
    analysis = AnalysisResult(id=analysis_id, document_id=str(uuid.uuid4()), status="completed")

    ai_plot = Plot(
        id="p-ai",
        analysis_id=analysis_id,
        plot_number="101",
        status="detected",
        plot_number_source="ocr",
    )
    ai_plot.geometry = Geometry(
        id="g-ai",
        plot_id="p-ai",
        source="image_detected",
        pixel_coordinates_json=json.dumps([[100, 100], [400, 100], [400, 400], [100, 400]]),
    )
    # Even with a dimension validation error, export should warn (not block PDF/PNG)
    ai_plot.validation = Validation(
        id="v-ai",
        plot_id="p-ai",
        status="error",
        warnings_json=json.dumps(["Dimension area mismatch"]),
    )

    manual_plot = Plot(
        id="p-man",
        analysis_id=analysis_id,
        plot_number="102",
        status="manual",
        plot_number_source="user",
    )
    manual_plot.geometry = Geometry(
        id="g-man",
        plot_id="p-man",
        source="manual",
        pixel_coordinates_json=json.dumps([[600, 100], [900, 100], [900, 400], [600, 400]]),
    )

    road = SurveyFeature(
        id="f-road",
        analysis_id=analysis_id,
        feature_type="road",
        label="12M ROAD",
        source="vision",
        geometry_json=json.dumps({
            "type": "LineString",
            "coordinates": [[100, 500], [900, 500]],
            "coordinate_space": "image_pixels",
        }),
        review_status="confirmed",
    )

    analysis.plots = [ai_plot, manual_plot]
    analysis.features = [road]
    analysis.calibration = None
    return analysis


def test_png_renders_both_ai_detected_and_manual_plots():
    analysis = _build_mixed_analysis()

    # 1. Both AI and manual plots enabled
    png_both = generate_png(analysis, include_ai=True, include_manual=True, include_features=True, width=1200)
    assert png_both.startswith(b"\x89PNG\r\n\x1a\n")
    img_both = Image.open(io.BytesIO(png_both))
    assert img_both.size == (1200, 840)

    # Check pixel color counts in left half (AI plot) vs right half (Manual plot)
    left_crop = img_both.crop((100, 120, 580, 550))
    right_crop = img_both.crop((620, 120, 1100, 550))
    ai_border_pixels = sum(1 for r, g, b in left_crop.getdata() if (r, g, b) == (43, 107, 89))
    manual_border_pixels = sum(1 for r, g, b in right_crop.getdata() if (r, g, b) == (22, 101, 52))
    assert ai_border_pixels > 100, "AI-detected plot must be rendered in PNG"
    assert manual_border_pixels > 100, "Manually edited plot must be rendered in PNG"

    # 2. Export setting: include_ai=False hides AI plot while keeping manual plot
    png_no_ai = generate_png(analysis, include_ai=False, include_manual=True, include_features=True, width=1200)
    img_no_ai = Image.open(io.BytesIO(png_no_ai))
    left_no_ai = img_no_ai.crop((100, 120, 580, 550))
    ai_border_when_off = sum(1 for r, g, b in left_no_ai.getdata() if (r, g, b) == (43, 107, 89))
    assert ai_border_when_off == 0


def test_validate_export_allows_pdf_when_only_dimension_warnings_exist():
    analysis = _build_mixed_analysis()
    val = validate_export(analysis)
    assert val["status"] == "warning"
    assert len(val["warnings"]) >= 1

    pdf_bytes = generate_pdf(analysis)
    assert pdf_bytes.startswith(b"%PDF")
    assert len(pdf_bytes) > 1000

    svg_text = generate_svg(analysis)
    assert "PLOT 101" in svg_text
    assert "PLOT 102" in svg_text


@pytest.mark.asyncio
async def test_export_png_and_pdf_endpoints(db_session):
    from httpx import ASGITransport, AsyncClient
    from app.database.engine import get_db
    from app.main import app

    async def override_get_db():
        yield db_session

    app.dependency_overrides[get_db] = override_get_db
    try:
        doc_id = str(uuid.uuid4())
        analysis_id = str(uuid.uuid4())
        doc = Document(
            id=doc_id,
            original_filename="export_test.png",
            safe_filename="export_test.png",
            file_path="uploads/nonexistent.png",
            file_type="image/png",
            file_size=100,
            image_width_px=1000,
            image_height_px=1000,
            status="completed",
        )
        analysis = AnalysisResult(id=analysis_id, document_id=doc_id, status="completed")
        ai_plot = Plot(
            id=str(uuid.uuid4()),
            analysis_id=analysis_id,
            plot_number="A1",
            status="detected",
            plot_number_source="ocr",
        )
        ai_geom = Geometry(
            id=str(uuid.uuid4()),
            plot_id=ai_plot.id,
            source="image_detected",
            pixel_coordinates_json=json.dumps([[50, 50], [300, 50], [300, 300], [50, 300]]),
        )
        ai_plot.geometry = ai_geom

        man_plot = Plot(
            id=str(uuid.uuid4()),
            analysis_id=analysis_id,
            plot_number="M2",
            status="manual",
            plot_number_source="user",
        )
        man_geom = Geometry(
            id=str(uuid.uuid4()),
            plot_id=man_plot.id,
            source="manual",
            pixel_coordinates_json=json.dumps([[450, 50], [750, 50], [750, 300], [450, 300]]),
        )
        man_plot.geometry = man_geom

        db_session.add_all([doc, analysis, ai_plot, ai_geom, man_plot, man_geom])
        await db_session.commit()

        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            status_resp = await client.get(f"/api/export/{analysis_id}/status")
            assert status_resp.status_code == 200
            assert status_resp.json()["status"] == "ready"

            png_resp = await client.get(
                f"/api/export/{analysis_id}/png",
                params={"include_ai": True, "include_manual": True, "width": 1200},
            )
            assert png_resp.status_code == 200
            assert png_resp.headers["content-type"] == "image/png"
            assert png_resp.content.startswith(b"\x89PNG\r\n\x1a\n")

            pdf_resp = await client.get(f"/api/export/{analysis_id}/pdf")
            assert pdf_resp.status_code == 200
            assert pdf_resp.headers["content-type"] == "application/pdf"
            assert pdf_resp.content.startswith(b"%PDF")
    finally:
        app.dependency_overrides.clear()
