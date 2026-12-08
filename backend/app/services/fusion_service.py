"""Conservative evidence fusion for OCR, candidate polygons, and optional vision."""

from __future__ import annotations

import json
import logging
import math
import re
import uuid
from typing import Any, Optional

from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.database.models import Boundary, Measurement, Plot

log = logging.getLogger(__name__)
_NUMBER = r"(\d{1,8}(?:[.,]\d{1,4})?)"
_UNIT = r"(metres?|meters?|m|feet|foot|ft)"
_PAIR_RE = re.compile(rf"{_NUMBER}\s*{_UNIT}?\s*[x×]\s*{_NUMBER}\s*{_UNIT}?", re.I)
_PLOT_RE = re.compile(r"\b(?:plot\s*(?:(?:no|number)\.?)?|parcel|site|p\.?\s*(?:no|number)?\.?)\s*[:#\-]?\s*([a-z0-9][a-z0-9/-]*)", re.I)
_SURVEY_RE = re.compile(r"\b(?:survey\s*(?:no\.?)?|s\.?\s*no\.?|sy\.?\s*no\.?)\s*[:#\-]?\s*([a-z0-9][a-z0-9/-]*)", re.I)
_NON_IDENTIFIER_LABELS = {"no", "number", "layout", "plan", "survey", "plot", "site", "area", "road", "total", "land"}


def _explicit_plot_number(text: str) -> Optional[str]:
    match = _PLOT_RE.search(text)
    if not match:
        return None
    number = match.group(1).strip("-/# ")
    if not number or number.casefold() in _NON_IDENTIFIER_LABELS:
        return None
    # Long all-letter words following “plot” are usually headings, not parcel
    # identifiers. Short letter IDs (A, AB) and alphanumeric IDs remain valid.
    if number.isalpha() and len(number) > 2:
        return None
    return number


def _num(text: Any) -> Optional[float]:
    try:
        return float(str(text).replace(",", "."))
    except (TypeError, ValueError):
        return None


def _unit(unit: Optional[str]) -> Optional[str]:
    if not unit:
        return None
    value = unit.casefold()
    return "feet" if value in {"ft", "feet", "foot"} else "metres"


def _to_m(value: float, unit: str) -> float:
    return value * 0.3048 if unit == "feet" else value


def _to_m2(value: float, unit: str) -> Optional[float]:
    key = unit.casefold().replace(" ", "")
    if key in {"m2", "sqm", "sq.m", "sqmetre", "sqmetres", "sqmeter", "sqmeters", "squaremetre", "squaremetres", "squaremeter", "squaremeters"}:
        return value
    if key in {"ft2", "ft²", "sqft", "sq.ft", "sqfeet", "sqfoot"}:
        return value * 0.09290304
    if key in {"ha", "hectare", "hectares"}:
        return value * 10000
    if key in {"acre", "acres", "ac"}:
        return value * 4046.8564224
    return None


def _inside(point: list[float], polygon: list[list[float]]) -> bool:
    x, y = point
    inside = False
    j = len(polygon) - 1
    for i, (xi, yi) in enumerate(polygon):
        xj, yj = polygon[j]
        crosses = ((yi > y) != (yj > y)) and (x < (xj - xi) * (y - yi) / ((yj - yi) or 1e-12) + xi)
        if crosses:
            inside = not inside
        j = i
    return inside


def _classify(text: str) -> str:
    upper = text.upper()
    if _explicit_plot_number(text):
        return "plot_number"
    if _SURVEY_RE.search(text):
        return "survey_number"
    if re.search(r"\b(?:ha|hectares?|acres?|sqm|sq\.?\s*ft|m²|ft²)\b", text, re.I):
        return "area"
    if _PAIR_RE.search(text) or re.search(rf"{_NUMBER}\s*{_UNIT}\b", text, re.I):
        return "dimension"
    if any(re.search(rf"\b{direction}\b", text, re.I) for direction in ("north", "south", "east", "west")):
        return "boundary_label"
    if "ROAD" in upper:
        return "road"
    if "FOREST" in upper:
        return "forest"
    if text.strip():
        return "other"
    return "unknown"


