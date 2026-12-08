"""Generate bounded OpenCV polygon candidates; never choose a target here."""

from __future__ import annotations

import asyncio
import json
import logging
import math
import uuid
from typing import Any

import cv2
import numpy as np
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.database.models import CVCandidate
from app.services.geometry_service import simplify_polygon_vertices

log = logging.getLogger(__name__)


def _box_iou(a: list[float], b: list[float]) -> float:
    x1, y1 = max(a[0], b[0]), max(a[1], b[1])
    x2, y2 = min(a[2], b[2]), min(a[3], b[3])
    intersection = max(0.0, x2 - x1) * max(0.0, y2 - y1)
    area_a = max(0.0, a[2] - a[0]) * max(0.0, a[3] - a[1])
    area_b = max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1])
    return intersection / max(area_a + area_b - intersection, 1.0)


def _segment_intersection(a: tuple[int, int, int, int], b: tuple[int, int, int, int]) -> tuple[int, int] | None:
    """Return an intersection only when it lies on both finite segments."""
    x1, y1, x2, y2 = a
    x3, y3, x4, y4 = b
    denominator = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4)
    if abs(denominator) < 1e-9:
        return None
    t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / denominator
    u = -((x1 - x2) * (y1 - y3) - (y1 - y2) * (x1 - x3)) / denominator
    if not (0.0 <= t <= 1.0 and 0.0 <= u <= 1.0):
        return None
    return (round(x1 + t * (x2 - x1)), round(y1 + t * (y2 - y1)))


def _segment_angle_deg(seg: tuple[int, int, int, int]) -> float:
    x1, y1, x2, y2 = seg
    return abs(math.degrees(math.atan2(y2 - y1, x2 - x1))) % 180.0


def _segment_midpoint(seg: tuple[int, int, int, int]) -> tuple[float, float]:
    return ((seg[0] + seg[2]) / 2.0, (seg[1] + seg[3]) / 2.0)


def _point_in_box(px: float, py: float, box: list[float], pad: float = 0.0) -> bool:
    return (box[0] - pad) <= px <= (box[2] + pad) and (box[1] - pad) <= py <= (box[3] + pad)


def _classify_line_segment(
    seg: tuple[int, int, int, int],
    width: int,
    height: int,
    ocr_zones: list[dict[str, Any]],
) -> str:
    """Classify a detected line segment before accepting it into geometry masks."""
    x1, y1, x2, y2 = seg
    length = math.hypot(x2 - x1, y2 - y1)
    short_side = max(min(width, height), 1)
    mx, my = _segment_midpoint(seg)

    for zone in ocr_zones:
        box = zone["bbox"]
        kind = zone["kind"]
        both_inside = _point_in_box(x1, y1, box, pad=4.0) and _point_in_box(x2, y2, box, pad=4.0)
        if both_inside or _point_in_box(mx, my, box, pad=2.0):
            if kind == "dimension" and length < short_side * 0.22 and both_inside:
                return "dimension_line"
            if kind == "road" and both_inside:
                return "road_feature"
            if both_inside or length <= max(box[2] - box[0], box[3] - box[1]) * 1.15:
                return "text_region"

    if length < max(28.0, short_side * 0.025):
        return "uncertain"

    margin_x = width * 0.05
    margin_y = height * 0.05
    near_outer = (
        (x1 < margin_x and x2 < margin_x)
        or (x1 > width - margin_x and x2 > width - margin_x)
        or (y1 < margin_y and y2 < margin_y)
        or (y1 > height - margin_y and y2 > height - margin_y)
    )
    if near_outer and length >= short_side * 0.20:
        return "outer_boundary"

    return "internal_plot"


def _point_to_line_dist(px: float, py: float, seg: tuple[int, int, int, int]) -> float:
    x1, y1, x2, y2 = seg
    dx, dy = float(x2 - x1), float(y2 - y1)
    denom = math.hypot(dx, dy)
    if denom < 1e-6:
        return math.hypot(px - x1, py - y1)
    return abs(dy * px - dx * py + x2 * y1 - y2 * x1) / denom


