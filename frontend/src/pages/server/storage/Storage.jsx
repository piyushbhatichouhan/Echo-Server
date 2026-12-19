import { useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  ShieldAlert,
  HardDrive,
  Users as UsersIcon,
  RefreshCw,
  Trash2,
} from "lucide-react";
import Overview from "./tabs/Overview";
import Users from "./tabs/Users";
import { useStorage } from "../../../hooks/useStorage";
import useAuth from "../../../hooks/useAuth";
import { useToast } from "../../../context/ToastContext";
import { pruneDocker } from "../../../services/server.api";
import "./Storage.css";

export default function Storage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const toast = useToast();
  const [activeTab, setActiveTab] = useState("overview");
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isPruning, setIsPruning] = useState(false);

  const {
    overview,
    users,
    loading,
    refresh,
    updateQuota,
    restoreUser,
  } = useStorage();

  // Guard: Super Admin only
  if (!user?.isOwner) {
    return (
      <div className="storage-unauthorized">
        <div className="storage-unauthorized-card">
          <ShieldAlert size={48} className="unauthorized-icon" />
          <h2>Super Admin Access Required</h2>
          <p>Server storage management and user quotas are restricted to the platform owner.</p>
          <button
            type="button"
            className="storage-btn storage-btn--primary"
            onClick={() => navigate("/dashboard")}
          >
            Return to Dashboard
          </button>
        </div>
      </div>
    );
  }

  const handleManualRefresh = async () => {
    setIsRefreshing(true);
    await refresh();
    setTimeout(() => setIsRefreshing(false), 500);
  };

  const handlePruneDocker = async () => {
    try {
      setIsPruning(true);
      const res = await pruneDocker();
      toast?.success("Cleanup Completed", res?.message || "Unused Docker images and cache reclaimed.");
      await refresh();
    } catch (err) {
      toast?.error("Cleanup Failed", err?.response?.data?.message || err.message || "Failed to prune Docker.");
    } finally {
      setIsPruning(false);
    }
  };

  return (
    <div className="server-storage-page">
      {/* Header Banner */}
      <div className="storage-header">
        <div className="storage-header-left">
          <button
            type="button"
            className="storage-back-btn"
            onClick={() => navigate("/server")}
          >
            <ArrowLeft size={16} />
            <span>Server Management</span>
          </button>

          <div className="storage-title-group">
            <div className="storage-title-row">
              <h1 className="storage-title">Storage & Quota Allocation</h1>
            </div>
            <p className="storage-subtitle">
              Monitor host disk usage across Docker, workspaces, system files, and user quotas.
            </p>
          </div>
        </div>

        {/* Header Right Actions */}
        <div className="storage-header-actions">
          <button
            type="button"
            className="storage-btn storage-btn--secondary"
            onClick={handlePruneDocker}
            disabled={isPruning || isRefreshing}
            title="Prune old unused project images, dangling layers, build cache, and stale temp files"
          >
            <Trash2 size={15} />
            <span>{isPruning ? "Reclaiming..." : "Prune Docker & Temp"}</span>
          </button>

          <button
            type="button"
            className={`storage-btn storage-btn--secondary ${isRefreshing ? "refreshing" : ""}`}
            onClick={handleManualRefresh}
            disabled={isRefreshing || isPruning}
            title="Refresh storage metrics"
          >
            <RefreshCw size={15} />
            <span>{isRefreshing ? "Fetching..." : "Refresh"}</span>
          </button>
        </div>
      </div>

      {/* Modern Segmented Navigation Tabs */}
      <div className="storage-nav-tabs">
        <button
          type="button"
          className={`storage-nav-tab ${activeTab === "overview" ? "active" : ""}`}
          onClick={() => setActiveTab("overview")}
        >
          <HardDrive size={16} />
          <span>Overview & Distribution</span>
        </button>

        <button
          type="button"
          className={`storage-nav-tab ${activeTab === "users" ? "active" : ""}`}
          onClick={() => setActiveTab("users")}
        >
          <UsersIcon size={16} />
          <span>User Storage Quotas</span>
        </button>
      </div>

      {/* Main Tab Content */}
      <div className="storage-content-area">
        {activeTab === "overview" && (
          <Overview overview={overview} loading={loading} />
        )}
        {activeTab === "users" && (
          <Users
            users={users}
            refresh={refresh}
            loading={loading}
            updateQuota={updateQuota}
            restoreUser={restoreUser}
          />
        )}
      </div>
    </div>
  );
}
