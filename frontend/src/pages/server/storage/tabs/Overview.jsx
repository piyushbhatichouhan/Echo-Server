import {
  HardDrive,
  FolderKanban,
  GitBranch,
  Cloud,
  Database,
  Box,
  Archive,
  Server,
  PieChart,
  Layers,
  Trash2,
} from "lucide-react";
import "./Overview.css";

function formatBytes(bytes = 0) {
  if (bytes == null || isNaN(bytes)) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = Math.max(0, Number(bytes));
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(value >= 10 ? 1 : 2)} ${units[unit]}`;
}

export default function Overview({
  overview,
  loading,
  onRemoveImage,
  deletingImageId,
}) {
  if (loading || !overview) {
    return (
      <div className="overview-skeleton-container">
        <div className="overview-hero-skeleton" />
        <div className="overview-grid-skeleton">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="overview-card-skeleton" />
          ))}
        </div>
        <div className="overview-dist-skeleton" />
      </div>
    );
  }

  const totalDisk = overview.totalDisk || 1;
  const usedDisk = overview.usedDisk || 0;
  const freeDisk = overview.freeDisk || 0;
  const usagePercentage = Math.min(100, Math.max(0, (usedDisk / totalDisk) * 100));

  const projectsBytes = overview.projects || 0;
  const gitBytes = overview.git || 0;
  const cloudBytes = overview.cloud || 0;
  const backupsBytes = overview.backups || 0;
  const internalBytes = overview.internal || 0;
  const dockerInfo = overview.docker || {};
  const dockerBytes = dockerInfo.total || 0;
  const imagesList = Array.isArray(dockerInfo.imagesList) ? dockerInfo.imagesList : [];
  const unusedCount = imagesList.filter((img) => !img.protected).length;

  const trackedTotal =
    projectsBytes + gitBytes + cloudBytes + backupsBytes + internalBytes + dockerBytes;
  const systemOtherBytes =
    typeof overview.systemOther === "number"
      ? overview.systemOther
      : Math.max(0, usedDisk - trackedTotal);

  const denominator = usedDisk > 0 ? usedDisk : Math.max(1, trackedTotal);
  const pctOfUsed = (bytes) => ((Math.max(0, bytes) / denominator) * 100).toFixed(1);

  const dockerBreakdownText = dockerInfo.available
    ? `Images ${formatBytes(dockerInfo.images)} • Cache ${formatBytes(dockerInfo.buildCache)} • Containers ${formatBytes(dockerInfo.containers)} • Volumes ${formatBytes(dockerInfo.volumes)}`
    : "Docker daemon unreachable — counts included under Host System";

  const categories = [
    {
      id: "docker",
      title: "Docker Engine",
      desc: dockerBreakdownText,
      bytes: dockerBytes,
      icon: Box,
      color: "#f59e0b",
      pct: pctOfUsed(dockerBytes),
    },
    {
      id: "projects",
      title: "Projects",
      desc: "Workspace source files, builds, and artifacts",
      bytes: projectsBytes,
      icon: FolderKanban,
      color: "var(--accent)",
      pct: pctOfUsed(projectsBytes),
    },
    {
      id: "git",
      title: "Git Repositories",
      desc: "Cloned git working trees & local objects",
      bytes: gitBytes,
      icon: GitBranch,
      color: "#22c55e",
      pct: pctOfUsed(gitBytes),
    },
    {
      id: "cloud",
      title: "Cloud Storage",
      desc: "User uploaded assets & cloud bucket files",
      bytes: cloudBytes,
      icon: Cloud,
      color: "#38bdf8",
      pct: pctOfUsed(cloudBytes),
    },
    {
      id: "backups",
      title: "Database & Backups",
      desc: "PostgreSQL dumps and snapshots",
      bytes: backupsBytes,
      icon: Database,
      color: "#a855f7",
      pct: pctOfUsed(backupsBytes),
    },
    {
      id: "internal",
      title: "Runtime & Temp Data",
      desc: "Published snapshots, temp uploads, and runtime logs",
      bytes: internalBytes,
      icon: Archive,
      color: "#14b8a6",
      pct: pctOfUsed(internalBytes),
    },
    {
      id: "system",
      title: "Host OS & System",
      desc: "OS packages, systemd journals, apt/cache & non-Echo host files",
      bytes: systemOtherBytes,
      icon: Server,
      color: "#64748b",
      pct: pctOfUsed(systemOtherBytes),
    },
  ];

  const poolLabel =
    usagePercentage > 90
      ? "Critical Disk Usage"
      : usagePercentage > 75
        ? "Elevated Disk Usage"
        : "Healthy Storage Pool";

  return (
    <div className="storage-overview-tab">
      {/* Hero Storage Gauge Card */}
      <section className="storage-hero-card">
        <div className="hero-left-col">
          <div className="hero-label-row">
            <HardDrive size={15} className="hero-drive-icon" />
            <span className="hero-drive-label">Host System Storage</span>
          </div>

          <div className="hero-usage-row">
            <h2 className="hero-used-val">{formatBytes(usedDisk)}</h2>
            <span className="hero-total-val">used of {formatBytes(totalDisk)} total</span>
          </div>

          <div className="hero-progress-track">
            <div
              className={`hero-progress-fill ${
                usagePercentage > 90
                  ? "fill--danger"
                  : usagePercentage > 75
                    ? "fill--warning"
                    : "fill--normal"
              }`}
              style={{ width: `${Math.max(3, usagePercentage)}%` }}
            />
          </div>

          <div className="hero-footer-row">
            <span className="hero-free-badge">
              <strong>{formatBytes(freeDisk)}</strong> free capacity available
            </span>
          </div>
        </div>

        <div className="hero-health-box">
          <div
            className={`health-status-badge ${
              usagePercentage > 90
                ? "is-danger"
                : usagePercentage > 75
                  ? "is-warning"
                  : ""
            }`}
          >
            <span className="health-dot" />
            <span>{poolLabel}</span>
          </div>

          <div className="health-percentage-val">{usagePercentage.toFixed(1)}%</div>
          <span className="health-sub">Disk Saturation</span>
        </div>
      </section>

      {/* Storage Categories Grid */}
      <section className="storage-categories-section">
        <div className="section-title-row">
          <Layers size={17} className="section-title-icon" />
          <h3>Host Storage Breakdown</h3>
        </div>

        <div className="categories-grid">
          {categories.map((cat) => {
            const Icon = cat.icon;
            return (
              <div key={cat.id} className="category-metric-card">
                <div className="cat-card-top">
                  <div
                    className="cat-icon-wrap"
                    style={{
                      background: "var(--bg-input)",
                      color: cat.color,
                      borderColor: "var(--border)",
                    }}
                  >
                    <Icon size={18} />
                  </div>

                  <span className="cat-pct-tag tabular-nums" style={{ color: cat.color }}>
                    {cat.pct}%
                  </span>
                </div>

                <div className="cat-card-body">
                  <span className="cat-title">{cat.title}</span>
                  <h4 className="cat-bytes tabular-nums">{formatBytes(cat.bytes)}</h4>
                  <p className="cat-desc">{cat.desc}</p>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Storage Distribution Visualization Card */}
      <section className="storage-distribution-card">
        <div className="section-title-row">
          <PieChart size={17} className="section-title-icon" />
          <h3>Used Disk Distribution ({formatBytes(usedDisk)})</h3>
        </div>

        {/* Multi-Segment Stacked Progress Bar */}
        <div className="stacked-progress-bar">
          {categories.map((cat) => (
            <div
              key={cat.id}
              className="stacked-bar-segment"
              style={{
                width: `${Number(cat.pct) > 0 ? Math.max(1.5, Number(cat.pct)) : 0}%`,
                background: cat.color,
              }}
              title={`${cat.title}: ${cat.pct}% (${formatBytes(cat.bytes)})`}
            />
          ))}
        </div>

        {/* Detailed Rows */}
        <div className="distribution-list">
          {categories.map((cat) => {
            const Icon = cat.icon;
            return (
              <div key={cat.id} className="distribution-row">
                <div className="dist-row-left">
                  <span
                    className="dist-color-dot"
                    style={{ background: cat.color }}
                  />
                  <Icon size={15} style={{ color: cat.color }} />
                  <span className="dist-label">{cat.title}</span>
                </div>

                <div className="dist-row-center">
                  <div className="dist-bar-track">
                    <div
                      className="dist-bar-fill"
                      style={{
                        width: `${Number(cat.bytes) > 0 ? Math.max(1.5, Number(cat.pct)) : 0}%`,
                        background: cat.color,
                      }}
                    />
                  </div>
                </div>

                <div className="dist-row-right">
                  <span className="dist-bytes tabular-nums">{formatBytes(cat.bytes)}</span>
                  <span className="dist-pct tabular-nums" style={{ color: cat.color }}>
                    {cat.pct}%
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Docker Images Inspector */}
      {dockerInfo.available && (
        <section className="storage-distribution-card">
          <div className="docker-images-header">
            <div className="section-title-row">
              <Box size={17} className="section-title-icon" />
              <h3>
                Docker Images ({imagesList.length} images • {formatBytes(dockerInfo.images)} layers total)
              </h3>
            </div>
            <span className="docker-images-meta tabular-nums">
              {unusedCount > 0 ? `${unusedCount} unused image(s)` : "All images attached or latest"}
            </span>
          </div>

          {imagesList.length === 0 ? (
            <p className="cat-desc">No Docker images found on host.</p>
          ) : (
            <div className="docker-images-table-wrap">
              <table className="docker-images-table">
                <thead>
                  <tr>
                    <th>Image Tag</th>
                    <th>ID</th>
                    <th>Image Size</th>
                    <th>Status</th>
                    <th className="col-right">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {imagesList.map((img) => {
                    const isDeleting = deletingImageId === img.fullId;
                    const canDelete = img.containers === 0;
                    return (
                      <tr key={img.fullId || img.id}>
                        <td className="img-tags-cell">
                          <code>{img.tags.join(", ")}</code>
                        </td>
                        <td className="tabular-nums">
                          <code>{img.id}</code>
                        </td>
                        <td className="tabular-nums">{formatBytes(img.size)}</td>
                        <td>
                          <span
                            className={`img-status-tag ${
                              img.statusLabel === "In Use"
                                ? "status-used"
                                : img.statusLabel === "Latest Project Image"
                                  ? "status-latest"
                                  : "status-unused"
                            }`}
                          >
                            {img.statusLabel}
                          </span>
                        </td>
                        <td className="col-right">
                          <button
                            type="button"
                            className="img-delete-btn"
                            disabled={!canDelete || isDeleting}
                            onClick={() => onRemoveImage?.(img.fullId)}
                            title={
                              canDelete
                                ? "Remove this Docker image"
                                : "Cannot remove image while a container uses it"
                            }
                          >
                            <Trash2 size={13} />
                            <span>{isDeleting ? "Removing..." : "Remove"}</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