def _extract_dimensions(ocr: list[dict[str, Any]]) -> list[dict[str, Any]]:
    found: list[dict[str, Any]] = []
    for item in ocr:
        if item.get("confidence", 0) < settings.min_ocr_confidence:
            continue
        text = item["text"]
        paired = _PAIR_RE.search(text)
        if paired:
            a, u1, b, u2 = paired.groups()
            unit = _unit(u1 or u2)
            if unit:
                values = sorted((_to_m(_num(a) or 0, unit), _to_m(_num(b) or 0, unit)), reverse=True)
                if values[0] > 0 and values[1] > 0:
                    found.append({"length": values[0], "width": values[1], "unit": "metres", "item": item})
            continue
        match = re.search(rf"{_NUMBER}\s*{_UNIT}\b", text, re.I)
        if match:
            value, raw_unit = match.groups()
            unit = _unit(raw_unit)
            number = _num(value)
            if unit and number and number > 0:
                found.append({"value": _to_m(number, unit), "unit": "metres", "item": item})
    # Pair separate labels only when the document has exactly two distinct
    # dimension values. Otherwise there is no safe way to assign them.
    singles: list[dict[str, Any]] = []
    for value in found:
        if "value" in value and all(abs(value["value"] - prev["value"]) > 1e-5 for prev in singles):
            singles.append(value)
    if len(singles) == 2:
        values = sorted(singles, key=lambda v: v["value"], reverse=True)
        found.append({"length": values[0]["value"], "width": values[1]["value"], "unit": "metres",
                      "item": values[0]["item"], "associated_items": [values[0]["item"], values[1]["item"]]})
    return [value for value in found if "length" in value]


def _extract_areas(ocr: list[dict[str, Any]]) -> list[dict[str, Any]]:
    found = []
    patterns = [
        (r"\b(sq\.?\s*(?:m|met(?:re|er)s?)|sqm|m²|m2)\b", "m2"),
        (r"\b(sq\.?\s*(?:ft|feet|foot)|sqft|ft²|ft2)\b", "ft2"),
        (r"\b(ha|hectares?)\b", "ha"),
        (r"\b(acres?|ac)\b", "acre"),
    ]
    for item in ocr:
        if item.get("confidence", 0) < settings.min_ocr_confidence:
            continue
        text = item["text"]
        for pattern, normalized_unit in patterns:
            unit_match = re.search(pattern, text, re.I)
            if unit_match:
                number_match = re.search(_NUMBER, text[:unit_match.start()])
                # OCR occasionally places the unit before the value. Search the
                # suffix only in that case, without joining text fragments.
                number_match = number_match or re.search(_NUMBER, text[unit_match.end():])
                if number_match:
                    value = _num(number_match.group(1))
                    area = _to_m2(value, normalized_unit) if value and value > 0 else None
                    if area is not None:
                        found.append({"value": area, "unit": "m²", "item": item})
                break
    return found


def _bbox_iou(a: list[list[float]], b: list[list[float]]) -> float:
    ax1, ay1 = min(point[0] for point in a), min(point[1] for point in a)
    ax2, ay2 = max(point[0] for point in a), max(point[1] for point in a)
    bx1, by1 = min(point[0] for point in b), min(point[1] for point in b)
    bx2, by2 = max(point[0] for point in b), max(point[1] for point in b)
    intersection = max(0.0, min(ax2, bx2) - max(ax1, bx1)) * max(0.0, min(ay2, by2) - max(ay1, by1))
    area_a = max(0.0, ax2 - ax1) * max(0.0, ay2 - ay1)
    area_b = max(0.0, bx2 - bx1) * max(0.0, by2 - by1)
    return intersection / max(area_a + area_b - intersection, 1.0)


