import asyncio
import httpx
import json
import os
import time

async def test_workflow():
    base_url = "http://localhost:8000/api"
    image_path = os.path.join(os.getcwd(), 'uploads', 'Surveyor_Plot_Layout_35ab85f3-d9ae-4cd0-8446-839944c45d07.png')
    
    if not os.path.exists(image_path):
        uploads_dir = os.path.join(os.getcwd(), 'uploads')
        images = [f for f in os.listdir(uploads_dir) if f.endswith('.png') or f.endswith('.jpg')]
        if not images:
            print("No test images found.")
            return
        image_path = os.path.join(uploads_dir, images[0])
        
    print("--- 0. Creating Project ---")
    async with httpx.AsyncClient(timeout=30.0) as client:
        res = await client.post(f"{base_url}/project", json={"name": "E2E Test Project", "description": "e2e"})
        if res.status_code != 201 and res.status_code != 200:
            print("Failed to create project:", res.text)
            # Let's fallback to no project id, maybe it's optional
            project_id = None
        else:
            project_id = res.json().get('id')
            print(f"Created project {project_id}")
        
        print(f"\n--- 1. Uploading Document ---")
        with open(image_path, 'rb') as f:
            files = {'file': (os.path.basename(image_path), f, 'image/png')}
            data = {}
            if project_id:
                data['project_id'] = project_id
            res = await client.post(f"{base_url}/upload", data=data, files=files)
            print("Upload status:", res.status_code)
            if res.status_code != 201 and res.status_code != 200:
                print("Upload failed:", res.text)
                return
            doc = res.json()
            doc_id = doc.get('document_id')
            print(f"Uploaded document {doc_id}")
            
        print(f"\n--- 2. Triggering Analysis ---")
        res = await client.post(f"{base_url}/analyze/{doc_id}", json={"force_reanalyze": True})
        print(f"Trigger Status: {res.status_code}")
        
        print("\n--- 3. Polling Analysis ---")
        analysis_id = None
        for i in range(30):
            res = await client.get(f"{base_url}/analysis/{doc_id}")
            analysis = res.json()
            status = analysis.get('status')
            print(f"[{i}] Status: {status}")
            if status == 'completed':
                analysis_id = analysis.get('analysis_id') or analysis.get('id')
                break
            elif status == 'failed':
                print(f"Analysis failed: {analysis.get('error_message')}")
                return
            await asyncio.sleep(2)
            
        if not analysis_id:
            print("Analysis did not complete in time.")
            return
            
        print(f"\n--- 4. Testing Exports for Analysis {analysis_id} ---")
        for format in ['svg', 'pdf', 'geojson', 'dxf']:
            export_res = await client.get(f"{base_url}/export/{analysis_id}?format={format}")
            print(f"Export {format} status: {export_res.status_code}")
            if export_res.status_code != 200:
                print(f"Error {format}: {export_res.text}")

        print("\n--- 5. Testing Manual Correction Undo ---")
        undo_res = await client.post(f"{base_url}/analysis/{analysis_id}/undo")
        print(f"Undo status: {undo_res.status_code}, response: {undo_res.text}")

        print("\n--- 6. Done ---")
            
if __name__ == "__main__":
    asyncio.run(test_workflow())
