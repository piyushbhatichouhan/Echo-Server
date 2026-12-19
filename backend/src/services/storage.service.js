const filesystem = require("./filesystem.service");
const fs = require("fs/promises");
const path = require("path");
const projectRepository = require("../repositories/project.repository");
const storage = require("../config/storage");
const os = require("os");
const userRepository = require("../repositories/user.repository");
const diskService = require("./disk.service");
const { pool } = require("../config/database");
const docker = require("../docker/docker.client");

const getDockerDiskUsage = async () => {
  try {
    const { getProtectedImageSets } = require("../jobs/dockerPrune.job");
    const [df, protectedSets] = await Promise.all([
      docker.df(),
      getProtectedImageSets(1).catch(() => ({
        protectedIds: new Set(),
        protectedTags: new Set(),
      })),
    ]);

    const images = Array.isArray(df?.Images) ? df.Images : [];
    const containers = Array.isArray(df?.Containers) ? df.Containers : [];
    const volumes = Array.isArray(df?.Volumes) ? df.Volumes : [];
    const buildCache = Array.isArray(df?.BuildCache) ? df.BuildCache : [];

    // Docker /system/df returns LayersSize (deduplicated across shared base layers);
    // fall back to summing unique image sizes if LayersSize is absent.
    const imagesBytes =
      typeof df?.LayersSize === "number" && df.LayersSize >= 0
        ? df.LayersSize
        : images.reduce((sum, img) => sum + Math.max(0, Number(img.Size || 0) - Number(img.SharedSize || 0)), 0);

    const containersBytes = containers.reduce(
      (sum, c) => sum + Math.max(0, Number(c.SizeRw || 0)),
      0,
    );

    const volumesBytes = volumes.reduce(
      (sum, v) => sum + Math.max(0, Number(v?.UsageData?.Size || 0)),
      0,
    );

    const buildCacheBytes = buildCache.reduce(
      (sum, b) => sum + Math.max(0, Number(b.Size || 0)),
      0,
    );

    const reclaimableBuildCacheBytes = buildCache
      .filter((b) => !b.InUse)
      .reduce((sum, b) => sum + Math.max(0, Number(b.Size || 0)), 0);

    const total = imagesBytes + containersBytes + volumesBytes + buildCacheBytes;

    const imagesList = images
      .map((img) => {
        const rawTags = Array.isArray(img.RepoTags)
          ? img.RepoTags.filter((t) => t && t !== "<none>:<none>")
          : [];
        const attached = Number(img.Containers || 0) > 0;
        const idProtected = protectedSets.protectedIds.has(img.Id);
        const tagProtected = rawTags.some((t) => protectedSets.protectedTags.has(t));
        const isProtected = attached || idProtected || tagProtected;
        const size = Math.max(0, Number(img.Size || 0));
        const sharedSize = Math.max(0, Number(img.SharedSize || 0));
        return {
          id: String(img.Id || "").replace(/^sha256:/, "").slice(0, 12),
          fullId: img.Id,
          tags: rawTags.length > 0 ? rawTags : ["<untagged>"],
          size,
          sharedSize,
          uniqueSize: Math.max(0, size - sharedSize),
          containers: Number(img.Containers || 0),
          created: Number(img.Created || 0),
          protected: isProtected,
          statusLabel: attached || idProtected
            ? "In Use"
            : tagProtected
              ? "Latest Project Image"
              : "Unused",
        };
      })
      .sort((a, b) => b.size - a.size);

    return {
      available: true,
      total,
      images: imagesBytes,
      imagesCount: images.length,
      containers: containersBytes,
      containersCount: containers.length,
      volumes: volumesBytes,
      volumesCount: volumes.length,
      buildCache: buildCacheBytes,
      reclaimableBuildCache: reclaimableBuildCacheBytes,
      imagesList,
    };
  } catch {
    return {
      available: false,
      total: 0,
      images: 0,
      imagesCount: 0,
      containers: 0,
      containersCount: 0,
      volumes: 0,
      volumesCount: 0,
      buildCache: 0,
      reclaimableBuildCache: 0,
      imagesList: [],
    };
  }
};

const removeDockerImage = async (imageId) => {
  if (!imageId) {
    const err = new Error("Image ID is required");
    err.status = 400;
    throw err;
  }

  const images = await docker.listImages({ all: false });
  const target = (images || []).find(
    (img) =>
      img.Id === imageId ||
      String(img.Id || "").replace(/^sha256:/, "").startsWith(String(imageId)),
  );

  if (!target) {
    const err = new Error("Docker image not found");
    err.status = 404;
    throw err;
  }

  const tags = Array.isArray(target.RepoTags)
    ? target.RepoTags.filter((t) => t && t !== "<none>:<none>")
    : [];

  for (const tag of tags) {
    await docker.getImage(tag).remove({ force: false }).catch((err) => {
      if (err?.statusCode === 409) throw err;
    });
  }

  await docker.getImage(target.Id).remove({ force: false }).catch((err) => {
    if (err?.statusCode !== 404) throw err;
  });

  await docker.pruneImages({ filters: { dangling: { true: true } } }).catch(() => {});

  return { removed: true, id: target.Id };
};