def _try_merge_collinear(
    a: tuple[int, int, int, int],
    b: tuple[int, int, int, int],
    perp_tol: float = 6.0,
    gap_tol: float = 4.0,
) -> tuple[int, int, int, int] | None:
    """Merge nearly collinear overlapping/touching segments without bridging gaps."""
    ang_a = _segment_angle_deg(a)
    ang_b = _segment_angle_deg(b)
    if min(abs(ang_a - ang_b), 180.0 - abs(ang_a - ang_b)) > 4.0:
        return None
    mx, my = _segment_midpoint(b)
    if _point_to_line_dist(mx, my, a) > perp_tol:
        return None

    ax1, ay1, ax2, ay2 = a
    vx, vy = float(ax2 - ax1), float(ay2 - ay1)
    length_a = math.hypot(vx, vy)
    if length_a < 1e-6:
        return None
    ux, uy = vx / length_a, vy / length_a

    # Project all 4 endpoints onto unit axis of `a`
    bx1, by1, bx2, by2 = b
    projs_b = [
        (bx1 - ax1) * ux + (by1 - ay1) * uy,
        (bx2 - ax1) * ux + (by2 - ay1) * uy,
    ]
    b_min, b_max = min(projs_b), max(projs_b)
    a_min, a_max = 0.0, length_a
    # Require overlap or <= gap_tol touching along the line axis (no remote bridging)
    if b_max < a_min - gap_tol or b_min > a_max + gap_tol:
        return None

    t_min = min(a_min, b_min)
    t_max = max(a_max, b_max)
    nx1 = int(round(ax1 + t_min * ux))
    ny1 = int(round(ay1 + t_min * uy))
    nx2 = int(round(ax1 + t_max * ux))
    ny2 = int(round(ay1 + t_max * uy))
    return (nx1, ny1, nx2, ny2)


def _deduplicate_segments(segments: list[tuple[int, int, int, int]]) -> list[tuple[int, int, int, int]]:
    """Merge overlapping/touching collinear segments while preserving real endpoints."""
    kept: list[tuple[int, int, int, int]] = []
    for seg in sorted(segments, key=lambda s: math.hypot(s[2] - s[0], s[3] - s[1]), reverse=True):
        merged_any = False
        for idx, prev in enumerate(kept):
            merged = _try_merge_collinear(prev, seg)
            if merged is not None:
                kept[idx] = merged
                merged_any = True
                break
        if not merged_any:
            kept.append(seg)
    return kept


def _ocr_zones(ocr_results: list[dict[str, Any]] | None) -> list[dict[str, Any]]:
    zones: list[dict[str, Any]] = []
    if not ocr_results:
        return zones
    for item in ocr_results:
        bbox = item.get("bbox")
        if not isinstance(bbox, (list, tuple)) or len(bbox) != 4:
            continue
        try:
            box = [float(bbox[0]), float(bbox[1]), float(bbox[2]), float(bbox[3])]
        except (TypeError, ValueError):
            continue
        text = str(item.get("text") or "")
        upper = text.upper()
        if any(tok in upper for tok in ("'", '"', "M", "FT", "SQ", "ACRE", "HA")) and any(ch.isdigit() for ch in text):
            kind = "dimension"
        elif "ROAD" in upper or "STREET" in upper or "AVENUE" in upper or "LANE" in upper:
            kind = "road"
        else:
            kind = "text"
        zones.append({"bbox": box, "kind": kind})
    return zones


