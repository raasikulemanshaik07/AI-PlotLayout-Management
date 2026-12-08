import asyncio
import json
import uuid
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

import cv2
import httpx
import numpy as np
import pytest
from httpx import ASGITransport, AsyncClient

from app.database.engine import get_db
from app.database.models import AnalysisResult, Document, Geometry, Plot, SurveyFeature
from app.main import app
from app.services.export_generators import generate_dxf, generate_geojson, generate_pdf, generate_png, generate_svg
from app.services.opencv_service import detect_geometry_candidates
from app.services.preprocessing import preprocess_image
from app.services.vision_service import run_vision_llm


# ── 1. Adversarial API & Validation Stress Tests ──────────────────────────────

@pytest.mark.asyncio
async def test_stress_invalid_uploads_and_not_found_return_clean_4xx(db_session):
    async def override_get_db():
        yield db_session

    app.dependency_overrides[get_db] = override_get_db
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            # Corrupt bytes masquerading as PNG
            bad_upload = await client.post(
                "/api/upload",
                files={"file": ("corrupt.png", b"not-a-real-png-at-all", "image/png")},
            )
            assert bad_upload.status_code in (400, 415, 422), f"Unexpected {bad_upload.status_code}: {bad_upload.text}"

            # Unsupported extension
            txt_upload = await client.post(
                "/api/upload",
                files={"file": ("notes.txt", b"hello", "text/plain")},
            )
            assert txt_upload.status_code in (400, 415, 422)

            # 404s on missing resources (never 500)
            missing_id = str(uuid.uuid4())
            assert (await client.get(f"/api/analysis/{missing_id}")).status_code == 404
            assert (await client.delete(f"/api/plots/{missing_id}")).status_code == 404
            assert (await client.delete(f"/api/features/{missing_id}")).status_code == 404
            assert (await client.get(f"/api/export/{missing_id}/pdf")).status_code == 404
    finally:
        app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_stress_malformed_geometries_rejected_with_422(db_session):
    async def override_get_db():
        yield db_session

    app.dependency_overrides[get_db] = override_get_db
    try:
        doc_id = str(uuid.uuid4())
        analysis_id = str(uuid.uuid4())
        plot_id = str(uuid.uuid4())
        doc = Document(
            id=doc_id,
            original_filename="stress.png",
            safe_filename="stress.png",
            file_path="uploads/nonexistent.png",
            file_type="image/png",
            file_size=100,
            image_width_px=500,
            image_height_px=500,
            status="completed",
        )
        analysis = AnalysisResult(id=analysis_id, document_id=doc_id, status="completed")
        plot = Plot(id=plot_id, analysis_id=analysis_id, plot_number="S-1", status="detected")
        db_session.add_all([doc, analysis, plot])
        await db_session.commit()

        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            # Self-intersecting bow-tie polygon -> 422
            bowtie = await client.post(
                f"/api/geometry/{plot_id}/correct",
                json={"pixel_coordinates": [[0, 0], [100, 100], [100, 0], [0, 100]]},
            )
            assert bowtie.status_code == 422

            # Zero-area collinear polygon -> 422
            collinear = await client.post(
                f"/api/geometry/{plot_id}/correct",
                json={"pixel_coordinates": [[0, 0], [50, 0], [100, 0]]},
            )
            assert collinear.status_code == 422

            # Out-of-bounds feature coordinates -> 422
            oob_feat = await client.post(
                "/api/features",
                json={
                    "analysis_id": analysis_id,
                    "feature_type": "road",
                    "geometry": {
                        "type": "LineString",
                        "coordinates": [[-10, 10], [600, 10]],
                        "coordinate_space": "image_pixels",
                    },
                },
            )
            assert oob_feat.status_code == 422
    finally:
        app.dependency_overrides.clear()


# ── 2. Vision LLM Rate-Limit & Truncation Resilience ──────────────────────────

@pytest.mark.asyncio
async def test_stress_vision_llm_handles_429_and_recovers_on_fallback(tmp_path):
    img_path = tmp_path / "tiny.png"
    cv2.imwrite(str(img_path), np.full((100, 100, 3), 240, dtype=np.uint8))

    call_count = 0

    async def fake_post(url, headers=None, json=None):
        nonlocal call_count
        call_count += 1
        req = httpx.Request("POST", url)
        if call_count == 1:
            return httpx.Response(429, json={"error": {"message": "Rate limit exceeded"}}, request=req)
        return httpx.Response(
            200,
            json={
                "model": "nvidia/nemotron-3.5-super-vl:free",
                "choices": [{
                    "finish_reason": "stop",
                    "message": {
                        "content": '{"plots":[{"plot_number":"101","confidence":0.9,"box_2d":[100,100,400,400]}],"features":[],"relationships":[],"uncertain_items":[]}'
                    },
                }],
            },
            request=req,
        )

    async def fake_get(url, headers=None, params=None):
        req = httpx.Request("GET", url)
        if url.endswith("/models"):
            return httpx.Response(
                200,
                json={
                    "data": [{
                        "id": "nvidia/nemotron-3.5-super-vl:free",
                        "architecture": {"input_modalities": ["image", "text"]},
                        "pricing": {"prompt": "0", "completion": "0"},
                        "supported_parameters": ["response_format"],
                    }]
                },
                request=req,
            )
        return httpx.Response(
            200,
            json={"data": {"endpoints": [{"supported_parameters": ["response_format"]}], "architecture": {"input_modalities": ["image"]}}},
            request=req,
        )

    mock_client = MagicMock()
    mock_client.__aenter__ = AsyncMock(return_value=mock_client)
    mock_client.__aexit__ = AsyncMock(return_value=None)
    mock_client.post = AsyncMock(side_effect=fake_post)
    mock_client.get = AsyncMock(side_effect=fake_get)

    with patch("app.services.vision_service.settings.enable_llm", True), \
         patch("app.services.vision_service.settings.openrouter_api_key", "sk-test-key"), \
         patch("app.services.vision_service.settings.openrouter_vision_model", "openrouter/free"), \
         patch("app.services.vision_service.httpx.AsyncClient", return_value=mock_client):
        result = await run_vision_llm(str(img_path))

    assert result is not None
    assert call_count == 2
    assert len(result["plots"]) == 1
    assert result["plots"][0]["box_2d"] == [100, 100, 400, 400]