const getOverview = async () => {
  const [projects, git, cloud, backups, published, temp, logs, stats, dockerUsage] =
    await Promise.all([
      getStorageCategorySize(storage.projects),
      getStorageCategorySize(storage.git),
      getStorageCategorySize(storage.cloud),
      getStorageCategorySize(storage.backups),
      getStorageCategorySize(storage.published),
      getStorageCategorySize(storage.temp),
      getStorageCategorySize(storage.logs),
      fs.statfs(storage.projects).catch(() =>
        fs.statfs(storage.STORAGE_ROOT).catch(() => fs.statfs(process.cwd())),
      ),
      getDockerDiskUsage(),
    ]);

  const totalDisk = stats.blocks * stats.bsize;
  const freeDisk = stats.bavail * stats.bsize;
  const usedDisk = totalDisk - freeDisk;

  const internal = published + temp + logs;
  const accounted =
    projects + git + cloud + backups + internal + dockerUsage.total;
  const systemOther = Math.max(0, usedDisk - accounted);

  return {
    totalDisk,
    usedDisk,
    freeDisk,

    projects,
    git,
    cloud,
    backups,
    published,
    temp,
    logs,
    internal,
    docker: dockerUsage,
    systemOther,
  };
};

const getProjectStorageUsage = async (projectId) => {
  const projectRoot = path.join(storage.projects, projectId.toString());

  return await filesystem.calculateDirectorySize(projectRoot);
};
const getUserStorageUsage = async (userId) => {
  const projects = await projectRepository.getProjectsByOwner(userId);

  let total = 0;

  for (const project of projects) {
    total += await getProjectStorageUsage(project.id);
  }

  return total;
};

const getUserStorageStats = async (userId) => {
  const user = await userRepository.getUserById(userId);
  if (!user) {
    throw new Error("User not found");
  }

  let projectsUsed = await getUserStorageUsage(userId);
  if (projectsUsed === 0) {
    // Fallback to database files table if disk folders are empty or unmounted
    const res = await pool.query(
      `
      SELECT COALESCE(SUM(f.file_size), 0) AS total
      FROM files f
      JOIN projects p ON f.project_id = p.id
      WHERE p.owner_id = $1
        AND f.is_directory = FALSE
      `,
      [userId],
    );
    projectsUsed = Number(res.rows[0]?.total || 0);
  }

  const cloudRoot = path.join(storage.cloud, userId);
  let cloudUsed = 0;

  try {
    cloudUsed = await filesystem.calculateDirectorySize(cloudRoot);
  } catch {
    cloudUsed = 0;
  }

  if (cloudUsed === 0) {
    // Fallback to database cloud_files table
    const res = await pool.query(
      `
      SELECT COALESCE(SUM(file_size), 0) AS total
      FROM cloud_files
      WHERE owner_id = $1
        AND is_directory = FALSE
        AND deleted_at IS NULL
      `,
      [userId],
    );
    cloudUsed = Number(res.rows[0]?.total || 0);
  }

  const used = projectsUsed + cloudUsed;

  // Auto-synchronize users.used_bytes to ground truth
  if (Number(user.used_bytes || 0) !== used) {
    await pool.query(
      `
      UPDATE users
      SET used_bytes = $2
      WHERE id = $1
      `,
      [userId, used],
    ).catch(() => {});
  }

  let limit;
  let free;

  if (user.is_owner) {
    // Owner is bound by server disk capacity
    const disk = await diskService.getDiskInfo().catch(() => ({ size: 0, free: 0 }));
    limit = disk.size || 0;
    free = disk.free || 0;
  } else {
    limit = user.quota_bytes == null ? 0 : Number(user.quota_bytes);
    free = Math.max(0, limit - used);
  }

  return {
    used,
    limit,
    free,
    projectsUsed,
    cloudUsed,
    isOwner: !!user.is_owner,
  };
};

const getStorageCategorySize = async (directory) => {
  if (!directory) {
    return 0;
  }

  return await filesystem.calculateDirectorySize(directory);
};

const getUsersStorage = async () => {
  const users = await userRepository.getUsersForStorage();

  const result = [];

  for (const user of users) {
    const stats = await getUserStorageStats(user.id);

    result.push({
      id: user.id,
      username: user.username,
      email: user.email,

      quotaBytes: stats.limit,
      usedBytes: stats.used,

      disabled: user.disabled,
      pendingDeletion: user.pending_deletion,
    });
  }

  return result;
};

const getProjectsStorage = async () => {
  const projects = await projectRepository.getProjects();

  const result = [];

  for (const project of projects) {
    const size = await getProjectStorageUsage(project.id);

    result.push({
      id: project.id,
      name: project.name,
      ownerId: project.owner_id,
      used: size,
    });
  }

  return result;
};

const updateUserQuota = async (userId, quotaBytes) => {
  return await userRepository.updateUserQuota(userId, quotaBytes);
};

module.exports = {
  getProjectStorageUsage,
  getUserStorageUsage,
  getOverview,
  getStorageCategorySize,
  getUsersStorage,
  getProjectsStorage,
  updateUserQuota,
  getUserStorageStats,
  removeDockerImage,
};
