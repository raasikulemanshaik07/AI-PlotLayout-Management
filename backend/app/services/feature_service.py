"""Evidence-only classification of survey labels for the digital redraw."""

from __future__ import annotations

import json
import logging
import math
import re
import uuid
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select
from sqlalchemy.orm import selectinload

from app.config import settings
from app.database.models import AnalysisResult, SurveyFeature
from app.services.vision_service import box_2d_to_pixel_rect

log = logging.getLogger(__name__)

# Keep this list small and explicit. A match means the text was read from the
# survey; it does not claim that the full physical extent was found.
_RULES: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("unknown_feature", re.compile(r"\b(?:water\s*/\s*drainage|water\s+drainage|nallah|nala|channel)\b", re.I)),
    ("survey_reference", re.compile(r"\b(?:survey\s*(?:no\.?|number)|sy\.?\s*no\.?|s\.?\s*no\.?)\b", re.I)),
    # Plot identifiers are numeric, or short letter codes optionally followed
    # by digits. A page heading such as “PLOT LAYOUT” is not a plot feature.
    ("plot", re.compile(r"\bplot\s*(?:no\.?|number)?\s*[:#\-]?\s*(?:\d+[a-z0-9/-]*|[a-z]{1,2}(?:[-/]\d+[a-z0-9/-]*)?)\b", re.I)),
    ("boundary_wall", re.compile(r"\b(?:boundary|compound)\s+wall\b", re.I)),
    ("utility_corridor", re.compile(r"\b(?:electric(?:ity)?\s+(?:line|corridor)|power\s+line|transmission\s+line|utility\s+corridor|ht\s+line)\b", re.I)),
    ("agricultural_land", re.compile(r"\b(?:agricultural\s+land|farm(?:ing)?\s+land|farmland|crop\s+land)\b", re.I)),
    ("park_green_area", re.compile(r"\b(?:park|green\s+area)\b", re.I)),
    ("open_land", re.compile(r"\b(?:open\s+land|vacant\s+land)\b", re.I)),
    ("railway", re.compile(r"\b(?:railway|railroad|rail\s+line)\b", re.I)),
    ("water_body", re.compile(r"\b(?:water\s+body|lake|pond)\b", re.I)),
    ("canal", re.compile(r"\bcanal\b", re.I)),
    ("river_stream", re.compile(r"\b(?:river|stream)\b", re.I)),
    ("drainage", re.compile(r"\b(?:drain|drainage)\b", re.I)),
    ("road", re.compile(r"(?:\b(?!broad\b|abroad\b)[a-z]*roads?\b|\b(?:streets?|avenues?|lanes?|highways?|r\.?d\.?)\b)", re.I)),
    ("forest", re.compile(r"\b(?:forest|woodland)\b", re.I)),
    ("pathway", re.compile(r"\b(?:pathway|access\s+path|footpath)\b", re.I)),
    ("layout_boundary", re.compile(r"\b(?:layout|site)\s+boundary\b", re.I)),
    ("north_arrow", re.compile(r"\bnorth\s+arrow\b", re.I)),
    ("dimension_line", re.compile(r"\bdimension\s+line\b", re.I)),
    ("building", re.compile(r"\b(?:building|house|bungalow)\b", re.I)),
)

_VISION_FLAGS = {
    "road": "road_detected",
    "forest": "forest_detected",
    "water_body": "water_body_detected",
    "building": "buildings_detected",
}


def classify_feature_text(text: str) -> list[tuple[str, list[str]]]:
    """Return only feature classes explicitly named in the OCR text."""
    if not text or not text.strip():
        return []
    matches: list[tuple[str, list[str]]] = []
    for feature_type, pattern in _RULES:
        if not pattern.search(text):
            continue
        possible = ["canal", "drainage", "river_stream"] if feature_type == "unknown_feature" else []
        matches.append((feature_type, possible))
    return matches