# ── 3. Preprocessing & OpenCV Edge-Case Stress Tests ──────────────────────────

@pytest.mark.asyncio
async def test_stress_preprocessing_and_opencv_on_extreme_images(tmp_path, db_session):
    doc_id = str(uuid.uuid4())
    analysis_id = str(uuid.uuid4())
    doc = Document(
        id=doc_id,
        original_filename="extreme.png",
        safe_filename="extreme.png",
        file_path=str(tmp_path / "blank.png"),
        file_type="image/png",
        file_size=100,
        image_width_px=200,
        image_height_px=200,
        status="processing",
    )
    analysis = AnalysisResult(id=analysis_id, document_id=doc_id, status="running")
    db_session.add_all([doc, analysis])
    await db_session.commit()

    # Blank white image, pure random noise image, and rotated rectangle image
    blank_path = tmp_path / "blank.png"
    noise_path = tmp_path / "noise.png"
    skew_path = tmp_path / "skew.png"

    cv2.imwrite(str(blank_path), np.full((200, 200, 3), 255, dtype=np.uint8))
    rng = np.random.default_rng(42)
    cv2.imwrite(str(noise_path), rng.integers(0, 256, size=(200, 200, 3), dtype=np.uint8))
    skew = np.full((300, 300, 3), 255, dtype=np.uint8)
    pts = np.array([[80, 40], [220, 70], [190, 220], [50, 190]], dtype=np.int32)
    cv2.polylines(skew, [pts], isClosed=True, color=(0, 0, 0), thickness=3)
    cv2.imwrite(str(skew_path), skew)

    for idx, p in enumerate([blank_path, noise_path, skew_path]):
        pre = await preprocess_image(str(p), f"{analysis_id}-{idx}")
        assert Path(pre).exists()
        candidates = await detect_geometry_candidates(pre, analysis_id, db_session)
        assert isinstance(candidates, list)


# ── 4. Export Stress Test (XSS/XML escaping, 60-vertex polygon, empty filters)

def test_stress_export_special_chars_complex_polygon_and_empty_filters():
    aid = str(uuid.uuid4())
    analysis = AnalysisResult(id=aid, document_id=str(uuid.uuid4()), status="completed")

    # 60-vertex circle-like polygon + special XML characters in plot number
    import math
    ring = [
        [250 + 150 * math.cos(2 * math.pi * i / 60), 250 + 150 * math.sin(2 * math.pi * i / 60)]
        for i in range(60)
    ]
    plot = Plot(id="p-complex", analysis_id=aid, plot_number='<Plot & "1">', status="detected")
    plot.geometry = Geometry(
        id="g-complex",
        plot_id="p-complex",
        source="image_detected",
        pixel_coordinates_json=json.dumps(ring),
    )
    feat = SurveyFeature(
        id="f-special",
        analysis_id=aid,
        feature_type="road",
        label='Road <East & "Main">',
        source="manual",
        geometry_json=json.dumps({
            "type": "Polygon",
            "coordinates": [[[10, 10], [490, 10], [490, 50], [10, 50]]],
            "coordinate_space": "image_pixels",
        }),
        review_status="confirmed",
    )
    analysis.plots = [plot]
    analysis.features = [feat]
    analysis.calibration = None

    svg = generate_svg(analysis)
    assert "&lt;Plot &amp;" in svg
    assert "<Plot &" not in svg

    png = generate_png(analysis, width=2400)
    assert png.startswith(b"\x89PNG\r\n\x1a\n")

    # Empty filter combination must not crash
    png_empty = generate_png(analysis, include_ai=False, include_manual=False, include_features=False)
    assert png_empty.startswith(b"\x89PNG\r\n\x1a\n")

    pdf = generate_pdf(analysis)
    assert pdf.startswith(b"%PDF")

    geo = generate_geojson(analysis)
    assert len(geo["features"]) == 2

    dxf = generate_dxf(analysis)
    assert len(dxf) > 200
