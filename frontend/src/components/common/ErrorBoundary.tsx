import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
  fallbackTitle?: string;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

export default class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    error: null,
  };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('ErrorBoundary caught an error:', error, errorInfo);
  }

  public render() {
    if (this.state.hasError) {
      return (
        <div className="card p-6 my-4 border-red-200 bg-red-50/50 dark:bg-red-950/20">
          <div className="flex items-start gap-3">
            <div className="text-red-500 font-bold text-lg leading-none">⚠</div>
            <div className="flex-1">
              <h3 className="font-semibold text-sm text-red-700 dark:text-red-400">
                {this.props.fallbackTitle || 'A rendering error occurred in this view.'}
              </h3>
              <p className="text-xs text-red-600/80 dark:text-red-300/80 mt-1 font-mono break-all">
                {this.state.error?.message || 'Unknown error'}
              </p>
              <div className="mt-3 flex gap-2">
                <button
                  type="button"
                  className="btn-secondary text-xs px-3 py-1.5"
                  onClick={() => this.setState({ hasError: false, error: null })}
                >
                  Try again
                </button>
              </div>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
