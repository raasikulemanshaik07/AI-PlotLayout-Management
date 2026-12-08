/**
 * Axios API client for the FastAPI backend.
 * All API calls are centralized here — no ad-hoc fetch() elsewhere.
 */

import axios, { AxiosError } from 'axios';
import type {
  AnalysisResult,
  Calibration,
  FeatureGeometry,
  GeometryCorrectionRequest,
  GeometryCorrectionResponse,
  Project,
  ProjectDetail,
  SurveyFeature,
  SurveyFeatureType,
  TriggerResponse,
  UploadResponse,
} from '../types';

// Base URL — in dev, Vite proxy forwards /api to localhost:8000
const BASE_URL = '/api';

const client = axios.create({
  baseURL: BASE_URL,
  timeout: 120_000, // 2 min — LLM calls can be slow
});

// ── Upload ─────────────────────────────────────────────────────────────────────
export async function uploadSurveyImage(
  file: File,
  projectId?: string,
  onProgress?: (pct: number) => void,
): Promise<UploadResponse> {
  const form = new FormData();
  form.append('file', file);
  if (projectId) form.append('project_id', projectId);

  const response = await client.post<UploadResponse>('/upload', form, {
    headers: { 'Content-Type': 'multipart/form-data' },
    onUploadProgress: (e) => {
      if (onProgress && e.total) {
        onProgress(Math.round((e.loaded / e.total) * 100));
      }
    },
  });
  return response.data;
}

// ── Analyze ────────────────────────────────────────────────────────────────────
export async function triggerAnalysis(
  documentId: string,
  targetPlotNumber?: string,
  forceReanalyze = false,
): Promise<TriggerResponse> {
  const response = await client.post<TriggerResponse>(`/analyze/${documentId}`, {
    target_plot_number: targetPlotNumber || null,
    force_reanalyze: forceReanalyze,
  });
  return response.data;
}

export async function getAnalysisResult(documentId: string): Promise<AnalysisResult> {
  const response = await client.get<AnalysisResult>(`/analysis/${documentId}`);
  return response.data;
}

// ── Images ─────────────────────────────────────────────────────────────────────
export function getOriginalImageUrl(documentId: string): string {
  return `/api/image/${documentId}/original`;
}

export function getAnnotatedImageUrl(documentId: string): string {
  return `/api/image/${documentId}/annotated`;
}

export function getDebugImageUrl(documentId: string, stage: 'edges' | 'raw_lines' | 'topology'): string {
  return `/api/image/${documentId}/debug/${stage}`;
}

// ── Geometry correction ────────────────────────────────────────────────────────
export async function submitGeometryCorrection(
  plotId: string,
  correction: GeometryCorrectionRequest,
): Promise<GeometryCorrectionResponse> {
  const response = await client.post<GeometryCorrectionResponse>(
    `/geometry/${plotId}/correct`,
    correction,
  );
  return response.data;
}

export async function createSurveyFeature(payload: {
  analysis_id: string;
  feature_type: SurveyFeatureType;
  label?: string;
  geometry?: FeatureGeometry;
}): Promise<SurveyFeature> {
  const response = await client.post<SurveyFeature>('/features', payload);
  return response.data;
}

export async function updateSurveyFeature(
  featureId: string,
  correction: Partial<Pick<SurveyFeature, 'feature_type' | 'label' | 'geometry' | 'review_status'>>,
): Promise<SurveyFeature> {
  const response = await client.patch<SurveyFeature>(`/features/${featureId}`, correction);
  return response.data;
}

export async function deleteSurveyFeature(featureId: string): Promise<{ deleted: boolean; id: string }> {
  const response = await client.delete(`/features/${featureId}`);
  return response.data;
}

export async function createPlot(payload: {
  analysis_id: string;
  plot_number: string;
  pixel_coordinates?: number[][];
  note?: string;
}): Promise<{ id: string; plot_number: string | null; status: string | null }> {
  const response = await client.post('/plots', payload);
  return response.data;
}