def _plot_labels(
    ocr: list[dict[str, Any]],
    cv_candidates: Optional[list[dict[str, Any]]] = None,
) -> list[dict[str, Any]]:
    """Read prefixed plot labels, or infer a repeated bare-number series only
    when high-confidence OCR tokens align one-to-one with distinct CV outlines.

    The multi-label consensus is intentionally conservative: it needs at least
    three labels in a single dominant digit-width group. It never creates a
    shape; geometry remains sourced from the matching observed contour.
    """
    labels: list[dict[str, Any]] = []
    explicit_items: set[int] = set()
    for item in ocr:
        if item.get("confidence", 0) < settings.min_ocr_confidence:
            continue
        number = _explicit_plot_number(item["text"])
        if number:
            if not any(v["number"].casefold() == number.casefold() for v in labels):
                labels.append({"number": number, "item": item, "confidence": item["confidence"]})
            explicit_items.add(id(item))

    if not cv_candidates:
        return labels

    page = next((candidate.get("image_size") for candidate in cv_candidates if candidate.get("image_size")), None)
    if not page or len(page) < 2:
        return labels
    page_area = max(float(page[0]) * float(page[1]), 1.0)

    # Group nested/near-identical contours so one real parcel outline counts as
    # one spatial candidate, while retaining distinct neighboring parcels.
    groups: list[list[dict[str, Any]]] = []
    for candidate in cv_candidates:
        points = candidate.get("pixel_coordinates") or []
        area_ratio = float(candidate.get("area_pixels") or 0) / page_area
        if len(points) < 3 or len(points) > 24 or not 0.0015 <= area_ratio <= 0.55:
            continue
        for group in groups:
            if _bbox_iou(points, group[0]["pixel_coordinates"]) >= 0.74:
                group.append(candidate)
                break
        else:
            groups.append([candidate])

    # Identify outer layout / block containers that strictly enclose multiple
    # smaller candidate groups (and contain multiple numbers), so an outer
    # subdivision perimeter never blocks individual inner plots from matching 1:1.
    def _group_center(group: list[dict[str, Any]]) -> list[float]:
        pts = group[0]["pixel_coordinates"]
        return [sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts)]

    def _group_area(group: list[dict[str, Any]]) -> float:
        return max(float(c.get("area_pixels") or 0.0) for c in group)

    group_centers = [_group_center(g) for g in groups]
    group_areas = [_group_area(g) for g in groups]
    container_groups: set[int] = set()
    for gi, group in enumerate(groups):
        enclosed_children = 0
        for gj, child_center in enumerate(group_centers):
            if gi == gj or group_areas[gj] >= group_areas[gi] * 0.85:
                continue
            if any(_inside(child_center, cand["pixel_coordinates"]) for cand in group):
                enclosed_children += 1
                if enclosed_children >= 2:
                    container_groups.add(gi)
                    break

    parcel_group_indices = [gi for gi in range(len(groups)) if gi not in container_groups]

    bare_entries: list[dict[str, Any]] = []
    min_contour_bare_conf = max(float(settings.min_ocr_confidence), 0.55)
    for item in ocr:
        conf = float(item.get("confidence") or 0)
        if id(item) in explicit_items or conf < min_contour_bare_conf:
            continue
        value = re.sub(r"[.,:;)\]]+$", "", str(item.get("text") or "").strip()).strip()
        if not re.fullmatch(r"\d{1,8}", value):
            continue
        center = item.get("center")
        if not isinstance(center, (list, tuple)) or len(center) < 2:
            continue
        try:
            point = [float(center[0]), float(center[1])]
        except (TypeError, ValueError):
            continue
        matching_groups = [
            group_index for group_index in parcel_group_indices
            if any(_inside(point, candidate["pixel_coordinates"]) for candidate in groups[group_index])
        ]
        if len(matching_groups) == 1:
            bare_entries.append({
                "number": value,
                "item": item,
                "confidence": float(item["confidence"]),
                "group": matching_groups[0],
            })

    # One boundary must support just one number of the chosen formatting width.
    # Other shorter tokens inside a plot (e.g. dimensions) do not outvote a
    # repeated parcel-number series.
    from collections import Counter
    counts = Counter(len(entry["number"]) for entry in bare_entries)
    if not counts or sum(counts.values()) < 3:
        return labels
    ranked_widths = counts.most_common()
    dominant_width = ranked_widths[0][0]
    eligible_widths = {w for w, cnt in counts.items() if cnt >= 3}
    # Support natural transitions like Plots 8, 9 (width 1) alongside 10, 11 (width 2).
    if not eligible_widths:
        if counts.get(1, 0) >= 1 and counts.get(2, 0) >= 1 and counts[1] + counts[2] >= 3:
            nums_1 = {int(e["number"]) for e in bare_entries if len(e["number"]) == 1}
            nums_2 = {int(e["number"]) for e in bare_entries if len(e["number"]) == 2}
            if nums_1 and nums_2 and max(nums_1) >= 7 and min(nums_2) <= 15:
                eligible_widths = {1, 2}
    if not eligible_widths:
        return labels

    by_group_all: dict[int, list[dict[str, Any]]] = {}
    for entry in bare_entries:
        if len(entry["number"]) in eligible_widths:
            by_group_all.setdefault(entry["group"], []).append(entry)

    inferred: list[dict[str, Any]] = []
    for entries in by_group_all.values():
        dom_entries = [e for e in entries if len(e["number"]) == dominant_width]
        chosen = dom_entries if dom_entries else entries
        if len({e["number"] for e in chosen}) == 1:
            inferred.append(chosen[0])
    number_counts = Counter(entry["number"].casefold() for entry in inferred)
    inferred = [entry for entry in inferred if number_counts[entry["number"].casefold()] == 1]
    # Recheck the minimum after removing duplicates and boundaries containing
    # multiple competing labels.
    if len(inferred) < 3:
        return labels
    for entry in inferred:
        if not any(value["number"].casefold() == entry["number"].casefold() for value in labels):
            labels.append({key: entry[key] for key in ("number", "item", "confidence")})
    return labels