def _anchor(item: dict[str, Any]) -> list[float] | None:
    center = item.get("center")
    if isinstance(center, (list, tuple)) and len(center) >= 2:
        try:
            x, y = float(center[0]), float(center[1])
            return [x, y] if math.isfinite(x) and math.isfinite(y) else None
        except (TypeError, ValueError):
            return None
    bbox = item.get("bbox")
    if isinstance(bbox, (list, tuple)) and len(bbox) == 4:
        try:
            x1, y1, x2, y2 = (float(value) for value in bbox)
            center = [(x1 + x2) / 2, (y1 + y2) / 2]
            return center if all(math.isfinite(value) for value in center) else None
        except (TypeError, ValueError):
            return None
    return None


async def extract_survey_features(
    analysis_id: str,
    ocr_results: list[dict[str, Any]],
    llm_result: dict[str, Any] | None,
    db: AsyncSession,
) -> list[dict[str, Any]]:
    """Persist explicit OCR feature labels with their image-space text anchor.

    The geometry is a Point at the OCR label only. It is intentionally not
    expanded into a road, waterway, vegetation, or plot footprint.
    """
    llm_flags = (llm_result or {}).get("feature_flags") or {}
    llm_features = (llm_result or {}).get("features") or []
    analysis = (await db.execute(
        select(AnalysisResult).where(AnalysisResult.id == analysis_id).options(selectinload(AnalysisResult.document))
    )).scalar_one_or_none()
    page_width = analysis.document.image_width_px if analysis and analysis.document else None
    page_height = analysis.document.image_height_px if analysis and analysis.document else None
    grid_size = max(12, int((page_width or 2400) / 200))
    features: list[dict[str, Any]] = []
    seen: set[tuple[str, str, int, int]] = set()

    for item in ocr_results:
        text = str(item.get("text") or "").strip()
        if not text:
            continue
        try:
            ocr_confidence = float(item.get("confidence"))
        except (TypeError, ValueError):
            ocr_confidence = 0.0
        if not math.isfinite(ocr_confidence):
            ocr_confidence = 0.0
        ocr_confidence = min(1.0, max(0.0, ocr_confidence))
        point = _anchor(item)

        for detected_type, possible_types in classify_feature_text(text):
            uncertain = detected_type != "unknown_feature" and ocr_confidence < settings.min_ocr_confidence
            feature_type = "unknown_feature" if uncertain else detected_type
            possible = possible_types or ([detected_type] if uncertain else [])
            key_point = point or [0.0, 0.0]
            key = (feature_type, text.casefold(), round(key_point[0] / grid_size), round(key_point[1] / grid_size))
            if key in seen:
                continue
            seen.add(key)

            corroborating_flag = _VISION_FLAGS.get(detected_type)
            vision_support = bool(corroborating_flag and llm_flags.get(corroborating_flag) is True)
            if not vision_support:
                vision_support = any(
                    isinstance(observation, dict)
                    and observation.get("type") == detected_type
                    and float(observation.get("confidence") or 0) >= 0.5
                    and observation.get("evidence")
                    for observation in llm_features
                )
            source = "ocr+vision" if vision_support and not uncertain else "ocr"
            warning = None
            if uncertain:
                warning = "OCR confidence is low; confirm the feature type and label."
            elif detected_type == "unknown_feature":
                warning = "The survey text does not distinguish this feature type; review required."
            if point is None:
                warning = "Feature label was recognized but no reliable image anchor was returned."

            feature = SurveyFeature(
                id=str(uuid.uuid4()),
                analysis_id=analysis_id,
                feature_type=feature_type,
                label=text,
                geometry_json=(json.dumps({
                    "type": "Point",
                    "coordinates": point,
                    "coordinate_space": "image_pixels",
                }) if point is not None else None),
                coordinate_space="image_pixels",
                confidence=ocr_confidence,
                source=source,
                evidence_text=text,
                original_type=feature_type,
                possible_types_json=json.dumps(possible) if possible else None,
                warning=warning,
                review_required=bool(uncertain or detected_type == "unknown_feature" or point is None),
                review_status="detected",
            )
            db.add(feature)
            features.append({
                "id": feature.id,
                "feature_type": feature_type,
                "label": text,
                "geometry": json.loads(feature.geometry_json) if feature.geometry_json else None,
                "confidence": ocr_confidence,
                "source": source,
                "evidence_text": text,
                "original_type": feature_type,
                "possible_types": possible,
                "warning": warning,
                "review_required": feature.review_required,
                "review_status": "detected",
            })
            if len(features) >= 500:
                log.warning("Feature extraction capped at 500 observations for analysis %s", analysis_id)
                await db.flush()
                return features

    # Vision can identify a semantic feature with no OCR label, and may now
    # provide a normalized box_2d bounding box. Convert valid box_2d values into
    # image-pixel polygons so they can be rendered in the digital redraw, while
    # marking review_required=True so the user knows they are AI-estimated.
    def _norm_feat_label(val: str) -> str:
        return re.sub(r"[^a-z0-9]+", "", val.casefold())

    ocr_feature_keys = {
        (f["feature_type"], _norm_feat_label(f["label"] or ""))
        for f in features
    }
    vision_seen: set[tuple[str, str]] = set()
    for observation in llm_features:
        if not isinstance(observation, dict):
            continue
        feature_type = observation.get("type")
        confidence = observation.get("confidence")
        evidence = observation.get("evidence")
        box_2d = observation.get("box_2d")
        has_box = isinstance(box_2d, (list, tuple)) and len(box_2d) == 4
        has_evidence = isinstance(evidence, list) and any(isinstance(item, str) and item.strip() for item in evidence)
        raw_label = observation.get("label")
        has_label = isinstance(raw_label, str) and bool(raw_label.strip())
        if (
            feature_type not in {kind for kind, _ in _RULES} | {"unknown_feature"}
            or not isinstance(confidence, (int, float))
            or not math.isfinite(float(confidence))
            or float(confidence) < 0.5
            or not (has_evidence or has_box or has_label)
        ):
            continue
        label = str(raw_label or feature_type.replace("_", " ")).strip()
        if (feature_type, _norm_feat_label(label)) in ocr_feature_keys:
            continue
        location = observation.get("location_description")
        evidence_text = "; ".join(item.strip() for item in (evidence or []) if isinstance(item, str) and item.strip())
        if not evidence_text:
            evidence_text = f"Vision AI detected {feature_type.replace('_', ' ')}" + (f" ({label})" if has_label else "")
        vision_key = (feature_type, f"{label.casefold()}|{evidence_text.casefold()}|{box_2d}")
        if vision_key in vision_seen:
            continue
        vision_seen.add(vision_key)
        if location and isinstance(location, str):
            evidence_text = f"{evidence_text} · Relative location described by Vision: {location.strip()}".strip(" ·")

        geom_dict: dict[str, Any] | None = None
        coord_space: str | None = None
        if has_box and page_width and page_height:
            try:
                rect = box_2d_to_pixel_rect([int(v) for v in box_2d], page_width, page_height)
                geom_dict = {
                    "type": "Polygon",
                    "coordinates": [rect],
                    "coordinate_space": "image_pixels",
                }
                coord_space = "image_pixels"
            except (TypeError, ValueError):
                geom_dict = None

        if geom_dict is not None:
            warning = "Vision AI estimated this feature's bounding box; review placement in Edit before final export."
        else:
            warning = "Vision identified this feature, but did not provide a trustworthy image-space location. Review before placing it in the redraw."

        feature = SurveyFeature(
            id=str(uuid.uuid4()),
            analysis_id=analysis_id,
            feature_type=feature_type,
            label=label,
            geometry_json=json.dumps(geom_dict) if geom_dict is not None else None,
            coordinate_space=coord_space,
            confidence=float(confidence),
            source="vision",
            evidence_text=evidence_text,
            original_type=feature_type,
            possible_types_json=None,
            warning=warning,
            review_required=True,
            review_status="detected",
        )
        db.add(feature)
        features.append({
            "id": feature.id,
            "feature_type": feature_type,
            "label": label,
            "geometry": geom_dict,
            "confidence": float(confidence),
            "source": "vision",
            "evidence_text": evidence_text,
            "original_type": feature_type,
            "possible_types": [],
            "warning": warning,
            "review_required": True,
            "review_status": "detected",
        })

    await db.flush()
    return features