def _line_mask_and_debug(
    edge: np.ndarray,
    ocr_zones: list[dict[str, Any]] | None = None,
) -> tuple[np.ndarray, np.ndarray, list[tuple[int, int]]]:
    """Keep classified finite Hough segments, bridge only tiny gaps, and expose evidence."""
    height, width = edge.shape[:2]
    raw = cv2.HoughLinesP(
        edge, rho=1, theta=np.pi / 360,
        threshold=max(24, min(width, height) // 22),
        minLineLength=max(24, min(width, height) // 30),
        maxLineGap=max(6, min(width, height) // 180),
    )
    accepted: list[tuple[int, int, int, int]] = []
    zones = ocr_zones or []
    if raw is not None:
        for x1, y1, x2, y2 in raw[:, 0]:
            seg = (int(x1), int(y1), int(x2), int(y2))
            line_class = _classify_line_segment(seg, width, height, zones)
            if line_class in {"internal_plot", "outer_boundary"}:
                accepted.append(seg)
    accepted = _deduplicate_segments(accepted)

    mask = np.zeros_like(edge)
    visual = cv2.cvtColor(edge, cv2.COLOR_GRAY2BGR)
    line_thickness = 2 if min(width, height) >= 1200 else 1
    for x1, y1, x2, y2 in accepted:
        cv2.line(mask, (x1, y1), (x2, y2), 255, line_thickness, lineType=cv2.LINE_AA)
        cv2.line(visual, (x1, y1), (x2, y2), (0, 180, 255), 1, lineType=cv2.LINE_AA)

    # Image-derived closing bridges scan breaks without merging distant boundaries.
    close_k = max(3, min(7, (min(width, height) // 450) | 1))
    bridged = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((close_k, close_k), np.uint8), iterations=1)
    intersections: list[tuple[int, int]] = []
    debug_lines = accepted[:150]
    for index, first in enumerate(debug_lines):
        for second in debug_lines[index + 1:]:
            point = _segment_intersection(first, second)
            if point and all((point[0] - px) ** 2 + (point[1] - py) ** 2 > 16 for px, py in intersections):
                intersections.append(point)
                if len(intersections) >= 500:
                    return bridged, visual, intersections
    return bridged, visual, intersections


def _write_debug_images(analysis_id: str, edge: np.ndarray, raw_lines: np.ndarray, merged: np.ndarray, intersections: list[tuple[int, int]]) -> None:
    """Persist stage images for evidence inspection; failure never blocks analysis."""
    try:
        output_dir = settings.resolved_output_dir
        output_dir.mkdir(parents=True, exist_ok=True)
        cv2.imwrite(str(output_dir / f"debug_{analysis_id}_edges.png"), edge)
        cv2.imwrite(str(output_dir / f"debug_{analysis_id}_raw_lines.png"), raw_lines)
        topology = cv2.cvtColor(merged, cv2.COLOR_GRAY2BGR)
        for x, y in intersections:
            cv2.circle(topology, (x, y), 3, (0, 0, 255), -1)
        cv2.imwrite(str(output_dir / f"debug_{analysis_id}_topology.png"), topology)
    except Exception as exc:  # pragma: no cover - diagnostic artifacts only
        log.warning("Could not write OpenCV debug images: %s", exc)


def _detect(
    image_path: str,
    analysis_id: str | None = None,
    ocr_results: list[dict[str, Any]] | None = None,
) -> tuple[int, int, list[dict[str, Any]]]:
    image = cv2.imread(image_path, cv2.IMREAD_GRAYSCALE)
    if image is None:
        raise ValueError("OpenCV could not decode the analysis image.")
    height, width = image.shape[:2]
    short_side = min(width, height)
    page_area = float(width * height)
    zones = _ocr_zones(ocr_results)
    softened = cv2.GaussianBlur(image, (3, 3), 0)
    median_val = float(np.median(softened))
    canny_low = int(max(20, min(45, 0.35 * median_val)))
    canny_high = int(max(canny_low + 50, min(135, 0.90 * median_val)))
    edge = cv2.Canny(softened, canny_low, canny_high)
    block_size = max(15, min(41, (short_side // 60) | 1))
    thresh = cv2.adaptiveThreshold(
        softened, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, block_size, 4
    )

    line_mask, raw_lines, intersections = _line_mask_and_debug(edge, zones)
    if analysis_id:
        _write_debug_images(analysis_id, edge, raw_lines, line_mask, intersections)
    candidates: list[dict[str, Any]] = []
    close_k = max(3, min(7, (short_side // 450) | 1))
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (close_k, close_k))

    for source_name, mask in (("hough_polygon", line_mask), ("edges", edge), ("thresh", thresh)):
        closed = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, kernel, iterations=1)
        contours, _ = cv2.findContours(closed, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
        for contour in contours:
            area = abs(float(cv2.contourArea(contour)))
            if area < page_area * 0.0006 or area > page_area * 0.92:
                continue
            perimeter = float(cv2.arcLength(contour, True))
            if perimeter <= 0:
                continue
            epsilon = max(1.0, 0.008 * perimeter)
            approx = cv2.approxPolyDP(contour, epsilon, True)
            if len(approx) < 3 or len(approx) > 48:
                continue
            points = simplify_polygon_vertices(
                [[float(point[0][0]), float(point[0][1])] for point in approx]
            )
            if len(points) < 3:
                continue
            xs = [p[0] for p in points]
            ys = [p[1] for p in points]
            bbox = [min(xs), min(ys), max(xs), max(ys)]
            # Exclude only page-frame contours, not merely large candidates.
            if bbox[0] < 2 and bbox[1] < 2 and bbox[2] > width - 3 and bbox[3] > height - 3:
                continue
            # Exclude contours that are merely OCR text/dimension boxes rather than plots.
            if any(_box_iou(bbox, zone["bbox"]) >= 0.55 for zone in zones):
                continue
            rect = cv2.minAreaRect(approx)
            rw, rh = rect[1]
            min_dim = min(rw, rh)
            bbox_area = max((bbox[2] - bbox[0]) * (bbox[3] - bbox[1]), 1.0)
            solidity = area / bbox_area
            aspect = max(rw, rh) / max(min_dim, 1.0)
            # Reject razor-thin wall border strips or hollow line artifacts
            if min_dim < 12.0 or (aspect > 12.0 and solidity < 0.30):
                continue
            candidates.append({
                "id": str(uuid.uuid4()),
                "candidate_type": source_name,
                "pixel_coordinates": points,
                "area_pixels": area,
                "perimeter_pixels": perimeter,
                "is_convex": bool(cv2.isContourConvex(approx)),
                "aspect_ratio": float(aspect),
                "evidence_score": None,
                "selected": False,
                "bbox": bbox,
            })

    # Remove near-identical contours while retaining distinct candidates.
    candidates.sort(key=lambda c: c["area_pixels"], reverse=True)
    unique: list[dict[str, Any]] = []
    for candidate in candidates:
        if any(_box_iou(candidate["bbox"], prior["bbox"]) > 0.94 for prior in unique):
            continue
        unique.append(candidate)
        if len(unique) >= 200:
            break
    return width, height, unique


async def detect_geometry_candidates(
    image_path: str,
    analysis_id: str,
    db: AsyncSession,
    ocr_results: list[dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    """Find multiple page-space polygon candidates and persist each candidate."""
    width, height, candidates = await asyncio.to_thread(_detect, image_path, analysis_id, ocr_results)
    for item in candidates:
        db.add(CVCandidate(
            id=item["id"], analysis_id=analysis_id,
            candidate_type=item["candidate_type"],
            pixel_coordinates_json=json.dumps(item["pixel_coordinates"]),
            area_pixels=item["area_pixels"], perimeter_pixels=item["perimeter_pixels"],
            is_convex=item["is_convex"], aspect_ratio=item["aspect_ratio"],
            evidence_score=None, selected=False,
        ))
        item["image_size"] = [width, height]
    await db.flush()
    log.info("OpenCV produced %d geometry candidates", len(candidates))
    return candidates