export async function updatePlot(
  plotId: string,
  update: { plot_number?: string; review_status?: string },
): Promise<{ id: string; plot_number: string | null; status: string | null }> {
  const response = await client.patch(`/plots/${plotId}`, update);
  return response.data;
}

export async function deletePlot(plotId: string): Promise<{ deleted: boolean; id: string }> {
  const response = await client.delete(`/plots/${plotId}`);
  return response.data;
}

// ── Projects ───────────────────────────────────────────────────────────────────
export async function listProjects(): Promise<Project[]> {
  const response = await client.get<Project[]>('/project');
  return response.data;
}

export async function createProject(name: string, description?: string): Promise<Project> {
  const response = await client.post<Project>('/project', { name, description });
  return response.data;
}

export async function getProject(projectId: string): Promise<ProjectDetail> {
  const response = await client.get<ProjectDetail>(`/project/${projectId}`);
  return response.data;
}

export async function undoAnalysisCorrection(analysisId: string) {
  const response = await client.post(`/analysis/${analysisId}/undo`);
  return response.data;
}

export async function redoAnalysisCorrection(analysisId: string) {
  const response = await client.post(`/analysis/${analysisId}/redo`);
  return response.data;
}

export async function getAnalysisHistory(analysisId: string) {
  const response = await client.get(`/analysis/${analysisId}/history`);
  return response.data;
}

export async function saveManualCalibration(
  analysisId: string,
  knownDistanceMeters: number,
  point1: [number, number],
  point2: [number, number],
): Promise<Calibration> {
  const response = await client.post<Calibration>(`/analysis/${analysisId}/calibration/manual`, {
    known_distance_m: knownDistanceMeters,
    point_1_px: point1,
    point_2_px: point2,
  });
  return response.data;
}

export async function confirmCalibration(analysisId: string): Promise<Calibration> {
  const response = await client.post<Calibration>(`/analysis/${analysisId}/calibration/confirm`, { is_confirmed: true });
  return response.data;
}

// ── Export ─────────────────────────────────────────────────────────────────────
export function getExportUrl(analysisId: string, format: string): string {
  return `/api/export/${analysisId}/${format}`;
}

export async function downloadExport(
  analysisId: string,
  format: 'png' | 'svg' | 'pdf' | 'geojson' | 'dxf',
  options?: {
    include_ai?: boolean;
    include_manual?: boolean;
    include_features?: boolean;
    include_labels?: boolean;
    width?: number;
  },
) {
  const response = await client.get<Blob>(`/export/${analysisId}/${format}`, {
    responseType: 'blob',
    params: options,
  });
  if (!response.data || response.data.size === 0) {
    throw new Error('The export service returned an empty file.');
  }
  const disposition = response.headers['content-disposition'] as string | undefined;
  const filenameMatch = disposition?.match(/filename="?([^";]+)"?/i);
  return { blob: response.data, filename: filenameMatch?.[1] ?? `survey_${analysisId.slice(0, 8)}.${format}` };
}

export async function apiErrorMessage(error: unknown, fallback: string): Promise<string> {
  if (axios.isAxiosError(error)) {
    const body = error.response?.data;
    if (body instanceof Blob) {
      try {
        const text = await body.text();
        const decoded = JSON.parse(text) as { detail?: unknown };
        if (typeof decoded.detail === 'string') return decoded.detail;
        return text || fallback;
      } catch {
        return fallback;
      }
    }
    if (body && typeof body === 'object' && 'detail' in body && typeof body.detail === 'string') {
      return body.detail;
    }
    if (error instanceof AxiosError && error.message) return error.message;
  }
  return error instanceof Error ? error.message : fallback;
}

export async function getExportStatus(analysisId: string) {
  const response = await client.get(`/export/${analysisId}/status`);
  return response.data;
}

// ── Health check ───────────────────────────────────────────────────────────────
export async function checkHealth() {
  const response = await client.get('/health');
  return response.data;
}

export default client;
