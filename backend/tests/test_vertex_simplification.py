from app.services.geometry_service import simplify_polygon_vertices


def test_simplify_polygon_collapses_redundant_straight_edge_points():
    noisy_rectangle = [
        [0, 0], [20, 0], [40, 0], [60, 0], [100, 0],
        [100, 20], [100, 50], [100, 100],
        [70, 100], [30, 100], [0, 100], [0, 60], [0, 20],
    ]
    simplified = simplify_polygon_vertices(noisy_rectangle)
    assert len(simplified) == 4
    assert {tuple(point) for point in simplified} == {(0.0, 0.0), (100.0, 0.0), (100.0, 100.0), (0.0, 100.0)}


def test_simplify_polygon_preserves_meaningful_hexagon_corners():
    hexagon = [[20, 0], [80, 0], [100, 50], [80, 100], [20, 100], [0, 50]]
    assert len(simplify_polygon_vertices(hexagon)) == 6
