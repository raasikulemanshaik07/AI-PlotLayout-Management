from app.services.geometry_service import _candidate_for_label


def _candidate(points, area):
    return {"pixel_coordinates": points, "area_pixels": area}


def test_plot_label_inside_one_candidate_selects_that_outline():
    outline = _candidate([[10, 10], [110, 10], [110, 110], [10, 110]], 10_000)

    assert _candidate_for_label([60, 60], [outline], page_area=1_000_000) is outline


def test_plot_label_inside_multiple_distinct_outlines_is_ambiguous():
    inner = _candidate([[20, 20], [100, 20], [100, 100], [20, 100]], 6_400)
    outer = _candidate([[10, 10], [120, 10], [120, 120], [10, 120]], 12_100)

    assert _candidate_for_label([60, 60], [inner, outer], page_area=1_000_000) is None


def test_duplicate_contour_candidates_with_same_bounds_are_deduplicated():
    small = _candidate([[10, 10], [110, 10], [110, 110], [10, 110]], 9_800)
    best = _candidate([[10, 10], [110, 10], [110, 110], [10, 110]], 10_000)

    assert _candidate_for_label([60, 60], [small, best], page_area=1_000_000) is best


def test_page_frame_and_tiny_contours_are_not_plot_outlines():
    page_frame = _candidate([[0, 0], [1000, 0], [1000, 1000], [0, 1000]], 900_000)
    tiny = _candidate([[49, 49], [51, 49], [51, 51], [49, 51]], 4)

    assert _candidate_for_label([50, 50], [page_frame, tiny], page_area=1_000_000) is None


def test_collinear_segment_merging_and_ocr_line_classification():
    from app.services.opencv_service import _classify_line_segment, _deduplicate_segments, _try_merge_collinear

    # Overlapping double wall lines within 4 px merge to union endpoints without extending gaps
    merged = _try_merge_collinear((10, 100, 400, 100), (20, 103, 420, 103))
    assert merged == (10, 100, 420, 100)
    # Parallel curb lines 20 px apart stay distinct (never collapsed)
    assert _try_merge_collinear((10, 100, 400, 100), (10, 120, 400, 120)) is None

    deduped = _deduplicate_segments([(10, 100, 400, 100), (20, 103, 420, 103), (10, 120, 400, 120)])
    assert len(deduped) == 2

    zones = [
        {"bbox": [100.0, 200.0, 180.0, 225.0], "kind": "dimension"},
        {"bbox": [300.0, 400.0, 500.0, 430.0], "kind": "road"},
    ]
    assert _classify_line_segment((110, 212, 170, 212), 1000, 1000, zones) == "dimension_line"
    assert _classify_line_segment((310, 415, 490, 415), 1000, 1000, zones) == "road_feature"
    assert _classify_line_segment((10, 50, 10, 400), 1000, 1000, zones) == "outer_boundary"
    assert _classify_line_segment((250, 150, 550, 150), 1000, 1000, zones) == "internal_plot"
