import { useAnalysisStore } from '../../store/analysisStore';
import { Loader2, Brain, Eye, Cpu, Layers, Zap, CheckCircle2 } from 'lucide-react';

const STEPS = [
  { key: 'preprocessing', label: 'Image Preprocessing', icon: Eye, desc: 'Enhancing image quality & contrast' },
  { key: 'ocr', label: 'Text Recognition (OCR)', icon: Eye, desc: 'Extracting text from survey image' },
  { key: 'llm', label: 'AI Vision Analysis', icon: Brain, desc: 'Understanding layout with AI models' },
  { key: 'yolo', label: 'Object Detection', icon: Cpu, desc: 'Detecting survey features' },
  { key: 'opencv', label: 'Geometry Analysis', icon: Layers, desc: 'Reconstructing plot boundaries' },
  { key: 'fusion', label: 'Multi-Source Fusion', icon: Zap, desc: 'Combining all evidence sources' },
];

function getStepStatus(components: any, key: string): 'waiting' | 'running' | 'done' | 'failed' | 'disabled' {
  if (!components) return 'waiting';
  const val = (components as any)[key];
  if (!val) return 'waiting';
  if (val === 'ok') return 'done';
  if (val === 'running') return 'running';
  if (val === 'failed') return 'failed';
  if (['disabled', 'not_configured', 'not_implemented', 'unavailable'].includes(val)) return 'disabled';
  return 'waiting';
}

export default function AnalysisProgress() {
  const { analysis, phase } = useAnalysisStore();
  const components = analysis?.components;

  return (
    <div className="max-w-lg mx-auto py-16 animate-fade-in">
      {/* Spinning brain */}
      <div className="flex flex-col items-center mb-10">
        <div className="relative w-20 h-20 mb-5">
          <div className="absolute inset-0 rounded-full animate-spin-slow"
               style={{ border: '2px solid transparent', borderTopColor: '#6366f1', borderRightColor: '#8b5cf6' }} />
          <div className="absolute inset-2 rounded-full"
               style={{ background: 'linear-gradient(135deg, rgba(99,102,241,0.15), rgba(139,92,246,0.1))', border: '1px solid rgba(99,102,241,0.2)' }}>
            <div className="w-full h-full flex items-center justify-center">
              <Brain size={28} style={{ color: '#818cf8' }} />
            </div>
          </div>
        </div>
        <h3 className="text-lg font-bold text-white mb-1">Analyzing Your Survey</h3>
        <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
          {phase === 'uploading' ? 'Uploading image...' : 'Running AI analysis pipeline...'}
        </p>
      </div>

      {/* Pipeline steps */}
      <div className="space-y-1">
        {STEPS.map((step, idx) => {
          const status = getStepStatus(components, step.key);
          const Icon = step.icon;
          return (
            <div key={step.key}
                 className="flex items-center gap-4 px-4 py-3 rounded-xl transition-all duration-200"
                 style={{
                   background: status === 'running' ? 'rgba(99,102,241,0.06)' : 'transparent',
                   border: `1px solid ${status === 'running' ? 'rgba(99,102,241,0.15)' : 'transparent'}`,
                 }}>
              {/* Status icon */}
              <div className="w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0"
                   style={{
                     background: status === 'done' ? 'rgba(16,185,129,0.1)' :
                                 status === 'running' ? 'rgba(99,102,241,0.1)' :
                                 status === 'failed' ? 'rgba(239,68,68,0.1)' :
                                 'rgba(255,255,255,0.03)',
                   }}>
                {status === 'done' ? (
                  <CheckCircle2 size={16} style={{ color: '#10b981' }} />
                ) : status === 'running' ? (
                  <Loader2 size={16} className="animate-spin" style={{ color: '#818cf8' }} />
                ) : status === 'failed' ? (
                  <span style={{ color: '#ef4444', fontSize: 14 }}>✕</span>
                ) : (
                  <Icon size={16} style={{ color: status === 'disabled' ? '#374151' : '#4b5563' }} />
                )}
              </div>

              {/* Label */}
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium"
                   style={{
                     color: status === 'done' ? '#10b981' :
                            status === 'running' ? '#818cf8' :
                            status === 'failed' ? '#ef4444' :
                            status === 'disabled' ? '#374151' :
                            '#6b7280',
                   }}>
                  {step.label}
                </p>
                {status === 'running' && (
                  <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>{step.desc}</p>
                )}
              </div>

              {/* Number */}
              <span className="text-xs font-mono" style={{ color: '#374151' }}>{idx + 1}/{STEPS.length}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
