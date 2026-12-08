import asyncio
import httpx
import json

async def test_api():
    base_url = "http://localhost:8000/api"
    doc_id = '710da683-4978-455b-b003-0c7c6a940865'
    
    print(f"\n--- 1. Fetching Analysis for doc {doc_id} ---")
    async with httpx.AsyncClient() as client:
        res = await client.get(f"{base_url}/analysis/{doc_id}")
        print(f"Status: {res.status_code}")
        if res.status_code != 200:
            print("Error:", res.text)
            return
            
        analysis = res.json()
        print(f"Analysis Status: {analysis.get('status')}")
        
        if 'id' in analysis:
            analysis_id = analysis['id']
            print("\n--- 2. Testing Exports ---")
            for format in ['svg', 'pdf', 'geojson', 'dxf']:
                export_res = await client.get(f"{base_url}/export/{analysis_id}?format={format}")
                print(f"Export {format} status: {export_res.status_code}")
                if export_res.status_code != 200:
                    print(f"Error {format}: {export_res.text}")
                    
            print("\n--- 3. Testing Manual Correction Undo ---")
            undo_res = await client.post(f"{base_url}/analysis/{analysis_id}/undo")
            print(f"Undo status: {undo_res.status_code}, response: {undo_res.text}")
        else:
            print("No analysis found or error:", analysis)
            
if __name__ == "__main__":
    asyncio.run(test_api())
