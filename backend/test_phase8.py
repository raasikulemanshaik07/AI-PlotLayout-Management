import asyncio
import json
import httpx
import sys

async def run_test():
    async with httpx.AsyncClient(base_url="http://localhost:8000", timeout=120.0) as client:
        # 1. Upload green_valley.jpg
        with open("../tests/fixtures/green_valley.jpg", "rb") as f:
            resp = await client.post("/api/upload", files={"file": f})
        
        doc_id = resp.json()["document_id"]
        print(f"Uploaded doc: {doc_id}")
        
        # 2. Run analysis
        print("Running analysis (this might take a bit...)")
        resp = await client.post(f"/api/analyze/{doc_id}?target_plot_number=109")
        analysis_id = resp.json()["analysis_id"]
        print(f"Started analysis: {analysis_id}")
        
        while True:
            resp = await client.get(f"/api/analysis/{doc_id}")
            data = resp.json()
            if data["status"] in ("completed", "failed"):
                break
            await asyncio.sleep(5)
            print("Waiting for analysis...")

        if data["status"] == "failed":
            print("Analysis failed!")
            return
            
        print("Analysis completed!")
        
        plots = data.get("plots", [])
        plot_109 = next((p for p in plots if p["plot_number"] == "109"), None)
        plot_108 = next((p for p in plots if p["plot_number"] == "108"), None)
        
        if not plot_109 or not plot_108:
            print("Could not find Plot 109 or Plot 108.")
            print("Available plots:", [p["plot_number"] for p in plots])
            return
            
        print(f"Plot 109 ID: {plot_109['id']}")
        print(f"Plot 108 ID: {plot_108['id']}")
        
        # Get geometry
        geom_109 = plot_109["geometry"]["pixel_coordinates"]
        geom_108 = plot_108["geometry"]["pixel_coordinates"]
        
        # We will modify the first vertex of Plot 109 that is shared with Plot 108
        print(f"Plot 109 initial coords: {geom_109[0]}")
        
        new_coords = [list(pt) for pt in geom_109]
        # Just move the first point by 5 pixels (within tolerance of 15 for sharing, but clearly changed)
        # Wait, if we move it by 5, it might no longer be within tolerance of Plot 108 if we are doing it wrong.
        # Actually, the user says "move a vertex on a shared boundary... updates the corresponding shared vertex".
        new_coords[0] = [new_coords[0][0] + 5, new_coords[0][1] + 5]
        
        print("Submitting manual correction...")
        resp = await client.post(f"/api/geometry/{plot_109['id']}/correct", json={
            "pixel_coordinates": new_coords,
            "note": "Moved vertex 0 by +5,+5"
        })
        print("Correction response:", resp.status_code)
        
        # Check history
        resp = await client.get(f"/api/analysis/{analysis_id}/history")
        history = resp.json()
        print("History length:", len(history))
        print("History details:", json.dumps(history, indent=2))
        
        # Check Plot 108 geometry
        resp = await client.get(f"/api/analysis/{doc_id}")
        data = resp.json()
        updated_plots = data.get("plots", [])
        u_plot_108 = next((p for p in updated_plots if p["id"] == plot_108['id']), None)
        u_geom_108 = u_plot_108["geometry"]["pixel_coordinates"]
        print(f"Plot 108 initial coords: {geom_108}")
        print(f"Plot 108 updated coords: {u_geom_108}")
        
        # Test UNDO
        print("Undoing correction...")
        resp = await client.post(f"/api/analysis/{analysis_id}/undo")
        print("Undo response:", resp.status_code)
        
        resp = await client.get(f"/api/analysis/{analysis_id}/history")
        print("History after undo:", json.dumps(resp.json(), indent=2))
        
if __name__ == "__main__":
    asyncio.run(run_test())
