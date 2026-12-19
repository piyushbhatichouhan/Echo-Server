const fs = require("fs/promises");
const path = require("path");
const docker = require("../docker/docker.client");
const storage = require("../config/storage");
const { pool } = require("../config/database");
const { addServerLog } = require("../services/serverLog.service");

const KEEP_IMAGES_PER_PROJECT = Math.max(
  1,
  Number(process.env.DOCKER_KEEP_IMAGES_PER_PROJECT) || 1,
);
const BUILD_CACHE_MAX_AGE = process.env.DOCKER_BUILD_CACHE_MAX_AGE || "24h";
const TEMP_FILE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

async function getDockerDiskFootprint() {
  try {
    const df = await docker.df();
    const layers = Math.max(0, Number(df?.LayersSize || 0));
    const containers = (df?.Containers || []).reduce(
      (s, c) => s + Math.max(0, Number(c.SizeRw || 0)),
      0,
    );
    const cache = (df?.BuildCache || []).reduce(
      (s, b) => s + Math.max(0, Number(b.Size || 0)),
      0,
    );
    return layers + containers + cache;
  } catch {
    return null;
  }
}

/**
 * Returns image IDs and image tags that MUST NOT be pruned:
 * - Any image referenced by a live container (running or stopped)
 * - The latest deployment image for every existing project in DB
 */
async function getProtectedImageSets(keepRecentPerProject = KEEP_IMAGES_PER_PROJECT) {
  const protectedIds = new Set();
  const protectedTags = new Set();

  try {
    const containers = await docker.listContainers({ all: true });
    for (const c of containers || []) {
      if (c.ImageID) protectedIds.add(c.ImageID);
      if (c.Image) protectedTags.add(c.Image);
    }
  } catch {}

  try {
    const { rows } = await pool.query(
      `
      SELECT project_id, image_name
      FROM (
        SELECT d.project_id,
               d.image_name,
               ROW_NUMBER() OVER (
                 PARTITION BY d.project_id
                 ORDER BY
                   CASE WHEN d.status = 'running' THEN 0 ELSE 1 END,
                   d.updated_at DESC,
                   d.created_at DESC
               ) AS rn
        FROM deployments d
        INNER JOIN projects p ON p.id = d.project_id
        WHERE d.image_name IS NOT NULL
          AND d.status IN ('running', 'stopped', 'crashed')
      ) ranked
      WHERE rn <= $1
      `,
      [keepRecentPerProject],
    );

    for (const row of rows || []) {
      if (row.image_name) {
        protectedTags.add(row.image_name);
        if (!row.image_name.includes(":")) {
          protectedTags.add(`${row.image_name}:latest`);
        }
      }
    }
  } catch (err) {
    console.warn("[DockerPrune] DB protected images query notice:", err.message);
  }

  return { protectedIds, protectedTags };
}

/**
 * Removes all unused Docker images (old deployment tags, deleted-project
 * images, unused base/compose images, and dangling layers) while keeping
 * images attached to existing containers and active/latest project images.
 */
async function pruneUnusedDockerImages({ keepRecentPerProject = KEEP_IMAGES_PER_PROJECT } = {}) {
  let deletedCount = 0;
  let estimatedReclaimedBytes = 0;

  try {
    const [{ protectedIds, protectedTags }, images] = await Promise.all([
      getProtectedImageSets(keepRecentPerProject),
      docker.listImages({ all: false }),
    ]);

    for (const img of images || []) {
      const tags = Array.isArray(img.RepoTags)
        ? img.RepoTags.filter((t) => t && t !== "<none>:<none>")
        : [];

      const idProtected = protectedIds.has(img.Id);
      const anyTagProtected = tags.some((t) => protectedTags.has(t));

      if (idProtected || anyTagProtected) {
        // Even if image ID is protected, untag old unused project tags on the same layer
        for (const tag of tags) {
          if (!protectedTags.has(tag) && /^(echoserver|echohub|echo-project)-/.test(tag)) {
            try {
              await docker.getImage(tag).remove({ force: false });
              deletedCount += 1;
            } catch {}
          }
        }
        continue;
      }

      const uniqueSize = Math.max(0, Number(img.Size || 0) - Number(img.SharedSize || 0));

      // Remove non-protected extra tags first so Docker releases the image cleanly
      let removedAllTags = true;
      for (const tag of tags) {
        try {
          await docker.getImage(tag).remove({ force: false });
          deletedCount += 1;
        } catch (err) {
          if (err?.statusCode === 409) {
            removedAllTags = false;
          }
        }
      }

      if (tags.length === 0 || removedAllTags) {
        try {
          await docker.getImage(img.Id).remove({ force: false });
          if (tags.length === 0) deletedCount += 1;
          estimatedReclaimedBytes += uniqueSize;
        } catch (err) {
          if (err?.statusCode !== 404 && err?.statusCode !== 409) {
            console.warn(`[DockerPrune] Could not remove image ${img.Id.slice(0, 12)}:`, err.message);
          }
        }
      }
    }
  } catch (err) {
    console.warn("[DockerPrune] Unused image prune warning:", err.message);
  }

  return { deletedCount, estimatedReclaimedBytes };
}

