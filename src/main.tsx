import React from "react";
import ReactDOM from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getCurrentWindow } from "@tauri-apps/api/window";
import App from "./App";
import "./index.css";

// Round 5: the fullscreen chrome overlay windows are transparent top-level
// windows drawn above the native video host. Clear the base page background so
// only the header / footer bars are visible.
const currentLabel = getCurrentWindow().label;
if (currentLabel.startsWith("player-chrome-") || currentLabel === "player-seek-preview") {
  const style = document.createElement("style");
  style.textContent =
    "html, body, #root { background: transparent !important; background-color: transparent !important; }";
  document.head.appendChild(style);
}

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-zinc-950 p-6 text-center text-zinc-100">
          <h1 className="text-lg font-semibold">Something went wrong</h1>
          <pre className="max-w-xl overflow-auto rounded-lg border border-zinc-800 bg-zinc-900 p-4 text-left text-xs text-red-400">
            {this.state.error.message}
          </pre>
          <button
            type="button"
            onClick={() => {
              try {
                localStorage.removeItem("watchflow_last_page_v1");
              } catch {
                // ignore
              }
              window.location.reload();
            }}
            className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-medium text-zinc-950 hover:bg-emerald-400"
          >
            Reset to Library &amp; Reload
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60 * 5,
      refetchOnWindowFocus: false,
    },
  },
});

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <App />
      </QueryClientProvider>
    </AppErrorBoundary>
  </React.StrictMode>,
);
