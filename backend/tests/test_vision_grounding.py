import uuid

import pytest

from app.database.models import AnalysisResult, Document, Plot
from app.services.feature_service import extract_survey_features
from app.services.geometry_service import _synthesize_rectangle, reconstruct_geometry
from app.services.vision_service import _validate_observations, box_2d_to_pixel_rect


def test_validate_observations_preserves_valid_box_2d_and_filters_invalid():
    result = _validate_observations({
        "plots": [
            {"plot_number": "101", "confidence": 0.9, "box_2d": [100, 200, 400, 500]},
            {"plot_number": "102", "confidence": 0.8, "box_2d": [100, 200, 102, 202]},  # too small
            {"plot_number": "103", "confidence": 0.8, "box_2d": [500, 200, 400, 500]},  # inverted
        ],
        "features": [
            {"type": "road", "label": "Main Road", "confidence": 0.85, "box_2d": [0, 0, 100, 1000]},
        ],
        "relationships": [],
        "uncertain_items": [],
    })
    assert result["plots"][0]["box_2d"] == [100, 200, 400, 500]
    assert result["plots"][1]["box_2d"] is None
    assert result["plots"][2]["box_2d"] is None
    assert result["features"][0]["box_2d"] == [0, 0, 100, 1000]


def test_box_2d_to_pixel_rect_converts_normalized_coords():
    rect = box_2d_to_pixel_rect([100, 200, 500, 800], 1000, 2000)
    assert rect == [
        [200.0, 200.0],
        [800.0, 200.0],
        [800.0, 1000.0],
        [200.0, 1000.0],
    ]


def test_synthesize_rectangle_clamps_to_image_bounds():
    rect = _synthesize_rectangle([20.0, 20.0], 10.0, 10.0, 10.0, 200, 200)
    assert rect is not None
    xs = [p[0] for p in rect]
    ys = [p[1] for p in rect]
    assert min(xs) >= 0.0 and min(ys) >= 0.0
    assert max(xs) <= 200.0 and max(ys) <= 200.0


@pytest.mark.asyncio
async def test_reconstruct_geometry_falls_back_to_vision_bbox_when_cv_misses(db_session):
    doc_id = str(uuid.uuid4())
    analysis_id = str(uuid.uuid4())
    plot_id = str(uuid.uuid4())

    doc = Document(
        id=doc_id,
        safe_filename="test_vision_fallback.png",
        original_filename="test_vision_fallback.png",
        file_path="uploads/nonexistent.png",
        file_type="image/png",
        file_size=100,
        image_width_px=1000,
        image_height_px=1000,
        status="processing",
    )
    analysis = AnalysisResult(id=analysis_id, document_id=doc_id, status="running")
    plot = Plot(
        id=plot_id,
        analysis_id=analysis_id,
        plot_number="P-12",
        is_target=True,
        status="uncertain",
        plot_number_source="ocr",
        plot_number_confidence=0.95,
    )
    db_session.add_all([doc, analysis, plot])
    await db_session.commit()

    fusion_result = {
        "plot_id": plot_id,
        "plot_number": "P-12",
        "plot_labels": [{"number": "P-12", "center": [350.0, 250.0], "confidence": 0.95}],
        "vision_plot_boxes": {"p-12": [100, 200, 400, 500]},
        "vision_feature_boxes": [],
    }

    res = await reconstruct_geometry(analysis_id, fusion_result, db_session)
    await db_session.commit()

    assert res is not None
    assert res["geometry_created"] is True
    assert res["geometry_source"] == "vision_bbox"
    assert res["associated_plot_geometries"] == 1


@pytest.mark.asyncio
async def test_extract_survey_features_renders_vision_box_2d_polygon(db_session):
    doc_id = str(uuid.uuid4())
    analysis_id = str(uuid.uuid4())

    doc = Document(
        id=doc_id,
        safe_filename="test_vision_feat.png",
        original_filename="test_vision_feat.png",
        file_path="uploads/nonexistent.png",
        file_type="image/png",
        file_size=100,
        image_width_px=1000,
        image_height_px=800,
        status="processing",
    )
    analysis = AnalysisResult(id=analysis_id, document_id=doc_id, status="running")
    db_session.add_all([doc, analysis])
    await db_session.commit()

    llm_result = {
        "features": [
            {
                "type": "road",
                "label": "12M Road",
                "confidence": 0.88,
                "evidence": [],
                "box_2d": [0, 100, 100, 900],
            }
        ],
        "feature_flags": {"road_detected": True},
    }
    feats = await extract_survey_features(analysis_id, [], llm_result, db_session)
    assert len(feats) == 1
    assert feats[0]["source"] == "vision"
    assert feats[0]["geometry"] is not None
    assert feats[0]["geometry"]["type"] == "Polygon"
    assert feats[0]["geometry"]["coordinate_space"] == "image_pixels"
    ring = feats[0]["geometry"]["coordinates"][0]
    assert ring == [[100.0, 0.0], [900.0, 0.0], [900.0, 80.0], [100.0, 80.0]]