def _unassociated_bare_plot_labels(ocr: list[dict[str, Any]], existing: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Retain a repeated, high-confidence bare-number series for review.

    OCR cannot create geometry, but it must not be discarded merely because a
    faint/shared boundary prevented first-pass contour association.  A repeated
    same-width integer series is evidence of parcel labels; each item remains
    uncertain until geometry corroborates it.
    """
    from collections import Counter
    known = {str(item["number"]).casefold() for item in existing}
    entries: list[dict[str, Any]] = []
    for item in ocr:
        if float(item.get("confidence") or 0) < 0.90:
            continue
        value = str(item.get("text") or "").strip()
        if not re.fullmatch(r"\d{1,8}", value) or value.casefold() in known:
            continue
        center = item.get("center")
        if not isinstance(center, (list, tuple)) or len(center) < 2:
            continue
        entries.append({"number": value, "item": item, "confidence": float(item["confidence"])})
    widths = Counter(len(entry["number"]) for entry in entries)
    eligible_widths = {width for width, count in widths.items() if count >= 3}
    seen: set[str] = set()
    retained: list[dict[str, Any]] = []
    for entry in entries:
        key = entry["number"].casefold()
        if len(entry["number"]) in eligible_widths and key not in seen:
            retained.append(entry)
            seen.add(key)
    return retained


def _boundaries(ocr: list[dict[str, Any]]) -> dict[str, Optional[dict[str, Any]]]:
    result: dict[str, Optional[dict[str, Any]]] = {key: None for key in ("north", "south", "east", "west")}
    for item in ocr:
        if item.get("confidence", 0) < 0.45:
            continue
        for direction in result:
            match = re.search(rf"\b{direction}\b\s*(?:boundary)?\s*[:=\-–]?\s*(.+)$", item["text"], re.I)
            if match:
                value = match.group(1).strip(" :;,-–")
                if value and len(value) <= 160:
                    result[direction] = {"value": value, "confidence": item["confidence"], "source": "ocr"}
    return result


def _add_semantic_boundaries(
    boundaries: dict[str, Optional[dict[str, Any]]],
    llm_result: Optional[dict[str, Any]],
    ocr: list[dict[str, Any]],
) -> None:
    """Use LLM direction semantics only when its named feature is OCR-visible."""
    if not llm_result:
        return
    semantic = llm_result.get("boundaries") or {}
    visible_text = " ".join(item["text"] for item in ocr if item.get("confidence", 0) >= settings.min_ocr_confidence).casefold()
    for direction in boundaries:
        value = semantic.get(direction)
        if not isinstance(value, str) or not value.strip():
            continue
        normalized = re.sub(r"[^a-z0-9]+", " ", value.casefold()).strip()
        if not normalized or normalized not in re.sub(r"[^a-z0-9]+", " ", visible_text):
            continue
        if boundaries[direction] is None:
            boundaries[direction] = {"value": value.strip(), "confidence": 0.55, "source": "ocr+llm"}


async def run_evidence_fusion(
    analysis_id: str,
    ocr_results: list[dict[str, Any]],
    cv_candidates: list[dict[str, Any]],
    yolo_detections: list[dict[str, Any]],
    llm_result: Optional[dict[str, Any]],
    target_plot_number: Optional[str],
    db: AsyncSession,
) -> Optional[dict[str, Any]]:
    """Persist observable plot facts and select geometry only by spatial evidence."""
    from app.database.models import OCRResult

    labels = _plot_labels(ocr_results, cv_candidates)
    # Keep high-confidence plot-number observations that geometry did not yet
    # explain. They are explicitly marked uncertain below and become inputs to
    # the missed-plot recovery pass; they never create fabricated polygons.
    labels.extend(_unassociated_bare_plot_labels(ocr_results, labels))
    inferred_plot_items = {id(label["item"]) for label in labels}
    # Persist semantic categories without changing the raw OCR observations.
    for item in ocr_results:
        row = await db.get(OCRResult, item.get("id")) if item.get("id") else None
        if row:
            row.category = "plot_number" if id(item) in inferred_plot_items else _classify(item["text"])
    dimensions = _extract_dimensions(ocr_results)
    areas = _extract_areas(ocr_results)
    directions = _boundaries(ocr_results)
    _add_semantic_boundaries(directions, llm_result, ocr_results)

    # Initialise variables that are set conditionally inside `if target_row`
    # so they are always defined when building the return dict below.
    conflicts: dict[str, list[dict[str, Any]]] = {}
    measurement = None
    north_arrow_detected = None

    requested = (target_plot_number or "").strip().casefold()
    target_label = next((label for label in labels if label["number"].casefold() == requested), None) if requested else None
    # Match semantic output to visible OCR evidence before using it as support.
    llm_target = None
    if llm_result:
        llm_target = (llm_result.get("target_plot") or {}).get("plot_number")
    if target_label is None and not requested and labels:
        # One observed label is unambiguous. With several plots, use the vision
        # result only when it identifies one of those exact OCR labels.
        if len(labels) == 1:
            target_label = labels[0]
        elif llm_target:
            target_label = next((label for label in labels
                                 if label["number"].casefold() == str(llm_target).casefold()), None)
        if target_label is None and labels:
            target_label = labels[0]
    if target_label and llm_target and str(llm_target).casefold() == target_label["number"].casefold():
        corroborated_target = True
    else:
        corroborated_target = False

    selected: Optional[dict[str, Any]] = None
    if target_label:
        from app.services.geometry_service import _association_candidates
        page = next((candidate.get("image_size") for candidate in cv_candidates if candidate.get("image_size")), [0, 0])
        observations = [
            {"number": label["number"], "center": label["item"].get("center"), "confidence": label["confidence"]}
            for label in labels
        ]
        associated = _association_candidates(
            observations, cv_candidates,
            max(float(page[0] * page[1]), 1.0) if len(page) >= 2 else 1.0,
            ocr_results,
        ).get(target_label["number"].casefold())
        if associated:
            selected = associated["candidate"]
            selected["evidence_score"] = associated["score"]
            selected["selected"] = True

    # Write scores for the candidate inspector.
    from sqlalchemy import select
    from app.database.models import CVCandidate
    for candidate in cv_candidates:
        row_result = await db.execute(select(CVCandidate).where(CVCandidate.id == candidate["id"]))
        row = row_result.scalar_one_or_none()
        if row:
            row.evidence_score = candidate.get("evidence_score")
            row.selected = bool(candidate.get("selected"))

    plot_rows: list[Plot] = []
    for label in labels:
        is_target = bool(target_label and label["number"].casefold() == target_label["number"].casefold())
        row = Plot(
            id=str(uuid.uuid4()), analysis_id=analysis_id,
            plot_number=label["number"], is_target=is_target,
            status="detected" if is_target else "uncertain",
            plot_number_source="ocr", plot_number_confidence=label["confidence"],
            confidence_overall=None,
        )
        db.add(row)
        plot_rows.append(row)
    requested_target_row = None
    if requested and target_label is None:
        # The requested value is user input, not an image observation. Preserve
        # that distinction and do not attach image measurements or a candidate.
        requested_target_row = Plot(
            id=str(uuid.uuid4()), analysis_id=analysis_id,
            plot_number=target_plot_number.strip(), is_target=True,
            status="uncertain", plot_number_source="user",
            plot_number_confidence=None, confidence_overall=None,
        )
        db.add(requested_target_row)
        plot_rows.append(requested_target_row)
    if not any(row.is_target for row in plot_rows):
        if plot_rows:
            plot_rows[0].is_target = True
            plot_rows[0].status = "detected"
        else:
            row = Plot(id=str(uuid.uuid4()), analysis_id=analysis_id, plot_number=None,
                       is_target=True, status="uncertain", plot_number_source=None,
                       plot_number_confidence=None, confidence_overall=None)
            db.add(row)
            plot_rows.append(row)

    target_row = requested_target_row or next((row for row in plot_rows if row.is_target), None)
    if target_row:
        # Dimensions are associated only when they occur in the selected contour
        # or there is a single explicitly labelled plot on the page.
        dimensions_for_target = [d for d in dimensions if selected and any(
            _inside(it.get("center", [None, None]), selected["pixel_coordinates"])
            for it in d.get("associated_items", [d["item"]])
        )]
        if not dimensions_for_target and len(labels) == 1 and target_label:
            dimensions_for_target = dimensions[:1]
        primary_dim = dimensions_for_target[0] if dimensions_for_target else None
        area_for_target = areas[:1] if target_label and (len(labels) <= 1 or selected) else []
        stated_area = area_for_target[0] if area_for_target else None

        # Preserve disagreements as observations. They never silently replace OCR.
        if llm_result:
            llm_dimensions = llm_result.get("dimensions") or {}
            for key, dimension_key in (("length", "length_value"), ("width", "width_value")):
                llm_value = _num(llm_dimensions.get(dimension_key))
                ocr_value = primary_dim.get(key) if primary_dim else None
                if llm_value is not None and ocr_value is not None and not math.isclose(llm_value, ocr_value, rel_tol=0.02):
                    conflicts[key] = [
                        {"value": ocr_value, "unit": "m", "source": "ocr"},
                        {"value": llm_value, "unit": llm_dimensions.get(f"{key}_unit"), "source": "llm"},
                    ]
            llm_area_data = llm_result.get("area") or {}
            llm_area_raw = _num(llm_area_data.get("value"))
            llm_area_unit = str(llm_area_data.get("unit") or "").casefold().replace("²", "2")
            llm_area = _to_m2(llm_area_raw, llm_area_unit) if llm_area_raw is not None else None
            if llm_area is not None and stated_area and not math.isclose(llm_area, stated_area["value"], rel_tol=0.02):
                conflicts["area"] = [
                    {"value": stated_area["value"], "unit": "m²", "source": "ocr"},
                    {"value": llm_area_raw, "unit": llm_area_data.get("unit"), "source": "llm"},
                ]

        measurement = Measurement(
            id=str(uuid.uuid4()), plot_id=target_row.id,
            length_m=primary_dim.get("length") if primary_dim else None,
            length_confidence=primary_dim["item"].get("confidence") if primary_dim else None,
            length_source="ocr" if primary_dim else None,
            width_m=primary_dim.get("width") if primary_dim else None,
            width_confidence=primary_dim["item"].get("confidence") if primary_dim else None,
            width_source="ocr" if primary_dim else None,
            stated_area_m2=stated_area["value"] if stated_area else None,
            stated_area_confidence=stated_area["item"].get("confidence") if stated_area else None,
            stated_area_source="ocr" if stated_area else None,
            calculated_area_m2=None, area_ha=None,
            units=primary_dim.get("unit") if primary_dim else ("metres" if stated_area else None),
            conflicting_values_json=json.dumps(conflicts) if conflicts else None,
        )
        db.add(measurement)
        north_arrow = llm_result.get("north_arrow") if llm_result else None
        north_arrow = north_arrow if isinstance(north_arrow, dict) else {}
        feature_flags = (llm_result or {}).get("feature_flags") or {}
        north_arrow_detected = north_arrow.get("detected")
        if not isinstance(north_arrow_detected, bool):
            north_arrow_detected = feature_flags.get("north_arrow_detected")
        north_arrow_angle = _num(north_arrow.get("angle_from_page_up_deg"))
        if north_arrow_angle is not None and not 0 <= north_arrow_angle <= 360:
            north_arrow_angle = None
            
        for current_plot in plot_rows:
            boundary = Boundary(
                id=str(uuid.uuid4()), plot_id=current_plot.id,
                north=(directions["north"] or {}).get("value"), north_confidence=(directions["north"] or {}).get("confidence"),
                south=(directions["south"] or {}).get("value"), south_confidence=(directions["south"] or {}).get("confidence"),
                east=(directions["east"] or {}).get("value"), east_confidence=(directions["east"] or {}).get("confidence"),
                west=(directions["west"] or {}).get("value"), west_confidence=(directions["west"] or {}).get("confidence"),
                north_arrow_detected=north_arrow_detected,
                north_arrow_angle_deg=north_arrow_angle if north_arrow_detected is True else None,
                source=("mixed" if len({item["source"] for item in directions.values() if item}) > 1
                        else next((item["source"] for item in directions.values() if item), None)),
                field_sources_json=json.dumps({key: item["source"] for key, item in directions.items() if item}),
            )
            db.add(boundary)
        target_row.confidence_overall = None
        target_row.status = "detected" if target_label else "uncertain"

    await db.flush()
    if target_row is None:
        return None
    target_number = target_label["number"] if target_label else (target_plot_number.strip() if requested else None)
    plot_source = "ocr" if target_label else ("user" if requested else None)
    plot_number_confidence = target_label["confidence"] if target_label else None

    # Extract vision bounding boxes from the LLM result to pass to geometry
    # reconstruction as fallback candidates when OpenCV contour detection fails.
    vision_plot_boxes: dict[str, list[int]] = {}
    vision_feature_boxes: list[dict[str, Any]] = []
    if llm_result:
        for plot_obs in llm_result.get("plots", []):
            pnum = plot_obs.get("plot_number")
            box = plot_obs.get("box_2d")
            if pnum and isinstance(box, list) and len(box) == 4:
                vision_plot_boxes[str(pnum).strip().casefold()] = box
        for feat_obs in llm_result.get("features", []):
            box = feat_obs.get("box_2d")
            if isinstance(box, list) and len(box) == 4:
                vision_feature_boxes.append({
                    "type": feat_obs.get("type"),
                    "label": feat_obs.get("label"),
                    "confidence": feat_obs.get("confidence"),
                    "box_2d": box,
                })

    return {
        "plot_id": target_row.id,
        "plot_number": target_number,
        "plot_number_source": plot_source,
        "plot_number_confidence": plot_number_confidence,
        "selected_candidate": selected,
        "candidate_support": selected.get("evidence_score") if selected else None,
        "measurement_id": measurement.id if target_row else None,
        "labels": labels,
        "plot_labels": [
            {"number": label["number"], "center": label["item"].get("center"), "confidence": label["confidence"]}
            for label in labels
        ],
        "ocr_count": len(ocr_results),
        "candidate_count": len(cv_candidates),
        "conflicts": conflicts if target_row else {},
        "boundary_directions": {key: bool(value) for key, value in directions.items()},
        "north_arrow_detected": (
            north_arrow_detected if target_row else None
        ),
        "plot_number_source": plot_source,
        "vision_plot_boxes": vision_plot_boxes,
        "vision_feature_boxes": vision_feature_boxes,
    }
