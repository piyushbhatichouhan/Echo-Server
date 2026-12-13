import { useEffect, useState } from "react";
import Button from "../../../common/button/button";
import ViewerLoading from "../ViewerLoading";

import "./ImageViewer.css";

export default function ImageViewer({ file, adapter, onBack, onDownload }) {
  const [imageUrl, setImageUrl] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    let url;
    let active = true;

    const load = async () => {
      setLoading(true);
      setError(null);
      setImageUrl(null);
      try {
        const { blob } = await adapter.getFileBlob(file.id);
        if (!active) return;
        url = URL.createObjectURL(blob);
        setImageUrl(url);
      } catch (err) {
        if (active) {
          setError(err.response?.data?.message || err.message || "Failed to load image.");
          setLoading(false);
        }
      }
    };

    load();

    return () => {
      active = false;
      if (url) {
        URL.revokeObjectURL(url);
      }
    };
  }, [file, adapter]);

  return (
    <div className="eh-file-viewer">
      <div className="eh-file-viewer-header">
        <Button onClick={onBack}>← Back</Button>

        <h2>{file.original_name}</h2>

        <Button onClick={onDownload}>Download</Button>
      </div>

      <div className="eh-image-viewer">
        <div className="eh-image-container">
          {(loading || error) && (
            <ViewerLoading label="Loading image..." error={error} />
          )}
          {imageUrl && !error && (
            <img
              src={imageUrl}
              alt={file.original_name}
              draggable={false}
              style={loading ? { display: "none" } : undefined}
              onLoad={() => setLoading(false)}
              onError={() => {
                setError("Failed to render image.");
                setLoading(false);
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
