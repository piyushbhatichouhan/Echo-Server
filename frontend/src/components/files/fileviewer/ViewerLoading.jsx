import "./ViewerLoading.css";

/**
 * Shared loading wheel and error state for all file viewers across Project Files and Cloud Storage.
 */
export default function ViewerLoading({ label = "Loading file...", error = null }) {
  if (error) {
    return (
      <div className="eh-viewer-state eh-viewer-state-error" role="alert">
        <span>{error}</span>
      </div>
    );
  }

  return (
    <div className="eh-viewer-state" role="status" aria-live="polite">
      <div className="eh-viewer-spinner" aria-hidden="true" />
      <span className="eh-viewer-loading-label">{label}</span>
    </div>
  );
}