@pytest.mark.asyncio
async def test_manual_geometry_correction_and_create_plot_endpoints(db_session):
    from httpx import ASGITransport, AsyncClient
    from app.database.engine import get_db
    from app.main import app

    async def override_get_db():
        yield db_session

    app.dependency_overrides[get_db] = override_get_db
    try:
        doc_id = str(uuid.uuid4())
        analysis_id = str(uuid.uuid4())
        plot_id = str(uuid.uuid4())

        doc = Document(
            id=doc_id,
            original_filename="test_manual.png",
            safe_filename="test_manual.png",
            file_path="uploads/nonexistent.png",
            file_type="image/png",
            file_size=100,
            image_width_px=1000,
            image_height_px=1000,
            status="completed",
        )
        analysis = AnalysisResult(id=analysis_id, document_id=doc_id, status="completed")
        plot = Plot(
            id=plot_id,
            analysis_id=analysis_id,
            plot_number="101",
            is_target=True,
            status="detected",
            plot_number_source="ocr",
            plot_number_confidence=0.95,
        )
        db_session.add_all([doc, analysis, plot])
        await db_session.commit()

        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            # 1. Save manual boundary for existing plot
            resp = await client.post(
                f"/api/geometry/{plot_id}/correct",
                json={
                    "pixel_coordinates": [[10, 10], [200, 10], [200, 200], [10, 200]],
                    "note": "Manual trace",
                },
            )
            assert resp.status_code == 200, resp.text
            assert resp.json()["geometry"]["source"] == "manual"

            # 2. Manually add a new plot (even if it overlaps plot 101, should save with warning, not 409)
            create_resp = await client.post(
                "/api/plots",
                json={
                    "analysis_id": analysis_id,
                    "plot_number": "102",
                    "pixel_coordinates": [[150, 150], [350, 150], [350, 350], [150, 350]],
                },
            )
            assert create_resp.status_code == 201, create_resp.text
            assert create_resp.json()["plot_number"] == "102"
            assert create_resp.json()["status"] == "manual"
    finally:
        app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_create_and_edit_road_feature_endpoints(db_session):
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
            original_filename="test_road.png",
            safe_filename="test_road.png",
            file_path="uploads/nonexistent.png",
            file_type="image/png",
            file_size=100,
            image_width_px=1000,
            image_height_px=1000,
            status="completed",
        )
        analysis = AnalysisResult(id=analysis_id, document_id=doc_id, status="completed")
        db_session.add_all([doc, analysis])
        await db_session.commit()

        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            # 1. Create a road as LineString
            create_resp = await client.post(
                "/api/features",
                json={
                    "analysis_id": analysis_id,
                    "feature_type": "road",
                    "label": "12M Wide Road",
                    "geometry": {
                        "type": "LineString",
                        "coordinates": [[10, 50], [900, 50]],
                        "coordinate_space": "image_pixels",
                    },
                },
            )
            assert create_resp.status_code == 201, create_resp.text
            feat = create_resp.json()
            assert feat["feature_type"] == "road"
            assert feat["label"] == "12M Wide Road"
            assert feat["geometry"]["type"] == "LineString"

            # 2. Edit road into a Polygon
            patch_resp = await client.patch(
                f"/api/features/{feat['id']}",
                json={
                    "geometry": {
                        "type": "Polygon",
                        "coordinates": [[[10, 40], [900, 40], [900, 80], [10, 80]]],
                        "coordinate_space": "image_pixels",
                    },
                    "review_status": "confirmed",
                },
            )
            assert patch_resp.status_code == 200, patch_resp.text
            assert patch_resp.json()["geometry"]["type"] == "Polygon"
            assert patch_resp.json()["source"] == "manual"
    finally:
        app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_delete_plot_and_feature_endpoints(db_session):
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
            original_filename="test_delete.png",
            safe_filename="test_delete.png",
            file_path="uploads/nonexistent.png",
            file_type="image/png",
            file_size=100,
            image_width_px=1000,
            image_height_px=1000,
            status="completed",
        )
        analysis = AnalysisResult(id=analysis_id, document_id=doc_id, status="completed")
        db_session.add_all([doc, analysis])
        await db_session.commit()

        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            p_resp = await client.post(
                "/api/plots",
                json={"analysis_id": analysis_id, "plot_number": "999"},
            )
            assert p_resp.status_code == 201
            pid = p_resp.json()["id"]

            f_resp = await client.post(
                "/api/features",
                json={"analysis_id": analysis_id, "feature_type": "road", "label": "Temp Road"},
            )
            assert f_resp.status_code == 201
            fid = f_resp.json()["id"]

            del_p = await client.delete(f"/api/plots/{pid}")
            assert del_p.status_code == 200
            assert del_p.json()["deleted"] is True

            del_f = await client.delete(f"/api/features/{fid}")
            assert del_f.status_code == 200
            assert del_f.json()["deleted"] is True
    finally:
        app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_reconstruct_geometry_builds_road_corridor_from_ocr_bbox(db_session):
    import json
    from app.database.models import OCRResult, SurveyFeature
    from app.services.geometry_service import reconstruct_geometry

    doc_id = str(uuid.uuid4())
    analysis_id = str(uuid.uuid4())
    doc = Document(
        id=doc_id,
        original_filename="test_road_corridor.png",
        safe_filename="test_road_corridor.png",
        file_path="uploads/nonexistent.png",
        file_type="image/png",
        file_size=100,
        image_width_px=1000,
        image_height_px=1000,
        status="completed",
    )
    analysis = AnalysisResult(id=analysis_id, document_id=doc_id, status="completed")
    # Plot occupies x=[750, 950], y=[50, 300] so horizontal road at y=[460, 490] can expand cleanly,
    # while vertical road at x=[810, 840] would overlap plot if expanded vertically.
    plot = Plot(
        id=str(uuid.uuid4()),
        analysis_id=analysis_id,
        plot_number="1",
        is_target=True,
        status="detected",
    )
    ocr_plot = OCRResult(
        id=str(uuid.uuid4()),
        analysis_id=analysis_id,
        text="1",
        confidence=0.99,
        bbox_json=json.dumps([800, 100, 850, 150]),
        center_json=json.dumps([825.0, 125.0]),
    )
    ocr_h_road = OCRResult(
        id=str(uuid.uuid4()),
        analysis_id=analysis_id,
        text="30FT WIDE ROAD",
        confidence=0.98,
        bbox_json=json.dumps([300, 460, 700, 490]),
        center_json=json.dumps([500.0, 475.0]),
    )
    ocr_v_road = OCRResult(
        id=str(uuid.uuid4()),
        analysis_id=analysis_id,
        text="CROSS STREET",
        confidence=0.97,
        bbox_json=json.dumps([810, 520, 840, 880]),
        center_json=json.dumps([825.0, 700.0]),
    )
    feat_h = SurveyFeature(
        id=str(uuid.uuid4()),
        analysis_id=analysis_id,
        feature_type="road",
        label="30FT WIDE ROAD",
        confidence=0.98,
        source="ocr",
        geometry_json=json.dumps({"type": "Point", "coordinates": [500.0, 475.0], "coordinate_space": "image_pixels"}),
    )
    feat_v = SurveyFeature(
        id=str(uuid.uuid4()),
        analysis_id=analysis_id,
        feature_type="road",
        label="CROSS STREET",
        confidence=0.97,
        source="ocr",
        geometry_json=json.dumps({"type": "Point", "coordinates": [825.0, 700.0], "coordinate_space": "image_pixels"}),
    )
    db_session.add_all([doc, analysis, plot, ocr_plot, ocr_h_road, ocr_v_road, feat_h, feat_v])
    await db_session.commit()

    fusion_result = {
        "plot_id": plot.id,
        "plot_number": "1",
        "plot_labels": [{"number": "1", "center": [825.0, 125.0], "confidence": 0.99}],
        "vision_plot_boxes": {"1": [50, 750, 300, 950]},
        "vision_feature_boxes": [],
    }

    await reconstruct_geometry(analysis_id, fusion_result, db_session)
    await db_session.commit()
    await db_session.refresh(feat_h)
    await db_session.refresh(feat_v)

    geom_h = json.loads(feat_h.geometry_json)
    geom_v = json.loads(feat_v.geometry_json)
    assert geom_h["type"] == "Polygon"
    assert geom_v["type"] == "Polygon"
    # Horizontal road has no plot at y=460..490, so it expands to full width [0, 1000]
    xs_h = [pt[0] for pt in geom_h["coordinates"][0]]
    assert min(xs_h) == 0.0 and max(xs_h) == 1000.0
    # Vertical road would overlap plot at y=50..300 if expanded, so it stays bounded near y=500..900
    ys_v = [pt[1] for pt in geom_v["coordinates"][0]]
    assert min(ys_v) >= 480.0 and max(ys_v) <= 920.0
