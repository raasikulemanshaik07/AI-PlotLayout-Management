from app.services.fusion_service import _unassociated_bare_plot_labels


def test_repeated_bare_plot_numbers_are_retained_when_geometry_is_missing():
    ocr = [
        {"text": "101", "confidence": 0.99, "center": [10, 10]},
        {"text": "102", "confidence": 0.99, "center": [20, 10]},
        {"text": "103", "confidence": 0.99, "center": [30, 10]},
        {"text": "104", "confidence": 0.99, "center": [35, 10]},
        {"text": "12.50", "confidence": 0.99, "center": [40, 10]},
    ]
    retained = _unassociated_bare_plot_labels(ocr, [{"number": "101"}])
    assert [item["number"] for item in retained] == ["102", "103", "104"]


def test_isolated_or_low_confidence_numbers_do_not_become_plot_evidence():
    ocr = [
        {"text": "101", "confidence": 0.99, "center": [10, 10]},
        {"text": "102", "confidence": 0.89, "center": [20, 10]},
        {"text": "250", "confidence": 0.99, "center": [30, 10]},
    ]
    assert _unassociated_bare_plot_labels(ocr, []) == []
