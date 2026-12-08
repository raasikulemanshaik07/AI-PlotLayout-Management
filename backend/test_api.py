import requests

filepath = r"c:\Users\Raasik\OneDrive\Documents\AI Plot Layout v2\backend\uploads\Surveyor_Plot_Layout_ec90d43f-1019-4f8f-bf8d-d881478c94a8.png"

# Upload
res = requests.get("http://localhost:8000/api/project")
projects = res.json()
project_id = projects[0]["id"] if projects else None

with open(filepath, "rb") as f:
    files = {"file": ("Surveyor Plot Layout.png", f, "image/png")}
    data = {"project_id": project_id} if project_id else {}
    print("Uploading...")
    res = requests.post("http://localhost:8000/api/upload", files=files, data=data)
    print(res.status_code, res.text)
    
    doc_id = res.json()["document_id"]
    
    # Analyze
    print(f"Analyzing document {doc_id}...")
    res = requests.post(f"http://localhost:8000/api/analyze/{doc_id}")
    print(res.status_code, res.text)
