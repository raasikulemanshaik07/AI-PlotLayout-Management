from app.services.fusion_service import _classify, _plot_labels


def _ocr(text, center, confidence=0.99):
    return {"text": text, "center": center, "confidence": confidence}


def _outline(x1, y1=100, size=100, page=(1000, 1000)):
    points = [[x1, y1], [x1 + size, y1], [x1 + size, y1 + size], [x1, y1 + size]]
    return {
        "pixel_coordinates": points,
        "area_pixels": size * size,
        "image_size": list(page),
    }


def test_repeated_bare_numbers_inside_distinct_plot_contours_are_recognized():
    candidates = [_outline(100), _outline(300), _outline(500)]
    ocr = [
        _ocr("101", [150, 150]),
        _ocr("102", [350, 150]),
        _ocr("103", [550, 150]),
        # Shorter number tokens in one plot cannot outvote the repeated label series.
        _ocr("00", [160, 170]),
        _ocr("8", [170, 180]),
    ]

    labels = _plot_labels(ocr, candidates)

    assert [label["number"] for label in labels] == ["101", "102", "103"]
    assert [label["item"]["text"] for label in labels] == ["101", "102", "103"]


def test_two_bare_numbers_are_not_enough_to_infer_a_plot_series():
    ocr = [_ocr("101", [150, 150]), _ocr("102", [350, 150])]

    assert _plot_labels(ocr, [_outline(100), _outline(300)]) == []


def test_low_confidence_tokens_and_page_frame_do_not_create_plot_labels():
    page_frame = _outline(0, y1=0, size=950)
    ocr = [
        _ocr("101", [150, 150], confidence=0.89),
        _ocr("102", [350, 150], confidence=0.89),
        _ocr("103", [550, 150], confidence=0.89),
    ]

    assert _plot_labels(ocr, [page_frame]) == []


def test_explicit_plot_labels_remain_supported_without_cv_candidates():
    ocr = [
        _ocr("Plot No. A-12", [150, 150], confidence=0.7),
        _ocr("Plot Number 17", [350, 150], confidence=0.7),
        _ocr("Plot LAYOUT", [550, 150], confidence=0.99),
    ]

    labels = _plot_labels(ocr)

    assert [label["number"] for label in labels] == ["A-12", "17"]
    assert _classify("Plot LAYOUT") == "other"


def test_contour_backed_bare_numbers_with_trailing_period_and_medium_confidence_recover():
    candidates = [_outline(100), _outline(300), _outline(500)]
    ocr = [
        _ocr("14.", [150, 150], confidence=0.88),
        _ocr("15", [350, 150], confidence=0.63),
        _ocr("16", [550, 150], confidence=0.98),
    ]
    labels = _plot_labels(ocr, candidates)
    assert [label["number"] for label in labels] == ["14", "15", "16"]


def test_parcel_identifiers_are_recognized():
    labels = _plot_labels([_ocr("PARCEL 304-B", [150, 150], confidence=0.90)])
    assert [label["number"] for label in labels] == ["304-B"]


def test_mixed_one_and_two_digit_plot_series_and_ties_are_recognized():
    candidates = [
        _outline(50, y1=50), _outline(200, y1=50), _outline(350, y1=50),
        _outline(50, y1=250), _outline(200, y1=250), _outline(350, y1=250),
    ]
    ocr = [
        _ocr("7", [100, 100]), _ocr("8", [250, 100]), _ocr("9", [400, 100]),
        _ocr("10", [100, 300]), _ocr("11", [250, 300]), _ocr("12", [400, 300]),
    ]
    labels = _plot_labels(ocr, candidates)
    assert [label["number"] for label in labels] == ["7", "8", "9", "10", "11", "12"]
