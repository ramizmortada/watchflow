import { Component, type ReactNode } from "react";

export class DownloadsErrorBoundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (this.state.error) {
      return (
        <div className="rounded-2xl border border-red-500/30 bg-red-500/10 p-6 text-sm text-red-300 space-y-2">
          <div className="font-medium">Downloads view error</div>
          <pre className="whitespace-pre-wrap text-xs opacity-90">
            {this.state.error.message}
          </pre>
        </div>
      );
    }
    return this.props.children;
  }
}