/**
 * Removes stale temporary files older than 24 hours under storage.temp.
 */
async function pruneStaleTempFiles() {
  let reclaimedBytes = 0;
  if (!storage.temp) return reclaimedBytes;

  try {
    const entries = await fs.readdir(storage.temp, { withFileTypes: true });
    const cutoff = Date.now() - TEMP_FILE_MAX_AGE_MS;

    for (const entry of entries) {
      const targetPath = path.join(storage.temp, entry.name);
      try {
        const stat = await fs.stat(targetPath);
        if (stat.mtimeMs < cutoff) {
          reclaimedBytes += stat.isDirectory() ? 0 : stat.size;
          await fs.rm(targetPath, { recursive: true, force: true });
        }
      } catch {}
    }
  } catch {}

  return reclaimedBytes;
}

/**
 * Runs garbage collection across Docker layers, unused/old images,
 * build cache, stopped containers, and expired temp artifacts.
 */
const runDockerPruneJob = async ({ aggressive = false } = {}) => {
  try {
    const beforeFootprint = await getDockerDiskFootprint();

    let imagesDeleted = 0;
    let spaceReclaimedBytes = 0;
    let containersDeleted = 0;

    // 1. Prune stopped containers (do not remove unless exited)
    try {
      const containerRes = await docker.pruneContainers();
      containersDeleted = containerRes?.ContainersDeleted?.length || 0;
      spaceReclaimedBytes += Number(containerRes?.SpaceReclaimed || 0);
    } catch (err) {
      console.warn("[DockerPrune] Container prune warning:", err.message);
    }

    // 2. Prune all unused tagged images (old builds, deleted projects, unused base images)
    const keepCount = aggressive ? 1 : KEEP_IMAGES_PER_PROJECT;
    const unusedImgRes = await pruneUnusedDockerImages({ keepRecentPerProject: keepCount });
    imagesDeleted += unusedImgRes.deletedCount;
    spaceReclaimedBytes += unusedImgRes.estimatedReclaimedBytes;

    // 3. Prune dangling images (<none> intermediate layers from builds)
    try {
      const imageRes = await docker.pruneImages({
        filters: { dangling: { true: true } },
      });
      imagesDeleted += imageRes?.ImagesDeleted?.length || 0;
      spaceReclaimedBytes += Number(imageRes?.SpaceReclaimed || 0);
    } catch (err) {
      console.warn("[DockerPrune] Dangling image prune warning:", err.message);
    }

    // 4. Prune unused BuildKit / builder cache
    try {
      if (typeof docker.pruneBuilder === "function") {
        let buildRes;
        if (aggressive) {
          try {
            buildRes = await docker.pruneBuilder({ all: true });
          } catch {
            buildRes = await docker.pruneBuilder();
          }
        } else {
          try {
            buildRes = await docker.pruneBuilder({
              all: true,
              filters: { "unused-for": [BUILD_CACHE_MAX_AGE] },
            });
          } catch {
            buildRes = await docker.pruneBuilder();
          }
        }
        spaceReclaimedBytes += Number(buildRes?.SpaceReclaimed || 0);
      }
    } catch (err) {
      console.warn("[DockerPrune] Builder prune warning:", err.message);
    }

    // 5. Clean expired temp artifacts
    const tempReclaimed = await pruneStaleTempFiles();
    spaceReclaimedBytes += tempReclaimed;

    const afterFootprint = await getDockerDiskFootprint();
    if (
      beforeFootprint !== null &&
      afterFootprint !== null &&
      beforeFootprint >= afterFootprint
    ) {
      spaceReclaimedBytes = Math.max(
        beforeFootprint - afterFootprint + tempReclaimed,
        tempReclaimed,
      );
    }

    const reclaimedMB = (spaceReclaimedBytes / (1024 * 1024)).toFixed(1);
    const summary = `Docker garbage collection completed: ${imagesDeleted} unused/dangling images, ${containersDeleted} stopped containers pruned (${reclaimedMB} MB reclaimed).`;

    addServerLog({
      level: "info",
      source: "docker",
      message: summary,
      details: {
        imagesDeleted,
        containersDeleted,
        spaceReclaimedBytes,
        aggressive,
      },
    });

    console.log(`[DockerPrune] ${summary}`);

    return {
      success: true,
      imagesDeleted,
      containersDeleted,
      spaceReclaimedBytes,
      reclaimedMB: Number(reclaimedMB),
      message: summary,
    };
  } catch (err) {
    const errorMsg = `Docker prune failed: ${err.message}`;
    addServerLog({
      level: "warn",
      source: "docker",
      message: errorMsg,
    });
    console.warn(`[DockerPrune] ${errorMsg}`);
    return {
      success: false,
      message: errorMsg,
    };
  }
};

module.exports = {
  runDockerPruneJob,
  pruneUnusedDockerImages,
  getProtectedImageSets,
};
