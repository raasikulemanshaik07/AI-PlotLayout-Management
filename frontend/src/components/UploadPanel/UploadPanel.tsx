import { useCallback, useState, useRef } from 'react';
import { Upload, Sparkles, X, AlertCircle, Target } from 'lucide-react';

interface Props {
  onFileSelected: (file: File) => void;
  isUploading: boolean;
  uploadProgress: number;
  error: string | null;
  targetPlotNumber: string;
  onTargetPlotChange: (n: string) => void;
}

const ACCEPTED_TYPES = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp'];
const MAX_SIZE_MB = 50;

export default function UploadPanel({
  onFileSelected,
  isUploading,
  uploadProgress,
  error,
  targetPlotNumber,
  onTargetPlotChange,
}: Props) {
  const [dragOver, setDragOver] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewFile, setPreviewFile] = useState<File | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const handleFile = useCallback((file: File) => {
    if (!ACCEPTED_TYPES.includes(file.type)) {
      return;
    }
    if (file.size > MAX_SIZE_MB * 1024 * 1024) {
      return;
    }
    setPreviewFile(file);
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
  }, []);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files[0];
    if (file) handleFile(file);
  }, [handleFile]);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(true);
  }, []);

  const handleDragLeave = useCallback(() => setDragOver(false), []);

  const handleInputChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) handleFile(file);
  }, [handleFile]);

  const clearPreview = useCallback(() => {
    setPreviewFile(null);
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(null);
    if (inputRef.current) inputRef.current.value = '';
  }, [previewUrl]);

  const handleAnalyze = useCallback(() => {
    if (previewFile) {
      onFileSelected(previewFile);
    }
  }, [previewFile, onFileSelected]);

  return (
    <div className="animate-fade-in">
      {/* Hero section */}
      <div className="text-center mb-8">
        <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full text-xs font-semibold mb-4"
             style={{ background: 'rgba(99,102,241,0.1)', color: '#818cf8', border: '1px solid rgba(99,102,241,0.2)' }}>
          <Sparkles size={12} />
          AI-Powered Survey Analysis
        </div>
        <h2 className="text-2xl font-bold text-white mb-2">
          Upload Your Survey Document
        </h2>
        <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
          Upload a survey image to begin AI analysis. We support PNG, JPG, JPEG, and WebP formats up to {MAX_SIZE_MB}MB.
        </p>
      </div>

      {/* Error banner */}
      {error && (
        <div className="notice-error mb-4 animate-scale-in">
          <AlertCircle size={16} />
          <span>{error}</span>
        </div>
      )}

      {/* Upload zone */}
      {!previewFile ? (
        <div
          className={`upload-zone p-10 ${dragOver ? 'drag-over' : ''}`}
          onDrop={handleDrop}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onClick={() => inputRef.current?.click()}
          role="button"
          tabIndex={0}
          aria-label="Upload survey image"
        >
          <input
            ref={inputRef}
            type="file"
            accept=".png,.jpg,.jpeg,.webp"
            onChange={handleInputChange}
            className="hidden"
          />
          <div className="flex flex-col items-center gap-5">
            <div className="w-16 h-16 rounded-2xl flex items-center justify-center"
                 style={{ background: 'linear-gradient(135deg, rgba(99,102,241,0.15), rgba(139,92,246,0.1))', border: '1px solid rgba(99,102,241,0.2)' }}>
              <Upload size={28} style={{ color: '#818cf8' }} />
            </div>
            <div className="text-center">
              <p className="text-sm font-medium text-white mb-1">
                Drop your survey image here, or <span style={{ color: '#818cf8' }}>browse</span>
              </p>
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                PNG, JPG, JPEG, WebP · Max {MAX_SIZE_MB}MB · Up to 50 megapixels
              </p>
            </div>

            {/* Format icons */}
            <div className="flex items-center gap-3">
              {['PNG', 'JPG', 'JPEG', 'WebP'].map(fmt => (
                <span key={fmt} className="px-2.5 py-1 rounded-lg text-xs font-mono font-medium"
                      style={{ background: 'rgba(255,255,255,0.04)', color: 'var(--text-muted)', border: '1px solid var(--border-subtle)' }}>
                  .{fmt.toLowerCase()}
                </span>
              ))}
            </div>
          </div>
        </div>
      ) : (
        /* Preview card */
        <div className="card p-5 animate-scale-in">
          <div className="flex items-start gap-4">
            {/* Thumbnail */}
            <div className="w-28 h-28 flex-shrink-0 rounded-xl overflow-hidden"
                 style={{ border: '1px solid var(--border-subtle)', background: '#060a12' }}>
              {previewUrl && (
                <img src={previewUrl} alt="Preview" className="w-full h-full object-cover" />
              )}
            </div>
            
            {/* Info */}
            <div className="flex-1 min-w-0">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-white truncate">{previewFile.name}</p>
                  <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
                    {(previewFile.size / (1024 * 1024)).toFixed(2)} MB · {previewFile.type.split('/')[1]?.toUpperCase()}
                  </p>
                </div>
                <button onClick={clearPreview} className="btn-ghost p-1.5 rounded-lg" aria-label="Remove file">
                  <X size={16} />
                </button>
              </div>

              {/* Target plot input */}
              <div className="mt-4">
                <label className="flex items-center gap-2 text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                  <Target size={12} />
                  Target Plot Number <span style={{ color: 'var(--text-muted)' }}>(optional)</span>
                </label>
                <input
                  type="text"
                  value={targetPlotNumber}
                  onChange={e => onTargetPlotChange(e.target.value)}
                  placeholder="e.g. 42, 108"
                  className="input text-sm"
                  style={{ maxWidth: 220 }}
                />
              </div>
            </div>
          </div>

          {/* Upload progress */}
          {isUploading && (
            <div className="mt-4">
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>Uploading...</span>
                <span className="text-xs font-mono" style={{ color: 'var(--accent-hover)' }}>{uploadProgress}%</span>
              </div>
              <div className="confidence-bar">
                <div className="confidence-fill" style={{ width: `${uploadProgress}%` }} />
              </div>
            </div>
          )}

          {/* Action button */}
          {!isUploading && (
            <button
              onClick={handleAnalyze}
              className="btn-primary mt-5 w-full justify-center"
            >
              <Sparkles size={16} />
              Start AI Analysis
            </button>
          )}
        </div>
      )}

      {/* Features grid */}
      <div className="grid grid-cols-3 gap-3 mt-8">
        {[
          { icon: '🔍', title: 'OCR & Vision AI', desc: 'Text extraction with multi-model fusion' },
          { icon: '📐', title: 'Geometry Detection', desc: 'Auto boundary & polygon reconstruction' },
          { icon: '📊', title: 'Smart Export', desc: 'SVG, PDF, GeoJSON, and DXF formats' },
        ].map(item => (
          <div key={item.title} className="p-4 rounded-xl text-center"
               style={{ background: 'rgba(255,255,255,0.02)', border: '1px solid var(--border-subtle)' }}>
            <span className="text-xl block mb-2">{item.icon}</span>
            <p className="text-xs font-semibold text-white mb-0.5">{item.title}</p>
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>{item.desc}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
